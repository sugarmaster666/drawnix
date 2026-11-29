import {
  BoardTransforms,
  getRectangleByElements,
  getSelectedElements,
  getViewportOrigination,
  RectangleClient,
  toHostPointFromViewBoxPoint,
  toScreenPointFromHostPoint,
} from '@plait/core';
import { useBoard } from '@plait-board/react-board';
import { useEffect, useRef } from 'react';
import { useDrawnix } from '../hooks/use-drawnix';
import { useKeyboardOverlap } from '../hooks/use-keyboard-inset';
import { useTextEditing } from '../hooks/use-text-editing';
import { getUsableViewportBottom } from '../platform/keyboard-inset';

/**
 * 键盘弹出时把正在编辑的节点挪进可见区。
 *
 * 问题：Android 客户端里 WebView 是整屏画布，输入法直接盖住下半部分；
 * 而思维导图节点是**向右无限延伸**的，连续加子节点很容易把当前节点推到屏幕右侧之外。
 * 两种情况下用户都看不见自己在打什么字。
 *
 * 做法：键盘弹出后量一次编辑中节点的屏幕矩形，
 *   - 节点**完全可见** → 不动（避免每次弹键盘都动画布）
 *   - 节点被键盘/工具栏挡住，或跑到左右屏幕外 → 平移视口把它挪到可视区中心
 *
 * 只平移、不缩放：缩放会让正在输入的光标位置乱跳。
 * 键盘收起后不还原——还原会把用户手动拖过的画布拽回去，反而更迷惑。
 */

/** 节点四周至少留出的空隙 */
const SAFE_GAP = 16;
/** 判定「已经到底」的像素容差，避免 1px 抖动反复平移 */
const OVERFLOW_TOLERANCE = 2;
/** 键盘弹出动画结束后再校正一次，兜住「先收到高度、后重排布局」的机型 */
const SETTLE_DELAY = 260;
/** 触发二次校正的等待上限，防止无限重排 */
const MAX_SETTLE_ATTEMPTS = 2;

/**
 * 可视区（屏幕坐标系）。
 *
 * 不能只看键盘：键盘弹出时底部工具栏也会跟着抬到键盘上方，它同样盖住画布。
 * 上边界取顶部工具栏的下沿，避免把节点挪到工具栏底下。
 */
const getUsableRect = () => {
  const top = 60; // 顶部创建工具栏高度 + 安全区，保守取 60
  const keyboardBottom = getUsableViewportBottom();
  const toolbar = document.querySelector('.app-toolbar');
  const bottom = toolbar
    ? Math.min(keyboardBottom, toolbar.getBoundingClientRect().top)
    : keyboardBottom;
  return {
    left: SAFE_GAP,
    right: window.innerWidth - SAFE_GAP,
    top,
    bottom,
  };
};

export const MobileKeyboardViewport = () => {
  const board = useBoard();
  const { appState } = useDrawnix();
  const keyboardOverlap = useKeyboardOverlap();
  const isTextEditing = useTextEditing();
  const isMobile = appState.isMobile;
  const { selection, children } = board;

  // 记录上一次请求过的目标 origination。
  // 无限画布滚到边界时浏览器会把 scrollTop 夹回去，平移就失效了；
  // 没有这个记录，重试会反复算出同一个目标并无限触发 updateViewport。
  const lastTargetRef = useRef<[number, number] | null>(null);

  useEffect(() => {
    if (!isMobile || keyboardOverlap <= 0) {
      lastTargetRef.current = null;
      return;
    }
    if (!isTextEditing) {
      return;
    }

    const adjustOnce = () => {
      const elements = getSelectedElements(board);
      if (!elements.length) {
        return;
      }
      const rectangle = getRectangleByElements(board, elements, false);
      const [start, end] = RectangleClient.getPoints(rectangle);
      const screenStart = toScreenPointFromHostPoint(
        board,
        toHostPointFromViewBoxPoint(board, start)
      );
      const screenEnd = toScreenPointFromHostPoint(board, toHostPointFromViewBoxPoint(board, end));
      const nodeLeft = screenStart[0];
      const nodeTop = screenStart[1];
      const nodeRight = screenEnd[0];
      const nodeBottom = screenEnd[1];

      const usable = getUsableRect();
      const usableWidth = usable.right - usable.left;
      const usableHeight = usable.bottom - usable.top;
      const nodeWidth = nodeRight - nodeLeft;
      const nodeHeight = nodeBottom - nodeTop;

      let deltaX = 0;
      let deltaY = 0;

      // —— 横向 ——
      // 节点比可视区还宽时，优先保证左边可见（阅读起点在左）
      if (nodeWidth >= usableWidth) {
        deltaX = usable.left - nodeLeft;
      } else if (nodeRight > usable.right) {
        deltaX = usable.right - nodeRight;
      } else if (nodeLeft < usable.left) {
        deltaX = usable.left - nodeLeft;
      }

      // —— 纵向 ——
      if (nodeHeight >= usableHeight) {
        deltaY = usable.top - nodeTop;
      } else if (nodeBottom > usable.bottom) {
        deltaY = usable.bottom - nodeBottom;
      } else if (nodeTop < usable.top) {
        deltaY = usable.top - nodeTop;
      }

      // 完全可见：不动。这条很重要——否则每次弹键盘都会把画布拽一下
      if (Math.abs(deltaX) <= OVERFLOW_TOLERANCE && Math.abs(deltaY) <= OVERFLOW_TOLERANCE) {
        return;
      }

      const origination = getViewportOrigination(board);
      if (!origination) {
        return;
      }
      const zoom = board.viewport.zoom || 1;
      // 注意符号：origination 是「视口左上角对应的 viewBox 坐标」，
      // 节点屏幕位置 = (节点viewBox坐标 - origination) * zoom。
      // 所以 origination 增大 → 内容向左/上移动。
      // 要让节点朝 delta 方向移动，必须减去 delta 而不是加上。
      const target: [number, number] = [
        origination[0] - deltaX / zoom,
        origination[1] - deltaY / zoom,
      ];
      const lastTarget = lastTargetRef.current;
      if (
        lastTarget &&
        Math.abs(lastTarget[0] - target[0]) < 0.5 &&
        Math.abs(lastTarget[1] - target[1]) < 0.5
      ) {
        // 同一个目标已经请求过却没生效，说明滚到头了，别刷
        return;
      }
      lastTargetRef.current = target;
      BoardTransforms.updateViewport(board, target);
    };

    adjustOnce();
    // 布局可能在键盘动画结束后才稳定（换行、字号变化），再校正一次
    const timers: number[] = [];
    for (let i = 0; i < MAX_SETTLE_ATTEMPTS; i++) {
      timers.push(window.setTimeout(adjustOnce, SETTLE_DELAY * (i + 1)));
    }
    return () => timers.forEach((timer) => window.clearTimeout(timer));
    // 故意不依赖 viewport：平移本身会改 viewport，
    // 若把 viewport 放进依赖，用户手动拖动画布时会被不断拽回来。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMobile, keyboardOverlap, isTextEditing, selection, children, board]);

  return null;
};
