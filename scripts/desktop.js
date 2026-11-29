/**
 * 把 web 构建产物同步进桌面壳，再交给 electron / electron-builder。
 *
 * 为什么需要这一步：Electron 用 file:// 加载页面，必须让 index.html 与 assets
 * 处在同一目录树内，且资源引用是相对路径（vite base: './' 已保证）。
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const webDist = path.join(root, 'dist', 'apps', 'web');
const desktopDir = path.join(root, 'apps', 'desktop');
const rendererDir = path.join(desktopDir, 'renderer');

const syncRenderer = () => {
  if (!fs.existsSync(path.join(webDist, 'index.html'))) {
    throw new Error(`Web 产物不存在：${webDist}\n请先运行 npm run build:web`);
  }
  fs.rmSync(rendererDir, { recursive: true, force: true });
  fs.mkdirSync(rendererDir, { recursive: true });
  fs.cpSync(webDist, rendererDir, { recursive: true });
  console.log(`已同步渲染进程资源 -> ${path.relative(root, rendererDir)}`);
};

const run = (command, args, options = {}) => {
  execFileSync(command, args, {
    cwd: desktopDir,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    ...options,
  });
};

const main = () => {
  const mode = process.argv[2] || 'build';
  const target = process.argv[3];

  // 只同步渲染资源就退出：供 desktop-smoke 等脚本做前置，
  // 避免为了拿 renderer/ 而被迫跑完整打包（会下载 Electron 且可能超时）
  if (mode === 'sync') {
    syncRenderer();
    console.log('渲染资源已就绪，可直接运行验证脚本。');
    return;
  }

  syncRenderer();

  if (mode === 'dev') {
    // 开发模式走 vite dev server，主页由 DRAWNIX_DEV_URL 指定
    run('npx', ['electron', '.'], {
      env: { ...process.env, NODE_ENV: 'development' },
    });
    return;
  }

  const builderArgs = ['electron-builder', '--config', 'electron-builder.json'];
  if (target) {
    builderArgs.push(`--${target}`);
  }
  run('npx', builderArgs);
};

main();
