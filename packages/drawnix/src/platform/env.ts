/**
 * 运行环境判定。
 *
 * 三个宿主：
 * - `web`     浏览器直接打开 dist / dev server
 * - `electron` Electron 渲染进程（通过 preload 注入 window.__DRAWNIX_HOST__）
 * - `capacitor` Android/iOS WebView（Capacitor 注入 window.Capacitor）
 *
 * 注意：Electron 里 window.Capacitor 也可能被打进 bundle，所以先判 Electron。
 */

export type HostKind = 'web' | 'electron' | 'capacitor';

type NativeBridge = {
  kind: 'desktop';
  platform: string;
  openFile: (options: NativeOpenFileOptions) => Promise<NativeOpenedFile[]>;
  saveFile: (options: NativeSaveFileOptions) => Promise<NativeSaveFileResult>;
  openExternal: (url: string) => Promise<void>;
};

export type NativeOpenFileOptions = {
  extensions?: string[];
  mimeTypes?: string[];
  description?: string;
  multiple?: boolean;
};

export type NativeOpenedFile = {
  name: string;
  mimeType: string;
  /** base64，不含 data: 前缀 */
  data: string;
  /** 绝对路径，用于后续「保存」直接覆写 */
  filePath?: string;
};

export type NativeSaveFileOptions = {
  fileName: string;
  description?: string;
  extensions?: string[];
  /** base64，不含 data: 前缀 */
  data: string;
  /** 已知目标路径时直接覆写，不弹对话框 */
  filePath?: string;
};

export type NativeSaveFileResult = {
  canceled: boolean;
  filePath?: string;
};

declare global {
  interface Window {
    __DRAWNIX_HOST__?: NativeBridge;
  }
}

const getNativeBridge = (): NativeBridge | undefined => {
  if (typeof window === 'undefined') {
    return undefined;
  }
  return window.__DRAWNIX_HOST__;
};

/**
 * 一旦判定为 Capacitor 就记住。
 *
 * 原因：`@capacitor/core` 首次被 import 时会用自己那份对象覆盖 `window.Capacitor`
 * （`globalThis.Capacitor = createCapacitor(globalThis)`），
 * 此后 `isNativePlatform()` 就取决于原生桥是否真的注入过。
 * 真机上没问题，但「先加载 core、再判断宿主」的顺序会让判定翻车
 * （自动化测试伪造的 Capacitor 也会被覆盖掉，`with-mobile-keyboard` 就因此失效过）。
 * 宿主类型在一次会话内不会变，所以记住首次判定结果最稳。
 */
let capacitorDetected = false;

/** 模块加载瞬间的快照：env.ts 是依赖图里最早被求值的模块之一 */
const capacitorAtLoad =
  typeof window !== 'undefined' &&
  !!(
    window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }
  ).Capacitor?.isNativePlatform?.();

export const getHostKind = (): HostKind => {
  if (getNativeBridge()?.kind === 'desktop') {
    return 'electron';
  }
  if (
    capacitorDetected ||
    capacitorAtLoad ||
    (typeof window !== 'undefined' &&
      (
        window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }
      ).Capacitor?.isNativePlatform?.())
  ) {
    capacitorDetected = true;
    return 'capacitor';
  }
  return 'web';
};

export const isElectron = () => getHostKind() === 'electron';

export const isCapacitor = () => getHostKind() === 'capacitor';

export const isDesktopShell = () => getHostKind() !== 'web';

export const getNativeHostBridge = getNativeBridge;

/** file:// 下的页面（Electron loadFile）没有可用的 Service Worker 与部分 API */
export const isFileProtocol = () =>
  typeof window !== 'undefined' && window.location.protocol === 'file:';
