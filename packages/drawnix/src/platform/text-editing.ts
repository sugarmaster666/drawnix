/**
 * 全局「是否正在编辑文本」信号。
 *
 * 为什么不用 `PlaitBoard.hasBeenTextEditing`：它读的是 WeakMap，
 * 进入/退出编辑态并不会产生 operation，所以 React 组件不会因此重渲染——
 * 拿它做渲染条件会永远停在旧值上。
 *
 * 这里用 MutationObserver 盯 `contenteditable`：
 * 这也是 `plugins/with-mobile-keyboard.ts` 已经验证过可靠的那条路径
 * （必须同时听 attributes 与 childList，新增节点是全新元素、属性没变化）。
 */

type Listener = () => void;

type Registry = {
  editing: boolean;
  listeners: Set<Listener>;
  observer?: MutationObserver;
  frame?: number;
  initialized: boolean;
};

const REGISTRY_KEY = '__DRAWNIX_TEXT_EDITING__';

const getRegistry = (): Registry => {
  const holder = globalThis as unknown as Record<string, Registry | undefined>;
  let registry = holder[REGISTRY_KEY];
  if (!registry) {
    registry = { editing: false, listeners: new Set(), initialized: false };
    holder[REGISTRY_KEY] = registry;
  }
  return registry;
};

const notify = () => {
  for (const listener of Array.from(getRegistry().listeners)) {
    listener();
  }
};

const detect = (): boolean => {
  if (typeof document === 'undefined') {
    return false;
  }
  return !!document.querySelector('[contenteditable="true"]');
};

const scheduleDetect = () => {
  const registry = getRegistry();
  if (registry.frame !== undefined) {
    return;
  }
  // 打字时 mutation 会连续触发，合并到一帧里算一次
  registry.frame = requestAnimationFrame(() => {
    registry.frame = undefined;
    const next = detect();
    if (next === registry.editing) {
      return;
    }
    registry.editing = next;
    notify();
  });
};

export const isTextEditing = (): boolean => getRegistry().editing;

export const subscribeTextEditing = (listener: Listener): (() => void) => {
  initTextEditingTracking();
  const { listeners } = getRegistry();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** 启动监听。幂等。 */
export const initTextEditingTracking = (): void => {
  if (typeof document === 'undefined') {
    return;
  }
  const registry = getRegistry();
  if (registry.initialized) {
    return;
  }
  registry.initialized = true;
  registry.editing = detect();
  const observer = new MutationObserver(scheduleDetect);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['contenteditable'],
    childList: true,
    subtree: true,
  });
  registry.observer = observer;
};
