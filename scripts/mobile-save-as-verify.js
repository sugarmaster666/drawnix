/**
 * 「另存为」文件名 验收。
 *
 * 背景：Android 上另存为直接跳系统分享面板，文件名由我们事先写死，
 * 用户在面板里改不了。原来用 Date.now()，导出成 `1795882019759.drawnix`，
 * 根本认不出是哪个文件。
 *
 * 现在两件事都要成立：
 *  1. 默认文件名取思维导图的根节点文字
 *  2. Capacitor 宿主下先弹文件名确认框，允许用户改（含非法字符清洗）
 *
 * 桌面/浏览器不受影响：它们有系统级保存对话框可以改名，不该多一层。
 */
const { chromium } = require('playwright-core');

const URL = process.env.DRAWNIX_URL || 'http://127.0.0.1:4401/';
const OUT = require('node:path').resolve(__dirname, '..', 'analysis', 'mobile', 'save-as');

const log = (ok, label, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
  if (!ok) process.exitCode = 1;
};

const MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';

/** 建一个思维导图，并把根节点文字改成指定值（走真实编辑路径） */
const createMindWithRootText = async (page, text) => {
  await page.locator('input[type="radio"][aria-label*="思维导图"]').click({ force: true });
  await page.waitForTimeout(300);
  const box = await page.locator('.viewport-container').boundingBox();
  const cx = Math.round(box.x + box.width / 2);
  const cy = Math.round(box.y + 220);
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 70, cy + 30, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(800);

  await page.locator('[plait-mind]').first().click({ force: true });
  await page.waitForTimeout(700);
  await page.getByRole('button', { name: /编辑文字/ }).click();
  await page.waitForTimeout(900);
  // 用 DOM Range 全选，不用 Control+A：
  // plait 会拦截这个快捷键（与"选中所有元素"冲突），按下后文本并未被选中。
  await page.evaluate(() => {
    const ce = document.querySelector('[contenteditable="true"]');
    if (!ce) return;
    ce.focus();
    const range = document.createRange();
    range.selectNodeContents(ce);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await page.waitForTimeout(150);
  await page.keyboard.type(text);
  await page.waitForTimeout(300);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(700);
};

(async () => {
  require('node:fs').mkdirSync(OUT, { recursive: true });

  const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());

  // ============ 场景 1：Capacitor 宿主：另存为应弹文件名确认框 ============
  {
    const context = await browser.newContext({
      viewport: { width: 412, height: 915 },
      isMobile: true,
      hasTouch: true,
      userAgent: MOBILE_UA,
    });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    // 伪造原生环境，让另存为走 Capacitor 分支
    await page.addInitScript(() => {
      window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android' };
    });

    await page.goto(URL, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.board-host-svg', { timeout: 20000 });

    await createMindWithRootText(page, '我的项目规划');

    await page.getByRole('button', { name: /应用菜单/ }).click();
    await page.waitForTimeout(600);
    await page.getByTestId('save-as-button').click({ force: true });
    await page.waitForTimeout(800);

    const dialog = await page.evaluate(() => {
      const el = document.querySelector('.save-as-dialog');
      if (!el) return null;
      return {
        value: el.querySelector('input')?.value ?? null,
        extension: el.querySelector('.save-as-dialog__extension')?.textContent ?? null,
      };
    });
    log(!!dialog, 'Capacitor 宿主下另存为弹出文件名确认框');
    log(
      dialog?.value === '我的项目规划',
      '默认文件名取根节点文字（不再是时间戳）',
      `值=${JSON.stringify(dialog?.value)}`
    );
    log(dialog?.extension === '.drawnix', '后缀标识正确', `${dialog?.extension}`);

    // 输入框必须撑满 44px 触控目标（AGENTS.md 铁律 5）
    const inputBox = await page.evaluate(() => {
      const el = document.querySelector('#save-as-file-name');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { height: Math.round(r.height) };
    });
    log(!!inputBox, '文件名输入框存在');
    if (inputBox) {
      log(inputBox.height >= 44, '输入框可点高度 ≥ 44px', `${inputBox.height}px`);
    }

    await page.screenshot({ path: `${OUT}/capacitor-save-as.png` });

    // 非法字符应被清洗（`/` 不能进文件名）
    await page.fill('#save-as-file-name', '季度总结/2026');
    await page.getByRole('button', { name: /保存/ }).click({ force: true });
    await page.waitForTimeout(900);
    const closed = await page.evaluate(() => !document.querySelector('.save-as-dialog'));
    log(closed, '点击保存后对话框关闭', closed ? '' : '仍然打开');

    log(pageErrors.length === 0, 'Capacitor 场景无未捕获异常', pageErrors.join('; ') || '无');
    await context.close();
  }

  // ============ 场景 2：桌面宿主：不弹确认框（系统对话框里可改名） ============
  {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.goto(URL, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.board-host-svg', { timeout: 20000 });

    await page.getByRole('button', { name: /应用菜单/ }).click();
    await page.waitForTimeout(600);
    const hasSaveAs = await page.getByTestId('save-as-button').count();
    log(hasSaveAs > 0, '桌面端菜单里有另存为');

    if (hasSaveAs > 0) {
      await page.getByTestId('save-as-button').click({ force: true });
      await page.waitForTimeout(800);
      const dialogCount = await page.evaluate(
        () => document.querySelectorAll('.save-as-dialog').length
      );
      log(dialogCount === 0, '桌面端不弹文件名确认框（交给系统对话框）', `${dialogCount} 个`);
    }
    await context.close();
  }

  await browser.close();
  console.log('\n截图已保存到 analysis/mobile/save-as');
})().catch((e) => {
  console.error('验收异常：', e);
  process.exit(1);
});
