import {
  ExportImageIcon,
  GithubIcon,
  NewBoardIcon,
  OpenFileIcon,
  SaveFileIcon,
  TrashIcon,
} from '../../icons';
import { useBoard, useListRender } from '@plait-board/react-board';
import {
  BoardTransforms,
  PlaitBoard,
  PlaitElement,
  PlaitPointerType,
  PlaitTheme,
  Viewport,
} from '@plait/core';
import { loadFromJSON } from '../../../data/json';
import {
  createPatchApplier,
  saveAsWithFeedback,
  saveWithFeedback,
} from '../../../data/save-feedback';
import MenuItem from '../../menu/menu-item';
import MenuItemLink from '../../menu/menu-item-link';
import { saveAsPng, saveAsSvg } from '../../../utils/image';
import { useDrawnix } from '../../../hooks/use-drawnix';
import { useI18n } from '../../../i18n';
import Menu from '../../menu/menu';
import MenuItemContentSwitch from '../../menu/menu-item-content-switch';
import { useContext } from 'react';
import { MenuContentPropsContext } from '../../menu/common';
import { EVENT } from '../../../constants';
import { getShortcutKey } from '../../../utils/common';
import { isCapacitor } from '../../../platform/env';

/**
 * 「保存到本文件」。
 *
 * 用户要求的行为：**第一次弹文件夹让用户选位置，之后静默保存到那个位置**。
 *
 * 各宿主实现：
 * - 桌面/浏览器：有句柄 → 原地覆写；无句柄 → 系统保存对话框（桌面本来就这样）
 * - 安卓：走 SAF（`saveFileSaf`）——首次弹系统「保存文件」对话框，
 *   拿到带持久授权的 `content://` URI 记下来，之后直接覆写、零 UI。
 *   文件落在用户自己选的位置，所以在文件管理器里能自由剪切/删除。
 *
 * 为什么不用 `Android/data/<包名>/files/`：那个目录用户访问不到，
 * 文件既不能剪切也不能删除，等于黑洞（用户已明确否掉这个方案）。
 *
 * 保存成功一定有 toast（用户反馈：以前按 Ctrl+S 完全没有提示，不知道存没存）。
 * 逻辑收敛在 `data/save-feedback`，快捷键走同一条路径。
 */
export const SaveToFile = () => {
  const board = useBoard();
  const { appState, setAppState } = useDrawnix();
  const { t } = useI18n();
  const updateAppState = createPatchApplier(setAppState);

  return (
    <MenuItem
      data-testid="save-button"
      onSelect={() => {
        /*
         * 安卓上「从没保存过」的画布，第一次保存先弹改名框。
         *
         * 用户明确要求：「第一次保存应该像另存为一样弹改名窗口，
         * 默认是根节点文字，改好再选保存位置」。
         * 因为系统选文件夹的界面里改不了文件名，不在这里问就没机会了。
         *
         * 判断依据只用 `appState.fileHandle`：它表示**当前这个画布**
         * 是否关联到具体文件。不能用「记住过保存位置」来判断——
         * 那是全局记忆、跨画布共享，新建的画布会被误判成「已保存过」
         * 从而跳过改名窗口（这个错犯过一次）。
         */
        if (isCapacitor() && !appState.fileHandle) {
          setAppState((currentAppState) => ({
            ...currentAppState,
            openSaveAs: true,
            openSaveAsMode: 'firstSave',
          }));
          return;
        }
        void saveWithFeedback(board, updateAppState);
      }}
      icon={SaveFileIcon}
      aria-label={t('menu.saveFile')}
      shortcut={getShortcutKey('CtrlOrCmd+S')}
    >
      {t('menu.saveFile')}
    </MenuItem>
  );
};
SaveToFile.displayName = 'SaveToFile';

export const SaveAsFile = () => {
  const board = useBoard();
  const { setAppState } = useDrawnix();
  const { t } = useI18n();
  const updateAppState = createPatchApplier(setAppState);
  return (
    <MenuItem
      data-testid="save-as-button"
      onSelect={() => {
        // Capacitor 上「另存为」直接跳系统分享面板，文件名我们事先写死、
        // 用户在面板里改不了。所以先弹文件名确认框。
        // 桌面/浏览器有系统级保存对话框可以改名，不需要多这一层。
        if (isCapacitor()) {
          setAppState((currentAppState) => ({
            ...currentAppState,
            openSaveAs: true,
            openSaveAsMode: 'saveAs',
          }));
          return;
        }
        void saveAsWithFeedback(board, updateAppState);
      }}
      icon={SaveFileIcon}
      aria-label={t('menu.saveAsFile')}
      shortcut={getShortcutKey('CtrlOrCmd+Shift+S')}
    >
      {t('menu.saveAsFile')}
    </MenuItem>
  );
};
SaveAsFile.displayName = 'SaveAsFile';

export const OpenFile = () => {
  const board = useBoard();
  const listRender = useListRender();
  const { setAppState } = useDrawnix();
  const { t } = useI18n();
  const clearAndLoad = (value: PlaitElement[], viewport?: Viewport, theme?: PlaitTheme) => {
    board.children = value;
    board.viewport = viewport || { zoom: 1 };
    if (theme) {
      board.theme = theme;
    }
    listRender.update(board.children, {
      board: board,
      parent: board,
      parentG: PlaitBoard.getElementHost(board),
    });
    BoardTransforms.fitViewport(board);
  };
  return (
    <MenuItem
      data-testid="open-button"
      onSelect={() => {
        loadFromJSON(board).then(({ data, fileHandle }) => {
          clearAndLoad(data.elements, data.viewport, data.theme);
          setAppState((currentAppState) => ({
            ...currentAppState,
            fileHandle,
          }));
        });
      }}
      icon={OpenFileIcon}
      aria-label={t('menu.open')}
    >
      {t('menu.open')}
    </MenuItem>
  );
};
OpenFile.displayName = 'OpenFile';

export const SaveAsImage = () => {
  const board = useBoard();
  const { appState, setAppState } = useDrawnix();
  const menuContentProps = useContext(MenuContentPropsContext);
  const { t } = useI18n();
  return (
    <MenuItem
      icon={ExportImageIcon}
      data-testid="image-export-button"
      onSelect={() => undefined}
      submenu={
        <Menu
          onSelect={() => {
            const itemSelectEvent = new CustomEvent(EVENT.MENU_ITEM_SELECT, {
              bubbles: true,
              cancelable: true,
            });
            menuContentProps.onSelect?.(itemSelectEvent);
          }}
        >
          <MenuItem
            onSelect={() => {
              saveAsSvg(board);
            }}
            aria-label={t('menu.exportImage.svg')}
            shortcut={getShortcutKey('CtrlOrCmd+Shift+E')}
          >
            {t('menu.exportImage.svg')}
          </MenuItem>
          <MenuItem
            onSelect={() => {
              saveAsPng(board);
            }}
            aria-label={t('menu.exportImage.png')}
          >
            {t('menu.exportImage.png')}
          </MenuItem>
          <MenuItem
            onSelect={(event) => {
              event.preventDefault();
              setAppState((currentAppState) => ({
                ...currentAppState,
                exportTransparent: !currentAppState.exportTransparent,
              }));
            }}
            className="menu-item--setting"
            role="menuitemcheckbox"
            aria-checked={appState.exportTransparent}
            aria-label={t('general.copyToClipboard.transparent')}
          >
            <MenuItemContentSwitch checked={appState.exportTransparent}>
              {t('general.copyToClipboard.transparent')}
            </MenuItemContentSwitch>
          </MenuItem>
        </Menu>
      }
      aria-label={t('menu.exportImage')}
    >
      {t('menu.exportImage')}
    </MenuItem>
  );
};
SaveAsImage.displayName = 'SaveAsImage';

export const CleanBoard = () => {
  const { appState, setAppState } = useDrawnix();
  const { t } = useI18n();
  return (
    <MenuItem
      icon={TrashIcon}
      data-testid="reset-button"
      onSelect={() => {
        setAppState({
          ...appState,
          openCleanConfirm: true,
        });
      }}
      shortcut={getShortcutKey('CtrlOrCmd+Backspace')}
      aria-label={t('menu.cleanBoard')}
    >
      {t('menu.cleanBoard')}
    </MenuItem>
  );
};
CleanBoard.displayName = 'CleanBoard';

/**
 * 「新建画布」。
 *
 * 为什么需要它（用户报的隐患）：
 * 「清除画布」只清内容、**不动 fileHandle**，所以清空后点「保存到本文件」
 * 会把空画布直接覆写进原文件，原内容就没了。
 *
 * 新建与清除的区别就在这里：新建必须**同时解除与原文件的关联**
 * （`fileHandle = null`），之后保存会走「另存为」逻辑，产生新文件，
 * 不会碰到原文件。
 *
 * 画布内容为空时直接新建、不打扰用户；有内容才弹确认框，避免误点丢内容。
 */
export const NewBoard = () => {
  const board = useBoard();
  const { appState, setAppState, showToast } = useDrawnix();
  const { t } = useI18n();

  const createNewBoard = () => {
    board.deleteFragment(board.children);
    BoardTransforms.updatePointerType(board, PlaitPointerType.selection);
    // 关键：解除与原文件的关联，否则「保存」会覆盖原文件
    setAppState({
      ...appState,
      fileHandle: null,
      openCleanConfirm: false,
      openNewConfirm: false,
    });
    showToast({ type: 'success', message: t('toast.createdNewBoard') });
  };

  return (
    <MenuItem
      icon={NewBoardIcon}
      data-testid="new-board-button"
      onSelect={() => {
        if (!board.children.length) {
          // 已经是空画布，不必确认
          createNewBoard();
          return;
        }
        // 有内容：走确认框，确认后执行「新建」语义（见 clean-confirm.tsx）
        setAppState({
          ...appState,
          openNewConfirm: true,
        });
      }}
      shortcut={getShortcutKey('CtrlOrCmd+N')}
      aria-label={t('menu.newBoard')}
    >
      {t('menu.newBoard')}
    </MenuItem>
  );
};
NewBoard.displayName = 'NewBoard';

export const Socials = () => {
  return (
    <MenuItemLink
      icon={GithubIcon}
      href="https://github.com/plait-board/drawnix"
      aria-label="GitHub"
    >
      GitHub
    </MenuItemLink>
  );
};
Socials.displayName = 'Socials';
