import type { FileSystemHandle as BrowserFileSystemHandle } from 'browser-fs-access';
import {
  fileOpen as _fileOpen,
  fileSave as _fileSave,
  supported as nativeFileSystemSupported,
} from 'browser-fs-access';
import { MIME_TYPES } from '../constants';
import { getHostKind, getNativeHostBridge } from './env';
import { base64ToBlob, blobToBase64 } from './binary';

type FILE_EXTENSION = Exclude<keyof typeof MIME_TYPES, 'binary'>;

/**
 * 跨宿主的文件句柄：
 * - 浏览器：File System Access API 的 FileSystemFileHandle
 * - Electron：我们自己维护的绝对路径令牌（Electron 不支持 showSaveFilePicker）
 * - Capacitor：SAF 的 content:// URI 令牌（打开文件后保存要写回它）
 */
export type NativePathHandle = {
  readonly __drawnixHandle: 'native-path';
  readonly filePath: string;
};

/** Android SAF 打开的文件句柄：带着 content:// URI，保存时直接覆写 */
export type SafUriHandle = {
  readonly __drawnixHandle: 'saf-uri';
  readonly uri: string;
  readonly fileName: string;
};

export type FileSystemHandle =
  | BrowserFileSystemHandle
  | FileSystemFileHandle
  | NativePathHandle
  | SafUriHandle;

export const isNativePathHandle = (handle: unknown): handle is NativePathHandle =>
  !!handle &&
  typeof handle === 'object' &&
  '__drawnixHandle' in (handle as object) &&
  (handle as NativePathHandle).__drawnixHandle === 'native-path';

export const isSafUriHandle = (handle: unknown): handle is SafUriHandle =>
  !!handle &&
  typeof handle === 'object' &&
  '__drawnixHandle' in (handle as object) &&
  (handle as SafUriHandle).__drawnixHandle === 'saf-uri';

const createNativePathHandle = (filePath: string): NativePathHandle => ({
  __drawnixHandle: 'native-path',
  filePath,
});

const toExtensionList = (extensions?: FILE_EXTENSION[]) =>
  extensions?.reduce((acc, ext) => {
    if (ext === 'jpg') {
      return acc.concat('.jpg', '.jpeg');
    }
    return acc.concat(`.${ext}`);
  }, [] as string[]) ?? [];

const toMimeTypeList = (extensions?: FILE_EXTENSION[]) =>
  extensions?.reduce((acc, type) => {
    acc.push(MIME_TYPES[type]);
    return acc;
  }, [] as string[]) ?? [];

export const fileOpen = async <M extends boolean | undefined = false>(opts: {
  extensions?: FILE_EXTENSION[];
  description: string;
  multiple?: M;
}): Promise<M extends false | undefined ? File : File[]> => {
  type RetType = M extends false | undefined ? File : File[];

  if (getHostKind() === 'electron') {
    const bridge = getNativeHostBridge()!;
    const entries = await bridge.openFile({
      extensions: toExtensionList(opts.extensions),
      mimeTypes: toMimeTypeList(opts.extensions),
      description: opts.description,
      multiple: opts.multiple ?? false,
    });
    const files = entries.map((entry) => {
      const file = new File(
        [base64ToBlob(entry.data, entry.mimeType || 'application/octet-stream')],
        entry.name,
        { type: entry.mimeType || 'application/octet-stream' }
      );
      // 复用 browser-fs-access 的约定：File.handle 让「保存」能直接覆写原文件
      if (entry.filePath) {
        (file as File & { handle?: NativePathHandle }).handle = createNativePathHandle(
          entry.filePath
        );
      }
      return file;
    });
    return (opts.multiple ? files : files[0]) as RetType;
  }

  if (getHostKind() === 'capacitor') {
    /*
     * Android 上必须走原生 SAF 打开文件，不能用 `<input type="file">`。
     *
     * 原因：input 只给 JS 一个 File 对象，**拿不到 content:// URI**，
     * 于是「打开文件 → 保存」时 App 不知道这个文件在哪，
     * 只能重新弹框问位置（用户看到的就是「打开一个文件再保存还弹窗」）。
     * SAF 能拿到 URI + 持久读写授权，保存时直接覆写原文件即可。
     */
    const { openDrawnixFile } = await import('./native-files');
    const opened = await openDrawnixFile();
    if (!opened) {
      // 用户取消：返回一个空 File 让上层按取消处理
      return (opts.multiple ? [] : new File([], '')) as RetType;
    }
    const file = new File([opened.blob], opened.name, {
      type: opened.mimeType || 'application/octet-stream',
    });
    // 复用 browser-fs-access 的约定：File.handle 让「保存」能直接覆写原文件
    (file as File & { handle?: FileSystemHandle }).handle = opened.handle;
    return (opts.multiple ? [file] : file) as RetType;
  }

  // 浏览器：走 <input type="file">
  return _fileOpen({
    description: opts.description,
    extensions: toExtensionList(opts.extensions),
    mimeTypes: toMimeTypeList(opts.extensions),
    multiple: opts.multiple ?? false,
  }) as Promise<RetType>;
};

export const fileSave = async (
  blob: Blob | Promise<Blob>,
  opts: {
    /** supply without the extension */
    name: string;
    /** file extension */
    extension: FILE_EXTENSION;
    description: string;
    /** existing FileSystemHandle */
    fileHandle?: FileSystemHandle | null;
    /**
     * 是否静默写入（不弹系统面板）。
     * 仅 Capacitor 有意义：`true` 写 App 外部私有目录并覆写同名文件，
     * `false`（默认）走系统分享面板让用户挑位置。
     */
    silent?: boolean;
  }
): Promise<FileSystemHandle | null> => {
  const host = getHostKind();
  const resolvedBlob = await Promise.resolve(blob);
  const fileName = `${opts.name}.${opts.extension}`;
  const mimeType = MIME_TYPES[opts.extension];

  if (host === 'electron') {
    const bridge = getNativeHostBridge()!;
    // 已有路径时直接覆写，避免「保存」每次都弹对话框
    const existingPath = isNativePathHandle(opts.fileHandle) ? opts.fileHandle.filePath : undefined;
    const result = await bridge.saveFile({
      fileName,
      description: opts.description,
      extensions: [`.${opts.extension}`],
      data: await blobToBase64(resolvedBlob),
      filePath: existingPath,
    });
    if (result.canceled || !result.filePath) {
      // 用户取消：保留原句柄，UI 状态不变
      return (opts.fileHandle as FileSystemHandle) ?? null;
    }
    return createNativePathHandle(result.filePath);
  }

  if (host === 'capacitor') {
    const { saveFileSaf, saveFileToDevice, writeToSafHandle } = await import('./native-files');

    // 「打开过一个文件」的情况：句柄里带着 content:// URI，直接覆写它。
    // 这是「打开文件 → 保存」应该零弹窗的关键路径。
    if (isSafUriHandle(opts.fileHandle)) {
      await writeToSafHandle(opts.fileHandle, resolvedBlob);
      return opts.fileHandle;
    }

    if (opts.silent) {
      // 「保存」：首次让用户选位置，之后静默覆写同一文件
      const result = await saveFileSaf(resolvedBlob, fileName, mimeType);
      // 取消时把「取消」语义传出去，让上层不要弹「已保存」
      return result.canceled ? null : (result as unknown as FileSystemHandle);
    }
    // 「另存为 / 导出」：交给系统面板，用户自己挑位置
    await saveFileToDevice(resolvedBlob, fileName, mimeType);
    return null;
  }

  return _fileSave(
    resolvedBlob,
    {
      fileName,
      description: opts.description,
      extensions: [`.${opts.extension}`],
    },
    opts.fileHandle as FileSystemFileHandle | null | undefined
  ) as unknown as Promise<FileSystemHandle>;
};

export { nativeFileSystemSupported };
