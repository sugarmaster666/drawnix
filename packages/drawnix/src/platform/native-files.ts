/**
 * Capacitor（Android / iOS）原生文件落盘。
 *
 * 这里有两个完全不同的动作，不要混用：
 *
 * 1. `saveFileSilently` —— **静默写文件**，不弹任何系统面板。
 *    写到 `Directory.External`（Android 上是 `getExternalFilesDir()`，
 *    即 `Android/data/<包名>/files/Drawnix/`）。
 *    这个目录**不需要任何存储权限**（Capacitor 的 checkPermissions 只对
 *    Documents / ExternalStorage 这两个公共目录有要求），
 *    所以每次保存都是瞬间完成、没有任何 UI 打断——这才是用户要的「保存」。
 *
 * 2. `saveFileToDevice` —— 走系统分享面板，让用户自己挑位置。
 *    用于「另存为 / 导出」：用户明确想把副本交出去时用。
 *
 * 为什么不用公共 Documents 目录做静默保存：
 * Android 11+ 上应用无法写入公共目录（除非申请 MANAGE_EXTERNAL_STORAGE，
 * 那是上架会被拒的高危权限，或让用户手动 SAF 授权）。
 * `getExternalFilesDir()` 是唯一「无权限 + 可见 + 可覆写」的落点。
 */
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { blobToBase64 } from './binary';

const sanitizeFileName = (fileName: string) =>
  fileName.replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) || 'drawnix';

/** 静默保存的子目录，让用户在文件管理器里好找 */
const SILENT_DIR = 'Drawnix';

export type SilentSaveResult = {
  /** 写盘路径（相对 External 根），可用于再次覆写 */
  path: string;
  /** 给用户看的可读位置 */
  displayPath: string;
};

/**
 * 静默写文件，不弹任何面板。
 *
 * 同名文件会被直接覆写——这正是「保存」该有的语义。
 */
export const saveFileSilently = async (blob: Blob, fileName: string): Promise<SilentSaveResult> => {
  const baseName = sanitizeFileName(fileName);
  const path = `${SILENT_DIR}/${baseName}`;
  const data = await blobToBase64(blob);

  await Filesystem.writeFile({
    path,
    data,
    directory: Directory.External,
    recursive: true,
  });

  return {
    path,
    // Android 上这个路径在「文件管理」里能找到，方便用户自己拷走
    displayPath: `Android/data/com.drawnix.app/files/${path}`,
  };
};

/**
 * 把 Blob 写到缓存目录并唤起系统分享面板（「另存为 / 导出」用）。
 * 返回写盘后的 uri；失败时抛出原始错误，交由调用方提示。
 */
export const saveFileToDevice = async (
  blob: Blob,
  fileName: string,
  _mimeType?: string
): Promise<string> => {
  const path = sanitizeFileName(fileName);
  const data = await blobToBase64(blob);

  const result = await Filesystem.writeFile({
    path,
    data,
    directory: Directory.Cache,
    recursive: true,
  });

  try {
    await Share.share({
      title: path,
      url: result.uri,
      dialogTitle: '保存至',
    });
  } catch (error) {
    // 用户取消分享面板不是错误，其余情况才需要冒泡
    if (!isShareCanceled(error)) {
      throw error;
    }
  }

  return result.uri;
};

const isShareCanceled = (error: unknown) => {
  const message = (error as { message?: string } | undefined)?.message ?? '';
  return /cancel/i.test(message);
};
