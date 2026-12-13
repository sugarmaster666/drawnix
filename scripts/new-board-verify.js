/**
 * 「新建画布」验收。
 *
 * ## 这个功能要解决的真实隐患
 *
 * 原来只有「清除画布」：它只清内容、**不动 fileHandle**。
 * 于是清空后点「保存到本文件」会把空画布直接覆写进原文件，原内容永久丢失。
 *
 * 所以「新建」必须做到两件事：
 *   1. 清空画布内容
 *   2. **解除与原文件的关联**（fileHandle = null）
 *
 * 第 2 条是本脚本的重点：它才是真正防丢数据的那一半。
 *
 * ## 断言策略
 *
 * 句柄是内部状态，UI 上看不见。这里通过「保存时会走哪条路」间接验证：
 * - 有关联 → 「保存到本文件」直接覆写，不弹文件名对话框
 * - 无关联 → 走「另存为」语义，会弹文件名/位置选择
 *
 * 用 Playwright 的 File System Access API 替身（`showSaveFilePicker`）计数，
 * 直接观察保存动作是否要求新位置。
 */
const { chromium } = require('playwright-core');
const path = require('node:path');

const URL = process.env.DRAWNIX_URL || 'http://127.0.0.1:4401/';
const OUT = path.resolve(__dirname, '..', 'analysis', 'new-board');

const log = (ok, label, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
  if (!ok) process.exitCode = 1;
};

/** 在页面里装一个 showSaveFilePicker 替身，统计它被调用了几次 */
const installSavePickerSpy = async (page) => {
  await page.addInitScript(() => {
    window.__SAVE_PICKER_CALLS__ = 0;
    /**
     * 替身要**返回一个可写的句柄**，而不是直接抛 AbortError。
     *
     * 因为测试必须先「真的保存一次」建立起文件关联（fileHandle 非 null），
     * 后面才能验证「新建会不会解除这个关联」。
     * 若这里直接抛取消，fileHandle 永远是 null，
     * 那「新建后保存要求新位置」这条断言就恒真、抓不到任何回归
     * （这个漏洞是反向验证时发现的）。
     */
    window.showSaveFilePicker = async () => {
      window.__SAVE_PICKER_CALLS__ += 1;
      return {
        kind: 'file',
        name: 'test.drawnix',
        /**
         * 必须有 getFile()。
         *
         * browser-fs-access 每次保存前会先 `await handle.getFile()` 校验句柄：
         * ```
         * if (handle) try { await handle.getFile() } catch { handle = null }
         * ```
         * 替身缺这个方法就会校验失败、句柄被丢弃，于是每次都重新弹选择器，
         * 「已有关联就不再问位置」这条断言永远为假 —— 测试会变成假阳性。
         */
        getFile: async () => new Blob(['{}'], { type: 'application/json' }),
        /**
         * 必须返回真正的 WritableStream。
         *
         * Blob 带 `stream()` 方法，browser-fs-access 走的是 `blob.stream().pipeTo(writable)`，
         * 给一个只有 write/close 的普通对象会直接抛错（表现为「保存失败，请重试」）。
         */
        createWritable: async () =>
          new WritableStream({
            write() {
              /* 丢弃写入内容，测试只关心调用序列 */
            },
            close() {
              /* noop */
            },
          }),
      };
    };
  });
};

const openAppMenu = async (page) => {
  await page.getByRole('button', { name: /应用菜单|App menu|menu/i }).click();
  await page.waitForTimeout(500);
};

/** 建一个带内容的思维导图，让「有内容」的确认分支能被触发 */
const createContent = async (page) => {
  await page.locator('input[type="radio"][aria-label*="思维导图"]').click({ force: true });
  await page.waitForTimeout(400);
  const box = await page.locator('.viewport-container').boundingBox();
  const cx = Math.round(box.x + box.width / 2);
  const cy = Math.round(box.y + 250);
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 60, cy + 20, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(900);
};

(async () => {
  require('node:fs').mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await installSavePickerSpy(page);

  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.board-host-svg', { timeout: 20000 });
  await page.waitForTimeout(700);

  // ---------- 1. 菜单里有「新建画布」 ----------
  await openAppMenu(page);
  const newBtn = page.getByTestId('new-board-button');
  log((await newBtn.count()) > 0, '菜单里有「新建画布」');
  log((await page.getByTestId('reset-button').count()) > 0, '「清除画布」仍然保留（两者并存）');

  // ---------- 2. 空画布：直接新建，不弹确认 ----------
  await newBtn.click({ force: true });
  await page.waitForTimeout(700);
  const emptyConfirm = await page.evaluate(() => !!document.querySelector('.clean-confirm'));
  log(!emptyConfirm, '空画布时新建不弹确认框（不打扰）');

  // ---------- 3. 有内容：先保存一次，建立「与原文件的关联」 ----------
  await createContent(page);
  const beforeCount = await page.evaluate(
    () => (window.__PLAIT_BOARD_FOR_TEST__?.children || []).length
  );
  log(beforeCount > 0, '已创建内容', `${beforeCount} 个元素`);

  await openAppMenu(page);
  await page.getByTestId('save-button').click({ force: true });
  await page.waitForTimeout(1200);
  const callsAfterFirstSave = await page.evaluate(() => window.__SAVE_PICKER_CALLS__ || 0);
  log(callsAfterFirstSave > 0, '首次保存已建立文件关联', `选择器调用 ${callsAfterFirstSave} 次`);

  /*
   * 关键前提：此时 fileHandle 非 null。
   * 若「保存到本文件」再点一次不弹选择器，就证明确实有关联。
   * 这条是后面「新建解除关联」断言有效性的基础。
   */
  await openAppMenu(page);
  await page.getByTestId('save-button').click({ force: true });
  await page.waitForTimeout(1000);
  const callsAfterSecondSave = await page.evaluate(() => window.__SAVE_PICKER_CALLS__ || 0);
  log(
    callsAfterSecondSave === callsAfterFirstSave,
    '有关联时再次保存直接覆写、不再要求选位置',
    `选择器调用 ${callsAfterFirstSave} → ${callsAfterSecondSave}`
  );

  /*
   * 句柄必须被真正记住，否则「再次保存」会重新走首存流程。
   *
   * 安卓上这条尤其关键：`saveWithFeedback` 若把 silent 算成 false
   * （曾经写成 `!fileHandle && isCapacitor()`），有句柄时反而走
   * 「另存为」分支、每次都弹选文件夹界面。
   */
  const handleStored = await page.evaluate(() => {
    const board = window.__PLAIT_BOARD_FOR_TEST__;
    return !!board?.appState?.fileHandle;
  });
  log(handleStored, '保存后句柄已记住（下次保存才能静默覆写）');

  // ---------- 4. 有内容时新建：弹确认框，且文案是「新建」不是「清除」 ----------
  await openAppMenu(page);
  await page.getByTestId('new-board-button').click({ force: true });
  await page.waitForTimeout(600);
  const dialogShown = await page.evaluate(() => !!document.querySelector('.clean-confirm'));
  log(dialogShown, '有内容时新建会弹确认框（防误点丢内容）');

  const titleText = await page.evaluate(
    () => document.querySelector('.clean-confirm__title')?.textContent ?? ''
  );
  log(/新建/.test(titleText), '确认框标题是「新建」而非「清除」', titleText);

  const descText = await page.evaluate(
    () => document.querySelector('.clean-confirm__description')?.textContent ?? ''
  );
  log(/原文件|覆盖/.test(descText), '确认框说明了「不会覆盖原文件」这一点', descText.slice(0, 40));

  await page.screenshot({ path: `${OUT}/new-board-confirm.png` });

  // ---------- 5. 确认后：画布清空 ----------
  await page.getByTestId('new-board-confirm-ok').click({ force: true });
  await page.waitForTimeout(800);
  const afterCount = await page.evaluate(
    () => (window.__PLAIT_BOARD_FOR_TEST__?.children || []).length
  );
  log(afterCount === 0, '确认后画布已清空', `${afterCount} 个元素`);

  // ---------- 6. 核心：新建后保存必须要求新位置（关联已被解除） ----------
  /*
   * 直接检查平台层的「记住的保存位置」是否被清掉。
   *
   * 这是 Android 特有的状态：SAF 的 URI 存在 localStorage 里，
   * **只看 appState.fileHandle 是看不见的**。
   * 曾经只清了 fileHandle，结果安卓上「新建 → 保存」静默写进上一个文件，
   * 用户以为新建了，实际把原文件覆盖了。
   *
   * 浏览器路径不会写这个键，所以先人为塞一个假 URI 再新建，
   * 才能验证「新建确实会清它」——否则这条断言恒真、抓不到回归。
   */
  const fakeUri = 'content://com.android.providers.media.documents/document/document%3A999';
  await page.evaluate((uri) => {
    window.localStorage.setItem('drawnix_saf_save_uri', uri);
    window.localStorage.setItem('drawnix_saf_save_name', 'fake.drawnix');
  }, fakeUri);

  // 再走一次「有内容 → 新建」
  await createContent(page);
  await openAppMenu(page);
  await page.getByTestId('new-board-button').click({ force: true });
  await page.waitForTimeout(600);
  await page.getByTestId('new-board-confirm-ok').click({ force: true });
  await page.waitForTimeout(700);

  const savedUriAfterNew = await page.evaluate(() => {
    try {
      return window.localStorage.getItem('drawnix_saf_save_uri');
    } catch {
      return null;
    }
  });
  log(
    savedUriAfterNew === null,
    '新建后已清掉平台层记住的保存位置（否则安卓会继续覆写上一个文件）',
    savedUriAfterNew === null ? '已清空' : `仍残留 ${savedUriAfterNew}`
  );

  await openAppMenu(page);
  await page.getByTestId('save-button').click({ force: true });
  await page.waitForTimeout(1200);
  const callsAfterNewSave = await page.evaluate(() => window.__SAVE_PICKER_CALLS__ || 0);

  log(
    callsAfterNewSave > callsAfterSecondSave,
    '新建后点保存会要求选新位置（原文件关联已解除，不会覆盖原文件）',
    `选择器调用 ${callsAfterSecondSave} → ${callsAfterNewSave}`
  );

  await page.screenshot({ path: `${OUT}/after-new-board.png` });

  // ---------- 6. 「清除画布」行为不变：仍保留原文件关联 ----------
  await createContent(page);
  await openAppMenu(page);
  await page.getByTestId('reset-button').click({ force: true });
  await page.waitForTimeout(600);
  const cleanDialog = await page.evaluate(
    () => document.querySelector('.clean-confirm__title')?.textContent ?? ''
  );
  log(
    !/新建/.test(cleanDialog) || cleanDialog === '',
    '「清除画布」的文案与「新建」区分开',
    cleanDialog || '(无弹框)'
  );

  log(pageErrors.length === 0, '无未捕获异常', pageErrors.join('; ') || '无');

  await context.close();
  await browser.close();
  console.log('\n截图已保存到 analysis/new-board');
})().catch((e) => {
  console.error('验收异常：', e);
  process.exit(1);
});
