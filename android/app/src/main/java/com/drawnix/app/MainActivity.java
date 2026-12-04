package com.drawnix.app;

import android.os.Bundle;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    /**
     * 是否允许 chrome://inspect 调试 WebView。
     *
     * Capacitor 在 release 包里默认**关闭** WebView 调试，所以
     * chrome://inspect 里只会看到设备名、看不到可 inspect 的 WebView 页面。
     *
     * 中文输入「闪回」这类只在真机复现的问题必须能取到控制台数据，
     * 所以这里做成可控开关，而不是永久打开（永久打开会让正式包也带调试端口）：
     *
     * ```
     * adb shell setprop debug.drawnix.webview 1    # 打开（需重启 App）
     * adb shell setprop debug.drawnix.webview 0    # 关闭
     * ```
     *
     * 也支持构建期打开：`-Pdrawenix.webviewDebug=true`
     * （见 app/build.gradle 的 BuildConfig 注入）。
     */
    private boolean shouldEnableWebViewDebugging() {
        if (BuildConfig.WEBVIEW_DEBUG) {
            return true;
        }
        try {
            // 读系统属性：需要 adb 设置，普通用户改不了，适合做"临时开启调试"
            Class<?> systemProperties = Class.forName("android.os.SystemProperties");
            java.lang.reflect.Method get = systemProperties.getMethod("get", String.class);
            Object value = get.invoke(null, "debug.drawnix.webview");
            return "1".equals(value);
        } catch (Exception ignored) {
            return false;
        }
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // 自定义插件必须在 super.onCreate 之前注册，否则 Bridge 初始化后挂不上
        registerPlugin(DrawnixSafPlugin.class);
        super.onCreate(savedInstanceState);

        // 必须在 super.onCreate 之后：此时 Bridge 才建好 WebView
        if (shouldEnableWebViewDebugging()) {
            WebView.setWebContentsDebuggingEnabled(true);
        }
    }
}
