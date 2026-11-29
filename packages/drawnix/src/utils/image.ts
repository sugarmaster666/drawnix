import { getSelectedElements, PlaitBoard, toSvgData } from '@plait/core';
import { base64ToBlob, boardToImage, download, EXPORT_STYLE_OPTIONS } from './common';
import { fileOpen } from '../data/filesystem';
import { getRootNodeName, sanitizeFileBaseName } from '../data/json';
import { IMAGE_MIME_TYPES } from '../constants';
import { insertImage } from '../data/image';
import { getBackgroundColor } from './color';
import { TRANSPARENT } from '../constants/color';
import type { DrawnixBoard } from '../hooks/use-drawnix';
import { i18nInsidePlaitHook, type Translations } from '../i18n';

type ClipboardImageFormat = 'svg' | 'png';
type ExportElements = ReturnType<typeof getSelectedElements>;

const CLIPBOARD_MIME_TYPES: Record<ClipboardImageFormat, string> = {
  svg: 'image/svg+xml',
  png: 'image/png',
};

const COPY_TOAST_KEYS: Record<ClipboardImageFormat, keyof Translations> = {
  svg: 'toast.copyToClipboard.svg',
  png: 'toast.copyToClipboard.png',
};

const hasClipboardWriteSupport = () => {
  // Keep the ClipboardItem check local until the shared helper also covers it.
  return (
    typeof navigator !== 'undefined' &&
    !!navigator.clipboard?.write &&
    typeof ClipboardItem !== 'undefined'
  );
};

const getClipboardItemSupports = () => {
  const clipboardItemWithSupports = ClipboardItem as typeof ClipboardItem & {
    supports?: (type: string) => boolean;
  };
  return clipboardItemWithSupports.supports;
};

export const canCopySelectionAs = (format: ClipboardImageFormat) => {
  if (!hasClipboardWriteSupport()) {
    return false;
  }
  const supports = getClipboardItemSupports();
  if (typeof supports === 'function') {
    return supports(CLIPBOARD_MIME_TYPES[format]);
  }
  return format === 'png';
};

const writeBlobToClipboard = async (
  format: ClipboardImageFormat,
  blob: Blob | null,
  fallbackPngBlob?: Blob | null
) => {
  if (!blob || !hasClipboardWriteSupport()) {
    return;
  }
  const item: Record<string, Blob> = { [CLIPBOARD_MIME_TYPES[format]]: blob };
  if (fallbackPngBlob) {
    item[CLIPBOARD_MIME_TYPES.png] = fallbackPngBlob;
  }
  await navigator.clipboard.write([new ClipboardItem(item)]);
};

const showCopySuccessToast = (
  board: PlaitBoard,
  format: ClipboardImageFormat,
  isTransparent: boolean
) => {
  const { t } = i18nInsidePlaitHook(board);

  (board as DrawnixBoard).showToast?.({
    type: 'success',
    message: t(COPY_TOAST_KEYS[format]),
    description: isTransparent ? t('toast.copyToClipboard.mode.transparent') : undefined,
  });
};

const getSvgBlob = async (board: PlaitBoard, isTransparent: boolean, elements?: ExportElements) => {
  const backgroundColor = getBackgroundColor(board) || 'white';
  const fillStyle = isTransparent ? TRANSPARENT : backgroundColor;
  const svgData = await toSvgData(board, {
    fillStyle,
    padding: 20,
    ratio: 4,
    elements,
    // 必须与 PNG 走同一套样式内联，否则导出的 SVG 里文字同样会偏移
    ...EXPORT_STYLE_OPTIONS,
  });
  return new Blob([svgData], { type: CLIPBOARD_MIME_TYPES.svg });
};

const getImageBlob = async (
  board: PlaitBoard,
  isTransparent: boolean,
  elements?: ExportElements
) => {
  const backgroundColor = getBackgroundColor(board) || 'white';
  const imageDataUrl = await boardToImage(board, {
    elements,
    fillStyle: isTransparent ? 'transparent' : backgroundColor,
  });
  return imageDataUrl ? base64ToBlob(imageDataUrl) : null;
};

export const saveAsSvg = async (board: PlaitBoard) => {
  const exportTransparent = !!(board as DrawnixBoard).appState?.exportTransparent;
  const selectedElements = getSelectedElements(board);
  const blob = await getSvgBlob(
    board,
    exportTransparent,
    selectedElements.length > 0 ? selectedElements : undefined
  );
  const imageName = `${getExportBaseName(board)}.svg`;
  await exportWithFeedback(board, () => download(blob, imageName));
};

export const saveAsPng = async (board: PlaitBoard) => {
  const exportTransparent = !!(board as DrawnixBoard).appState?.exportTransparent;
  const selectedElements = getSelectedElements(board);
  const imageBlob = await getImageBlob(
    board,
    exportTransparent,
    selectedElements.length > 0 ? selectedElements : undefined
  );
  if (!imageBlob) {
    reportExportFailure(board);
    return;
  }
  const imageName = `${getExportBaseName(board)}.png`;
  await exportWithFeedback(board, () => download(imageBlob, imageName));
};

/**
 * 导出图片的默认文件名：优先用根节点文字（`结果清单.png`），
 * 没有可用文字时退回 `drawnix-<时间戳>`。
 *
 * 桌面端的系统保存对话框直接把这个名字填进「文件名」框，
 * 原来是 `drawnix-1795921896020.png`，用户根本认不出是哪张图。
 */
const getExportBaseName = (board: PlaitBoard): string => {
  const rootName = sanitizeFileBaseName(getRootNodeName(board), '');
  return rootName || `drawnix-${new Date().getTime()}`;
};

/**
 * 原生壳里保存会真正走 IO（可能因权限/磁盘/用户取消而失败），
 * 失败必须让用户看见，不能静默。
 */
const reportExportFailure = (board: PlaitBoard) => {
  const { t } = i18nInsidePlaitHook(board);
  (board as DrawnixBoard).showToast?.({
    type: 'error',
    message: t('toast.exportImage.failed'),
  });
};

const exportWithFeedback = async (board: PlaitBoard, run: () => Promise<unknown> | void) => {
  try {
    await run();
  } catch (error) {
    console.error('export failed', error);
    reportExportFailure(board);
  }
};

export const copySelectionAsSvg = async (board: PlaitBoard) => {
  const copyTransparent = !!(board as DrawnixBoard).appState?.copyTransparent;
  const selectedElements = getSelectedElements(board);
  if (selectedElements.length === 0) {
    return;
  }
  const [blob, pngBlob] = await Promise.all([
    getSvgBlob(board, copyTransparent, selectedElements),
    getImageBlob(board, copyTransparent, selectedElements),
  ]);
  await writeBlobToClipboard('svg', blob, pngBlob);
  showCopySuccessToast(board, 'svg', copyTransparent);
};

export const copySelectionAsPng = async (board: PlaitBoard) => {
  const copyTransparent = !!(board as DrawnixBoard).appState?.copyTransparent;
  const selectedElements = getSelectedElements(board);
  if (selectedElements.length === 0) {
    return;
  }
  const imageBlob = await getImageBlob(board, copyTransparent, selectedElements);
  if (!imageBlob) {
    return;
  }
  // The clipboard only gets image/png. The background choice is controlled by
  // how the image is rendered before writing to the clipboard.
  await writeBlobToClipboard('png', imageBlob);
  showCopySuccessToast(board, 'png', copyTransparent);
};

export const addImage = async (board: PlaitBoard) => {
  const imageFile = await fileOpen({
    description: 'Image',
    extensions: Object.keys(IMAGE_MIME_TYPES) as (keyof typeof IMAGE_MIME_TYPES)[],
  });
  insertImage(board, imageFile);
};
