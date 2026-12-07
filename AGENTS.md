# AGENTS.md

给 AI 编码助手的项目入口。**先读完本文件再动手**，能省掉大量重复探索。

## 这是什么

Drawnix —— 开源白板工具（思维导图 / 流程图 / 自由画）。
本仓库是**个人 fork**，在上游基础上增加了 Windows(Electron) 与 Android(Capacitor) 客户端。

- 上游：`https://github.com/plait-board/drawnix`（MIT）
- 本 fork：`https://github.com/sugarmaster666/drawnix`
- 技术栈：React 19 + Vite 8 + Nx 22 + TypeScript，画布基于 `@plait/*` 系列
- **纯前端，没有后端**。数据存 IndexedDB（localforage），文件读写走本地

## 30 秒上手

```bash
npm install                    # 根依赖（web / 测试 / lint）

# 桌面端依赖是独立的：根 package.json 没有 workspaces，
# apps/desktop 自带 package-lock.json，根 npm install 不会装 Electron
cd apps/desktop && npm install && cd ../..

npm run start                  # 开发服务器 :7200
npm run build:web              # 构建 web 产物 -> dist/apps/web
```

详细命令与构建说明见 `docs/PROJECT.md`。

## 铁律（违反会破坏已有成果）

1. **平台差异只能写在 `packages/drawnix/src/platform/`**
   业务组件禁止直接调 `window.showSaveFilePicker` / `<a download>` / `navigator.clipboard`
   等浏览器专有 API。新增平台能力时在该目录加分支，不要散落到组件里。

2. **改完必须跑验证脚本，不要只靠"看起来对"**

   ⚠️ 三个前置条件：

   ```bash
   # 前置 A：桌面端依赖（只做一次）。根 package.json 没有 workspaces，
   #   apps/desktop 自带 package-lock.json，根 npm install 不会装 Electron
   cd apps/desktop && npm install && cd ../..

   # 前置 B：生成 apps/desktop/renderer/（gitignore 的构建产物）
   #   注意 npm run build:web 不会生成它
   npm run build:web && npm run desktop:sync
   #   ↑ desktop:sync 只做拷贝，不下载 Electron、不打包，秒级完成

   # 前置 C：mobile 脚本默认访问 http://127.0.0.1:4401/，不会自动启动
   #   PowerShell（本项目主要在 Windows 上开发）：
   #     cd dist/apps/web; npx http-server -p 4401 -c-1
   #   或指向已有的 dev server（注意 PowerShell 要写 $env: 前缀）：
   #     $env:DRAWNIX_URL='http://127.0.0.1:7200/'
   #     node scripts/mobile-verify.js
   ```

   ```bash
   node scripts/desktop-smoke.js          # 桌面安全边界 9 项
   node scripts/desktop-export-smoke.js   # 导出 PNG 端到端 5 项
   node scripts/desktop-export-align-verify.js # 导出图文字竖直对齐 8 项
   node scripts/desktop-save-name-verify.js    # 另存为/导出默认文件名 5 项
   node scripts/desktop-save-feedback-verify.js # 保存提示 + 记住上次目录 11 项
   node scripts/desktop-space-edit-verify.js   # 空格进编辑且光标在末尾 10 项
   node scripts/desktop-pen-cursor-verify.js   # 画笔模式光标可见 9 项
   node scripts/packaged-verify.js        # 打包后的 exe 端到端（需先打包）
   node scripts/web-save-feedback-verify.js # 浏览器保存提示 / 取消语义 12 项
   node scripts/mobile-verify.js          # 移动端布局，16 项（视分支 15–17）
   node scripts/mobile-touch-dnd-verify.js # 移动端长按拖拽改层级，23 项
   node scripts/mobile-keyboard-verify.js # 移动端键盘唤起 6 项
   node scripts/mobile-ime-flash-verify.js # 中文输入闪回 7 项
   node scripts/mobile-keyboard-layout-verify.js # 键盘遮挡避让 13 项
   node scripts/mobile-save-as-verify.js  # 另存为文件名 9 项
   node scripts/mobile-silent-save-verify.js # 保存静默 / 另存为导出 11 项
   node scripts/new-board-verify.js       # 新建画布（双端）13 项
   ```
   这些脚本用 Playwright 驱动真实进程，断言的是 DOM 几何与真实文件产出。

3. **不要动 `node_modules`**
   需要改上游行为时，用插件包装（参考 `plugins/with-mobile-keyboard.ts`）。

4. **i18n 是强类型五语言同步**
   新增文案必须同时改 `i18n/types.ts` 与 `translations/{zh,en,ru,ar,vi}.ts`，
   否则类型检查直接失败。这是设计使然，不是麻烦。

5. **移动端触控目标 44px**
   radio 型按钮外层是 `label`，只改内层 `input` 无效——尺寸要约束 `label.tool-icon`。
   注意：现有 44px 规则是**硬编码**在 `.draw-toolbar` 和 `.app-toolbar .stack`
   两个样式块里的，新容器不会自动继承，要自己再写一遍。
   （`mobile-verify.js` 的阈值是 40px，比约定宽松——通过测试不代表满足 44px）

## 先读哪份文档

| 文档 | 内容 | 什么时候读 |
| --- | --- | --- |
| `docs/PROJECT.md` | 架构全貌、目录地图、数据流 | **每次新会话必读** |
| `docs/DECISIONS.md` | 关键技术决策与踩过的坑 | 改动涉及构建/平台/移动端时读 |
| `docs/CONTRIBUTING-GUIDE.md` | 常见改动怎么做、提交前检查清单 | 动手前查"从哪改" |
| `docs/desktop-and-android.md` | 客户端构建、签名、启动耗时 | 打包发版时读 |
| `docs/SESSION-PROMPTS.md` | 会话开场白模板 | 用户侧使用，助手可忽略 |

## 常见任务的入口

| 想做什么 | 从哪改 |
| --- | --- |
| 加一个画布工具（形状/画笔等） | `packages/drawnix/src/plugins/` |
| 改工具栏 UI | `components/toolbar/` |
| 改移动端交互 | `styles/index.scss` 的 `@include isMobile` + `components/toolbar/` |
| 让移动端某块 UI 避开输入法 | `platform/keyboard-inset.ts` + `useKeyboardOverlap()`（见 `docs/CONTRIBUTING-GUIDE.md`） |
| 加语言 | `i18n/translations/` + `i18n/types.ts` |
| 改文件打开/保存 | `platform/file-system.ts`（不要动 `data/json.ts` 的接口） |
| 改另存为的默认文件名 | `data/json.ts` 的 `getRootNodeName` / `sanitizeFileBaseName` |
| 改导出图片 | `utils/image.ts` + `platform/download.ts` |
| 桌面端窗口/菜单 | `apps/desktop/main.js` |

## 当前状态

- 分支 `develop`，基线（上游 `b138ff8`）之上有本地改动
- **全部改动在暂存区，尚未 commit**（`git diff --cached --name-only | wc -l` 看实时数量）
- 已验证可用：Windows 安装版、Android APK
- 已验证：移动端长按拖拽节点改层级 / 顺序（`mobile-touch-dnd-verify.js` 23 项）。
  ⚠️ 但**只在本机 Chrome 触摸模拟下验证过**，阈值（长按 300ms、容差 10px）
  是按模拟器的抖动定的，真机手感未确认
- 未验证：Android 真机的中文输入法表现（需人工确认）。
  键盘遮挡避让已在浏览器里用注入高度验证几何正确（`mobile-keyboard-layout-verify.js`），
  真机上"键盘真的弹出 + 画布跟手上移"仍需人工确认
- 中文输入「闪回」修过三次，第三次才修对（详见 `docs/DECISIONS.md`）。
  真因：`foreignObject` 尺寸在编辑期间从不更新（plait 只在退出编辑时算一次），
  文字换行后被 `overflow-y: auto` 裁掉。
  修法在 `packages/react-text/src/text.tsx` 的 `syncForeignObjectSize()`，
  用 Range + 行聚类量真实行数并补发尺寸给 plait。
  ⚠️ 该 bug **本机浏览器复现不出**，必须靠真机数据排查：
  用 `scripts/android-webview-cdp.js` 经 adb 转发 WebView DevTools socket
  直接执行 JS（DevTools 界面白屏，但底层协议是通的）。
  三个走过但无效的方向也记在 DECISIONS 里，别再试。

## 已知限制

- ~~`desktop-smoke.js` 在本机跑不起来~~ —— **已解决，本机全部桌面脚本可跑**。
  早先失败的原因是环境（Electron 启动被拦），与本仓库代码无关；
  现在前置 A + 前置 B 做完后，`desktop-smoke` / `desktop-export-*` /
  `desktop-save-name-*` / `desktop-save-feedback` / `desktop-space-edit` /
  `desktop-pen-cursor` 都能稳定通过。
  若再次遇到 `Target page, context or browser has been closed`，
  先确认 `apps/desktop/node_modules` 装全、`apps/desktop/renderer/` 已生成
- Windows 安装包未做代码签名，首次运行有 SmartScreen 提示
- 未接入自动更新（`publish: null`）
- `npm run format:check` 在 Windows 上会因 CRLF 报约 **180 个文件**错误（数值会随新增文件浮动），
  **是既有问题**，不要试图"修复"它。但**新增或修改过的文件**都应自查是否真有格式问题
  （方法见 `docs/DECISIONS.md` 第七节）
- `@types/react` 是 18.x，与 React 19 不一致（上游遗留，暂未处理）
- `npm run desktop:dev` 会启动 GUI 并挂住终端（正常行为，不是卡死）
