/**
 * Android release APK 构建。
 *
 * 签名策略：优先用仓库里的 debug keystore（CI / 本地都能复现），
 * 用户想正式发布时用 DRAWNIX_KEYSTORE 等环境变量覆盖。
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const androidDir = path.join(root, 'android');

const findJavaHome = () => {
  if (process.env.JAVA_HOME && fs.existsSync(path.join(process.env.JAVA_HOME, 'bin'))) {
    return process.env.JAVA_HOME;
  }
  return undefined;
};

/**
 * 找一个可直接执行的 Gradle：
 * 1. 环境变量 DRAWNIX_GRADLE_HOME
 * 2. ~/.gradle/wrapper/dists 下已解压且带 .ok 标记的版本（跳过半下载的）
 * 3. 回落工程自带的 gradlew（需要能联网下载发行版）
 */
const findLocalGradle = () => {
  if (process.env.DRAWNIX_GRADLE_HOME) {
    return { home: process.env.DRAWNIX_GRADLE_HOME, source: 'DRAWNIX_GRADLE_HOME' };
  }
  const distsRoot = path.join(os.homedir(), '.gradle', 'wrapper', 'dists');
  if (!fs.existsSync(distsRoot)) return null;

  const candidates = [];
  for (const distName of fs.readdirSync(distsRoot)) {
    const distDir = path.join(distsRoot, distName);
    if (!fs.statSync(distDir).isDirectory()) continue;
    for (const hashDir of fs.readdirSync(distDir)) {
      const inner = path.join(distDir, hashDir);
      let entries;
      try {
        entries = fs.readdirSync(inner, { withFileTypes: true });
      } catch {
        continue;
      }
      // 只有存在 *.zip.ok 的才算完整解压
      const isComplete = entries.some((e) => e.isFile() && e.name.endsWith('.zip.ok'));
      if (!isComplete) continue;
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const home = path.join(inner, entry.name);
        const bin = path.join(home, 'bin', process.platform === 'win32' ? 'gradle.bat' : 'gradle');
        if (fs.existsSync(bin)) {
          candidates.push({ home, version: entry.name });
        }
      }
    }
  }
  if (candidates.length === 0) return null;
  // AGP 8.x 不兼容 Gradle 9，只接受 8.x；同大版本内取最高的
  const compatible = candidates.filter((c) => c.version.startsWith('gradle-8.'));
  const pool = compatible.length > 0 ? compatible : candidates;
  pool.sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
  return { home: pool[0].home, source: 'wrapper-cache' };
};

const main = () => {
  if (
    !fs.existsSync(path.join(androidDir, 'gradlew.bat')) &&
    !fs.existsSync(path.join(androidDir, 'gradlew'))
  ) {
    throw new Error(`Android 工程未初始化：${androidDir}\n请先运行 npx cap add android`);
  }

  const isWindows = process.platform === 'win32';

  const env = { ...process.env };
  const javaHome = findJavaHome();
  if (javaHome) {
    env.JAVA_HOME = javaHome;
  }

  // 离线优先：本机已缓存的 Gradle 比联网拉发行版可靠得多
  const localGradle = findLocalGradle();
  let gradleCmd;
  let gradleCwd = androidDir;
  if (localGradle) {
    gradleCmd = path.join(localGradle.home, 'bin', isWindows ? 'gradle.bat' : 'gradle');
    console.log(`使用本地 Gradle（${localGradle.source}）：${localGradle.home}`);
  } else {
    gradleCmd = isWindows ? 'gradlew.bat' : './gradlew';
    gradleCwd = androidDir;
    console.log('未找到本地 Gradle，回落到 gradlew（需要联网下载发行版）');
  }

  const args = ['assembleRelease', '--no-daemon', '--console=plain'];

  // 有正式签名环境变量时透传，否则保持工程默认（debug 签名）
  const keystore = process.env.DRAWNIX_KEYSTORE;
  if (keystore) {
    args.push(
      `-Pandroid.injected.signing.store.file=${path.resolve(keystore)}`,
      `-Pandroid.injected.signing.store.password=${process.env.DRAWNIX_KEYSTORE_PASSWORD || ''}`,
      `-Pandroid.injected.signing.key.alias=${process.env.DRAWNIX_KEY_ALIAS || ''}`,
      `-Pandroid.injected.signing.key.password=${process.env.DRAWNIX_KEY_PASSWORD || ''}`
    );
  }

  execFileSync(gradleCmd, args, {
    cwd: gradleCwd,
    stdio: 'inherit',
    env,
    shell: isWindows,
  });

  const apkDir = path.join(androidDir, 'app', 'build', 'outputs', 'apk');
  const collect = (dir) => {
    const out = [];
    if (!fs.existsSync(dir)) return out;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...collect(full));
      else if (entry.name.endsWith('.apk')) out.push(full);
    }
    return out;
  };

  const apks = collect(apkDir);
  if (apks.length === 0) {
    throw new Error('构建完成但没找到 APK 产物');
  }

  // 统一把产物收进仓库根的 release/（与桌面端 exe 放一起，已被 .gitignore 忽略）。
  // 以前只在 build/outputs 里留一份，发版时容易忘了复制或复制到别处。
  const releaseDir = path.join(root, 'release');
  fs.mkdirSync(releaseDir, { recursive: true });

  console.log('\nAPK 产物：');
  for (const apk of apks) {
    const dest = path.join(releaseDir, path.basename(apk));
    fs.copyFileSync(apk, dest);
    const size = (fs.statSync(dest).size / 1024 / 1024).toFixed(1);
    console.log(`  ${path.relative(root, dest)}  (${size} MB)`);
  }
};

main();
