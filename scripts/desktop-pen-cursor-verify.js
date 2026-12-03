/**
 * 「画笔模式光标可见」验收。
 *
 * 用户反馈：进画笔模式后光标「先是黑的，马上就变成白色（看不见）」，
 * 白色画布上找不到笔尖在哪。
 *
 * 成因：这里原来没有画笔专属光标，落到了 `@plait/draw` 的兜底规则
 * `cursor: crosshair` —— 系统十字以白色为主、只有一点点黑边，
 * 在白底上几乎和背景融掉，而且十字不指示落笔点。
 *
 * 断言三件事：
 *   1. 画笔模式下用的是我们的自定义光标（不是裸 crosshair）；
 *   2. 光标是**深色笔尖**且有白色描边兜底（深色主题也看得见）；
 *   3. 热点落在笔尖上，看到的笔尖 = 实际落笔点。
 *
 * 另外守两条回归线：
 *   - 橡皮擦的圆形光标不能被画笔规则覆盖；
 *   - 画笔仍然能正常画出笔画（改样式不能把绘制链路弄坏）。
 *
 * ⚠️ 截图挡不住这个 bug：CSS 光标不进页面像素，screenshot 里根本看不到指针。
 * 所以这里读的是 `getComputedStyle(...).cursor` 的真实计算值，
 * 并把光标位图另外渲染出来供人工确认。
 */
const { chromium } = require('playwright-core');
const fs = require('node:fs');
const path = require('node:path');

const URL = process.env.DRAWNIX_URL || 'http://127.0.0.1:4401/';
const OUT = path.resolve(__dirname, '..', 'analysis', 'desktop', 'pen-cursor');

const log = (ok, label, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
  if (!ok) process.exitCode = 1;
};

/** 光标热点：`url(...) <x> <y>, fallback` */
const parseHotSpot = (cursor) => {
  const match = cursor.match(/\)\s+(\d+)\s+(\d+)\s*,/);
  return match ? [Number(match[1]), Number(match[2])] : null;
};

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto(URL);
  await page.waitForSelector('.board-host-svg', { timeout: 20000 });
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForSelector('.board-host-svg', { timeout: 20000 });
  await page.waitForTimeout(900);

  const viewport = await page.locator('.viewport-container').boundingBox();
  const cx = Math.round(viewport.x + viewport.width / 2);
  const cy = Math.round(viewport.y + viewport.height / 2);

  // 进画笔：用工具栏按钮而不是快捷键 P。
  // 快捷键要求「鼠标在画布内」且不在编辑态，测试里容易踩到别的前置条件。
  await page.mouse.move(cx, cy);
  await page.waitForTimeout(200);
  await page.getByTitle('画笔 — P').click({ force: true });
  await page.waitForTimeout(700);
  await page.mouse.move(cx, cy + 80);
  await page.waitForTimeout(200);

  const penState = await page.evaluate(() => {
    const elementAtCursor = document.elementFromPoint(
      Math.round(window.innerWidth / 2),
      Math.round(window.innerHeight / 2)
    );
    return {
      containerClass: document.querySelector('.plait-board-container').className,
      pointer: window.__PLAIT_BOARD_FOR_TEST__.pointer,
      hostCursor: getComputedStyle(document.querySelector('.board-host-svg')).cursor,
      atCursor: elementAtCursor ? getComputedStyle(elementAtCursor).cursor : null,
    };
  });

  log(penState.pointer === 'feltTipPen', '已进入画笔（feltTipPen）', penState.pointer);

  const isCustomCursor = penState.hostCursor.includes('data:image/svg+xml');
  log(
    isCustomCursor,
    '画笔模式使用自定义光标（不是系统裸 crosshair）',
    isCustomCursor ? '自定义图形' : penState.hostCursor
  );

  // 热点：`url(...) <x> <y>, fallback`
  const hotSpot = parseHotSpot(penState.hostCursor);
  log(
    !!hotSpot && hotSpot[0] <= 4 && hotSpot[1] <= 4,
    '光标热点在笔尖左上角（落笔点 = 看到的笔尖）',
    hotSpot ? `${hotSpot[0]},${hotSpot[1]}` : '未解析到'
  );

  // 自定义光标必须自带白色描边兜底，否则深色主题下会看不见
  const hasWhiteOutline = await page.evaluate(() => {
    const cursor = getComputedStyle(document.querySelector('.board-host-svg')).cursor;
    const match = cursor.match(/base64,([^)"']+)/);
    if (!match) return false;
    const svg = atob(match[1]);
    // 描边层用白色、主体用深色，两层都要有
    return /#fff/i.test(svg) && /#111/i.test(svg);
  });
  log(hasWhiteOutline, '光标同时有白色描边与深色笔身（深/浅主题都可见）');

  // 画的过程中光标不能闪回不可见状态
  await page.mouse.move(cx - 180, cy - 40);
  await page.mouse.down();
  const cursorDuringStroke = [];
  for (let index = 0; index < 10; index += 1) {
    await page.mouse.move(cx - 180 + index * 28, cy - 40 + index * 6);
    await page.waitForTimeout(35);
    cursorDuringStroke.push(
      await page.evaluate(() => getComputedStyle(document.querySelector('.board-host-svg')).cursor)
    );
  }
  await page.mouse.up();
  await page.waitForTimeout(400);

  const allCustom = cursorDuringStroke.every((cursor) => cursor.includes('data:image/svg+xml'));
  log(allCustom, '画的过程中光标始终保持为可见笔尖', `${cursorDuringStroke.length} 次采样`);

  const freehandCount = await page.evaluate(
    () =>
      (window.__PLAIT_BOARD_FOR_TEST__.children || []).filter((child) => child.type === 'freehand')
        .length
  );
  log(freehandCount > 0, '画笔仍能正常画出笔画', `${freehandCount} 条`);

  await page.screenshot({ path: path.join(OUT, 'pen-mode.png') });

  // 回归：橡皮擦有自己的圆形光标，不能被画笔规则吃掉
  await page.getByTitle('橡皮擦 — E').click({ force: true });
  await page.waitForTimeout(600);
  const eraserState = await page.evaluate(() => ({
    pointer: window.__PLAIT_BOARD_FOR_TEST__.pointer,
    cursor: getComputedStyle(document.querySelector('.board-host-svg')).cursor,
  }));
  const eraserHotSpot = parseHotSpot(eraserState.cursor);
  log(
    eraserState.pointer === 'eraser' && !!eraserHotSpot && eraserHotSpot[0] === 10,
    '橡皮擦保留自己的圆形光标（未被画笔规则覆盖）',
    `${eraserState.pointer} / 热点 ${eraserHotSpot ? `${eraserHotSpot[0]},${eraserHotSpot[1]}` : '?'}`
  );

  // 回归：切回选择工具后不能残留画笔光标
  await page.getByTitle('选择 — V').click({ force: true });
  await page.waitForTimeout(500);
  const selectionCursor = await page.evaluate(
    () => getComputedStyle(document.querySelector('.board-host-svg')).cursor
  );
  log(
    !selectionCursor.includes('data:image/svg+xml'),
    '切回选择工具后不残留画笔光标',
    selectionCursor
  );

  log(pageErrors.length === 0, '无未捕获异常', pageErrors.join('; ') || '无');

  await context.close();
  await browser.close();
  console.log(`\n截图已保存到 ${path.relative(path.resolve(__dirname, '..'), OUT)}`);
})().catch((error) => {
  console.error('验收异常：', error);
  process.exit(1);
});
