import { PlaitBoard } from '@plait/core';
import { MIME_TYPES, VERSIONS } from '../constants';
import { fileOpen, fileSave, isNativePathHandle, type FileSystemHandle } from './filesystem';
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
 * 用思维导图的根节点文字做默认文件名。
 *
 * 为什么：原来是 `Date.now()` 时间戳，另存为出来是一串 `1795882019759.drawnix`，
 * 在系统分享面板里完全看不出是哪个文件（见用户反馈截图）。
 *
 * 优先读 `data.topic`（思维导图节点的文本结构），
 * 读不到就退回时间戳，保证任何情况下都有合法文件名。
 */
export const getRootNodeName = (board: PlaitBoard): string => {
  const roots = board.children.filter((element) => {
    const type = (element as { type?: string }).type;
    return type === 'mind' || type === 'mindmap';
  });
  for (const root of roots) {
    const topic = (root as { data?: { topic?: unknown } }).data?.topic;
    const text = collectText(topic).trim();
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
 * `existingFileHandle` 的语义（跨宿主）：
 * - 浏览器：FileSystemFileHandle，直接覆写原文件
 * - Electron：NativePathHandle，按绝对路径覆写，不弹对话框
 * - Capacitor：无句柄，每次都唤起系统「保存到」
 *
 * 未显式传 `name` 时用**根节点文字**而非时间戳：
 * Android 的分享面板里时间是 `1795882019759.drawnix` 这种名字，
 * 用户根本认不出是哪个文件。
 */
export const saveJSON = async (
  board: PlaitBoard,
  existingFileHandle: DrawnixFileHandle = null,
  name?: string
) => {
  const serialized = serializeAsJSON(board);
  const blob = new Blob([serialized], {
    type: MIME_TYPES.drawnix,
  });
  const fallbackName = sanitizeFileBaseName(name ?? getRootNodeName(board));

  const fileHandle = await fileSave(blob, {
    // 有句柄时沿用原名，避免每次保存都变成另一个名字
    name: existingFileHandle ? getHandleBaseName(existingFileHandle, fallbackName) : fallbackName,
    extension: 'drawnix',
    description: 'Drawnix file',
    fileHandle: existingFileHandle,
  });
  return { fileHandle };
};

const getHandleBaseName = (handle: FileSystemHandle, fallback: string): string => {
  if (isNativePathHandle(handle)) {
    const base = handle.filePath.split(/[\\/]/).pop() ?? fallback;
    return base.replace(/\.drawnix$/i, '');
  }
  const name = (handle as FileSystemFileHandle).name;
  return name ? name.replace(/\.drawnix$/i, '') : fallback;
};

export const loadFromJSON = async (board: PlaitBoard) => {
  const file = await fileOpen({
    description: 'Drawnix files',
    // ToDo: Be over-permissive until https://bugs.webkit.org/show_bug.cgi?id=34442
    // gets resolved. Else, iOS users cannot open `.drawnix` files.
    // extensions: ["json", "drawnix", "png", "svg"],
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
