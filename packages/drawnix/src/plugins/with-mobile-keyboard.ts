import { PlaitBoard } from '@plait/core';
import { showSoftKeyboard } from '../platform/soft-keyboard';
import { getHostKind } from '../platform/env';

/**
 * 移动端输入法自动唤醒。
 *
 * 问题：plait 进入文本编辑是异步完成的
 *   双击 -> textManage.edit() -> setTimeout 设选区 -> React 重渲染 -> useEffect 里 focus
 * 实测 contenteditable 变 true 与 DOM focus 之间有 ~108ms 间隔，
 * 已脱离用户手势窗口，Android WebView 因此不弹输入法——光标有了，键盘没有。
 * 同理，新增子/兄弟节点后自动进入编辑也走这条路径。
 *
 * 做法：contenteditable 一变为 true 就调原生 Keyboard.show()，抢在 focus 之前。
 * 不依赖 plait 私有实现，不改 node_modules。
 */

const REGISTRY_KEY = '__DRAWNIX_MOBILE_KEYBOARD__';

type Installed = {
  observer: MutationObserver;
  focusInHandler: (event: FocusEvent) => void;
};

export const withMobileKeyboard = (board: PlaitBoard) => {
  // 只有 Capacitor 的 Android WebView 需要；浏览器和 Electron 原生就会弹
  if (getHostKind() !== 'capacitor') {
    return board;
  }

  const registry = globalThis as unknown as Record<string, Installed | undefined>;
  // 幂等：重复渲染时不要叠加监听
  if (registry[REGISTRY_KEY]) {
    return board;
  }

  let lastShowAt = 0;
  // 去抖：MutationObserver 与 focusin 对同一次编辑可能各触发一次，
  // 连续 show() 会让部分机型键盘闪一下
  const trigger = () => {
    const now = Date.now();
    if (now - lastShowAt < 300) {
      return;
    }
    lastShowAt = now;
    showSoftKeyboard();
  };

  // 观察整个文档而不是 board 容器：插件初始化时画布容器可能尚未挂载。
  // 必须同时监听 childList：新增节点会创建全新的 contenteditable 元素
  // （属性没变化，只靠 attributeFilter 会漏掉）。
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      // 1) 已有元素从不可编辑变为可编辑
      if (mutation.type === 'attributes') {
        const target = mutation.target as HTMLElement;
        if (target.getAttribute?.('contenteditable') === 'true') {
          trigger();
          return;
        }
      }
      // 2) 新增了本来就处于可编辑态的元素
      if (mutation.type === 'childList') {
        for (const node of Array.from(mutation.addedNodes)) {
          if (!(node instanceof HTMLElement)) {
            continue;
          }
          const editable =
            node.isContentEditable || node.querySelector?.('[contenteditable="true"]');
          if (editable) {
            trigger();
            return;
          }
        }
      }
    }
  });

  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['contenteditable'],
    childList: true,
    subtree: true,
  });

  // 兜底：focus 真正落进可编辑区时再补一次
  const focusInHandler = (event: FocusEvent) => {
    const target = event.target as HTMLElement | null;
    if (target?.isContentEditable) {
      trigger();
    }
  };
  document.addEventListener('focusin', focusInHandler, true);

  registry[REGISTRY_KEY] = { observer, focusInHandler };

  return board;
};
