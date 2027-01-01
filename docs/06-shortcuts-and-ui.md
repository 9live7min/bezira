# Vector 桌面工作区、快捷键与插件 SDK 指南

**文档编号**：Deliverable 20 (`docs/06-shortcuts-and-ui.md`)  
**覆盖模块**：`apps/web/`、`apps/desktop/`、`packages/plugin-sdk/`、`plugins/*`

---

## 1. 专业桌面工作区结构

界面严格遵循高信息密度、极简工程化桌面设计语言（禁用大圆角营销卡片、无意义渐变与装饰性仪表盘），由以下功能区组成：

1. **顶部栏与多文档标签页（`TopBar` + `vec-tabs-strip`）**：
   - 文件菜单：新建/打开/保存 `.gfxproj`、导入 SVG / PDF（研究原型）/ Figma Bridge、导出 SVG / PNG / HTML / CSS 变量 / DTCG Design Tokens / Figma Bridge。
   - 撤销/重做按钮、13 种矢量/画布工具切换栏（选择、画板、矩形、椭圆、多边形、星形、线段、箭头、钢笔、铅笔、文本、抓手、缩放）。
   - 工作室开关：程序化生成面板（`ProceduralPanel`）、可折叠节点编辑器（`NodeGraphEditor`）、本地视觉探索（`ExplorationModal`）、MCP 服务管理（`McpManagerModal`）、插件管理（`PluginManagerModal`）、AI 修改审阅抽屉（`AiReviewBar`）、守护进程连通状态指示灯。
   - 外观与工具：缩放菜单、深浅主题切换、中英文切换、快捷键配置面板、命令面板（`Ctrl+K`），以及支持脏标记（`•`）与新建/关闭的多文档标签页栏。
2. **左侧面板（`LeftDock`，可折叠并支持拖拽调宽）**：
   - **页面管理**：多页面新增、切换、双击重命名。
   - **图层树（Layers）**：名称搜索、类型过滤（全部/画板/形状/文本）、层级缩进、锁定位/显隐切换、拖拽重排、右键上下文菜单。
   - **组件与资产面板（Assets）**：主组件与变体集快速浏览与拖放/插入实例。
3. **中央工作区（`InfiniteCanvas` + 可折叠程序化/节点编辑区）**：
   - 无限画布：鼠标中心平滑缩放与平移、标尺（`Ruler`）、像素网格与布局网格覆盖层、智能参考线与吸附、直接绘制与画布内渐变/变形控制柄。
   - 左侧可折叠 `ProceduralPanel` 与底部可折叠 `NodeGraphEditor` 共享同一 `DocumentStore`。
4. **右侧属性检查器（`RightDock`）**：
   - 位置/尺寸/旋转/倾斜（Skew）/9 点变换中心枢轴（`PIVOT_POINTS`）/重复上次变换（`repeatLastTransform`）、对齐分布（含对齐画板/选区/关键对象 `KEY_OBJECT` 与智能整理 Tidy Up）。
   - 专属区块：`VectorEditPanel`（布尔运算、节点与路径工具）、`AutoLayoutPanel`（Auto Layout + Constraints + Layout Grids）、外观（多重填描、OKLab/OKLCH/HEX 色值、自由/网格渐变、带 `rasterDpi` 提示的栅格效果）、排版与 `ExperimentalTypeSection`、`ImageAndPrintPanel`（非破坏性调色 + 13.2 印刷纹理）、`DesignSystemPanel`（组件/变体/变量模式）。
5. **底部状态栏（`StatusBar`）**：
   - 实时缩放百分比（点击重置 100%）、世界坐标 `X / Y`、选中数量、文档版本号 `vN`、最近操作来源（`human`/`mcp`/`script`/`plugin`）、错误信息快速清除、以及网格/布局网格/标尺/对象吸附/像素吸附开关。

---

## 2. 主题、多语言与数学表达式输入

- **深浅色主题**：基于 `apps/web/src/styles/tokens.css` 的 CSS 自定义属性实现 `dark` 与 `light` 双主题一键切换。
- **国际化（`i18next` + `react-i18next`）**：内置 `zh-CN`（简体中文）与 `en-US`（English）完整词典（`apps/web/src/i18n/resources.ts`），支持运行期无刷新切换并易于扩展第三语言。
- **数值拖动与安全数学表达式（`NumericExprInput` + `evalMathExpr`）**：
  - 属性输入框采用自研递归下降算术解析器（**绝不使用 `eval()` 或 `new Function()`**），支持 `+`、`-`、`*`、`/`、正负号、括号 `()` 及尾部 `px` 单位（例如输入 `100+24*2` 或 `(800-48)/2px` 后按 `Enter` 自动求值）。
  - 标签拖拽调值（Scrubbing）：按住字段标签左右拖动实时调参，配合 `Shift`（10× 步进）或 `Alt`（0.1× 精细微调）；键盘 `ArrowUp`/`ArrowDown` 同样支持 `Shift` 10× 步进。

---

## 3. 快捷键总表与自定义冲突检测（`KeymapStore`）

快捷键由 `apps/web/src/keymap/KeymapStore.ts` 管理并持久化至 `localStorage`（键 `vector:keymap:v1`），可在 **快捷键面板（`ShortcutsModal`）** 中搜索、重新绑定、冲突检测/自动互换（`swapOnConflict`）或一键恢复默认。*(注：`Mod` 在 Windows 上对应 `Ctrl`，macOS 上对应 `Cmd`。)*

### 3.1 工具快捷键（`tool`）

| Action ID | 功能 | 默认快捷键 |
|---|---|---|
| `tool.SELECT` | 选择工具 (Select) | `V` |
| `tool.FRAME` | 画板/容器工具 (Frame) | `F` |
| `tool.RECTANGLE` | 矩形工具 (Rectangle) | `R` |
| `tool.ELLIPSE` | 椭圆工具 (Ellipse) | `O` |
| `tool.POLYGON` | 多边形工具 (Polygon) | `Y` |
| `tool.STAR` | 星形工具 (Star) | `S` |
| `tool.LINE` | 线段工具 (Line) | `L` |
| `tool.ARROW` | 箭头工具 (Arrow) | `A` |
| `tool.PEN` | 钢笔工具 (Pen) | `P` |
| `tool.PENCIL` | 铅笔工具 (Pencil) | `B` |
| `tool.TEXT` | 文本工具 (Text) | `T` |
| `tool.HAND` | 抓手平移 (Hand) | `H` |
| `tool.ZOOM` | 缩放工具 (Zoom) | `Z` |

### 3.2 编辑、图层、视图与全局文档快捷键

| Action ID | 功能 | 默认快捷键 |
|---|---|---|
| `edit.undo` | 撤销 | `Mod+Z` |
| `edit.redo` | 重做（同时全局兼容 `Mod+Shift+Z`） | `Mod+Y` |
| `edit.copy` | 复制（含跨文档 `@vector/clipboard/v1` 依赖包） | `Mod+C` |
| `edit.paste` | 粘贴 | `Mod+V` |
| `edit.duplicate` | 快速复制 | `Mod+D` |
| `edit.repeatTransform` | 重复上次变换 | `Mod+Alt+D` |
| `edit.group` | 编组 | `Mod+G` |
| `edit.ungroup` | 解组 | `Mod+Shift+G` |
| `edit.delete` | 删除选中（同时支持 `Backspace`） | `Delete` |
| `edit.selectAll` | 全选当前画页对象 | `Mod+A` |
| `layer.mask` | 切换蒙版 (Alpha Mask) | `Mod+Alt+M` |
| `layer.createComponent` | 创建主组件 (Create Component) | `Mod+Alt+K` |
| `view.zoomFit` | 适应画布 | `Shift+1` |
| `view.zoom100` | 缩放至 100% | `Shift+0` |
| `view.palette` | 打开/关闭命令面板 | `Mod+K` |
| `view.shortcuts` | 打开/关闭快捷键面板 | `Shift+?` |
| *(内置全局)* | 新建文档 / 打开工程 / 保存工程 | `Mod+N` / `Mod+O` / `Mod+S` |

---

## 4. 插件系统与 TypeScript SDK 快速入门（`@vector/plugin-sdk`）

Vector 独立设计与实现了一套权限可控的插件系统（**不未经验证宣称直接兼容现有 Figma 插件**）。

### 4.1 2-Hop 安全沙箱模型与权限清单

1. **清单规范（`vector-plugin.json`）**：
   - `apiVersion`: 必须匹配宿主 `"1.0"`（不兼容版本由 `validatePluginManifest` 拒绝并返回 `API_INCOMPATIBLE`）。
   - `permissions`：最小权限声明，可选值严格限定为 `doc:read`、`doc:write`、`ui:panel`、`export`、`storage:local`。未声明对应权限时调用 `vector.*` API 会抛出 `PERMISSION_DENIED` 并回滚当次运行。
2. **双跳隔离运行时**：
   - **插件逻辑 VM（`PluginSandboxHost`）**：运行在独立 `quickjs-emscripten` WASM 运行时（默认 `32 MB` 内存、`512 KB` 栈、`5000 ms` 超时、`5000` ops 上限），通过 `vector.*` API（`getDocInfo`、`queryNodes`、`createShape`/`Frame`/`Text`/`Path`、`updateNode`、`deleteNode`、`commitBatch`、`storage`、`requestExport`、`ui`）与 `DocumentStore` 交互，所有写操作以 `actor: 'plugin'` 提交并进入统一历史栈。
   - **插件 UI 面板（`PluginUiBridge`）**：渲染于 `<iframe sandbox="allow-scripts">`（严格 CSP：`default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:;`），经注入的 `window.vectorUi` 与宿主消息网关通信。

### 4.2 `vector-plugin` CLI 工具链

`packages/plugin-sdk/src/cli.ts` 提供独立开发、构建与打包命令行：
- **开发热重载监听**：`npx vector-plugin dev ./plugins/my-plugin`（监听 `src/` 与 `vector-plugin.json` 变更自动重编）
- **生产构建**：`npx vector-plugin build ./plugins/my-plugin`（调用 `esbuild` 打包为 `dist/index.js` IIFE 模块）
- **校验并打包 `.vplugin`**：`npx vector-plugin pack ./plugins/my-plugin --out my-plugin.vplugin`（生成带 SHA-256 校验与 gzip 压缩的 `vector-plugin-bundle/v1` 分发包）

### 4.3 5 个真实内置示例插件

仓库 `plugins/` 目录下已完整实现并预构建以下 5 个真实可用插件（均含源码、UI 面板与构建产物）：

| 插件 ID | 路径 | 权限声明 | 核心功能 |
|---|---|---|---|
| `vector.geometric-composer` | `plugins/geometric-composer/` | `doc:read`, `doc:write`, `ui:panel`, `storage:local` | 生成可调参数的同心圆环（`rings`）、模数网格（`grid`）与放射星阵（`radial-star`） |
| `vector.experimental-type-lab` | `plugins/experimental-type-lab/` | `doc:read`, `doc:write`, `ui:panel` | 生成波形文字（`wave`）、放射文字环（`radial`）与错位级联（`stagger`）实验排版 |
| `vector.palette-extractor` | `plugins/palette-extractor/` | `doc:read`, `doc:write`, `ui:panel`, `storage:local` | 分析选中图层或画页填描色值，在画布生成带 OKLCH 标签的色板条 |
| `vector.batch-layer-ops` | `plugins/batch-layer-ops/` | `doc:read`, `doc:write`, `ui:panel` | 批量重命名（前后缀/正则）、顺序编号、批量锁定/解锁、批量透明度与批量对齐 |
| `vector.svg-batch-bridge` | `plugins/svg-batch-bridge/` | `doc:read`, `doc:write`, `export`, `ui:panel` | 将节点规范化导出为 SVG（`prepare-export`）及批量导入 SVG 路径片段（`import-snippets`） |
