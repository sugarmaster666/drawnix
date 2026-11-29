import { getNativeHostBridge } from './env';
import { blobToBase64 } from './binary';

/**
 * Electron IPC 的薄封装。
 * 只在 `getHostKind() === 'electron'` 时被调用（调用方负责判断）。
 */

const getBridge = () => {
  const bridge = getNativeHostBridge();
  if (!bridge) {
    throw new Error('Electron host bridge is not available');
  }
  return bridge;
};

/** 弹系统保存对话框写文件；返回 false 表示用户取消 */
export const saveBlobAsFile = async (blob: Blob, fileName: string): Promise<boolean> => {
  const bridge = getBridge();
  const result = await bridge.saveFile({
    fileName,
    data: await blobToBase64(blob),
  });
  return !result.canceled;
};
