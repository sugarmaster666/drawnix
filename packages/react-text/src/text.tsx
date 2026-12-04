import { createEditor, type Descendant, Range, Transforms } from 'slate';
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
import { isSameTextContent, isStaleExternalText } from './text-sync';
import { notifyImeTrace } from './ime-trace-bridge';

import './styles/index.scss';
import { LinkComponent, withInlineLink } from './plugins/with-link';

export type TextComponentProps = TextProps;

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
        onChange?.({
          newText: editor.children[0] as ParagraphElement,
          operations: editor.operations,
        });
      }}
    >
      <Editable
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
