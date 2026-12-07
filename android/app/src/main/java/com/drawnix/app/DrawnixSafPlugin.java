package com.drawnix.app;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.OutputStream;

/**
 * 文件保存插件（Android Storage Access Framework）。
 *
 * 为什么必须自己写原生插件：
 * Capacitor 的 Share 是分享面板（不返回落地路径、无法记住位置），
 * Filesystem 只能写固定枚举目录（公共目录在 Android 11+ 无权写入，
 * 而 getExternalFilesDir() 用户根本访问不到）。
 * 唯一能同时满足「用户选位置 + 记住位置 + 后续静默覆写 + 用户能自由管理文件」
 * 的机制就是 SAF。
 *
 * 关键点：Android 的 persistable URI 权限会跨重启保留，
 * 所以第一次让用户选文件后，把 URI 存起来，之后直接对着它覆写即可，
 * 不再需要任何 UI。
 */
@CapacitorPlugin(name = "DrawnixSaf")
public class DrawnixSafPlugin extends Plugin {

    /**
     * 存文件用的 MIME。
     *
     * ⚠️ 必须是 **Android 不认识的** 类型，不能用 octet-stream 或 +json：
     *
     * | MIME                            | 存出来的后缀      |
     * | ---                             | ---                |
     * | application/vnd.drawnix+json    | .drawnix.json      |
     * | application/octet-stream        | .bin               |
     * | application/x-drawnix           | **.drawnix** ✓     |
     *
     * 原因：`ACTION_CREATE_DOCUMENT` 用 `MimeTypeMap.getExtensionFromMimeType()`
     * 查扩展名，查得到就覆盖 `EXTRA_TITLE` 里的文件名，**查不到才原样保留**。
     * 所以这里要给它一个它不认识的类型。
     */
    private static final String DRAWNIX_MIME = "application/x-drawnix";

    /**
     * 让用户打开一个已有文件（系统「打开文件」对话框）。
     *
     * 为什么必须走原生：`<input type="file">` 在 WebView 里只给 JS 一个 File 对象，
     * **拿不到 content:// URI**，于是「打开后保存」就无法写回原文件——
     * 只能重新弹框问位置，用户看到的就是「打开一个文件再保存还弹窗」。
     *
     * SAF 能拿到 URI，配合持久授权，后续保存就能直接覆写这个文件。
     *
     * `initialUri`：上次用过的位置。传进去后系统选择器会直接停在那，
     * 不用每次都从"最近文件"翻起。
     */
    @PluginMethod
    public void pickOpenFile(PluginCall call) {
        String mimeType = call.getString("mimeType", "*/*");
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(mimeType);
        applyInitialUri(intent, call.getString("initialUri"));
        startActivityForResult(call, intent, "handlePickOpenFile");
    }

    /**
     * 把「上次的位置」塞进 Intent。
     *
     * SAF 的初始位置只认**文档 URI**；如果拿到的是单个文件的 URI
     * （`content://.../document/...`），需要先取它的父目录，
     * 否则系统会忽略这个提示、退回到默认位置。
     */
    private void applyInitialUri(Intent intent, String initialUri) {
        if (initialUri == null || initialUri.isEmpty()) {
            return;
        }
        try {
            Uri uri = Uri.parse(initialUri);
            Uri target = uri;

            /*
             * ⚠️ tree URI 和 document URI 要区别对待。
             *
             * - **tree URI**（`.../tree/...`）：它本身就是**文件夹**，
             *   直接交给 EXTRA_INITIAL_URI 即可。
             *   以前不区分、一律去查 `parent` 列，结果把文件夹替换成了
             *   它的上一层甚至更外面，选择器于是从根目录开始
             *   （用户报的「没有默认上次位置」就是这个）。
             *
             * - **document URI**：它指向单个文件，而选择器只接受文件夹，
             *   所以要往上找一级 `parent`。
             */
            boolean isTreeUri = android.provider.DocumentsContract.isTreeUri(uri);
            if (isTreeUri) {
                /*
                 * tree URI 要转成「该树根目录的 document URI」再传。
                 *
                 * `EXTRA_INITIAL_URI` 接受两种形式，但部分 DocumentsUI
                 * 只认 document URI；直接传 `.../tree/...` 会被忽略、
                 * 退回根目录（一加 ColorOS 实测如此）。
                 */
                try {
                    String docId = android.provider.DocumentsContract.getTreeDocumentId(uri);
                    target = android.provider.DocumentsContract.buildDocumentUriUsingTree(uri, docId);
                } catch (Exception ignored) {
                    // 转不了就用原 tree URI 兜底
                    target = uri;
                }
            } else if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
                try (
                    android.database.Cursor cursor = getContext()
                        .getContentResolver()
                        .query(uri, null, null, null, null)
                ) {
                    if (cursor != null && cursor.moveToFirst()) {
                        // "parent" 是 DocumentsContract 的列名常量，但它不是 public API，
                        // 各版本 SDK 未必导出，所以直接用字面量。
                        int idx = cursor.getColumnIndex("parent");
                        if (idx >= 0) {
                            String parent = cursor.getString(idx);
                            if (parent != null && !parent.isEmpty()) {
                                target = Uri.parse(parent);
                            }
                        }
                    }
                }
            }
            intent.putExtra(android.provider.DocumentsContract.EXTRA_INITIAL_URI, target);
        } catch (Exception ignored) {
            // 拿不到初始位置不影响打开文件，系统会退回默认位置
        }
    }

    @ActivityCallback
    private void handlePickOpenFile(PluginCall call, androidx.activity.result.ActivityResult result) {
        if (call == null) {
            return;
        }
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            JSObject ret = new JSObject();
            ret.put("canceled", true);
            call.resolve(ret);
            return;
        }
        Uri uri = result.getData().getData();
        if (uri == null) {
            call.reject("没有拿到文件位置");
            return;
        }
        // 申请持久读写权限，让「打开后保存」能写回原文件、且重启后仍有效
        try {
            getContext()
                .getContentResolver()
                .takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        } catch (SecurityException ignored) {
            // 有些 provider 只给临时授权，本次可用即可
        }

        try {
            byte[] bytes = readAllBytes(uri);
            JSObject ret = new JSObject();
            ret.put("canceled", false);
            ret.put("uri", uri.toString());
            ret.put("name", queryDisplayName(uri));
            ret.put("data", Base64.encodeToString(bytes, Base64.NO_WRAP));
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("读取失败: " + e.getMessage(), e);
        }
    }

    private byte[] readAllBytes(Uri uri) throws Exception {
        try (
            java.io.InputStream in = getContext().getContentResolver().openInputStream(uri);
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream()
        ) {
            if (in == null) {
                throw new Exception("无法打开输入流");
            }
            byte[] buffer = new byte[8192];
            int len;
            while ((len = in.read(buffer)) != -1) {
                out.write(buffer, 0, len);
            }
            return out.toByteArray();
        }
    }

    /**
     * 让用户选一个**文件夹**作为保存位置。
     *
     * 为什么是文件夹而不是文件：用户要的三件事彼此冲突，
     * 只有「选文件夹」能同时满足：
     *
     * | 诉求 | 创建文档 | 打开文档 | **选文件夹** |
     * | --- | --- | --- | --- |
     * | 能新建文件 | ✓ | ✗ | ✓ |
     * | 能看见已有文件（不撞名） | ✗ | ✓ | ✓（我们在应用内列） |
     * | 重名可覆盖、不偷偷加 _1 | ✗ | ✓ | ✓（我们决定） |
     *
     * 选完文件夹后，文件名由我们控制，在应用内检测重名并询问用户，
     * 完全不依赖各 ROM 的 DocumentsUI 行为差异。
     */
    @PluginMethod
    public void pickSaveDirectory(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION
                | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
        );
        /*
         * `ACTION_OPEN_DOCUMENT_TREE` 的初始位置要额外加一个 flag 才被采纳：
         * `FLAG_GRANT_PREFIX_URI_PERMISSION` 让授权覆盖整个子树，
         * 配合 EXTRA_INITIAL_URI 才能稳定定位到目标文件夹。
         *
         * 不加的话，部分 ROM（实测一加 ColorOS）会忽略初始位置、从根目录开始，
         * 而旧版「分享面板」本来就没有定位概念，所以那时看起来是"正常"的。
         */
        intent.addFlags(Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
        applyInitialUri(intent, call.getString("initialUri"));
        startActivityForResult(call, intent, "handlePickSaveDirectory");
    }

    @ActivityCallback
    private void handlePickSaveDirectory(PluginCall call, androidx.activity.result.ActivityResult result) {
        if (call == null) {
            return;
        }
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            JSObject ret = new JSObject();
            ret.put("canceled", true);
            call.resolve(ret);
            return;
        }
        Uri treeUri = result.getData().getData();
        if (treeUri == null) {
            call.reject("没有拿到文件夹");
            return;
        }
        // 文件夹的持久授权：之后可以在里面自由增删
        try {
            getContext()
                .getContentResolver()
                .takePersistableUriPermission(treeUri, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        } catch (SecurityException ignored) {
            // 少数 provider 不支持持久授权；本次仍可用
        }
        JSObject ret = new JSObject();
        ret.put("canceled", false);
        ret.put("uri", treeUri.toString());
        ret.put("name", queryDisplayName(treeUri));
        call.resolve(ret);
    }

    /**
     * 在指定文件夹里创建或覆盖一个文件。
     *
     * `overwrite` 为 true 时会先删掉同名文件（如果存在）再建，
     * 从而避免系统自动加 `_1` —— 重名该不该覆盖由应用内询问用户决定，
     * 系统不该替我们做这个决定。
     */
    @PluginMethod
    public void writeFileInDirectory(PluginCall call) {
        String treeUriString = call.getString("treeUri");
        String fileName = call.getString("fileName");
        String dataBase64 = call.getString("data");
        boolean overwrite = Boolean.TRUE.equals(call.getBoolean("overwrite", Boolean.FALSE));

        if (treeUriString == null || fileName == null || dataBase64 == null) {
            call.reject("缺少 treeUri / fileName / data");
            return;
        }

        try {
            Uri treeUri = Uri.parse(treeUriString);
            String treeDocId = android.provider.DocumentsContract.getTreeDocumentId(treeUri);
            Uri dirUri = android.provider.DocumentsContract.buildDocumentUriUsingTree(
                treeUri,
                treeDocId
            );

            // 先看看同名文件是否已存在
            String existingDocId = findChild(treeUri, treeDocId, fileName);
            if (existingDocId != null) {
                if (!overwrite) {
                    JSObject ret = new JSObject();
                    ret.put("exists", true);
                    ret.put("name", fileName);
                    call.resolve(ret);
                    return;
                }
                // 覆盖：先删旧的，再建新的（避免 _1）
                try {
                    android.provider.DocumentsContract.deleteDocument(
                        getContext().getContentResolver(),
                        android.provider.DocumentsContract.buildDocumentUriUsingTree(
                            treeUri,
                            existingDocId
                        )
                    );
                } catch (Exception ignored) {
                    // 删不掉就退化为「直接写原文件」
                    Uri target = android.provider.DocumentsContract.buildDocumentUriUsingTree(
                        treeUri,
                        existingDocId
                    );
                    writeBytes(target, dataBase64);
                    JSObject ret = new JSObject();
                    ret.put("exists", false);
                    ret.put("uri", target.toString());
                    ret.put("name", queryDisplayName(target));
                    call.resolve(ret);
                    return;
                }
            }

            Uri created = android.provider.DocumentsContract.createDocument(
                getContext().getContentResolver(),
                dirUri,
                DRAWNIX_MIME,
                fileName
            );
            if (created == null) {
                call.reject("创建文件失败");
                return;
            }
            writeBytes(created, dataBase64);

            JSObject ret = new JSObject();
            ret.put("exists", false);
            ret.put("uri", created.toString());
            ret.put("name", queryDisplayName(created));
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("写入失败: " + e.getMessage(), e);
        }
    }

    /** 在文件夹里按显示名找子文档，返回其 documentId */
    private String findChild(Uri treeUri, String treeDocId, String fileName) {
        Uri childrenUri = android.provider.DocumentsContract.buildChildDocumentsUriUsingTree(
            treeUri,
            treeDocId
        );
        try (
            android.database.Cursor cursor = getContext()
                .getContentResolver()
                .query(
                    childrenUri,
                    new String[] {
                        android.provider.DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                        android.provider.DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                    },
                    null,
                    null,
                    null
                )
        ) {
            if (cursor != null) {
                while (cursor.moveToNext()) {
                    String name = cursor.getString(1);
                    if (fileName.equals(name)) {
                        return cursor.getString(0);
                    }
                }
            }
        } catch (Exception ignored) {
            // 查不到就当不存在
        }
        return null;
    }

    /** 把 base64 写进某个文档 URI */
    private void writeBytes(Uri uri, String dataBase64) throws Exception {
        byte[] bytes = android.util.Base64.decode(dataBase64, android.util.Base64.DEFAULT);
        try (
            java.io.OutputStream out = getContext().getContentResolver().openOutputStream(uri, "wt")
        ) {
            if (out == null) {
                throw new Exception("无法打开输出流");
            }
            out.write(bytes);
            out.flush();
        }
    }

    /**
     * 让用户选一个保存位置（旧接口，保留以兼容）。
     * 返回 content:// URI —— 这个 URI 带持久权限，可以留到下次用。
     */
    @PluginMethod
    public void pickSaveFile(PluginCall call) {
        String fileName = call.getString("fileName", "drawnix.drawnix");
        String mimeType = call.getString("mimeType", DRAWNIX_MIME);
        String initialUri = call.getString("initialUri");

        /*
         * 用「打开文档」而不是「创建文档」。
         *
         * 用户的两个明确诉求决定了这个选择：
         *   1. 「选保存位置时看不到其他文件，不知道会不会撞名」
         *      —— ACTION_CREATE_DOCUMENT 只给一个"新建文件"输入框，不列目录内容
         *   2. 「重名时系统偷偷加 _1，我宁愿它提示覆盖」
         *      —— 同样的原因：创建模式下系统只能改名，无法覆盖
         *
         * ACTION_OPEN_DOCUMENT 会把目录里的文件都列出来（诉求 1），
         * 选中已存在的文件即覆写它（诉求 2）；要新建时用系统的
         * "新建文件"入口（DocumentsUI 里有这个按钮）。
         *
         * 拿到的是同一个 content:// URI，带持久授权，后续逻辑不变。
         */
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        // 只显示本应用能处理的文件类型，避免把图片视频都列出来
        String[] extraMimeTypes = new String[] { mimeType, "application/octet-stream", "application/json" };
        intent.putExtra(Intent.EXTRA_MIME_TYPES, extraMimeTypes);
        // 建议文件名（部分 DocumentsUI 在"新建文件"时会用它预填）
        intent.putExtra(Intent.EXTRA_TITLE, fileName);
        applyInitialUri(intent, initialUri);

        startActivityForResult(call, intent, "handlePickSaveFile");
    }

    @ActivityCallback
    private void handlePickSaveFile(PluginCall call, androidx.activity.result.ActivityResult result) {
        if (call == null) {
            return;
        }
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            // 用户取消：明确回传 canceled，让 JS 侧区分「取消」和「失败」
            JSObject ret = new JSObject();
            ret.put("canceled", true);
            call.resolve(ret);
            return;
        }
        Uri uri = result.getData().getData();
        if (uri == null) {
            call.reject("没有拿到保存位置");
            return;
        }
        // 申请持久权限，这样 App 重启后仍能直接覆写同一文件
        try {
            getContext()
                .getContentResolver()
                .takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        } catch (SecurityException ignored) {
            // 某些机型/某些 provider 不支持持久授权；此时仍本次可用，
            // 只是下次需要重新选。不当作致命错误。
        }

        /*
         * 是否把文件名校正成期望值。
         *
         * 只有「新建文件」场景才需要：那时系统的建议名可能被 MIME 改坏
         * （`.bin` / `.drawnix.json`），改名能救回来。
         *
         * 若是「用户从列表里挑了已有文件」，**绝不能改它的名字**——
         * 用户明确选了那个文件，改名字等于动了别的东西。
         * 由 JS 侧传 `renameToDesired` 决定（打开模式传 false）。
         */
        boolean renameToDesired = call.getBoolean("renameToDesired", false);
        String desiredName = call.getString("fileName", "drawnix.drawnix");
        String actualName = queryDisplayName(uri);
        String finalUri = uri.toString();
        if (renameToDesired && (actualName == null || !actualName.equals(desiredName))) {
            Uri renamed = renameDocument(uri, desiredName);
            if (renamed != null) {
                // rename 可能返回新 URI，后续覆写要用它
                finalUri = renamed.toString();
                String name = queryDisplayName(renamed);
                if (name != null && !name.isEmpty()) {
                    actualName = name;
                }
            }
        }

        JSObject ret = new JSObject();
        ret.put("canceled", false);
        ret.put("uri", finalUri);
        ret.put("name", actualName != null ? actualName : desiredName);
        call.resolve(ret);
    }

    /**
     * 把 SAF 文档改名为指定名字，返回改名后的 URI（可能为 null 表示不支持）。
     *
     * 为什么要这么做：`ACTION_CREATE_DOCUMENT` 的 `EXTRA_TITLE` 只是"建议名"，
     * 很多 provider（含原生 DocumentsUI）会按 MIME 类型追加/替换扩展名，
     * 于是用户存出来是 `xxx.bin` 或 `xxx.drawnix.json`。
     * 换 MIME 只能换一种错误后缀，治不了根。
     *
     * `DocumentsContract.renameDocument()` 能改真实文件名；
     * 改名后可能返回新 URI，调用方必须采用返回值，否则后续覆写会失败。
     */
    private Uri renameDocument(Uri uri, String desiredName) {
        // 仅 content:// 的文档 URI 支持 rename
        if (!"content".equals(uri.getScheme())) {
            return null;
        }
        try {
            return android.provider.DocumentsContract.renameDocument(
                getContext().getContentResolver(),
                uri,
                desiredName
            );
        } catch (Exception ignored) {
            // 部分 provider 不支持 rename，或名字冲突；保持原名，不阻断保存
            return null;
        }
    }

    /**
     * 静默写文件到之前选定的 URI（覆盖原内容）。
     * 全程无 UI —— 这是「保存」该有的行为。
     */
    @PluginMethod
    public void writeToUri(PluginCall call) {
        String uriString = call.getString("uri");
        String dataBase64 = call.getString("data");
        if (uriString == null || dataBase64 == null) {
            call.reject("缺少 uri 或 data");
            return;
        }
        Uri uri = Uri.parse(uriString);
        try {
            byte[] bytes = Base64.decode(dataBase64, Base64.DEFAULT);
            ContentResolver resolver = getContext().getContentResolver();
            // "wt" = write + truncate：必须截断，否则新内容比旧的短时会留下尾部垃圾
            try (OutputStream out = resolver.openOutputStream(uri, "wt")) {
                if (out == null) {
                    call.reject("无法打开输出流，可能授权已失效");
                    return;
                }
                out.write(bytes);
                out.flush();
            }
            JSObject ret = new JSObject();
            ret.put("success", true);
            ret.put("name", queryDisplayName(uri));
            call.resolve(ret);
        } catch (SecurityException e) {
            // 授权失效（文件被删/被移动/权限被回收）时，明确告诉 JS 侧，
            // 让它可以退回「重新选位置」
            call.reject("PERMISSION_LOST", e);
        } catch (Exception e) {
            call.reject("写入失败: " + e.getMessage(), e);
        }
    }

    /**
     * 确保已有文档的文件名是期望的名字（用户已记住上次位置时用）。
     *
     * 为什么需要单独一个方法：一旦记住过 URI，「保存」就直接覆写那个 URI、
     * 根本不会再弹 `pickSaveFile`，也就走不到创建后的改名逻辑。
     * 而那个 URI 可能是**旧版本存坏的**（`.bin` / `.drawnix.json`），
     * 于是每次覆写都在继续用错误名字。
     *
     * 这里在覆写前把名字校正一次（已经对就不动，避免每次保存都 rename）。
     */
    @PluginMethod
    public void ensureFileName(PluginCall call) {
        String uriString = call.getString("uri");
        String desiredName = call.getString("fileName", "drawnix.drawnix");
        JSObject ret = new JSObject();
        if (uriString == null) {
            ret.put("ok", false);
            call.resolve(ret);
            return;
        }
        Uri uri = Uri.parse(uriString);
        String current = queryDisplayName(uri);
        if (current != null && current.equals(desiredName)) {
            // 名字已经对，什么都不做（避免每次保存都触发一次 rename）
            ret.put("ok", true);
            ret.put("uri", uriString);
            ret.put("name", current);
            ret.put("renamed", false);
            call.resolve(ret);
            return;
        }
        Uri renamed = renameDocument(uri, desiredName);
        if (renamed != null) {
            ret.put("ok", true);
            ret.put("uri", renamed.toString());
            ret.put("name", queryDisplayName(renamed));
            ret.put("renamed", true);
        } else {
            // 不支持 rename：保持原样，不阻断保存
            ret.put("ok", true);
            ret.put("uri", uriString);
            ret.put("name", current);
            ret.put("renamed", false);
        }
        call.resolve(ret);
    }

    /** 检查之前记下的 URI 是否还能写（用户可能把文件删了或移动了） */
    @PluginMethod
    public void canWrite(PluginCall call) {
        String uriString = call.getString("uri");
        JSObject ret = new JSObject();
        if (uriString == null) {
            ret.put("ok", false);
            call.resolve(ret);
            return;
        }
        try {
            Uri uri = Uri.parse(uriString);
            // 能打开输出流说明授权还有效
            try (OutputStream out = getContext().getContentResolver().openOutputStream(uri, "wt")) {
                ret.put("ok", out != null);
            }
        } catch (Exception e) {
            ret.put("ok", false);
        }
        call.resolve(ret);
    }

    private String queryDisplayName(Uri uri) {
        try (android.database.Cursor cursor = getContext().getContentResolver().query(uri, null, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) {
                    return cursor.getString(idx);
                }
            }
        } catch (Exception ignored) {
            // 拿不到名字不影响保存
        }
        return uri.getLastPathSegment();
    }
}
