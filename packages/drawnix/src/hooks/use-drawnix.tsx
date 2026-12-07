/**
 * A React context for sharing the board object, in a way that re-renders the
 * context whenever changes occur.
 */
import { PlaitBoard, PlaitPointerType } from '@plait/core';
import { createContext, useContext, type Dispatch, type SetStateAction } from 'react';
import { MindPointerType } from '@plait/mind';
import { ArrowLineShape, BasicShapes, DrawPointerType } from '@plait/draw';
import { FreehandShape } from '../plugins/freehand/type';
import { Editor } from 'slate';
import { LinkElement } from '@plait/common';
import { DEFAULT_FREEHAND_PRESETS, FreehandDrawOptions } from '../plugins/freehand/presets';
import { DrawnixFileHandle } from '../data/json';
import type { DrawnixToastOptions } from '../components/toast/toast';

export enum DialogType {
  mermaidToDrawnix = 'mermaidToDrawnix',
  markdownToDrawnix = 'markdownToDrawnix',
}

export type DrawnixPointerType =
  | PlaitPointerType
  | MindPointerType
  | DrawPointerType
  | FreehandShape;

export type DrawnixFreehandPointer = FreehandShape.feltTipPen | FreehandShape.eraser;

export type DrawnixToolState = {
  pointer: DrawnixPointerType;
  lastShapePointer: DrawPointerType;
  lastArrowPointer: ArrowLineShape;
  lastFreehandPointer: DrawnixFreehandPointer;
  activeFreehandPresetIndex: number;
  freehandPresets: FreehandDrawOptions[];
};

export const createDefaultToolState = (): DrawnixToolState => ({
  pointer: PlaitPointerType.hand,
  lastShapePointer: BasicShapes.rectangle,
  lastArrowPointer: ArrowLineShape.straight,
  lastFreehandPointer: FreehandShape.feltTipPen,
  activeFreehandPresetIndex: 0,
  freehandPresets: DEFAULT_FREEHAND_PRESETS.map((preset) => ({ ...preset })),
});

export const mergeToolState = (toolState?: Partial<DrawnixToolState>): DrawnixToolState => {
  const defaultToolState = createDefaultToolState();
  const freehandPresets = toolState?.freehandPresets?.length
    ? toolState.freehandPresets
    : defaultToolState.freehandPresets;

  return {
    ...defaultToolState,
    ...toolState,
    freehandPresets: freehandPresets.map((preset) => ({ ...preset })),
  };
};

export interface DrawnixBoard extends PlaitBoard {
  appState: DrawnixState;
  showToast?: (toast: DrawnixToastOptions) => void;
}

export type LinkState = {
  targetDom: HTMLElement;
  editor: Editor;
  targetElement: LinkElement;
  isEditing: boolean;
  isHovering: boolean;
  isHoveringOrigin: boolean;
};

export type DrawnixState = {
  toolState: DrawnixToolState;
  isMobile: boolean;
  isPencilMode: boolean;
  fileHandle: DrawnixFileHandle;
  openDialogType: DialogType | null;
  openCleanConfirm: boolean;
  /**
   * 「新建画布」确认框。
   *
   * 与 openCleanConfirm 分开：清除只清内容，新建还要**解除与原文件的关联**，
   * 两者文案与后果不同，不能共用一个开关。
   */
  openNewConfirm: boolean;
  /** 「另存为」文件名确认框（仅 Capacitor 宿主使用，见 components/save-as-dialog） */
  openSaveAs: boolean;
  /**
   * 文件名确认框的模式。
   *
   * - `'saveAs'`：另存为
   * - `'firstSave'`：从没保存过的画布点「保存到本文件」——同样先让用户改名，
   *   默认填根节点文字（用户明确要求的行为）
   *
   * 两者共用同一个对话框，只是提示语不同。
   */
  openSaveAsMode: 'saveAs' | 'firstSave' | null;
  copyTransparent: boolean;
  exportTransparent: boolean;
  linkState?: LinkState | null;
};

export const DrawnixContext = createContext<{
  appState: DrawnixState;
  setAppState: Dispatch<SetStateAction<DrawnixState>>;
  showToast: (toast: DrawnixToastOptions) => void;
} | null>(null);

export const useDrawnix = (): {
  appState: DrawnixState;
  setAppState: Dispatch<SetStateAction<DrawnixState>>;
  showToast: (toast: DrawnixToastOptions) => void;
} => {
  const context = useContext(DrawnixContext);

  if (!context) {
    throw new Error(
      `The \`useDrawnix\` hook must be used inside the <Drawnix> component's context.`
    );
  }

  return context;
};

export const useSetPointer = () => {
  const { setAppState } = useDrawnix();
  return (pointer: DrawnixPointerType) => {
    setAppState((appState) => ({
      ...appState,
      toolState: {
        ...appState.toolState,
        pointer,
      },
    }));
  };
};
