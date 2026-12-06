import { createEditor, type Descendant, type Editor, Range, Transforms } from 'slate';
import { isKeyHotkey } from 'is-hotkey';
import { Editable, RenderElementProps, RenderLeafProps, Slate, withReact } from 'slate-react';
import {
  type CustomElement,
  type CustomText,
  type LinkElement,
  type ParagraphElement,
  type TextProps,
} from '@plait/common';
import React, { useCallback, useEffect, useRef, useState, CSSProperties } from 'react';
import { withHistory } from 'slate-history';
import { withText } from './plugins/with-text';
import { RenderElementPropsFor } from './custom-types';
import { flattenText, isSameTextContent, isStaleExternalText, countTextLines } from './text-sync';
import { notifyImeTrace } from './ime-trace-bridge';

/**
 * 通知宿主「这段文字变了，并且把最新内容与尺寸一起给它」。
 *
 * ## 为什么要连尺寸一起给
 *
 * plait 更新节点框宽度的唯一路径是：
 *
 * ```
 * Text 的 onChange(data) → getSize() → mind 的 onChange
 *   → MindTransforms.setTopic(board, element, data.newText)  → 重算布局
 * ```
 *
 * 也就是说**必须把 `newText` 传出去**，`setTopic` 才会创建新元素对象、
 * 让 `ELEMENT_TO_SIZE_MAP` 的缓存失效、进而重排。
 *
 * 而 Slate 只有在自身内容变更时才调 `onChange`；如果只是容器尺寸变了
 * （我们撑开 foreignObject），plait 收不到通知，节点框就停在旧宽度，
 * 要等它下一次自己重排才跟上 —— 真机实测滞后 **235ms**。
 *
 * 所以在撑开容器后，这里补发一次 `onChange`，把当前文字与实测尺寸一起交上去。
 */
const notifyContentResized = (
  host: HTMLElement | null,
  editor: Editor,
  onChange?: TextProps['onChange']
) => {
  if (!host || !onChange) {
    return;
  }
  const foreignObject = host.closest('foreignObject');
  if (!foreignObject) {
    return;
  }
  const width = Number(foreignObject.getAttribute('width') ?? '0');
  const height = Number(foreignObject.getAttribute('height') ?? '0');
  if (!width || !height) {
    return;
  }
  onChange({
    newText: editor.children[0] as ParagraphElement,
    // 补发时没有真实的 Slate operations；
    // plait 只用它判断「是不是纯选区变化」，给一个非选区操作即可
    operations: [{ type: 'set_node', path: [0], properties: {}, newProperties: {} }],
    width,
    height,
  } as Parameters<NonNullable<TextProps['onChange']>>[0]);
};

import './styles/index.scss';
import { LinkComponent, withInlineLink } from './plugins/with-link';

export type TextComponentProps = TextProps;

/**
 * 编辑期间让承载文字的 `<foreignObject>` 跟得上内容尺寸。
 *
 * ## 为什么必须自己修
 *
 * plait 的 `TextManage.updateRectangle()` —— 也就是唯一会把 foreignObject
 * 尺寸写对的地方 —— **只在退出编辑时调用一次**（见 `edit()` 里的 exitCallback）。
 * 编辑过程中它不更新，所以容器尺寸一直是**刚进入编辑那一刻**的值。
 *
 * 真机实测（Pixel 7 / Android 15）：
 *
 * ```
 *  节点框 <g>       309 x 92     ← 三行的高度
 *  foreignObject    195 x 19     ← 只有单行，且从未变化
 *  文字实际需要的    195 x 约50
 * ```
 *
 * 溢出部分被裁掉，用户看到的就是「上屏瞬间只剩最后一小段字」。
 *
 * ## 为什么不能用 scrollHeight 量
 *
 * contenteditable 的高度被内联样式定死（实测 `computedHeight: 20px`），
 * 于是 `scrollHeight` 也跟着恒等于 20 —— **量不出真实需求高度**。
 * 必须用 Range 把文本节点自身占的矩形加起来。
 */
const syncForeignObjectSize = (
  host: HTMLElement | null,
  editor: Editor,
  onChange: TextProps['onChange'] | undefined,
  lastNotifiedRef: { current: string }
) => {
  if (!host) {
    return;
  }
  const foreignObject = host.closest('foreignObject');
  if (!foreignObject) {
    return;
  }

  /*
   * ⚠️ 不要动宽度。
   *
   * 曾经试过把宽度撑到「不折行的自然宽度」（canvas.measureText），
   * 结果是长文本**永远不折行**，直接穿出节点框（真机截图可见）。
   *
   * 宽度必须留给 plait 管：它按 `getTopicMaxDynamicWidth()` 限制最大宽度，
   * 超出就折行。我们只负责两件事：
   *   1. 高度跟着行数走，别把文字裁掉
   *   2. 把实测尺寸补发给 plait，让它重排节点框
   */
  const style = window.getComputedStyle(host);

  /*
   * 量行数。
   *
   * `getClientRects()` 的坑：Slate 会把同一行的文字拆成多个 span，
   * 同一行返回多个 rect，top 只差 1~2px。直接拿 min(top)/max(bottom)
   * 会因为这点差异低估行数，所以按 top 聚成行（相差小于半行高视为同一行）。
   *
   * ⚠️ **坐标系必须统一**（缩放画布时最容易踩）：
   *   - `getClientRects()` 返回**屏幕坐标**，随画布缩放变化
   *   - `style.lineHeight` 是**用户单位**（固定 20px），不随缩放变化
   *
   * 若直接拿 `lineHeight * 0.5` 当阈值去比屏幕坐标的 top：
   * 缩小画布时真实行间距在屏幕上变小（50% 时只剩 10px），
   * 于是两行被误判成同一行 → 行数低估 → 容器太矮 → 文字又被裁掉（闪回复现）。
   * 放大画布时行间距变大，阈值够用，所以「放大就不闪、缩小又闪」。
   *
   * 用 foreignObject 的「渲染高度 / height 属性」求出缩放比，把阈值换算到屏幕坐标。
   */
  let neededHeight = 0;
  try {
    const range = document.createRange();
    range.selectNodeContents(host);
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 || r.height > 0);
    if (rects.length) {
      const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.5 || 20;

      /*
       * 画布缩放比：foreignObject 的 height 属性是用户单位，
       * 它的渲染高度是屏幕像素，两者之比就是当前缩放。
       * 拿不到（未渲染完）时按 1 处理。
       */
      const declaredHeight = Number(foreignObject.getAttribute('height') ?? '0');
      const renderedHeight = foreignObject.getBoundingClientRect().height;
      const scale = declaredHeight > 0 && renderedHeight > 0 ? renderedHeight / declaredHeight : 1;

      // 聚类逻辑抽到 text-sync 里，便于单测覆盖各种缩放比
      const lineCount = countTextLines(rects, lineHeight, scale);
      // 高度用用户单位算（height 属性也是用户单位），所以乘未缩放的 lineHeight
      neededHeight = Math.ceil(lineCount * lineHeight);
    }
  } catch {
    // 量不到就放弃这一帧，下一帧 onChange 还会再来一次
  }

  if (!neededHeight) {
    return;
  }

  const currentHeight = Number(foreignObject.getAttribute('height') ?? '0');
  const neededWidth = Number(foreignObject.getAttribute('width') ?? '0');

  /*
   * 宽度回落保护。
   *
   * 上一版把宽度撑到「自然宽度」，长文本因此永不折行、直接穿出节点框。
   * 这里加一道保险：若当前宽度超过 plait 的上限，收回到上限，
   * 让文字重新折行（上限 = fontSize × TOPIC_DEFAULT_MAX_WORD_COUNT）。
   *
   * 只回落、不主动加宽：正常宽度由 plait 自己算，我们不抢。
   */
  const maxAllowedWidth = (parseFloat(style.fontSize) || 14) * 34;
  if (neededWidth > maxAllowedWidth + 1) {
    foreignObject.setAttribute('width', String(Math.ceil(maxAllowedWidth)));
  }

  // 容差 1px：避免因亚像素取整来回改属性。
  // 只增不减：文字变少时不动（退出编辑时 plait 自己会算准），否则高度会来回抖。
  if (neededHeight > currentHeight + 1) {
    foreignObject.setAttribute('height', String(neededHeight));
  }

  /*
   * 尺寸变了就把新内容与实测尺寸补发给 plait，让它重排节点框。
   *
   * ⚠️ 两条必须同时满足：
   *
   * 1. **不能同步调用**：plait 收到后会立即重算布局，
   *    同步调用等于把重排塞进当前这一帧，挡住文字绘制，
   *    用户就看到「字打完要等一下才显示」。
   *
   * 2. **不能用 requestAnimationFrame**：那会晚一整帧以上，
   *    实测节点框宽度滞后 264ms，边框明显跟不上文字。
   *
   * 用 `queueMicrotask`：当前任务结束、浏览器绘制前执行，两头兼顾。
   *
   * 防回环用**尺寸签名**（文字 + 宽 + 高）：plait 重排后尺寸稳定，
   * 签名不再变，自然停止；只比文字会让宽度变化时不再补发，边框就不同步了。
   */
  const textSignature = `${flattenText(editor.children[0])}|${neededWidth}|${neededHeight}`;
  if (lastNotifiedRef.current !== textSignature) {
    lastNotifiedRef.current = textSignature;
    queueMicrotask(() => notifyContentResized(host, editor, onChange));
  }
};

export const Text: React.FC<TextComponentProps> = (props: TextComponentProps) => {
  const { text, readonly, onChange, onComposition, afterInit } = props;

  const renderLeaf = useCallback((props: RenderLeafProps) => <Leaf {...props} />, []);

  const initialValue: Descendant[] = [text];

  const [editor] = useState(() => {
    const editor = withInlineLink(withText(withHistory(withReact(createEditor()))));
    afterInit?.(editor);
    return editor;
  });

  /**
   * 输入法（IME）合成状态。
   *
   * 安卓上打中文时，系统输入法会先走 composition，再把最终文字「上屏」。
   * 这期间 plait 会反复用 `getSize()` 算出的尺寸回调 `onChange`，
   * 而 `onChange` 又把当前编辑内容回写成新的 `text` prop 传回来——
   * 于是外层每次重渲染都会命中下面的同步逻辑，把 `editor.children` 整体替换，
   * 视觉上表现为**整段文字瞬间清空、只剩刚上屏的那个字**，约 0.3 秒后才恢复。
   *
   * 用 ref 而不是 state：合成标记只在事件里读写，不需要触发重渲染。
   */
  const composingRef = useRef(false);

  /** 当前 contenteditable 节点，给高度同步用 */
  const editableRef = useRef<HTMLDivElement | null>(null);
  /** 盯内容高度变化的 observer，卸载时断开 */
  const editableObserverRef = useRef<ResizeObserver | null>(null);
  /** 上次补发给 plait 的文字内容，用来防止补发回环（见 syncForeignObjectSize） */
  const lastNotifiedRef = useRef<string>('');

  useEffect(
    () => () => {
      editableObserverRef.current?.disconnect();
      editableObserverRef.current = null;
    },
    []
  );

  useEffect(() => {
    // 诊断：把「外部 text 与编辑器内部内容」的实际比较结果记下来
    notifyImeTrace(composingRef.current, 'sync-effect');
    if (composingRef.current) {
      return;
    }
    if (text === editor.children[0]) {
      return;
    }

    /*
     * ⚠️ 这里是闪回真正的来源，不要换成「内容不同就同步」。
     *
     * IME 上屏后 DOM 立刻变成新文字，但 plait 模型里的 `topic` 要晚 ~220ms 才跟上
     * （实测：17ms 时 model="AB" / dom="AB中"，239ms 才一致）。
     * 也就是说这个 `text` prop 在某段时间里是**比编辑器内部更旧**的。
     *
     * 若此时把 `editor.children` 换成 `text`，等于把用户刚打的字回退掉——
     * 用户看到的就是「整段文字消失，只剩刚上屏的那个字」。
     *
     * 正确做法：只在「外部内容比内部更新」时才同步；比内部旧就忽略，
     * 等模型追上来（下一帧的 effect 会拿到新值）。
     */
    if (isSameTextContent(text, editor.children[0])) {
      return;
    }
    if (isStaleExternalText(text, editor.children[0])) {
      return;
    }

    editor.children = [text];
    editor.onChange();
  }, [text, editor]);

  const onKeyDown: React.KeyboardEventHandler<HTMLInputElement> = (event) => {
    const { selection } = editor;

    // Default left/right behavior is unit:'character'.
    // This fails to distinguish between two cursor positions, such as
    // <inline>foo<cursor/></inline> vs <inline>foo</inline><cursor/>.
    // Here we modify the behavior to unit:'offset'.
    // This lets the user step into and out of the inline without stepping over characters.
    // You may wish to customize this further to only use unit:'offset' in specific cases.
    if (selection && Range.isCollapsed(selection)) {
      const { nativeEvent } = event;
      if (isKeyHotkey('left', nativeEvent)) {
        event.preventDefault();
        Transforms.move(editor, { unit: 'offset', reverse: true });
        return;
      }
      if (isKeyHotkey('right', nativeEvent)) {
        event.preventDefault();
        Transforms.move(editor, { unit: 'offset' });
        return;
      }
    }
  };

  return (
    <Slate
      editor={editor}
      initialValue={initialValue}
      onChange={(_value: Descendant[]) => {
        // 每次内容变化都立刻对齐容器尺寸。
        // 只靠 ResizeObserver 不够：文字变多时内容盒高度可能先不变
        // （还在同一行内），observer 不触发，用户就会看到「字先折到第二行」。
        syncForeignObjectSize(editableRef.current, editor, onChange, lastNotifiedRef);
        onChange?.({
          newText: editor.children[0] as ParagraphElement,
          operations: editor.operations,
        });
      }}
    >
      <Editable
        ref={(node: HTMLDivElement | null) => {
          editableRef.current = node;
          syncForeignObjectSize(node, editor, onChange, lastNotifiedRef);
          // 编辑期间持续盯住内容高度：plait 只在退出编辑时更新 foreignObject，
          // 不自己修的话文字一换行就会被裁（详见 syncForeignObjectHeight 注释）
          if (editableObserverRef.current) {
            editableObserverRef.current.disconnect();
            editableObserverRef.current = null;
          }
          if (node && typeof ResizeObserver !== 'undefined') {
            const observer = new ResizeObserver(() =>
              syncForeignObjectSize(node, editor, onChange, lastNotifiedRef)
            );
            observer.observe(node);
            editableObserverRef.current = observer;
          }
        }}
        className="slate-editable-container plait-text-container"
        renderElement={(props) => <Element {...props} />}
        renderLeaf={renderLeaf}
        readOnly={readonly === undefined ? true : readonly}
        onCompositionStart={(event) => {
          composingRef.current = true;
          notifyImeTrace(true, 'compositionstart');
          if (onComposition) {
            onComposition(event as unknown as CompositionEvent);
          }
        }}
        onCompositionUpdate={(event) => {
          composingRef.current = true;
          notifyImeTrace(true, 'compositionupdate');
          if (onComposition) {
            onComposition(event as unknown as CompositionEvent);
          }
        }}
        onCompositionEnd={(event) => {
          if (onComposition) {
            onComposition(event as unknown as CompositionEvent);
          }
          // 合成结束后再放开外部同步，让上屏后的最终内容走一次正常对齐。
          // 用微任务而不是同步赋值：compositionend 之后浏览器还会补一次 input 事件，
          // 同步放开会让那一次输入又被当成「外部变更」重建子树。
          queueMicrotask(() => {
            composingRef.current = false;
            notifyImeTrace(false, 'compositionend');
          });
        }}
        onKeyDown={onKeyDown}
      />
    </Slate>
  );
};

const Element = (props: RenderElementProps) => {
  const { element } = props as RenderElementPropsFor<CustomElement & { type: string }>;
  switch (element.type) {
    case 'link':
      return <LinkComponent {...(props as RenderElementPropsFor<LinkElement>)} />;
    default:
      return <ParagraphComponent {...(props as RenderElementPropsFor<ParagraphElement>)} />;
  }
};

const ParagraphComponent = ({
  attributes,
  children,
  element,
}: RenderElementPropsFor<ParagraphElement>) => {
  const style = { textAlign: element.align } as CSSProperties;
  return (
    <div style={style} {...attributes}>
      {children}
    </div>
  );
};

const Leaf: React.FC<RenderLeafProps> = ({ children, leaf, attributes }) => {
  if ((leaf as CustomText).bold) {
    children = <strong>{children}</strong>;
  }

  if ((leaf as CustomText).code) {
    children = <code>{children}</code>;
  }

  if ((leaf as CustomText).italic) {
    children = <em>{children}</em>;
  }

  if ((leaf as CustomText).underlined) {
    children = <u>{children}</u>;
  }

  const fontSizeValue = (leaf as CustomText)['font-size'];
  const style: CSSProperties = {
    color: (leaf as CustomText).color,
  };

  return (
    <span style={style} {...attributes} {...({ 'plait-font-size': fontSizeValue } as any)}>
      {children}
    </span>
  );
};
