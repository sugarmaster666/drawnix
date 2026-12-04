/**
 * 从 `react-text` 到宿主 App 的诊断信号桥。
 *
 * `Text` 组件是 plait 内部通过 `board.renderText` 实例化的，
 * 我们没法给它传 prop。而「IME 期间到底发生了什么」只有它知道，
 * 所以用一个小桥把信号送出去：App 侧注册处理函数即可，没注册就是空操作。
 *
 * 这**不参与任何渲染逻辑**，纯粹用于真机诊断（见 platform/ime-trace.ts）。
 */

type CompositionHandler = (composing: boolean, source: string) => void;

/**
 * 用 globalThis 上的一个槽位通信，而不是直接 import 宿主模块。
 *
 * 原因：`react-text` 是被 `drawnix` 依赖的下层包，反过来 import 会造成循环。
 * 且 `Text` 在单测/独立使用时不接宿主也应当正常工作 —— 没挂处理器就是空操作。
 */
const SLOT = '__DRAWNIX_IME_COMPOSITION_HANDLER__';

type GlobalWithSlot = Record<string, CompositionHandler | undefined>;

/** App 侧调用，注册/替换处理器；传 null 取消 */
export const setImeCompositionHandler = (next: CompositionHandler | null) => {
  const global = globalThis as unknown as GlobalWithSlot;
  if (next) {
    global[SLOT] = next;
  } else {
    delete global[SLOT];
  }
};

/** `Text` 内部调用 */
export const notifyImeTrace = (composing: boolean, source: string) => {
  const handler = (globalThis as unknown as GlobalWithSlot)[SLOT];
  handler?.(composing, source);
};
