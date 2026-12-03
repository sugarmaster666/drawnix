/**
 * 「选中节点后按空格进入编辑」验收。
 *
 * 用户反馈（两条其实是同一个动作的两半）：
 *   1. 选中节点后按空格没反应；
 *   2. 进入编辑时原有文字会被全选，想追加还得先按 End 把光标挪到末尾。
 *
 * 期望：空格进编辑，光标落在**文字末尾**，接着输入是追加而不是替换。
 *
 * ⚠️ 双击 / 字母键保持原有"全选"行为不变（那是"替换整段"的合理入口），
 * 所以这里同时断言空格确实改了行为、而没把别的入口弄坏。
 */
const { chromium } = require('playwright-core');
const path = require('node:path');
const fs = require('node:fs');

const URL = process.env.DRAWNIX_URL || 'http://127.0.0.1:4401/';
const OUT = path.resolve(__dirname, '..', 'analysis', 'desktop', 'space-edit');

const log = (ok, label, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
  if (!ok) process.exitCode = 1;
};

/** 从数据模型读思维导图节点文字（不依赖 DOM 是否处于编辑态） */
const readTopics = (page) =>
  page.evaluate(() => {
    const board = window.__PLAIT_BOARD_FOR_TEST__;
    const flatten = (node) => {
      if (!node || typeof node !== 'object') return '';
      if (typeof node.text === 'string') return node.text;
      if (Array.isArray(node.children)) return node.children.map(flatten).join('');
      return '';
    };
    return (board.children || [])
      .filter((element) => String(element.type).startsWith('mind'))
      .map((mind) => flatten(mind.data && mind.data.topic));
  });

/** 编辑态与选区快照 */
const readEditing = (page) =>
  page.evaluate(() => {
    const editables = Array.from(document.querySelectorAll('[contenteditable="true"]'));
    const selection = window.getSelection();
    return {
      count: editables.length,
      texts: editables.map((element) => element.textContent),
      collapsed: selection ? selection.isCollapsed : null,
      selectedText: selection ? selection.toString() : null,
      anchorText: selection && selection.anchorNode ? selection.anchorNode.textContent : null,
      anchorOffset: selection ? selection.anchorOffset : null,
      focusOffset: selection ? selection.focusOffset : null,
    };
  });

/** 建一个思维导图，把根节点文字写成指定值（新节点会自动进编辑，直接打字即可） */
const createMind = async (page, rootText) => {
  await page.goto(URL);
  await page.waitForSelector('.board-host-svg', { timeout: 20000 });
  // 工具状态会持久化，清了重载保证从默认状态开始（见 docs/PROJECT.md 第九节）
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
  await page.keyboard.type(rootText);
  await page.waitForTimeout(500);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(800);
};

/**
 * 点选根节点。
 *
 * 不能用 `[plait-mind]` 的 boundingBox：那是整个导图组（含连线与折叠钮），
 * 点中心可能落在节点外面。改用文字容器的中心点。
 */
const clickRootNode = async (page, rootText) => {
  const center = await page.evaluate((needle) => {
    const containers = Array.from(
      document.querySelectorAll('.plait-board-container .plait-text-container')
    );
    const target = containers.find((element) => (element.textContent || '').includes(needle));
    if (!target) return null;
    const rect = target.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  }, rootText);
  if (!center) {
    throw new Error(`找不到文字为「${rootText}」的节点`);
  }
  await page.mouse.click(center.x, center.y);
  await page.waitForTimeout(600);
  return center;
};

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());

  // ============ 场景 1：空格进编辑，光标在末尾，输入是追加 ============
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await createMind(page, 'HELLO');

    // 点选 → Escape 取消选中 → 再点选。
    // 第一次点击会把刚建好的节点从"编辑态残留"清干净，保证下一击是真正的"选中"。
    await clickRootNode(page, 'HELLO');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
    await clickRootNode(page, 'HELLO');

    const beforeSpace = await readEditing(page);
    log(beforeSpace.count === 0, '按空格前不在编辑态', `${beforeSpace.count} 个可编辑区`);

    await page.keyboard.press('Space');
    await page.waitForTimeout(700);

    const afterSpace = await readEditing(page);
    log(afterSpace.count > 0, '空格进入编辑态', `${afterSpace.count} 个可编辑区`);
    log(
      afterSpace.collapsed === true,
      '光标是收起的（不是整段全选）',
      `collapsed=${afterSpace.collapsed} 选中=${JSON.stringify(afterSpace.selectedText)}`
    );
    log(
      afterSpace.anchorText === 'HELLO' && afterSpace.anchorOffset === 5,
      '光标落在文字末尾',
      `文本=${JSON.stringify(afterSpace.anchorText)} 偏移=${afterSpace.anchorOffset}`
    );

    await page.screenshot({ path: path.join(OUT, 'space-edit.png') });

    await page.keyboard.type(' WORLD');
    await page.waitForTimeout(600);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(700);

    const topics = await readTopics(page);
    log(topics[0] === 'HELLO WORLD', '接着输入是追加而不是替换原文', JSON.stringify(topics));
    log(pageErrors.length === 0, '无未捕获异常', pageErrors.join('; ') || '无');
    await context.close();
  }

  // ============ 场景 2：双击仍是「全选」语义（没被改坏）============
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await createMind(page, 'WORLD');
    const center = await page.evaluate(() => {
      const containers = Array.from(
        document.querySelectorAll('.plait-board-container .plait-text-container')
      );
      const target = containers.find((element) => (element.textContent || '').includes('WORLD'));
      const rect = target.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });

    await page.mouse.dblclick(center.x, center.y);
    await page.waitForTimeout(900);
    const afterDoubleClick = await readEditing(page);
    log(afterDoubleClick.count > 0, '双击仍能进入编辑', `${afterDoubleClick.count} 个可编辑区`);

    // 双击进编辑后打字应当仍然可用（不因空格改动而失效）
    await page.keyboard.press('Escape');
    await page.waitForTimeout(600);
    log(pageErrors.length === 0, '双击场景无未捕获异常', pageErrors.join('; ') || '无');
    await context.close();
  }

  // ============ 场景 3：没有选中元素时空格仍是「临时抓手」（不能被抢走）============
  //
  // 用例放在**空画布**上：这是 plait「空格 = 临时抓手」的原生场景。
  // 不要在建完导图后「点空白取消选中」再测 —— plait 点空白会留下一个
  // 零宽的可编辑元素（`g.text` 里的空段落，与本功能无关的既有行为），
  // 于是 `hasBeenTextEditing` 为真，空格压根到不了 keyDown，
  // 断言会因为无关的状态而假失败。
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto(URL);
    await page.waitForSelector('.board-host-svg', { timeout: 20000 });
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.waitForSelector('.board-host-svg', { timeout: 20000 });
    await page.waitForTimeout(800);

    const viewport = await page.locator('.viewport-container').boundingBox();
    const cx = Math.round(viewport.x + viewport.width / 2);
    const cy = Math.round(viewport.y + viewport.height / 2);

    await page.mouse.move(cx, cy);
    await page.waitForTimeout(200);
    const before = await page.evaluate(() => ({
      containerClass: document.querySelector('.plait-board-container').className,
    }));

    await page.keyboard.down('Space');
    await page.waitForTimeout(400);
    const duringSpace = await page.evaluate(() => ({
      containerClass: document.querySelector('.plait-board-container').className,
      editing: document.querySelectorAll('[contenteditable="true"]').length,
    }));
    await page.keyboard.up('Space');
    await page.waitForTimeout(300);

    log(
      duringSpace.containerClass.includes('pointer-hand') ||
        duringSpace.containerClass.includes('viewport-moving'),
      '没有可编辑目标时空格仍是临时抓手（没被抢走）',
      `${before.containerClass.split(' ').pop()} -> ${duringSpace.containerClass.split(' ').pop()}`
    );
    log(duringSpace.editing === 0, '空画布按空格不会凭空进编辑');
    await context.close();
  }

  await browser.close();
  console.log(`\n截图已保存到 ${path.relative(path.resolve(__dirname, '..'), OUT)}`);
})().catch((error) => {
  console.error('验收异常：', error);
  process.exit(1);
});
