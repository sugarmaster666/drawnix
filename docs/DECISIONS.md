# 技术决策与踩坑记录

> 这份文档记录**为什么这么做**，以及**试错过什么**。
> 新会话如果要动构建、平台层、移动端交互，务必先读对应章节，能避免重复踩坑。

## 一、平台封装路线

### 决策：Electron + Capacitor，而不是 Tauri / 纯 WebView 套壳

**理由**：项目是纯前端 SPA，业务代码零改动即可复用。
Tauri 体积更小（5-10MB vs 100MB+）但需要 Rust 工具链，收益不值当。

### 决策：抽平台适配层，而不是在每个组件里写 if

**理由**：初版参考实现是在 `filesystem.ts` 和 `common.ts` 里直接加
`if (isNativePlatform())` 分支。问题是这样散落各处，加第三个端要改 N 个地方，
且无法测试。改成 `platform/` 目录统一分派后，业务代码完全不知道宿主差异。

### 决策：不用 `showSaveFilePicker`

Electron **不支持** File System Access API 的写文件能力——
`showSaveFilePicker` 有已知 bug 会创建空文件（electron#33648）。
所以桌面端必须走 IPC + `dialog.showSaveDialog`。

## 二、便携版：已从打包目标中移除（硬启动缺陷）

**现象**：便携版启动要 6-7 秒。

**实测归因**：

| 版本 | 启动到窗口可见 |
| --- | --- |
| 安装版 | 0.5 – 1.4 s |
| 解压后 `win-unpacked/Drawnix.exe` | ~1.5 s |
| 便携版（NSIS 自解压） | **~6 s** |

**根因**：便携版每次启动都要把 345 MB 的 Electron 运行时解压到
`%TEMP%\<随机名>\`。单独测解压本身要 **4.2 秒**。

**结论**：这是便携版格式的**固有代价**，不是代码问题，**无法通过优化代码解决**。
用户判定这是"硬启动缺陷"，已于 `apps/desktop/electron-builder.json` 中
**移除 `portable` 目标** —— 现在只产安装版（NSIS），打包更快、产物更少。

**不要**再把 `portable` 加回 `target`，也不要再尝试"优化便携版启动速度"。

**如果将来确实需要免安装分发**：用 zip 打包 `dist/desktop/win-unpacked/`
（手动解压一次，之后启动 ~1.5 s）。这是唯一不踩这个坑的免安装形式。

## 三、移动端布局

### 安全区适配

`index.html` 的 viewport 必须加 `viewport-fit=cover`，
否则 `env(safe-area-inset-*)` 全部为 0。加完后顶部/底部工具栏分别用
`env(safe-area-inset-top/bottom)` 避开状态栏与手势条。

### 触控目标 44px 的坑

`ToolButton` 有两种渲染形态：
- `type="button"|"icon"` → 渲染 `<button>`
- `type="radio"` → 渲染 `<label>` 包 `<input type="radio">`

**只给内层 input 设 min-width/min-height 无效**，必须约束 `label.tool-icon` 本身。
初版只改了 input，结果 4 个按钮仍然只有 36px。

### 浮动面板重叠

节点快捷条最初用 `placement: 'bottom'`，结果压在节点属性工具栏下方
（属性工具栏是 `right-start`）。改成 `top-start` 后两者不重叠。

**有自动化断言守着这条**（`mobile-verify.js` 里的重叠面积检查），
改动浮动面板定位时不要破坏它。

### 决策：节点快捷条改为固定右下角，不再跟随节点

**早期做法**：`mind-node-shortcuts.tsx` 用 floating-ui 跟随选中节点（`top-start`）。

**问题**（用户实测反馈）：
1. 工具条会飘在画布任意位置，每选一个节点都要重新找；
2. 手指在节点上操作时，工具条经常正好压住相邻节点；
3. 与 `popup-toolbar`（属性工具栏）在屏幕上方抢同一块区域，需要靠 `flip()` 硬绕。

**现在**：固定 `position: absolute` 在右下角，位置可预期、单手拇指可达。
竖直位置 = `env(safe-area-inset-bottom)` + `--dx-keyboard-overlap` + `--dx-bottom-bars-gap`。

**代价**：它不再"贴着"节点，视觉关联变弱。用选中态的蓝色描边来补这层关联——
用户点节点时描边亮起，右下角同时出现按钮，因果链仍然清楚。

**样式坑**：`island.scss` 里有 `.drawnix .island { position: relative }`，
选择器必须写成 `.drawnix .island.mind-node-shortcuts` 才能压过去。

### 决策：移动端属性工具栏挪到节点正上方，编辑时收起

参考 XMind：选中节点时属性紧挨内容出现在上方，视线不用在"节点"和"屏幕右侧"之间来回跳。
`placement` 桌面 `right-start` / 移动 `top`，配 `shift()` 在贴边时把面板推回可视区。

**编辑态必须收起**：工具条在节点上方，正好压住光标与中文输入法候选词。
判断条件是「在编辑文本」或「键盘已弹出」，任一成立就不渲染。

**注意不能用 `PlaitBoard.hasBeenTextEditing(board)` 做渲染条件**——
它读 WeakMap，进出编辑态不产生 operation，组件不会重渲染，值永远是旧的。
改用 `text-editing.ts` 的 MutationObserver store（见第四节）。

### 决策：移动端节点拖拽做成「长按 300ms」而不是「按下即拖」

#### 现象

桌面端鼠标能把节点拖到别的节点上改层级（plait 内置 `withNodeDnd` 实现了），
移动端拖不动 —— 而且不是"没实现"，是"实现了一半被浏览器打断"：
拖到一半留下半透明 ghost，松手也不消失。

### 根因（实测，不是推测）

触摸拖动会被浏览器判定成"滚动画布"手势。一旦认定，浏览器做两件事：
发 `pointercancel`，并且不再派发 `pointermove`。而 plait 的收尾代码
（移除 ghost、执行落点插入）只挂在 `globalPointerUp` 上 —— 它再也等不到。

探针数据（412×915 触屏模拟，拖一个子节点）：

| 做法 | pointermove 次数 | pointercancel | globalPointerUp | 结果 |
| --- | --- | --- | --- | --- |
| 不干预 | 4（断掉） | 1 | **0** | ghost 永久残留，层级不变 |
| 拦 touchmove 默认行为 | 16（全程） | 0 | 1 | ghost 回收，层级改变 |

**为什么别的插件没兜住**：`withMoving.touchMove` 里确实有 `preventDefault()`，
但条件是 `startPoint && activeElements.length`，而 `isMovable` 只对**根节点**
（`PlaitMind`）返回 true。子节点拖动走 `withNodeDnd` 的 pointer 通道，
不经过那段判断，于是没人拦这个手势。
#### 根因（实测，不是推测）
### 为什么必须"长按"，不能"按下即拖"

触屏上「从节点上起手拖动」在旧行为里是**平移画布**。
一按就抢会把平移废掉：手指落在任何节点上都变成拖节点。长按把两者分开 ——
轻扫仍是平移，按住再拖才是移动节点。

300ms / 10px 容差是权衡结果：plait 自己的框选用 400ms，拖节点的意图比框选明确，
所以取更短的 300ms；容差 10px 是手指按压时的自然抖动幅度。
**这两个值是在桌面 Chrome 的触摸模拟里定的，真机抖动更大，可能需要调。**

### 顺带堵掉的一个旧 bug：幽灵节点

`withNodeDnd.pointerDown` 只要在节点上按下就记下 `activeElements`，
随后第一个超过 5px 的 `pointerMove` 就开始画 ghost，且**只在 `globalPointerUp` 里清**。
触屏用户"点住节点往下滑想平移"时正好触发，浏览器随即接管并发 `pointercancel`，
#### 为什么必须"长按"，不能"按下即拖"

修法有两条，都必要：

1. `candidate` 期间**不把 `pointerMove` 转给 plait** —— 它从没看见这次移动，就不会建 ghost；
2. `pointercancel` 时替它调一次 `globalPointerUp` —— 清掉那些"已经记下但收不到收尾"的状态。

第 2 条必须调它自己的函数而不是自己复刻清理逻辑：那段代码还要处理 abstract 与
`rightNodeCount`，自己拼容易漏。此时 `dropTarget` 必为 null（我们没转发过
pointerMove），所以不会误插入元素。

#### 顺带堵掉的一个旧 bug：幽灵节点

**没有重写任何 DnD 逻辑**。落点判定（`detectDropTarget`）、插入、abstract 处理、
ghost 绘制全部复用 plait 原有实现，插件只负责"把手势从浏览器手里抢回来"。

> ⚠️ plait 的落点判定有**中心盲区**：`directionDetector` 用严格不等式，
> 节点正中心不落在任何方向里 → 松手是 no-op。这是它自身的行为，不要当 bug 修。

## 四、移动端输入法不弹出（最隐蔽的一个）

### 现象

双击节点后光标出现了，但输入法不弹，必须再点一次。
新增子节点/兄弟节点后同样。

### 根因（实测数据）

```
双击 → contenteditable 变 true    （13ms）
     → DOM 真正 focus            （约 108ms 后）
#### 没做什么

Android WebView **只在用户手势的同步执行栈内 focus 可编辑元素才弹键盘**。
这 108ms 的间隔已脱离手势窗口，所以键盘不弹。

plait 的编辑流程天生异步：
`edit()` → `setTimeout` 设选区 → React 重渲染 → `useEffect` 里 focus。
桌面浏览器无所谓，Android 上就丢了键盘。

### 解法

`plugins/with-mobile-keyboard.ts`：监听 `contenteditable` 从 `false` 变 `true`，
立即调 Capacitor 原生 `Keyboard.show()`，抢在 focus 之前。

**关键细节**：必须同时监听 `childList` 和 `attributes`。
新增节点时 DOM 里出现的是**全新的** contenteditable 元素（属性没变化），
只监听属性变化会漏掉"新增子节点"这条路径。

**另一个细节**：300ms 去抖。MutationObserver 与 focusin 对同一次编辑
可能各触发一次，连续 `show()` 会让部分机型键盘闪一下。

### 键盘弹出后画布被盖住（补做的一层）

`Keyboard.show()` 只管"弹出",不管"让位置"。

配置是 `Keyboard.resize: 'none'`（见 `capacitor.config.ts`），Android 侧 WebView 全屏、
系统又是 adjustPan，所以输入法直接盖住画布下半屏——
正在编辑的节点、底部工具栏、右下角"加节点"按钮全都被压住。

三层处理，缺一层就露馅：

| 层 | 做法 | 位置 |
| --- | --- | --- |
| 底部工具栏 | CSS 变量 `--dx-keyboard-overlap` 抬到键盘上方 | `styles/index.scss` 的 `.drawnix--keyboard-open` |
| 加节点浮动按钮 | 位置再加一个 `--dx-bottom-bars-gap` | `mind-node-shortcuts.scss` |
| 编辑中的节点 | JS 平移 viewport（改 `origination`） | `mobile-keyboard-viewport.tsx` |

**平移只改 origination、不缩放**：缩放会让正在输入的光标位置乱跳。
**键盘收起后不还原**：还原会把用户手动拖过的画布拽回去，更迷惑。

**两个必须绕开的坑**：

1. **平移的可用底边不能只看键盘**。键盘弹出时底部工具栏也一起抬上来了，
   它同样盖画布。只按键盘算，节点会恰好停在工具栏底下（实测被挡住 63px）。
   正确做法是取「键盘顶边」与「工具栏顶边」的较小值。
2. **必须记录"上次请求过的目标 origination"**。无限画布滚到边界时浏览器会把
   `scrollTop` 夹回去，平移不生效；没有这个记录，effect 会反复算出同一个目标并
   无限触发 `updateViewport`。

**浏览器里无法真弹键盘**，所以留了个测试钩子
`window.__DRAWNIX_SET_KEYBOARD_INSET__(px)`，走的是与原生事件完全相同的代码路径。
验收脚本：`scripts/mobile-keyboard-layout-verify.js`。真机效果仍需人工确认。

### 宿主判定必须缓存（踩过的坑）

`@capacitor/core` 首次被 import 时会执行 `globalThis.Capacitor = createCapacitor(globalThis)`，
**用自己那份对象覆盖 `window.Capacitor`**。此后 `window.Capacitor.isNativePlatform()`
就取决于原生桥是否真的注入过。

后果：如果 `platform/env.ts` 的判定被推迟到 core 加载之后，`getHostKind()` 会返回 `web`，
移动端专属逻辑整体失效。实测表现是 `mobile-keyboard-verify.js` 的
「触发了 Keyboard.show()」从 PASS 变 FAIL——因为 `withMobileKeyboard` 直接 return 了。

现在 `env.ts` 在**模块加载瞬间**就做一次快照，并把首次判定结果缓存下来。
改这一块时不要"优化"掉这个缓存。

### 决策：隐藏 plait 内置的节点「+」圆点（仅移动端）

plait 在节点右侧画一个 20px 的灰色 `+`（`.add-button`），我们又在右下角固定了一个加节点按钮。
两个入口语义完全重复，而内置那个直径 20px，**远低于 44px 触控下限**，手指几乎点不中，
只会造成「我点了怎么没反应」的困惑。

处理：`mind-node-shortcuts.scss` 里 `.drawnix--mobile .plait-board-container .add-button { display: none }`。

**必须保留 `.collapse-button`**（折叠/展开）：它有独立语义，
折叠后子节点从画布消失，移动端没有替代入口。

**副作用（已知，可接受）**：`+` 所在的 awareness 命中区域是 plait 内部算的，我们改不掉，
所以那个位置仍然能被点到并触发加节点。视觉上没有可点的东西，误触概率反而降低了。

### 决策：内置「+」用 visibility 隐藏 + pointerUp 拦截

**问题**：plait 在节点右侧画一个 20px 的灰色 `+`（`.add-button`），和右下角的加节点按钮语义重复，
且远低于 44px 触控下限。但**「隐藏」不等于「不能点」**——真机实测：它变不可见后，
那块区域仍然会吃掉点击并新增子节点，表现为「我明明没点什么，怎么又多了一个节点」。

**处理**（两步都要）：

1. CSS 用 `visibility: hidden` 而**不是** `display: none`。
   `display:none` 会让 `getBoundingClientRect()` 全部归零，就测不出该拦哪儿了。
2. `plugins/with-mobile-hide-builtin-add.ts` 包装 `board.pointerUp`，
   命中内置 `+` 的屏幕矩形时吞掉事件。只拦 `touch`/`pen`，鼠标保持原行为；桌面端不启用。

`getNodeMoreRef`（plait 内部算 hit test 的函数）**没有导出**，所以只能靠 DOM 几何反推位置。

**必须保留 `.collapse-button`**（折叠/展开）：它有独立语义，折叠后子节点从画布消失，
移动端没有替代入口。

### 决策：修正选中框与节点错位（plait 坐标系原点不一致）

**现象**：选中节点后，蓝色选中框相对节点**恒定偏左上**。
平时只有 1-2px 看不出来，但节点**变宽/变高**之后偏差涨到 8-12px，肉眼明显错开（用户截图报告）。

**根因**（在 plait 内部，实测确认）：

```
board.options.hideScrollbar = true
  → getViewportContainerRect() 把 .viewport-container 尺寸设为 container 尺寸 + SCROLL_BAR_WIDTH(20px)
  → 这个 overflow:auto 的子元素在父容器里居中溢出，实际落在 (-10,-10)
  → 但选中框坐标换算 toActivePoint() 用的是**父容器** getBoundingClientRect 的原点
  → 两者差 10px
```

**关键复现条件**（缺一不可，踩过才记下来）：

1. 必须是**新加的子节点**，不能是根节点（编辑根节点不会让 viewBox 变化）
2. 必须让它**变宽**（输入文字），否则 `.viewport-container` 还停在 (0,0)
3. 必须在**滚动之后**取值

**修法**：`styles/index.scss` 里把 `.viewport-container` 钉回与父容器同尺寸
（`width/height: 100% !important`，因为 plait 用内联 style 设宽高）。
效果：`originSkew` 从 30 降到 **0**，偏移从 -21/-11 降到 **-1/-1**（剩下的是描边宽度，正常）。

**已排除的错误方向**（都试过、都无效，别再走）：

- 在 `packages/react-board/src/wrapper.tsx` 里补画一次 `updateActiveSection()` —— 无效，已撤销
- `position: sticky` 钉住 active 层 —— 把坐标搞得更好糟

### 决策：另存为文件名取根节点文字 + Capacitor 下允许改名

**问题**：`getDefaultName()` 返回 `Date.now()`，Android 另存为导出成
`1795882019759.drawnix`，在系统分享面板里完全认不出是哪个文件（用户反馈见图）。

**两层处理**：

1. `data/json.ts` 的 `getRootNodeName(board)` 递归读根节点 `data.topic` 的纯文本，
   `saveAsJSON` / `saveJSON` 的默认名改用它；读不到才退回时间戳。
   统一过 `sanitizeFileBaseName`（替换 `\ / : * ? " < > |`、压缩空白、截断 60 字）。
2. **只在 Capacitor 宿主**下，另存为先弹 `components/save-as-dialog` 让用户确认/修改文件名。
   桌面端和浏览器**不弹**——它们有系统级保存对话框可以改名，多一层是啰嗦。

**为什么不给 Android 也做系统级改名**：Capacitor 的 `Share.share()` 只接受
`title/url/text`，**无法指定落盘后的文件名**，文件名必须在写缓存目录时就定死。
所以只能在我们自己的对话框里改名。

### 决策：Android 存文件的 MIME 必须用「系统不认识的」类型

**现象**：保存后文件名后缀不对，换了 MIME 只是换一种错法：

| 传给 SAF 的 MIME | 存出来的后缀 |
| --- | --- |
| `application/vnd.drawnix+json` | `.drawnix.json`（个别 ROM 显示 `drawnix+json`） |
| `application/octet-stream` | **`.bin`** |
| `application/x-drawnix` | **`.drawnix`** ✓ |

**根因**：`ACTION_CREATE_DOCUMENT` 用
`MimeTypeMap.getExtensionFromMimeType()` 查扩展名，
**查得到就覆盖 `EXTRA_TITLE` 里的文件名；查不到才原样保留**。

所以「未知类型」才是这里唯一正确的选择——`octet-stream` 是个真实存在、
有对应扩展名的类型（`.bin`），用它等于主动让系统改名。

**另一个必须同时处理的情况**：一旦记住过 URI，「保存」就直接覆写那个 URI、
不再弹选择器，也就走不到「创建后改名」的逻辑。
若那个 URI 是旧版本存坏的名字，会一直沿用错误名字。
所以覆写前先调 `ensureFileName()` 校正（名字已正确时原生侧不做任何操作）。

**真机验证**（Pixel 7 / Android 15）：文件名 `中心主题_1.drawnix`，
后缀正确，且 URI 已被记住（下次保存静默覆写）。

### 决策：`silent` 与「有没有句柄」是两件事

`saveWithFeedback` 里曾经写成 `saveJSON(board, fileHandle, undefined, !fileHandle && isCapacitor())`：
**有句柄时 `silent=false`**，于是走「另存为」分支、每次都弹选文件夹界面。
用户报的「同一文件再点保存还是弹框」就是这个。

正确理解：

| 情况 | 该不该弹界面 | `silent` |
| --- | --- | --- |
| 有句柄（已关联文件） | 否，直接覆写 | `true` |
| 无句柄（首次保存 / 新建后） | 是，但要先弹改名框再选位置 | `true`（位置选择由 `saveFileSaf` 内部处理） |

也就是说在安卓上 `silent` 恒为 `true`——「让用户选位置」这件事
由 `saveFileSaf` 内部决定，不需要靠 `silent` 来表达。

### 决策：文件名扩展名只能拼一次

调用链上有两处会加 `.drawnix`：

1. `file-system.ts`：`fileName = \`${opts.name}.${opts.extension}\``
2. `native-files.ts` 的 `writeIntoDirectory`：`fileName = \`${baseName}.drawnix\``

两处都拼就成了 `xxx.drawnix.drawnix`（真实踩过）。

修法：`writeIntoDirectory` 写入前先剥掉已有的扩展名
（`baseName.replace(/\.drawnix$/i, '')`），两种来源都归一化后再拼。
这样调用方传「基名」还是「带扩展名的完整名」都不会出错。

### 决策：Android 保存改为「选文件夹」模式

**演进过程**（三种系统对话框都试过，这是唯一能同时满足的）：

| 用户诉求 | 创建文档 | 打开文档 | **选文件夹** |
| --- | --- | --- | --- |
| 能新建文件 | ✓ | ✗ | ✓ |
| 能看到已有文件（不撞名） | ✗ | ✓ | ✓ |
| 重名可覆盖、不偷偷加 `_1` | ✗ | ✓ | ✓ |
| 文件名可改 | ✗（按 MIME 改后缀） | ✗ | ✓ |

前两种都撞过墙：

- `ACTION_CREATE_DOCUMENT`：只给一个"新建文件"输入框，**看不到目录内容**，
  重名时系统自动加 `_1`，而且按 MIME 推导扩展名（`.json` / `.bin` 都踩过）
- `ACTION_OPEN_DOCUMENT`：能看到文件、能覆盖，但**没有新建入口**
  （一加 ColorOS 的 DocumentsUI 实测没有）

最终用 `ACTION_OPEN_DOCUMENT_TREE` 选一个文件夹，之后文件名完全由我们控制：
重名时在应用内询问用户是否覆盖，不静默替换也不改名。

**三个必须注意的实现细节**（都踩过）：

1. **tree URI 不能当文件 URI 处理**：`applyInitialUri()` 原本一律去查 `parent` 列
   往上找一级，但 tree URI 本身就是文件夹，这样会指到上一层甚至更外面，
   选择器于是从根目录开始。要先用 `DocumentsContract.isTreeUri()` 区分。

2. **tree URI 要转成 document URI 再传 `EXTRA_INITIAL_URI`**：
   部分 DocumentsUI 只认 document URI，直接传 `.../tree/...` 会被忽略。

3. **`ACTION_OPEN_DOCUMENT_TREE` 需要 `FLAG_GRANT_PREFIX_URI_PERMISSION`**：
   不加这个 flag，初始位置不被采纳（一加 ColorOS 实测）。

**取消必须不报成功**：用户在选文件夹界面点取消时什么都没写，
`saveJSON` 会返回 `canceled: true`。之前 `save-as-dialog` 没判断这个标志，
照样弹「已保存」——用户以为存住了，实际数据还在内存里。

**「首次保存」也要弹改名框**：系统选文件夹界面改不了文件名，
不在这一步问就没机会了。判断依据只能用 `appState.fileHandle`
（当前画布是否关联到具体文件），**不能用「记住过保存位置」**——
那是全局记忆、跨画布共享，新建的画布会被误判成「已保存过」而跳过改名。

### 决策：加「新建画布」，而不是只靠「清除画布」

**用户报的隐患**（真实存在，已确认）：

原来只有「清除画布」，它只清内容、**不动 `fileHandle`**。
于是「清空画布 → 点保存到本文件」会把空画布直接覆写进原文件，原内容永久丢失。

**所以「新建」必须比「清除」多做一件事**：

| 动作 | 清空内容 | 解除与原文件的关联 |
| --- | --- | --- |
| 清除画布（`openCleanConfirm`） | 是 | **否**（保留 fileHandle，行为不变） |
| 新建画布（`openNewConfirm`） | 是 | **是**（`fileHandle = null`） |

第 2 条才是真正防丢数据的那一半。新建后保存会走「另存为」语义产生新文件。

**实现要点**：

- 两态分开用 `openCleanConfirm` / `openNewConfirm`，不共用一个开关——
  它们文案与后果都不同，混用迟早出错
- 画布为空时新建**不弹确认框**（没什么可丢的，不打扰）；
  有内容才确认，防误点
- 菜单位置：「打开文件」之后、「保存到本文件」之前（符合「打开/新建 → 保存」的心智顺序）
- 双端共用：写在 `components/toolbar/app-toolbar/app-menu-items.tsx`，
  web / Electron / Capacitor 三个宿主同一份代码，平台差异只在
  `platform/` 里（铁律 1），这个功能不需要分平台

**验证**（`scripts/new-board-verify.js` 13 项）的关键是**先建立文件关联**：

```
首次保存 → 选择器调用 1 次（建立关联）
再保存   → 仍是 1 次（有关联则直接覆写）★ 前提条件
新建后保存 → 变成 2 次（关联已解除，要求新位置）★ 核心断言
```

★ 前提条件那条不能省：若它不成立，核心断言就是**假阳性**
（测试从没建立过关联，`fileHandle` 恒为 null，怎么改都「通过」）。
这一点是反向验证时发现的——去掉 `fileHandle: null` 测试居然没红。

**测试替身的坑**（两处，都会导致假阳性）：

1. `showSaveFilePicker` 的替身必须带 `getFile()`：
   browser-fs-access 每次保存前会 `await handle.getFile()` 校验，
   缺了它句柄被丢弃，每次都重新弹选择器
2. `createWritable()` 必须返回真正的 `WritableStream`：
   Blob 带 `stream()`，走的是 `blob.stream().pipeTo(writable)`，
   给 `{write, close}` 普通对象会直接抛错（表现为「保存失败，请重试」）

### 决策：中文输入「闪回」的最终修法（第三次才修对）

**前两次都没修到根上，这里记录完整的排查过程，避免重走。**

#### 现象（用户描述）

打字上屏那一瞬间，节点里其它文字全部消失，只剩刚打的那个字，约 0.3 秒后恢复。
**只在单行文字节点触发**，两行以上不会。

#### 定位过程（关键：靠真机数据，不靠猜）

本机浏览器**复现不出来**（CDP IME、16ms 采样、MutationObserver 都试过）。
最终通过 **adb 转发 WebView DevTools socket + CDP `Runtime.evaluate`**
直接在真机上执行 JS、逐帧采样，才拿到真相。
（DevTools 界面白屏，但底层 WebSocket 是通的，绕开界面反而更稳。）

#### 三个错误方向（都试过，都无效）

| 方向 | 为什么错 |
| --- | --- |
| 只在合成期间跳过外部同步 | 漏了「外部 text 比编辑器内部更旧」的时序 |
| `isStaleExternalText` 判定旧快照 | 视频证据显示闪回时出现的是**文字末尾**而非开头，不是回退 |
| 清 `clearElementSizeCache` + `board.onChange()` | 真机实测节点宽毫无变化（231→231），mind 的布局不走这条 |

#### 真因：`foreignObject` 的尺寸在编辑期间从不更新

plait 的 `TextManage.updateRectangle()` —— **唯一**会把 foreignObject 尺寸写对的地方
—— 只在**退出编辑时**调用一次（`edit()` 的 exitCallback 里）。

真机实测（Pixel 7 / Android 15）：

```
节点框 <g>        309 x 92      ← 三行的高度
foreignObject     195 x 20      ← 只有单行，且从未变化（300 帧采样恒定）
contenteditable   高度被内联样式定死 20px
```

于是文字换行后被 `overflow-y: auto` 裁掉，只看见最后一小段。

#### 最终修法（`packages/react-text/src/text.tsx`）

`syncForeignObjectSize()`：编辑期间用 **Range + 行聚类**量出真实行数，
把 foreignObject 的高度撑到够，并把尺寸补发给 plait 让它重排节点框。

三个必须注意的点：

1. **不能用 `scrollHeight`**：contenteditable 高度被定死，scrollHeight 恒等于 20
2. **行数要聚类**：Slate 把同一行拆成多个 span，`getClientRects()` 返回多个 rect，
   top 只差 1~2px。用「相差小于半行高视为同一行」聚类，否则会低估行数
3. **不要动宽度**：曾经把宽度撑到「不折行的自然宽度」，导致长文本永不折行、
   直接穿出节点框。宽度必须留给 plait 按 `fontSize × 34` 限制。

补发 `onChange` 的时机：用 `queueMicrotask`（当前任务后、绘制前）。
同步调用会挡住文字绘制（体感延迟）；`requestAnimationFrame` 又晚一帧以上
（实测节点框滞后 264ms）。防回环用「文字 + 宽 + 高」签名，只比文字会导致宽度变化时不再补发。

#### 遗留

文字显示仍有极轻微延迟（用户表示可接受）。节点框与文字已基本同步。

#### 补充：缩放画布会让闪回复现（已修）

修好之后用户发现一个规律：**放大到一定比例不闪，缩小到一定比例又闪**。

原因是我把**两个坐标系混用了**：

| 来源 | 坐标类型 | 是否随缩放变化 |
| --- | --- | --- |
| `Range.getClientRects().top` | 屏幕坐标 | 是 |
| `getComputedStyle().lineHeight` | 用户单位（固定 20px） | 否 |

聚类阈值原本是 `lineHeight * 0.5 = 10`（用户单位），却拿去比屏幕坐标的 top：

- 缩到 50% 时两行的屏幕 top 差只剩 10px，`10 < 10` 边界很脆
- 缩到 40% 时只剩 8px，**两行被判成同一行** → 行数低估 → 容器太矮 → 文字被裁
- 放大时行间距变大，阈值够用，所以「放大不闪」

修法：用 `foreignObject` 的「渲染高度 / height 属性」求出缩放比，
把阈值换算到屏幕坐标（`lineHeight × scale × 0.5`），聚类逻辑抽成
`text-sync.ts` 的 `countTextLines()`，用单测覆盖 25% / 30% / 40% / 50% / 100% / 200% 各档。
去掉缩放换算会让 3 条断言立刻变红（已反向验证）。

### 决策：真机调试开关（WebView inspect + IME 追踪）

中文输入「闪回」**在本机浏览器复现不出来**（CDP IME、16ms 采样、逐帧 MutationObserver 都试过），
只能靠真机现场数据。为此加了两层开关，默认全关、零开销。

**1. WebView 调试（`chrome://inspect`）**

Capacitor 在 release 包里默认**关闭** WebView 调试，
所以 `chrome://inspect` 只显示设备名、没有可 inspect 的页面。

`MainActivity.shouldEnableWebViewDebugging()` 支持两种开启方式：

```bash
adb shell setprop debug.drawnix.webview 1     # 运行期，需重启 App
gradle assembleRelease --project-prop drawenix.webviewDebug=true   # 构建期
```

用系统属性而不是永久打开：正式包不该带调试端口。
（`BuildConfig` 需要 `buildFeatures { buildConfig true }`，AGP 8 默认不生成。）

**2. IME 逐帧追踪（`platform/ime-trace.ts`）**

控制台执行开关，然后复现、再取日志：

```js
window.__DRAWNIX_IME_TRACE__ = true
// ...复现闪回...
copy(window.__DRAWNIX_IME_LOG__())
```

每帧记录：模型 topic 文字、DOM 文字、节点矩形、foreignObject 尺寸与滚动位置、
是否处于 composition。**「模型与 DOM 何时分叉、分叉时谁更短」就是定位闪回的关键。**

`Text` 组件由 plait 内部通过 `board.renderText` 实例化，我们传不了 prop，
所以用 `react-text/src/ime-trace-bridge.ts` 里 `globalThis` 上的一个槽位通信
（下层包不能反向 import 宿主，否则循环依赖）。未注册处理器时是纯空操作。

**已从用户录像（逐帧像素分析）确认的事实**，供后续排查参考：

| 帧 | 节点框右边界 | 文字右边界 | 内容 |
| --- | --- | --- | --- |
| 1–2 | 560 | 534 | 完整长文本 |
| 3–10 | **560（不变）** | **160** | **只剩末尾 4 字** |
| 11+ | 667（变宽） | 641 | 恢复 |

结论：闪回持续约 **267ms**；**节点框宽度不变、文字起点不动**（排除布局回流与滚动）；
显示的是**末尾**而不是开头（排除「回退到旧快照」这个假设）。

### 决策：中文输入「闪回」的真因是「用旧快照覆盖编辑器」

**这是同一问题被修了两次，第一次没修到根上。**

第一版（提交 `041870b`）只做了两件事：合成期间跳过外部同步 + 文字相同时不重建。
那能挡住一部分情况，但**没处理「外部 text 比编辑器内部更旧」这个核心时序**，
所以在真机上打字仍会闪回。

**真正的机制**（探针实测，`scripts/mobile-ime-*-` 系列脚本可复现）：

```
 17ms  model="AB"    dom="AB中"    ← plait 模型落后
239ms  model="AB中"  dom="AB中"    ← 约 220ms 才追上
```

IME 上屏时浏览器立刻把新字写进 contenteditable（DOM 是新的），
但 plait 要经过 `onChange → setTopic → 重新布局 → updateText`
才把新的 `text` prop 传回来。这 220ms 里，外部 `text` 是**旧快照**。

若此时拿它同步，`editor.children = [text]` 就把用户刚打的字抹掉——
用户看到「整段文字消失，只剩刚上屏的那个字」，约 0.3 秒后才恢复。

**为什么只在单行触发**：多行时 plait 走另一条更新路径（尺寸先变、模型追得更快），
那个时间窗几乎不存在。所以**只用多行节点测试等于没测**。

**修法**（`packages/react-text/src/text-sync.ts`）：

```ts
isStaleExternalText(external, internal)
  // 内部以外部为前缀且更长 → 外部是旧快照，忽略
  return internalText.length > externalText.length
      && internalText.startsWith(externalText)
```

只在「外部确实更新」时才同步。

**为什么把判定抽成独立文件**：`text.tsx` 会连带 import `slate-react` 与
`@plait/text-plugins`，单测环境跑不起来。这些判定是「闪回是否复现」的核心，
必须能独立验证 —— 见 `packages/react-text/src/ime-text-sync.spec.ts`（15 项）。

**验证方式**（重要）：浏览器里**复现不出**这个闪回（CDP IME、16ms 采样都试过），
所以不能靠「跑一遍没问题」来证明。改为：
1. 单测直接断言判定逻辑（去掉修复会让 3 条断言立刻变红 —— 已反向验证）
2. `scripts/mobile-ime-flash-verify.js` 断言「DOM 文字不得变短」，
   并记录模型滞后窗口（只报告，不判失败 —— 那是 plait 固有行为）

### 决策：Android「打开文件后保存」必须写回原文件

**用户报的问题**：打开一个 `.drawnix` 文件，再点「保存到本文件」还会弹框，
再点一次还是弹——"你根本没实现"。

**根因**：Android 上的打开走的是 `<input type="file">`。
它只给 JS 一个 `File` 对象，**拿不到 `content://` URI**。
所以 App 根本不知道这个文件在磁盘的哪里，保存时只能重新问位置。

**修法**：打开也走 SAF（`ACTION_OPEN_DOCUMENT`）：

```
pickOpenFile()  → 用户选文件 → 拿到 content:// URI + 持久读写授权
                → 把 URI 包成 saf-uri 类型的句柄塞进 File.handle
fileSave()      → 检测到 saf-uri 句柄 → 直接 writeToUri 覆写
                → 全程零弹窗
```

`File.handle` 是 browser-fs-access 的既有约定（Electron 的 NativePathHandle 也用它），
SAF 只是新增一种句柄类型 `{ __drawnixHandle: 'saf-uri', uri, fileName }`。

**三条保存路径的优先级**（`fileSave` 里）：
1. 有 `saf-uri` 句柄 → 直接覆写（打开过的文件，零 UI）
2. `silent` → `saveFileSaf`（首次选位置并记住，之后覆写）
3. 否则 → `saveFileToDevice`（分享面板，「另存为 / 导出」）

### 决策：Android「保存」用 SAF 记住位置，之后静默覆写

**用户要的效果**：第一次弹文件夹选保存地址，之后每次保存都静默写回那个地址，
不弹任何面板。而且选出来的文件必须是用户能自由管理的（能剪切、能删除）。

**Android 的硬限制**（逐个查证过，别再试探）：

| 方案 | 结论 |
| --- | --- |
| `Share.share()` | ✗ 分享面板，**不返回落地路径**，无从"记住位置" |
| `Directory.External`（`getExternalFilesDir`） | ✗ 能静默写，但落在 `Android/data/<包名>/files/`，**用户访问不到**，文件连剪切/删除都做不了（这个方案已被用户否掉） |
| 公共 `Documents` / `ExternalStorage` | ✗ Android 11+ 无权写入（要 `MANAGE_EXTERNAL_STORAGE`，上架会被拒） |
| 现成的 Capacitor 插件 | ✗ `@capawesome/capacitor-file-picker` 只能"选文件"，不能"保存文件" |
| **SAF（`ACTION_CREATE_DOCUMENT`）** | ✓ 原生实现，见下 |

**最终方案：自己写原生插件** `android/app/src/main/java/com/drawnix/app/DrawnixSafPlugin.java`

- `pickSaveFile()`：`ACTION_CREATE_DOCUMENT` 让用户选位置，返回 `content://` URI，
  并调用 `takePersistableUriPermission` 申请**跨重启持久授权**
- `writeToUri()`：直接对该 URI 覆写（`openOutputStream(uri, "wt")`，
  `"wt"` 的 t 是 truncate——不截断的话新内容比旧的短会留下尾部垃圾）
- `canWrite()`：保存前探一下授权是否还有效（用户可能删了/移动了文件）

JS 侧 `platform/native-files.ts` 的 `saveFileSaf()`：

```
有记住的 URI 且还能写 → 直接覆写（零 UI）
否则 → 弹系统保存对话框 → 记住 URI → 写入
```

URI 存在 `localStorage` 的 `drawnix_saf_save_uri`。

**为什么不用 Capacitor 官方 Filesystem 写 SAF URI**：它只接受枚举目录，
不支持 `content://`，所以必须走原生。

> 浏览器里没有这个插件（`Capacitor.getPlatform() !== 'android'`），
> `saveFileSaf` 会降级成分享面板，保证 web 预览不报错。

### 决策：安卓中文输入「闪回」的根因与修法

**现象**（用户反馈）：安卓上打中文，字上屏那一瞬间节点里**其他文字全部消失**，
只剩刚打的那个字，约 0.3 秒后恢复。节点宽度不变，且只在单行时明显。

**根因**：`packages/react-text/src/text.tsx` 里有个 `useEffect`，
当外部 `text` prop 变化时执行 `editor.children = [text]; editor.onChange()`，
把整棵 Slate 子树推倒重建。

而 IME 合成期间 plait 会反复用 `getSize()` 的尺寸回调 `onChange`
（`plait-common` 里那句注释 "invoking onChange asap to avoid blinking on typing chinese"
就是上游为此打的补丁），于是 `text` 每次都被当成"外部变更"回写，
触发一次整子树重建 → 视觉上就是闪回。

**修法**（两处，缺一不可）：

1. 用 `composingRef` 标记 IME 合成中，合成期间**跳过**外部同步。
   用 ref 而不是 state：这个标记只在事件里读写，不需要触发重渲染。
   `compositionend` 后用 `queueMicrotask` 再放开——浏览器在 end 之后还会补一次
   input 事件，同步放开会让那次输入又被当成外部变更。
2. 加 `isSameTextContent()` 比较：文字没变只是引用变了时不重建子树。
   plait 每次尺寸变化都会重建 topic 对象，引用必然不同。

### 决策：保存反馈与文件类型过滤

- 「保存到本文件」原来用 `if (!appState.fileHandle) return null` 隐藏自己。
  **安卓永远拿不到句柄**（每次保存都是新文件），所以这个菜单项在安卓上
  点一次就永久消失。改为：无句柄时语义等同另存为，始终可用。
- 保存成功给 Toast：桌面/浏览器 `已保存`，安卓额外提示"已通过系统保存面板保存"。
- 打开文件加 `extensions: ['drawnix']`，对话框里不再混着图片/压缩包。

### 决策：节点复制/粘贴（移动端的"改变层级"）

用户想要"拖拽节点改变层级"。实测发现 **drawnix 两端都没接入 plait 的 mind 拖拽链路**
（`detectDropTarget` / `drawFakeDragNode` 等一个都没调用），所以这不是"移动端未适配"，
而是从未实现。长按拖拽的落点判定尝试后未能稳定跑通，改用**剪切/复制 + 粘贴为子节点**
达到同样效果，且实现更可靠。

实现要点（`platform/node-clipboard.ts`）：

- 剪贴板放**内存**，不用系统剪贴板：移动端没有 Ctrl+C/V，也拿不到稳定的原生读取权限
- 用 plait 的 `buildClipboardData`（坐标平移到锚点）而不是 JSON 深拷贝，
  否则粘贴会跑到很远的位置
- 插入用 `board.pathRef` + `Transforms.insertNode`：
  **每次插入后同级下标都会变**，复用固定路径只有第一个元素能插对
- 克隆时**必须把 `type` 归一成 `mind_child`**：复制根节点时它的 type 是 `mind`，
  直接插到别人下面会被 plait 当成独立根节点渲染
- 按钮放在**选中节点时出现的快捷条**里，不放底部工具栏：
  点按过程中 plait 会清空 selection，底部工具栏读到的选中态不可靠，
  粘贴容易落到根层级。快捷条里的 `mindTarget` 是确定的。

### 决策：保存要给反馈，而且「取消」不能说成「已保存」

**问题**：用户按 Ctrl+S 之后画布毫无变化，不知道到底存没存成。

**根因两层**：

1. 保存有三个入口——菜单、`mod+s`、`mod+shift+s`——**只有菜单那条挂了 toast**，
   两个快捷键路径在 `.then()` 里只更新 `fileHandle`，没有任何可见反馈。
2. 只靠 `fileHandle` 判断不出「写没写」。用户取消时 `fileSave` **故意保留旧句柄**
   （否则「保存」会降级成「另存为」，那是明显的退步），
   于是「取消」和「成功覆写」拿到的句柄一模一样。

**修法**：

- `fileSave` 的返回值从 `FileSystemHandle | null` 改成 `{ handle, canceled }`。
  句柄语义不变，只是把「取消」这个信号显式带出来。
- 浏览器分支把 `showSaveFilePicker` 抛的 `AbortError` 收成 `canceled: true`。
  以前这个 rejection 直接冒到调用方：`.then()` 不执行、控制台报未捕获异常，
  而「取消」和「写失败」看起来完全一样。
- 三处入口统一走 `data/save-feedback.ts`（`saveWithFeedback` / `saveAsWithFeedback`），
  三条语义分开：成功 →「已保存」+ 文件名；取消 → 不提示也不报错；抛异常 →「保存失败」。
  提示里带文件名是因为用户需要确认"存到哪了"。

**注意**：`mod+s` 在文本编辑态下**不触发**（plait 只在非编辑态处理这个快捷键）。
这是合理的——正在打字时不该被抢走——但写验证脚本时容易踩：
点一下节点就进了编辑态，再按 Ctrl+S 什么都不会发生。

### 决策：桌面端记住上次保存的文件夹

**问题**：`showSaveDialog` 的 `defaultPath` 写死 `app.getPath('documents')`，
常用目录每次都要重新翻一遍。

**修法**：`apps/desktop/main.js` 把上次落盘的目录记在
`userData/save-location.json`（**不用 localStorage**：渲染进程在 `file://`
下的存储随时可能被清，而且这份记忆跨窗口/跨会话都该有效）。

- 落盘**成功之后**才记 —— 写失败时不该把一个"看起来成功"的位置记下来
- 读出来先 `fs.stat` 确认还是目录；用户删了/换了机器同步过来就退回文档目录
- 记忆失败（磁盘只读之类）只 warn，不影响本次保存

### 决策：空格进编辑，光标落在文字末尾

**用户反馈两条，其实是同一个动作的两半**：按空格没反应；进去之后原有文字被全选。

**根因**（都在 plait 内部）：

1. plait 的 mind 快捷键用 `!isVirtualKey(event) && !isSpaceHotkey(event)` 判断
   "要不要进编辑"。空格被显式排除，所以既不进编辑也不输入空格；
   而 core 的 `withHandPointer` 还会对空格 `preventDefault()`（空格是临时抓手），
   浏览器也不会补一个空格。**按下去什么都不发生。**
2. `TextManage.edit()` 用 `Transforms.select(editor, [0])` 设选区 ——
   那是"选中第一个顶层节点"，在单行段落里等价于**整段全选**。
   接着输入的第一个字把原文整个替换掉；想追加得先按 End，多一步。

**修法**：`plugins/with-enter-edit-with-space.ts` 包装 `board.keyDown`，
选中单个有 TextManage 的元素时空格 → 吃掉按键、`edit()`、再把选区收到 `Editor.end()`。

- **双击和字母键保持原样**（全选）。想"替换整段"时那个行为是对的，
  空格只是补一条"追加"的路，不是把原有交互改掉
- 用 `getTextManages()` 而不是 `getFirstTextManage()`：后者找不到时会
  `console.warn`，而"选中的是图片"属于正常情况，每次按空格刷一条警告是噪音
- 没有任何可编辑目标时**必须把事件交回** `keyDown` —— 空格在画布上还是临时抓手
- 触屏上 `edit()` 内部用 `setTimeout` 设选区，会把全选盖回来，
  所以要补一次 `setTimeout(() => collapseCaretToEnd(...), 0)`

### 决策：画笔模式给显式黑色笔尖光标

**问题**：用户反馈进画笔模式后光标"先是黑的，马上变成白色（看不见）"，
白色画布上找不到笔尖。

**根因**：`packages/drawnix` 里原先**没有画笔专属光标**，落到了 `@plait/draw` 的兜底规则：

```scss
.plait-board-container:not(.pointer-text):not(.pointer-selection):not(.pointer-hand)
  .board-host-svg { cursor: crosshair; }
```

系统 `crosshair` 以白色为主、只有极细的黑边，在白底上几乎和背景融在一起，
并且十字本身不指示落笔点。

**修法**：`styles/index.scss` 给四个画笔型 pointer（`feltTipPen` / `nibPen` /
`artisticBrush` / `markerHighlight`）配同一个黑色笔尖光标 SVG，
**自带白色描边打底**（深色 / 星空主题下也看得见），热点定在笔尖 `2 2`。

- 只照顾 `feltTipPen` 会留同样的坑：另外三个 pointer 目前没接进工具栏，
  但一旦接进来又会退回"看不见"
- **橡皮擦的圆形光标不能被覆盖**（它有独立语义，热点在中心 `10 10`）
- 截图抓不到 CSS 光标（光标不进页面像素），验证脚本读的是
  `getComputedStyle(...).cursor` 的真实计算值

## 五、构建环境

### JDK 版本

Capacitor 7 的 Gradle 配置要求 **JDK 21**，JDK 17 会失败。
本机装的是 `C:\Program Files\Microsoft\jdk-21.0.13.102-hotspot`。

### Gradle 下载失败

`gradlew` 会去下载 Gradle 发行版，国内网络经常 TLS 中断。
`scripts/android-build.js` 里的 `findLocalGradle()` 会优先使用
`~/.gradle/wrapper/dists` 下已解压且带 `.zip.ok` 标记的版本。

**注意**：AGP 8.x 不兼容 Gradle 9，脚本里只接受 `gradle-8.*`。

### local.properties 的反斜杠

Windows 路径 `C:\Users\...` 里的 `\U` 是 Java properties 的非法转义，
会导致 `java.io.IOException: 文件名、目录名或卷标语法不正确`。
**必须用正斜杠**：`sdk.dir=C:/Users/PC/AppData/Local/Android/Sdk`

### Android SDK 版本

本机只装了 platform 36，所以 `android/variables.gradle` 里
`compileSdkVersion` / `targetSdkVersion` 都设成 36（原模板是 35）。

### Electron 下载

需要镜像：
```powershell
$env:ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'
$env:ELECTRON_BUILDER_BINARIES_MIRROR='https://npmmirror.com/mirrors/electron-builder-binaries/'
```

### 图标尺寸

`electron-builder` 要求 Windows 图标至少 256×256。上游的 `favicon.ico` 只有 32×32，会直接报错。现用 1700×1700 的 PNG。

### 打包产物的去向与"旧包陷阱"

**两个输出目录，别搞混**：

| 目录 | 谁写 | 内容 |
| --- | --- | --- |
| `dist/desktop/` | `electron-builder`（由 `electron-builder.json` 的 `directories.output` 决定） | 完整产物：exe、`.blockmap`、`win-unpacked/`、`builder-debug.yml` |
| `release/` | 我们的脚本 | 只放**给人下载的那几个文件**（桌面 exe + Android apk） |

**踩过的坑**：`release/` 原来靠人工从 `dist/desktop/` 复制。结果出现过
「`release/` 里的 exe 还是上周打的，但看起来一切正常」——
发给别人装的是旧版，没有任何报错。

**现在的做法**：`scripts/desktop.js` 打包完自动收口（`publishToRelease`），
与 `scripts/android-build.js` 的行为对齐。两个关键细节：

1. **按构建开始时间筛**（`mtimeMs >= buildStartedAt`），
   而不是把 `dist/desktop/*.exe` 全搬。否则改了版本号重新打包后，
   上一版的 exe 会被一起复制进去，还是分不清哪个新。
   留了 1 秒余量，因为有些文件系统时间戳精度只到秒。
2. **排除 `*.__uninstaller.exe`**。NSIS 打包时会生成
   `Drawnix-x.y.z-win-x64.__uninstaller.exe`，那是嵌进安装包的卸载器，
   不是给用户的产物。

### 打包时看不到下载进度 ≠ 没缓存

`electron-builder` 日志里的 `downloaded label=electron progress=100%`
在有缓存时也会打印——它是"从缓存解出"的意思，不代表真的走了网络。
缓存位置：

```
%LOCALAPPDATA%\electron\Cache                              # electron-vXX-win32-x64.zip
%LOCALAPPDATA%\electron-builder\Cache\{nsis,nsis-resources,7zip,icons}
```

判断"要不要设镜像"看这两个目录在不在、有没有对应版本，而不是看日志。

### Windows 下 `win-unpacked` 改名会失败（可忽略）

打包时可能看到：

```
directory rename failed, retrying ... code=EPERM
directory rename failed repeatedly; falling back to copy+delete
```

原因是上一次的 `win-unpacked/Drawnix.exe` 还在被占用（杀软扫描、
或者有窗口没关干净）。electron-builder 会自动降级成"复制 + 删除"，
**最终产物是正确的**，不用管。若反复失败且产物异常，先确认没有 Drawnix 进程在跑。

## 六、测试脚本的坑

写 Playwright 验证脚本时踩过的：

| 坑 | 表现 | 解法 |
| --- | --- | --- |
| 无限画布坐标 | `board-host-svg` 的 boundingBox x 为负，鼠标点空 | 用 `.viewport-container` 算中心 |
| 工具状态持久化 | 上次测试停在绘制模式，下次拖拽行为异常 | `localStorage.clear()` + reload |
| 节点属性名 | `[plait-mindmap="true"]` 匹配不到 | 实际是 `<g plait-mind="true">` |
| 节点计数 | 数 `[plait-mind]` 恒为 1 | 所有节点在同一 `<g>` 内，要读数据模型 |
| 数据模型类型 | 根是 `mind`，子节点是 `mind_child` | 用 `type.startsWith('mind')` |
| 串行场景污染 | 场景 2 单独跑通过、串起来失败 | 每个场景用独立 page/context |
| 环境变量 | `ELECTRON_RUN_AS_NODE=1` 让 Electron 退化成纯 Node | 启动前 `delete env.ELECTRON_RUN_AS_NODE` |
| 导出的 PNG 坐标换算 | 用 `viewBox` 宽高算统一缩放，节点位置整体错位 | 上游把「含 padding 的 viewBox」塞进「不含 padding 的 canvas」，**横竖比例不相等**，要分别算 `scaleX/scaleY` |
| 1 倍截图量不出亚像素 | `|上留白-下留白|` 恰好落在 1~2px 量化误差内，判定不稳 | 用 `deviceScaleFactor: 4`，与应用内 4 倍导出用同一把尺子 |
| 文字几何用 DOM 量不准 | `Range` / `getBoundingClientRect` 返回**行盒**，换行后和字形框不一致 | 要「字形」就光栅化成 canvas 数深色像素的 bbox |
| 直接删 toast 的 DOM | 断言"第二次保存没有提示" | **在 React 背后删节点会破坏它内部状态**：组件记着"已渲染过"，后续 `showToast` 更新到同一位置，再也测不到新 toast。改用"等它自然消失"（`waitForSelector` 反向） |
| 两次提示文案相同 | 保存两次文件名一样，DOM 毫无变化，`MutationObserver` 也区分不出 | 同上：先等前一条消失，再触发第二次，"是否存在"才是可靠判据 |
| 测试替身的 `createWritable` 复用流 | 第二次保存抛 `Destination stream closed` | 真实 `FileSystemWritableFileHandle` **每次都给新流**。替身要每次 `new WritableStream(...)` |
| 测试替身的 `createWritable` 返回普通对象 | 抛 `parameter 1 is not of type 'WritableStream'` | browser-fs-access 走 `blob.stream().pipeTo(writable)`，必须返回**真** `WritableStream` |
| 点击节点就进编辑态 | Ctrl+S 保存快捷键测不到 | 单击思维导图节点会让 plait 直接进文本编辑，而编辑态下 plait 不处理 `mod+s`（合理）。测保存时把鼠标移到**空白处**，不要点节点 |
| 保存后测"再来一次" | 状态看起来卡住 | 取消/成功后 `fileHandle` 的语义不同，要先确认上一次真的收尾了（见 `web-save-feedback-verify.js` 的断言顺序） |
| PowerShell 读 UTF-8 文件 | 中文全变乱码，误判"缺 i18n key" | `Get-Content` 默认按本地代码页（GBK）。用 `[System.IO.File]::ReadAllText($p, [System.Text.Encoding]::UTF8)` |
| 打包产物想验证是否含新代码 | 手工解包后凭印象判断 | `npx asar extract app.asar <dir>` 后**逐条 grep 特征字符串**（i18n key、CSS 选择器、函数名），别只看文件时间 |

## 六点五、导出图片的文字不居中（Windows 反馈，已修）

**现象**：软件里显示正常，导出 PNG/SVG 后文字在节点框里整体**向下偏**；
另存为的默认文件名是一串数字（`1795922226394.drawnix`）。

### 根因：克隆 DOM 时丢了类选择器上的样式

`@plait/core` 的 `toImage` / `toSvgData` 不是「重新画」，而是
`cloneNode(true)` 克隆真实 SVG 再序列化。克隆体**脱离了样式表**，
只剩①元素自带的内联样式 ②`inlineStyleClassNames` + `styleNames` 补的那部分。

而 `.plait-text-container` 的字号/行高/min-height 全在
`packages/react-text/src/styles/index.scss` 的类选择器里：

```scss
.plait-text-container { font-size: 14px; line-height: 20px; min-height: 20px; }
.root .plait-text-container { font-size: 18px; line-height: 25px; min-height: 25px; }
```

历史代码只内联了 `position`，于是导出后容器退化成浏览器默认的
`font-size: 16px` + `line-height: normal`：

| 属性 | 应用内 | 导出后 |
| --- | --- | --- |
| font-size | 14px / 18px | **16px** |
| line-height | 20px / 25px | **normal** |
| min-height | 20px / 25px | **0px** |
| font-family | 系统栈 | **"Times New Roman"** |

行盒被更大的 strut 撑高、基线跟着下移，字形整体下沉。
**像素实测**（4 倍导出）：子节点文字下偏 **2.13 用户单位 ≈ 8.5px**；
补上 `font-size` 后回到 0.13，与软件内一致。

逐属性消融结论（`font-size` 是主因，`line-height` 次之）：
`font-size` → 0.13u、`line-height` → 1.13u、`min-height` 单改 → 2.13u（无效）。

### 修法

`utils/common.ts` 导出 `EXPORT_STYLE_OPTIONS`（`inlineStyleClassNames` +
完整的 `TEXT_CONTAINER_STYLE_NAMES`），**PNG 和 SVG 两条路径共用同一份**。
只改 `boardToImage` 不改 `getSvgBlob` 的话，SVG 依然是歪的。

> 顺带发现原配置 `.extend,.emojis,.text` 配的是 `styleNames: undefined`，
> 上游 `(styleNames || [])` 是空数组——**这条配置从来没生效过**，属于死配置。

### 文件名：两个地方都要改

- `.drawnix` 另存为：`data/json.ts` 的 `getRootNodeName()`
- **导出图片**：`utils/image.ts` 里原本硬编码 `drawnix-${Date.now()}`，
  只修前者的话导出的 PNG/SVG 还是时间戳。统一走 `getExportBaseName()`

### 为什么"在软件里显示正常"不代表导出也正常

这是最容易误判的地方：画布里的文字复用的是**样式表**，
导出复用的是**克隆体 + 内联样式**。两者是两条渲染路径。
判断导出是否正确，必须真的把产物打开看，或在测试里光栅化后数像素。

## 七、格式检查的既有问题

`npm run format:check` 在 Windows 上会报 **182 个文件**格式错误（实测，全仓 199 个文件）。

**主因**：`core.autocrlf=true` 检出为 CRLF，而 oxfmt 期望 LF。
仓库没有 `.gitattributes` 管行尾，所以无解。
上游 CI 在 Ubuntu 上跑（LF 检出），从未暴露。

**这是既有问题，与功能改动无关，不要试图"修复"它**
（除非另开一个专门统一行尾的任务——那会污染整个 diff）。

**但注意例外**：新增或**修改过**的文件应保持真正的格式正确。
判断某个文件是"真格式问题"还是"仅 CRLF 差异"的方法（Windows PowerShell 可用）：

```powershell
# 建临时目录，只放待查文件（不要把 .oxfmtrc.json 拷进去，
# 否则它自身的 CRLF 会一直出现在报告里，污染判断）
$tmp = ".fmtcheck-tmp"
New-Item -ItemType Directory -Force -Path $tmp | Out-Null

$f = "packages\drawnix\src\drawnix.tsx"
$content = (Get-Content $f -Raw) -replace "`r`n", "`n"
[System.IO.File]::WriteAllText((Join-Path $tmp (Split-Path $f -Leaf)), $content)

# 用项目根的配置检查临时目录
npx oxfmt --check --config .oxfmtrc.json $tmp

Remove-Item $tmp -Recurse -Force
```

- 有报错 → 真实格式问题，`npx oxfmt <文件>` 修掉
- 显示 "All matched files use correct format" → 仅 CRLF 差异，不用管

**已修过的文件**（都是本 fork 新增或改过的）：
`mind-node-shortcuts.tsx`、`mobile-verify.js`、`startup-profile.js`、
`icons.tsx`、`drawnix.tsx`、`keyboard-inset.ts`、`text-editing.ts`、
`mobile-keyboard-viewport.tsx`、`env.ts`、`mobile-keyboard-layout-verify.js`、
`edit-text-button.tsx`、`save-as-dialog.tsx`、`json.ts`、`mobile-save-as-verify.js`、
`with-mobile-hide-builtin-add.ts`、`text.tsx`、`node-clipboard.ts`。

## 八、安全设计（不要削弱）

桌面端渲染进程的配置是有意为之：

```js
contextIsolation: true,
nodeIntegration: false,
sandbox: true,
```

preload 只暴露三个方法：`openFile` / `saveFile` / `openExternal`。

外链在**两处**拦截：
- `setWindowOpenHandler`：拦 `target="_blank"` 和 `window.open`
- `will-navigate`：拦页内导航（比如用户插入的超链接被点击）

两处都要保留，少一处就会出现"点链接把应用窗口导航走"。
`desktop-smoke.js` 有对应断言。
