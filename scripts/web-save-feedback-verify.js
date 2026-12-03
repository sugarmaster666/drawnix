/**
 * 浏览器宿主「保存」反馈与取消语义 验收。
 *
 * 桌面端的同名验收在 `desktop-save-feedback-verify.js`（真 Electron 进程）。
 * 这条覆盖 web 分支，重点两点：
 *
 * 1. **保存成功必须有提示**。用户报的是「按保存没反应」，
 *    而两个入口（菜单 / Ctrl+S）里原来只有菜单有一条 toast，快捷键那条完全静默。
 *
 * 2. **取消不能误报成功**。`fileSave` 在用户取消时**故意保留旧句柄**
 *    （否则「保存」会降级成「另存为」），所以只看 `fileHandle` 判断不出写没写；
 *    以前 File System Access API 抛的 AbortError 还会直接冒成未捕获异常。
 *
 * 这里注入可控的 `showSaveFilePicker`，把「成功 / 取消」两条路径都跑一遍。
 * 注入必须用 `addInitScript`：browser-fs-access 在**模块加载瞬间**
 * 就选定了实现，页面跑起来之后再替换 API 不会生效。
 */
const { chromium } = require('playwright-core');

const URL = process.env.DRAWNIX_URL || 'http://127.0.0.1:4401/';

const log = (ok, label, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
  if (!ok) process.exitCode = 1;
};

const readToast = (page) =>
  page.evaluate(() => {
    const element = document.querySelector('.drawnix-toast');
    return element ? { text: element.textContent, className: element.className } : null;
  });

/**
 * 等当前的 toast 自然消失（默认 4 秒）。
 *
 * 为什么要等：两次保存的文案可能**完全一样**（同一个文件名），
 * React 复用的还是同一个节点、同样的文本，DOM 上没有任何变化 ——
 * 用 MutationObserver 或对比文本都区分不出"又弹了一次"。
 * 等它先消失，再触发第二次，"是否存在"就成了可靠判据。
 */
const waitForToastGone = async (page, timeout = 8000) => {
  await page
    .waitForFunction(() => !document.querySelector('.drawnix-toast'), { timeout })
    .catch(() => undefined);
};

/** 建一个带文字的思维导图，保证有东西可存 */
const prepareBoard = async (page) => {
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.board-host-svg', { timeout: 20000 });
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForSelector('.board-host-svg', { timeout: 20000 });
  await page.waitForTimeout(900);

  const viewport = await page.locator('.viewport-container').boundingBox();
  const cx = Math.round(viewport.x + viewport.width / 2);
  const cy = Math.round(viewport.y + viewport.height / 2);

  await page.getByTitle('思维导图 — M').click();
  await page.waitForTimeout(300);
  await page.mouse.move(cx - 60, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 60, cy, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(1000);
  await page.keyboard.type('保存验收');
  await page.waitForTimeout(500);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(700);

  return { viewport, cx, cy };
};

/** 从菜单点「保存」 */
const clickSaveInMenu = async (page) => {
  await page.getByRole('button', { name: /应用菜单/ }).click();
  await page.waitForTimeout(500);
  await page.getByTestId('save-button').click({ force: true });
  await page.waitForTimeout(1800);
};

(async () => {
  const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());

  // ============ 场景 1：用户确认保存 → 有提示 ============
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await page.addInitScript(() => {
      /*
       * browser-fs-access 是用 `blob.stream().pipeTo(writable)` 写盘的，
       * 所以 createWritable() 必须返回真正的 WritableStream ——
       * 返回普通对象会抛 "parameter 1 is not of type 'WritableStream'"，
       * 那是测试替身的错，不是被测代码的错。
       *
       * ⚠️ 每次 createWritable() 都要返回**新的**流。
       * 真实的 FileSystemWritableFileHandle 就是这样：覆写同一个文件时
       * 会再拿一个新的可写流。复用已经 close 的流，第二次保存会抛
       * "Destination stream closed" —— 那是替身的错，不是保存逻辑的错。
       */
      window.__WRITTEN__ = null;
      window.__WRITE_COUNT__ = 0;
      window.showSaveFilePicker = async () => {
        const handle = {
          kind: 'file',
          name: '保存验收.drawnix',
          getFile: async () => new File([''], '保存验收.drawnix'),
          createWritable: async () => {
            const chunks = [];
            return new WritableStream({
              write(chunk) {
                chunks.push(chunk);
              },
              close() {
                const decoder = new TextDecoder();
                window.__WRITTEN__ = chunks
                  .map((chunk) =>
                    chunk instanceof Uint8Array
                      ? decoder.decode(chunk, { stream: true })
                      : String(chunk)
                  )
                  .join('');
                window.__WRITE_COUNT__ += 1;
              },
            });
          },
        };
        return handle;
      };
    });

    const { cx, cy } = await prepareBoard(page);

    // ---- 菜单「保存」----
    await clickSaveInMenu(page);
    const written = await page.evaluate(() => window.__WRITTEN__);
    const menuToast = await readToast(page);
    log(!!written && written.includes('"type": "drawnix"'), '内容真的写进了文件');
    log(
      !!menuToast && /已保存/.test(menuToast.text),
      '菜单保存有可见提示',
      JSON.stringify(menuToast && menuToast.text)
    );
    log(
      !!menuToast && /已保存/.test(menuToast.text) && !/另存为/.test(menuToast.text),
      '「保存」不会被误标成「另存为」',
      JSON.stringify(menuToast && menuToast.text)
    );

    // ---- Ctrl+S（已有句柄 → 不弹对话框，仍要有提示）----
    // 先等上一条提示自然消失，否则两次文案相同、DOM 不变，测不出"又弹了一次"
    await waitForToastGone(page);
    await page.evaluate(() => {
      window.__WRITTEN__ = null;
    });
    /*
     * ⚠️ 这里**不能点节点**：单击节点会让 plait 直接进文本编辑态，
     * 而它的 globalKeyDown 在编辑态下不处理 mod+s（那是合理的 ——
     * 正在打字时 Ctrl+S 不该抢走）。点下去就测不到保存链路了。
     * 改成把鼠标移到画布空白处，既能保证「鼠标在画布内」（快捷键的前置条件），
     * 又不会进入编辑态。
     */
    await page.mouse.move(cx + 320, cy + 200);
    await page.waitForTimeout(300);
    log(
      (await page.evaluate(() => document.querySelectorAll('[contenteditable="true"]').length)) ===
        0,
      'Ctrl+S 前不在文本编辑态（快捷键的前置条件）'
    );
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(1800);
    const hotkeyToast = await readToast(page);
    log(
      !!hotkeyToast && /已保存/.test(hotkeyToast.text),
      'Ctrl+S 有可见提示（用户报的就是这条）',
      JSON.stringify(hotkeyToast && hotkeyToast.text)
    );
    log(
      !!(await page.evaluate(() => window.__WRITTEN__)),
      'Ctrl+S 确实覆写了文件（不是只弹了个提示）'
    );
    log(
      (await page.evaluate(() => window.__WRITE_COUNT__)) === 2,
      '两次保存各拿了一个新的可写流（覆写不是追加）',
      `${await page.evaluate(() => window.__WRITE_COUNT__)} 次写入`
    );

    log(pageErrors.length === 0, '成功路径无未捕获异常', pageErrors.join('; ') || '无');
    await context.close();
  }

  // ============ 场景 2：用户取消 → 不误报成功、不抛异常 ============
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await page.addInitScript(() => {
      window.showSaveFilePicker = async () => {
        // File System Access API 在用户取消时抛的就是这个
        throw Object.assign(new Error('The user aborted a request.'), { name: 'AbortError' });
      };
    });

    const { cx, cy } = await prepareBoard(page);

    await clickSaveInMenu(page);
    const cancelToast = await readToast(page);
    log(
      cancelToast === null,
      '取消时不显示任何成功提示',
      JSON.stringify(cancelToast && cancelToast.text)
    );
    log(
      pageErrors.length === 0,
      '取消不再冒成未捕获异常（AbortError 已被收成取消语义）',
      pageErrors.join('; ') || '无'
    );

    // 取消之后紧接着再保存一次，不能因为上一次取消而卡住
    await page.mouse.move(cx + 320, cy + 200);
    await page.waitForTimeout(300);
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(1500);
    log(
      pageErrors.length === 0,
      '取消后再保存仍然正常走完（状态没被卡住）',
      pageErrors.join('; ') || '无'
    );
    log((await readToast(page)) === null, '取消后的再次取消同样不误报成功');

    await context.close();
  }

  await browser.close();
})().catch((error) => {
  console.error('验收异常：', error);
  process.exit(1);
});
