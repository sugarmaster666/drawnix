import { PlaitBoard } from '@plait/core';
import { getHandleDisplayName } from '../platform/file-system';
import { isCapacitor } from '../platform/env';
import { saveAsJSON, saveJSON, type SaveJSONResult } from './json';
import { i18nInsidePlaitHook } from '../i18n';
import type { DrawnixBoard, DrawnixState } from '../hooks/use-drawnix';

/** 只接收要覆盖的字段；调用方用 React 的 setAppState 包一层即可 */
export type UpdateAppState = (patch: Partial<DrawnixState>) => void;

/**
 * 把 React 的 `setAppState` 收窄成「合并式 patch」。
 *
 * 保存流程只需要写 `fileHandle` 一个字段，但 React 的 setState 要求整份状态。
 * 两个宿主组件本来各自写了一遍这段合并，抽出来避免它们各写各的。
 */
export const createPatchApplier =
  (setAppState: (updater: (current: DrawnixState) => DrawnixState) => void): UpdateAppState =>
  (patch) =>
    setAppState((current) => ({ ...current, ...patch }));

/**
 * 「保存」的统一收尾：把结果写回 appState，并给用户可见反馈。
 *
 * 为什么要统一：保存有三个入口（应用菜单、Ctrl+S / Cmd+S、快捷键里的另存为），
 * 原来只有菜单那条有 toast，其余静默。用户按完 Ctrl+S 看到画布毫无变化，
 * 无法判断到底存没存 —— 这就是「保存没有提示」的反馈来源。
 *
 * 三条语义必须区分开，混在一起就会出现「明明取消了却说已保存」：
 * - 成功 → 「已保存」+ 落盘文件名
 * - 用户取消 → 不提示成功，也不报错（是用户主动行为）
 * - 抛异常（磁盘满 / 权限没了）→ 「保存失败」
 */
export const applySaveResult = (
  board: PlaitBoard,
  result: SaveJSONResult,
  updateAppState: UpdateAppState
) => {
  if (result.canceled) {
    // 取消时保留旧句柄（保存不能降级成另存为），但绝不能提示成功
    return;
  }
  updateAppState({ fileHandle: result.fileHandle });

  const { t } = i18nInsidePlaitHook(board);
  const fileName = getHandleDisplayName(result.fileHandle);

  (board as DrawnixBoard).showToast?.({
    type: 'success',
    message: t('toast.savedToFile'),
    // 安卓落在系统选定的位置，文件名用户未必记得；桌面端直接把文件名亮出来
    description: isCapacitor() ? t('toast.savedToFileAndroid') : fileName || undefined,
  });
};

/** 保存失败必须让用户看见，不能静默吞掉（磁盘满、权限失效都真实会发生）。 */
export const notifySaveFailure = (board: PlaitBoard, error?: unknown) => {
  console.error('save failed', error);
  const { t } = i18nInsidePlaitHook(board);
  (board as DrawnixBoard).showToast?.({
    type: 'error',
    message: t('toast.saveFailed'),
  });
};

/** 跑一次「保存」并把结果转成 UI 反馈（菜单与快捷键共用同一条路径） */
export const saveWithFeedback = async (board: PlaitBoard, updateAppState: UpdateAppState) => {
  const fileHandle = (board as DrawnixBoard).appState?.fileHandle ?? null;
  try {
    /*
     * `silent` 的含义是「不要弹系统界面」，与「有没有句柄」是两件事。
     *
     * 安卓上的三种情况：
     *   1. 有句柄（已关联文件）→ 直接覆写，**必须静默**
     *   2. 无句柄（首次保存 / 新建后）→ 需要让用户选位置，但那是
     *      「首次保存」的流程，由 SaveToFile 先弹改名框再进来，
     *      到这里仍然要静默交给 SAF（否则会跳分享面板）
     *
     * 曾经写成 `!fileHandle && isCapacitor()`：有句柄时 silent=false，
     * 于是走「另存为」分支、每次都弹选文件夹界面 ——
     * 用户报的「同一文件再点保存还是弹框」就是这个。
     */
    const result = await saveJSON(board, fileHandle, undefined, isCapacitor());
    applySaveResult(board, result, updateAppState);
    return result;
  } catch (error) {
    notifySaveFailure(board, error);
    return null;
  }
};

/** 跑一次「另存为」并给出反馈 */
export const saveAsWithFeedback = async (board: PlaitBoard, updateAppState: UpdateAppState) => {
  try {
    const result = await saveAsJSON(board);
    if (result.canceled) {
      return result;
    }
    updateAppState({ fileHandle: result.fileHandle });
    const { t } = i18nInsidePlaitHook(board);
    (board as DrawnixBoard).showToast?.({
      type: 'success',
      message: t('toast.savedAsFile'),
      description: getHandleDisplayName(result.fileHandle) || undefined,
    });
    return result;
  } catch (error) {
    notifySaveFailure(board, error);
    return null;
  }
};
