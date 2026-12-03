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

/** electron-builder.json 的 `directories.output`，两者必须一致 */
const builderOutputDir = path.join(root, 'dist', 'desktop');

/** 仓库根的 release/：发版时把桌面端与 APK 收在一处（已被 .gitignore 忽略） */
const releaseDir = path.join(root, 'release');

const syncRenderer = () => {
  if (!fs.existsSync(path.join(webDist, 'index.html'))) {
    throw new Error(`Web 产物不存在：${webDist}\n请先运行 npm run build:web`);
  }
  fs.rmSync(rendererDir, { recursive: true, force: true });
  fs.mkdirSync(rendererDir, { recursive: true });
  fs.cpSync(webDist, rendererDir, { recursive: true });
  console.log(`已同步渲染进程资源 -> ${path.relative(root, rendererDir)}`);
};

/**
 * 把本次打出来的安装包收进 release/。
 *
 * 为什么只在脚本里做、不让人手动拷：以前 `dist/desktop/` 才是产物真身，
 * `release/` 靠人工复制，结果出现过「release/ 里的 exe 还是上周的，
 * 但看起来一切正常」——发给别人装的是旧版，没人发现。
 * android 那边（`scripts/android-build.js`）早就这么收了，这里补齐。
 *
 * **只拷本次真正产出的文件**：用构建开始时间做分界，
 * 而不是把 `dist/desktop/*.exe` 全搬一遍。
 * 否则改了版本号重新打包后，上一版的 exe 会被一起复制进 release/，
 * 用户还是分不清哪个是新的。
 */
const collectArtifacts = (since) => {
  if (!fs.existsSync(builderOutputDir)) {
    return [];
  }
  return (
    fs
      .readdirSync(builderOutputDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.exe'))
      // NSIS 打包过程中会生成 `Drawnix-x.y.z-win-x64.__uninstaller.exe`，
      // 那是安装包里嵌的卸载器，不是给用户的产物
      .filter((entry) => !entry.name.includes('__uninstaller'))
      .map((entry) => path.join(builderOutputDir, entry.name))
      .filter((file) => fs.statSync(file).mtimeMs >= since)
  );
};

const publishToRelease = (since) => {
  const artifacts = collectArtifacts(since);
  if (artifacts.length === 0) {
    console.warn('\n⚠️  没在 dist/desktop 找到本次产出的安装包，release/ 未更新。');
    return;
  }
  fs.mkdirSync(releaseDir, { recursive: true });
  console.log('\n安装包产物：');
  for (const artifact of artifacts) {
    const dest = path.join(releaseDir, path.basename(artifact));
    fs.copyFileSync(artifact, dest);
    const size = (fs.statSync(dest).size / 1024 / 1024).toFixed(1);
    console.log(`  ${path.relative(root, dest)}  (${size} MB)`);
  }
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
  // 留一点余量：有些文件系统的时间戳精度只到秒
  const buildStartedAt = Date.now() - 1000;
  run('npx', builderArgs);
  publishToRelease(buildStartedAt);
};

main();
