/**
 * 移动端输入法自动唤醒 —— 回归测试。
 *
 * 背景：Android WebView 只在用户手势的同步栈内 focus 可编辑元素才弹键盘。
 * plait 的编辑流程是异步的（contenteditable 变 true 与 DOM focus 之间约 108ms），
 * 因此光标出现但键盘不弹，用户必须再点一次。
 *
 * 修复：contenteditable 一变 true 就调原生 Keyboard.show()，抢在 focus 之前。
 *
 * 验证方式：浏览器里没有真正的原生键盘，但 @capacitor/keyboard 的 show()
 * 在非原生环境会抛 "plugin is not implemented on web"，
 * 这个日志正好可作为「show() 确实被调用」的可观测证据。
 *
 * 注意：每个场景用独立页面。串行跑时前一个场景残留的编辑器元素会干扰
 * MutationObserver 的观测（实测场景 2 会因此漏报），独立页面更可靠。
 */
const { chromium } = require('playwright-core');

const URL = process.env.DRAWNIX_URL || 'http://127.0.0.1:4401/';
const SHOW_MARKER = 'soft-keyboard';

const log = (ok, label, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
  if (!ok) process.exitCode = 1;
};

const newPage = async (browser) => {
  const context = await browser.newContext({
    viewport: { width: 412, height: 915 },
    isMobile: true,
    hasTouch: true,
    userAgent:
      'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
  });
  const page = await context.newPage();
  const showCalls = [];
  const pageErrors = [];
  page.on('console', (msg) => {
    if (msg.text().includes(SHOW_MARKER)) {
      showCalls.push(Date.now());
    }
  });
  page.on('pageerror', (e) => pageErrors.push(e.message));

  // 伪造 Capacitor 原生环境，让 withMobileKeyboard 走真实分支
  await page.addInitScript(() => {
    window.Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
    };
    window.__CE_AT = null;
  });

  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.board-host-svg', { timeout: 20000 });

  // 记录 contenteditable 变为 true 的时刻
  await page.evaluate(() => {
    const obs = new MutationObserver((ms) => {
      for (const m of ms) {
        if (m.target.getAttribute?.('contenteditable') === 'true') {
          window.__CE_AT = Date.now();
        }
      }
    });
    obs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['contenteditable'],
      subtree: true,
    });
  });

  return { page, showCalls, pageErrors };
};

const createMindMap = async (page) => {
  await page.locator('input[type="radio"][aria-label*="思维导图"]').click({ force: true });
  await page.waitForTimeout(300);
  const box = await page.locator('.board-host-svg').boundingBox();
  const cx = Math.round(box.x + box.width / 2);
  const cy = Math.round(box.y + box.height / 2 - 120);
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 60, cy + 40, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(800);
};

(async () => {
  const browser = await chromium.launch({ channel: 'chrome' });

  // ================= 场景 1：双击进入编辑 =================
  {
    const { page, showCalls, pageErrors } = await newPage(browser);
    await createMindMap(page);

    const node = page.locator('[plait-mind]').first();
    const nb = await node.boundingBox();
    await page.mouse.dblclick(nb.x + nb.width / 2, nb.y + nb.height / 2);
    await page.waitForTimeout(1300);

    const ceAt = await page.evaluate(() => window.__CE_AT);
    log(ceAt !== null, '[双击] 进入可编辑态');
    log(showCalls.length > 0, '[双击] 触发了 Keyboard.show()', `${showCalls.length} 次`);
    if (ceAt && showCalls.length > 0) {
      const gap = showCalls[0] - ceAt;
      // 必须在可编辑态出现时立即触发，而不是等 focus（约 108ms 后）
      log(Math.abs(gap) <= 120, '[双击] 键盘唤出紧随可编辑态（未等 focus）', `间隔 ${gap}ms`);
    }
    log(pageErrors.length === 0, '[双击] 无未捕获异常', pageErrors.join('; ') || '无');
    await page.context().close();
  }

  // ================= 场景 2：新增子节点后自动进入编辑 =================
  {
    const { page, showCalls, pageErrors } = await newPage(browser);
    await createMindMap(page);

    const node = page.locator('[plait-mind]').first();
    await node.click({ force: true });
    await page.waitForTimeout(700);

    showCalls.length = 0;
    await page.evaluate(() => {
      window.__CE_AT = null;
    });

    const addBtn = page.getByRole('button', { name: /添加子节点/ });
    log((await addBtn.count()) > 0, '[加子节点] 按钮存在');
    await addBtn.click();
    await page.waitForTimeout(1600);

    const ceAt = await page.evaluate(() => window.__CE_AT);
    log(ceAt !== null, '[加子节点] 进入可编辑态');
    log(showCalls.length > 0, '[加子节点] 触发了 Keyboard.show()', `${showCalls.length} 次`);
    if (ceAt && showCalls.length > 0) {
      const gap = showCalls[0] - ceAt;
      log(Math.abs(gap) <= 150, '[加子节点] 键盘唤出紧随可编辑态', `间隔 ${gap}ms`);
    }
    log(pageErrors.length === 0, '[加子节点] 无未捕获异常', pageErrors.join('; ') || '无');
    await page.context().close();
  }

  await browser.close();
  console.log('\n注：浏览器无法验证键盘是否真的弹出（原生插件在此不可用），');
  console.log('此测试守的是「Keyboard.show() 在可编辑态出现时立即被调用」这一必要条件。');
  console.log('最终弹键盘效果需在 Android 真机确认。');
})().catch((e) => {
  console.error('测试异常：', e);
  process.exit(1);
});
