import { useBoard } from '@plait-board/react-board';
import classNames from 'classnames';
import { ATTACHED_ELEMENT_CLASS_NAME, getSelectedElements } from '@plait/core';
import { MindElement, MindTransforms, PlaitMind, PlaitMindBoard } from '@plait/mind';
import { AbstractNode } from '@plait/layouts';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Island } from '../island';
import Stack from '../stack';
import { ToolButton } from '../tool-button';
import {
  AddChildNodeIcon,
  AddSiblingNodeIcon,
  CopyNodeIcon,
  CutNodeIcon,
  PasteNodeIcon,
} from '../icons';
import { useDrawnix } from '../../hooks/use-drawnix';
import { useI18n } from '../../i18n';
import {
  copySelectedElements,
  cutSelectedElements,
  getNodeClipboard,
  pasteElements,
  subscribeNodeClipboard,
} from '../../platform/node-clipboard';
import './mind-node-shortcuts.scss';

/** 与底部工具栏之间留出的空隙 */
const BOTTOM_BARS_GAP = 8;

/**
 * 移动端专用：选中思维导图节点时，在**右下角固定位置**浮出「加子节点 / 加同级节点」。
 *
 * 为什么需要：桌面端 Tab / Enter 就能加节点，触屏没有键盘；
 * 原版节点旁只有一个很小的 + 圆点，手指点不准。
 *
 * 为什么固定在右下角，而不是像早期版本那样跟随选中节点：
 * - 跟随节点意味着这条工具条会飘在画布任意位置，每次都要重新找；
 * - 手指在节点上操作时，工具条经常正好压住相邻节点。
 * 固定角落 = 位置可预期、单手拇指可达，也不会遮挡正在看的节点。
 *
 * 两个位置变量都由 CSS 提供（见 mind-node-shortcuts.scss）：
 * - `--dx-keyboard-overlap`：键盘遮挡高度，弹出输入法时整体上移
 * - `--dx-bottom-bars-gap`：底部工具栏高度，保证不压在工具栏上
 */
export const MindNodeShortcuts = () => {
  const board = useBoard();
  const { appState, showToast } = useDrawnix();
  const { t } = useI18n();
  const isMobile = appState.isMobile;
  // 剪贴板是模块级状态，用 useSyncExternalStore 让「粘贴」按钮跟着出现/消失
  const clipboard = useSyncExternalStore(
    subscribeNodeClipboard,
    getNodeClipboard,
    getNodeClipboard
  );
  const canPaste = !!clipboard && clipboard.elements.length > 0;

  const selectedElements = getSelectedElements(board);
  const single = selectedElements.length === 1 ? selectedElements[0] : null;
  const mindTarget =
    isMobile && single && MindElement.isMindElement(board, single) ? (single as MindElement) : null;

  // 抽象节点既不支持加子也不支持加同级（与内置快捷键判断一致）
  const isAbstract = mindTarget ? AbstractNode.isAbstract(mindTarget) : false;
  const isRoot = mindTarget ? PlaitMind.isMind(mindTarget) : false;
  const canAddChild = !!mindTarget && !isAbstract;
  const canAddSibling = !!mindTarget && !isRoot && !isAbstract;
  const shouldShow = !!(mindTarget && (canAddChild || canAddSibling));

  // 底部工具栏高度随主题/字体缩放变化，实测而不是写死常量
  const [bottomBarsGap, setBottomBarsGap] = useState(0);
  useEffect(() => {
    if (!isMobile) {
      return;
    }
    const toolbar = document.querySelector('.app-toolbar');
    if (!toolbar) {
      return;
    }
    const measure = () => {
      const height = toolbar.getBoundingClientRect().height;
      setBottomBarsGap(Math.round(height) + BOTTOM_BARS_GAP);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, [isMobile]);

  if (!shouldShow) {
    return null;
  }

  const mindBoard = board as PlaitMindBoard;

  return (
    <Island
      padding={1}
      className={classNames('mind-node-shortcuts', ATTACHED_ELEMENT_CLASS_NAME)}
      role="toolbar"
      aria-label={t('general.mindShortcuts')}
      style={{ '--dx-bottom-bars-gap': `${bottomBarsGap}px` } as React.CSSProperties}
    >
      <Stack.Row gap={1}>
        {canAddChild && (
          <ToolButton
            type="icon"
            icon={AddChildNodeIcon}
            visible={true}
            title={t('general.addChildNode')}
            aria-label={t('general.addChildNode')}
            onPointerUp={() => {
              MindTransforms.insertChildNode(mindBoard, mindTarget!);
            }}
          />
        )}
        {canAddSibling && (
          <ToolButton
            type="icon"
            icon={AddSiblingNodeIcon}
            visible={true}
            title={t('general.addSiblingNode')}
            aria-label={t('general.addSiblingNode')}
            onPointerUp={() => {
              MindTransforms.insertSiblingNode(mindBoard, mindTarget!);
            }}
          />
        )}
        {/*
          复制 / 粘贴放在这里而不是底部工具栏：
          这里的 `mindTarget` 就是当前选中的节点，上下文明确；
          底部工具栏的选中态在点按过程中会被 plait 清空，拿它做粘贴目标不可靠。
        */}
        <ToolButton
          type="icon"
          icon={CutNodeIcon}
          visible={true}
          title={t('general.cutNode')}
          aria-label={t('general.cutNode')}
          onPointerUp={() => {
            if (cutSelectedElements(board)) {
              showToast({ type: 'success', message: t('toast.cutNode') });
            }
          }}
        />
        <ToolButton
          type="icon"
          icon={CopyNodeIcon}
          visible={true}
          title={t('general.copyNode')}
          aria-label={t('general.copyNode')}
          onPointerUp={() => {
            if (copySelectedElements(board)) {
              showToast({ type: 'success', message: t('toast.copiedNode') });
            }
          }}
        />
        {canPaste && (
          <ToolButton
            type="icon"
            icon={PasteNodeIcon}
            visible={true}
            title={t('general.pasteNode')}
            aria-label={t('general.pasteNode')}
            onPointerUp={() => {
              // 明确以当前选中节点为父节点，不依赖选中的实时状态
              if (pasteElements(board, mindTarget!)) {
                showToast({ type: 'success', message: t('toast.pastedNode') });
              }
            }}
          />
        )}
      </Stack.Row>
    </Island>
  );
};
