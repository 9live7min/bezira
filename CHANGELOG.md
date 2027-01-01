# Changelog

本项目遵循 [Semantic Versioning](https://semver.org/) 规范记录每个里程碑版本的真实功能演进与修复。

---

## [0.1.0] - 2026-12-31

Vector Studio 首个完整工程交付版本，覆盖 P0–P4 全阶段核心架构、桌面打包、MCP 生态、插件系统、性能基准与最终打磨验证。

### Added

- **P0 — 统一文档模型、几何基础、混合渲染与桌面框架**
  - `@vector/core-doc`：15 类统一 `SceneNode` 文档模型、`DocumentStore` 原子事务引擎、`STRICT`/`NODE_LEVEL`/`FORCE` 乐观并发冲突检测、选择性事务回滚（`undoTransaction`）、`SyncBus` 与 `TransientRenderCache`。
  - `@vector/geometry`：2D 仿射变换矩阵、9 点参考点变换、倾斜与重复变换、`rbush` 二维 `SpatialIndex`、对齐/分布/智能整理（Tidy Up）与智能吸附参考线。
  - `@vector/renderer`：Canvas2D / WebGL2 混合画布渲染器与 `@napi-rs/canvas` 无头 Skia 渲染后端，支持真实截图及像素覆盖率/重叠/裁切/WCAG 对比度指标计算。
  - `apps/web` & `apps/desktop`：高密度桌面专业工作区 UI（支持中英文 i18n、深浅主题、可拖拽停靠面板、命令面板、快捷键自定义与数值表达式输入）与 Electron 45 Windows 桌面壳（`contextIsolation: true`、`nodeIntegration: false`）。

- **P1 — 精确矢量布尔、自动布局、设计系统与高级排版**
  - `@vector/geometry`：集成 `pathkit-wasm`（Skia PathOps）与 `bezier-js`，支持 `VectorNetwork` 钢笔/铅笔编辑、复合路径、5 类精确三次贝塞尔布尔运算（`UNION`/`SUBTRACT`/`INTERSECT`/`EXCLUDE`/`DIVIDE`）、路径简化、偏移、描边转轮廓与晶格变形。
  - `@vector/layout`：嵌套 Auto Layout（`FIXED`/`HUG`/`FILL`/`WRAP`）、绝对定位排除、Constraints 响应式缩放与多列/网格布局参考线。
  - `@vector/design-system`：可复用组件（`COMPONENT`）、多维变体集（`COMPONENT_SET`）、实例覆盖传播（`INSTANCE`）、多模式设计变量（`VariableCollection`）与 W3C DTCG Tokens 导出。
  - `@vector/typography`：集成 `fontkit` 与 `opentype.js`，支持 OpenType 特性/可变字体轴、中日韩标点禁则、日文竖排（`VERTICAL_RL`）、沿路径排布与系统字体扫描。
  - `@vector/effects`：sRGB / OKLab / OKLCH / HSL / HSV 色彩转换、多重填描、多点自由网格渐变、模糊/投影效果与可配 UCR/GCR CMYK 软打样及 ICC v2/v4 标签解析。

- **P2 — 程序化生成器、流场、实验字体、印刷肌理与 2D 节点图**
  - `@vector/procedural`：25 类确定性几何生成器、10 类程序化渐变艺术生成器与高性能流场粒子系统（`CURL`/`SIMPLEX`/`PERLIN` + 吸引/排斥力场/路径/亮度引导 + 三次贝塞尔拟合）。
  - `@vector/typography`：12 种非破坏性实验字体排版模式（含 `contourWarp` 轮廓点级变形、`pathFill` 路径扫描线填充与 `flowField` 流场文字）。
  - `@vector/effects`：13 种可叠加程序化印刷肌理（纸纹、胶片颗粒、半调网屏、丝网、套印偏移、四色分色、Bayer/误差扩散抖动、铜版蚀刻等）。
  - `@vector/node-graph`：36 类强类型 2D 节点、10 种端口类型、Kahn 拓扑排序与精准环路定位、FNV-1a 节点级 LRU 增量缓存、嵌套子图（上限 8 层）、4 套内置模板、JSON 导入导出、本地生成式探索引擎（`LATIN_HYPERCUBE`/`GRID`/`RANDOM` + 变异/OKLab 融合）与一键转可编辑矢量图层。

- **P3 — 标准 MCP 生态、`use_design` QuickJS 沙箱、插件系统与无损 IO**
  - `@vector/mcp-server`：基于 `@modelcontextprotocol/sdk` 实现 `stdio` + Express 5 `Streamable HTTP`（`/mcp`）+ WebSocket（`/ws`）实时守护进程，注册全部 **58 个标准 MCP 工具**、**5 个 Resources** 与 **4 个 Prompts**；内置 `%LOCALAPPDATA%\Vector\runtime.json` 活体发现与 Path Jail 路径沙箱。
  - `use_design` QuickJS WASM 隔离沙箱：独立运行时（默认 `5000 ms` 超时、`64 MB` 内存、`512 KB` 栈、`5000` ops 配额）、`vec.*` 全量绑定、100% 异常原子回滚与 `finally` 零泄漏释放。
  - `@vector/mcp-client`：内置 MCP Client 管理器（含 6 套生态预设、工具白/黑名单与脱敏审计日志）及 5 款外部 AI 客户端（Antigravity / Codex TOML / Claude Code / Claude Desktop / Cursor）安全注册工作流（Diff 预览 → 显式确认 → `.bak` 备份 → 落盘回读校验 → 一键还原）。
  - `@vector/plugin-sdk` & `plugins/*`：2-Hop QuickJS（`32 MB`/`256 KB`/`5000 ms`）+ `<iframe sandbox="allow-scripts">` 强制 CSP 架构、5 项最小权限网关、`vector-plugin` CLI（`build`/`pack`/`dev`）及 5 个真实预编译内置插件。
  - `@vector/io`：严格 SVG 安全净化器（防御 XXE/脚本/外部 URL/极端非有限数值）、无损 SVG 导入导出、10 类格式导出（含出血/裁切标记 PDF）、PDF 矢量导入研究原型与 `@vector/figma-bridge/v1` 配套 Figma 插件。

- **P4 — 持久化可靠性、模板资产、Windows 安装包、基准测试与完整文档**
  - `@vector/storage`：基于纯 MIT `fflate` 的 `.gfxproj` ZIP 归档（含逐文件 SHA-256 校验）、版本迁移、手动快照与每笔 `fsync` 的 NDJSON WAL 崩溃恢复（容忍尾部截断行）。
  - 资产与模板：**24 套可编辑 `.gfxproj` 旗舰设计模板**（完整覆盖第 26 节全部 20 个视觉与设计方向）+ **24 张原生引擎渲染的 PNG 预览缩略图** + 7 类 JSON 设计预设。
  - Windows 打包与一键启动：生成 `apps/desktop/release/Vector Setup 0.1.0.exe`（NSIS）、`Vector 0.1.0.exe`（便携版）与 `win-unpacked/Vector.exe`；新增 `start-vector.bat`、`scripts/start-windows.ps1`、`scripts/start-web-dev.ps1`、`scripts/mcp-stdio.ps1` 与 `scripts/mcp-http.ps1`。
  - 测试与基准：覆盖 Tests A–K 自动化测试套件及 6 项可复现性能基准（`pnpm bench`），完整交付全部 25 项工程文档与如实标注的能力边界矩阵。

### Hardened & Polished

- **性能内核大幅提速**：`hitTestDocument` 全面接入 `SpatialIndex` 并在 `InfiniteCanvas` 全入口启用（10,000 图层点选从 `171.20 ms` 降至 **`0.0844 ms`**，提速 **`1,842.2×`**）；在 `TransientRenderCache` 中加入文本排版与矢量路径编译缓存（1,000 混合图层从 `34.2 FPS` 提升至 **`91.9 FPS`**，10,000 图层视口渲染达 **`1,221.5 FPS`**）；解除 `generateVoronoi` 250 站点上限至 `2,000`（`1,000` 单元 `19.37 ms`）。
- **全站中文/英文 UI 精修与交互 Bug 修复**：清零 549 处 `t()` 词典缺失（补齐色彩能力声明、17 种混合模式、12 种实验排版、13 种印刷肌理与全部弹窗中文本地化），修复 `ProceduralPanel` 切换生成器类型未刷新画布与撤销栈的 Bug、修复模板库网格卡片高度裁切问题、补全 5 个缺失 CSS 类并在状态栏加入实时工具快捷键提示。
- 加固排版引擎对 `fontSize <= 0` / `NaN` 退化输入的容错与 SVG 净化器对 `1e309` / `Infinity` 极端坐标的拦截。
- 补全 `apps/desktop` 全部 Electron IPC handlers 与 `preload.cjs` 桥接，与 `PlatformBridge.ts` 100% 对齐，验证 5 个内置插件在桌面运行时完整加载。
- 统一补齐全部 15 篇中文工程文档（`docs/01`–`docs/15`）、根目录 `README.md`、`CHANGELOG.md` 与 `ROADMAP.md`。
