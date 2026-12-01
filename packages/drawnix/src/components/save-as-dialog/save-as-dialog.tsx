import { useEffect, useRef, useState } from 'react';
import { useBoard } from '@plait-board/react-board';
import { Dialog, DialogContent } from '../dialog/dialog';
import { useDrawnix } from '../../hooks/use-drawnix';
import { useI18n } from '../../i18n';
import { getRootNodeName, sanitizeFileBaseName, saveJSON } from '../../data/json';
import './save-as-dialog.scss';

/**
 * 「另存为」文件名确认框。
 *
 * 为什么需要：Android 上另存为直接跳系统分享面板，
 * 文件名由我们事先写死，用户在分享面板里改不了（只能改落盘目录）。
 * 原来是时间戳 `1795882019759.drawnix`，完全认不出是哪个文件——
 * 所以这里在唤起分享面板前先让用户确认/修改文件名。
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

  const open = !!appState.openSaveAs;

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
    }));
    void saveJSON(board, null, sanitizeFileBaseName(trimmed)).then(({ fileHandle }) => {
      setAppState((currentAppState) => ({
        ...currentAppState,
        fileHandle,
      }));
      showToast({
        type: 'success',
        message: t('toast.savedAsFile'),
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
        <h2 className="save-as-dialog__title">{t('saveAs.title')}</h2>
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
