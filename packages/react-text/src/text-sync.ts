/**
 * `Text` 组件的文字同步判定（纯函数，无依赖，便于单测）。
 *
 * 单独成文件的原因：`text.tsx` 会连带 import `slate-react` 与
 * `@plait/text-plugins`，在单测环境里跑不起来。这些判定是「闪回是否复现」
 * 的核心，必须能独立验证。
 */

/** 递归把 slate 段落拍平成可比较的纯文本 */
export const flattenText = (node: unknown): string => {
  if (!node || typeof node !== 'object') {
    return '';
  }
  const record = node as { text?: unknown; children?: unknown };
  if (typeof record.text === 'string') {
    return record.text;
  }
  if (Array.isArray(record.children)) {
    return record.children.map(flattenText).join('');
  }
  return '';
};

/**
 * 判断两段 slate 内容是否「文字相同」。
 *
 * plait 每次尺寸变化都会重建 topic 对象，引用必然不同，
 * 但文字没变时不该把整棵 Slate 子树推倒重建。
 */
export const isSameTextContent = (a: unknown, b: unknown): boolean => {
  if (a === b) {
    return true;
  }
  const textA = flattenText(a);
  return textA === flattenText(b) && textA !== '';
};

/**
 * 外部传入的 `text` 是否**比编辑器内部更旧**。
 *
 * 为什么需要这个判断（这是闪回的真因，别再退回"内容不同就同步"）：
 *
 * IME 上屏的瞬间，浏览器已经把新字写进 contenteditable，DOM 立刻是新的；
 * 但 plait 要把这个变化经过 onChange → setTopic → 重新布局 → updateText
 * 才能把新的 `text` prop 传回来，实测滞后约 220ms：
 *
 * ```
 *  17ms  model="AB"    dom="AB中"    ← 模型的 text 还是旧的
 * 239ms  model="AB中"  dom="AB中"
 * ```
 *
 * 在这段窗口里若用外部 `text` 覆盖 `editor.children`，等于把用户刚打的字抹掉，
 * 表现出来就是「整段文字消失、只剩刚上屏的那个字」。
 *
 * 判据：
 *   - 内部内容以外部内容为前缀，且更长 → 外部是旧快照，忽略
 *   - 其余情况（外部更长、或两者完全无关）→ 当作真实的外部修改（如撤销）
 */
export const isStaleExternalText = (external: unknown, internal: unknown): boolean => {
  const externalText = flattenText(external);
  const internalText = flattenText(internal);
  if (!externalText || !internalText) {
    return false;
  }
  return internalText.length > externalText.length && internalText.startsWith(externalText);
};

/**
 * 从 `Range.getClientRects()` 的结果算出文字实际占几行。
 *
 * ## 为什么需要聚类
 *
 * Slate 会把同一行的文字拆成多个 span，于是 `getClientRects()` 对**同一行**
 * 返回多个 rect，它们的 `top` 只差 1~2px（亚像素/基线差异）。
 * 直接数 rect 个数会把一行算成多行，直接取 `min(top)`/`max(bottom)`
 * 又会被这点差异影响。所以要按 top 聚成行。
 *
 * ## ⚠️ 坐标系必须统一（缩放画布时最容易踩的坑）
 *
 * - `getClientRects()` 返回**屏幕坐标**，随画布缩放变化
 * - `lineHeight` 是**用户单位**（固定 20px），不随缩放变化
 *
 * 若直接拿 `lineHeight * 0.5` 当阈值去比屏幕坐标的 top：
 * 缩小画布时真实行间距在屏幕上变小（缩到 50% 只剩 10px），
 * 两行就被误判成同一行 → 行数低估 → 容器太矮 → 文字被裁（闪回复现）。
 * 放大画布时行间距变大、阈值够用，于是表现为「放大不闪、缩小又闪」。
 *
 * @param rects   `Range.getClientRects()` 的结果（屏幕坐标）
 * @param lineHeight  行高，用户单位
 * @param scale   画布缩放比（屏幕像素 / 用户单位）
 */
export const countTextLines = (
  rects: ArrayLike<{ top: number; width: number; height: number }>,
  lineHeight: number,
  scale: number
): number => {
  if (!rects || !rects.length) {
    return 0;
  }
  const safeLineHeight = lineHeight > 0 ? lineHeight : 20;
  const safeScale = scale > 0 ? scale : 1;
  // 阈值换算到屏幕坐标；下限 2px 防止极小缩放时判定抖动
  const sameLineThreshold = Math.max(2, safeLineHeight * safeScale * 0.5);

  const lineTops: number[] = [];
  for (let i = 0; i < rects.length; i++) {
    const rect = rects[i];
    if (!rect.width && !rect.height) {
      continue;
    }
    if (!lineTops.find((t) => Math.abs(t - rect.top) < sameLineThreshold)) {
      lineTops.push(rect.top);
    }
  }
  return lineTops.length;
};
