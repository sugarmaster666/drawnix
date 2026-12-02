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
 * - Capacitor：无句柄，每次保存都走系统「另存/分享」
 */
export type NativePathHandle = {
  readonly __drawnixHandle: 'native-path';
  readonly filePath: string;
};

export type FileSystemHandle = BrowserFileSystemHandle | FileSystemFileHandle | NativePathHandle;

export const isNativePathHandle = (handle: unknown): handle is NativePathHandle =>
  !!handle && typeof handle === 'object' && '__drawnixHandle' in (handle as object);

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

  // Capacitor 与浏览器一致：走 <input type="file">，Android WebView 原生支持选择文件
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
    const { saveFileSaf, saveFileToDevice } = await import('./native-files');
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
