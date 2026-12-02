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

    private static final String JSON_MIME = "application/octet-stream";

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
            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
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
     * 让用户选一个保存位置（系统「保存文件」对话框）。
     * 返回 content:// URI —— 这个 URI 带持久权限，可以留到下次用。
     */
    @PluginMethod
    public void pickSaveFile(PluginCall call) {
        String fileName = call.getString("fileName", "drawnix.drawnix");
        String mimeType = call.getString("mimeType", JSON_MIME);

        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(mimeType);
        intent.putExtra(Intent.EXTRA_TITLE, fileName);
        // 同样停在「上次的位置」，省得每次重新找目录
        applyInitialUri(intent, call.getString("initialUri"));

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

        JSObject ret = new JSObject();
        ret.put("canceled", false);
        ret.put("uri", uri.toString());
        ret.put("name", queryDisplayName(uri));
        call.resolve(ret);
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

    /**
     * 清掉旧版本遗留在 App 私有外部目录里的文件。
     *
     * 背景：早先的实现把「保存」错误地写进了
     * `Android/data/<包名>/files/Drawnix/`。那个目录在 Android 11+ 上
     * 用户在文件管理器里**看不到**，导致文件既不能删除也不能管理。
     *
     * 现在改成 SAF（用户自选位置）了，这批残留文件就是纯垃圾。
     * App 自己删掉它们，用户不用折腾数据线或第三方文件管理器。
     *
     * 只删我们自己创建的那个子目录，不碰 getExternalFilesDir 下的其它东西。
     */
    @PluginMethod
    public void cleanLegacyFiles(PluginCall call) {
        JSObject ret = new JSObject();
        int deleted = 0;
        try {
            java.io.File legacyDir = new java.io.File(getContext().getExternalFilesDir(null), "Drawnix");
            if (legacyDir.exists() && legacyDir.isDirectory()) {
                java.io.File[] files = legacyDir.listFiles();
                if (files != null) {
                    for (java.io.File f : files) {
                        if (f.isFile() && f.delete()) {
                            deleted++;
                        }
                    }
                }
                // 目录空了就一并删掉
                java.io.File[] remaining = legacyDir.listFiles();
                if (remaining == null || remaining.length == 0) {
                    legacyDir.delete();
                }
            }
            ret.put("deleted", deleted);
            ret.put("ok", true);
        } catch (Exception e) {
            ret.put("ok", false);
            ret.put("deleted", deleted);
            ret.put("message", e.getMessage());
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
