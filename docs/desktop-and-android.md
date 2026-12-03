# 桌面端与 Android 端构建说明

本项目在原生 Web 应用之外，提供两个客户端外壳：

| 目标 | 技术 | 产物 |
| --- | --- | --- |
| Windows / macOS / Linux | Electron | `dist/desktop/` 下的安装包（Windows 只产 NSIS 安装版） |
| Android | Capacitor | `android/app/build/outputs/apk/release/` |

## 架构：平台适配层

业务代码不直接调用浏览器专有 API，全部收敛在 `packages/drawnix/src/platform/`：

| 文件 | 职责 |
| --- | --- |
| `env.ts` | 判定当前宿主（`web` / `electron` / `capacitor`），声明 preload 桥的类型 |
| `file-system.ts` | 打开/保存文件，按宿主分派并统一句柄语义 |
| `download.ts` | 导出下载、打开外部链接 |
| `native-files.ts` | Capacitor 的落盘实现（写缓存 + 系统分享面板） |
| `desktop-bridge.ts` | Electron IPC 薄封装 |
| `binary.ts` | base64 / Blob 互转 |

新增平台时，只需在这里加一个分支，不用改业务组件。

### 为什么不用 `<a download>`

Android WebView 不处理 `blob:` URL 的下载，`DownloadListener` 拿到的是假 URL，
结果要么 0 字节要么静默失败。所以 Android 走「写缓存目录 → 系统分享面板」，
由用户自己决定落到哪里，且不需要任何存储权限。

### 文件句柄语义

「保存」在不同宿主下行为不同，但对外接口一致：

- **浏览器**：`FileSystemFileHandle`，直接覆写原文件
- **Electron**：自定义 `NativePathHandle`（绝对路径令牌），Electron 不支持
  `showSaveFilePicker`（有已知 bug 会写出空文件），所以走 IPC + 系统对话框
- **Capacitor**：无句柄，每次都唤起系统「保存到」

用户取消保存时会保留原句柄，不会把「保存」意外降级成「另存为」。

## 常用命令

```bash
# Web
npm run build:web

# Windows 桌面端（产物在 dist/desktop，并自动收进 release/）
npm run desktop:build -- win
# 开发模式（连 vite dev server）
npm run desktop:dev

# Android
npm run android:build      # 构建 web + 同步 + 出 APK（并自动收进 release/）
npm run android:open       # 用 Android Studio 打开
```

## 产物去哪儿了

两个命令都会把最终产物**自动复制到仓库根的 `release/`**
（已被 `.gitignore` 忽略，用来把桌面端和 APK 收在一处）：

| 命令 | 完整产物 | 收进 `release/` 的 |
| --- | --- | --- |
| `npm run desktop:build -- win` | `dist/desktop/`（含 `win-unpacked/`、`.blockmap`） | 只拷 `*.exe`（排除 `__uninstaller`） |
| `npm run android:build` | `android/app/build/outputs/apk/` | 所有 `*.apk` |

**只拷本次真正产出的文件**（用构建开始时间做分界，见 `scripts/desktop.js`
的 `publishToRelease`）。所以改了版本号重新打包，旧版本的 exe 不会被一起搬进去。

> 以前这一步靠人工复制，出过「`release/` 里的 exe 还是上周的，
> 但看起来一切正常」——发给别人装的是旧版。现在脚本兜住了。

## 环境要求

- Node.js 20+
- **JDK 21**（Capacitor 7 的 Gradle 配置要求；JDK 17 会失败）
- Android SDK：platform 36 + build-tools 36.x
- 桌面端需要 Electron 二进制，国内网络建议设置镜像：

```powershell
$env:ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'
$env:ELECTRON_BUILDER_BINARIES_MIRROR='https://npmmirror.com/mirrors/electron-builder-binaries/'
```

## Android 签名

仓库**不包含**签名密钥。首次本地构建前自行生成：

```bash
keytool -genkeypair -v -keystore android/app/drawnix-release.keystore \
  -alias drawnix -keyalg RSA -keysize 2048 -validity 10000
```

默认口令写在 `android/app/build.gradle` 里仅为本地调试方便，
正式发布请用 Gradle 属性覆盖：

```bash
./gradlew assembleRelease \
  -Pdrawnix.keystore=/path/to/prod.keystore \
  -Pdrawnix.keystore.password=*** \
  -Pdrawnix.key.alias=*** \
  -Pdrawnix.key.password=***
```

`android/local.properties`（SDK 路径）和 keystore 都已在 `.gitignore` 中排除。

## 验证

```bash
# 桌面端安全边界 + IPC + 渲染冒烟（9 项）
node scripts/desktop-smoke.js

# 真实交互：画图形 -> 菜单导出 PNG -> 校验文件（5 项）
node scripts/desktop-export-smoke.js

# 移动端布局与节点快捷操作（16 项，真实 UA + 触屏模拟）
node scripts/mobile-verify.js

# 移动端输入法自动唤醒（9 项，每个场景独立页面）
node scripts/mobile-keyboard-verify.js

# 启动耗时归因
node scripts/startup-profile.js
```

四个脚本都用 Playwright 驱动真实进程/浏览器，不是 mock。

## 启动耗时：为什么不再产便携版

**结论：只用安装版。便携版有硬启动缺陷，已从打包目标中移除。**

便携版（`*-portable.exe`）是 NSIS 自解压包，每次启动都要把 345 MB 的
Electron 运行时解压到 `%TEMP%\<随机名>\` 再执行。实测：

| 版本 | 启动到窗口可见 |
| --- | --- |
| 安装版（NSIS 装到本地） | 0.5 – 1.4 s |
| 解压后的 `win-unpacked/Drawnix.exe` | 约 1.5 s |
| 便携版（自解压） | 约 6 s（其中解压本身 4.2 s） |

解压耗时随磁盘和杀软实时扫描波动，机械硬盘或开了 Defender 实时防护会更慢。
这是便携版**格式的固有代价，不是 bug**，改代码解决不了。

`apps/desktop/electron-builder.json` 的 `win.target` 现在只有 `nsis`。
**不要把 `portable` 加回去。**

如果确实需要免安装分发：把 `dist/desktop/win-unpacked/` 打成 zip，
用户手动解压一次，之后启动约 1.5 s。这是唯一不踩这个坑的免安装形式。

## 移动端适配要点

- **安全区**：`viewport` 加了 `viewport-fit=cover`，顶部/底部工具栏分别用
  `env(safe-area-inset-top/bottom)` 避开状态栏与手势条
- **触控目标**：所有工具栏按钮在移动端放大到 ≥44px（radio 型按钮外层是
  `label`，尺寸要约束 label 本身，只改内层 input 无效）
- **节点快捷操作**：选中思维导图节点后，节点上方浮出「加子节点 / 加同级节点」。
  桌面端是 Tab/Enter 快捷键，触屏没有键盘；原版节点右侧的小 + 圆点太难点。
  中心主题不显示「加同级」（与 plait 内置快捷键判断一致）
- **浮动面板避让**：快捷条用 `top` 定位、属性工具栏用 `right-start`，
  两者不重叠（有自动化断言守着这条）
- **输入法自动唤醒**：Android WebView 只在用户手势的同步栈内 focus
  可编辑元素才弹键盘。plait 的编辑流程是异步的（contenteditable 变 true
  到 DOM focus 之间约 108ms），于是光标出现了但键盘不弹，必须再点一次。
  `plugins/with-mobile-keyboard.ts` 监听 contenteditable 变化，
  一变 true 就调原生 `Keyboard.show()`（实测抢在 focus 前 4ms）。
  覆盖「双击节点」和「新增子/兄弟节点」两条路径

## 已知限制

- Windows 安装包**未做代码签名**，首次运行会有 SmartScreen 提示。
  需要的话配置 `CSC_LINK` / `CSC_KEY_PASSWORD` 后重新构建。
- Android 端的中文输入法表现仍需**真机**验证：Slate 的 contenteditable
  在 WebView 上是有名的深坑（组合输入、光标跳动），模拟器不足以确认。
- 自动更新未接入（`publish: null`）。如需更新通道，接入 `electron-updater` 并配置发布源。
