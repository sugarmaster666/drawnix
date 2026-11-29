import { getHostKind, getNativeHostBridge } from './env';

/**
 * 统一的「下载/导出」入口。
 *
 * - Electron：走 IPC 的系统保存对话框，用户能选目录、能看见文件名
 * - Capacitor：写缓存 + 系统分享面板（WebView 不支持 blob 下载）
 * - 浏览器：`<a download>`，落到默认下载目录
 */
export async function download(blob: Blob, filename: string): Promise<void> {
  const host = getHostKind();

  if (host === 'electron') {
    const { saveBlobAsFile } = await import('./desktop-bridge');
    await saveBlobAsFile(blob, filename);
    return;
  }

  if (host === 'capacitor') {
    const { saveFileToDevice } = await import('./native-files');
    await saveFileToDevice(blob, filename, blob.type);
    return;
  }

  const anchor = document.createElement('a');
  const url = window.URL.createObjectURL(blob);
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  window.URL.revokeObjectURL(url);
  anchor.remove();
}

/** 打开外部链接：Electron 必须交给系统浏览器，否则会把应用窗口导航走 */
export async function openExternal(url: string): Promise<void> {
  if (getHostKind() === 'electron') {
    await getNativeHostBridge()!.openExternal(url);
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}
