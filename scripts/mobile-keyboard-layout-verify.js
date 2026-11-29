/**
 * 移动端「输入法遮挡」验收：模拟键盘弹出，检查三条避让行为。
 *
 * 背景：Android 客户端 WebView 是整屏画布，输入法直接盖住下半屏，
 * 编辑中的节点、底部工具栏、右下角的「加节点」按钮都可能被压住。
 *
 * 修复：
 *  - 底部工具栏抬到键盘上方
 *  - 「加节点」浮动按钮抬到工具栏上方（再往上是键盘）
 *  - 画布自动平移，把编辑中的节点留在可见区
 *  - 节点属性工具栏在编辑态/键盘弹出时隐藏
 *
 * 浏览器里没有真键盘，所以通过 window.__DRAWNIX_SET_KEYBOARD_INSET__ 注入高度，
 * 走的是与原生事件完全相同的代码路径（见 platform/keyboard-inset.ts）。
 * 真机表现仍需人工确认。
 */
const { chromium } = require('playwright-core');

const URL = process.env.DRAWNIX_URL || 'http://127.0.0.1:4401/';
const VIEWPORT = { width: 412, height: 915 };
const KEYBOARD_HEIGHT = 300;
/** 键盘顶边的屏幕 y 坐标，两个场景都要用 */
const keyboardTop = VIEWPORT.height - KEYBOARD_HEIGHT;
const OUT = require('node:path').resolve(__dirname, '..', 'analysis', 'mobile', 'keyboard');

const log = (ok, label, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
  if (!ok) process.exitCode = 1;
};

const rect = (page, selector) =>
  page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      top: Math.round(r.top),
      bottom: Math.round(r.bottom),
      left: Math.round(r.left),
      right: Math.round(r.right),
      width: Math.round(r.width),
      height: Math.round(r.height),
    };
  }, selector);

const setKeyboard = (page, px) =>
  page.evaluate((height) => window.__DRAWNIX_SET_KEYBOARD_INSET__(height), px);

(async () => {
  require('node:fs').mkdirSync(OUT, { recursive: true });

  const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    userAgent:
      'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.board-host-svg', { timeout: 20000 });

  // 造一个靠下的思维导图节点：键盘弹出后它本来会被盖住
  await page.locator('input[type="radio"][aria-label*="思维导图"]').click({ force: true });
  await page.waitForTimeout(300);
  // board-host-svg 是无限画布，boundingBox 会超出视口（x/y 为负），
  // 算鼠标坐标必须用 .viewport-container（见 docs/DECISIONS.md 第六节）
  const box = await page.locator('.viewport-container').boundingBox();
  const cx = Math.round(box.x + box.width / 2);
  const cy = Math.round(box.y + box.height - 260);
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 60, cy + 30, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(800);

  const node = page.locator('[plait-mind]').first();
  await node.click({ force: true, timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(600);

  // 键盘弹出前：底部工具栏贴底，「加节点」在它上方
  const before = {
    appToolbar: await rect(page, '.app-toolbar'),
    shortcuts: await rect(page, '.mind-node-shortcuts'),
    popupToolbar: await rect(page, '.popup-toolbar'),
  };
  log(!!before.appToolbar, '键盘未弹出时存在底部工具栏');
  log(!!before.shortcuts, '键盘未弹出时存在「加节点」浮动按钮');
  log(!!before.popupToolbar, '键盘未弹出时显示节点属性工具栏');

  // 进入文本编辑（真实路径：双击节点）
  const nodeBox = await node.boundingBox();
  await page.mouse.dblclick(nodeBox.x + nodeBox.width / 2, nodeBox.y + nodeBox.height / 2);
  await page.waitForTimeout(900);

  const editing = await page.evaluate(() => !!document.querySelector('[contenteditable="true"]'));
  log(editing, '双击后进入可编辑态');

  // 模拟键盘弹出
  await setKeyboard(page, KEYBOARD_HEIGHT);
  await page.waitForTimeout(700);

  const keyboardOpen = await page.evaluate(() =>
    document.querySelector('.drawnix')?.classList.contains('drawnix--keyboard-open')
  );
  log(keyboardOpen, '键盘弹出后挂上 drawnix--keyboard-open');

  const afterAppToolbar = await rect(page, '.app-toolbar');
  log(
    !!afterAppToolbar && afterAppToolbar.bottom <= keyboardTop,
    '底部工具栏已抬到键盘上方',
    `bottom=${afterAppToolbar?.bottom} 键盘顶边=${keyboardTop}`
  );

  const afterShortcuts = await rect(page, '.mind-node-shortcuts');
  log(
    !!afterShortcuts && afterShortcuts.bottom <= keyboardTop,
    '「加节点」按钮已抬到键盘上方',
    `bottom=${afterShortcuts?.bottom} 键盘顶边=${keyboardTop}`
  );

  log(
    !!(afterAppToolbar && afterShortcuts) && afterShortcuts.bottom <= afterAppToolbar.top,
    '「加节点」按钮与底部工具栏不重叠',
    `按钮 bottom=${afterShortcuts?.bottom} 工具栏 top=${afterAppToolbar?.top}`
  );

  // 编辑中的节点必须留在可见区（键盘顶边之上）
  const editingNodeRect = await page.evaluate(() => {
    const el = document.querySelector('[contenteditable="true"]');
    if (!el) return null;
    const host = el.closest('foreignObject') || el;
    const r = host.getBoundingClientRect();
    return { top: Math.round(r.top), bottom: Math.round(r.bottom) };
  });
  log(
    !!editingNodeRect && editingNodeRect.bottom <= keyboardTop,
    '编辑中的节点没有被键盘盖住',
    `节点 bottom=${editingNodeRect?.bottom} 键盘顶边=${keyboardTop}`
  );

  // 属性工具栏在编辑态收起，避免压住光标与候选词
  const popupWhileEditing = await page.evaluate(
    () => document.querySelectorAll('.popup-toolbar').length
  );
  log(popupWhileEditing === 0, '编辑/键盘弹出时属性工具栏已收起', `${popupWhileEditing} 个`);

  await page.screenshot({ path: `${OUT}/keyboard-open.png` });

  // 键盘收起：底部工具栏回位，属性工具栏重新出现
  await page.mouse.click(box.x + 40, box.y + 120);
  await page.waitForTimeout(300);
  await setKeyboard(page, 0);
  await page.waitForTimeout(600);

  const closedClass = await page.evaluate(() =>
    document.querySelector('.drawnix')?.classList.contains('drawnix--keyboard-open')
  );
  log(!closedClass, '键盘收起后移除 drawnix--keyboard-open');

  const restoredAppToolbar = await rect(page, '.app-toolbar');
  log(
    !!restoredAppToolbar && restoredAppToolbar.bottom > keyboardTop,
    '键盘收起后底部工具栏回到底部',
    `bottom=${restoredAppToolbar?.bottom}`
  );

  await page.screenshot({ path: `${OUT}/keyboard-closed.png` });

  log(pageErrors.length === 0, '无未捕获异常', pageErrors.join('; ') || '无');

  await context.close();

  // ============ 场景 2：节点横向跑出屏幕，弹键盘应把它拉回可见区 ============
  // 思维导图向右无限延伸，连续加子节点很容易把当前节点推到屏幕右侧之外。
  {
    const ctx2 = await browser.newContext({
      viewport: VIEWPORT,
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      userAgent:
        'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
    });
    const page2 = await ctx2.newPage();
    const errors2 = [];
    page2.on('pageerror', (e) => errors2.push(e.message));

    await page2.goto(URL, { waitUntil: 'domcontentloaded' });
    await page2.waitForSelector('.board-host-svg', { timeout: 20000 });
    await page2.locator('input[type="radio"][aria-label*="思维导图"]').click({ force: true });
    await page2.waitForTimeout(300);
    const vp2 = await page2.locator('.viewport-container').boundingBox();
    await page2.mouse.move(Math.round(vp2.x + vp2.width / 2), Math.round(vp2.y + 250));
    await page2.mouse.down();
    await page2.mouse.move(Math.round(vp2.x + vp2.width / 2 + 60), Math.round(vp2.y + 270), {
      steps: 10,
    });
    await page2.mouse.up();
    await page2.waitForTimeout(800);

    // 选中根节点后加一个子节点，输入会把节点往右撑
    await page2.locator('[plait-mind]').first().click({ force: true });
    await page2.waitForTimeout(600);
    await page2
      .getByRole('button', { name: /添加子节点/ })
      .first()
      .click({ force: true });
    await page2.waitForTimeout(800);
    await page2.keyboard.type('来了来了来了来了来了来了来了来了来了来了');
    await page2.waitForTimeout(900);

    const readSel = () =>
      page2.evaluate(() => {
        const path = document.querySelector('.selection-rectangle path');
        const r = path ? path.getBoundingClientRect() : null;
        return r
          ? {
              left: Math.round(r.left),
              right: Math.round(r.right),
              width: Math.round(r.width),
              bottom: Math.round(r.bottom),
            }
          : null;
      });

    const beforeKb = await readSel();
    log(!!beforeKb, '场景2：找到编辑中的节点');
    await setKeyboard(page2, KEYBOARD_HEIGHT);
    await page2.waitForTimeout(1500);
    const afterKb = await readSel();

    if (afterKb) {
      const widerThanScreen = afterKb.width > VIEWPORT.width;
      log(
        widerThanScreen || (afterKb.left >= 0 && afterKb.right <= VIEWPORT.width),
        '场景2：节点被拉回横向可见区',
        `left=${afterKb.left} right=${afterKb.right} 屏宽=${VIEWPORT.width}` +
          (widerThanScreen ? '（节点比屏幕宽，只保证左边界可见）' : '')
      );
      log(
        afterKb.bottom <= keyboardTop,
        '场景2：节点不被键盘盖住',
        `bottom=${afterKb.bottom} 键盘顶边=${keyboardTop}`
      );
      if (beforeKb) {
        log(afterKb.left >= 0, '场景2：左边界已进入屏幕', `${beforeKb.left} -> ${afterKb.left}`);
      }
    }

    log(errors2.length === 0, '场景2 无未捕获异常', errors2.join('; ') || '无');
    await page2.screenshot({ path: `${OUT}/keyboard-horizontal-fix.png` });
    await ctx2.close();
  }

  await browser.close();
  console.log('\n截图已保存到 analysis/mobile/keyboard');
  console.log('注：浏览器里键盘高度是注入的，真机弹键盘效果仍需人工确认。');
})().catch((e) => {
  console.error('验收异常：', e);
  process.exit(1);
});
