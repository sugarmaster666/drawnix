/**
 * 对「打包后的 exe」做端到端验收（真正要分发的那个）。
 *
 * 两个关键点（都踩过坑）：
 *  1. 必须用 `--user-data-dir` 指向独立临时目录，否则读到用户真实的 IndexedDB
 *     画布数据，既污染用户数据也让断言量到一堆无关节点
 *  2. 交互序列沿用 desktop-export-align-verify.js 里已验证可用的那套
 *     （先 dblclick 进编辑态改根文字，再 click + Tab 加子节点）；
 *     换成「click 节点再 Tab」在打包版里不会产生子节点
 */
const { _electron: electron } = require('playwright-core');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const exe = path.join(root, 'dist', 'desktop', 'win-unpacked', 'Drawnix.exe');
const OUT = path.join(root, 'analysis', 'packaged');
const DPR = 3;

const log = (ok, label, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
  if (!ok) process.exitCode = 1;
};

/** 在一张 PNG 上按 rects 逐条量「上留白 - 下留白」（正=文字偏下） */
const inkMargins = async ({ pngBase64, rects }) => {
  const img = new Image();
  img.src = 'data:image/png;base64,' + pngBase64;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const { data, width, height } = ctx.getImageData(0, 0, c.width, c.height);

  return rects.map((r) => {
    const x0 = Math.max(0, Math.round(r.x));
    const y0 = Math.max(0, Math.round(r.y));
    const x1 = Math.min(width, Math.round(r.x + r.w));
    const y1 = Math.min(height, Math.round(r.y + r.h));
    let minY = 1e9;
    let maxY = -1;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * width + x) * 4;
        if (data[i + 3] < 8) continue;
        const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        if (lum < 110) {
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxY < 0) return { label: r.label, empty: true };
    return { label: r.label, skew: minY - y0 - (y1 - 1 - maxY), h: y1 - y0 };
  });
};

(async () => {
  if (!fs.existsSync(exe)) throw new Error('找不到打包产物：' + exe);
  fs.mkdirSync(OUT, { recursive: true });

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drawnix-verify-'));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.NODE_ENV = 'production';

  const app = await electron.launch({
    executablePath: exe,
    args: [`--user-data-dir=${userDataDir}`, `--force-device-scale-factor=${DPR}`],
    env,
  });

  try {
    const page = await app.firstWindow();
    await page.waitForSelector('.board-host-svg', { timeout: 30000 });
    await page.waitForTimeout(2000);
    await page.bringToFront();

    const startCount = await page.evaluate(
      () => (window.__PLAIT_BOARD_FOR_TEST__?.children || []).length
    );
    log(startCount === 0, '隔离的用户目录里画布是空的', `${startCount} 个元素`);

    // 拦截保存对话框：记录 defaultPath；返回指定路径用于导出
    await app.evaluate(({ dialog }) => {
      globalThis.__SAVE_CALLS__ = [];
      globalThis.__NEXT_PATH__ = null;
      dialog.showSaveDialog = async (_w, o) => {
        globalThis.__SAVE_CALLS__.push((o && o.defaultPath) || '');
        const next = globalThis.__NEXT_PATH__;
        return next ? { canceled: false, filePath: next } : { canceled: true };
      };
    });

    const vp = await page.locator('.viewport-container').boundingBox();
    const cx = Math.round(vp.x + vp.width / 2 - 120);
    const cy = Math.round(vp.y + vp.height / 2);

    // ---- 建思维导图（dnd 拖拽）----
    await page.getByTitle('思维导图 — M').click();
    await page.waitForTimeout(400);
    await page.mouse.move(cx - 50, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 50, cy, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(1300);

    // ---- 改根节点文字（dblclick 进编辑态，这是能生效的那条路）----
    await page.mouse.dblclick(cx, cy);
    await page.waitForTimeout(900);
    await page.keyboard.press('Control+A');
    await page.keyboard.type('结果清单');
    await page.waitForTimeout(500);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(1000);

    // ---- 加两个子节点 ----
    for (const t of ['我很有钱', '我日语很好，能无障碍交流']) {
      await page.mouse.click(cx, cy);
      await page.waitForTimeout(600);
      await page.keyboard.press('Tab');
      await page.waitForTimeout(1000);
      await page.keyboard.type(t);
      await page.waitForTimeout(500);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(800);
    }

    const model = await page.evaluate(() => {
      const b = window.__PLAIT_BOARD_FOR_TEST__;
      const walk = (n) =>
        typeof n?.text === 'string' ? n.text : (n?.children || []).map(walk).join('');
      const mind = (b.children || []).find((e) => e.type === 'mind');
      const kids = [];
      const collect = (el) => {
        (el.children || []).forEach((c) => {
          kids.push(walk(c.data?.topic));
          collect(c);
        });
      };
      if (mind) collect(mind);
      return { root: mind ? walk(mind.data?.topic) : null, kids };
    });
    console.log('数据模型:', JSON.stringify(model));
    log(!!model.root && model.root.length > 0, '根节点有文字', JSON.stringify(model.root));
    log(model.kids.length >= 2, '已添加 2 个子节点', JSON.stringify(model.kids));

    // 取消选中，避免导出只带选中元素
    await page.mouse.click(vp.x + 60, vp.y + vp.height - 60);
    await page.waitForTimeout(800);

    // ---- ① 另存为文件名 = 根节点文字 ----
    // 判定标准：默认名必须等于**当前根节点文字**，且不是纯数字时间戳。
    // 根节点叫什么不重要（默认是「中心主题」），对得上根节点才说明逻辑生效。
    await page.getByRole('button', { name: /应用菜单/ }).click();
    await page.waitForTimeout(600);
    await page.getByTestId('save-as-button').click({ force: true });
    await page.waitForTimeout(1800);
    const calls = await app.evaluate(() => globalThis.__SAVE_CALLS__);
    const drawnixName = calls.length ? path.basename(calls[calls.length - 1]) : null;
    const expectedName = `${model.root}.drawnix`;
    log(
      drawnixName === expectedName,
      '打包版：另存为文件名 = 根节点文字',
      `${drawnixName}（期望 ${expectedName}）`
    );
    log(
      !!drawnixName && !/^\d+\.drawnix$/.test(drawnixName),
      '打包版：文件名不是纯数字时间戳',
      `${drawnixName}`
    );

    // ---- ② 应用内基准截图 ----
    const liveShot = path.join(OUT, 'live.png');
    await page.screenshot({ path: liveShot });
    const nodeRects = await page.evaluate(() =>
      Array.from(document.querySelectorAll('foreignObject'))
        .map((fo) => {
          const s = fo.querySelector('[data-slate-string]');
          const t = s ? s.textContent.trim() : '';
          if (!t) return null;
          const r = fo.getBoundingClientRect();
          return { label: t.slice(0, 8), x: r.x, y: r.y, w: r.width, h: r.height };
        })
        .filter(Boolean)
    );
    log(nodeRects.length === 3, '画布正好 3 个带文字节点', `${nodeRects.length} 个`);

    // ---- ③ 导出 SVG / PNG ----
    const svgOut = path.join(OUT, 'export.svg');
    await app.evaluate(({ dialog }, p) => {
      globalThis.__NEXT_PATH__ = p;
    }, svgOut);
    await page.getByRole('button', { name: /应用菜单/ }).click();
    await page.waitForTimeout(500);
    await page.getByText('导出图片', { exact: false }).first().click();
    await page.waitForTimeout(500);
    await page.getByText('SVG', { exact: false }).first().click();
    await page.waitForTimeout(2800);

    const pngOut = path.join(OUT, 'export.png');
    await app.evaluate(({ dialog }, p) => {
      globalThis.__NEXT_PATH__ = p;
    }, pngOut);
    await page.getByRole('button', { name: /应用菜单/ }).click();
    await page.waitForTimeout(500);
    await page.getByText('导出图片', { exact: false }).first().click();
    await page.waitForTimeout(500);
    await page.getByText('PNG', { exact: false }).first().click();
    await page.waitForTimeout(2800);

    log(fs.existsSync(svgOut), '打包版：导出 SVG 已落盘');
    log(fs.existsSync(pngOut), '打包版：导出 PNG 已落盘');
    if (!fs.existsSync(svgOut) || !fs.existsSync(pngOut)) throw new Error('导出文件缺失');

    const svgText = fs.readFileSync(svgOut, 'utf8');
    log(
      /plait-text-container"[^>]*style="[^"]*font-size:/.test(svgText) &&
        /plait-text-container"[^>]*style="[^"]*line-height:/.test(svgText),
      '打包版：导出 SVG 内联了容器 font-size / line-height'
    );

    // ---- ④ 应用内 vs 导出 PNG ----
    const dpr = await page.evaluate(() => window.devicePixelRatio || 1);
    const live = await page.evaluate(inkMargins, {
      pngBase64: fs.readFileSync(liveShot).toString('base64'),
      rects: nodeRects.map((r) => ({
        ...r,
        x: r.x * dpr,
        y: r.y * dpr,
        w: r.w * dpr,
        h: r.h * dpr,
      })),
    });
    console.log('LIVE', JSON.stringify(live));

    const vb = svgText
      .match(/viewBox="([^"]+)"/)[1]
      .split(',')
      .map(Number);
    const info = await page.evaluate(async (b64) => {
      const im = new Image();
      im.src = 'data:image/png;base64,' + b64;
      await im.decode();
      return { w: im.naturalWidth, h: im.naturalHeight };
    }, fs.readFileSync(pngOut).toString('base64'));
    const sx = info.w / vb[2];
    const sy = info.h / vb[3];

    const foRects = await page.evaluate((t) => {
      const d = new DOMParser().parseFromString(t, 'image/svg+xml');
      return Array.from(d.querySelectorAll('foreignObject')).map((fo) => ({
        label: (fo.textContent || '').trim().slice(0, 8),
        x: parseFloat(fo.getAttribute('x')),
        y: parseFloat(fo.getAttribute('y')),
        w: parseFloat(fo.getAttribute('width')),
        h: parseFloat(fo.getAttribute('height')),
      }));
    }, svgText);

    // 按 label 配对：这次三个节点文字互不相同，可以安全用文字当 key
    const png = await page.evaluate(inkMargins, {
      pngBase64: fs.readFileSync(pngOut).toString('base64'),
      rects: foRects.map((r) => ({
        label: r.label,
        x: (r.x - vb[0]) * sx,
        y: (r.y - vb[1]) * sy,
        w: r.w * sx,
        h: r.h * sy,
      })),
    });
    console.log('PNG ', JSON.stringify(png));

    const liveMap = new Map(live.filter((m) => !m.empty).map((m) => [m.label, m]));
    let worst = 0;
    let worstLabel = '';
    for (const p of png) {
      if (p.empty) continue;
      const l = liveMap.get(p.label);
      if (!l) continue;
      const diff = Math.abs(p.skew / sy - l.skew / dpr);
      if (diff > worst) {
        worst = diff;
        worstLabel = l.label;
      }
    }
    log(
      worst <= 1.5,
      '打包版：导出图文字竖直位置与软件内一致',
      `最大差值 ${worst.toFixed(2)} 用户单位（修复前 2.13；${worstLabel}）`
    );

    fs.writeFileSync(
      path.join(OUT, 'report.json'),
      JSON.stringify({ model, live, png, vb, sx, sy, dpr }, null, 2)
    );
  } finally {
    await app.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error('打包版验收异常：', e);
  process.exit(1);
});
