import { IS_APPLE, IS_MAC, PlaitBoard, toImage, ToImageOptions } from '@plait/core';
import type { ResolutionType } from './utility-types';
import { download as downloadBlob } from '../platform/download';

export const isPromiseLike = (value: any): value is Promise<ResolutionType<typeof value>> => {
  return (
    !!value &&
    typeof value === 'object' &&
    'then' in value &&
    'catch' in value &&
    'finally' in value
  );
};

// taken from Radix UI
// https://github.com/radix-ui/primitives/blob/main/packages/core/primitive/src/primitive.tsx
export const composeEventHandlers = <E>(
  originalEventHandler?: (event: E) => void,
  ourEventHandler?: (event: E) => void,
  { checkForDefaultPrevented = true } = {}
) => {
  return function handleEvent(event: E) {
    originalEventHandler?.(event);

    if (!checkForDefaultPrevented || !(event as unknown as Event)?.defaultPrevented) {
      return ourEventHandler?.(event);
    }
  };
};

export const base64ToBlob = (base64: string) => {
  const arr = base64.split(',');
  const fileType = arr[0].match(/:(.*?);/)![1];
  const bstr = atob(arr[1]);
  let l = bstr.length;
  const u8Arr = new Uint8Array(l);

  while (l--) {
    u8Arr[l] = bstr.charCodeAt(l);
  }
  return new Blob([u8Arr], {
    type: fileType,
  });
};

/**
 * 导出 PNG / SVG 时需要主动内联到文字容器上的计算样式。
 *
 * 为什么必须显式列出来：`toImage` / `toSvgData` 的做法是**克隆真实 DOM 再序列化**，
 * 克隆体离开了样式表，只剩「元素自带的内联样式」和这里补的那部分。
 * `.plait-text-container` 的字号、行高、min-height 都写在
 * `react-text/styles/index.scss` 的类选择器里，不补就会退化成浏览器默认的
 * `font-size: 16px` + `line-height: normal`。
 *
 * 退化的后果正是「软件里显示正常，导出的图片文字不居中」：
 * 行盒被 16px 的 strut 撑高、基线随之下移，字形整体在节点框里向下偏。
 * 实测（4 倍导出）：子节点文字下偏 2.13 用户单位（≈8.5px），
 * 补上 font-size 后回到 0.13 用户单位，与软件内一致。
 *
 * `color` 一并带上，否则深色主题导出时容器颜色会回落成纯黑。
 */
const TEXT_CONTAINER_STYLE_NAMES = [
  'position',
  'font-size',
  'font-family',
  'line-height',
  'min-height',
  'color',
  'text-align',
  'letter-spacing',
  'padding',
];

/**
 * 导出图片通用的 plait 选项。
 *
 * 注意 `inlineStyleClassNames` 只保留 `.plait-text-container`：
 * 历史配置里的 `.extend,.emojis,.text` 配的是 `styleNames: undefined`，
 * 实际一个属性都没内联过（`(styleNames || [])` 是空数组），属于死配置，
 * 换成文字容器后行为是纯增量。
 */
export const EXPORT_STYLE_OPTIONS = {
  inlineStyleClassNames: '.plait-text-container',
  styleNames: TEXT_CONTAINER_STYLE_NAMES,
};

export const boardToImage = (board: PlaitBoard, options: ToImageOptions = {}) => {
  return toImage(board, {
    fillStyle: 'transparent',
    padding: 20,
    ratio: 4,
    ...EXPORT_STYLE_OPTIONS,
    ...options,
  });
};

export function download(blob: Blob | MediaSource, filename: string): Promise<void> | void {
  // 统一交给平台层：Electron 走系统保存对话框，Android 走缓存+分享面板，浏览器走 <a download>
  if (blob instanceof Blob) {
    // 返回 Promise，让调用方能够捕获落盘失败（原生壳里 IO 真的会失败）
    return downloadBlob(blob, filename);
  }
  // MediaSource 只可能来自浏览器原生路径，保持原行为
  const a = document.createElement('a');
  const url = window.URL.createObjectURL(blob as MediaSource);
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  window.URL.revokeObjectURL(url);
  a.remove();
}

export const splitRows = <T>(shapes: T[], cols: number) => {
  const result = [];
  for (let i = 0; i < shapes.length; i += cols) {
    result.push(shapes.slice(i, i + cols));
  }
  return result;
};

export const getShortcutKey = (shortcut: string): string => {
  shortcut = shortcut
    .replace(/\bAlt\b/i, 'Alt')
    .replace(/\bShift\b/i, 'Shift')
    .replace(/\b(Enter|Return)\b/i, 'Enter');
  if (IS_APPLE || IS_MAC) {
    return shortcut.replace(/\bCtrlOrCmd\b/gi, 'Cmd').replace(/\bAlt\b/i, 'Option');
  }
  return shortcut.replace(/\bCtrlOrCmd\b/gi, 'Ctrl');
};
