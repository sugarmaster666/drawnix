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
