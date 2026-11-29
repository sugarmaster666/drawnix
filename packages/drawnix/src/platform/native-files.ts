/**
 * Capacitor（Android / iOS）原生文件落盘。
 *
 * 为什么不能沿用 `<a download>`：
 * Android WebView 不处理 blob: URL 的下载（DownloadListener 拿到的是假 URL），
 * 结果要么 0 字节要么静默失败。所以统一改为：
 *   写应用缓存目录 -> 交给系统「分享/保存到…」面板
 *
 * 注：Directory.Cache 不需要任何存储权限；用户通过分享面板自己决定落到哪里。
 */
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { blobToBase64 } from './binary';

const sanitizeFileName = (fileName: string) =>
  fileName.replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) || 'drawnix';

/**
 * 把 Blob 写到缓存目录并唤起系统分享面板。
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
