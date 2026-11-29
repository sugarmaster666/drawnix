const { app, BrowserWindow, dialog, ipcMain, shell, Menu } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');

const isDev = process.env.NODE_ENV === 'development';
const DEV_URL = process.env.DRAWNIX_DEV_URL || 'http://localhost:7200';

/** 渲染进程允许加载的页面；任何其他导航一律交给系统浏览器 */
const RENDERER_ENTRY = path.join(__dirname, 'renderer', 'index.html');

let mainWindow = null;

const MIME_BY_EXTENSION = {
  '.drawnix': 'application/vnd.drawnix+json',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
};

const guessMimeType = (fileName) => {
  const ext = path.extname(fileName).toLowerCase();
  return MIME_BY_EXTENSION[ext] || 'application/octet-stream';
};

const isExternalUrl = (url) => {
  if (!/^https?:/i.test(url)) return false;
  if (isDev && url.startsWith(DEV_URL)) return false;
  return true;
};

function attachNavigationGuards(window) {
  // target="_blank" / window.open 一律外抛，绝不在应用内开新窗口
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  // 防止渲染进程被导航走（比如用户插入的超链接被点击）
  window.webContents.on('will-navigate', (event, url) => {
    if (isExternalUrl(url)) {
      event.preventDefault();
      void shell.openExternal(url);
      return;
    }
    const current = window.webContents.getURL();
    const isSameDocument = url === current || (isDev && url.startsWith(DEV_URL));
    if (!isSameDocument) {
      event.preventDefault();
    }
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 960,
    minHeight: 600,
    title: 'Drawnix',
    backgroundColor: '#ffffff',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  attachNavigationGuards(mainWindow);

  if (isDev) {
    void mainWindow.loadURL(DEV_URL);
  } else {
    void mainWindow.loadFile(RENDERER_ENTRY);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function registerIpcHandlers() {
  ipcMain.handle('drawnix:open-file', async (_event, options = {}) => {
    const extensions = Array.isArray(options.extensions) ? options.extensions : [];
    const filters = extensions.length
      ? [
          {
            name: options.description || 'Files',
            extensions: extensions.map((e) => e.replace(/^\./, '')),
          },
        ]
      : [{ name: 'All Files', extensions: ['*'] }];

    const result = await dialog.showOpenDialog(mainWindow, {
      properties: options.multiple ? ['openFile', 'multiSelections'] : ['openFile'],
      filters,
    });

    if (result.canceled || result.filePaths.length === 0) {
      return [];
    }

    const files = await Promise.all(
      result.filePaths.map(async (filePath) => {
        const buffer = await fs.readFile(filePath);
        return {
          name: path.basename(filePath),
          // 用扩展名重新推断，避免系统对话框回传空 mimeType
          mimeType: guessMimeType(filePath),
          data: buffer.toString('base64'),
          filePath,
        };
      })
    );
    return files;
  });

  ipcMain.handle('drawnix:save-file', async (_event, options = {}) => {
    const fileName = options.fileName || 'untitled';
    let targetPath = options.filePath;

    // 已有路径 = 「保存」，直接覆写；否则弹「另存为」
    if (!targetPath) {
      const extensions = Array.isArray(options.extensions) ? options.extensions : [];
      const filters = extensions.length
        ? [
            {
              name: options.description || 'Files',
              extensions: extensions.map((e) => e.replace(/^\./, '')),
            },
          ]
        : undefined;

      const result = await dialog.showSaveDialog(mainWindow, {
        defaultPath: path.join(app.getPath('documents'), fileName),
        filters,
      });

      if (result.canceled || !result.filePath) {
        return { canceled: true };
      }
      targetPath = result.filePath;
    }

    const buffer = Buffer.from(options.data || '', 'base64');
    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    await fs.writeFile(targetPath, buffer);
    return { canceled: false, filePath: targetPath };
  });

  ipcMain.handle('drawnix:open-external', async (_event, url) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
      await shell.openExternal(url);
    }
  });
}

// 单实例：第二次启动时聚焦已有窗口
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    registerIpcHandlers();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
