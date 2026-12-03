import {
  getHitElementByPoint,
  PlaitBoard,
  PlaitElement,
  PlaitPointerType,
  Point,
  toHostPoint,
  toViewBoxPoint,
} from '@plait/core';
import { AbstractNode } from '@plait/layouts';
import { MindElement, PlaitMind, setMindDragging } from '@plait/mind';

/**
 * 移动端：长按节点拖动，改变层级 / 顺序。
 *
 * ## 这个插件补的是什么
 *
 * plait 内置 `withNodeDnd` 本来就实现了「拖节点到另一个节点上 → 成为它的子节点；
 * 拖到节点上下缘 → 调整顺序」。桌面端用鼠标完全正常（已实测：树结构确实变化）。
 * 触屏却拖不动 —— 而且不是「没实现」，是「实现了一半被打断」：
 * 拖到一半会留下一个半透明的 ghost 节点，松手也不消失。
 *
 * ## 根因（实测确认，不是推测）
 *
 * 触摸拖动会被浏览器判定成「滚动画布」手势。一旦认定，浏览器做两件事：
 *   1. 派发 `pointercancel`，此后不再派发 `pointermove`；
 *   2. 自己滚动画布。
 *
 * 探针数据（412×915 触屏模拟，拖一个子节点）：
 *   - 不干预：`pointermove` 只到达 **4** 次就停，`pointercancel` 触发，
 *     `board.globalPointerUp` 一次都没被调用；
 *   - 拦掉 `touchmove` 的默认行为：`pointermove` 到达 **16** 次，`pointerUp` 与
 *     `globalPointerUp` 各 **1** 次，ghost 正常回收，层级正常改变。
 *
 * 为什么别的插件没兜住：`withMoving.touchMove` 里确实有 `preventDefault()`，
 * 但它的条件是 `startPoint && activeElements.length`，而 `isMovable` 只对
 * **根节点**（`PlaitMind`）返回 true。子节点的拖动走 `withNodeDnd` 的 pointer 通道，
 * 不经过那段判断，于是没人拦这个手势。
 *
 * ## 做法
 *
 * 一次手势分三个状态：
 *
 * ```
 * 按下（命中可拖拽节点）
 *   └─ candidate ──300ms 内没超容差──▶ dragging ──▶ 抢手势，交给 plait 内置 DnD
 *         └────────超过容差──────────▶ suppressed ──▶ 用户想平移画布，全程放行给浏览器
 * ```
 *
 * - `candidate` / `suppressed` 期间**不把 pointerMove 转给 plait**；
 * - `dragging` 期间在 `touchMove` 里 `preventDefault()`，把手势从浏览器手里抢回来。
 *
 * 之后 plait 原有 DnD 就能完整跑完，我们不需要重写任何落点判定。
 *
 * ## 为什么必须「长按」而不是一按就抢
 *
 * 触屏上「从节点上起手拖动」在旧行为里是**平移画布**。一按就抢会把平移废掉，
 * 手指落在任何节点上都变成拖节点 —— 这是明显的退步。
 * 长按把两者分开：轻扫仍是平移，按住再拖才是移动节点（与「长按拖拽节点」的需求一致）。
 *
 * ## 顺带堵掉的一个旧 bug
 *
 * `withNodeDnd` 只要在节点上按下就记录 `activeElements`，随后第一个超过 5px 的
 * `pointerMove` 就开始画 ghost。触屏用户「点住节点往下滑想平移」时正好触发它，
 * 而浏览器随即接管手势发 `pointercancel` —— plait 的收尾代码（`globalPointerUp`）
 * 永远等不到，ghost 与 `.mind-node-dragging` 就永久留在画布上。
 * 实测：一次轻扫之后 ghost 一直在，直到下一次成功的拖拽才被顺手清掉。
 *
 * 因为 `candidate` / `suppressed` 期间不转发 pointerMove，plait 从没看见这次移动，
 * 它不会建 ghost，也就不需要收尾。平移本身是浏览器原生滚动，不走这条 JS 路径，
 * 因此不受影响。
 *
 * ## 不拦哪些情况
 *
 * - 根节点（语义是移动整张图，`withMoving` 自己处理）
 * - 抽象节点（不能改层级）
 * - 双指（缩放，交给 `withPinchZoom`）
 * - 鼠标 / 触控笔（桌面端行为不变）
 * - 只读画布、文本编辑中
 */

/** 长按判定时长。与 plait 框选用的 400ms 相比略短：拖节点的意图比框选更明确 */
const LONG_PRESS_MS = 300;

/** 长按成立前允许的手指抖动（屏幕像素）。超过就判定为「在平移画布」 */
const MOVE_TOLERANCE_PX = 10;

/** 长按成立后给源节点加的 class，用于视觉反馈（样式见 mind-node-shortcuts.scss） */
const LONG_PRESS_READY_CLASS = 'long-press-ready';

type Phase = 'idle' | 'candidate' | 'dragging' | 'suppressed';

type TouchDragStats = {
  /** 命中可拖拽节点、开始计时的次数 */
  candidates: number;
  /** 长按成立（真的进入拖节点）的次数 */
  activated: number;
  /** 因提前移动而被判定为平移的次数 */
  aborted: number;
  /** 抢回手势（preventDefault 生效）的次数 */
  prevented: number;
  /** 被浏览器打断（pointercancel）的次数 */
  canceled: number;
};

const STATS_KEY = '__DRAWNIX_MOBILE_TOUCH_DND__';

/**
 * 命中判定与 `withNodeDnd` 保持一致：根节点与抽象节点都不算可拖拽。
 *
 * 注意 `getHitElementByPoint` 返回的是**最上层的那个命中元素**，
 * 从子节点上按下时得到的就是该 `mind_child`，不会误判成根。
 */
const isDraggableMindNode = (board: PlaitBoard, point: Point): boolean => {
  const hit = getHitElementByPoint(board, point);
  if (!hit || !MindElement.isMindElement(board, hit)) {
    return false;
  }
  return !PlaitMind.isMind(hit) && !AbstractNode.isAbstract(hit);
};

/**
 * 兜底清理：万一 `pointercancel` 还是来了（部分 WebView 不认 preventDefault），
 * plait 的收尾代码跑不到，ghost 会留下。这里只做最小清理，不改数据。
 */
const cleanupDragGhost = (board: PlaitBoard) => {
  try {
    const host = PlaitBoard.getHost(board);
    host.querySelectorAll(':scope > g.fake-node').forEach((node) => node.remove());
    setMindDragging(board, false);
  } catch {
    // 清理失败不应影响后续手势
  }
};

export const buildMobileTouchDndPlugin = (isMobile: boolean) => (board: PlaitBoard) => {
  if (!isMobile) {
    return board;
  }

  const { pointerDown, pointerMove, pointerUp, pointerCancel, touchMove, globalPointerUp } = board;

  let phase: Phase = 'idle';
  /** 按下点（屏幕坐标），用来判断长按是否已经变成平移 */
  let pressPoint: { x: number; y: number } | null = null;
  let pressTimer: ReturnType<typeof setTimeout> | null = null;

  const stats: TouchDragStats = { candidates: 0, activated: 0, aborted: 0, prevented: 0, canceled: 0 };

  /** 当前被长按的节点 `<g>`，用来加/去视觉反馈 class */
  let dragSourceG: Element | null = null;

  const clearTimer = () => {
    if (pressTimer !== null) {
      clearTimeout(pressTimer);
      pressTimer = null;
    }
  };

  const reset = () => {
    clearTimer();
    pressPoint = null;
    phase = 'idle';
    dragSourceG?.classList.remove(LONG_PRESS_READY_CLASS);
    dragSourceG = null;
  };

  /**
   * 长按成立后的视觉反馈。
   *
   * 触屏没有 hover，用户按住 300ms 后如果界面毫无变化，就不知道「现在可以拖了」，
   * 多半会松手重按。这里给源节点加一个轻微抬起的样式（见 mind-node-shortcuts.scss），
   * 松手或取消时由 `reset()` 移除。
   */
  const markDragSource = (point: Point) => {
    try {
      const hit = getHitElementByPoint(board, point);
      const g = hit ? PlaitElement.getElementG(hit) : null;
      if (g) {
        g.classList.add(LONG_PRESS_READY_CLASS);
        dragSourceG = g;
      }
    } catch {
      // 拿不到 DOM 只是没有反馈，不影响功能
    }
  };

  /**
   * plait 的 DnD 是否留下了「按下记录」。
   *
   * `withNodeDnd.pointerDown` 只要命中非根节点就会记下 `activeElements` /
   * `startPoint`，**并且只在 `globalPointerUp` 里清**。而浏览器接管手势时
   * 只发 `pointercancel`、不发 `pointerup`，于是这份记录永不清理 ——
   * 下一次在空白处按下再滑动，plait 会拿着上一个节点凭空画出 ghost
   * （实测：平移一次画布就冒出一个幽灵节点，而且再也收不回去）。
   *
   * 这里跟踪「我们是否让它记过东西」，好在 cancel 时替它收尾。
   */
  let plaitHasPendingDrag = false;

  /**
   * 替 plait 收尾一次被取消的拖动。
   *
   * 调它自己的 `globalPointerUp` 而不是自己拼清理逻辑：
   * 那段代码负责移除 ghost、复位 `.mind-node-dragging`、清空 `activeElements`，
   * 自己复刻容易漏（它还要处理 abstract 与 rightNodeCount）。
   * 此时 `dropTarget` 一定是 null（我们没转发过 pointerMove 给它），
   * 所以不会误插入元素。
   */
  const unwindCanceledDrag = (event: Event) => {
    if (!plaitHasPendingDrag) {
      return;
    }
    plaitHasPendingDrag = false;
    try {
      globalPointerUp(event as PointerEvent);
    } catch {
      // 收尾失败也不能影响后续手势；下面再兜一次痕迹清理
    }
    cleanupDragGhost(board);
  };

  /** pointercancel 在 document 上监听：harness 没给 board 转发这个事件 */
  let cancelTarget: EventTarget | null = null;
  const onPointerCancel = (event: Event) => {
    stats.canceled += 1;
    reset();
    unwindCanceledDrag(event);
  };
  const ensureCancelListener = () => {
    const target = PlaitBoard.getViewportContainer(board);
    if (!target || target === cancelTarget) {
      return;
    }
    if (cancelTarget) {
      cancelTarget.removeEventListener('pointercancel', onPointerCancel);
    }
    cancelTarget = target;
    // 用 capture：与 plait 的监听不冲突，且先于其它逻辑
    target.addEventListener('pointercancel', onPointerCancel, true);
  };

  board.pointerDown = (event: PointerEvent) => {
    if (event.pointerType === 'touch' && event.isPrimary === false) {
      // 第二根手指落下。若正在拖节点，说明用户其实要缩放：
      // 立刻收尾，否则 plait 的 DnD 状态会一直挂着（缩放会接管 touchMove，
      // 我们再也等不到 pointerUp/cancel），下一次手势就会凭空画 ghost。
      if (phase === 'dragging') {
        stats.aborted += 1;
        reset();
        unwindCanceledDrag(event);
      }
      pointerDown(event);
      return;
    }

    if (
      event.pointerType === 'touch' &&
      event.isPrimary !== false &&
      !PlaitBoard.isReadonly(board) &&
      // 正在编辑文字时不抢：长按在文本框里应该是选词
      !PlaitBoard.hasBeenTextEditing(board) &&
      PlaitBoard.isPointer(board, PlaitPointerType.selection)
    ) {
      // 先复位上一个手势，避免上一次的计时器泄进来
      reset();
      ensureCancelListener();
      const point = toViewBoxPoint(board, toHostPoint(board, event.x, event.y));
      if (isDraggableMindNode(board, point)) {
        stats.candidates += 1;
        phase = 'candidate';
        pressPoint = { x: event.x, y: event.y };
        // plait 的 pointerDown 也做过同样的命中判定，它会记下这次按下
        plaitHasPendingDrag = true;
        pressTimer = setTimeout(() => {
          pressTimer = null;
          // 计时期间手指没怎么动 → 进入拖节点模式。
          // 浏览器要到第一次 touchmove 才决定这算不算滚动，
          // 所以此刻接管还来得及。
          if (phase === 'candidate' && pressPoint) {
            phase = 'dragging';
            stats.activated += 1;
            markDragSource(point);
          }
        }, LONG_PRESS_MS);
      }
    }
    pointerDown(event);
  };

  /**
   * `candidate` / `suppressed` 期间不转发，别让 plait 建 ghost
   * （它一见到超过 5px 的移动就开始画，见文件头注释）。
   */
  board.pointerMove = (event: PointerEvent) => {
    if (event.pointerType === 'touch' && (phase === 'candidate' || phase === 'suppressed')) {
      return;
    }
    pointerMove(event);
  };

  /**
   * 抢回手势。必须在**手指真正开始移动之后的第一帧**就 preventDefault：
   * 浏览器是在第一次 touchmove 决定「这算不算滚动」的，晚一帧它就接管了，
   * 之后只会给我们 pointercancel，再拦也收不回 pointer 事件。
   */
  board.touchMove = (event: TouchEvent) => {
    if (phase === 'candidate' && pressPoint) {
      // 落下第二根手指 → 缩放，放手
      if (event.touches && event.touches.length > 1) {
        stats.aborted += 1;
        clearTimer();
        pressPoint = null;
        phase = 'suppressed';
      } else {
        const touch = event.touches && event.touches[0];
        if (touch) {
          const dx = touch.clientX - pressPoint.x;
          const dy = touch.clientY - pressPoint.y;
          if (Math.hypot(dx, dy) > MOVE_TOLERANCE_PX) {
            // 长按还没成立就滑开了 → 用户想平移画布，放弃候选
            stats.aborted += 1;
            clearTimer();
            pressPoint = null;
            phase = 'suppressed';
          }
        }
      }
    }

    if (phase === 'dragging') {
      if (event.touches && event.touches.length > 1) {
        // 拖节点中途加了第二根手指 → 让位给缩放。
        // 必须收尾 plait 的 DnD 状态：缩放接管 touchMove 后，我们等不到
        // pointerUp/cancel，留下脏状态会让下一次手势凭空画 ghost。
        stats.aborted += 1;
        reset();
        unwindCanceledDrag(event);
      } else if (event.cancelable) {
        event.preventDefault();
        stats.prevented += 1;
      }
    }

    touchMove(event);
  };

  board.pointerUp = (event: PointerEvent) => {
    reset();
    // 正常松手时 plait 自己的 globalPointerUp 会收尾
    plaitHasPendingDrag = false;
    pointerUp(event);
  };

  board.pointerCancel = (event: PointerEvent) => {
    reset();
    // 不走 plait 的 pointerCancel：它对这个 DnD 状态一无所知，
    // 真正的收尾在 document 级的 pointercancel 监听里做
    pointerCancel(event);
  };

  board.globalPointerUp = (event: PointerEvent) => {
    plaitHasPendingDrag = false;
    globalPointerUp(event);
  };

  // 供自动化测试断言（不参与生产逻辑）
  const registry = globalThis as unknown as Record<string, TouchDragStats | undefined>;
  registry[STATS_KEY] = stats;
  (board as unknown as { __mobileTouchDndStats?: () => TouchDragStats }).__mobileTouchDndStats = () =>
    stats;

  return board;
};
