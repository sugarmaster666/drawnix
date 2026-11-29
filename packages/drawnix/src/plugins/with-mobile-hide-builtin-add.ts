import { PlaitBoard } from '@plait/core';

/**
 * 移动端拦截 plait 内置「+」圆点的点击。
 *
 * 问题：内置 `+` 是画在 SVG 里的，命中判定由 plait 内部算（`getNodeMoreRef`，未导出），
 * 我们只能靠 CSS 把它变不可见。但「不可见 ≠ 不可点」——
 * 那个 20px 的区域仍然会吃掉 pointerUp 并新增子节点，用户表现为
 * 「我明明没点什么，怎么又多了一个节点」（真机实测确认存在）。
 *
 * 做法：不碰 plait 内部逻辑，只在自己的插件里包一层 `pointerUp`。
 * 命中「内置 + 的屏幕矩形」时直接吞掉这次事件，不往下传。
 *
 * 为什么用 visibility:hidden 而不是 display:none（见 mind-node-shortcuts.scss）：
 * display:none 会让 `getBoundingClientRect()` 全部归零，就测不出该拦哪儿了。
 *
 * 只做减法：右下角加节点按钮、折叠/展开、节点选中都不经过这里。
 */

/** 略大于 `.add-button` 的绘制尺寸（NODE_MORE_ICON_DIAMETER=20），给手指留容错 */
const ADD_BUTTON_HIT_RADIUS = 14;

type Rect = { left: number; top: number; right: number; bottom: number };

const getBuiltinAddButtonRects = (): Rect[] => {
  const nodes = document.querySelectorAll('.plait-board-container .add-button');
  const rects: Rect[] = [];
  nodes.forEach((node) => {
    const rect = node.getBoundingClientRect();
    // visibility:hidden 时几何依然有效；只有零尺寸才跳过（说明还没绘制出来）
    if (rect.width === 0 && rect.height === 0) {
      return;
    }
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    rects.push({
      left: cx - ADD_BUTTON_HIT_RADIUS,
      top: cy - ADD_BUTTON_HIT_RADIUS,
      right: cx + ADD_BUTTON_HIT_RADIUS,
      bottom: cy + ADD_BUTTON_HIT_RADIUS,
    });
  });
  return rects;
};

const isInside = (rects: Rect[], x: number, y: number) =>
  rects.some((rect) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom);

/**
 * @param isMobile 桌面端不拦（那里没有右下角浮动按钮，内置 `+` 是唯一入口）
 */
export const buildMobileHideBuiltinAddPlugin = (isMobile: boolean) => (board: PlaitBoard) => {
  if (!isMobile) {
    return board;
  }

  const { pointerUp } = board;
  let swallowedCount = 0;

  board.pointerUp = (event: PointerEvent) => {
    // 只拦触屏与触摸笔。鼠标（含外接鼠标）保持 plait 原行为
    const isTouchLike =
      !event.pointerType || event.pointerType === 'touch' || event.pointerType === 'pen';
    if (isTouchLike) {
      const rects = getBuiltinAddButtonRects();
      if (rects.length && isInside(rects, event.clientX, event.clientY)) {
        swallowedCount += 1;
        return;
      }
    }
    pointerUp(event);
  };

  // 供自动化测试断言拦截确实生效（不参与生产逻辑）
  (board as unknown as { __mobileAddSwallowedCount?: () => number }).__mobileAddSwallowedCount =
    () => swallowedCount;

  return board;
};
