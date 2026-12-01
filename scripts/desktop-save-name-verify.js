/**
 * 桌面端「另存为 / 导出图片」默认文件名 验收。
 *
 * 背景（用户反馈截图）：保存对话框里预填的是 `1795922226394.drawnix` /
 * `drawnix-1795921896020.png` 这类时间戳，认不出是哪个文件。
 * 期望：默认用思维导图的根节点文字。
 *
 * 断言的是「主进程真正传给 dialog 的 defaultPath」，
 * 不是渲染进程自己算出来的中间值——中间值对了但没传下去一样是坏的。
 */
const { _electron: electron } = require('playwright-core');
const path = require('node:path');

const desktopDir = path.resolve(__dirname, '..', 'apps', 'desktop');
const electronBinary = path.join(desktopDir, 'node_modules', 'electron', 'dist', 'electron.exe');

const log = (ok, label, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
  if (!ok) process.exitCode = 1;
};

(async () => {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.NODE_ENV = 'production';

  const app = await electron.launch({
    executablePath: electronBinary,
    args: [desktopDir],
    cwd: desktopDir,
    env,
  });

  try {
    const page = await app.firstWindow();
    await page.waitForSelector('.board-host-svg', { timeout: 20000 });
    // 应用把画布存进 IndexedDB（localforage），只清 localStorage 不够——
    // 上次跑残留的画布会带着旧根节点文字，导致「根节点已改为 X」这条断言假失败。
    await page.evaluate(async () => {
      localStorage.clear();
      const dbs = await indexedDB.databases?.();
      await Promise.all(
        (dbs ?? []).map(
          (db) =>
            new Promise((resolve) => {
              const req = indexedDB.deleteDatabase(db.name);
              req.onsuccess = req.onerror = req.onblocked = () => resolve();
            })
        )
      );
    });
    await page.reload();
    await page.waitForSelector('.board-host-svg', { timeout: 20000 });
    await page.waitForTimeout(900);

    // 记录主进程收到的 defaultPath，并一律「取消」（不落盘，保持无副作用）
    await app.evaluate(({ dialog }) => {
      globalThis.__SAVE_CALLS__ = [];
      dialog.showSaveDialog = async (_win, opts) => {
        globalThis.__SAVE_CALLS__.push((opts && opts.defaultPath) || '');
        return { canceled: true };
      };
    });

    const vp = await page.locator('.viewport-container').boundingBox();
    const cx = Math.round(vp.x + vp.width / 2);
    const cy = Math.round(vp.y + vp.height / 2);

    // ---- 建一个思维导图并把根节点改成「结果清单」----
    await page.getByTitle('思维导图 — M').click();
    await page.waitForTimeout(300);
    await page.mouse.move(cx - 50, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 50, cy, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(1000);

    // 双击进入编辑在某些环境下不稳定（焦点没落到 contenteditable），
    // 改用属性工具栏的「编辑文字」按钮——这是项目里统一的显式入口。
    await page.locator('[plait-mind]').first().click({ force: true });
    await page.waitForTimeout(600);
    const editBtn = page.getByRole('button', { name: /编辑文字/ });
    if ((await editBtn.count()) > 0) {
      await editBtn.first().click({ force: true });
      await page.waitForTimeout(800);
    } else {
      await page.locator('[plait-mind]').first().dblclick({ force: true });
      await page.waitForTimeout(800);
    }
    // 全选当前段落内容再覆盖输入。
    // ⚠️ 不能用 `Control+A`：plait 的快捷键会拦截它（在全选与"选中所有元素"之间冲突），
    // 实测按下后并没有选中文本，输入变成追加。改用 DOM Range 直接选。
    await page.evaluate(() => {
      const ce = document.querySelector('[contenteditable="true"]');
      if (!ce) return;
      ce.focus();
      const range = document.createRange();
      range.selectNodeContents(ce);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
    await page.waitForTimeout(150);
    await page.keyboard.type('结果清单');
    await page.waitForTimeout(400);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(900);

    const rootText = await page.evaluate(() => {
      const b = window.__PLAIT_BOARD_FOR_TEST__;
      const mind = (b.children || []).find((e) => e.type === 'mind');
      const para = mind && mind.data && mind.data.topic;
      return para && para.children && para.children[0] ? para.children[0].text : null;
    });
    log(rootText === '结果清单', '根节点文字已改为「结果清单」', JSON.stringify(rootText));

    // 取消选中，避免导出只带选中元素
    await page.mouse.click(vp.x + 60, vp.y + vp.height - 60);
    await page.waitForTimeout(500);

    const takeCall = async () => {
      const calls = await app.evaluate(() => globalThis.__SAVE_CALLS__);
      return calls.length ? path.basename(calls[calls.length - 1]) : null;
    };

    // ---- ① 另存为 .drawnix ----
    await page.getByRole('button', { name: /应用菜单/ }).click();
    await page.waitForTimeout(500);
    await page.getByTestId('save-as-button').click({ force: true });
    await page.waitForTimeout(1500);
    const drawnixName = await takeCall();
    log(drawnixName === '结果清单.drawnix', '另存为默认文件名取根节点文字', `${drawnixName}`);

    // ---- ② 导出 SVG ----
    await page.getByRole('button', { name: /应用菜单/ }).click();
    await page.waitForTimeout(400);
    await page.getByText('导出图片', { exact: false }).first().click();
    await page.waitForTimeout(400);
    await page.getByText('SVG', { exact: false }).first().click();
    await page.waitForTimeout(1500);
    const svgName = await takeCall();
    log(svgName === '结果清单.svg', '导出 SVG 默认文件名取根节点文字', `${svgName}`);

    // ---- ③ 导出 PNG ----
    await page.getByRole('button', { name: /应用菜单/ }).click();
    await page.waitForTimeout(400);
    await page.getByText('导出图片', { exact: false }).first().click();
    await page.waitForTimeout(400);
    await page.getByText('PNG', { exact: false }).first().click();
    await page.waitForTimeout(1500);
    const pngName = await takeCall();
    log(pngName === '结果清单.png', '导出 PNG 默认文件名取根节点文字', `${pngName}`);

    // ---- ④ 空白画布仍要有合法文件名（不能变成 `.drawnix`）----
    await app.evaluate(() => {
      globalThis.__SAVE_CALLS__ = [];
    });
    await page.evaluate(() => (window.__PLAIT_BOARD_FOR_TEST__.children = []));
    await page.waitForTimeout(400);
    await page.getByRole('button', { name: /应用菜单/ }).click();
    await page.waitForTimeout(400);
    await page.getByTestId('save-as-button').click({ force: true });
    await page.waitForTimeout(1200);
    const emptyName = await takeCall();
    log(
      !!emptyName && /^[^\\/:*?"<>|]+\.drawnix$/.test(emptyName) && emptyName !== '.drawnix',
      '空画布退回到合法的兜底文件名',
      `${emptyName}`
    );
  } finally {
    await app.close();
  }
})().catch((e) => {
  console.error('验收异常：', e);
  process.exit(1);
});
