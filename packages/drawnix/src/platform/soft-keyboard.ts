import { getHostKind } from './env';

/**
 * 输入法（软键盘）唤醒。
 *
 * 背景：Android WebView 只有在「用户手势的同步执行栈内」focus 可编辑元素时才会弹出输入法。
 * 而 plait 的编辑流程是异步的——
 *   双击 -> textManage.edit() -> setTimeout 设选区 -> React 重渲染 -> useEffect 里 focus
 * 实测从 dblclick 到 focus 有 ~124ms 延迟，此时已脱离手势窗口，
 * 于是光标出现了但键盘不弹，用户必须再点一次。
 *
 * 解法：进入编辑态后，在 Capacitor 原生环境里显式调用 Keyboard.show()。
 * 这个 API 只在 Android 生效（iOS 系统层面不允许程序主动唤起键盘）。
 */

type KeyboardModule = {
  Keyboard: { show: () => Promise<void> };
};

export const showSoftKeyboard = (): void => {
  if (getHostKind() !== 'capacitor') {
    return;
  }
  // 动态导入，避免把 Capacitor 依赖打进纯 Web 包的首屏
  void import('@capacitor/keyboard')
    .then((module) => {
      const { Keyboard } = module as unknown as KeyboardModule;
      return Keyboard.show();
    })
    .catch((error) => {
      // 浏览器里跑会报 "plugin is not implemented on web"，属预期；
      // iOS 系统层面也不允许程序主动唤起键盘，同样降级为默认行为
      console.debug('[soft-keyboard] show() unavailable:', (error as Error)?.message);
    });
};
