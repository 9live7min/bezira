# Vector 技术调研与工程架构设计报告

**文档编号**：Deliverable 01 (`docs/01-architecture-research.md`)  
**对应需求**：R1 技术调研、工程架构与统一文档模型  
**目标产品**：Vector — AI 原生桌面矢量设计与程序化设计工作室（Windows 桌面端为主，保留 Web 开发及调试模式）  
**基线环境**：Windows x64、Node.js `v24.19.0`、pnpm `11.25.0`、Python `3.14.10`、Playwright `1.66.1`；本地已缓存 `electron-v31.7.7-win32-x64.zip` 与 `electron-v33.4.11-win32-x64.zip`；**未安装 Rust/Cargo 与 MSVC `cl.exe`/`cmake` 编译工具链**。

---

## 1. 调研目标与不可妥协的工程约束

正式编码前，本项目对主流专业矢量设计软件、程序化/节点式创意工具、Web/JS 图形几何与渲染内核，以及标准 Model Context Protocol（MCP）规范进行了系统调研与原型可行性评估，并结合目标运行环境确立以下硬性架构前提：

1. **单一统一文档模型（Single Source of Truth）**：人工 GUI 编辑、外部 AI（MCP 工具调用与 `use_design` 批处理脚本）、程序化生成器、节点图与第三方插件必须通过同一套 `@vector/core-doc` 的 `Transaction` / `DocOp` 原语操作同一份内存文档状态，严禁为人工编辑与 AI 生成维护互不兼容的平行数据结构。
2. **源状态与求值产物隔离**：对于 `BOOLEAN_OP`、`PROCEDURAL`（程序化几何/渐变/流场）和 `NODE_GRAPH`（非破坏性节点网络），持久化文档仅保存确定性源参数、随机种子与图拓扑，实时求值产生的海量临时路径与位图仅存于内存态 `TransientRenderCache`（LRU 淘汰 + 变更失效），避免文件膨胀与历史日志污染，同时支持显式 `flatten` / `convertToEditableLayers` 转为独立可编辑图层。
3. **真实协议与真实视觉闭环**：MCP Server 必须基于官方 `@modelcontextprotocol/sdk` 实现 `stdio` 与 `Streamable HTTP` 双传输通道，返回给 AI 的画布截图（`capture_screenshot`）必须是实时画布或无头 Skia 后端的真实栅格输出，严禁以 Mock 数据、虚假审美评分或整张图片嵌入伪装编辑能力。
4. **可靠隔离与无本机编译依赖**：`use_design` 脚本与插件逻辑必须运行在真实隔离沙箱（WASM VM / 受限 iframe 网关）中，禁止 `eval()`/`new Function()` 或正则字符串黑名单；同时考虑到部署目标机无 MSVC 与 Rust 环境，所有核心运行时、原生二进制与打包流程必须避免现场 `node-gyp` / `cargo` 编译。

---

## 2. 行业设计工具与创意引擎深度对比

### 2.1 矢量与图形设计软件

| 软件 | 文档模型与矢量表达 | 渲染与性能架构 | 核心交互与布局特性 | 局限与对 Vector 的架构启示 |
|---|---|---|---|---|
| **Figma** | **VectorNetworks**（有向无环/含环顶点-线段-区域图结构，支持 T 型分叉与独立闭合 Region）；操作以基于属性的轻量 op log 同步（类 CRDT + Fractional Indexing） | C++/WebAssembly 编译的自定义 Tile-based **WebGL/Skia** 渲染器；局部脏矩形与视口瓦片缓存支撑万级图层缩放平移 | **Auto Layout**（类 Flexbox：`FIXED`/`HUG`/`FILL`、`WRAP`、绝对定位）、Constraints、Components/Variants 实例覆盖、Variables 多模式、Canvas 内置渐变/圆角控制柄；插件采用主线程 + `iframe` 双跳消息隔离 | **启示**：Vector 采纳 `VectorNetwork`（兼容传统闭合 Bezier 路径的同时支持复杂拓扑分叉）、Auto Layout + Constraints 解算语义、Variables 多模式以及插件双跳权限隔离。 |
| **Penpot** | **SVG-first** 架构，内部对象树与 SVG DOM 属性高度对齐（Clojure/ClojureScript 数据结构） | 浏览器原生 SVG DOM + CSS 变换渲染 | 与 Web/SVG 标准天然贴近，导入导出损耗低 | **局限**：上万节点或复杂阴影/模糊叠加时受限于浏览器 SVG DOM 布局重排与滤镜合成瓶颈。**启示**：Vector 不应直接用 SVG DOM 作为实时画布渲染器，而应将 SVG 作为核心无损导入导出交换格式（`@vector/io`）。 |
| **Adobe Illustrator** | 经典 **Cubic Bezier** 路径栈、Compound Path（复合路径）与 **Appearance Stack**（单一对象可叠加多重填充、多重描边与非破坏性效果） | CPU/GPU 混合矢量光栅化管线 + Pathfinder/PathOps 精确几何求解；支持 ICC/CMYK 分色与印刷套印预览 | 钢笔/锚点平滑/对称控制、可变宽度描边（Width Profile）、轮廓偏移、网格渐变（Mesh Gradient）、沿路径排布与字符轮廓化 | **启示**：Vector 在 `BaseNode` 中原生内置 `fills: Paint[]` 与 `strokes: Stroke[]` 数组、可变宽度描边配置 `widthProfile`、渐进式 Mesh/Freeform 渐变及可区分“矢量/栅格”的效果管线，并用严谨的布尔边界求解替代简单多边形裁剪。 |
| **Affinity Designer** | 非破坏性图层栈 + 混合矢量/像素蒙版体系 | **Tiled Mipmap** 多级金字塔瓦片渲染架构，高倍率缩放下保持恒定帧率与亚像素平滑 | 平滑视图切换（矢量线框/像素预览）、非破坏性调整图层（色阶/曲线/曝光） | **启示**：结合 `OffscreenCanvas` 瓦片缓存与非破坏性 `ImageAdjustments` 参数栈，可在保持矢量源数据的同时输出实时调色与印刷纹理预览。 |
| **Inkscape** | 原生 **SVG 1.1/2.0 XML DOM**；几何层依赖工业级 C++ 库 **lib2geom** | Cairo 2D 软渲染 / 部分 OpenGL 加速 | 完备的路径简化、偏移、动态偏移、节点吸附与精确布尔运算 | **局限**：XML 字符串/DOM 耦合过紧，大文档内存与局部更新开销大。**启示**：几何算法（`pathkit-wasm` + `bezier-js`）必须与文档存储解耦，实现独立、无全局状态的计算几何内核（`@vector/geometry`）。 |

### 2.2 程序化图形与节点式创意工具

| 工具 | 编程/求值模型 | 状态管理与性能机制 | 对 Vector 程序化与节点引擎的启示 |
|---|---|---|---|
| **Cavalry** | 面向对象与程序化连接结合：**Duplicators**（阵列/极坐标/网格复制）、**Behaviours**（噪声/振荡/随机/衰减）、**Falloff Fields** 场驱动 | 确定性随机种子（Seed）+ 参数属性绑定；非破坏性生成器实例可随时烘焙为普通可编辑路径 | **启示**：`@vector/procedural` 为全部 25 类几何生成器、10 类渐变艺术及流场/粒子系统建立统一参数 Schema 与 `lockSeed` 确定性求值，并支持一键 `convertToEditableLayers`。 |
| **Processing / p5.js** | **Immediate Mode（即时模式）** `setup()` / `draw()` 帧循环绘制 | 直接向画布像素或 PDF/SVG 流输出命令，无内置保留场景图（Retained Scene Graph） | **局限**：缺乏图层树、局部选中、局部撤销与与人工协同编辑能力。**启示**：Vector 中的 AI 脚本（`use_design`）与程序化节点必须作用于**保留式统一文档模型**或 `TransientRenderCache`，而非一次性像素涂抹。 |
| **TouchDesigner** | **Operator DAG**（按数据域划分 TOP/CHOP/SOP/DAT），基于拉取（Pull-based）的 Cook 依赖图 | 按帧与脏标记进行增量 Cook（只重算上游参数变化的下游节点），并缓存节点输出缓冲区 | **启示**：`@vector/node-graph` 采用严格无环 DAG（Kahn 算法环路检测）与基于输入哈希的增量缓存（memoization），大幅降低复杂节点网络的交互延迟。 |
| **Blender Geometry Nodes** | **强类型 Socket 连线 + Field 惰性求值**（将位置/索引/法线作为上下文隐式传递）与 Geometry Attributes 管线 | 节点树与具体网格实例解耦（Modifier 数据块可跨对象复用，支持 Group 子节点图与参数暴露） | **启示**：Vector 的 `VisualNodeGraph` 支持强类型端口校验、循环检测、子节点图封装（`subgraphs`）、参数暴露（`exposedParams`）及与常规 `SceneNode` 共享数据与渲染管线。 |

---

## 3. Web / JS 图形渲染与几何引擎选型对比

### 3.1 前端 Canvas / WebGL 引擎与几何库评估

| 候选技术 | 核心优势 | 致命短板 / 否决原因 | 最终采纳决策 |
|---|---|---|---|
| **Fabric.js** | 封装开箱即用的选区、变换控制框与 SVG 解析 | 缺乏 `VectorNetwork`、缺少工业级 Cubic Bezier 布尔与自交求解、无 Auto Layout、未针对万级节点做 R-Tree 空间裁剪与 WebGL 滤镜管线 | **不采纳** |
| **Konva** | 轻量级分层 Canvas2D 场景图与事件委托 | 缺少精确路径编辑、复合路径布尔与专业文字排版/OpenType 轮廓支持 | **不采纳** |
| **Paper.js (`paper@0.17.1`)** | 具备一定的 Bezier 曲线与布尔裁剪能力 | **核心缺陷**：依赖 UMD 全局单例 `paper.project` 隐式维护激活文档与路径上下文。在多标签页文档、并发 MCP 事务以及 Node.js 无头截图并行调用中会导致严重的跨文档状态污染与内存泄漏，且 TypeScript 类型维护滞后 | **明确淘汰**（禁止进入生产几何运行时） |
| **PixiJS** | 极高吞吐的 WebGL2/WebGPU 精灵与批处理渲染 | 以游戏/交互纹理合成为核心，高精度任意矢量路径抗锯齿、动态文字排版与混合描边对齐（Inside/Outside）需大量从零封装 | **不采纳** |
| **全量 Skia (`canvaskit-wasm`)** | 与 Chrome/Flutter/Figma 同源的高一致性 2D 矢量与 GPU 渲染 | 1) 全量 WASM 体积巨大且启动加载重；2) **默认不包含桌面端复杂 CJK 字体回退链与 Windows DirectWrite 级字距/竖排排版能力**，浏览器与 Node 间强行内嵌大字体集会导致包体失控与排版偏差 | **部分采纳**（仅取轻量级 Skia PathOps 核心，渲染采用混合管线） |

### 3.2 最终确定：混合几何内核与混合渲染引擎架构

#### A. 几何计算内核（`@vector/geometry`）
- **精确布尔与轮廓化**：选用 `pathkit-wasm@^1.0.0`（BSD-3-Clause，Skia PathOps 的轻量级 WASM 子集，仅 ~400KB），负责高精度三次贝塞尔路径的 `UNION` / `SUBTRACT` / `INTERSECT` / `EXCLUDE`、路径简化（`simplify`）、非零/奇偶填充规则转换与描边转轮廓。由项目内自研 `src/types/pathkit-wasm.d.ts` 提供强类型声明，并实现面向浏览器 Vite 与 Node.js (`resolveUnpackedAssetPath`) 的双环境 `locateFile` 加载器。
- **曲线微分与平面分割**：结合 `bezier-js@^6.1.4`（MIT）完成曲线分割（split）、极值包围盒（extrema bounds）、曲线等距偏移（offset）、交叉点求交与 LUT 弧长采样（支撑沿路径排布与可变宽度描边）；在 `VectorNetwork` 上实现自研平面面片分割求解器支持布尔 `DIVIDE`，重点覆盖自相交路径、孔洞嵌套、共线重叠边及 `< 1e-6` 退化几何。
- **大规模空间索引**：集成 `rbush@^4.0.1`（MIT）构建二维 R-Tree，支持 10,000+ 图层场景下的 $O(\log N)$ 视口裁剪（Frustum Culling）、框选、深度点击命中测试（Hit-testing）以及像素/边界/中心/锚点智能吸附。

#### B. 混合渲染引擎（`@vector/renderer`）
采用 **`Canvas2D + OffscreenCanvas + WebGL2 + @napi-rs/canvas`** 分层协同架构：
1. **原生 CJK 与排版一致性（`@vector/typography` → `TextLayoutResult`）**：由 `fontkit@^3.1.1` 与 `opentype.js@^2.0.2` 读取本地字体（含 `C:\Windows\Fonts` 与用户导入 `.ttf/.otf/.woff2`），解析 OpenType `GSUB`/`GPOS` 特性、可变字体轴（`wght`/`wdth`/`opsz`/`slnt`）、中日韩混排断行、标点禁则（Kinsoku Shori）与日文竖排（`VERTICAL_RL`），产出冻结的中间契约 **`TextLayoutResult`**（每个字符包含精确坐标 `x/y/rotationRad` 及缓存的 `pathD` 矢量轮廓）。
2. **交互式前端画布**：
   - 使用 High-DPI `Canvas2D` 与 `OffscreenCanvas` 进行瓦片/图层位图缓存，实现鼠标中心缩放（`0.02–256x`，漂移误差 `< 0.001px`）、多重填充/描边、蒙版（Alpha/Outline/Luminance）与画布内交互式渐变/网格变形控制柄绘制。
   - **WebGL2 `EffectCompositor`**：将高斯模糊、背景模糊、投影/内阴影、边缘羽化、噪声、Freeform/Mesh 渐变插值、非破坏性图像调色及第 13.2 节 13 类程序化印刷纹理卸载至 GPU 着色器执行，明确区分矢量效果与带 `rasterDpi` 控制的栅格化效果。
3. **无头与桌面导出一致性（`HeadlessCanvasBackend`）**：
   - 当 GUI 未运行或单独以 `stdio` 模式运行 MCP Server 时，采用 `@napi-rs/canvas@^1.2.1`（MIT，自带 `win32-x64-msvc` 预编译 Skia N-API 二进制，无需本地编译器）。
   - `HeadlessCanvasBackend` 与前端 `Canvas2D` 渲染器消费完全一致的 `VectorNetwork` 路径与 `TextLayoutResult`（含 `pathD`），确保 AI 无头截图、CLI 导出与桌面端实时画布像素及几何边界严格对齐。

---

## 4. 桌面外壳、构建工具链与安全沙箱架构

### 4.1 桌面壳：Electron 45.8.3（vs Tauri）
- **实测环境依据**：目标环境无 Rust/Cargo 与 MSVC `cl.exe`/`cmake`，Tauri 无法本地编译构建；Electron（`MIT`）直接依托 Node `24.19.0` + Chromium，且可无缝托管本地 Node 服务、枚举系统字体、执行原生文件对话与 Playwright `_electron` 端到端测试。
- **版本与打包策略**：主目标锁定 `electron@^45.8.3`（兼容 Node `>= 22.12.0`），若遇离线环境下载受阻，已验证本地缓存 `electron-v33.4.11-win32-x64.zip` 作为确定性离线回退基线。`electron-builder@^26.18.0` 强制配置 `asarUnpack` 解包 `**/*.node`、`**/*.wasm` 与 `packages/mcp-server/dist/**`，并通过统一的 `resolveUnpackedAssetPath(relPath)` 屏蔽开发态与打包后 `app.asar.unpacked` 路径差异。
- **Web 调试模式**：通过 `PlatformBridge` 接口抽象隔离宿主差异——桌面端实现 `ElectronPlatformBridge`（`contextBridge` IPC），Web 开发模式实现 `WebDaemonPlatformBridge`（连接本地 `pnpm dev:web` Node 守护进程并支持浏览器存储回退），两套界面共用同一 React + Vite 应用代码。

### 4.2 构建工具链：`tsc -b + Vite + esbuild`
- **锁定 `typescript@~5.8.3`**：调研明确避开 `typescript@7.1.2`（TS-Go 重写版），因其改变了 JS Compiler API 与部分类型检查语义，与现有 `vite@8.4.6` / `vitest@5.1.2` / `tsc -b` 项目引用流水线存在兼容风险。
- **放弃 `tsup`**：精简为 `tsc -b tsconfig.json`（负责跨包增量类型检查与 `.d.ts` 生成）+ `vite`（Web/Renderer 打包与 HMR）+ `esbuild@0.28.2`（极速构建 Electron main/preload、`mcp-server` 与 `vector-plugin` 打包产物的单文件/目录分发）。

### 4.3 高层脚本与插件安全隔离沙箱
- **为何禁止 `eval` / 正则过滤 / `isolated-vm`**：字符串关键字过滤极易被原型链逃逸或动态属性拼接绕过（如 `[].constructor.constructor`）；而 `isolated-vm` 在 Windows 上强依赖 `node-gyp` 与 MSVC 本地编译。
- **最终方案（`quickjs-emscripten@^0.32.0`）**：
  - **`use_design` WASM VM**：每次调用创建全新的隔离 `QuickJSRuntime`（`memoryLimitBytes: 64MB`、`maxStackSize: 512KB`、`interruptHandler` 强制超时中断），仅注入受控的同步 `vec.*` 文档操作代理，彻底隔绝 `fs`、`process`、`net`、`require` 等宿主能力。
  - **事务缓冲与零泄漏回收**：脚本执行期间所有修改暂存于事务操作队列，仅当脚本正常结束且通过 Schema 校验后才作为单个原子 `Transaction` 提交；任何语法错误、运行时异常（精确返回行号/列号）、超时或超限均 100% 自动回滚；且强制在 `finally` 块中执行 `ctx.dispose(); runtime.dispose();` 释放 WASM 线性内存。
  - **插件 2-Hop 沙箱**：插件 UI 运行在 `<iframe sandbox="allow-scripts">`（严格 CSP）中，插件后台逻辑运行在独立 `quickjs-emscripten` Worker 中，两者通过宿主能力网关（校验 `vector-plugin.json` 声明的 `doc:read` / `doc:write` / `ui:panel` 等最小权限及调用配额）与 `DocumentStore` 通信。

---

## 5. MCP 官方协议规范与人机协同架构

### 5.1 标准 MCP Server（`@modelcontextprotocol/sdk@^1.32.3`）
- **双传输协议**：
  1. `StdioServerTransport`：供 Claude Desktop、Cursor、OpenAI Codex、Claude Code、Google Antigravity 等桌面 AI 客户端以子进程方式直接拉起。
  2. `StreamableHTTPServerTransport`：基于 `express@^5.3.0` 显式注册 `app.post('/mcp')`、`app.get('/mcp')`、`app.delete('/mcp')`（严禁使用 Express 5 不兼容的裸 `*` 路由），按 `mcp-session-id` 维护会话池并支持空闲超时清理与 `DELETE` 注销。
- **安全护栏**：默认仅监听 `127.0.0.1` 回环地址，校验请求 `Host` 头白名单（`localhost` / `127.0.0.1` / `[::1]`）；显式开启远程访问时强制要求 Bearer Token 鉴权；所有工具参数由 `zod@^4.6.7` 与 `@cfworker/json-schema` 校验。
- **增量读取与完整工具集**：覆盖第 17.1–17.7 节全部工具，针对万级节点场景设计 `query_nodes`（支持 `parentId`、`type`、`nameRegex`、`cursor`、`limit`、`maxDepth` 与 `fields` 字段投影），避免大树序列化撑爆 AI 上下文窗口；同步提供标准 MCP Resources（`vector://document/summary`、`vector://docs/use_design-api` 等）与 MCP Prompts。

### 5.2 运行时发现协议（`runtime.json`）与多态桥接
外部 AI 工具通常独立启动 `stdio` MCP Server 子进程，为确保 AI 与人类设计师操作**同一实时画布**，设计了如下轻量级运行时发现协议：
1. 桌面端（Electron Main）或 Web 开发守护进程启动权威 `DocumentDaemon`，开启本地回环 WebSocket 服务并生成单次随机 Bearer Token，写入 `%LOCALAPPDATA%\Vector\runtime.json`（包含 `pid`、`wsUrl`、`httpUrl`、`token`、`activeDocId`、`openDocs`）。
2. 独立启动的 MCP Server 在执行工具前读取 `runtime.json`，校验 `pid` 存活并完成 WS 鉴权握手：
   - **联机模式（GUI 活跃）**：所有 `Transaction` 通过 WS 实时同步至 GUI，人类画布毫秒级重绘；`capture_screenshot` 直接向活跃渲染页请求实时画布/画板截图（非活跃页面或离线节点则由无头后端兜底）。
   - **无头模式（GUI 未启动或断连）**：MCP Server 自动无缝回退至直接加载 `.gfxproj` + WAL 日志，并由 `@napi-rs/canvas` 执行确定性渲染与截图输出。

### 5.3 标准 MCP Client 与安全配置注入（`@vector/mcp-client`）
- 内置标准 MCP Client 管理界面，支持添加/启禁用外部 `stdio` 与 `Streamable HTTP` 服务（如文件系统、素材库、Figma MCP、Blender MCP 等），提供动态工具发现、参数查看、权限开关、审计日志与诊断。
- 面向 `Google Antigravity`、`OpenAI Codex`（使用 `smol-toml@^1.9.1` 无损解析与写回 `~/.codex/config.toml`）、`Claude Code`、`Claude Desktop`、`Cursor` 提供配置生成与安全一键注册：检测格式 → 保留已有服务 → 创建 `.bak` 备份 → 展示 Diff 变更 → 用户显式确认写入 → 语法与回环连通性验证 → 支持一键撤销恢复（未安装或未实测客户端如实标注状态）。

---

## 6. 统一文档模型与 16 模块（A–P）架构总览

### 6.1 统一文档模型核心设计（`@vector/core-doc`）
- **节点谱系（`SceneNode`）**：单一树形/引用混合模型涵盖 `DOCUMENT`、`PAGE`、`FRAME`（含 `Artboard` 与 `AutoLayoutConfig`）、`SECTION`、`GROUP`、`BOOLEAN_OP`、`SHAPE`、`VECTOR_PATH`（内嵌 `VectorNetwork` 与 `WarpModifier`）、`TEXT`（UTF-16 `runs`、排版模式、路径文本、实验字体）、`IMAGE`（含 `ImageAdjustments` 与 `PrintTextureLayer[]`）、`COMPONENT`/`COMPONENT_SET`/`INSTANCE`、`PROCEDURAL` 与 `NODE_GRAPH`。
- **事务与冲突检测**：每次变更封装为 `Transaction { txId, actor, actorDetail, label, baseVersion, conflictPolicy, ops }`，支持 `STRICT`（严格版本锁）、`NODE_LEVEL`（默认：仅当目标 `nodeId` 在 `baseVersion` 后被修改才报 `VERSION_CONFLICT`，不重叠节点的并发修改自动合并）与 `FORCE` 三种策略；每条已提交事务自动生成精确逆向 `DocOp[]` 存入历史栈，支持全局撤销/重做、手动快照与按 `txId` 选择性撤销 AI 修改。
- **零向上依赖与钩子注入**：`@vector/core-doc` 仅依赖 `zod`、`nanoid`、`immer`，通过 `PostTransactionResolver` 接口在事务提交前执行响应式约束解算——应用启动及 MCP 进程初始化时将 `@vector/layout` 与 `@vector/design-system` 注册为解析器，确保全库包依赖关系保持**严格无环 DAG（Layer 0 → Layer 6）**。

### 6.2 16 个核心模块（A–P）职责与层级映射

| 模块 | 包路径 / 应用路径 | 层级 | 核心职责与对外边界 |
|---|---|---|---|
| **A. 核心文档模型** | `packages/core-doc` | L0 | `SceneNode` Schema、`DocumentStore`、`Transaction`/冲突检测、撤销重做、`PostTransactionResolver` 钩子、`SyncBus` |
| **B. 几何计算内核** | `packages/geometry` | L1 | `VectorNetwork`、2D 矩阵分解/合成、`pathkit-wasm` 5 种布尔运算与平面 `DIVIDE`、`bezier-js` 曲线工具、复合路径、沿路径排布、网格变形、`rbush` 空间索引与吸附 |
| **C. 渲染引擎** | `packages/renderer` | L3 | High-DPI Canvas2D + `OffscreenCanvas` 缓存、`TransientRenderCache`、WebGL2 `EffectCompositor`、交互式控制柄叠加层、`@napi-rs/canvas` 无头后端、`RenderCaptureService` |
| **D. 自动布局引擎** | `packages/layout` | L2 | Auto Layout（水平/垂直/换行、`FIXED`/`HUG`/`FILL`、嵌套多轮解算、绝对定位）、Constraints、Layout Grids；注册为 `PostTransactionResolver` |
| **E. 字体排版引擎** | `packages/typography` | L1 | 系统/本地字体枚举、`fontkit` + `opentype.js` 塑形、OpenType/可变轴、CJK 混排与标点禁则、日文竖排、路径文字、12 种实验排版、统一 `TextLayoutResult` 契约 |
| **F. 色彩、效果与图像印刷** | `packages/effects` | L1 | `culori` 多色彩空间（OKLab/OKLCH/sRGB/HSL/HSV）、多重填充/描边、自由/网格渐变、13.2 程序化印刷纹理、非破坏性图像调色、软打样与印刷范围边界 |
| **G. 程序化图形引擎** | `packages/procedural` | L2 | 25 类几何生成器、10 类渐变艺术生成器、流场与粒子系统（Perlin/Simplex/Curl Noise）、`convertToEditableLayers` |
| **H. 节点编辑与探索引擎** | `packages/node-graph` | L3 | 强类型 2D 视觉节点图 DAG、环路检测、增量求值缓存、子节点图、本地生成式视觉探索引擎（批量种子/参数扫描与配方管理） |
| **I. 图层与组件系统** | `packages/design-system` | L2 | `Component`/`ComponentSet`/Variants、`Instance` 覆盖与传播、跨模式 `VariableCollection`、W3C Design Tokens；注册为 `PostTransactionResolver` |
| **J. 项目存储与恢复** | `packages/storage` | L4 | `.gfxproj`（`fflate` 流式 ZIP）、跨文档剪贴板包（`@vector/clipboard/v1`）、WAL 预写日志崩溃恢复（自动丢弃尾部截断行）、手动快照与迁移 |
| **K. 导入导出与互操作** | `packages/io` | L4 | 无损优先 SVG 导入导出 + XML 安全净化（禁外部 URL 与脚本）、PNG/JPEG/WebP/PDF（含出血/裁切标记）/CSS/HTML 导出、`pdfjs-dist` 矢量导入原型与配套 Figma Plugin |
| **L. 标准 MCP Server** | `packages/mcp-server` | L5 | `@modelcontextprotocol/sdk`（`stdio` + Express 5 `/mcp`）、17.1–17.7 全工具、Resources/Prompts、`use_design` QuickJS WASM 沙箱、`runtime.json` 桥接 |
| **M. MCP Client 与配置管理** | `packages/mcp-client` | L5 | 标准 MCP Client 管理器、JSON + Codex TOML (`smol-toml`) 安全配置生成、`.bak` 备份、Diff 预览与回滚 |
| **N. 插件运行时与 SDK** | `packages/plugin-sdk` + `plugins/*` | L5 | `vector-plugin` CLI（`dev`/`build`/`pack`）、2-Hop 沙箱网关与权限校验、5 个真实可用插件（几何、实验字体、色板、批量图层、SVG 批处理） |
| **O. 桌面外壳与专业 UI** | `apps/desktop` + `apps/web` | L6 | Electron Main/Preload、Windows 安装包打包、React + Zustand 工作区、主题与中英多语言、自定义快捷键、20 套可编辑内置案例与预设 |
| **P. 自动化测试、基准与文档** | `tests/*` + `benchmarks/*` + `docs/*` | — | P0–P4 阶段测试与 Tests A–K（Vitest + Playwright Web/Electron）、万级图层与流场性能基准、25 项工程交付物与状态矩阵 |
