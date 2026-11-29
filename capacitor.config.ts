import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.drawnix.app',
  appName: 'Drawnix',
  webDir: 'dist/apps/web',
  android: {
    // 允许 WebView 加载本地 file 资源与 blob URL 下载兜底
    allowMixedContent: false,
  },
  server: {
    androidScheme: 'https',
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 0,
      backgroundColor: '#ffffff',
    },
    Keyboard: {
      // 画布是全屏应用：不要因为键盘把 WebView 整体顶上去，交给 CSS safe-area 处理
      resize: 'none',
    },
  },
};

export default config;
