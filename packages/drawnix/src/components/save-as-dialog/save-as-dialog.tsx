import { useEffect, useRef, useState } from 'react';
import { useBoard } from '@plait-board/react-board';
import { Dialog, DialogContent } from '../dialog/dialog';
import { useDrawnix } from '../../hooks/use-drawnix';
import { useI18n } from '../../i18n';
import { getRootNodeName, sanitizeFileBaseName, saveJSON } from '../../data/json';
import { isCapacitor } from '../../platform/env';
import './save-as-dialog.scss';

/**
 * 文件名确认框（「另存为」与「首次保存」共用）。
 *
 * 为什么需要：Android 上保存走系统对话框，文件名由我们事先写死，
 * 用户在系统界面里改不了（只能改落盘目录）。
 * 原来是时间戳 `1795882019759.drawnix`，完全认不出是哪个文件——
 * 所以这里在唤起系统界面前先让用户确认/修改文件名。
 *
 * 两种入口（由 `appState.openSaveAsMode` 区分）：
 * - `'saveAs'`：另存为，存成新文件
 * - `'firstSave'`：从没保存过的画布点「保存到本文件」
 *   —— 用户明确要求「第一次保存也该让我改名，默认是根节点文字」
 *
 * 桌面端和浏览器不受影响：它们本来就有系统级保存对话框可以改名，
 * 多一层会显得啰嗦，所以只在 Capacitor 宿主下启用。
 */
export const SaveAsDialog = ({ container }: { container: HTMLElement | null }) => {
  const board = useBoard();
  const { appState, setAppState, showToast } = useDrawnix();
  const { t } = useI18n();
  const [name, setName] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  const mode = appState.openSaveAsMode;
  const open = !!appState.openSaveAs;
  const isFirstSave = mode === 'firstSave';

  // 每次打开都用当前根节点文字重新预填，避免残留上一次的输入
  useEffect(() => {
    if (!open) {
      return;
    }
    setName(sanitizeFileBaseName(getRootNodeName(board), ''));
  }, [open, board]);

  const trimmed = name.trim();
  const canSubmit = trimmed.length > 0;

  const submit = () => {
    if (!canSubmit) {
      return;
    }
    setAppState((currentAppState) => ({
      ...currentAppState,
      openSaveAs: false,
      openSaveAsMode: null,
    }));
    const baseName = sanitizeFileBaseName(trimmed);
    /*
     * 安卓上传 `silent=true`：名字已经在这里问过了，接下来只需要让用户
     * 确认保存位置，不该再跳分享面板或其它界面。
     *
     * 其它宿主保持 `false`：浏览器/桌面本来就有系统级保存对话框，
     * 由它自己处理位置选择。
     */
    const silent = isCapacitor();
    // 两种模式都走 saveJSON，只是提示语不同：
    // 首次保存提示「已保存」，另存为提示「已另存为」。
    void saveJSON(board, null, baseName, silent).then(({ fileHandle, canceled }) => {
      /*
       * ⚠️ 必须先判断 canceled。
       *
       * 用户在系统「选文件夹」界面点了取消时什么都没写，
       * 这时若照样弹「已保存」，等于骗用户说文件存好了——
       * 用户会以为存住了，实际上数据还在内存里。
       */
      if (canceled) {
        return;
      }
      setAppState((currentAppState) => ({
        ...currentAppState,
        fileHandle,
      }));
      showToast({
        type: 'success',
        message: isFirstSave ? t('toast.savedToFile') : t('toast.savedAsFile'),
      });
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        setAppState((currentAppState) => ({
          ...currentAppState,
          openSaveAs: nextOpen,
        }));
      }}
    >
      <DialogContent className="save-as-dialog" container={container}>
        <h2 className="save-as-dialog__title">
          {isFirstSave ? t('saveAs.firstSaveTitle') : t('saveAs.title')}
        </h2>
        {isFirstSave && (
          <p className="save-as-dialog__hint">{t('saveAs.firstSaveHint')}</p>
        )}
        <label className="save-as-dialog__label" htmlFor="save-as-file-name">
          {t('saveAs.fileName')}
        </label>
        <div className="save-as-dialog__input-row">
          <input
            id="save-as-file-name"
            ref={inputRef}
            className="save-as-dialog__input"
            type="text"
            value={name}
            placeholder={t('saveAs.fileNamePlaceholder')}
            autoFocus
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                submit();
              }
            }}
          />
          <span className="save-as-dialog__extension">.drawnix</span>
        </div>
        <div className="save-as-dialog__actions">
          <button
            className="save-as-dialog__button save-as-dialog__button--cancel"
            onClick={() => {
              setAppState((currentAppState) => ({
                ...currentAppState,
                openSaveAs: false,
              }));
            }}
          >
            {t('saveAs.cancel')}
          </button>
          <button
            className="save-as-dialog__button save-as-dialog__button--ok"
            disabled={!canSubmit}
            onClick={submit}
          >
            {t('saveAs.ok')}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
};
