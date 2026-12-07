import { Dialog, DialogContent } from '../dialog/dialog';
import { useDrawnix } from '../../hooks/use-drawnix';
import './clean-confirm.scss';
import { useBoard } from '@plait-board/react-board';
import { useI18n } from '../../i18n';
import { clearCurrentFileAssociation } from '../../platform/native-files';

/**
 * 清空 / 新建 的确认框。
 *
 * 两种模式共用同一个弹层，但**后果不同**：
 *
 * | 模式 | 清空内容 | 解除与原文件的关联 |
 * | --- | --- | --- |
 * | 清除画布（openCleanConfirm） | 是 | **否**（保留 fileHandle） |
 * | 新建画布（openNewConfirm） | 是 | **是**（fileHandle = null） |
 *
 * 新建必须解除关联，否则「清空后点保存到本文件」会把空画布覆写进原文件，
 * 原内容就永久丢失了 —— 这正是用户报的隐患。
 */
export const CleanConfirm = ({ container }: { container: HTMLElement | null }) => {
  const { appState, setAppState, showToast } = useDrawnix();
  const { t } = useI18n();
  const board = useBoard();

  const isNewBoard = appState.openNewConfirm;
  const open = appState.openCleanConfirm || isNewBoard;

  const close = () => {
    setAppState({ ...appState, openCleanConfirm: false, openNewConfirm: false });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          close();
        }
      }}
    >
      <DialogContent className="clean-confirm" container={container}>
        <h2 className="clean-confirm__title">
          {isNewBoard ? t('cleanConfirm.newBoardTitle') : t('cleanConfirm.title')}
        </h2>
        <p className="clean-confirm__description">
          {isNewBoard ? t('cleanConfirm.newBoardDescription') : t('cleanConfirm.description')}
        </p>
        <div className="clean-confirm__actions">
          <button className="clean-confirm__button clean-confirm__button--cancel" onClick={close}>
            {t('cleanConfirm.cancel')}
          </button>
          <button
            className="clean-confirm__button clean-confirm__button--ok"
            autoFocus
            data-testid={isNewBoard ? 'new-board-confirm-ok' : 'clean-confirm-ok'}
            onClick={() => {
              board.deleteFragment(board.children);
              if (isNewBoard) {
                /*
                 * 关键：解除与「当前文件」的关联，之后保存会存成新文件。
                 *
                 * 必须**同时**做两件事，缺一不可：
                 *   1. 清 appState.fileHandle（浏览器/Electron 靠它判断有没有原文件）
                 *   2. 清平台层记住的**文件 URI**（Android 把位置存在 localStorage，
                 *      只看 fileHandle 看不见，不清就会继续覆写上一个文件）
                 *
                 * 但**保留保存文件夹**：用户明确要求「新建后再保存，
                 * 默认位置应该还是上一次用过的文件夹」，所以这里只清文件、不清目录。
                 */
                clearCurrentFileAssociation();
                setAppState({
                  ...appState,
                  openCleanConfirm: false,
                  openNewConfirm: false,
                  fileHandle: null,
                });
                showToast({ type: 'success', message: t('toast.createdNewBoard') });
                return;
              }
              // 清除画布：只清内容，保留 fileHandle（保持原有行为）
              setAppState({ ...appState, openCleanConfirm: false });
            }}
          >
            {t('cleanConfirm.ok')}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
};
