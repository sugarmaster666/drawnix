# 项目架构

> 每次新会话先读这份。目标：10 分钟内建立足够的上下文，不必从零探索。
> 最后更新：2026-11-28

## 一、项目定位

Drawnix 是一个开源白板工具，支持思维导图、流程图、自由画笔。
本仓库是个人 fork，在上游基础上加了 **Windows(Electron)** 与 **Android(Capacitor)** 客户端。

关键特征：
- **纯前端，无后端**。画布数据存 IndexedDB（localforage），文件读写走本地文件系统
- 画布渲染基于 `@plait/*` 开源框架（第三方 npm 包，不在本仓库内）
- 单仓多包（Nx workspace）：**3 个 package**（`drawnix` / `react-board` / `react-text`）
  + **3 个 app 目录**（`web` 是唯一入口、`desktop` 是本地新增、`web-e2e` 是上游遗留未维护）

## 二、目录地图

```
drawnix/
├── apps/
│   ├── web/                  # 唯一的应用入口（React 挂载点）
│   │   ├── index.html        # HTML 模板（含 SEO、viewport、base href）
│   │   ├── vite.config.ts    # 关键：base: './' 支持 file:// 加载
│   │   └── src/app/app.tsx   # 应用壳：localforage 持久化 + 挂载 <Drawnix>
│   ├── desktop/              # Electron 壳（本地新增）
│   │   ├── main.js           # 主进程：窗口、IPC、外链拦截
│   │   ├── preload.js        # 暴露 window.__DRAWNIX_HOST__
│   │   └── electron-builder.json
│   └── web-e2e/              # Playwright e2e（上游遗留，未维护）
│
├── packages/
│   ├── drawnix/              # ★ 核心业务包（126 个源文件，改这里最多）
│   │   ├── src/
│   │   │   ├── drawnix.tsx           # 根组件，组装所有插件与工具栏
│   │   │   ├── platform/             # ★ 平台适配层（本地新增，见第四节）
│   │   │   ├── plugins/              # ★ 画布行为插件（工具、快捷键、扩展）
│   │   │   ├── components/           # UI 组件（58 个文件）
│   │   │   │   └── toolbar/          # 工具栏（见第五节）
│   │   │   ├── data/                 # 文件序列化（json/blob/image）
│   │   │   ├── utils/                # 工具函数（导出图片、颜色、快捷键文案）
│   │   │   ├── i18n/                 # 五语言强类型翻译
│   │   │   ├── hooks/                # use-drawnix（全局状态 Context）
│   │   │   └── styles/               # 全局 SCSS、主题变量
│   │   └── testing/                  # 测试用 board fixture
│   ├── react-board/          # 画布容器：<Board> / <Wrapper>，事件桥接
│   └── react-text/           # Slate 文本编辑器封装
│
├── android/                  # Capacitor 生成的 Android 工程（本地新增）
├── scripts/                  # 构建与验证脚本（本地新增）
├── docs/                     # 文档
└── release/                  # 打包产物（gitignore）
```

## 三、数据流

```
用户操作
  → plait 插件（pointerDown/Move/Up、keyDown）
  → board.children 变更
  → Wrapper.onContextChange（packages/react-board/src/wrapper.tsx）
  → Drawnix onChange 回调
  → apps/web/src/app/app.tsx: localforage.setItem('main_board_content')
  → IndexedDB
```

**持久化是自动的**，没有"保存到本地"的概念——刷新页面数据还在。
导出 `.drawnix` 文件是另一条独立路径（见 `data/json.ts`）。

关键文件：
- 数据落盘：`apps/web/src/app/app.tsx`（约 100 行，很薄）
- 变更通知：`packages/react-board/src/wrapper.tsx`
- 序列化：`packages/drawnix/src/data/json.ts`

## 四、平台适配层（最重要）

位置：`packages/drawnix/src/platform/`

**这是本 fork 相对上游最核心的结构改动。** 所有"浏览器 vs 桌面 vs 移动端"的差异都收敛在这里。

| 文件 | 职责 |
| --- | --- |
| `env.ts` | 判定宿主类型：`web` / `electron` / `capacitor`；声明 preload 桥类型 |
| `file-system.ts` | 打开/保存文件，按宿主分派，统一句柄语义 |
| `download.ts` | 导出下载 + 打开外部链接 |
| `native-files.ts` | Capacitor 落盘：**`saveFileSaf`**（SAF，首次选位置后记住并静默覆写）与 `saveFileToDevice`（Cache + 分享面板） |
| `drawnix-saf.ts` | **本地新增**：上面那个原生 SAF 插件的 JS 声明（原生实现在 `android/app/src/main/java/com/drawnix/app/DrawnixSafPlugin.java`） |
| `desktop-bridge.ts` | Electron IPC 薄封装 |
| `binary.ts` | base64 / Blob 互转 |
| `soft-keyboard.ts` | 唤起 Android 软键盘 |
| `keyboard-inset.ts` | **订阅软键盘遮挡高度**（`getKeyboardInset` / `getKeyboardOverlap` / `getUsableViewportBottom`） |
| `text-editing.ts` | **订阅「是否在编辑文本」**（`isTextEditing` / `subscribeTextEditing`） |

### 两个全局信号：键盘高度 与 编辑态

移动端避让输入法全靠这两个信号，它们都是 `useSyncExternalStore` 的 store：

| 信号 | 来源 | 谁在消费 |
| --- | --- | --- |
| `useKeyboardOverlap()` | `@capacitor/keyboard` 的 `keyboardWillShow`（带高度）+ `visualViewport` 兜底 | `drawnix.tsx` 写入 CSS 变量 `--dx-keyboard-overlap` 与 `.drawnix--keyboard-open` |
| `useTextEditing()` | MutationObserver 盯 `[contenteditable="true"]` | `PopupToolbar`（编辑时收起）、`MobileKeyboardViewport` |

**为什么编辑态不用 `PlaitBoard.hasBeenTextEditing`**：它读的是 WeakMap，
进出编辑态不产生 operation，React 组件不会因此重渲染，拿它做渲染条件会永远停在旧值上。

**为什么「遮挡高度」要减掉 WebView 被压缩的量**：宿主若是 adjustResize（WebView 变矮），
布局已经自己让开了键盘，再加一次 CSS 偏移就是重复计算。所以对外暴露 `overlap` 而不是原始键盘高度。

**为什么 `env.ts` 要缓存 Capacitor 判定**：`@capacitor/core` 首次 import 时会用自己那份对象
覆盖 `window.Capacitor`，此后 `isNativePlatform()` 取决于原生桥是否注入。
顺序一旦反了（先加载 core、再判断宿主），移动端专属逻辑会整体失效。

### 三个宿主的差异

| 能力 | web | electron | capacitor |
| --- | --- | --- | --- |
| 打开文件 | File System Access API | IPC + 系统对话框 | `<input type=file>` |
| 保存文件 | 覆写原文件 | IPC，按绝对路径覆写 | 每次弹系统分享 |
| 导出下载 | `<a download>` | 系统保存对话框 | 写缓存 + 分享面板 |
| 外链 | `window.open` | 主进程拦截交系统浏览器 | 同 web |
| 剪贴板图片 | `navigator.clipboard` | 同 web | 不支持 |

### 为什么不能用 `<a download>` 了事

Android WebView **不处理 `blob:` URL 的下载**——`DownloadListener` 拿到的是假 URL，
结果是 0 字节文件或静默失败。所以 Android 必须走"写缓存目录 → 系统分享面板"，
由用户自己决定落到哪里，且这样不需要任何存储权限。

### 文件句柄语义（容易踩）

"保存"在三个宿主下行为不同，但对外接口一致。`saveJSON` 接收 `existingFileHandle`：

- **web**：`FileSystemFileHandle`，直接覆写
- **electron**：自定义 `NativePathHandle`（绝对路径令牌）。Electron **不支持**
  `showSaveFilePicker`（有已知 bug 会写出空文件），所以必须走 IPC
- **capacitor**：无句柄，每次都唤起系统"保存到"

用户取消保存时会**保留原句柄**，不会把"保存"意外降级成"另存为"。

## 五、工具栏结构

`components/toolbar/` 下有 **7 组**独立工具栏，另加 1 个无渲染的定位辅助组件
（`mobile-keyboard-viewport.tsx`，只为平移画布而存在）：

| 组件 | 桌面位置 | 移动端位置 | 定位方式 | 说明 |
| --- | --- | --- | --- | --- |
| `app-toolbar/` | 左上 | **底部** `.app-toolbar` | CSS `absolute`（index.scss） | 汉堡菜单、撤销重做、复制删除 |
| `creation-toolbar.tsx` | 顶部居中 | **顶部** `.draw-toolbar` | CSS `absolute`（index.scss） | 选择/思维导图/文本/画笔/箭头/形状/图片 |
| `zoom-toolbar.tsx` | 右上 | 隐藏 | CSS `absolute`（index.scss） | 缩放 |
| `theme-toolbar.tsx` | 右下 | 隐藏 | CSS `absolute`（index.scss） | 主题切换 |
| `pencil-mode-toolbar.tsx` | 顶部下方 | 同左 | CSS `absolute`（index.scss） | 手写笔模式下才显示 |
| `popup-toolbar/` | 跟随选中元素右侧 | **节点正上方**（编辑时收起） | **floating-ui inline style** | 编辑文字、字号、颜色、填充、链接 |
| `mind-node-shortcuts.tsx` | 不渲染 | **固定右下角**（键盘弹出时上移） | **CSS `absolute`** | **本地新增**：加子/加同级 + 复制/粘贴 |
| `mobile-keyboard-viewport.tsx` | 不渲染 | 无渲染 | — | **本地新增**：键盘弹出时平移画布，把编辑中的节点拉进可见区（含横向） |
| `with-mobile-hide-builtin-add.ts` | 不启用 | 启用 | — | **本地新增**：拦截被隐藏的内置「+」的点击 |
| `with-mobile-touch-dnd.ts` | 不启用 | 启用 | — | **本地新增**：长按节点拖动改层级 / 顺序（插件，见第六节） |
| `node-clipboard.ts` | 常驻 | 常驻 | 内存 | **本地新增**：节点复制/粘贴（移动端改层级的另一种手段） |
| `save-as-dialog/` | 不弹 | Capacitor 下弹出 | floating-ui Dialog | **本地新增**：另存为前确认文件名 |

> 前 5 组在 `styles/index.scss` 里有 `position: absolute` 块；
> `popup-toolbar` 靠 `@floating-ui/react` 写 inline style，**SCSS 里没有 position 声明**；
> `mind-node-shortcuts` 反过来——**固定位置用 CSS 定位，不跟随节点**（见 DECISIONS 第三节）。

> `mind-node-shortcuts` 的两个位置变量：
> `--dx-keyboard-overlap`（drawnix.tsx 注入，键盘遮挡高度）+
> `--dx-bottom-bars-gap`（组件实测底部工具栏高度）。
> 两者相加决定竖直位置，所以键盘弹出时它和底部工具栏一起上移且互不重叠。
> 注意它的样式块是 `.drawnix .island.mind-node-shortcuts`（需要压过 `island.scss` 的 `position: relative`）。

> ⚠️ **"移动端工具栏"指两个地方，不是一个**：
> - 顶部创建工具 → `creation-toolbar.tsx` 的 `BUTTONS` 数组
> - 底部全局动作 → `app-toolbar/app-toolbar.tsx` 的内联 JSX
>
> 加按钮前先确认语义属于哪一类。两者的 44px 触控样式是**分别硬编码**的，
> 新容器不会继承。

### 改 `creation-toolbar.tsx` 的两个隐藏陷阱

1. **硬编码下标**：第 153 行有 `BUTTONS[4]` 作为画笔工具的兜底。
   在 index 4 之前插入按钮会让它指向错误的工具。
2. **移动端隐式过滤**：第 235 行 `if (appState.isMobile && button.pointer === PlaitPointerType.hand) return null`
   —— 手形工具在移动端不渲染。所以移动端实际按钮数比桌面少 1，
   按"桌面看到的顺序"推位置会算错。

**浮动面板定位统一用 `@floating-ui/react`**，通过 `refs.setPositionReference`
把元素在画布中的坐标映射成屏幕坐标。新增浮层时照抄 `popup-toolbar.tsx` 的模式。

移动端样式统一写在 `styles/index.scss` 的 `@include isMobile` 块里，
该 mixin 定义在 `styles/variables.scss`，靠 `.drawnix--mobile` 类生效
（类名由 `drawnix.tsx` 里的 MobileDetect 判断加）。

### 加按钮会打破哪些自动化断言

| 脚本 | 断言 | 影响 |
| --- | --- | --- |
| `mobile-verify.js` | `.mind-node-shortcuts .tool-icon` 数量 **必须 === 2** | 往节点快捷条加第三个按钮会 FAIL |
| `mobile-verify.js` | 所有 `.draw-toolbar` / `.app-toolbar` 按钮 ≥ 40px | 尺寸不够会 FAIL |
| `desktop-smoke.js` | `.tool-icon` 数量 > 0 | 一般不受影响 |

> ⚠️ **顶部工具栏过宽不会被测试拦住**。`.draw-toolbar` 在**移动端**有
> `max-width: calc(100vw - 24px)` + `overflow-x: auto`，宽度断言永远通过。
> 桌面端没有这两条，按钮会直接溢出到视口外。
>
> 判断是否溢出的正确方式（两端不同）：
> ```js
> // 移动端：比较滚动宽度
> const el = document.querySelector('.draw-toolbar');
> el.scrollWidth > el.clientWidth;   // true = 需要横向滚动
>
> // 桌面端：比较是否超出视口（scrollWidth 会等于 clientWidth，不能用来判断）
> const r = el.getBoundingClientRect();
> r.left < 0 || r.right > window.innerWidth;   // true = 已溢出屏幕
> ```

## 六、插件机制

`plugins/` 下每个文件导出一个 `(board: PlaitBoard) => PlaitBoard` 函数，
在 `drawnix.tsx` 的 `plugins` 数组里按顺序组合。

| 插件 | 作用 |
| --- | --- |
| `with-hotkey.ts` | 全局快捷键（mod+s、字母切换工具等） |
| `with-freehand/` | 自由画笔：创建、擦除、平滑、预设 |
| `with-mind-extend.tsx` | 思维导图扩展 |
| `with-image.tsx` | 图片插入与拖拽 |
| `with-text-link.tsx` | 文本内链接 |
| `with-tool-state-sync.ts` | 工具状态与 React 双向同步 |
| `with-pencil.ts` | 手写笔模式 |
| `with-common.tsx` | 图片渲染、i18n 桥接 |
| `with-mobile-keyboard.ts` | **本地新增**：移动端唤起输入法 |
| `with-mobile-touch-dnd.ts` | **本地新增**：移动端长按拖动节点改层级 / 顺序 |

**新增画布行为时，写一个插件并在 `drawnix.tsx` 注册**，不要改 `node_modules`。

### 移动端长按拖拽节点（`with-mobile-touch-dnd.ts`）

plait 内置的 `withNodeDnd` 实现了拖拽改层级，**桌面鼠标可用**，触屏不行。
不是"没实现"，是"实现了一半被浏览器打断"：拖到一半留下 ghost，松手也不消失。

原因：触摸拖动会被浏览器判定成滚动画布，于是发 `pointercancel` 并停止派发
`pointermove`；而 plait 的收尾代码只在 `globalPointerUp` 里，它再也等不到。
实测：不干预时 `pointermove` 只到 4 次就断；拦掉 `touchmove` 默认行为后到 16 次，
`globalPointerUp` 正常调一次，ghost 回收、层级改变。

插件做的事只有两件：

1. 命中可拖拽节点（非根、非抽象）后起 300ms 长按计时器；计时内移动超过 10px
   就判定为"想平移画布"，放弃候选。
2. 长按成立后在 `touchMove` 里 `preventDefault()`，把手势抢回来。

之后 plait 原有落点判定、插入逻辑、ghost 清理全部复用，**没有重写任何 DnD 逻辑**。

三个容易踩的点：

- **必须长按**。一按就抢会把"从节点上起手平移画布"废掉，那是明显的退步。
- **`candidate` 期间不能把 `pointerMove` 转给 plait**。它只要见到超过 5px 的移动
  就开始画 ghost，而浏览器接管后收尾代码跑不到，ghost 永久残留。
  实测：只修"抢手势"不修这个，平移一次画布就冒出一个幽灵节点。
- **`pointercancel` 要替 plait 收尾**。它的 DnD 状态只在 `globalPointerUp` 里清，
  cancel 时调一次它自己的 `globalPointerUp` 即可（此时 `dropTarget` 必为 null，
  不会误插入）。

验证：`node scripts/mobile-touch-dnd-verify.js`（23 项）。
必须用 CDP `Input.dispatchTouchEvent` 发真实触摸——
`page.mouse` 的 `pointerType` 是 `mouse`，走不到这条路径。

> plait 的落点判定有**中心盲区**：`directionDetector` 用严格不等式，节点正中心
> 不落在任何方向里 → 松手是 no-op。这是它自身的判定，不是本插件的问题。
> 写测试时落点要避开正中心（拖右侧 3/4 处 = 成为子节点，拖下方 8px = 换序）。

## 七、i18n

- 五语言：`zh` / `en` / `ru` / `ar` / `vi`
- **强类型**：`i18n/types.ts` 定义 `Translations` 接口，所有语言文件必须完整实现
- 新增文案 → 同时改 `types.ts` 和五个 `translations/*.ts`，否则类型检查失败
- 在组件里用 `const { t } = useI18n()`，在 plait 插件里用 `i18nInsidePlaitHook(board)`

## 八、构建体系

Nx workspace，但只用最基础的能力（无 remote cache、无 cloud）。

| 命令 | 作用 |
| --- | --- |
| `npm run start` | Vite dev server，:7200 |
| `npm run build:web` | 构建到 `dist/apps/web` |
| `npm run desktop:build -- win` | Windows 安装包（NSIS，产物自动收进 `release/`） |
| `npm run android:build` | APK（自动跑 build:web + cap sync） |
| `npm run test` | Vitest 单测 |
| `npm run lint` | oxlint（很快） |

**注意**：`npm run format:check` 在 Windows 上会全量报错（CRLF vs LF），
这是既有问题，上游 CI 在 Ubuntu 上跑所以没暴露。不要试图修复。

## 九、测试与验证

**单元测试**（Vitest）：全仓 **36 项**（`drawnix` 包 33 项 + `apps/web` 1 + `react-board` 1 + `react-text` 1）

**验证脚本**（Playwright 驱动真实进程，这是主要的质量保障手段）：

| 脚本 | 覆盖 | 断言方式 | 前置条件 |
| --- | --- | --- | --- |
| `desktop-smoke.js` | 桌面安全边界 + IPC | 检查 `require`/`process` 不可用、文件真实写入 | 见下 |
| `desktop-export-smoke.js` | 画图 → 菜单导出 PNG | 检查 PNG magic number、文件大小 | 见下 |
| `desktop-export-align-verify.js` | 导出图文字竖直对齐 | 光栅化数像素 bbox，比对软件内 vs 导出 PNG/SVG | :4401 静态服务 |
| `desktop-save-name-verify.js` | 另存为/导出的默认文件名 | 检查主进程收到的 `defaultPath` | 见下 |
| `desktop-save-feedback-verify.js` | **保存提示 + 记住上次保存目录** | 检查对话框 `defaultPath` 的目录、界面真实 toast | 见下 |
| `desktop-space-edit-verify.js` | **空格进编辑且光标在末尾** | 读 DOM 选区 + 数据模型里的节点文字 | :4401 静态服务 |
| `desktop-pen-cursor-verify.js` | **画笔模式光标可见** | 读 `getComputedStyle().cursor` 的计算值 | :4401 静态服务 |
| `packaged-verify.js` | **打包后的 exe** 端到端 | 同上两套断言，跑在 `dist/desktop/win-unpacked` | 需先打包 |
| `web-save-feedback-verify.js` | **浏览器保存提示 / 取消语义** | 注入可控的 `showSaveFilePicker`，跑成功与取消两条路 | :4401 静态服务 |
| `mobile-verify.js` | 移动端布局 + 节点操作 | 检查 DOM 几何位置、节点数变化 | :4401 静态服务 |
| `mobile-touch-dnd-verify.js` | **长按拖拽改层级 / 顺序** | CDP 真实触摸 + 读 plait 数据模型比对树结构 | :4401 静态服务 |
| `mobile-keyboard-verify.js` | 移动端输入法唤起 | 检查调用时机间隔 | :4401 静态服务 |
| `mobile-keyboard-layout-verify.js` | 键盘弹出时三条避让 | 注入键盘高度后查 DOM 几何 | :4401 静态服务 |
| `mobile-save-as-verify.js` | 另存为文件名 | 检查对话框预填与宿主分支 | :4401 静态服务 |
| `mobile-silent-save-verify.js` | 保存静默 / 另存为导出 | 静态查代码路径 + 运行时查无对话框 | :4401 静态服务 |

> **桌面脚本的前置条件**（两条都要，`build:web` 单独不够）：
> ```bash
> cd apps/desktop && npm install && cd ../..   # 装 Electron（根 install 不管它）
> npm run build:web && npm run desktop:sync    # 生成 apps/desktop/renderer/
> ```
> `apps/desktop/renderer/` 是 gitignore 的构建产物，
> 由 `scripts/desktop.js` 的 `syncRenderer()` 从 `dist/apps/web` 拷入。
> 少了它，Electron 加载不到页面，`desktop-smoke.js` 会在 `firstWindow` 处直接崩。

写新验证脚本时注意几个坑（都踩过）：
- `board-host-svg` 是无限画布，boundingBox 会超出视口（x 为负），
  算鼠标坐标要用 `.viewport-container`
- 应用会持久化上次的工具状态，测试前需 `localStorage.clear()` + reload
- 思维导图节点是 `<g plait-mind="true">`（不是 `plait-mindmap`）
- 节点数据模型里根是 `type='mind'`，子节点是 `type='mind_child'`
- 测试时可通过 `window.__PLAIT_BOARD_FOR_TEST__` 读 board 数据模型
- 浏览器里没有真键盘，键盘遮挡用 `window.__DRAWNIX_SET_KEYBOARD_INSET__(px)` 注入
