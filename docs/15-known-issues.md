# Vector Studio 已知限制、能力边界与规避方案

**文档编号**：Deliverable 23 (`docs/15-known-issues.md`)  
**编写原则**：基于源码与实测结果如实披露当前版本（`v0.1.0`）的工程边界、性能瓶颈、第三方生态验证范围与传递依赖许可证义务，并提供切实可行的规避方案。

---

## 1. 色彩管理、印刷软打样与 PDF 能力边界

### 1.1 CMYK 软打样与 ICC 解析（`packages/effects/src/color-management.ts`）
- **当前边界**：
  - 软打样采用 UCR/GCR（默认总墨量限制 `TAC = 300%`）与 Neugebauer 近似印刷色域压缩算法；ICC 解析器支持纯 TypeScript 读取 ICC v2/v4 头与 `desc`/`wtpt`/`rXYZ`/`gXYZ`/`bXYZ`/`rTRC` 矩阵/TRC 标签。
  - **不包含**专有 Pantone / RAL 专色认证色库；**不支持** FOGRA / IDEAlliance 硬件分光光度计校准与认证印刷分色板；**不支持**超过 4 通道（N-Channel）多维 LUT ICC Profile 或光谱油墨混合。
- **规避方案**：
  - 在 Vector 内使用软打样与 `isColorOutOfCmykGamut` 溢色检查完成设计期校验；
  - 商业四色胶印/专色最终印前制版环节，请将 Vector 导出的高分辨率 PDF/SVG 送入专业印前 RIP 或印厂校色流程完成最终分色签样。

### 1.2 PDF 导出栅格降级与 PDF 矢量导入原型（`packages/io/src/node-export.ts`、`pdf-import.ts`）
- **PDF 导出降级**：基础矢量路径、形状、文本及出血框（`BleedBox`）、裁切框（`TrimBox`）、裁切/套准标记由 `pdf-lib` 直接输出；但包含**复杂多点网格渐变、栅格高斯模糊或 13 种程序化印刷纹理**的图层在导出 PDF 时，会按指定 `dpi` 降级光栅化为高分辨率嵌入式 PNG，而非保留原矢量滤镜语义。
  - **规避方案**：印刷输出时将 `dpi` 设为 `300`（`export_nodes` 支持最高 `600 DPI`）；若需保留纯矢量以便下游软件继续编辑，请同步导出标准 `SVG`。
- **PDF 矢量导入原型限制**：基于 `pdfjs-dist`（`getOperatorList()` + `getTextContent()`）可提取常见路径指令、CTM 变换、纯色填描与定位文本，但**不支持**：
  - `shadingFill` 网格/轴向着色渐变重构；
  - Type3 字体轮廓与复杂嵌入式 XObject / 软蒙版透明度组；
  - 受密码保护的加密 PDF。
  - 所有被跳过的 PDF 算子均会在 `PdfImportReport.unsupportedOperators` 中如实计数返回。
  - **规避方案**：对于复杂插画或加密 PDF，请先在上游工具解密或导出为标准 SVG 后再通过无损 SVG 管线导入。

---

## 2. 跨软件互操作与插件生态边界

### 2.1 不直接读写专有 `.fig` 二进制文件
- **现状**：Vector Studio **不直接解析或生成 Figma 专有 `.fig` 二进制格式**；跨软件互操作依赖标准无损 SVG 与 `@vector/figma-bridge/v1` JSON + 配套 Figma Plugin（[`packages/io/figma-plugin/`](../packages/io/figma-plugin/)）。
- **验证边界**：SVG 净化、矢量往返与 Bridge JSON 序列化均已通过自动化测试（`tests/p3/test-i-io-figma.test.ts`），但配套 Figma Plugin **尚未在真实联网登录的 Figma Desktop 桌面应用中执行人工点击加载与往返验收**。
- **规避方案**：跨工具交付优先使用 `SVG` + `DESIGN_TOKENS` / `FIGMA_BRIDGE` 双文件组合；Vector 专属的 `PROCEDURAL` / `NODE_GRAPH` 图层跨软件移交前建议先执行 **Convert to Editable Layers** 烘焙为标准矢量路径。

### 2.2 Vector 插件 SDK 与 Figma Plugin API 不兼容
- **现状**：`@vector/plugin-sdk` 采用独立 `vector.*` 宿主 API 与 2-Hop QuickJS + `<iframe sandbox>` 架构，无法直接运行未改写的第三方 Figma 插件（`figma.*`）。
- **CLI 脚手架边界**：`vector-plugin` CLI（`packages/plugin-sdk/src/cli.ts`）当前提供 `build`、`pack`、`dev` 三个子命令，尚无 `init` 自动脚手架生成命令。
- **规避方案**：新建插件时直接复制 [`plugins/geometric-composer/`](../plugins/geometric-composer/) 等内置官方样板目录，修改 `vector-plugin.json` 与 `src/index.ts` 后使用 `vector-plugin build/dev/pack`。

---

## 3. 外部 AI MCP 客户端实时宿主握手边界

- **已验证部分**：
  - Vector MCP Server（58 项工具、5 项 Resources、4 项 Prompts、`stdio` + `Streamable HTTP` + `use_design` QuickJS 沙箱）已通过官方 `@modelcontextprotocol/sdk` 客户端全链路自动化集成测试（Tests B/C/D）。
  - 5 款外部客户端（Google Antigravity、OpenAI Codex、Claude Code、Claude Desktop、Cursor）的配置路径定位、JSON & Codex TOML（`smol-toml`）往返解析、Unified Diff、`.bak` 备份、落盘回读校验与一键还原均已通过自动化测试（`packages/mcp-client/src/__tests__/mcp-client.test.ts`）。
- **未自动实测部分**：
  - **上述 5 款外部第三方桌面/CLI 宿主程序在本机登录后实际拉起 Vector MCP 进程并交互调用工具的端到端人工握手，尚未在自动化测试中执行**（详见 [docs/10-mcp-client-guides.md](./10-mcp-client-guides.md) 第 5 节）。
- **规避方案**：首次接入第三方 AI 客户端后，建议先让 AI 执行 `get_document_info` 与 `capture_screenshot`，确认返回 `liveDaemonConnected: true` 及真实画布图像后再开展大批量设计任务。

---

## 4. 性能工程实测记录（初版瓶颈已修复 + 剩余特征说明）

初版基准暴露的 3 项瓶颈均已在 `v0.1.0` 优化轮中**实测修复**（详见 [docs/07-benchmark-report.md](./07-benchmark-report.md)）：

| 原问题项 | 优化前基线 | 优化后最新实测 (`2026-12-31`) | 修复方式 |
|---|---|---|---|
| **万级图层 `hitTestDocument` 全树线性扫描** | `171.20 ms`（最差 `283.21 ms`） | **`0.0844 ms`**（最差 `0.86 ms`，**`1,842.2×` 加速**） | `hitTestDocument` 接入 `SpatialIndex` 与描边外扩包围盒，并在 `InfiniteCanvas.tsx` 全交互入口启用 |
| **高密度文本混合画板帧率偏低** | `29.23 ms/帧`（`34.2 FPS`） | **`10.88 ms/帧`**（**`91.9 FPS`**） | `TransientRenderCache` 缓存文本排版结果 + 字形路径/矢量网络预编译 + 原生图形直接路径绘制 |
| **`generateVoronoi` 最大站点硬夹紧为 250** | 上限 `250` 单元 | **`19.37 ms` 完整产出 `1,000` 单元** | 放宽 `generateVoronoi` 与 `GENERATOR_CATALOG` 上限至 `2,000` 站点 |

**仍需关注的工程性能特征**：
- 单次事务一次性修改超过 `24` 个节点或涉及全树重排时，10,000 图层的全量 `SpatialIndex.rebuild` 约需 `62.76 ms`（后续计划移至后台分片/Worker）；
- 顺序 HTTP MCP 单工具调用存在 `9–12 ms/次` 固定协议往返开销，AI 批量操作应优先使用 `use_design`（`101.88 ms / 2,000 节点`，`239.98×` 加速）。

---

## 5. Web 调试模式与桌面端能力差异

- Web 调试模式（`.\scripts\start-web-dev.ps1`）默认在浏览器沙箱内运行，受浏览器安全模型限制：
  - 不直接提供 Electron 原生系统路径保存、无弹窗本地插件目录扫描以及外部 AI 客户端全局配置文件一键写入；
  - 默认未连接本地 MCP 守护进程，需通过 `.\scripts\start-web-dev.ps1 -WithDaemon` 启动本地回环守护进程并使用脚本输出的 `?ws=...&token=...` 地址进行实时同步。
- 完整桌面体验请优先使用 Windows 桌面打包程序（`start-vector.bat` / `apps/desktop/release/win-unpacked/Vector.exe`）或 `.\scripts\start-windows.ps1 -Mode dev`。

---

## 6. 传递依赖开源许可证透明披露

经 `pnpm licenses list --json` 全量审计（详见 [docs/02-dependency-license-inventory.md](./02-dependency-license-inventory.md) §2.7）：所有 **44 项直接依赖**均为商业友好的宽松许可证（`MIT` / `Apache-2.0` / `BSD-3-Clause` / `ISC`）；传递依赖中存在以下需透明披露的项：

| 传递依赖 | 许可证 | 作用域 | 合规状态与分发义务 |
|---|---|---|---|
| **`@img/sharp-win32-x64@0.35.6`**（内含预编译 `libvips`） | `Apache-2.0 AND LGPL-3.0-or-later` | **随桌面运行时分发** | 项目未修改 `libvips` 源码；`apps/desktop/electron-builder.yml` 已通过 `asarUnpack` 将 `sharp/**` 与 `@img/**` 置于独立动态库边界之外，对外再分发安装包时须保留上游 `libvips` LGPL-3.0 许可声明与源码获取指引。 |
| **`lightningcss@1.33.0`** / **`lightningcss-win32-x64-msvc@1.33.0`** | `MPL-2.0` | **仅构建期（`devDependency`，由 `vite` 引入）** | 仅用于前端开发与构建期 CSS 打包，不进入最终打包的桌面应用或 MCP Server 运行时。 |
| **`sanitize-filename`** / **`utf8-byte-length`** / **`truncate-utf8-bytes`** | `WTFPL OR ISC` / `WTFPL OR MIT` / `WTFPL` | **仅打包期（`devDependency`，由 `electron-builder` 引入）** | 仅在构建 Windows 安装包时运行，不随最终桌面应用分发。 |
