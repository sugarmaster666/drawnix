# 常见改动指引

> 面向"我想改 X，从哪下手"。每条给出**改动位置 + 注意事项 + 怎么验证**。

## 加一个画布工具

例：加一个"便签"工具。

1. `packages/drawnix/src/plugins/` 新建 `with-note.ts`，导出 `(board) => board`
2. 在 `drawnix.tsx` 的 `plugins` 数组注册
3. 在 `components/toolbar/creation-toolbar.tsx` 的 `BUTTONS` 数组加入口
4. 图标加在 `components/icons.tsx`（用 `createIcon` 包裹 `<svg>`）
5. 文案：`i18n/types.ts` + 五个 `translations/*.ts`
6. 验证：`npm run start` 手测 + `node scripts/mobile-verify.js` 确保没破坏移动端

**注意**：工具切换涉及 `BoardCreationMode`（`drawing` / `dnd`），
参考 `creation-toolbar.tsx` 现有按钮的 `onPointerUp` 写法。

## 改移动端交互

**几乎所有移动端样式都在** `packages/drawnix/src/styles/index.scss` 的
`@include isMobile { }` 块里。这个 mixin 定义在 `styles/variables.scss`：

```scss
@mixin isMobile() {
  @at-root .drawnix--mobile#{&} { @content; }
}
```

`.drawnix--mobile` 类由 `drawnix.tsx` 用 MobileDetect 判断 UA 后加上。

新增移动端专属组件时，参考 `components/toolbar/mind-node-shortcuts.tsx`：
- 用 `appState.isMobile` 判断是否渲染
- **固定位置的浮层用 CSS `absolute`**（这一条已经改过：早期用 floating-ui 跟随节点，
  用户反馈"每次都找不到"且有遮挡，现已改成固定右下角，理由见 `DECISIONS.md` 第三节）
- 跟随选中元素的浮层才用 `@floating-ui/react`，参考 `popup-toolbar/`
- 触控目标 ≥ 44px，且 radio 型按钮要约束 `label.tool-icon` 而非内层 input
- 要避让输入法时，用 CSS 变量 `--dx-keyboard-overlap`（键盘遮挡高度）而不是自己算

验证：`node scripts/mobile-verify.js`

## 改移动端节点拖拽（长按改层级）

改 `packages/drawnix/src/plugins/with-mobile-touch-dnd.ts`，只包装 board 回调，
**不要改 `node_modules/@plait/mind` 的 `withNodeDnd`**。

三件事必须同时成立，缺一个就退化成"拖不动"或"留下幽灵节点"：

| 要点 | 漏掉会怎样 |
| --- | --- |
| 长按 300ms 后才抢手势 | 一按就抢 → 手指落在任何节点上都无法平移画布 |
| `candidate` 期间**不转发** `pointerMove` | plait 见到 5px 移动就画 ghost，而它的收尾代码等不到 → 幽灵节点永久残留 |
| `pointercancel` 时替 plait 调一次 `globalPointerUp` | 它的 DnD 状态只在 `globalPointerUp` 里清 → 下一次手势拿着旧节点凭空画 ghost |

落点判定全部复用 plait，**不要自己算**。注意它有中心盲区
（`directionDetector` 用严格不等式，节点正中心落在所有方向之外 → 松手是 no-op）。

验证：`node scripts/mobile-touch-dnd-verify.js`（23 项）
写测试时**必须用 CDP `Input.dispatchTouchEvent`**，`page.mouse` 的 `pointerType`
是 `mouse`，走不到这条路径（实测结构不变）。

## 移动端避让输入法

三处要一起改，漏一处就有地方被键盘盖住：

| 要避让的东西 | 改哪 |
| --- | --- |
| 底部工具栏 | `styles/index.scss` 的 `.drawnix--keyboard-open .app-toolbar` |
| 右下角浮动按钮 | 自己组件里的 `bottom`，叠加 `var(--dx-keyboard-overlap)` |
| 编辑中的节点本身 | `components/mobile-keyboard-viewport.tsx`（平移 viewport） |

判断"键盘是否弹出"用 `useKeyboardOverlap()`，判断"是否在编辑文本"用 `useTextEditing()`。
**不要用 `PlaitBoard.hasBeenTextEditing(board)` 做渲染条件**——它不触发重渲染，
组件会永远停在旧值（详见 `DECISIONS.md` 第四节）。

验证：`node scripts/mobile-keyboard-layout-verify.js`

## 改另存为的文件名

**默认文件名**取思维导图的根节点文字，不再是时间戳。

- 取值：`data/json.ts` 的 `getRootNodeName(board)`（递归读 `data.topic` 的纯文本；
  画布上没有思维导图时退回其他带文字的元素，最后才退回时间戳）
- 清洗：`sanitizeFileBaseName()`（替换 `\ / : * ? " < > |`、压缩空白、截断 60 字）
- 落点：`saveAsJSON` / `saveJSON` 的默认 `name` 参数；
  **导出图片**（`utils/image.ts` 的 `getExportBaseName`）也用同一套，
  否则导出的 PNG/SVG 还是 `drawnix-1795921896020.png`

**改名交互**：只有 Capacitor 宿主会先弹 `components/save-as-dialog`。
桌面端和浏览器有系统级保存对话框可以改名，**不应该**多这一层——加之前先想清楚宿主差异。

**为什么 Android 不能沿用系统改名**：`Share.share()` 只接受 `title/url/text`，
无法指定落盘文件名，必须在写缓存目录时就定死。

验证：`node scripts/mobile-save-as-verify.js`
`node scripts/desktop-save-name-verify.js`（断言主进程真正传给 dialog 的 `defaultPath`）

## 改文件打开/保存

**只改** `packages/drawnix/src/platform/file-system.ts`。
`data/json.ts` 的对外接口（`saveJSON` / `loadFromJSON` / `saveAsJSON`）是稳定的，
不要动签名。

如果要支持新的文件类型，改 `constants.ts` 里的 `MIME_TYPES`。

### 保存反馈：三个入口共用一条路径

保存有**三个**入口，各自的收尾逻辑都收敛在 `data/save-feedback.ts`：

| 入口 | 位置 |
| --- | --- |
| 应用菜单「保存」/「另存为」 | `components/toolbar/app-toolbar/app-menu-items.tsx` |
| `Ctrl+S` / `Cmd+S` | `plugins/with-hotkey.ts`（`mod+s`） |
| `Ctrl+Shift+S`（另存为） | `plugins/with-hotkey.ts`（`mod+shift+s`） |

**新增保存入口时不要自己写 toast**，调 `saveWithFeedback` / `saveAsWithFeedback`。
它们已经处理了三种语义：成功 →「已保存」+ 文件名；取消 → 静默；异常 →「保存失败」。

**⚠️ 不能只看 `fileHandle` 判断成功与否**：用户取消时我们**故意保留旧句柄**
（否则「保存」会降级成「另存为」），所以 `fileSave` 额外返回 `canceled`。
拿句柄当成功判据，就会对着一次取消说「已保存」。

### 桌面端保存对话框的默认目录

`apps/desktop/main.js` 的 `drawnix:save-file` 会读 `userData/save-location.json`
里记的上次目录；写了新位置就在**落盘成功之后**更新它。
不要在渲染进程里另记一份 —— `file://` 下 localStorage 随时会被清。

验证：`node scripts/desktop-save-feedback-verify.js`（11 项）
`node scripts/web-save-feedback-verify.js`（12 项，浏览器宿主）
`node scripts/desktop-smoke.js`（会真实写文件并读回校验）

## 改画布上的键盘交互

**优先写成插件**（`plugins/` 下导出 `(board) => board`，在 `drawnix.tsx` 注册），
不要改 `node_modules`。

典型例子：`plugins/with-enter-edit-with-space.ts` —— 选中节点后按空格进编辑，
并把光标收到文字末尾。它包装 `board.keyDown`，**只在命中目标时吃掉事件**，
其余情况必须把事件交回原来的 `keyDown`。

三个容易踩的点：

| 坑 | 说明 |
| --- | --- |
| 空格已经被占用了 | core 的 `withHandPointer` 把它当「临时抓手」并 `preventDefault()`。没有可编辑目标时必须让它继续工作 |
| 「全选」是 `edit()` 的默认行为 | plait 用 `Transforms.select(editor, [0])`，单行段落里等于整段全选。要"追加"就得在 `edit()` 之后立刻改写选区 |
| 触屏上 `edit()` 是异步设选区 | 内部 `setTimeout`，会把你的选区盖回全选。要补一次 `setTimeout(..., 0)` |

**不要用 `getFirstTextManage()` 试探有没有文本**：它找不到会 `console.warn`，
而「选中的是图片」是正常情况。用 `getTextManages(element)[0]`。

验证：`node scripts/desktop-space-edit-verify.js`（10 项，含"空格仍是临时抓手"的回归线）

## 改画布光标

光标来自两处，**改之前先确认是哪一处生效**：

| 来源 | 位置 | 说明 |
| --- | --- | --- |
| 我们自己的 | `packages/drawnix/src/styles/index.scss` 的 `.plait-board-container.pointer-*` | 橡皮擦、画笔在这里 |
| plait 的兜底 | `node_modules/@plait/draw/styles/styles.scss` | `:not(.pointer-text):not(.pointer-selection):not(.pointer-hand)` → `cursor: crosshair` |

**只加自己那条不够时，要加 `!important`**：两条选择器权重接近，
而 plait 的样式块在不同构建顺序下可能排到后面（`pointer-eraser` 那条就是这么处理的）。

**系统 `crosshair` 在白底上几乎看不见**（以白色为主、只有细黑边）。
要"看得见"就用自定义 SVG 光标，并且**自带白色描边打底**，否则深色主题下又会消失。

验证：`node scripts/desktop-pen-cursor-verify.js`（9 项）
⚠️ **截图抓不到 CSS 光标**（光标不进页面像素），必须读 `getComputedStyle().cursor`。

## 改导出图片

`utils/image.ts` 的 `saveAsSvg` / `saveAsPng` → `platform/download.ts` 的 `download()`。

失败时要有用户可见提示（`reportExportFailure` 已实现），不要静默吞掉——
原生壳里 IO 真的会失败（权限、磁盘、用户取消）。

### ⚠️ 导出时文字样式必须手动内联

`toImage` / `toSvgData` 是**克隆真实 DOM 再序列化**，克隆体离开样式表，
只剩「元素自带的内联样式」+ `inlineStyleClassNames` 里补的那部分。

`.plait-text-container` 的字号/行高/min-height 全写在
`react-text/styles/index.scss` 的类选择器里，**不补就会退化成
`16px` + `line-height: normal`**，行盒被 strut 撑高、基线随之下移，
于是「软件里显示正常，导出的图片文字整体下偏」。实测子节点下偏 2.13 用户单位。

所以 `utils/common.ts` 的 `EXPORT_STYLE_OPTIONS` 必须同时给 PNG 和 SVG 用，
`styleNames` 要覆盖 `font-size / font-family / line-height / min-height / color / text-align`。
新增依赖类选择器的文字样式时，记得同步加进 `TEXT_CONTAINER_STYLE_NAMES`。

验证：`node scripts/desktop-export-smoke.js`（会检查 PNG magic number）
`node scripts/desktop-export-align-verify.js`（像素级比对软件内 vs 导出的文字竖直位置）

## 加语言

1. `i18n/translations/` 新建 `<locale>.ts`，实现 `Translations` 接口全部字段
2. `i18n/translations/index.ts` 导出
3. `i18n/types.ts` 的 `Language` 类型加成员（**注意：`Language` 定义在这里，
   不在 `drawnix.tsx`**；`drawnix.tsx` 只是 import 它）
4. `components/toolbar/app-toolbar/language-switcher-menu.tsx` 加入口

**类型检查会强制你补全所有 key**，这是好事，不要用 `as any` 绕过。

## 新增界面文案（tooltip 等）

1. `i18n/types.ts` 的 `Translations` 接口加 key（**唯一权威定义**）
2. 五个 `translations/{zh,en,ru,ar,vi}.ts` 全部实现该 key
3. 使用处：
   - React 组件里：`const { t } = useI18n()`，传 `title={t('key')}` + `aria-label={t('key')}`
     （`aria-label` 在 `ToolButton` 里是必填 prop）
   - plait 插件里：用 `i18nInsidePlaitHook(board)`，不能用 hook

**风格约定**：现有 tooltip 把快捷键写进文案本身，如 `'手形工具 — H'`、
`'Image — Cmd+U'`。新文案应跟随这个约定。

**注意**：`i18n/index.spec.ts` 断言了 `t('general.delete')` 的具体值，
改已有 key 的文案会连带测试失败。

## 改桌面端窗口 / 菜单

`apps/desktop/main.js`。

**不要削弱**这些配置（见 `DECISIONS.md` 第八节）：
```js
contextIsolation: true, nodeIntegration: false, sandbox: true
```
外链拦截的 `setWindowOpenHandler` 和 `will-navigate` 两处都要保留。

改完重新打包：`npm run desktop:build -- win`
验证：`node scripts/desktop-smoke.js`

## 改 Android 原生部分

`android/` 是 Capacitor 生成的工程，**大部分文件会在 `npx cap sync` 时被覆盖**。

安全修改的文件：
- `android/app/src/main/AndroidManifest.xml`（权限、Activity 配置）
- `android/app/build.gradle`（签名、版本号、变体）
- `android/variables.gradle`（SDK 版本）
- `android/app/src/main/java/com/drawnix/app/MainActivity.java`

**不要手改**：`android/capacitor.settings.gradle`、`android/app/capacitor.build.gradle`
（有 "DO NOT EDIT THIS FILE" 标记，由 cap sync 生成）

改完：`npm run android:build`

## 发版

```bash
# 1. 改版本号（apps/desktop/package.json 控制桌面端产物名）
# 2. 构建
npm run build:web
npm run desktop:build -- win     # 产物自动收进 release/
npm run android:build            # 产物自动收进 release/
# 3. 完整产物在 dist/desktop/ 与 android/app/build/outputs/apk/
#    给人下载的直接看仓库根的 release/
```

**签名密钥不入库**。`android/app/drawnix-release.keystore` 已在 `.gitignore`，
本地首次构建需自行 `keytool -genkeypair` 生成（命令见 `docs/desktop-and-android.md`）。

**Windows 只产 NSIS 安装版**，不再产便携版（有硬启动缺陷，见 `DECISIONS.md` 第二节）。
不要把 `portable` 加回 `apps/desktop/electron-builder.json` 的 `win.target`。

### 打包前的准备

```powershell
# 国内网络建议先设镜像（有缓存时不会真的走网络，见 DECISIONS 第五节）
$env:ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'
$env:ELECTRON_BUILDER_BINARIES_MIRROR='https://npmmirror.com/mirrors/electron-builder-binaries/'

# 打包前必须先把 web 产物构建好（desktop:build 只做拷贝，不会自己 build）
npm run build:web
npm run desktop:build -- win
```

### 打包后怎么确认"装的是新代码"

**别只看文件时间**。真正可靠的验证是解包 asar 逐条查特征串：

```powershell
npx asar extract dist/desktop/win-unpacked/resources/app.asar .asar-check
# 然后 grep 你这次加的东西：
#   renderer 的 CSS 里有没有新选择器
#   renderer 的 JS 里有没有新 i18n key
#   main.js 里有没有新函数名
```

⚠️ PowerShell 的 `Get-Content` 默认按本地代码页（GBK）读，
**中文会变乱码导致误判"没找到"**。用：
`[System.IO.File]::ReadAllText($path, [System.Text.Encoding]::UTF8)`

最省事的还是跑端到端：`node scripts/packaged-verify.js`（10 项，
直接驱动 `dist/desktop/win-unpacked/` 里的真 exe）。

## 提交前检查清单

```bash
npm run lint                          # 必须 0 错误
npx tsc -p packages/drawnix/tsconfig.lib.json --noEmit   # 必须无输出
npm run test                          # 全仓 35 项必须全绿（drawnix 包 31 项）
```

验证脚本需要前置条件（详见 `AGENTS.md` 铁律 2）：

```bash
# A. 桌面端依赖（只做一次，根 npm install 不会装 Electron）
cd apps/desktop && npm install && cd ../..

# B. apps/desktop/renderer/ 必须先生成（npm run build:web 不会生成它）
npm run desktop:dev      # 或 npm run build:web && npm run desktop:build -- win

# C. mobile 脚本需要 :4401 静态服务
cd dist/apps/web && npx http-server -p 4401 -c-1 &
```

然后：

```bash
node scripts/desktop-smoke.js         # 9 项
node scripts/desktop-export-smoke.js  # 5 项
node scripts/desktop-save-name-verify.js # 5 项（另存为/导出默认文件名）
node scripts/desktop-save-feedback-verify.js # 11 项（保存提示 + 记住上次目录）
node scripts/mobile-verify.js         # 15–17 项（视分支而定）
node scripts/mobile-touch-dnd-verify.js # 23 项（长按拖拽改层级）
node scripts/mobile-keyboard-verify.js # 9 项
node scripts/mobile-keyboard-layout-verify.js # 13 项（键盘遮挡避让）
node scripts/mobile-save-as-verify.js # 9 项（另存为文件名）
node scripts/web-save-feedback-verify.js # 12 项（浏览器保存提示 / 取消语义）
node scripts/desktop-space-edit-verify.js # 10 项（空格进编辑，光标在末尾）
node scripts/desktop-pen-cursor-verify.js # 9 项（画笔模式光标可见）
```

`npm run format:check` **跳过**，它在 Windows 上会因 CRLF 全量报错（既有问题）。
但新增或修改过的文件应自查是否真有格式问题，方法见 `DECISIONS.md` 第七节。

## 关于"测试通过"的可信度

这些脚本能拦住**行为回归**，但有盲区，不要把它当万能保险：

| 盲区 | 说明 |
| --- | --- |
| 顶部工具栏溢出 | `.draw-toolbar` 有 `max-width` + `overflow-x`，宽度断言永远通过；按钮被挤出屏幕不会报警 |
| 44px 约定 | 脚本阈值是 40px，比约定宽松 |
| 视觉质量 | 断言的是几何位置，不判断美观 |
| 触摸手势 | 只有 `mobile-touch-dnd-verify.js` 用 CDP 发真实触摸；其它脚本点节点用的是 `page.mouse`（`pointerType=mouse`），**测不到触屏专属路径** |
| 真机手感 | 长按 300ms、容差 10px 是在桌面 Chrome 的触摸模拟里定的，真实手机的按压抖动更大，可能需要调 |

拿不准时用 `oil_ui_shoot` 之类的截图工具实际看一眼。

## 排查问题时

1. 先跑对应验证脚本，看是"功能坏了"还是"测试脚本坏了"（两者都发生过）
2. 平台相关问题先看 `platform/env.ts` 的 `getHostKind()` 返回是否正确
3. 移动端问题确认 `.drawnix--mobile` 类是否加上（UA 判断）
4. 画布相关问题用 `window.__PLAIT_BOARD_FOR_TEST__` 读数据模型
