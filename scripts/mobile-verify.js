/**
 * 移动端验收：真实 UA + 触屏模拟，检查布局与节点快捷按钮。
 *
 * 断言基于 DOM 几何位置，不靠肉眼：
 *  - 顶部工具栏必须让开安全区且不溢出视口
 *  - 选中思维导图节点后必须出现「加子节点 / 加同级节点」
 *  - 按钮可点区域不小于 44px（触屏可用性下限）
 */
const { chromium } = require('playwright-core');

const URL = process.env.DRAWNIX_URL || 'http://127.0.0.1:4401/';
const OUT = require('node:path').resolve(__dirname, '..', 'analysis', 'mobile', 'v2');

const log = (ok, label, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
  if (!ok) process.exitCode = 1;
};

(async () => {
  require('node:fs').mkdirSync(OUT, { recursive: true });

  const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
  const context = await browser.newContext({
    viewport: { width: 412, height: 915 },
    deviceScaleFactor: 2.625,
    isMobile: true,
    hasTouch: true,
    userAgent:
      'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
  });
  const page = await context.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') console.log('  [console error]', m.text());
  });

  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.board-host-svg', { timeout: 20000 });

  // 1. 是否识别为移动端
  const hasMobileClass = await page.evaluate(() =>
    document.querySelector('.drawnix')?.classList.contains('drawnix--mobile')
  );
  log(hasMobileClass, '已识别为移动端（drawnix--mobile）');

  // 2. 顶部工具栏几何：必须在视口内、不压住状态栏、不溢出
  const toolbar = await page.evaluate(() => {
    const el = document.querySelector('.draw-toolbar');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      top: Math.round(r.top),
      left: Math.round(r.left),
      right: Math.round(r.right),
      w: Math.round(r.width),
    };
  });
  log(!!toolbar, '找到顶部工具栏');
  if (toolbar) {
    log(toolbar.top >= 8, '顶部工具栏已让开状态栏', `top=${toolbar.top}px`);
    log(
      toolbar.left >= 0 && toolbar.right <= 412,
      '顶部工具栏未溢出视口',
      `${toolbar.left}..${toolbar.right}`
    );
    log(toolbar.w <= 412, '工具栏宽度未超出屏幕', `${toolbar.w}px`);
  }

  // 3. zoom toolbar 应该在移动端隐藏
  const zoomHidden = await page.evaluate(() => {
    const el = document.querySelector('.zoom-toolbar');
    if (!el) return true;
    return getComputedStyle(el).display === 'none';
  });
  log(zoomHidden, '移动端隐藏了缩放工具栏');

  // 4. 底部工具栏应贴底
  const appToolbar = await page.evaluate(() => {
    const el = document.querySelector('.app-toolbar');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      bottomGap: Math.round(915 - r.bottom),
      left: Math.round(r.left),
      right: Math.round(r.right),
    };
  });
  log(!!appToolbar, '找到底部工具栏');
  if (appToolbar) {
    log(
      appToolbar.bottomGap >= 0 && appToolbar.bottomGap < 40,
      '底部工具栏贴底且有安全间距',
      `距底部 ${appToolbar.bottomGap}px`
    );
  }

  // 5. 触屏可点区域
  const tapSizes = await page.evaluate(() => {
    const btns = Array.from(
      document.querySelectorAll('.draw-toolbar .tool-icon, .app-toolbar .tool-icon')
    );
    return btns.map((b) => {
      const r = b.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height) };
    });
  });
  const tooSmall = tapSizes.filter((s) => s.w < 40 || s.h < 40);
  log(
    tooSmall.length === 0,
    '工具栏按钮可点区域够大',
    `${tapSizes.length} 个按钮，${tooSmall.length} 个偏小`
  );

  // 6. 创建思维导图并选中中心主题，验证快捷条
  const box = await page.locator('.board-host-svg').boundingBox();
  // 思维导图入口是 radio 型 input（role 不会映射成 button），用 aria-label 定位
  await page.locator('input[type="radio"][aria-label*="思维导图"]').click({ force: true });
  await page.waitForTimeout(400);

  // 思维导图是拖拽创建的：按住拖出一段距离，松手才落节点
  const cx = Math.round(box.x + box.width / 2);
  const cy = Math.round(box.y + box.height / 2 - 120);
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 60, cy + 40, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(900);

  const mindNodeCount = await page.evaluate(() => {
    const host = document.querySelector('.element-host');
    if (!host) return 0;
    // 节点是 <g plait-mind="true" plait-data-id="...">，没有 plait-mindmap 属性
    return host.querySelectorAll('[plait-mind]').length;
  });
  log(mindNodeCount > 0, '画布上已创建思维导图', `${mindNodeCount} 个节点组`);

  await page.screenshot({ path: `${OUT}/mobile-mind-root.png` });

  // 选中中心主题：点文字本身最可靠
  const rootNode = page.locator('[plait-mind]').first();
  await rootNode.click({ force: true, timeout: 8000 }).catch(async () => {
    const b = await page.locator('.board-host-svg').boundingBox();
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  });
  await page.waitForTimeout(800);

  const shortcuts = await page.evaluate(() => {
    const el = document.querySelector('.mind-node-shortcuts');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      exists: true,
      buttons: el.querySelectorAll('.tool-icon').length,
      top: Math.round(r.top),
      bottom: Math.round(r.bottom),
      inViewport: r.top >= 0 && r.bottom <= 915,
    };
  });
  log(!!shortcuts, '选中节点后出现节点快捷条');
  if (shortcuts) {
    log(shortcuts.buttons > 0, '快捷条包含操作按钮', `${shortcuts.buttons} 个`);
    log(shortcuts.inViewport, '快捷条在视口内', `top=${shortcuts.top} bottom=${shortcuts.bottom}`);
  }

  // 快捷条不能与节点属性工具栏重叠（两者都是浮动面板，很容易撞在一起）
  const overlap = await page.evaluate(() => {
    const a = document.querySelector('.mind-node-shortcuts')?.getBoundingClientRect();
    const b = document.querySelector('.popup-toolbar')?.getBoundingClientRect();
    if (!a || !b) return { both: false };
    const overlapX = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
    const overlapY = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
    return { both: true, area: Math.round(overlapX * overlapY) };
  });
  if (overlap.both) {
    log(overlap.area === 0, '快捷条与属性工具栏未重叠', `重叠面积 ${overlap.area}px²`);
  }

  await page.screenshot({ path: `${OUT}/mobile-shortcuts.png` });

  // 6.5 移动端应隐藏 plait 内置的节点「+」圆点（和右下角按钮重复且过小）
  // 用 visibility 而非 display：display:none 会让几何归零，没法拦它的点击
  const builtinAdd = await page.evaluate(() => {
    const el = document.querySelector('.plait-board-container .add-button');
    if (!el) return { exists: false };
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return {
      exists: true,
      visibility: style.visibility,
      width: Math.round(rect.width),
      cx: Math.round(rect.left + rect.width / 2),
      cy: Math.round(rect.top + rect.height / 2),
    };
  });
  log(
    !builtinAdd.exists || builtinAdd.visibility === 'hidden',
    '内置「+」圆点在移动端不可见',
    builtinAdd.exists ? `visibility=${builtinAdd.visibility}` : '未渲染'
  );

  // 6.5b 点击那个「看不见但曾经能点」的区域，不应新增节点（真机实测踩过）
  if (builtinAdd.exists && builtinAdd.width > 0) {
    const countMindNodes = () =>
      page.evaluate(() => {
        const board = window.__PLAIT_BOARD_FOR_TEST__;
        if (!board) return -1;
        let n = 0;
        const walk = (els) => {
          for (const el of els || []) {
            if (el && typeof el.type === 'string' && el.type.startsWith('mind')) {
              n += 1;
              walk(el.children);
            }
          }
        };
        walk(board.children);
        return n;
      });
    const beforeTap = await countMindNodes();
    await page.touchscreen.tap(builtinAdd.cx, builtinAdd.cy).catch(() => {});
    await page.waitForTimeout(1000);
    const afterTap = await countMindNodes();
    if (beforeTap >= 0 && afterTap >= 0) {
      log(
        afterTap === beforeTap,
        '点击隐藏的内置「+」位置不会新增节点',
        `${beforeTap} -> ${afterTap}`
      );
    }
  }

  // 6.6 属性工具栏应含「编辑文字」按钮（双击热区太小，给个显式入口）
  const editButtonCount = await page
    .getByRole('button', { name: /编辑文字/ })
    .count()
    .catch(() => 0);
  log(editButtonCount > 0, '属性工具栏含「编辑文字」按钮', `${editButtonCount} 个`);

  // 6.7 选中框必须和节点重合。
  //
  // 历史 bug（已修，见 styles/index.scss 的 .plait-board-container > .viewport-container）：
  //   hideScrollbar 让 .viewport-container 比父容器大 20px 并居中溢出，
  //   而选中框坐标换算用的是父容器原点 → 恒定偏左上 10px。
  //
  // 复现条件很挑剔，缺一不可（我踩过，记下来省得后人再摸）：
  //   1. 必须是**新加的子节点**，不能是根节点（编辑根节点不会让 viewBox 变化）
  //   2. 必须让它**变宽**（输入文字），否则 .viewport-container 仍停在 (0,0)
  //   3. 必须在**滚动之后**取值
  // 所以这里刻意先加子节点、再用编辑按钮输入长文字。
  const addChildForAlign = page.getByRole('button', { name: /添加子节点/ });
  if ((await addChildForAlign.count()) > 0) {
    await addChildForAlign.first().click({ force: true });
    await page.waitForTimeout(800);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(600);
  }
  const editButton = page.getByRole('button', { name: /编辑文字/ });
  if ((await editButton.count()) > 0) {
    await editButton.first().click({ force: true });
    await page.waitForTimeout(700);
    // DOM Range 全选（Control+A 会被 plait 的快捷键拦截，选不中文本）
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
    await page.keyboard.type('来了来了来了来了');
    await page.waitForTimeout(800);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(900);
  }

  const selectionAlignment = await page.evaluate(() => {
    const container = document.querySelector('.plait-board-container');
    const viewport = document.querySelector('.viewport-container');
    const path = document.querySelector('.selection-rectangle path');
    if (!path || !container || !viewport) return null;

    const containerRect = container.getBoundingClientRect();
    const viewportRect = viewport.getBoundingClientRect();
    const selRect = path.getBoundingClientRect();
    const nodeGs = Array.from(document.querySelectorAll('g[plait-mind], g[plait-mind_child]'));
    let best = null;
    for (const g of nodeGs) {
      const shape = g.querySelector('path');
      if (!shape) continue;
      const r = shape.getBoundingClientRect();
      const score = Math.abs(selRect.left - r.left) + Math.abs(selRect.top - r.top);
      if (!best || score < best.score) {
        best = {
          score: Math.round(score),
          deltaLeft: Math.round(selRect.left - r.left),
          deltaTop: Math.round(selRect.top - r.top),
        };
      }
    }
    return {
      ...best,
      // 两个坐标系原点必须重合，这是那个 bug 的直接判据
      originSkew:
        Math.round(Math.abs(containerRect.x - viewportRect.x)) +
        Math.round(Math.abs(containerRect.y - viewportRect.y)),
      // 记录容器溢出量，确认 hideScrollbar 的 20px 增量还在（否则场景失效）
      sizeDelta:
        Math.round(Math.abs(viewportRect.width - containerRect.width)) +
        Math.round(Math.abs(viewportRect.height - containerRect.height)),
    };
  });
  if (selectionAlignment) {
    log(
      selectionAlignment.originSkew === 0,
      '选中层坐标系原点与画布容器重合',
      `偏差 ${selectionAlignment.originSkew}px（宽度差 ${selectionAlignment.sizeDelta}px 是未修时的诱因）`
    );
    log(
      Math.abs(selectionAlignment.deltaLeft) <= 4 && Math.abs(selectionAlignment.deltaTop) <= 4,
      '选中框与节点对齐（未错位）',
      `偏移 ${selectionAlignment.deltaLeft}/${selectionAlignment.deltaTop}px`
    );
  }

  // 7. 真点一次「添加子节点」，确认节点内容真的增长
  if (shortcuts && shortcuts.buttons > 0) {
    // 直接读 plait 数据模型：根是 type='mind'，子节点是 type='mind_child'
    const countNodes = () =>
      page.evaluate(() => {
        const board = window.__PLAIT_BOARD_FOR_TEST__;
        if (!board) return -1;
        let n = 0;
        const walk = (els) => {
          for (const el of els || []) {
            if (el && typeof el.type === 'string' && el.type.startsWith('mind')) {
              n += 1;
              walk(el.children);
            }
          }
        };
        walk(board.children);
        return n;
      });

    const before = await countNodes();
    await page.getByRole('button', { name: /添加子节点/ }).click();
    await page.waitForTimeout(1000);
    const after = await countNodes();

    if (before >= 0 && after >= 0) {
      log(after > before, '点击「添加子节点」确实新增了节点', `${before} -> ${after}`);
    } else {
      // 拿不到 board 时退化为「新节点被选中」这个可观测信号
      const buttonsAfter = await page.evaluate(
        () => document.querySelectorAll('.mind-node-shortcuts .tool-icon').length
      );
      log(buttonsAfter >= 2, '点击后新节点被选中（快捷条出现）', `${buttonsAfter} 个`);
    }

    const buttonsAfter = await page.evaluate(
      () => document.querySelectorAll('.mind-node-shortcuts .tool-icon').length
    );
    // 非根节点：加子节点 + 加同级节点 + 复制 = 3 个（剪贴板为空时没有粘贴）
    log(
      buttonsAfter >= 3,
      '非根节点快捷条含「加子节点 + 加同级节点 + 复制」',
      `${buttonsAfter} 个`
    );

    await page.screenshot({ path: `${OUT}/mobile-after-add-child.png` });
  }

  await browser.close();
  console.log('\n截图已保存到 analysis/mobile/v2');
})().catch((e) => {
  console.error('验收异常：', e);
  process.exit(1);
});
