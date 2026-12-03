/**
 * 兼容层：历史上此模块直接封装 browser-fs-access，
 * 现在统一由 `platform/file-system` 按宿主分派（浏览器 / Electron / Capacitor）。
 */
export {
  fileOpen,
  fileSave,
  getHandleDisplayName,
  isNativePathHandle,
  isSafUriHandle,
  type FileSaveResult,
  type FileSystemHandle,
  type NativePathHandle,
  type SafUriHandle,
} from '../platform/file-system';
