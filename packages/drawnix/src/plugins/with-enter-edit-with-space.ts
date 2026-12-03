import { getSelectedElements, PlaitBoard } from '@plait/core';
import { getTextManages } from '@plait/common';
import { Editor, Transforms } from 'slate';

/**
 * 选中节点后按空格 → 进入编辑，并把光标放在**文字末尾**。
 *
 * 用户反馈的两件事，其实是同一个动作的两半：
 *
 * 1. 「按空格没反应」。plait 的 mind 插件只认「非虚拟键」（字母、数字），
 *    空格在 `isVirtualKey` 之外又单独被 `isSpaceHotkey` 排除，
 *    于是它既不进编辑、也不会输入空格；而 core 的 `withHandPointer`
 *    还会对空格 `preventDefault()`（空格是「临时抓手」快捷键），
 *    浏览器也不会替我们补一个空格。按下去什么都没发生。
 *
 * 2. 「进去之后原有文字被全选」。plait 的 `TextManage.edit()` 用
 *    `Transforms.select(editor, [0])` 设选区 —— 那是「选中第一个顶层节点」，
 *    在单行段落里等价于**整段全选**。接着输入的第一个字会把原文整个替换掉，
 *    想追加得先按 End 把光标挪到末尾，多一步。
 *
 * 所以这里显式做三件事：进编辑、把选区收到末尾、吃掉这次空格按键。
 * 双击和字母键保持原有行为（全选）不动 —— 想「替换整段」时那个行为是对的，
 * 空格只是补一条「追加」的路。
 *
 * 为什么不改 `node_modules`：AGENTS.md 铁律 3。也不重写编辑逻辑——
 * 仍然调 plait 自己的 `getTextManages()` / `edit()`，
 * 只接管「进入的时机」和「进去之后光标在哪」。
 */

/** 光标收到文字末尾：Slate 的 `Editor.end` 会算出最后一行的终点 */
const collapseCaretToEnd = (editor: Editor) => {
  try {
    Transforms.select(editor, Editor.end(editor, []));
  } catch {
    // 空文档理论上不会走到这里；真走到也不要让快捷键抛异常
  }
};

/**
 * 能被「空格进编辑」的目标：单选的、挂着 TextManage 的元素
 * （思维导图节点、图形、文本都算）。
 * 没有 textManage 的元素（图片、手绘线）按空格不该有任何动作，
 * 交回原逻辑处理 —— 手形模式下空格仍是「临时抓手」。
 *
 * 用 `getTextManages` 而不是 `getFirstTextManage`：后者在找不到时会
 * `console.warn`，而这里「没有文本」是**正常情况**（选中图片时），
 * 每次按空格都往控制台刷一条警告是噪音。
 */
const getTextManageOfSelection = (board: PlaitBoard) => {
  const selected = getSelectedElements(board);
  if (selected.length !== 1) {
    return null;
  }
  return getTextManages(selected[0])[0] ?? null;
};

export const buildEnterEditWithSpacePlugin = () => {
  const withEnterEditWithSpace = (board: PlaitBoard) => {
    const { keyDown } = board;

    board.keyDown = (event: KeyboardEvent) => {
      const isSpace = event.code === 'Space' || event.key === ' ';

      if (
        isSpace &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey &&
        !PlaitBoard.isReadonly(board) &&
        !PlaitBoard.hasBeenTextEditing(board)
      ) {
        const textManage = getTextManageOfSelection(board);
        if (textManage) {
          event.preventDefault();
          textManage.edit(
            () => undefined,
            (editEvent) => {
              // 与 plait 的 editTopic 一致：Enter 结束编辑，Shift+Enter 换行
              const keyboardEvent = editEvent as KeyboardEvent;
              return keyboardEvent.key === 'Enter' && !keyboardEvent.shiftKey;
            }
          );
          // edit() 自己把选区设成「全选」，所以在它之后立刻改写。
          // 必须同步改写：中间一旦让出执行栈，用户的下一次按键就已经落在全选上了。
          collapseCaretToEnd(textManage.editor);
          /*
           * 触屏设备上 edit() 内部是用 `setTimeout` 设选区的（等光标落位），
           * 那个定时器排在本次之后执行，会把选区又改回「全选」。
           * 再补一次收尾把它盖掉 —— 桌面端这次调用只是重复设置同一个位置。
           */
          setTimeout(() => collapseCaretToEnd(textManage.editor), 0);
          return;
        }
      }

      keyDown(event);
    };

    return board;
  };
  return withEnterEditWithSpace;
};
