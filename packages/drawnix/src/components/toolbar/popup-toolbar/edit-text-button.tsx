import React from 'react';
import classNames from 'classnames';
import { getSelectedElements, PlaitBoard } from '@plait/core';
import { getFirstTextManage } from '@plait/common';
import { ToolButton } from '../../tool-button';
import { EditTextIcon } from '../../icons';

export type EditTextButtonProps = {
  board: PlaitBoard;
  title: string;
};

/**
 * 「编辑文字」按钮。
 *
 * 为什么需要：移动端原来只能靠双击进编辑态，而双击的判定区是节点本身、很小，
 * 手指经常点空。选中节点后属性工具栏就在上方，多一个显式入口最省事。
 *
 * 实现上直接调 `getFirstTextManage(element).edit()`——
 * 这正是 plait 双击内部走的那条路径，所以：
 * - 思维导图节点、形状、文本元素都适用
 * - 进入编辑态后 `with-mobile-keyboard` 的 MutationObserver 照常唤起输入法
 */
export const EditTextButton: React.FC<EditTextButtonProps> = ({ board, title }) => (
  <ToolButton
    className={classNames('property-button')}
    visible={true}
    icon={EditTextIcon}
    type="button"
    title={title}
    aria-label={title}
    onPointerUp={() => {
      const selected = getSelectedElements(board)[0];
      if (!selected) {
        return;
      }
      getFirstTextManage(selected)?.edit();
    }}
  />
);
