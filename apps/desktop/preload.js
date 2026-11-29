const { contextBridge, ipcRenderer } = require('electron');

/**
 * 暴露给渲染进程的唯一通道。
 * 形状必须与 packages/drawnix/src/platform/env.ts 的 NativeBridge 一致。
 */
contextBridge.exposeInMainWorld('__DRAWNIX_HOST__', {
  kind: 'desktop',
  platform: process.platform,
  openFile: (options) => ipcRenderer.invoke('drawnix:open-file', options),
  saveFile: (options) => ipcRenderer.invoke('drawnix:save-file', options),
  openExternal: (url) => ipcRenderer.invoke('drawnix:open-external', url),
});
