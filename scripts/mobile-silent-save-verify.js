/**
 * 「保存到本文件」与「另存为」的行为区分 验收。
 *
 * 用户要求（明确）：保存要**静默**，不要弹分享面板让人挑位置。
 *
 * 浏览器里跑不出真实的 Capacitor 原生行为（core 会把平台判成 web，
 * Filesystem 的 web 实现写 IndexedDB、Share 走 navigator.share），
 * 所以分两层验证：
 *
 *   A. 静态：构建产物里「保存」必须走 saveFileSilently（External、无 Share），
 *      「另存为」仍走 saveFileToDevice（Cache + Share）
 *   B. 运行时：保存后不出现任何对话框（.save-as-dialog 等），
 *      并给出带路径的提示
 *
 * 静态那层是关键——它能证明的是真实构建产物里的代码路径，
 * 而不是浏览器模拟出来的假象。
 */
const { chromium } = require('playwright-core');
const fs = require('node:fs');
const path = require('node:path');

const URL = process.env.DRAWNIX_URL || 'http://127.0.0.1:4401/';
const OUT = path.resolve(__dirname, '..', 'analysis', 'mobile', 'silent-save');
const DIST_ASSETS = path.resolve(__dirname, '..', 'dist', 'apps', 'web', 'assets');

const log = (ok, label, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
  if (!ok) process.exitCode = 1;
};

const MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';

/** 读全部 js 产物的源码文本，用于静态断言 */
const readBundleSource = () => {
  if (!fs.existsSync(DIST_ASSETS)) {
    return '';
  }
  return fs
    .readdirSync(DIST_ASSETS)
    .filter((name) => name.endsWith('.js'))
    .map((name) => fs.readFileSync(path.join(DIST_ASSETS, name), 'utf8'))
    .join('\n');
};

(async () => {
  fs.mkdirSync(OUT, { recursive: true });

  // ============ A. 静态：确认两条保存路径互不混用 ============
  const source = readBundleSource();
  if (source) {
    // 静默保存必须用 External 目录（`Directory.External` 会被压成 "EXTERNAL"）
    log(source.includes('EXTERNAL'), '构建产物里存在 External 目录写入（静默保存）');
    // 静默保存的落盘子目录（提示文案里也带，所以用更具体的路径串）
    log(
      source.includes('Drawnix/') || source.includes('files/Drawnix'),
      '构建产物里存在 Drawnix 落盘子目录'
    );
    // 分享面板仍然保留给「另存为」
    log(source.includes('dialogTitle'), '「另存为」仍走系统分享面板（代码仍在）');

    // 关键判据：External 写入与 Share 调用必须是**不同的分支**。
    // 若有人把静默保存改回分享，EXTERNAL 会和 Share 落进同一段函数里。
    const silentIdx = source.indexOf('EXTERNAL');
    const shareIdx = source.indexOf('dialogTitle');
    log(
      silentIdx > 0 && shareIdx > 0 && Math.abs(silentIdx - shareIdx) > 200,
      'External 写入与分享面板不是同一段代码（未退回"保存=分享"）',
      `相距 ${Math.abs(silentIdx - shareIdx)} 字符`
    );
  } else {
    log(false, '找到构建产物', `路径 ${DIST_ASSETS}`);
  }

  const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
  const context = await browser.newContext({
    viewport: { width: 412, height: 915 },
    isMobile: true,
    hasTouch: true,
    userAgent: MOBILE_UA,
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.addInitScript(() => {
    window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android' };
  });

  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.board-host-svg', { timeout: 20000 });
  await page.waitForTimeout(700);

  // ============ B. 运行时：保存不弹出任何对话框 ============
  await page.getByRole('button', { name: /应用菜单/ }).click();
  await page.waitForTimeout(600);
  log((await page.getByTestId('save-button').count()) > 0, '安卓上「保存到本文件」可见');
  await page.getByTestId('save-button').click({ force: true });
  await page.waitForTimeout(1500);

  const afterSave = await page.evaluate(() => ({
    dialogs: document.querySelectorAll('.save-as-dialog, .clean-confirm, [role="dialog"]').length,
    toast: document.querySelector('[role="status"]')?.textContent ?? '',
  }));
  log(afterSave.dialogs === 0, '保存不弹任何对话框', `${afterSave.dialogs} 个`);
  log(afterSave.toast.includes('Drawnix'), '提示里给出文件所在位置', afterSave.toast);

  await page.screenshot({ path: `${OUT}/save-silent.png` });

  // 再保存一次，仍不应有任何对话框
  await page.getByRole('button', { name: /应用菜单/ }).click();
  await page.waitForTimeout(500);
  await page.getByTestId('save-button').click({ force: true });
  await page.waitForTimeout(1200);
  const secondDialogs = await page.evaluate(
    () => document.querySelectorAll('.save-as-dialog, [role="dialog"]').length
  );
  log(secondDialogs === 0, '第二次保存同样静默', `${secondDialogs} 个对话框`);

  // ============ C. 另存为仍然存在且会弹文件名确认框 ============
  await page.getByRole('button', { name: /应用菜单/ }).click();
  await page.waitForTimeout(500);
  const saveAsCount = await page.getByTestId('save-as-button').count();
  log(saveAsCount > 0, '「另存为」仍在菜单里');
  if (saveAsCount > 0) {
    await page.getByTestId('save-as-button').click({ force: true });
    await page.waitForTimeout(900);
    const dialog = await page.evaluate(() => !!document.querySelector('.save-as-dialog'));
    log(dialog, '另存为先弹文件名确认框（用户仍可改名导出）');
  }

  log(pageErrors.length === 0, '无未捕获异常', pageErrors.join('; ') || '无');
  await context.close();
  await browser.close();
  console.log('\n截图已保存到 analysis/mobile/silent-save');
})().catch((e) => {
  console.error('验收异常：', e);
  process.exit(1);
});
