import { PlaitBoard } from '@plait/core';
import { MIME_TYPES, VERSIONS } from '../constants';
import {
  fileOpen,
  fileSave,
  isNativePathHandle,
  isSafUriHandle,
  type FileSystemHandle,
} from './filesystem';
import { DrawnixExportedData, DrawnixExportedType } from './types';
import { loadFromBlob, normalizeFile } from './blob';

export type DrawnixFileHandle = FileSystemHandle | null;

type FileWithHandle = File & {
  handle?: FileSystemHandle;
};

export const getDefaultName = () => {
  const time = new Date().getTime();
  return time.toString();
};

/** 文件名里不能出现的字符，统一替换成下划线（与 Android 落盘规则一致） */
const INVALID_FILE_NAME_CHARS = /[\\/:*?"<>|]/g;

export const sanitizeFileBaseName = (name: string, fallback: string = getDefaultName()) => {
  const cleaned = name.replace(INVALID_FILE_NAME_CHARS, '_').replace(/\s+/g, ' ').trim();
  // 过长的文件名在部分文件管理器里会被截断，保守截到 60 字
  return cleaned.slice(0, 60) || fallback;
};

/** 递归收集 slate 段落里的纯文本 */
const collectText = (node: unknown): string => {
  if (!node || typeof node !== 'object') {
    return '';
  }
  const record = node as { text?: unknown; children?: unknown };
  if (typeof record.text === 'string') {
    return record.text;
  }
  if (Array.isArray(record.children)) {
    return record.children.map(collectText).join('');
  }
  return '';
};

/**
 * 从画布里挑一个能当文件名的文字。
 *
 * 优先思维导图的根节点（`data.topic` 是 slate 段落结构，要递归取纯文本）；
 * 画布上没有思维导图时，退回其他带文字的元素 —— 用户画的是流程图/文本时
 * 一样希望文件名有意义，而不是一串时间戳。
 */
export const getRootNodeName = (board: PlaitBoard): string => {
  const elements = (board.children ?? []) as Array<{
    type?: string;
    text?: unknown;
    data?: { topic?: unknown; text?: unknown };
  }>;

  const mindRoots = elements.filter((e) => e.type === 'mind' || e.type === 'mindmap');
  for (const root of mindRoots) {
    const text = collectText(root.data?.topic).trim();
    if (text) {
      return text;
    }
  }

  // 非思维导图：图形/文本元素的文字通常在 `data.text` 或顶层 `text`
  for (const element of elements) {
    const text = (collectText(element.data?.text) || collectText(element.text)).trim();
    if (text) {
      return text;
    }
  }

  return getDefaultName();
};

export const saveAsJSON = async (board: PlaitBoard, name: string = getRootNodeName(board)) => {
  return saveJSON(board, null, sanitizeFileBaseName(name));
};

/**
 * 保存结果。
 *
 * `canceled` 是给 UI 用的：用户在系统对话框里点了取消，
 * 句柄仍然是原来的那个（不能让「保存」降级成「另存为」），
 * 所以只靠 `fileHandle` 判断不出「到底写没写」——
 * 拿它去决定要不要提示「已保存」，就会对着一次取消说「已保存」。
 */
export type SaveJSONResult = {
  fileHandle: DrawnixFileHandle;
  canceled: boolean;
};

/**
 * `existingFileHandle` 的语义（跨宿主）：
 * - 浏览器：FileSystemFileHandle，直接覆写原文件
 * - Electron：NativePathHandle，按绝对路径覆写，不弹对话框
 * - Capacitor：无句柄；此时看 `silent` 决定行为（见下）
 *
 * `silent`（仅 Capacitor 有效）：
 * - `true`  → 静默写入 App 外部私有目录并覆写同名文件，全程无 UI。
 *             这是「保存」该有的行为，也是用户明确要的效果。
 * - `false` → 走系统分享面板，让用户挑位置。对应「另存为 / 导出」。
 *
 * 未显式传 `name` 时用**根节点文字**而非时间戳：
 * Android 的分享面板里时间是 `1795882019759.drawnix` 这种名字，
 * 用户根本认不出是哪个文件。
 */
export const saveJSON = async (
  board: PlaitBoard,
  existingFileHandle: DrawnixFileHandle = null,
  name?: string,
  silent = false
): Promise<SaveJSONResult> => {
  const serialized = serializeAsJSON(board);
  const blob = new Blob([serialized], {
    type: MIME_TYPES.drawnix,
  });
  const fallbackName = sanitizeFileBaseName(name ?? getRootNodeName(board));

  const result = await fileSave(blob, {
    // 有句柄时沿用原名，避免每次保存都变成另一个名字
    name: existingFileHandle ? getHandleBaseName(existingFileHandle, fallbackName) : fallbackName,
    extension: 'drawnix',
    description: 'Drawnix file',
    fileHandle: existingFileHandle,
    silent,
  });
  return { fileHandle: result.handle, canceled: result.canceled };
};

const getHandleBaseName = (handle: FileSystemHandle, fallback: string): string => {
  if (isNativePathHandle(handle)) {
    const base = handle.filePath.split(/[\\/]/).pop() ?? fallback;
    return base.replace(/\.drawnix$/i, '');
  }
  if (isSafUriHandle(handle)) {
    return handle.fileName.replace(/\.drawnix$/i, '') || fallback;
  }
  const name = (handle as FileSystemFileHandle).name;
  return name ? name.replace(/\.drawnix$/i, '') : fallback;
};

export const loadFromJSON = async (board: PlaitBoard) => {
  const file = await fileOpen({
    description: 'Drawnix files',
    // 只让用户看到能打开的文件类型（用户反馈：打开对话框里混着图片/压缩包）
    extensions: ['drawnix'],
  });
  const fileHandle = (file as FileWithHandle).handle || null;
  const data = await loadFromBlob(board, await normalizeFile(file));
  return { data, fileHandle };
};

export const isValidDrawnixData = (data?: any): data is DrawnixExportedData => {
  return (
    data &&
    data.type === DrawnixExportedType.drawnix &&
    Array.isArray(data.elements) &&
    typeof data.viewport === 'object'
  );
};

export const serializeAsJSON = (board: PlaitBoard): string => {
  const data = {
    type: DrawnixExportedType.drawnix,
    version: VERSIONS.drawnix,
    source: 'web',
    elements: board.children,
    viewport: board.viewport,
    theme: board.theme,
  };

  return JSON.stringify(data, null, 2);
};
