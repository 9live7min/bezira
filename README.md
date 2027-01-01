<p align="center">
  <img src="./apps/desktop/build/icon.png" width="96" height="96" alt="Bezira Logo" />
</p>

<h1 align="center">Bezira</h1>

<p align="center">
  <strong>AI 原生本地矢量与程序化设计工作室 · 像用 Cursor 写代码一样，让 AI 直改真矢量</strong>
</p>

<p align="center">
  简体中文 · <a href="./README.en.md">English</a> ·
  <a href="https://github.com/9live7min/bezira/releases">下载 Windows 版 (v0.1.0)</a> ·
  <a href="./docs/10-mcp-client-guides.md">MCP 接入指南</a>
</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-2563EB.svg" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/Platform-Windows%20x64-0F172A.svg" alt="Platform: Windows x64" />
  <img src="https://img.shields.io/badge/Protocol-MCP%20Native-6366F1.svg" alt="MCP Native" />
  <img src="https://img.shields.io/badge/Tests-391%20Vitest%20%2B%2012%20E2E-10B981.svg" alt="Tests Passing" />
</p>

<p align="center">
  <img src="./docs/assets/poster-01-hero.jpg" width="100%" alt="Bezira — AI 直改真矢量，精准尽在掌控" />
</p>

<p align="center">
  <img src="./docs/assets/poster-02-ai-collab.jpg" width="100%" alt="Bezira — Design With AI · AI 直连画布，所绘皆矢量" />
</p>

<p align="center">
  <img src="./docs/assets/poster-03-nodes-live.jpg" width="100%" alt="Bezira — Create With Nodes · 程序化生成，画板实时联动" />
</p>

<p align="center">
  <img src="./docs/assets/poster-04-open-source.jpg" width="100%" alt="Bezira — Open Source · 现已开源" />
</p>

<p align="center">
  <em>上方 4 张官方宣发海报均 100% 在 Bezira 内由 AI 与人工协作直接绘制并导出（全真可编辑矢量图层）。</em>
</p>

---

**Bezira** 是一款开源、本地优先（Local-First）的桌面矢量与程序化设计软件。

不同于只能输出“改不了字、拆不开图层”的 AI 生图工具，Bezira 以**单一统一文档模型（Single Source of Truth）**同时驱动人工精细矢量编辑、内置多引擎 AI 协同（支持 `Ctrl+I` 局部直改、参考图输入、风格参考锁定与一键原子撤回）、**标准 MCP Server（78 项工具 + QuickJS 沙箱 `use_design` 批量脚本）**、**37 类程序化生成器**、**36+ 节点 2D 非破坏性节点图**与**实时画板引用拼图系统**——让你与 AI 在同一块真实画布上无缝共创可编辑矢量作品。

---

## 核心亮点

- **真矢量 AI 双向闭环（Cursor for Vector Design）**
  - 内置多引擎协同侧边栏与 `Ctrl+I` 选区快捷指令：直连本机 `agy` / `codex` / `claude` CLI 或 OpenAI / Gemini / Anthropic / Ollama 模型；
  - 支持直接拖拽/粘贴参考图、锁定任意画板作为「风格参考」、画布批注、实时高清截图视觉自检与按步精准回滚；
  - 原生开放标准 MCP Server（`stdio` 与 `Streamable HTTP`）+ QuickJS WASM 隔离沙箱 **`use_design`**（一次脚本批量生成数百至上千个真实矢量节点，较逐次工具调用提速 `200×+`）。
- **专业矢量排版与 Figma 级画布手感**
  - `pathkit-wasm`（Skia PathOps）高精度三次贝塞尔布尔运算、钢笔/铅笔 `VectorNetwork`、画板父级容器与图层树三区拖拽提示、画布自动归属画板、`Alt` 悬停间距红线、全局吸管 `I`、画布 `Ctrl+V` 贴图、右键一键复制高清 PNG / SVG；
  - 嵌套 Auto Layout（`FIXED`/`HUG`/`FILL`/`WRAP`）、响应式 Constraints、组件变体集与多模式设计变量；
  - `fontkit` 本机字体自动扫描与 CJK 智能回退、日文竖排（`VERTICAL_RL`）及 12 种实验字体模式。
- **程序化几何、流场、印刷肌理与 2D 节点图**
  - 25 类参数化几何生成器（含 2,000 站点 Voronoi）、10 类抽象渐变艺术、高性能流场粒子系统、13 种非破坏印刷肌理（半色调、丝印、纸张、胶片颗粒、套印偏移等）与 36+ 强类型 DAG 节点；
  - 全部生成结果既支持实时非破坏调参，又能一键烘焙为普通可编辑矢量图层。
- **实时画板引用（`ARTBOARD_REF`）与 16K 一键拼装长图**
  - 画板 B 可作为轻量实时引用嵌入画板 A，支持同屏变量模式覆盖（左右并排实时预览亮/暗双版本）；
  - 内置「一键拼装展示画板」向导，支持跨页与跨文档自动内聚拷贝，单边导出上限安全扩容至 **`16384px`**（受 64M 像素预算保护），默认自动保留完整中文画板文件名。
- **纯本地可控与开放生态**
  - 免安装便携运行，零云端强制订阅；开放 `.gfxproj` 归档格式（支持一键打包内嵌图片与使用字体清单）、无损 SVG 往返、10 类导出格式（含 300/600 DPI 出血与裁切标记 PDF）、Figma Bridge 桥接包、24 套可编辑中文模板与 2-Hop 安全沙箱插件 SDK。

---

## 立即体验（Quick Start）

### 方式一：直接下载 Windows 成品（推荐，零环境配置）
前往 [GitHub Releases](https://github.com/9live7min/bezira/releases) 下载最新版本：
- **`Bezira 0.1.0.exe`**：免安装单文件便携版，双击即用；
- **`Bezira Setup 0.1.0.exe`**：标准 Windows 安装程序（自动创建桌面与开始菜单快捷方式）。

### 方式二：从源码构建与开发调试
> **环境要求**：Windows x64、Node.js `>= 22.12.0`、`pnpm`（零 Rust/Cargo 与 MSVC 编译依赖）。

```powershell
git clone https://github.com/9live7min/bezira.git
cd bezira
pnpm install
pnpm build
pnpm --filter @vector/web build
pnpm --filter @vector/desktop build

# 启动桌面端（或直接双击根目录 start-bezira.bat）
.\scripts\start-windows.ps1 -Mode dev

# 仅启动 Web 调试模式（http://127.0.0.1:5173）
.\scripts\start-web-dev.ps1

# 打包 Windows 便携版与 NSIS 安装包
pnpm dist:win
```

### 方式三：将 Bezira MCP 接入外部 AI 客户端
支持 **Google Antigravity、OpenAI Codex、Claude Code、Claude Desktop、Cursor** 等标准 MCP 客户端：
- 打开 Bezira 后，点击顶栏 **「MCP → 外部客户端一键配置」** 即可自动检测、预览 Diff、备份原配置并一键安全写入；
- 或手动运行独立服务脚本 `.\scripts\mcp-stdio.ps1` / `.\scripts\mcp-http.ps1`，详见 [docs/10-mcp-client-guides.md](./docs/10-mcp-client-guides.md)。

---

## Monorepo 模块架构

| 目录 | 包名 | 职责说明 |
|---|---|---|
| [`apps/desktop`](./apps/desktop/) | `@vector/desktop` | Electron 45 无边框桌面主进程、多引擎 AI 协同宿主、本地 MCP 守护进程与 Windows 打包 |
| [`apps/web`](./apps/web/) | `@vector/web` | React 19 + Zustand + Vite 专业桌面工作区 UI、无限画布交互与 24 套内置 `.gfxproj` 模板 |
| [`packages/core-doc`](./packages/core-doc/) | `@vector/core-doc` | 统一文档模型（含 `ARTBOARD_REF`）、`DocumentStore` 原子事务、冲突检测、撤销重做与 `SyncBus` |
| [`packages/geometry`](./packages/geometry/) | `@vector/geometry` | 矩阵变换、`rbush` 空间索引、`pathkit-wasm` 布尔运算、`bezier-js` 偏移简化与对齐吸附 |
| [`packages/renderer`](./packages/renderer/) | `@vector/renderer` | Canvas2D / WebGL2 混合渲染引擎、Z-Order 安全裁剪、画板引用缓存与 Skia 无头 16K 导出 |
| [`packages/layout`](./packages/layout/) | `@vector/layout` | 嵌套 Auto Layout、Constraints 响应式约束与布局网格引擎 |
| [`packages/typography`](./packages/typography/) | `@vector/typography` | `fontkit` 排版塑形、本机字体扫描、CJK 禁则/竖排、沿路径文字与 12 种实验字体 |
| [`packages/effects`](./packages/effects/) | `@vector/effects` | OKLab/OKLCH 色彩空间、CMYK 软打样/ICC 解析、多点渐变、特效与 13 种印刷肌理 |
| [`packages/procedural`](./packages/procedural/) | `@vector/procedural` | 25 类几何生成器、10 类渐变艺术生成器与高性能流场粒子引擎 |
| [`packages/node-graph`](./packages/node-graph/) | `@vector/node-graph` | 36+ 类 2D 非破坏性节点、拓扑校验、增量缓存、内置模板与离线批量探索 |
| [`packages/design-system`](./packages/design-system/) | `@vector/design-system` | 组件/变体集、实例覆盖传播与多模式设计变量系统 |
| [`packages/storage`](./packages/storage/) | `@vector/storage` | `.gfxproj` ZIP 持久化（`fflate` + SHA-256）、素材打包、版本迁移、快照与 WAL 崩溃恢复 |
| [`packages/io`](./packages/io/) | `@vector/io` | 安全净化无损 SVG 导入导出、10 类导出格式、PDF 原型导入与 Figma Bridge 配套插件 |
| [`packages/mcp-server`](./packages/mcp-server/) | `@vector/mcp-server` | 78 项标准 MCP 工具、Resources/Prompts、守护进程与 `use_design` QuickJS WASM 沙箱 |
| [`packages/mcp-client`](./packages/mcp-client/) | `@vector/mcp-client` | 内置 MCP Client 管理器与外部 AI 客户端安全配置工具 |
| [`packages/plugin-sdk`](./packages/plugin-sdk/) | `@vector/plugin-sdk` | 2-Hop QuickJS + iframe 沙箱插件运行时、CLI 工具与 [`plugins/`](./plugins/) 5 个示例插件 |

---

## 常用开发与验证命令

```powershell
pnpm typecheck    # 全仓库 TypeScript 类型检查
pnpm build        # 全量编译所有工作区包
pnpm test         # 运行全部 Vitest 单元与集成测试（64 文件 / 391 用例）
pnpm test:e2e     # 运行全部 Playwright Web & Desktop 端到端测试（12 用例）
pnpm bench        # 运行 6 项可复现性能基准测试
```

---

## 文档导航

- 架构调研与文档模型：[docs/01-architecture-research.md](./docs/01-architecture-research.md) · [docs/03-document-model.md](./docs/03-document-model.md)
- MCP 工具全集与 `use_design` 脚本 API：[docs/09-mcp-tools-reference.md](./docs/09-mcp-tools-reference.md) · [docs/05-use-design-api.md](./docs/05-use-design-api.md) · [docs/10-mcp-client-guides.md](./docs/10-mcp-client-guides.md)
- 程序化引擎、节点图与插件开发：[docs/13-procedural-generators-guide.md](./docs/13-procedural-generators-guide.md) · [docs/12-node-graph-guide.md](./docs/12-node-graph-guide.md) · [docs/11-plugin-development-guide.md](./docs/11-plugin-development-guide.md)
- Figma 互操作、快捷键与性能/测试报告：[docs/04-figma-interop.md](./docs/04-figma-interop.md) · [docs/06-shortcuts-and-ui.md](./docs/06-shortcuts-and-ui.md) · [docs/07-benchmark-report.md](./docs/07-benchmark-report.md) · [docs/14-test-report.md](./docs/14-test-report.md)
- 能力边界、路线图与更新日志：[docs/15-known-issues.md](./docs/15-known-issues.md) · [ROADMAP.md](./ROADMAP.md) · [CHANGELOG.md](./CHANGELOG.md)

---

## 开源协议与第三方声明

- 本项目源代码基于 **[MIT License](./LICENSE)** 开源。
- 随桌面运行时分发的第三方组件（含 `@img/sharp-win32-x64` / `libvips` 的 `LGPL-3.0-or-later` 动态库边界声明）详见 **[THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)** 与 [docs/02-dependency-license-inventory.md](./docs/02-dependency-license-inventory.md)。
