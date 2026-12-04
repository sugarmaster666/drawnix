/**
 * 真机调试日志（临时诊断用）。
 *
 * 背景：中文输入「闪回」在本机浏览器**复现不出来**（CDP IME、16ms 采样都试过），
 * 只能靠真机复现时抓现场数据。这个模块负责把 IME 期间的逐帧状态记下来，
 * 用户把日志贴回来即可定位。
 *
 * ## 怎么开启
 *
 * 在地址栏/控制台执行（Android 客户端可用 chrome://inspect 远程调试）：
 *
 * ```js
 * window.__DRAWNIX_IME_TRACE__ = true   // 开启
 * window.__DRAWNIX_IME_TRACE__ = false  // 关闭
 * ```
 *
 * 也可以从设置项打开（见 `isTraceEnabled` 支持的 localStorage 键）。
 *
 * ## 怎么取日志
 *
 * ```js
 * copy(window.__DRAWNIX_IME_LOG__())   // 复制到剪贴板
 * window.__DRAWNIX_IME_LOG__('json')   // 或拿到 JSON 字符串
 * ```
 *
 * ## 记什么
 *
 * 每一帧记录：模型里的 topic 文字、contenteditable 里的文字、
 * 节点矩形、是否有 composition 在进行、以及触发来源。
 * 「模型与 DOM 何时分叉、分叉时谁更短」就是定位闪回的关键。
 */

const TRACE_FLAG_KEY = 'drawnix_ime_trace';
/** 只保留最近这么多条，避免长时间开启把内存吃满 */
const MAX_ENTRIES = 600;

export type ImeTraceEntry = {
  /** 相对开启时刻的毫秒数 */
  t: number;
  /** plait 模型里的 topic 纯文本 */
  model: string | null;
  /** contenteditable 里的可见文字 */
  dom: string | null;
  /** 节点 `<g>` 的屏幕矩形（取四舍五入整数，便于阅读） */
  rect: { x: number; y: number; w: number; h: number } | null;
  /** foreignObject 的宽高——闪回时若它与 rect 不一致，说明尺寸被单独改过 */
  fo: { w: number; h: number } | null;
  /** foreignObject 的滚动位置——若非 0 说明内容被滚出了可视区 */
  scroll: { top: number; left: number } | null;
  /** 当前是否处于 composition 期间 */
  composing: boolean;
  /** 采样来源：帧回调 / 合成事件 / 外部同步 effect */
  source: string;
};

type Registry = {
  enabled: boolean;
  startedAt: number;
  entries: ImeTraceEntry[];
  rafId: number | null;
};

const REGISTRY_KEY = '__DRAWNIX_IME_TRACE_REGISTRY__';

const getRegistry = (): Registry => {
  const global = globalThis as unknown as Record<string, Registry | undefined>;
  if (!global[REGISTRY_KEY]) {
    global[REGISTRY_KEY] = {
      enabled: false,
      startedAt: 0,
      entries: [],
      rafId: null,
    };
  }
  return global[REGISTRY_KEY] as Registry;
};

/** 读取模型里的 topic 文字 */
const readModelText = (): string | null => {
  try {
    const board = (globalThis as unknown as { __PLAIT_BOARD_FOR_TEST__?: PlaitBoardLike })
      .__PLAIT_BOARD_FOR_TEST__;
    if (!board?.children) {
      return null;
    }
    const mind = (board.children as Array<{ type?: string; data?: { topic?: unknown } }>).find(
      (e) => e.type === 'mind'
    );
    return flatten(mind?.data?.topic) || null;
  } catch {
    return null;
  }
};

type PlaitBoardLike = { children?: unknown[] };

const flatten = (node: unknown): string => {
  if (!node || typeof node !== 'object') {
    return '';
  }
  const record = node as { text?: unknown; children?: unknown };
  if (typeof record.text === 'string') {
    return record.text;
  }
  if (Array.isArray(record.children)) {
    return record.children.map(flatten).join('');
  }
  return '';
};

const round = (n: number) => Math.round(n);

/** 采一帧 */
export const captureImeTraceFrame = (source: string, composing: boolean) => {
  const registry = getRegistry();
  if (!registry.enabled) {
    return;
  }
  const ce = document.querySelector('[contenteditable="true"]') as HTMLElement | null;
  const g = ce?.closest('g[plait-data-id]') as SVGGElement | null;
  const fo = g?.querySelector('foreignObject') as SVGForeignObjectElement | null;

  let rect: ImeTraceEntry['rect'] = null;
  if (g) {
    const r = g.getBoundingClientRect();
    rect = { x: round(r.x), y: round(r.y), w: round(r.width), h: round(r.height) };
  }
  let foSize: ImeTraceEntry['fo'] = null;
  let scroll: ImeTraceEntry['scroll'] = null;
  if (fo) {
    const r = fo.getBoundingClientRect();
    foSize = { w: round(r.width), h: round(r.height) };
    scroll = { top: round(fo.scrollTop ?? 0), left: round(fo.scrollLeft ?? 0) };
  }

  registry.entries.push({
    t: round(performance.now() - registry.startedAt),
    model: readModelText(),
    dom: ce?.innerText ?? null,
    rect,
    fo: foSize,
    scroll,
    composing,
    source,
  });
  if (registry.entries.length > MAX_ENTRIES) {
    registry.entries.shift();
  }
};

/** 逐帧采样循环 */
const tick = () => {
  const registry = getRegistry();
  if (!registry.enabled) {
    registry.rafId = null;
    return;
  }
  captureImeTraceFrame('raf', isComposing());
  registry.rafId = requestAnimationFrame(tick);
};

let composingState = false;
export const setImeTraceComposing = (value: boolean) => {
  composingState = value;
};
const isComposing = () => composingState;

export const startImeTrace = () => {
  const registry = getRegistry();
  if (registry.enabled) {
    return;
  }
  registry.enabled = true;
  registry.startedAt = performance.now();
  registry.entries = [];
  registry.rafId = requestAnimationFrame(tick);
};

export const stopImeTrace = () => {
  const registry = getRegistry();
  registry.enabled = false;
  if (registry.rafId !== null) {
    cancelAnimationFrame(registry.rafId);
    registry.rafId = null;
  }
};

export const isImeTraceEnabled = () => {
  const registry = getRegistry();
  return registry.enabled;
};

/** 导出日志：`json` 返回 JSON 字符串，`text` 返回可读表格 */
export const dumpImeTrace = (format: 'json' | 'text' = 'text'): string => {
  const registry = getRegistry();
  if (format === 'json') {
    return JSON.stringify(registry.entries, null, 2);
  }
  if (!registry.entries.length) {
    return '（没有记录。确认已执行 window.__DRAWNIX_IME_TRACE__ = true）';
  }
  const lines = registry.entries.map((e) => {
    const dom = e.dom === null ? 'null' : JSON.stringify(e.dom);
    const model = e.model === null ? 'null' : JSON.stringify(e.model);
    const fo = e.fo ? `${e.fo.w}x${e.fo.h}` : '-';
    const sc = e.scroll ? `${e.scroll.left},${e.scroll.top}` : '-';
    return `${String(e.t).padStart(6)}ms [${e.source}]${e.composing ? '*' : ' '} dom=${dom} model=${model} fo=${fo} scroll=${sc}`;
  });
  return lines.join('\n');
};

/**
 * 安装全局调试入口。
 *
 * 用 `Object.defineProperty` 而不是普通赋值，这样在控制台直接写
 * `window.__DRAWNIX_IME_TRACE__ = true` 就能开关，不用记两个函数名。
 */
export const installImeTraceDebugHooks = () => {
  const global = globalThis as unknown as Record<string, unknown>;
  if (global.__DRAWNIX_IME_TRACE_HOOKED__) {
    return;
  }
  global.__DRAWNIX_IME_TRACE_HOOKED__ = true;

  // 接收 react-text 发来的合成态信号。
  // 两边用 globalThis 上的同一个槽位通信（见 react-text/src/ime-trace-bridge.ts），
  // 避免下层包反向依赖宿主。
  const bridgeSlot = '__DRAWNIX_IME_COMPOSITION_HANDLER__';
  (globalThis as unknown as Record<string, unknown>)[bridgeSlot] = (
    composing: boolean,
    source: string
  ) => {
    setImeTraceComposing(composing);
    captureImeTraceFrame(source, composing);
  };

  Object.defineProperty(global, '__DRAWNIX_IME_TRACE__', {
    configurable: true,
    get: () => isImeTraceEnabled(),
    set: (value: boolean) => {
      if (value) {
        startImeTrace();
        // eslint-disable-next-line no-console
        console.log(
          '[drawnix] IME 追踪已开启。复现闪回后执行 copy(window.__DRAWNIX_IME_LOG__()) 取日志'
        );
      } else {
        stopImeTrace();
      }
    },
  });

  global.__DRAWNIX_IME_LOG__ = (format?: 'json' | 'text') => dumpImeTrace(format ?? 'text');

  // 支持从 localStorage 预置（部分场景不方便开控制台）
  try {
    if (window.localStorage.getItem(TRACE_FLAG_KEY) === '1') {
      startImeTrace();
    }
  } catch {
    // localStorage 不可用就忽略
  }
};
