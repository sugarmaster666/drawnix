import { registerPlugin } from '@capacitor/core';

/**
 * Android Storage Access Framework 插件（原生实现见
 * `android/app/src/main/java/com/drawnix/app/DrawnixSafPlugin.java`）。
 *
 * 为什么需要它：
 * 「保存」要满足三件事——用户选位置、记住位置、之后静默覆写。
 * 而 Capacitor 自带能力一个都做不到：
 * - `Share.share()` 是分享面板，不返回落地路径
 * - `Directory.External`（getExternalFilesDir）用户根本访问不到，
 *   文件连剪切/删除都做不了
 * - 公共 Documents 在 Android 11+ 无权写入
 *
 * SAF 是唯一正解：用户选一次，拿到的 `content://` URI 带**持久授权**
 * （跨 App 重启有效），之后直接对着它覆写即可。
 */

export type SafPickResult = {
  canceled: boolean;
  uri?: string;
  name?: string;
};

export type SafOpenResult = {
  canceled: boolean;
  uri?: string;
  name?: string;
  /** base64 编码的文件内容 */
  data?: string;
};

export type SafWriteResult = {
  success: boolean;
  name?: string;
};

export interface DrawnixSafPlugin {
  /**
   * 让用户选一个**文件夹**作为保存位置。
   *
   * 用 `ACTION_OPEN_DOCUMENT_TREE`：选完拿到的 tree URI 带持久授权，
   * 之后可以在里面自由创建/覆写文件，文件名完全由我们控制。
   */
  pickSaveDirectory(options?: { initialUri?: string }): Promise<{
    canceled: boolean;
    uri?: string;
    name?: string;
  }>;
  /**
   * 在指定文件夹里创建或覆盖文件。
   *
   * `overwrite=false` 且同名文件已存在时**不写入**，返回 `exists: true`，
   * 由上层询问用户是否覆盖（而不是让系统偷偷加 `_1`）。
   */
  writeFileInDirectory(options: {
    treeUri: string;
    fileName: string;
    data: string;
    overwrite?: boolean;
  }): Promise<{
    exists: boolean;
    uri?: string;
    name?: string;
  }>;
  /**
   * 让用户选一个保存位置（旧接口，保留兼容）。
   */
  pickSaveFile(options: {
    fileName: string;
    mimeType?: string;
    initialUri?: string;
    renameToDesired?: boolean;
  }): Promise<SafPickResult>;
  /** 打开一个已有文件（ACTION_OPEN_DOCUMENT），返回自带持久授权的 URI */
  pickOpenFile(options?: { mimeType?: string; initialUri?: string }): Promise<SafOpenResult>;
  writeToUri(options: { uri: string; data: string }): Promise<SafWriteResult>;
  canWrite(options: { uri: string }): Promise<{ ok: boolean }>;
  /**
   * 把已有文档的文件名校正成期望值（已正确则不动）。
   *
   * 用途：记住过保存位置后，「保存」会直接覆写那个 URI、不再弹选择器，
   * 也就走不到创建后的改名逻辑。若那个 URI 是旧版本存坏的名字
   * （`.bin` / `.drawnix.json`），需要靠这个在覆写前纠正。
   */
  ensureFileName(options: { uri: string; fileName: string }): Promise<{
    ok: boolean;
    uri?: string;
    name?: string;
    renamed?: boolean;
  }>;
}

export const DrawnixSaf = registerPlugin<DrawnixSafPlugin>('DrawnixSaf');
