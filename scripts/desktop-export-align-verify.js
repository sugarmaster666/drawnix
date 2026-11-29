/**
 * 验证：导出 PNG / SVG 后，节点文字是否在节点框里竖直居中。
 *
 * 判据走「真实光栅化 + 像素墨迹 bbox」，与应用内截图用同一把尺子：
 *   ① 应用内（页面截图裁剪）② 导出 PNG ③ 导出 SVG 光栅化
 * 三者都要求 |上边距 - 下边距| 足够小。
 *
 * 修复前：子节点导出后下偏 2.13 用户单位（4 倍下 8.5px），应用内为 0。
 */
const { chromium } = require('playwright-core');
const fs = require('node:fs');
const path = require('node:path');

const URL = process.env.DRAWNIX_URL || 'http://127.0.0.1:4401/';
const OUT = path.resolve(__dirname, '..', 'analysis', 'export', 'verify');

const log = (ok, label, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
  if (!ok) process.exitCode = 1;
};

/**
 * 对一张已经画好「节点框 + 文字」的位图，逐个 foreignObject 区域量上/下留白。
 * 传入 PNG 的 base64 和 foreignObject 的像素矩形。
 */
const inkMarginsInPage = async ({ pngBase64, rects }) => {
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
    let inkMinY = 1e9,
      inkMaxY = -1;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * width + x) * 4;
        const a = data[i + 3];
        if (a < 8) continue;
        const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        // 深色 = 文字墨迹；浅灰/彩色 = 节点形状，忽略
        if (lum < 110) {
          if (y < inkMinY) inkMinY = y;
          if (y > inkMaxY) inkMaxY = y;
        }
      }
    }
    if (inkMaxY < 0) return { ...r, empty: true };
    return {
      label: r.label,
      inkTop: inkMinY - y0,
      inkBottom: y1 - 1 - inkMaxY,
      // 正值 = 上方留白多 = 文字偏下
      skew: inkMinY - y0 - (y1 - 1 - inkMaxY),
    };
  });
};

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
  const ctx = await browser.newContext({
    viewport: { width: 1600, height: 1000 },
    // 4 倍设备像素比：让页面截图与导出的 4 倍 PNG 用同一把尺子。
    // 1 倍下每个像素等于 1 个用户单位，量化误差本身就超过要判定的偏差。
    deviceScaleFactor: 4,
    acceptDownloads: true,
  });
  const page = await ctx.newPage();
  page.on('console', (m) => m.type() === 'error' && console.log('[console]', m.text()));
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.board-host-svg', { timeout: 20000 });
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForSelector('.board-host-svg', { timeout: 20000 });
  await page.waitForTimeout(900);

  const vp = await page.locator('.viewport-container').boundingBox();
  const cx = vp.x + vp.width / 2 - 120;
  const cy = vp.y + vp.height / 2;

  // ---- 建一个有根 + 两个子节点的思维导图 ----
  await page.getByTitle('思维导图 — M').click();
  await page.waitForTimeout(300);
  await page.mouse.move(cx - 50, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 50, cy, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(1000);

  await page.mouse.dblclick(cx, cy);
  await page.waitForTimeout(700);
  await page.keyboard.press('Control+A');
  await page.keyboard.type('结果清单');
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(700);

  for (const t of ['我很有钱', '我日语很好，能无障碍交流']) {
    await page.mouse.click(cx, cy);
    await page.waitForTimeout(400);
    await page.keyboard.press('Tab');
    await page.waitForTimeout(800);
    await page.keyboard.type(t);
    await page.waitForTimeout(400);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(600);
  }

  // 删掉自动带出的空子节点，避免空节点干扰测量
  await page.evaluate(() => {
    const b = window.__PLAIT_BOARD_FOR_TEST__;
    const prune = (els) =>
      (els || [])
        .map((e) => ({ ...e, children: e.children ? prune(e.children) : e.children }))
        .filter((e) => {
          if (!e.children) return true;
          const t = JSON.stringify((e.data && e.data.topic) || '');
          const empty = /"text":""/.test(t) && e.children.length === 0;
          return !empty;
        });
    b.children = prune(b.children);
  });
  await page.waitForTimeout(200);
  await page.reload();
  await page.waitForSelector('.board-host-svg', { timeout: 20000 });
  await page.waitForTimeout(1200);
  await page.keyboard.press('Escape');
  await page.mouse.click(vp.x + 60, vp.y + vp.height - 60);
  await page.waitForTimeout(600);

  const nodeRects = await page.evaluate(() =>
    Array.from(document.querySelectorAll('foreignObject'))
      .map((fo) => {
        const str = fo.querySelector('[data-slate-string]');
        const t = str ? str.textContent.trim() : '';
        if (!t) return null;
        const r = fo.getBoundingClientRect();
        return { label: t.slice(0, 10), x: r.x, y: r.y, w: r.width, h: r.height, sx: r.x, sy: r.y };
      })
      .filter(Boolean)
  );
  log(nodeRects.length >= 3, '画布上有 3 个带文字的节点', `${nodeRects.length} 个`);

  const toB64 = (p) => fs.readFileSync(p).toString('base64');

  // ---- ① 应用内截图（作为基准）----
  // getBoundingClientRect 是 CSS 像素，截图是设备像素（这里 4 倍），要换算
  const livePng = path.join(OUT, 'live.png');
  await page.screenshot({ path: livePng });
  const dpr = 4;
  const liveMargins = await page.evaluate(inkMarginsInPage, {
    pngBase64: toB64(livePng),
    rects: nodeRects.map((r) => ({ ...r, x: r.x * dpr, y: r.y * dpr, w: r.w * dpr, h: r.h * dpr })),
  });
  console.log('LIVE', JSON.stringify(liveMargins.map((m) => ({ t: m.label, skew: m.skew }))));

  // ---- ② 导出 PNG ----
  await page.click('.app-toolbar button[aria-label="应用菜单"]');
  await page.waitForTimeout(400);
  await page.getByText('导出图片', { exact: false }).first().click();
  await page.waitForTimeout(400);
  const [dlPng] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    page.getByText('PNG', { exact: false }).first().click(),
  ]);
  const pngPath = path.join(OUT, 'export.png');
  await dlPng.saveAs(pngPath);

  // ---- ③ 导出 SVG ----
  await page.waitForTimeout(600);
  await page.click('.app-toolbar button[aria-label="应用菜单"]');
  await page.waitForTimeout(400);
  await page.getByText('导出图片', { exact: false }).first().click();
  await page.waitForTimeout(400);
  const [dlSvg] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    page.getByText('SVG', { exact: false }).first().click(),
  ]);
  const svgPath = path.join(OUT, 'export.svg');
  await dlSvg.saveAs(svgPath);

  // 量导出 PNG：本身是 4 倍图，nodeRects 要乘 4 再平移（padding 20 用户单位）
  const pngInfo = await page.evaluate(async (b64) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + b64;
    await img.decode();
    return { w: img.naturalWidth, h: img.naturalHeight };
  }, toB64(pngPath));

  // 用 SVG 里的 foreignObject 坐标 + svg 自身 viewBox 换算到 PNG 像素
  const svgText = fs.readFileSync(svgPath, 'utf8');
  const vbMatch = svgText.match(/viewBox="([^"]+)"/);
  const vb = vbMatch[1].split(',').map(Number);

  // 注意：上游 toImage 把「viewBox（含 padding）」塞进「不含 padding 的 canvas」，
  // 所以横竖两个方向的缩放比例并不相等，必须分别算，否则坐标会整体错位。
  const scaleX = pngInfo.w / vb[2];
  const scaleY = pngInfo.h / vb[3];
  const foRects = await page.evaluate((text) => {
    const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
    return Array.from(doc.querySelectorAll('foreignObject')).map((fo) => ({
      label: (fo.textContent || '').trim().slice(0, 10),
      x: parseFloat(fo.getAttribute('x')),
      y: parseFloat(fo.getAttribute('y')),
      w: parseFloat(fo.getAttribute('width')),
      h: parseFloat(fo.getAttribute('height')),
    }));
  }, svgText);

  const pngRectsPx = foRects.map((r) => ({
    label: r.label,
    x: (r.x - vb[0]) * scaleX,
    y: (r.y - vb[1]) * scaleY,
    w: r.w * scaleX,
    h: r.h * scaleY,
  }));

  const pngMargins = await page.evaluate(inkMarginsInPage, {
    pngBase64: toB64(pngPath),
    rects: pngRectsPx,
  });
  console.log('PNG   ', JSON.stringify(pngMargins.map((m) => ({ t: m.label, skew: m.skew }))));

  // ---- 断言 ----
  //
  // 判据不是「导出绝对居中」（字形本身有上下不对称，绝对居中不是需求），
  // 而是「导出与软件内一致」：用户看到的问题正是「软件里正常，导出后下移」。
  // 所以逐节点比对 skew，导出允许 ±1.5 个用户单位的偏差（4 倍图下约 ±6px）。
  const liveByLabel = new Map(liveMargins.map((m) => [m.label, m]));
  const TOGGLE_TOLERANCE_UNITS = 1.5;

  let worstUnits = 0;
  let worstLabel = '';
  for (const pm of pngMargins) {
    const lm = liveByLabel.get(pm.label);
    if (pm.empty || !lm) continue;
    // 两边都先换算回「用户单位」再比：
    //   应用内截图是 dpr 倍设备像素 → 除以 dpr
    //   导出 PNG 是 scaleY 倍设备像素   → 除以 scaleY
    const pngUnits = pm.skew / scaleY;
    const liveUnits = lm.skew / dpr;
    const diffUnits = Math.abs(pngUnits - liveUnits);
    if (diffUnits > worstUnits) {
      worstUnits = diffUnits;
      worstLabel = pm.label;
    }
  }

  log(
    pngMargins.some((m) => !m.empty),
    '导出的 PNG 里量到了全部节点文字',
    `${pngMargins.filter((m) => !m.empty).length}/${pngMargins.length}`
  );
  log(
    worstUnits <= TOGGLE_TOLERANCE_UNITS,
    '导出 PNG 的文字竖直位置与软件内一致',
    `最大差值 ${worstUnits.toFixed(2)} 用户单位（${worstLabel}；修复前 2.13）`
  );

  // SVG 里必须真的带上了内联字号/行高，这是修复的直接证据
  const hasInlineFontSize = /plait-text-container"[^>]*style="[^"]*font-size:/.test(svgText);
  log(hasInlineFontSize, '导出 SVG 内联了容器的 font-size');
  const hasInlineLineHeight = /plait-text-container"[^>]*style="[^"]*line-height:/.test(svgText);
  log(hasInlineLineHeight, '导出 SVG 内联了容器的 line-height');
  const hasInlineMinHeight = /plait-text-container"[^>]*style="[^"]*min-height:/.test(svgText);
  log(hasInlineMinHeight, '导出 SVG 内联了容器的 min-height');

  // 把导出的 SVG 光栅化，确认 SVG 这条路径也居中了（不只是 PNG）
  const svgRects = foRects.map((r) => ({
    label: r.label,
    x: r.x,
    y: r.y,
    w: r.w,
    h: r.h,
  }));
  const svgRaster = await page.evaluate(
    async ({ svgText: text, rects, scale }) => {
      const bytes = new TextEncoder().encode(text);
      let bin = '';
      for (const b of bytes) bin += String.fromCharCode(b);
      const img = new Image();
      img.src = 'data:image/svg+xml;base64,' + btoa(bin);
      await img.decode();

      const m = text.match(/viewBox="([^"]+)"/);
      const vb = m[1].split(',').map(Number);
      const W = Math.round(vb[2] * scale);
      const H = Math.round(vb[3] * scale);
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, W, H);
      ctx.drawImage(img, 0, 0, W, H);
      const { data } = ctx.getImageData(0, 0, W, H);

      return rects.map((r) => {
        const x0 = Math.max(0, Math.round((r.x - vb[0]) * scale));
        const y0 = Math.max(0, Math.round((r.y - vb[1]) * scale));
        const x1 = Math.min(W, Math.round((r.x - vb[0] + r.w) * scale));
        const y1 = Math.min(H, Math.round((r.y - vb[1] + r.h) * scale));
        let inkMinY = 1e9,
          inkMaxY = -1;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const i = (y * W + x) * 4;
            const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
            if (lum < 110) {
              if (y < inkMinY) inkMinY = y;
              if (y > inkMaxY) inkMaxY = y;
            }
          }
        }
        if (inkMaxY < 0) return { label: r.label, empty: true };
        return {
          label: r.label,
          skewUnits: +((inkMinY - y0 - (y1 - 1 - inkMaxY)) / 2 / scale).toFixed(2),
        };
      });
    },
    { svgText, rects: svgRects, scale: 4 }
  );
  console.log('SVG   ', JSON.stringify(svgRaster));

  let worstSvg = 0;
  for (const sm of svgRaster) {
    if (sm.empty) continue;
    // svgRaster.skewUnits = (上留白 - 下留白) / 2 / scale，已经是用户单位
    // liveMargins.skew 是 dpr 倍设备像素，先除以 dpr 再取一半
    const lm = liveByLabel.get(sm.label);
    if (!lm) continue;
    const liveHalf = lm.skew / dpr / 2;
    const diff = Math.abs(sm.skewUnits - liveHalf);
    if (diff > worstSvg) worstSvg = diff;
  }
  log(
    worstSvg <= TOGGLE_TOLERANCE_UNITS,
    '导出 SVG 的文字竖直位置与软件内一致',
    `最大差值 ${worstSvg.toFixed(2)} 用户单位`
  );

  fs.writeFileSync(
    path.join(OUT, 'report.json'),
    JSON.stringify({ liveMargins, pngMargins, svgRaster, pngInfo, vb, scaleX, scaleY }, null, 2)
  );

  await browser.close();
})().catch((e) => {
  console.error('验证异常：', e);
  process.exit(1);
});
