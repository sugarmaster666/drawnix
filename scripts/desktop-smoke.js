/**
 * Electron 端到端冒烟测试（无头驱动真实应用）。
 *
 * 覆盖三个最容易在封装时踩坑的点：
 *  1. 渲染进程安全策略：contextIsolation 生效、nodeIntegration 关闭、preload 桥可用
 *  2. 文件 IPC：保存 -> 读回 -> 校验内容
 *  3. 外链：不能在应用内导航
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

(async () => {
  // ELECTRON_RUN_AS_NODE 会让 Electron 退化成纯 Node，必须清掉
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
    await page.waitForLoadState('domcontentloaded');

    // 1. 渲染进程安全边界
    const security = await page.evaluate(() => ({
      hasRequire: typeof require !== 'undefined',
      hasProcess: typeof process !== 'undefined',
      bridgeKind: window.__DRAWNIX_HOST__ && window.__DRAWNIX_HOST__.kind,
      bridgePlatform: window.__DRAWNIX_HOST__ && window.__DRAWNIX_HOST__.platform,
      hasOpenFile: typeof (window.__DRAWNIX_HOST__ || {}).openFile === 'function',
      hasSaveFile: typeof (window.__DRAWNIX_HOST__ || {}).saveFile === 'function',
    }));
    log(security.hasRequire === false, '渲染进程没有 require（nodeIntegration 已关闭）');
    log(security.hasProcess === false, '渲染进程没有 process（上下文已隔离）');
    log(security.bridgeKind === 'desktop', 'preload 桥已注入', `kind=${security.bridgeKind}`);
    log(security.hasOpenFile && security.hasSaveFile, '桥暴露了 openFile / saveFile');

    // 2. 画布是否真的渲染出来了（等 React 挂载完成，localforage 初始化是异步的）
    await page.waitForSelector('.board-host-svg', { timeout: 20000 }).catch(() => undefined);
    const canvas = await page.evaluate(() => {
      const svg = document.querySelector('.board-host-svg');
      const drawnix = document.querySelector('.drawnix');
      return {
        hasSvg: !!svg,
        hasRoot: !!drawnix,
        toolbarCount: document.querySelectorAll('.tool-icon').length,
      };
    });
    log(canvas.hasRoot && canvas.hasSvg, '画布 SVG 已渲染');
    log(canvas.toolbarCount > 0, '工具栏按钮已渲染', `${canvas.toolbarCount} 个`);

    // 3. 直接调 IPC 走一遍保存 -> 读回
    const targetPath = path.join(os.tmpdir(), `drawnix-smoke-${Date.now()}.drawnix`);
    const payload = JSON.stringify({
      type: 'drawnix',
      version: 1,
      elements: [],
      viewport: { zoom: 1 },
    });

    const saveResult = await page.evaluate(
      async ({ filePath, data }) => {
        return window.__DRAWNIX_HOST__.saveFile({
          fileName: 'smoke.drawnix',
          data,
          filePath,
        });
      },
      { filePath: targetPath, data: Buffer.from(payload).toString('base64') }
    );
    log(
      saveResult && saveResult.canceled === false && saveResult.filePath === targetPath,
      'saveFile IPC 返回写入路径',
      String(saveResult && saveResult.filePath)
    );

    const bytes = fs.readFileSync(targetPath, 'utf8');
    log(bytes === payload, '写入内容与预期一致', `${bytes.length} 字节`);
    fs.rmSync(targetPath, { force: true });

    // 4. 窗口数量：外链不能开新 Electron 窗口
    const windowCountBefore = app.windows().length;
    await page.evaluate(() => {
      const a = document.createElement('a');
      a.href = 'https://example.com/should-not-open-in-app';
      a.target = '_blank';
      a.textContent = 'x';
      document.body.appendChild(a);
      a.click();
      a.remove();
    });
    await page.waitForTimeout(800);
    log(
      app.windows().length === windowCountBefore,
      '外链没有在应用内开新窗口',
      `${windowCountBefore} -> ${app.windows().length}`
    );

    console.log('\n冒烟测试结束');
  } finally {
    await app.close();
  }
})().catch((error) => {
  console.error('冒烟测试异常：', error);
  process.exit(1);
});
