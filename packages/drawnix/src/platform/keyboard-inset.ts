import { getHostKind } from './env';

/**
 * 软键盘遮挡高度（CSS px）的全局订阅。
 *
 * 为什么需要：Android 客户端的 WebView 是一整块全屏画布，
 * 输入法弹出时系统不会把 WebView 缩小（`capacitor.config.ts` 里 `Keyboard.resize: 'none'`，
 * Android 侧默认又是 adjustPan），键盘直接盖在画布下半部分上——
 * 正在编辑的节点经常正好落在被盖住的那块区域。
 *
 * 所以这里把「键盘高度」收敛成一个可订阅的数值，交给两处消费：
 * - `components/mobile-keyboard-viewport.tsx`：平移画布，让编辑中的节点留在可见区
 * - `styles/index.scss`：抬升底部工具条与「加节点」浮动按钮
 *
 * 两个信号源：
 * 1. `@capacitor/keyboard` 的 `keyboardWillShow`（带 keyboardHeight，Android 上可靠）
 * 2. `visualViewport` 高度变化（浏览器 / PWA 下唯一可用的信号）
 *
 * 关键概念 **overlap（遮挡高度）= 键盘高度 − WebView 自身被压缩的高度**。
 * 如果宿主是 adjustResize（WebView 变矮），布局已经让开了键盘，
 * 再加一次 CSS 偏移就会重复计算，所以对外暴露的是 overlap 而不是原始键盘高度。
 */

type Listener = () => void;

type InsetSource = 'none' | 'native' | 'visual';

type Registry = {
  /** 当前键盘高度（CSS px），未弹出为 0 */
  inset: number;
  source: InsetSource;
  /** 键盘未弹出时的布局视口高度，用来推算 WebView 是否已被压缩 */
  baselineHeight: number;
  /** 键盘未弹出时的 visualViewport 高度 */
  baselineVisualHeight: number;
  listeners: Set<Listener>;
  initialized: boolean;
};

const REGISTRY_KEY = '__DRAWNIX_KEYBOARD_INSET__';

type KeyboardModule = {
  Keyboard: {
    addListener: (
      eventName: 'keyboardWillShow' | 'keyboardWillHide',
      listenerFunc: (info: { keyboardHeight: number }) => void
    ) => Promise<unknown>;
  };
};

const getRegistry = (): Registry => {
  const holder = globalThis as unknown as Record<string, Registry | undefined>;
  let registry = holder[REGISTRY_KEY];
  if (!registry) {
    registry = {
      inset: 0,
      source: 'none',
      baselineHeight: typeof window === 'undefined' ? 0 : window.innerHeight,
      baselineVisualHeight:
        typeof window === 'undefined' ? 0 : (window.visualViewport?.height ?? window.innerHeight),
      listeners: new Set(),
      initialized: false,
    };
    holder[REGISTRY_KEY] = registry;
  }
  return registry;
};

const notify = () => {
  // 复制一份再遍历：监听者可能在回调里退订
  for (const listener of Array.from(getRegistry().listeners)) {
    listener();
  }
};

/** WebView 因为键盘而变矮了多少（adjustResize 场景下 > 0） */
const getLayoutShrink = () => {
  const registry = getRegistry();
  if (!registry.baselineHeight) {
    return 0;
  }
  return Math.max(0, registry.baselineHeight - window.innerHeight);
};

export const getKeyboardInset = (): number => getRegistry().inset;

/** 键盘实际盖住的布局视口高度；为 0 表示布局已经自己让开了 */
export const getKeyboardOverlap = (): number => {
  const registry = getRegistry();
  if (registry.inset <= 0) {
    return 0;
  }
  return Math.max(0, registry.inset - getLayoutShrink());
};

/**
 * 可视区域底边在 `getBoundingClientRect` 坐标系下的 y。
 * 取 visualViewport 与「布局视口 − 遮挡高度」的较小值，
 * 这样 resize / pan 两种宿主行为都能算对。
 */
export const getUsableViewportBottom = (): number => {
  if (typeof window === 'undefined') {
    return 0;
  }
  const visual = window.visualViewport;
  const byVisual = visual ? visual.offsetTop + visual.height : window.innerHeight;
  const byLayout = window.innerHeight - getKeyboardOverlap();
  return Math.min(byVisual, byLayout);
};

export const subscribeKeyboardInset = (listener: Listener): (() => void) => {
  const { listeners } = getRegistry();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const setKeyboardInset = (inset: number, source: InsetSource = 'native'): void => {
  const registry = getRegistry();
  const next = Number.isFinite(inset) ? Math.max(0, Math.round(inset)) : 0;
  if (next > 0) {
    registry.source = source;
  } else if (registry.source === source) {
    registry.source = 'none';
  }
  if (registry.inset === next) {
    return;
  }
  registry.inset = next;
  notify();
};

/** 键盘关闭时刷新基线，处理旋转屏幕、地址栏收起等导致的高度变化 */
const refreshBaseline = () => {
  const registry = getRegistry();
  if (registry.inset > 0) {
    return;
  }
  registry.baselineHeight = window.innerHeight;
  registry.baselineVisualHeight = window.visualViewport?.height ?? window.innerHeight;
};

const trackNativeKeyboard = () => {
  if (getHostKind() !== 'capacitor') {
    return;
  }
  // 动态导入：纯 Web 包里不该把 Capacitor 依赖打进首屏
  void import('@capacitor/keyboard')
    .then((module) => {
      const { Keyboard } = module as unknown as KeyboardModule;
      // 注意：非原生环境（含被伪造 Capacitor 的浏览器测试）里 addListener
      // 返回的是会 reject 的 Promise，必须自己兜住，否则会冒出未捕获的 pageerror
      const safeAdd = (
        eventName: 'keyboardWillShow' | 'keyboardWillHide',
        handler: (info: { keyboardHeight: number }) => void
      ) => {
        Promise.resolve(Keyboard.addListener(eventName, handler)).catch((error: unknown) => {
          console.debug('[keyboard-inset] listener unavailable:', (error as Error)?.message);
        });
      };
      safeAdd('keyboardWillShow', (info) => {
        setKeyboardInset(info?.keyboardHeight ?? 0, 'native');
      });
      safeAdd('keyboardWillHide', () => {
        setKeyboardInset(0, 'native');
      });
    })
    .catch((error) => {
      console.debug('[keyboard-inset] native listener unavailable:', (error as Error)?.message);
    });
};

const trackVisualViewport = () => {
  const visual = window.visualViewport;
  if (!visual) {
    return;
  }
  const handleResize = () => {
    const registry = getRegistry();
    // 原生信号优先：Capacitor 给的键盘高度比推导值准
    if (registry.source === 'native') {
      return;
    }
    const shrink = Math.max(0, registry.baselineVisualHeight - visual.height);
    // 小于 120px 的抖动多半是地址栏/工具栏收起，不是键盘
    setKeyboardInset(shrink >= 120 ? shrink : 0, 'visual');
  };
  visual.addEventListener('resize', handleResize);
  window.addEventListener('resize', refreshBaseline);
  window.addEventListener('orientationchange', refreshBaseline);
};

/**
 * 启动键盘高度监听。幂等，重复调用不会叠加监听。
 */
export const initKeyboardInsetTracking = (): void => {
  if (typeof window === 'undefined') {
    return;
  }
  const registry = getRegistry();
  if (registry.initialized) {
    return;
  }
  registry.initialized = true;
  refreshBaseline();
  trackNativeKeyboard();
  trackVisualViewport();

  // 供自动化测试模拟键盘高度：真实设备上由原生事件驱动，
  // 浏览器里没有键盘可弹，Playwright 只能通过这个钩子复现遮挡场景。
  (window as unknown as Record<string, unknown>)['__DRAWNIX_SET_KEYBOARD_INSET__'] = (px: number) =>
    setKeyboardInset(px, 'native');
};
