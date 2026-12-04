/**
 * 中文输入法「闪回」验收。
 *
 * ## 用户报的现象
 *
 * 安卓上打中文，字**上屏那一瞬间**，节点里其它文字全部消失，只剩刚打的那个字，
 * 约 0.3 秒后恢复。**只在节点是单行文字时触发**，两行以上不会。
 *
 * ## 根因（本脚本的探针实测出来的）
 *
 * IME 上屏后，DOM 立刻变成新文字，但 plait 模型里的 `topic` 要晚约 220ms 才跟上：
 *
 * ```
 *  17ms  model="AB"     dom="AB中"     ← 模型落后
 * 239ms  model="AB中"   dom="AB中"
 * ```
 *
 * 而 `packages/react-text` 的 `Text` 组件里有个 useSync 逻辑：
 * 当外部传入的 `text`（来自模型，此时还是旧的）与编辑器内部内容（新的）不同时，
 * 就把 `editor.children` **整体替换**成外部那份 —— 于是 DOM 被回退成旧内容，
 * 呈现给用户就是"整段文字消失了"。
 *
 * 单行才触发的原因：多行时 plait 走另一条更新路径（尺寸先变、模型同步更快），
 * 那个时间窗几乎不存在。
 *
 * ## 这个脚本守什么
 *
 * 1. 模型与 DOM 在 IME 上屏瞬间**允许短暂不一致**（这是 plait 的固有行为，
 *    不归我们修）—— 所以不能直接断言两者始终相等
 * 2. 但 **DOM 绝不能因此变短**：一旦观察到 DOM 文本长度回退，就是闪回
 * 3. 补充：单行场景必须覆盖到（多行不复现，只用多行测等于没测）
 *
 * 用 CDP 的 `Input.imeSetComposition` + `Input.insertText` 走真实 IME 路径。
 * `page.keyboard.type` 走不到 composition，测不出这个问题。
 */
const { chromium } = require('playwright-core');
const path = require('node:path');

const URL = process.env.DRAWNIX_URL || 'http://127.0.0.1:4401/';
const OUT = path.resolve(__dirname, '..', 'analysis', 'mobile', 'ime-flash');

const log = (ok, label, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
  if (!ok) process.exitCode = 1;
};

const MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';

/** 建一个只有根节点的思维导图，并进入编辑态 */
const setupSingleLineEditing = async (page) => {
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

  await page.locator('[plait-mind]').first().click({ force: true });
  await page.waitForTimeout(600);
  const editBtn = page.getByRole('button', { name: /编辑文字/ });
  if ((await editBtn.count()) > 0) {
    await editBtn.first().click({ force: true });
    await page.waitForTimeout(900);
  }
};

/** 在 contenteditable 上装 16ms 采样器，同时记录模型文字 */
const startProbe = async (page) => {
  await page.evaluate(() => {
    window.__IME_PROBE__ = [];
    const t0 = performance.now();
    window.__IME_TIMER__ = setInterval(() => {
      const ce = document.querySelector('[contenteditable="true"]');
      if (!ce) return;
      const board = window.__PLAIT_BOARD_FOR_TEST__;
      const mind = (board?.children || []).find((e) => e.type === 'mind');
      window.__IME_PROBE__.push({
        t: Math.round(performance.now() - t0),
        dom: ce.innerText,
        model: mind?.data?.topic?.children?.[0]?.text ?? null,
      });
    }, 16);
  });
};

const stopProbe = async (page) =>
  page.evaluate(() => {
    clearInterval(window.__IME_TIMER__);
    return window.__IME_PROBE__;
  });

(async () => {
  require('node:fs').mkdirSync(OUT, { recursive: true });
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

  const cdp = await context.newCDPSession(page);
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.board-host-svg', { timeout: 20000 });
  await page.waitForTimeout(600);

  await setupSingleLineEditing(page);
  log(
    await page.evaluate(() => !!document.querySelector('[contenteditable="true"]')),
    '单行节点已进入编辑态'
  );

  // 先打两个 ASCII 字符建立"已有文字"，这样闪回才看得出来（只剩新字）
  await page.keyboard.type('AB');
  await page.waitForTimeout(400);

  await startProbe(page);
  // 真实 IME 路径：setComposition → insertText
  await cdp.send('Input.imeSetComposition', { text: '中', selectionStart: 1, selectionEnd: 1 });
  await page.waitForTimeout(300);
  await cdp.send('Input.insertText', { text: '中' });
  await page.waitForTimeout(1500);
  const samples = await stopProbe(page);

  log(samples.length > 0, '采样到输入过程', `${samples.length} 帧`);

  // ---- 核心断言：DOM 文本长度不能回退 ----
  let shrink = null;
  for (let i = 1; i < samples.length; i++) {
    const prev = samples[i - 1].dom ?? '';
    const next = samples[i].dom ?? '';
    if (next.length > 0 && next.length < prev.length) {
      shrink = { at: samples[i].t, from: prev, to: next };
      break;
    }
  }
  log(
    !shrink,
    'IME 上屏时 DOM 文字没有变短（无闪回）',
    shrink ? `${shrink.from} → ${shrink.to}（${shrink.at}ms）` : '未观察到回退'
  );

  // ---- 记录模型滞后窗口：这是 plait 固有行为，只报告不判失败 ----
  const lagFrames = samples.filter((s) => s.model !== null && s.dom && s.model !== s.dom);
  const lagMax = lagFrames.length ? lagFrames[lagFrames.length - 1].t : 0;
  console.log(
    `INFO  模型/DOM 不一致的帧: ${lagFrames.length} 个` +
      (lagFrames.length ? `，最后一次在 ${lagMax}ms` : '')
  );

  // ---- 最终内容必须包含新字，且原有文字还在 ----
  const finalDom = samples.length ? samples[samples.length - 1].dom : '';
  log(finalDom.includes('AB'), '原有文字 AB 仍在', JSON.stringify(finalDom));
  log(finalDom.includes('中'), '新输入的字已上屏', JSON.stringify(finalDom));

  await page.screenshot({ path: `${OUT}/ime-flash.png` });
  log(pageErrors.length === 0, '无未捕获异常', pageErrors.join('; ') || '无');

  await context.close();
  await browser.close();
  console.log('\n截图已保存到 analysis/mobile/ime-flash');
})().catch((e) => {
  console.error('验收异常：', e);
  process.exit(1);
});
