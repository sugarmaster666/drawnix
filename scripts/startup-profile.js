/**
 * 启动耗时归因：拆成「进程到窗口可见」和「窗口可见到画布可交互」两段。
 *
 * 目的是回答"为什么便携版要六七秒"——是 Electron 冷启动，
 * 还是首屏渲染被什么拖住了。
 */
const { _electron: electron } = require('playwright-core');
const path = require('node:path');

const desktopDir = path.resolve(__dirname, '..', 'apps', 'desktop');
const electronBinary = path.join(desktopDir, 'node_modules', 'electron', 'dist', 'electron.exe');

(async () => {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.NODE_ENV = 'production';

  const t0 = Date.now();
  const marks = {};

  const app = await electron.launch({
    executablePath: electronBinary,
    args: [desktopDir],
    cwd: desktopDir,
    env,
  });
  marks.launch = Date.now() - t0;

  const page = await app.firstWindow();
  marks.firstWindow = Date.now() - t0;

  await page.waitForLoadState('domcontentloaded');
  marks.domContentLoaded = Date.now() - t0;

  await page.waitForSelector('.board-host-svg', { timeout: 30000 });
  marks.canvasMounted = Date.now() - t0;

  // 真正可交互：工具栏按钮可点
  await page.waitForFunction(() => document.querySelectorAll('.tool-icon').length > 0, {
    timeout: 30000,
  });
  marks.interactive = Date.now() - t0;

  // 拿到渲染进程侧的性能时间线，看看脚本求值占了多久
  const perf = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    const paints = performance.getEntriesByType('paint').map((p) => ({
      name: p.name,
      t: Math.round(p.startTime),
    }));
    const scripts = performance
      .getEntriesByType('resource')
      .filter((r) => r.name.endsWith('.js'))
      .reduce((sum, r) => sum + (r.duration || 0), 0);
    return {
      domInteractive: nav ? Math.round(nav.domInteractive) : null,
      domComplete: nav ? Math.round(nav.domComplete) : null,
      paints,
      jsResourceCount: performance
        .getEntriesByType('resource')
        .filter((r) => r.name.endsWith('.js')).length,
      jsTotalDuration: Math.round(scripts),
      heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
    };
  });

  console.log('=== 进程级耗时 ===');
  for (const [k, v] of Object.entries(marks)) {
    console.log(`  ${k.padEnd(18)} ${v} ms`);
  }
  console.log('\n=== 渲染进程时间线 ===');
  console.log(`  domInteractive     ${perf.domInteractive} ms`);
  console.log(`  domComplete        ${perf.domComplete} ms`);
  console.log(`  JS 资源数          ${perf.jsResourceCount}`);
  console.log(`  JS 资源总耗时      ${perf.jsTotalDuration} ms`);
  console.log(`  JS 堆占用          ${perf.heapMB} MB`);
  for (const p of perf.paints) {
    console.log(`  paint ${p.name.padEnd(12)} ${p.t} ms`);
  }

  await app.close();

  // 记录归因结论
  const canvasGap = marks.canvasMounted - marks.firstWindow;
  console.log('\n=== 归因 ===');
  console.log(`  Electron 冷启动 + 窗口创建   ${marks.firstWindow} ms`);
  console.log(`  首屏渲染到画布挂载           ${canvasGap} ms`);
  console.log(`  总到可交互                   ${marks.interactive} ms`);
})().catch((error) => {
  console.error('测量失败：', error);
  process.exit(1);
});
