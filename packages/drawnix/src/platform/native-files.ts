/**
 * Capacitor（Android）原生文件落盘。
 *
 * 三个动作，语义不同，**不要混用**：
 *
 * 1. `saveFileSaf` —— 「保存」。首次弹出系统的「保存文件」对话框让用户选位置，
 *    记下返回的 `content://` URI（带持久授权），**之后每次直接覆写该文件、零 UI**。
 *    这是用户明确要的行为：第一次选地址，后续静默保存到那个地址。
 *
 * 2. `saveFileToDevice` —— 「另存为 / 导出」。每次都弹分享面板让用户挑新位置。
 *
 * 3. 已废弃方案记录（别再走回头路）：
 *    - `Directory.External`（getExternalFilesDir）虽然能静默写，但落在
 *      `Android/data/<包名>/files/` —— 用户在文件管理器里**访问不到**，
 *      文件既不能剪切也不能删除，等于黑洞。
 *    - 公共 `Documents` / `ExternalStorage` 在 Android 11+ 无权写入
 *      （要 MANAGE_EXTERNAL_STORAGE，上架会被拒）。
 */
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { Capacitor } from '@capacitor/core';
import { blobToBase64, base64ToBlob } from './binary';
import { DrawnixSaf } from './drawnix-saf';

/** 宿主平台。抽成函数方便测试替换，也避免各处重复 import */
const getPlatform = () => Capacitor.getPlatform();

const sanitizeFileName = (fileName: string) =>
  fileName.replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) || 'drawnix';

/** 记住的保存位置（content:// URI）在 localStorage 的键 */
const SAF_URI_KEY = 'drawnix_saf_save_uri';
const SAF_NAME_KEY = 'drawnix_saf_save_name';

export type SafSaveResult = {
  /** 本次是否让用户新选了一次位置 */
  pickedNewLocation: boolean;
  /** 用户可见的文件名 */
  fileName: string;
  /** true 表示用户取消了选择 */
  canceled: boolean;
};

const readSavedUri = () => {
  try {
    return window.localStorage.getItem(SAF_URI_KEY);
  } catch {
    return null;
  }
};

const rememberUri = (uri: string, name: string) => {
  try {
    window.localStorage.setItem(SAF_URI_KEY, uri);
    window.localStorage.setItem(SAF_NAME_KEY, name);
  } catch {
    // localStorage 不可用不影响本次保存
  }
};

const forgetUri = () => {
  try {
    window.localStorage.removeItem(SAF_URI_KEY);
    window.localStorage.removeItem(SAF_NAME_KEY);
  } catch {
    // ignore
  }
};

/** 用户手动「另存为」时清掉记忆，下次保存会重新问位置 */
export const clearSavedSaveLocation = () => forgetUri();

/** 当前是否已经记住过保存位置（UI 可据此决定文案） */
export const hasSavedSaveLocation = () => !!readSavedUri();

/** 上次打开/保存过的位置，用于让 SAF 选择器停在同一目录 */
const LAST_LOCATION_KEY = 'drawnix_saf_last_location';

const readLastLocation = () => {
  try {
    return window.localStorage.getItem(LAST_LOCATION_KEY) ?? undefined;
  } catch {
    return undefined;
  }
};

const rememberLastLocation = (uri: string) => {
  try {
    window.localStorage.setItem(LAST_LOCATION_KEY, uri);
  } catch {
    // ignore
  }
};

/**
 * 打开一个 .drawnix 文件（SAF）。
 *
 * 返回的 handle 里带着 `content://` URI —— **这就是「保存」的目标**。
 * 所以「打开文件 → 点保存」会直接覆写原文件、完全不弹窗，
 * 这正是用户的期望。
 */
export const openDrawnixFile = async (): Promise<{
  blob: Blob;
  name: string;
  mimeType: string;
  handle: { __drawnixHandle: 'saf-uri'; uri: string; fileName: string };
} | null> => {
  // 浏览器（或非 Android）没有原生插件，交给上层走 input 分支
  if (getPlatform() !== 'android') {
    return null;
  }
  const picked = await DrawnixSaf.pickOpenFile({
    mimeType: '*/*',
    // 让选择器停在上次打开的目录，不用每次重新翻
    initialUri: readLastLocation(),
  });
  if (picked.canceled || !picked.uri || !picked.data) {
    return null;
  }
  // 记下这次的位置，供下次打开时定位
  rememberLastLocation(picked.uri);
  return {
    blob: base64ToBlob(picked.data, 'application/json'),
    name: picked.name ?? 'drawnix.drawnix',
    mimeType: 'application/json',
    handle: {
      __drawnixHandle: 'saf-uri',
      uri: picked.uri,
      fileName: picked.name ?? 'drawnix.drawnix',
    },
  };
};

/** 对已打开的 SAF 文件句柄静默覆写（「保存」用） */
export const writeToSafHandle = async (handle: { uri: string }, blob: Blob) => {
  const data = await blobToBase64(blob);
  return DrawnixSaf.writeToUri({ uri: handle.uri, data });
};

/**
 * 保存到「上次选定的位置」。
 *
 * - 没有记住的位置 → 弹系统「保存文件」对话框（只这一次）
 * - 记住过 → 直接覆写，零 UI
 * - 记住的位置失效（文件被删/移动/权限回收）→ 清掉记忆并重新弹一次
 */
export const saveFileSaf = async (
  blob: Blob,
  fileName: string,
  _mimeType?: string
): Promise<SafSaveResult> => {
  const baseName = sanitizeFileName(fileName);
  const data = await blobToBase64(blob);

  // 浏览器里没有原生插件（`DrawnixSaf` 只能在 Android 上实现）。
  // 这种情况退回分享面板，保证 web 预览不会因为缺插件而报错。
  if (getPlatform() !== 'android') {
    await saveFileToDevice(blob, baseName);
    return { pickedNewLocation: true, fileName: baseName, canceled: false };
  }

  const existingUri = readSavedUri();

  if (existingUri) {
    const usable = await DrawnixSaf.canWrite({ uri: existingUri }).catch(() => ({ ok: false }));
    if (usable.ok) {
      /*
       * 覆写前先把文件名校正一次。
       *
       * 一旦记住过 URI，「保存」就直接写它、不会再弹选择器，
       * 于是走不到「创建后改名」那段逻辑。如果这个 URI 是旧版本存坏的名字
       * （`.bin` / `.drawnix.json`），每次保存都在继续用错误名字。
       *
       * 名字已经对时原生侧不会做任何事，所以这个调用没有额外开销。
       */
      let targetUri = existingUri;
      try {
        const ensured = await DrawnixSaf.ensureFileName({
          uri: existingUri,
          fileName: `${baseName}.drawnix`,
        });
        if (ensured.uri) {
          targetUri = ensured.uri;
          if (ensured.uri !== existingUri) {
            // rename 后 URI 变了，记忆也要跟着更新，否则下次覆写旧 URI 会失败
            rememberUri(ensured.uri, ensured.name ?? baseName);
          }
        }
      } catch {
        // 校正失败不影响覆写，保持原 URI
      }

      try {
        const written = await DrawnixSaf.writeToUri({ uri: targetUri, data });
        return {
          pickedNewLocation: false,
          fileName: written.name ?? baseName,
          canceled: false,
        };
      } catch {
        // 写失败（权限真的没了）→ 退回重新选位置
        forgetUri();
      }
    } else {
      forgetUri();
    }
  }

  // 首次，或旧位置已失效：让用户选。选择器停在上次用过的目录。
  const picked = await DrawnixSaf.pickSaveFile({
    fileName: baseName,
    /*
     * ⚠️ 必须传一个 **Android 不认识的** MIME 类型。
     *
     * `ACTION_CREATE_DOCUMENT` 会按 MIME 推导扩展名，把 `EXTRA_TITLE` 里的
     * 文件名改掉。实测各 MIME 的表现：
     *
     * | 传的 MIME                        | 存出来的后缀      |
     * | ---                              | ---                |
     * | application/vnd.drawnix+json     | .drawnix.json      |
     * | application/octet-stream         | **.bin**           |
     * | application/x-drawnix（没人认识）| **保持 .drawnix**  |
     *
     * 原因：系统用 `MimeTypeMap.getExtensionFromMimeType()` 查扩展名，
     * 查得到就改（json / bin），**查不到就原样保留 `EXTRA_TITLE`**。
     * 所以「未知类型」反而是这里唯一正确的选择。
     *
     * 打开文件用的是通配类型，与这里的存文件类型无关，不影响复用。
     */
    mimeType: 'application/x-drawnix',
    initialUri: readLastLocation(),
  });
  if (picked.canceled || !picked.uri) {
    return { pickedNewLocation: true, fileName: baseName, canceled: true };
  }
  rememberUri(picked.uri, picked.name ?? baseName);
  rememberLastLocation(picked.uri);

  // 选完立刻写入内容（用户期待点「保存」后文件就已经存在）
  await DrawnixSaf.writeToUri({ uri: picked.uri, data });
  return {
    pickedNewLocation: true,
    fileName: picked.name ?? baseName,
    canceled: false,
  };
};

/**
 * 把 Blob 写到缓存目录并唤起系统分享面板（「另存为 / 导出」用）。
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
