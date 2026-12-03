/**
 * 桌面端「保存 / 另存为」体验验收。
 *
 * 用户反馈两条：
 *   1. 另存为的默认文件夹是写死的（系统「文档」），每次都要重新翻一遍；
 *   2. 保存成功没有任何提示 —— 按了 Ctrl+S 画布毫无变化，不知道到底存没存。
 *
 * 断言的是**主进程真正传给 dialog 的 defaultPath** 与**界面上真实出现的 toast**，
 * 不是渲染进程自己算出来的中间值 —— 中间值对了但没传下去、或者 toast 只是
 * 在 state 里存在但没渲染，都一样是坏的。
 *
 * 用独立的 `--user-data-dir`：位置记忆写在 userData 下的 save-location.json，
 * 复用默认目录会被上一次跑的结果污染。
 */
const { _electron: electron } = require('playwright-core');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const desktopDir = path.resolve(__dirname, '..', 'apps', 'desktop');
const electronBinary = path.join(desktopDir, 'node_modules', 'electron', 'dist', 'electron.exe');

const log = (ok, label, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
  if (!ok) process.exitCode = 1;
};

/** 读界面上真实渲染出来的 toast（不是 appState 里的） */
const readToast = (page) =>
  page.evaluate(() => {
    const element = document.querySelector('.drawnix-toast');
    return element ? { text: element.textContent, className: element.className } : null;
  });

const clearToast = (page) =>
  page.evaluate(() => {
    const element = document.querySelector('.drawnix-toast');
    if (element) {
      element.remove();
    }
  });

(async () => {
  const env = { ...process.env };
  // ELECTRON_RUN_AS_NODE 会让 Electron 退化成纯 Node，必须清掉
  delete env.ELECTRON_RUN_AS_NODE;
  env.NODE_ENV = 'production';

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drawnix-loc-'));
  const customDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drawnix-custom-'));
  const targetInCustomDir = path.join(customDir, '结果清单.drawnix');

  const app = await electron.launch({
    executablePath: electronBinary,
    args: [desktopDir, `--user-data-dir=${userDataDir}`],
    cwd: desktopDir,
    env,
  });

  try {
    const page = await app.firstWindow();
    await page.waitForSelector('.board-host-svg', { timeout: 20000 });
    // 应用会持久化上次的画布与工具状态，清干净保证从默认状态开始
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.waitForSelector('.board-host-svg', { timeout: 20000 });
    await page.waitForTimeout(900);

    const documentsDir = await app.evaluate(({ app: electronApp }) =>
      electronApp.getPath('documents')
    );

    // 第一次保存落到「自定义目录」，之后要能记住那里
    await app.evaluate(({ dialog }, firstTarget) => {
      globalThis.__SAVE_CALLS__ = [];
      globalThis.__NEXT_PATH__ = firstTarget;
      dialog.showSaveDialog = async (_win, options) => {
        globalThis.__SAVE_CALLS__.push((options && options.defaultPath) || '');
        const next = globalThis.__NEXT_PATH__;
        // 没给目标路径 = 用户取消（不落盘，保持无副作用）
        return next ? { canceled: false, filePath: next } : { canceled: true };
      };
    }, targetInCustomDir);

    const viewport = await page.locator('.viewport-container').boundingBox();
    const cx = Math.round(viewport.x + viewport.width / 2);
    const cy = Math.round(viewport.y + viewport.height / 2);

    // 建一个思维导图，让画布非空、文件名有内容
    await page.getByTitle('思维导图 — M').click();
    await page.waitForTimeout(300);
    await page.mouse.move(cx - 60, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 60, cy, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(1000);
    await page.keyboard.type('结果清单');
    await page.waitForTimeout(500);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(700);

    const readSaveCalls = () => app.evaluate(() => globalThis.__SAVE_CALLS__);

    // ---- ① 首次另存为：还没有任何记忆，应停在系统文档目录 ----
    await page.getByRole('button', { name: /应用菜单/ }).click();
    await page.waitForTimeout(500);
    await page.getByTestId('save-as-button').click({ force: true });
    await page.waitForTimeout(1800);

    let calls = await readSaveCalls();
    log(calls.length === 1, '首次另存为弹出了保存对话框', `${calls.length} 次`);
    log(
      calls.length === 1 && path.dirname(calls[0]) === documentsDir,
      '首次另存为停在系统文档目录（还没有记忆）',
      calls[0]
    );
    log(
      fs.existsSync(targetInCustomDir),
      '文件真实落盘',
      `${fs.statSync(targetInCustomDir).size} 字节`
    );

    const toastAfterSaveAs = await readToast(page);
    log(
      !!toastAfterSaveAs && /已另存为/.test(toastAfterSaveAs.text),
      '另存为成功有可见提示',
      JSON.stringify(toastAfterSaveAs && toastAfterSaveAs.text)
    );

    // ---- ② 再点一次另存为：默认目录应变成刚才落盘的目录 ----
    await page.waitForTimeout(900);
    await clearToast(page);
    await app.evaluate(() => {
      globalThis.__NEXT_PATH__ = null; // 这次让用户"取消"，不改动任何文件
    });
    await page.getByRole('button', { name: /应用菜单/ }).click();
    await page.waitForTimeout(500);
    await page.getByTestId('save-as-button').click({ force: true });
    await page.waitForTimeout(1600);

    calls = await readSaveCalls();
    log(calls.length === 2, '第二次弹出保存对话框', `${calls.length} 次`);
    log(
      calls.length === 2 && path.dirname(calls[1]) === customDir,
      '默认目录记住了上次保存的位置',
      calls[1]
    );

    // ---- ③ 用户取消时不能提示「已保存」----
    await page.waitForTimeout(1500);
    const toastAfterCancel = await readToast(page);
    log(
      toastAfterCancel === null || !/已(保存|另存为)/.test(toastAfterCancel.text),
      '用户取消后不误报保存成功',
      JSON.stringify(toastAfterCancel && toastAfterCancel.text)
    );

    // ---- ④ Ctrl+S 必须有提示（就是用户报的那条）----
    await clearToast(page);
    await page.mouse.click(cx, cy);
    await page.waitForTimeout(500);
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(1800);
    const toastAfterHotkey = await readToast(page);
    log(
      !!toastAfterHotkey && /已保存/.test(toastAfterHotkey.text),
      'Ctrl+S 有可见提示',
      JSON.stringify(toastAfterHotkey && toastAfterHotkey.text)
    );
    log(
      !!toastAfterHotkey && /结果清单/.test(toastAfterHotkey.text),
      '提示里带上了落盘文件名（用户能确认存到哪）',
      JSON.stringify(toastAfterHotkey && toastAfterHotkey.text)
    );

    // ---- ⑤ 位置记忆真的持久化了（跨会话可用）----
    const locationFile = path.join(userDataDir, 'save-location.json');
    log(fs.existsSync(locationFile), '位置记忆写入 userData', locationFile);
    if (fs.existsSync(locationFile)) {
      const parsed = JSON.parse(fs.readFileSync(locationFile, 'utf8'));
      log(
        parsed.lastSaveDir === customDir,
        '记忆内容是上次真正落盘的目录',
        String(parsed.lastSaveDir)
      );
    }
  } finally {
    await app.close();
    for (const directory of [userDataDir, customDir]) {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
})().catch((error) => {
  console.error('验收异常：', error);
  process.exit(1);
});
