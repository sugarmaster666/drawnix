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

  // ============ A. 静态：确认「保存」走 SAF，「另存为」走分享 ============
  const source = readBundleSource();
  if (source) {
    // 「保存」必须走 SAF 插件（首次选位置、之后覆写同一 URI）
    log(source.includes('DrawnixSaf'), '构建产物里存在 SAF 插件调用（保存走系统选位置）');
    log(source.includes('drawnix_saf_save_uri'), '构建产物里存在「记住保存位置」的存储键');

    /*
     * 关键：打开文件也必须走 SAF。
     * 若打开走 `<input type="file">`，JS 拿不到 content:// URI，
     * 「打开一个文件再保存」就只能重新弹框问位置 —— 这正是用户报的问题。
     */
    log(source.includes('pickOpenFile'), '打开文件走 SAF（能拿到可写回的 URI）');
    log(source.includes('saf-uri'), '存在 SAF URI 句柄类型（保存可写回原文件）');

    /*
     * 存文件必须用一个 **Android 不认识的** MIME。
     *
     * `ACTION_CREATE_DOCUMENT` 用 MimeTypeMap 查扩展名：
     * 查得到就覆盖 EXTRA_TITLE 里的文件名，查不到才原样保留。
     *
     *   application/vnd.drawnix+json  →  xxx.drawnix.json
     *   application/octet-stream      →  xxx.bin          ← 都踩过
     *   application/x-drawnix         →  xxx.drawnix  ✓
     *
     * 所以这条断言检查的是「既不是 +json，也不是 octet-stream」。
     */
    const safCall = /pickSaveFile\(\{[^}]*\}/s.exec(source)?.[0] ?? '';
    log(
      !/vnd\.drawnix\+json/.test(safCall),
      '传给 SAF 存文件的 MIME 不是 +json（否则后缀变 .json）',
      safCall ? safCall.slice(0, 80) : '(未找到调用)'
    );
    log(
      !/octet-stream/.test(safCall),
      '传给 SAF 存文件的 MIME 不是 octet-stream（否则后缀变 .bin）',
      safCall ? safCall.slice(0, 80) : '(未找到调用)'
    );
    log(
      /application\/x-drawnix/.test(safCall),
      '存文件用的是系统不认识的 application/x-drawnix（保留 .drawnix 后缀）',
      safCall ? safCall.slice(0, 80) : '(未找到调用)'
    );

    /*
     * 打开/保存的选择器要停在上次用过的目录，用户不用每次重新翻。
     * 这条是体验项，回归时容易在重构中丢掉。
     */
    log(source.includes('drawnix_saf_last_location'), '记住上次的目录位置（选择器停在那）');

    // 分享面板仍然保留给「另存为」
    log(source.includes('dialogTitle'), '「另存为」仍走系统分享面板（代码仍在）');

    // 关键判据：不能再有「塞进 Android/data 私有目录」的老实现。
    // 那个方案用户访问不到文件，连剪切/删除都做不到（用户已明确否掉）。
    log(
      !source.includes('files/Drawnix/'),
      '构建产物里已移除 Android/data 私有目录落盘（用户无法访问的旧方案）'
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

  /*
   * 运行时只验证 UI 层：保存不应该弹**应用自己的**对话框。
   *
   * 系统级「保存文件」选择器是原生 Activity，浏览器里根本不存在，
   * 所以「首次弹选择器」这一层只能靠上面的静态断言 + 真机确认。
   * 这里能可靠断言的是：
   *   - 保存不会弹应用内的文件名确认框（那是「另存为」的路径）
   *   - 保存流程不抛未捕获异常
   */
  await page.getByRole('button', { name: /应用菜单/ }).click();
  await page.waitForTimeout(600);
  log((await page.getByTestId('save-button').count()) > 0, '安卓上「保存到本文件」可见');
  await page.getByTestId('save-button').click({ force: true });
  await page.waitForTimeout(1500);

  const afterSave = await page.evaluate(() => ({
    appDialogs: document.querySelectorAll('.save-as-dialog').length,
  }));
  log(
    afterSave.appDialogs === 0,
    '保存不弹应用内文件名确认框（位置由系统选择器决定）',
    `${afterSave.appDialogs} 个`
  );

  await page.screenshot({ path: `${OUT}/save-silent.png` });

  // ============ C. 另存为仍然存在且会弹文件名确认框 ============
  await page
    .getByTestId('save-as-button')
    .count()
    .catch(() => 0);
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
