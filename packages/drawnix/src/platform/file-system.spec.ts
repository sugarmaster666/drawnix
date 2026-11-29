import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { fileOpen, fileSave, isNativePathHandle, type NativePathHandle } from './file-system';
import { blobToBase64, base64ToBlob } from './binary';

const makeBridge = () => ({
  kind: 'desktop' as const,
  platform: 'win32',
  openFile: vi.fn(),
  saveFile: vi.fn(),
  openExternal: vi.fn(),
});

describe('binary helpers', () => {
  it('base64 与 Blob 往返一致', async () => {
    const original = new Blob(['hello drawnix'], { type: 'text/plain' });
    const base64 = await blobToBase64(original);
    const restored = base64ToBlob(base64, 'text/plain');
    expect(await restored.text()).toBe('hello drawnix');
    expect(restored.type).toBe('text/plain');
  });
});

describe('platform/file-system', () => {
  beforeEach(() => {
    delete (window as unknown as { __DRAWNIX_HOST__?: unknown }).__DRAWNIX_HOST__;
  });

  afterEach(() => {
    delete (window as unknown as { __DRAWNIX_HOST__?: unknown }).__DRAWNIX_HOST__;
    vi.restoreAllMocks();
  });

  it('没有原生桥时判定为 web', () => {
    expect(isNativePathHandle({})).toBe(false);
  });

  it('isNativePathHandle 只认自家句柄', () => {
    const handle: NativePathHandle = {
      __drawnixHandle: 'native-path',
      filePath: 'C:\\tmp\\a.drawnix',
    };
    expect(isNativePathHandle(handle)).toBe(true);
    expect(isNativePathHandle({ filePath: 'x' })).toBe(false);
    expect(isNativePathHandle(null)).toBe(false);
  });

  it('Electron 下 saveFile 返回可直接覆写的路径句柄', async () => {
    const bridge = makeBridge();
    bridge.saveFile.mockResolvedValue({ canceled: false, filePath: 'C:\\out\\a.drawnix' });
    (window as unknown as { __DRAWNIX_HOST__: unknown }).__DRAWNIX_HOST__ = bridge;

    const result = await fileSave(new Blob(['{}'], { type: 'application/json' }), {
      name: 'a',
      extension: 'drawnix',
      description: 'Drawnix file',
    });

    expect(bridge.saveFile).toHaveBeenCalledTimes(1);
    expect(isNativePathHandle(result)).toBe(true);
    expect((result as NativePathHandle).filePath).toBe('C:\\out\\a.drawnix');
  });

  it('Electron 下用户取消时保留原句柄', async () => {
    const bridge = makeBridge();
    bridge.saveFile.mockResolvedValue({ canceled: true });
    (window as unknown as { __DRAWNIX_HOST__: unknown }).__DRAWNIX_HOST__ = bridge;

    const existing: NativePathHandle = {
      __drawnixHandle: 'native-path',
      filePath: 'C:\\out\\old.drawnix',
    };
    const result = await fileSave(new Blob(['{}']), {
      name: 'old',
      extension: 'drawnix',
      description: 'Drawnix file',
      fileHandle: existing,
    });

    // 取消不应把「保存」降级成「另存为」
    expect(result).toBe(existing);
  });

  it('已有路径时透传 filePath，避免重复弹对话框', async () => {
    const bridge = makeBridge();
    bridge.saveFile.mockResolvedValue({ canceled: false, filePath: 'C:\\out\\old.drawnix' });
    (window as unknown as { __DRAWNIX_HOST__: unknown }).__DRAWNIX_HOST__ = bridge;

    await fileSave(new Blob(['{}']), {
      name: 'old',
      extension: 'drawnix',
      description: 'Drawnix file',
      fileHandle: { __drawnixHandle: 'native-path', filePath: 'C:\\out\\old.drawnix' },
    });

    expect(bridge.saveFile.mock.calls[0][0].filePath).toBe('C:\\out\\old.drawnix');
  });

  it('Electron 下 fileOpen 保留文件名与句柄，便于保存回原文件', async () => {
    const bridge = makeBridge();
    const payload = Buffer.from('{"type":"drawnix"}').toString('base64');
    bridge.openFile.mockResolvedValue([
      {
        name: 'board.drawnix',
        mimeType: 'application/vnd.drawnix+json',
        data: payload,
        filePath: 'C:\\in\\board.drawnix',
      },
    ]);
    (window as unknown as { __DRAWNIX_HOST__: unknown }).__DRAWNIX_HOST__ = bridge;

    const file = (await fileOpen({ description: 'Drawnix files' })) as File;
    expect(file.name).toBe('board.drawnix');
    expect(await file.text()).toBe('{"type":"drawnix"}');
    expect(isNativePathHandle((file as File & { handle?: unknown }).handle)).toBe(true);
  });
});
