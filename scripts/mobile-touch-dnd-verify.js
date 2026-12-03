/**
 * 移动端「长按拖拽节点改变层级」验收。
 *
 * 为什么必须有这个脚本：纯前端改动最容易出现「看起来对」的回归 ——
 * 手势被谁拦了、在哪一帧拦的，只有真实触摸事件能验证。
 * `page.mouse` 发的是 `pointerType=mouse`，走不到这条路径（实测：结构不变）。
 * 所以这里用 CDP `Input.dispatchTouchEvent` 发真实触摸。
 *
 * 覆盖：
 *   1. 长按后拖到兄弟节点右侧 → 成为其子节点（层级 +1）
 *   2. 长按后拖到兄弟节点下方 → 改变顺序
 *   3. 松手后不留 ghost / 不残留 .mind-node-dragging
 *   4. 轻扫（不长按）仍是平移画布，结构不变、同样不留 ghost
 *   5. 长按 300ms 后有视觉反馈（class + 非空 filter）
 *   6. 连续多次手势不互相污染
 *
 * 前置：见 AGENTS.md 铁律 2（:4401 静态服务）
 *   cd dist/apps/web; npx http-server -p 4401 -c-1
 */
const { chromium } = require('playwright-core');

const URL = process.env.DRAWNIX_URL || 'http://127.0.0.1:4401/';
const OUT = require('node:path').resolve(__dirname, '..', 'analysis', 'mobile-touch-dnd');

const MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';

let failed = 0;
const log = (ok, label, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
  if (!ok) {
    failed += 1;
    process.exitCode = 1;
  }
};

/** 画布坐标系 -> 屏幕坐标（与 plait 的 toScreenPointFromHostPoint 等价） */
const nodeRects = (page) =>
  page.evaluate(() => {
    const board = window.__PLAIT_BOARD_FOR_TEST__;
    const host = document.querySelector('.board-host-svg');
    const hr = host.getBoundingClientRect();
    const vb = host.viewBox.baseVal;
    const zoom = board.viewport.zoom;
    const out = [];
    const walk = (els, path) => {
      (els || []).forEach((el, i) => {
        const p = [...path, i];
        if (el && (el.type === 'mind' || el.type === 'mind_child')) {
          const r = board.getRectangle(el);
          const left = hr.x + (r.x - vb.x) * zoom;
          const top = hr.y + (r.y - vb.y) * zoom;
          out.push({
            id: el.id,
            path: p,
            type: el.type,
            x: left,
            y: top,
            w: r.width * zoom,
            h: r.height * zoom,
            cx: left + (r.width * zoom) / 2,
            cy: top + (r.height * zoom) / 2,
          });
        }
        if (el && el.children) walk(el.children, p);
      });
    };
    walk(board.children, []);
    return out;
  });

const dumpTree = (page) =>
  page.evaluate(() => {
    const build = (n, d) => ({ type: n.type, id: n.id, depth: d, kids: (n.children || []).map((c) => build(c, d + 1)) });
    return (window.__PLAIT_BOARD_FOR_TEST__.children || []).map((el) => build(el, 0));
  });

const depthOf = (tree) => {
  let max = 0;
  const walk = (n, d) => {
    max = Math.max(max, d);
    (n.kids || []).forEach((k) => walk(k, d + 1));
  };
  tree.forEach((n) => walk(n, 0));
  return max;
};

const siblingCount = (tree) => (tree[0]?.kids || []).length;

const leftover = (page) =>
  page.evaluate(() => ({
    ghost: document.querySelectorAll('.fake-node').length,
    mindDragging: document.querySelector('.mind-node-dragging') !== null,
    draggingOrigins: document.querySelectorAll('.dragging-node').length,
    longPressReady: document.querySelectorAll('g.long-press-ready').length,
  }));

const stats = (page) =>
  page.evaluate(() => {
    const b = window.__PLAIT_BOARD_FOR_TEST__;
    return b && b.__mobileTouchDndStats ? b.__mobileTouchDndStats() : null;
  });

const countNodes = (page) =>
  page.evaluate(() => {
    const b = window.__PLAIT_BOARD_FOR_TEST__;
    let n = 0;
    const walk = (els) => {
      (els || []).forEach((el) => {
        if (el && typeof el.type === 'string' && el.type.startsWith('mind')) {
          n += 1;
          walk(el.children);
        }
      });
    };
    walk(b.children);
    return n;
  });

/**
 * 造 fixture：一张思维导图 + 根节点下 N 个子节点。
 *
 * 移动端没有键盘，因此用右下角快捷条的「添加子节点」按钮。
 * 必须按「快捷条里有加子节点、没有加同级」判断当前选中的是根节点 ——
 * 只看「快捷条存在」会把刚加出来的子节点误判成根。
 */
const createFixture = async (page, childGoal) => {
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.board-host-svg', { timeout: 20000 });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.board-host-svg', { timeout: 20000 });
  await page.waitForTimeout(600);

  const box = await page.locator('.board-host-svg').boundingBox();
  const cx = Math.round(box.x + box.width / 2);
  const cy = Math.round(box.y + box.height / 2 - 160);
  await page.locator('input[type="radio"][aria-label*="思维导图"]').click({ force: true });
  await page.waitForTimeout(300);
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 60, cy + 40, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(1000);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);

  for (let i = 0; i < childGoal; i++) {
    let selectedRoot = false;
    for (let attempt = 0; attempt < 6 && !selectedRoot; attempt++) {
      const root = (await nodeRects(page)).find((r) => r.type === 'mind');
      if (!root) break;
      await page.mouse.click(root.cx, root.cy);
      await page.waitForTimeout(600);
      const state = await page.evaluate(() => {
        const bar = document.querySelector('.mind-node-shortcuts');
        if (!bar) return null;
        const labels = Array.from(bar.querySelectorAll('button')).map((b) => b.getAttribute('aria-label') || '');
        return {
          canAddChild: labels.some((l) => l.includes('添加子节点')),
          canAddSibling: labels.some((l) => l.includes('添加同级节点')),
        };
      });
      selectedRoot = !!(state && state.canAddChild && !state.canAddSibling);
    }
    if (!selectedRoot) break;
    const btn = page.getByRole('button', { name: /添加子节点/ });
    if ((await btn.count()) === 0) break;
    await btn.first().click({ force: true });
    await page.waitForTimeout(800);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
  }

  // 清空选中：右下角快捷条会盖住右侧节点，把触摸起点吃掉（实测踩过）
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  const box2 = await page.locator('.board-host-svg').boundingBox();
  await page.mouse.click(Math.round(box2.x + 24), Math.round(box2.y + box2.height - 140));
  await page.waitForTimeout(300);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
};

/** 真实触摸：长按 holdMs 后逐帧移动到 to，松手 */
const touchDrag = async (page, cdp, from, to, holdMs, { steps = 14, stepMs = 50 } = {}) => {
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: from.x, y: from.y, id: 1 }],
  });
  await page.waitForTimeout(holdMs);
  for (let s = 1; s <= steps; s++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [
        {
          x: Math.round(from.x + ((to.x - from.x) * s) / steps),
          y: Math.round(from.y + ((to.y - from.y) * s) / steps),
          id: 1,
        },
      ],
    });
    await page.waitForTimeout(stepMs);
  }
  await page.waitForTimeout(150);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(800);
};

const newPage = async (browser) => {
  const context = await browser.newContext({
    viewport: { width: 412, height: 915 },
    deviceScaleFactor: 2.625,
    isMobile: true,
    hasTouch: true,
    userAgent: MOBILE_UA,
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('  [pageerror]', e.message));
  const cdp = await context.newCDPSession(page);
  return { context, page, cdp };
};

(async () => {
  require('node:fs').mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());

  // ── 1. 长按 → 成为兄弟节点的子节点
  {
    const { context, page, cdp } = await newPage(browser);
    await createFixture(page, 3);
    const before = await dumpTree(page);
    const kids = (await nodeRects(page)).filter((r) => r.type === 'mind_child');
    log(kids.length >= 2, 'fixture 造出至少 2 个子节点', `${kids.length} 个`);
    if (kids.length >= 2) {
      const [A, B] = kids;
      // 落在 B 的右侧 3/4 处：plait 判定为 'right' → 成为 B 的子节点。
      // （节点正中心是判定盲区，不是本插件的锅，故避开）
      await touchDrag(page, cdp, { x: A.cx, y: A.cy }, { x: B.x + B.w * 0.75, y: B.cy }, 600);
      const after = await dumpTree(page);
      log(depthOf(after) > depthOf(before), '长按拖到兄弟节点右侧 → 层级 +1', `深度 ${depthOf(before)} → ${depthOf(after)}`);
      const left = await leftover(page);
      log(left.ghost === 0, '松手后无 ghost 残留', `ghost=${left.ghost}`);
      log(!left.mindDragging, '松手后 .mind-node-dragging 已移除');
      log(left.longPressReady === 0, '松手后长按提示样式已移除');
      await page.screenshot({ path: `${OUT}/nest.png` });
    }
    await context.close();
  }

  // ── 2. 长按 → 改变同级顺序
  {
    const { context, page, cdp } = await newPage(browser);
    await createFixture(page, 2);
    const before = await dumpTree(page);
    const kids = (await nodeRects(page)).filter((r) => r.type === 'mind_child');
    if (kids.length >= 2) {
      const [A, B] = kids;
      const beforeOrder = (before[0]?.kids || []).map((k) => k.id);
      // B 下方 8px：plait 判定为 'bottom' → 插到 B 之后
      await touchDrag(page, cdp, { x: A.cx, y: A.cy }, { x: B.cx, y: B.y + B.h + 8 }, 600);
      const after = await dumpTree(page);
      const afterOrder = (after[0]?.kids || []).map((k) => k.id);
      log(
        JSON.stringify(beforeOrder) !== JSON.stringify(afterOrder),
        '长按拖到兄弟节点下方 → 同级顺序改变',
        `${JSON.stringify(beforeOrder.map((i) => i.slice(0, 4)))} → ${JSON.stringify(afterOrder.map((i) => i.slice(0, 4)))}`
      );
      log(siblingCount(after) === siblingCount(before), '换序不改变同级节点数量', `${siblingCount(after)} 个`);
      const left = await leftover(page);
      log(left.ghost === 0, '换序后无 ghost 残留', `ghost=${left.ghost}`);
      await page.screenshot({ path: `${OUT}/reorder.png` });
    }
    await context.close();
  }

  // ── 3. 轻扫仍是平移（不能把平移废掉）
  {
    const { context, page, cdp } = await newPage(browser);
    await createFixture(page, 2);
    const before = await dumpTree(page);
    const kids = (await nodeRects(page)).filter((r) => r.type === 'mind_child');
    const scrollBefore = await page.evaluate(() => document.querySelector('.viewport-container').scrollTop);
    if (kids.length >= 1) {
      const A = kids[0];
      // 60ms 就滑开：不足以成立长按
      await touchDrag(page, cdp, { x: A.cx, y: A.cy }, { x: A.cx - 10, y: A.cy + 150 }, 60);
    }
    const scrollAfter = await page.evaluate(() => document.querySelector('.viewport-container').scrollTop);
    log(scrollBefore !== scrollAfter, '轻扫（不长按）仍然平移画布', `scrollTop ${scrollBefore} → ${scrollAfter}`);
    const after = await dumpTree(page);
    log(JSON.stringify(before) === JSON.stringify(after), '轻扫不改变节点结构');
    const left = await leftover(page);
    // 这一条是旧 bug 的回归防线：浏览器接管手势会发 pointercancel，
    // plait 的收尾代码等不到 pointerup，ghost 会永久留下。
    log(left.ghost === 0, '轻扫后无 ghost 残留（旧 bug 回归防线）', `ghost=${left.ghost}`);
    log(!left.mindDragging, '轻扫后 .mind-node-dragging 已移除');
    await context.close();
  }

  // ── 4. 长按视觉反馈
  {
    const { context, page, cdp } = await newPage(browser);
    await createFixture(page, 2);
    const kids = (await nodeRects(page)).filter((r) => r.type === 'mind_child');
    if (kids.length >= 1) {
      const A = kids[0];
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: A.cx, y: A.cy, id: 1 }],
      });
      await page.waitForTimeout(150);
      const early = await page.evaluate(() => document.querySelectorAll('g.long-press-ready').length);
      await page.waitForTimeout(300);
      const late = await page.evaluate(() => {
        const g = document.querySelector('g.long-press-ready > g');
        return {
          count: document.querySelectorAll('g.long-press-ready').length,
          filter: g ? getComputedStyle(g).filter : null,
        };
      });
      log(early === 0, '长按未满 300ms 时无提示样式', `count=${early}`);
      log(late.count === 1, '长按满 300ms 后源节点被标记', `count=${late.count}`);
      log(!!late.filter && late.filter !== 'none', '长按提示样式实际生效', `filter=${late.filter}`);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.waitForTimeout(500);
      const afterRelease = await page.evaluate(() => document.querySelectorAll('g.long-press-ready').length);
      log(afterRelease === 0, '松手后提示样式被清除', `count=${afterRelease}`);
      await page.screenshot({ path: `${OUT}/long-press-feedback.png` });
    }
    await context.close();
  }

  // ── 5. 连续手势不互相污染
  {
    const { context, page, cdp } = await newPage(browser);
    await createFixture(page, 3);
    const nodeCountBefore = await countNodes(page);

    // 先做一次会被浏览器打断的轻扫
    let kids = (await nodeRects(page)).filter((r) => r.type === 'mind_child');
    if (kids.length >= 1) {
      await touchDrag(page, cdp, { x: kids[0].cx, y: kids[0].cy }, { x: kids[0].cx, y: kids[0].cy + 130 }, 60);
    }
    const afterSwipe = await leftover(page);
    log(afterSwipe.ghost === 0, '轻扫打断后状态已复位', `ghost=${afterSwipe.ghost}`);

    // 紧接着做一次真拖拽，应当仍然有效
    kids = (await nodeRects(page)).filter((r) => r.type === 'mind_child');
    if (kids.length >= 2) {
      const [A, B] = kids;
      const before = await dumpTree(page);
      await touchDrag(page, cdp, { x: A.cx, y: A.cy }, { x: B.cx, y: B.y + B.h + 8 }, 600);
      const after = await dumpTree(page);
      const moved =
        JSON.stringify(before) !== JSON.stringify(after) ||
        JSON.stringify(before[0]?.kids?.map((k) => k.id)) !==
          JSON.stringify(after[0]?.kids?.map((k) => k.id));
      log(
        moved,
        '轻扫之后紧接着的长按拖拽仍然有效',
        `深度 ${depthOf(before)} → ${depthOf(after)}，同级顺序 ${
          JSON.stringify(before[0]?.kids?.map((k) => k.id.slice(0, 4)))
        } → ${JSON.stringify(after[0]?.kids?.map((k) => k.id.slice(0, 4)))}`
      );
      log((await countNodes(page)) === nodeCountBefore, '拖拽不改变节点总数（是移动不是复制）', `${nodeCountBefore}`);
    }
    const s = await stats(page);
    log(!!s, '插件统计可读（测试钩子存在）', JSON.stringify(s));
    await context.close();
  }

  // ── 6. 拖拽中途加第二根手指 → 让位给缩放，且不留脏状态
  {
    const { context, page, cdp } = await newPage(browser);
    await createFixture(page, 2);
    const kids = (await nodeRects(page)).filter((r) => r.type === 'mind_child');
    if (kids.length >= 1) {
      const A = kids[0];
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: A.cx, y: A.cy, id: 1 }],
      });
      await page.waitForTimeout(500); // 长按成立
      // 移动几帧进入拖拽
      for (let s = 1; s <= 4; s++) {
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: A.cx + s * 8, y: A.cy + s * 8, id: 1 }],
        });
        await page.waitForTimeout(60);
      }
      const duringDrag = await leftover(page);
      log(duringDrag.mindDragging, '长按后确实进入拖拽态', `mindDragging=${duringDrag.mindDragging}`);

      // 落下第二根手指
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [
          { x: A.cx + 32, y: A.cy + 32, id: 1 },
          { x: A.cx + 120, y: A.cy + 120, id: 2 },
        ],
      });
      await page.waitForTimeout(300);

      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.waitForTimeout(600);

      const after = await leftover(page);
      log(after.ghost === 0, '双指介入后无 ghost 残留', `ghost=${after.ghost}`);
      log(!after.mindDragging, '双指介入后拖拽态已解除');
      log(after.draggingOrigins === 0, '双指介入后源节点淡化已复原', `draggingOrigins=${after.draggingOrigins}`);
    }
    await context.close();
  }

  await browser.close();
  console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`);
})().catch((e) => {
  console.error('验收异常：', e);
  process.exit(1);
});
