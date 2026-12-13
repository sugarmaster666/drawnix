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
  /**
   * 写成功的文件 URI。
   *
   * 必须回传：上层要把它做成 SAF 句柄（`{__drawnixHandle:'saf-uri'}`），
   * 否则下一次「保存」认不出「已经关联了文件」，会重新弹选择器。
   */
  uri?: string;
  /**
   * 同名文件已存在、且没有覆盖。
   *
   * 此时**什么都没写**，上层应询问用户是否覆盖。
   * 这样既不会静默覆盖用户数据，也不会让系统偷偷加 `_1`。
   */
  exists?: boolean;
};

const readSavedUri = () => {
  try {
    return window.localStorage.getItem(SAF_URI_KEY);
  } catch {
    return null;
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

/**
 * 清掉记住的保存位置（文件 URI + 保存文件夹）。
 *
 * 「新建画布」必须调用：只清 `appState.fileHandle` 是不够的，
 * 平台层把位置记在 localStorage 里，不清就会继续覆写上一个文件。
 */
/**
 * 清掉「当前文件」的关联，但**保留保存文件夹**。
 *
 * 「新建画布」要调它：新建后不该继续覆写上一个文件，
 * 但下次保存仍然应该默认落到上次用过的文件夹 —— 这是用户的明确要求
 * （「再新建一个画布再保存，默认位置应该还是上一次的」）。
 *
 * 两件事必须分开：
 * - `forgetUri()`     → 忘掉具体是哪个文件（否则会覆盖它）
 * - 保留 `SAVED_DIR`  → 记住文件夹（省得每次重新翻目录）
 */
export const clearCurrentFileAssociation = () => {
  forgetUri();
};

/**
 * 彻底清掉所有保存位置记忆（文件 + 文件夹）。
 *
 * 仅在「用户主动换位置」这类场景用；「新建画布」**不要**用这个，
 * 否则每次新建都要重新选文件夹。
 */
export const clearSavedSaveLocation = () => {
  forgetUri();
  forgetDirectory();
};

/**
 * 当前画布是否已经关联到一个**具体文件**。
 *
 * 注意只查「文件」不查「文件夹」：
 * - 有关联文件 → 保存时直接覆写它，不该再问名字
 * - 只记住文件夹 → 这是**新建的画布**，用户还没给它起过名字，
 *   应该弹改名窗口（文件名默认用根节点文字）
 *
 * 这两件事混淆过一次：`|| readSavedDirectory()` 会让新建的画布
 * 跳过改名窗口、直接用根节点文字静默存下去，用户没法改名字。
 */
export const hasSavedSaveLocation = () => !!readSavedUri();

/** 上次打开/保存过的位置，用于让 SAF 选择器停在同一目录 */
const LAST_LOCATION_KEY = 'drawnix_saf_last_location';

/**
 * 记住的**保存文件夹**（不是单个文件）。
 *
 * 选文件夹模式的核心：文件名由我们决定，在文件夹里自由创建或覆盖，
 * 不需要每次让用户去和系统的「创建文档」对话框较劲。
 */
const SAVED_DIR_KEY = 'drawnix_saf_save_dir';

const rememberDirectory = (uri: string) => {
  /*
   * 只接受 tree URI（`.../tree/...`）。
   *
   * 这是「选文件夹」返回的格式，也是 `ACTION_OPEN_DOCUMENT_TREE` 唯一
   * 认的初始位置格式。若把别的 URI 存进来（旧版本可能存过文件 URI），
   * 下次选择器定位不到、会从根目录开始。
   */
  if (!uri.includes('/tree/')) {
    return;
  }
  try {
    window.localStorage.setItem(SAVED_DIR_KEY, uri);
  } catch {
    // localStorage 不可用时退化为每次都问，不影响功能
  }
};

const readSavedDirectory = () => {
  try {
    return window.localStorage.getItem(SAVED_DIR_KEY);
  } catch {
    return null;
  }
};

/** 清掉记住的保存文件夹（权限失效或「新建画布」时用） */
const forgetDirectory = () => {
  try {
    window.localStorage.removeItem(SAVED_DIR_KEY);
  } catch {
    // ignore
  }
};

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

  /*
   * ⚠️ 这里**不能**加「记住过文件夹就直接静默写」的快速路径。
   *
   * 曾经加过，结果是：新建的画布第一次保存时，跳过选择位置界面、
   * 直接用根节点文字写进上次那个文件夹，用户既改不了名字也换不了位置。
   *
   * 调用关系决定了这里只会在「当前画布还没关联到具体文件」时进来：
   * - 已关联文件（打开过、或保存过一次）→ 上层走 `writeToSafHandle` 直接覆写，
   *   根本到不了这里，所以「同一画布再次保存」仍然是零 UI。
   * - 没关联文件（新建画布、或刚改过名）→ 到这里，**应该让用户确认位置**。
   *
   * 记住的文件夹只用来做选择器的初始位置（`initialUri`），不代替用户决定。
   */
  const lastDir = readSavedDirectory();

  // 让用户选一个**文件夹**作为保存位置；默认停在用过的那个，想换随时能换。
  /*
   * 为什么选文件夹而不是文件（三种系统对话框都试过，这是唯一能同时满足的）：
   *
   * | 用户诉求                    | 创建文档 | 打开文档 | 选文件夹 |
   * | ---                         | ---      | ---      | ---      |
   * | 能新建文件                  | ✓        | ✗        | ✓        |
   * | 能看到已有文件（不撞名）    | ✗        | ✓        | ✓        |
   * | 重名可覆盖、不偷偷加 _1     | ✗        | ✓        | ✓        |
   *
   * 选完文件夹后文件名完全由我们控制，重名时在应用内询问用户，
   * 不再依赖各 ROM 的 DocumentsUI 行为（一加 ColorOS 的「打开文档」就没有新建入口）。
   */
  const pickedDir = await DrawnixSaf.pickSaveDirectory({
    /*
     * 默认停在上次用过的文件夹。
     *
     * 优先用 `lastDir`（明确的文件夹 tree URI）：`LAST_LOCATION` 可能记的是
     * 某个**文件**的 URI（早期版本留下的），拿它当文件夹初始位置会让
     * 选择器定位失败、退回默认目录。
     */
    initialUri: lastDir ?? readLastLocation(),
  });
  if (pickedDir.canceled || !pickedDir.uri) {
    return { pickedNewLocation: true, fileName: baseName, canceled: true };
  }
  rememberDirectory(pickedDir.uri);
  /*
   * 不再把文件夹 URI 写进 LAST_LOCATION。
   *
   * 那个键是「打开文件」用的，存的是**文件** URI；
   * 而这里是**文件夹 tree URI**，两者语义不同、格式也不同
   * （`isTreeUri()` 能区分）。混用会让打开文件时的初始位置失效。
   * 保存文件夹自己用 `SAVED_DIR_KEY` 就够了。
   */

  const written = await writeIntoDirectory(pickedDir, baseName, data, false);
  if (written.canceled) {
    return { pickedNewLocation: true, fileName: baseName, canceled: true };
  }
  return {
    pickedNewLocation: true,
    fileName: written.fileName,
    canceled: false,
    uri: written.uri,
  };
};

/**
 * 在文件夹里写文件；重名时**不覆盖**，返回 `exists: true` 让上层询问用户。
 *
 * 覆盖是用户的决定，不该由系统偷偷加 `_1` 或静默替换。
 */
const writeIntoDirectory = async (
  dir: { uri?: string },
  baseName: string,
  data: string,
  overwrite: boolean
): Promise<{ uri: string; fileName: string; canceled: boolean; exists?: boolean }> => {
  /*
   * 先剥掉可能已有的 `.drawnix` 扩展名再拼，避免出现 `.drawnix.drawnix`。
   *
   * 调用方传进来的可能是「基名」也可能是「带扩展名的完整名」：
   * - `saveJSON` 传的是基名（它自己负责加扩展名）
   * - 「另存为」的输入框里用户可能手打了 `.drawnix`
   * 两种都归一化后再拼，文件名才稳定。
   */
  const trimmedBase = baseName.replace(/\.drawnix$/i, '');
  const fileName = `${trimmedBase}.drawnix`;
  const result = await DrawnixSaf.writeFileInDirectory({
    treeUri: dir.uri!,
    fileName,
    data,
    overwrite,
  });
  if (result.exists) {
    // 同名文件已存在且调用方没要求覆盖：交给上层询问
    return { uri: '', fileName, canceled: false, exists: true };
  }
  return {
    uri: result.uri ?? '',
    fileName: result.name ?? fileName,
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
