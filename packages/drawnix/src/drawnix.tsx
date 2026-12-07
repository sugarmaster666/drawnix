import { Board, BoardChangeData, Wrapper } from '@plait-board/react-board';
import {
  PlaitBoard,
  PlaitBoardOptions,
  PlaitElement,
  PlaitPlugin,
  PlaitPointerType,
  PlaitTheme,
  BoardTransforms,
  Selection,
  ThemeColorMode,
  Viewport,
} from '@plait/core';
import React, { useState, useRef, useEffect } from 'react';
import { BoardCreationMode, setCreationMode, withGroup } from '@plait/common';
import { withDraw } from '@plait/draw';
import { MindThemeColors, withMind } from '@plait/mind';
import MobileDetect from 'mobile-detect';
import { withMindExtend } from './plugins/with-mind-extend';
import { withCommonPlugin } from './plugins/with-common';
import { CreationToolbar } from './components/toolbar/creation-toolbar';
import { ZoomToolbar } from './components/toolbar/zoom-toolbar';
import { PopupToolbar } from './components/toolbar/popup-toolbar/popup-toolbar';
import { AppToolbar } from './components/toolbar/app-toolbar/app-toolbar';
import classNames from 'classnames';
import './styles/index.scss';
import { buildDrawnixHotkeyPlugin } from './plugins/with-hotkey';
import { buildToolStateSyncPlugin } from './plugins/with-tool-state-sync';
import { withMobileKeyboard } from './plugins/with-mobile-keyboard';
import { buildMobileHideBuiltinAddPlugin } from './plugins/with-mobile-hide-builtin-add';
import { buildMobileTouchDndPlugin } from './plugins/with-mobile-touch-dnd';
import { buildEnterEditWithSpacePlugin } from './plugins/with-enter-edit-with-space';
import { withFreehand } from './plugins/freehand/with-freehand';
import { ThemeToolbar } from './components/toolbar/theme-toolbar';
import { buildPencilPlugin } from './plugins/with-pencil';
import {
  DrawnixBoard,
  DrawnixContext,
  DrawnixToolState,
  mergeToolState,
  type DrawnixState,
} from './hooks/use-drawnix';
import { ClosePencilToolbar } from './components/toolbar/pencil-mode-toolbar';
import { MindNodeShortcuts } from './components/toolbar/mind-node-shortcuts';
import { MobileKeyboardViewport } from './components/mobile-keyboard-viewport';
import { initKeyboardInsetTracking } from './platform/keyboard-inset';
import { initTextEditingTracking } from './platform/text-editing';
import { installImeTraceDebugHooks } from './platform/ime-trace';
import { useKeyboardOverlap } from './hooks/use-keyboard-inset';
import { useTextEditing } from './hooks/use-text-editing';
import { TTDDialog } from './components/ttd-dialog/ttd-dialog';
import { CleanConfirm } from './components/clean-confirm/clean-confirm';
import { SaveAsDialog } from './components/save-as-dialog/save-as-dialog';
import { buildTextLinkPlugin } from './plugins/with-text-link';
import { LinkPopup } from './components/popup/link-popup/link-popup';
import { I18nProvider, setBoardLanguage } from './i18n';
import type { Language } from './i18n/types';
import { Tutorial } from './components/tutorial';
import { LASER_POINTER_CLASS_NAME } from './utils/laser-pointer';
import { Toast, useToast } from './components/toast/toast';

export type DrawnixProps = {
  value: PlaitElement[];
  viewport?: Viewport;
  theme?: PlaitTheme;
  initialToolState?: Partial<DrawnixToolState>;
  initialPreference?: {
    copyTransparent?: boolean;
    exportTransparent?: boolean;
  };
  initialLanguage?: Language;
  onChange?: (value: BoardChangeData) => void;
  onSelectionChange?: (selection: Selection | null) => void;
  onValueChange?: (value: PlaitElement[]) => void;
  onViewportChange?: (value: Viewport) => void;
  onThemeChange?: (value: ThemeColorMode) => void;
  onToolStateChange?: (toolState: DrawnixToolState) => void;
  onPreferenceChange?: (preference: {
    copyTransparent: boolean;
    exportTransparent: boolean;
  }) => void;
  onLanguageChange?: (language: Language) => void;
  afterInit?: (board: PlaitBoard) => void;
  tutorial?: boolean;
} & React.HTMLAttributes<HTMLDivElement>;

export type { DrawnixToolState } from './hooks/use-drawnix';

const applyToolStateToBoard = (board: PlaitBoard, toolState: DrawnixToolState) => {
  BoardTransforms.updatePointerType(board, toolState.pointer);
  if (
    toolState.pointer !== PlaitPointerType.hand &&
    toolState.pointer !== PlaitPointerType.selection
  ) {
    setCreationMode(board, BoardCreationMode.drawing);
  }
};

export const Drawnix: React.FC<DrawnixProps> = ({
  value,
  viewport,
  theme,
  initialToolState,
  initialPreference,
  initialLanguage,
  onChange,
  onSelectionChange,
  onViewportChange,
  onThemeChange,
  onValueChange,
  onToolStateChange,
  onPreferenceChange,
  onLanguageChange,
  afterInit,
  tutorial = false,
}) => {
  const options: PlaitBoardOptions = {
    readonly: false,
    hideScrollbar: true,
    disabledScrollOnNonFocus: false,
    themeColors: MindThemeColors,
  };

  const [appState, setAppState] = useState<DrawnixState>(() => {
    const md = new MobileDetect(window.navigator.userAgent);
    return {
      toolState: mergeToolState(initialToolState),
      isMobile: md.mobile() !== null,
      isPencilMode: false,
      fileHandle: null,
      openDialogType: null,
      openCleanConfirm: false,
      openNewConfirm: false,
      openSaveAs: false,
      openSaveAsMode: null,
      copyTransparent: initialPreference?.copyTransparent ?? false,
      exportTransparent: initialPreference?.exportTransparent ?? false,
    };
  });

  const [board, setBoard] = useState<DrawnixBoard | null>(null);
  const [themeColorMode, setThemeColorMode] = useState<ThemeColorMode>(
    theme?.themeColorMode || ThemeColorMode.default
  );
  const { toast, showToast } = useToast();
  const lastKnownLanguageRef = useRef<Language>(initialLanguage ?? 'zh');

  // 键盘遮挡高度与「是否在编辑文本」两个全局信号。
  // 移动端工具栏/浮层靠它们避让输入法与隐藏，桌面端读到的是 0 / false。
  const keyboardOverlap = useKeyboardOverlap();
  const isTextEditing = useTextEditing();
  useEffect(() => {
    initKeyboardInsetTracking();
    initTextEditingTracking();
    // 中文输入「闪回」只能真机复现，装个可远程取的追踪开关（零开销直到开启）
    installImeTraceDebugHooks();
  }, []);

  if (board) {
    board.appState = appState;
    board.showToast = showToast;
  }

  useEffect(() => {
    if (!board) {
      return;
    }
    setBoardLanguage(board, lastKnownLanguageRef.current);
  }, [board]);

  const hasMountedToolStateRef = useRef(false);
  const onToolStateChangeRef = useRef(onToolStateChange);
  onToolStateChangeRef.current = onToolStateChange;

  useEffect(() => {
    if (!hasMountedToolStateRef.current) {
      hasMountedToolStateRef.current = true;
      return;
    }
    onToolStateChangeRef.current?.(appState.toolState);
  }, [appState.toolState]);

  const hasMountedPreferenceRef = useRef(false);
  const onPreferenceChangeRef = useRef(onPreferenceChange);
  onPreferenceChangeRef.current = onPreferenceChange;

  useEffect(() => {
    if (!hasMountedPreferenceRef.current) {
      hasMountedPreferenceRef.current = true;
      return;
    }
    onPreferenceChangeRef.current?.({
      copyTransparent: appState.copyTransparent,
      exportTransparent: appState.exportTransparent,
    });
  }, [appState.copyTransparent, appState.exportTransparent]);

  useEffect(() => {
    if (theme?.themeColorMode) {
      setThemeColorMode(theme.themeColorMode);
    }
  }, [theme?.themeColorMode]);

  const updateAppState = (newAppState: Partial<DrawnixState>) => {
    setAppState((currentAppState) => ({
      ...currentAppState,
      ...newAppState,
    }));
  };

  const syncBoardPointerToToolState = (pointer: DrawnixToolState['pointer']) => {
    setAppState((currentAppState) => {
      if (currentAppState.toolState.pointer === pointer) {
        return currentAppState;
      }
      return {
        ...currentAppState,
        toolState: {
          ...currentAppState.toolState,
          pointer,
        },
      };
    });
  };

  const plugins: PlaitPlugin[] = [
    withDraw,
    withGroup,
    withMind,
    withMindExtend,
    withCommonPlugin,
    buildDrawnixHotkeyPlugin(updateAppState),
    withFreehand,
    buildPencilPlugin(updateAppState),
    // 必须放在 withMind 之后：要在 plait 的 mind 快捷键把空格判成"虚拟键、
    // 不处理"之后再补一条「空格进编辑且光标在末尾」（详见插件注释）
    buildEnterEditWithSpacePlugin(),
    buildTextLinkPlugin(updateAppState),
    buildToolStateSyncPlugin(syncBoardPointerToToolState),
    // 必须放在 withMind 之后：要包装已经就位的 pointerUp 才能拦住内置 + 的点击
    buildMobileHideBuiltinAddPlugin(appState.isMobile),
    // 必须放在 withMind 之后：要包在 plait 内置 withNodeDnd 的外层，
    // 在它收到 pointercancel 之前先把手势从浏览器手里抢回来（详见插件注释）
    buildMobileTouchDndPlugin(appState.isMobile),
    // 必须放最后：要在所有编辑相关插件就位后再挂键盘观察
    withMobileKeyboard,
  ];

  const containerRef = useRef<HTMLDivElement>(null);

  return (
    <I18nProvider
      initialLanguage={initialLanguage}
      onLanguageChange={(language) => {
        lastKnownLanguageRef.current = language;
        if (board) {
          setBoardLanguage(board, language);
        }
        onLanguageChange?.(language);
      }}
    >
      <DrawnixContext.Provider value={{ appState, setAppState, showToast }}>
        <div
          className={classNames('drawnix', {
            'drawnix--mobile': appState.isMobile,
            // 输入法弹出：底部工具条让位，浮动面板上移（样式见 styles/index.scss）
            'drawnix--keyboard-open': appState.isMobile && keyboardOverlap > 0,
            // 正在编辑文本：隐藏节点属性工具栏，避免挡住光标与候选词
            'drawnix--text-editing': isTextEditing,
            [`theme--${themeColorMode}`]: themeColorMode,
          })}
          style={
            {
              '--dx-keyboard-overlap': `${keyboardOverlap}px`,
            } as React.CSSProperties
          }
          ref={containerRef}
        >
          <Wrapper
            value={value}
            viewport={viewport}
            theme={theme}
            options={options}
            plugins={plugins}
            onChange={(data: BoardChangeData) => {
              onChange?.(data);
            }}
            onSelectionChange={onSelectionChange}
            onViewportChange={onViewportChange}
            onThemeChange={(value) => {
              setThemeColorMode(value);
              onThemeChange?.(value);
            }}
            onValueChange={onValueChange}
          >
            <Board
              afterInit={(board) => {
                const drawnixBoard = board as DrawnixBoard;
                applyToolStateToBoard(drawnixBoard, appState.toolState);
                setBoard(drawnixBoard);
                // 供自动化测试读取数据模型（不影响生产行为）
                if (typeof window !== 'undefined') {
                  (
                    window as unknown as { __PLAIT_BOARD_FOR_TEST__?: unknown }
                  ).__PLAIT_BOARD_FOR_TEST__ = drawnixBoard;
                }
                afterInit?.(board);
              }}
            >
              {tutorial && board && <Tutorial />}
            </Board>
            <AppToolbar></AppToolbar>
            <CreationToolbar></CreationToolbar>
            <ZoomToolbar></ZoomToolbar>
            <ThemeToolbar></ThemeToolbar>
            <PopupToolbar></PopupToolbar>
            <MindNodeShortcuts></MindNodeShortcuts>
            {/* 无渲染：键盘弹出时把编辑中的节点顶到可见区 */}
            <MobileKeyboardViewport></MobileKeyboardViewport>
            <LinkPopup></LinkPopup>
            <ClosePencilToolbar></ClosePencilToolbar>
            <TTDDialog container={containerRef.current}></TTDDialog>
            <CleanConfirm container={containerRef.current}></CleanConfirm>
            <SaveAsDialog container={containerRef.current}></SaveAsDialog>
            <Toast toast={toast} container={containerRef.current}></Toast>
          </Wrapper>
          <canvas className={`${LASER_POINTER_CLASS_NAME} mouse-course-hidden`}></canvas>
        </div>
      </DrawnixContext.Provider>
    </I18nProvider>
  );
};
