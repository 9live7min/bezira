# Vector 安全架构、能力边界、25 项交付物与功能状态矩阵

**文档编号**：Deliverable 25 (`docs/08-security-and-status-matrix.md`)  
**编写原则**：如实记录已实现的安全机制、真实能力边界与验证状态，**绝不将未执行测试或存在明确边界的功能标为“完全验证”**。

---

## 1. 本地服务、MCP、沙箱与桌面安全架构

Vector 在设计之初即围绕零外网强制依赖、零静默越权与纵深防御原则构建了 8 层安全控制：

| 安全域 | 实现位置 | 核心防线与实施细节 |
|---|---|---|
| **1. 本地守护进程与 HTTP/WS 鉴权** | `packages/mcp-server/src/daemon.ts`<br>`packages/mcp-server/src/security.ts` | - 默认严格绑定回环地址 `127.0.0.1`（非回环绑定必须显式配置 `allowRemote: true` 且强制开启 `requireAuth`，禁止关闭认证）。<br>- 校验 HTTP/WS Upgrade 请求的 `Host` 头（仅放行 `127.0.0.1`、`localhost`、`[::1]` 或显式 `allowedHosts`），防御 DNS Rebinding 攻击。<br>- 采用 `crypto.timingSafeEqual` 恒定时间比对 Bearer Token；Streamable HTTP 会话上限 `200`、空闲 TTL `30 min`；Express 5 显式注册 `/mcp` `POST`/`GET`/`DELETE` 路由。 |
| **2. 文件输出路径沙箱（Path Jail）** | `packages/mcp-server/src/security.ts` (`assertAllowedOutputPath`) | - 拦截空字节、UNC/设备路径（`\\\\?\\`、`\\\\.\\`、`\\\\`）、受保护系统目录（`C:\Windows`、`C:\Program Files*`、`/etc`、`/bin`、`/usr/bin` 等）。<br>- 强制校验文件扩展名白名单与目标目录白名单，并对父目录执行 `fs.realpath()` 解析防止符号链接（Symlink）逃逸。 |
| **3. SVG 导入安全净化器** | `packages/io/src/svg-sanitizer.ts` (`sanitizeSvg`)<br>`packages/io/src/svg-import.ts` | - 基于 `fast-xml-parser` 严格解析（`processEntities: false`），预先拒绝 `<!ENTITY>` 防御 XXE/实体膨胀。<br>- 硬性限制 `maxBytes = 25 MB` 与 `maxDepth = 64`；过滤非有限数值与极端科学计数法坐标（如 `1e309` / `Infinity` / `NaN`）。<br>- 剥离 `<script>`、`<iframe>`、`<object>`、`<embed>`、`<foreignObject>` 与全部 `on*` 事件属性；拦截 `javascript:`/`vbscript:`/HTML&SVG `data:` URI 及 CSS `expression()`；**默认拦截 `<image>`/`<use>`/`url()` 中的外部 `http(s):`/`file:` URL**（`allowExternalUrls: false`）。 |
| **4. `use_design` QuickJS WASM 沙箱** | `packages/mcp-server/src/sandbox/use-design.ts` | - 每次调用新建隔离 `QuickJSRuntime` + `QuickJSContext`，无 `fs`/`process`/`net`/`require`/DOM 权限。<br>- 默认硬限制：`5000 ms` CPU 超时中断（`setInterruptHandler`）、`64 MB` 内存、`512 KB` 调用栈、`5000` ops 配额；已验证栈溢出与 OOM 边界触发可安全捕获并原子回滚。<br>- 全量事务缓冲 + 异常 100% 原子回滚 + `finally` 强制 `dispose()` 全部句柄与 VM。 |
| **5. 插件 2-Hop 隔离与权限网关** | `packages/plugin-sdk/src/runtime.ts`<br>`packages/plugin-sdk/src/ui-bridge.ts`<br>`packages/plugin-sdk/src/manifest.ts` | - 逻辑运行于 `quickjs-emscripten`（`32 MB` 内存、`256 KB` 栈、`5000 ms` 超时），UI 运行于 `<iframe sandbox="allow-scripts">` 并强制注入 CSP（`default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:;`）。<br>- 宿主网关逐条校验 `vector-plugin.json` 的 `apiVersion === "1.0"` 与最小权限列表（`doc:read`/`doc:write`/`ui:panel`/`export`/`storage:local`），拒绝越权调用与跨插件消息伪造。 |
| **6. 审计日志脱敏** | `packages/mcp-server/src/audit-log.ts`<br>`packages/mcp-client/src/security.ts` | - 记录每次 MCP Server/Client 工具调用耗时与结果，同时通过 `redactSecrets` / `redactAuditValue` 自动脱敏 `Bearer`/`Basic` 令牌、`token`/`authorization`/`apiKey`/`secret`/`password`/`cookie` 字段、URL 敏感查询参数与长 Base64 图像载荷。 |
| **7. 外部客户端配置安全注入** | `packages/mcp-client/src/client-installer.ts` | - 写入前先生成 Unified Diff 预览，保留所有既有 MCP 服务（支持 JSON 与 OpenAI Codex `~/.codex/config.toml`）。<br>- 必须传入 `confirmed: true` 用户显式确认，写入前先原子创建 `.bak.<timestamp>` 备份，写入后执行回读结构化校验，校验失败自动恢复原备份。 |
| **8. Electron 桌面端安全与 ASAR** | `apps/desktop/src/main.ts`<br>`apps/desktop/src/preload.cjs`<br>`apps/desktop/electron-builder.yml` | - Renderer 启用 `contextIsolation: true`、`nodeIntegration: false`，仅通过 `preload.cjs` `contextBridge` 暴露受控 `window.vectorElectron` IPC 通道。<br>- `runtime.json` 以 `0o600` 权限原子写入 `%LOCALAPPDATA%\Vector\runtime.json`。<br>- `electron-builder.yml` 显式配置 `asarUnpack` 解包 `.node`、`.wasm`、`mcp-server/dist` 与内置插件，杜绝运行时越权加载外部目录。 |

---

## 2. 色彩管理、印刷输出与 PDF 矢量导入诚实能力边界

| 能力领域 | 实际已支持范围 | 明确不支持 / 已知限制（不作虚假宣称） |
|---|---|---|
| **色彩空间与软打样** (`packages/effects/src/color-management.ts`) | - `sRGB` / `OKLab` / `OKLCH` / `HSL` / `HSV` 转换与 WCAG 对比度。<br>- 基于 UCR/GCR 与可配总墨量限制（TAC 默认 `3.0 = 300%`）的 `sRGB ↔ CMYK` 转换及 Neugebauer 近似印刷色域压缩软打样（`softProofColor` / `softProofRgba`）与溢色警示（`isColorOutOfCmykGamut`）。<br>- 纯 TypeScript 解析 ICC v2/v4 二进制文件头与 `desc`/`wtpt`/`rXYZ`/`gXYZ`/`bXYZ`/`rTRC` 矩阵/TRC 标签（并提供中英双语 UI 能力声明）。 | - 不包含专有 Pantone / RAL 专色认证色库。<br>- 不支持 FOGRA / IDEAlliance 硬件分光光度计校准与认证分色板输出。<br>- 不支持 N-Channel（>4 色墨水）多维 LUT ICC Profile 或光谱油墨混合。 |
| **印刷单位与 PDF 导出** (`packages/io/src/print-units.ts` & `node-export.ts`) | - 精确物理单位换算（`72 pt/in`、`25.4 mm/in`、`px` 按指定 DPI）。<br>- `pdf-lib` 导出真实 PDF，包含 `MediaBox`、`BleedBox`、`TrimBox`、矢量裁切标记（Crop Marks）、套准十字（Registration Marks）与页脚信息栏。 | - 含复杂网格渐变、栅格模糊或 13.2 程序化印刷纹理的图层在导出 PDF 时按请求 DPI 降级嵌入高分辨率 PNG，而非保留原矢量滤镜语义。 |
| **PDF 矢量导入原型** (`packages/io/src/pdf-import.ts`) | - 基于 `pdfjs-dist` (`getOperatorList()` + `getTextContent()`) 提取基础路径指令（`moveTo`/`lineTo`/`curveTo`/`quadraticCurveTo`/`rectangle`）、CTM 变换、纯色填描与定位文本节点。 | - 不重构 `shadingFill` 网格渐变、Type3 字体轮廓、复杂嵌入栅格/XObject、软蒙版透明度组及加密 PDF（会在 `PdfImportReport.unsupportedOperators` 如实统计跳过算子）。 |
| **Figma 互操作** (`packages/io/src/figma-bridge.ts` & `figma-plugin/`) | - 无损优先标准 SVG + `@vector/figma-bridge/v1` 元数据包 + 配套 Figma Plugin（`manifest.json`）往返 Auto Layout、Constraints 与 Variables。 | - **不直接读取或写入专有 `.fig` 二进制文件**；Vector 特有 `PROCEDURAL`/`NODE_GRAPH`/印刷纹理导出时按说明展平或附带兼容性警告。 |

---

## 3. 第 30 节 25 项工程交付物清单与仓库路径映射

| # | 交付物名称（对齐原规范第 30 节） | 仓库真实路径 | 状态 |
|---|---|---|---|
| 1 | 完整源代码（16 个 Monorepo 包与应用） | `README.md`、`packages/*`、`apps/*`、`plugins/*` | 已交付 |
| 2 | 可运行桌面软件 | `apps/desktop/release/win-unpacked/Vector.exe`、`apps/desktop/` | 已交付并实测启动 |
| 3 | Windows 安装包与可复现构建流程 | `apps/desktop/release/Vector Setup 0.1.0.exe`、`Vector 0.1.0.exe`、`apps/desktop/electron-builder.yml` | 已交付并完成重打包 |
| 4 | Windows 一键启动脚本 | `start-vector.bat`、`scripts/start-windows.ps1` | 已交付并 AST 校验 |
| 5 | Web 调试启动脚本 | `scripts/start-web-dev.ps1`（支持 `-WithDaemon`） | 已交付并 AST 校验 |
| 6 | MCP Server 独立启动脚本 | `scripts/mcp-stdio.ps1`、`scripts/mcp-http.ps1` | 已交付 |
| 7 | MCP 客户端接入配置与安全一键注册 | `packages/mcp-client/`、`docs/10-mcp-client-guides.md` | 已交付 |
| 8 | Antigravity 接入教程 | `docs/10-mcp-client-guides.md` §1 | 已交付 |
| 9 | Codex 接入教程 | `docs/10-mcp-client-guides.md` §2（含 TOML） | 已交付 |
| 10 | Claude 与 Cursor 接入教程 | `docs/10-mcp-client-guides.md` §3–§4 | 已交付 |
| 11 | MCP 工具接口完整文档（58 工具 + 5 Resources + 4 Prompts） | `docs/09-mcp-tools-reference.md` | 已交付（源码 58/58 核对） |
| 12 | 高层设计脚本 API 文档（`use_design`） | `docs/05-use-design-api.md` | 已交付 |
| 13 | 插件 SDK 与 2-Hop 沙箱运行时 | `packages/plugin-sdk/`、`plugins/*`（5 个内置插件） | 已交付 |
| 14 | 插件开发教程 | `docs/11-plugin-development-guide.md`、`docs/06-shortcuts-and-ui.md` | 已交付 |
| 15 | Figma 互操作教程与桥接插件 | `docs/04-figma-interop.md`、`packages/io/figma-plugin/` | 已交付 |
| 16 | 节点系统使用文档（36 节点 / 10 端口） | `docs/12-node-graph-guide.md` | 已交付（源码 36/36 核对） |
| 17 | 程序化生成器说明（25+10+流场+实验字体+13 印刷肌理） | `docs/13-procedural-generators-guide.md` | 已交付（源码全量核对） |
| 18 | 软件架构与文档模型文档 | `docs/01-architecture-research.md`、`docs/03-document-model.md` | 已交付 |
| 19 | 内置设计案例与素材预设 | `apps/web/public/templates/`（**24 套可编辑 `.gfxproj` + 24 张 PNG 缩略图**，完整覆盖第 26 节 20 个方向）、`assets/presets/`（7 类预设） | 已交付并目视审查 |
| 20 | 自动化测试报告 | `docs/14-test-report.md`、`tests/p0..p4/`、`tests/challenger/` | 已交付（全绿归档） |
| 21 | 性能测试报告 | `docs/07-benchmark-report.md`、`benchmarks/run-all.ts` | 已交付（优化后复测） |
| 22 | 第三方依赖及许可证清单 | `docs/02-dependency-license-inventory.md` | 已交付 |
| 23 | 已知问题清单 | `docs/15-known-issues.md`、`docs/08-security-and-status-matrix.md` | 已交付 |
| 24 | 版本更新日志 | `CHANGELOG.md` | 已交付 |
| 25 | 后续研发路线图 | `ROADMAP.md` | 已交付 |

---

## 4. 如实标注的功能完成状态矩阵

> 状态定义严格采用原规范规定级别：**`未开始`** / **`研发中`** / **`已实现，未验证`** / **`已通过自动化测试`** / **`已通过真实工作流验证`** / **`存在已知限制`**。本表绝不越级标注未经实际运行的验证状态。

| 功能域 | 对应模块 / 证据位置 | 当前状态 | 说明与已知限制 |
|---|---|---|---|
| **统一文档模型、事务、冲突检测与历史撤销** | `packages/core-doc/`、`tests/p0`、`tests/p3/test-d-collab-conflict.test.ts` | **已通过真实工作流验证** | 支持 15 类节点、`STRICT`/`NODE_LEVEL`/`FORCE` 冲突检测、选择性 `undoTransaction`、跨文档剪贴板与 `TransientRenderCache` |
| **无限画布、基础形状、多页设计、变换矩阵与对齐吸附** | `packages/geometry/`、`packages/renderer/`、`apps/web/`、`tests/p4/test-a-human-design.spec.ts` | **已通过真实工作流验证** | `hitTestDocument` 已接入 `SpatialIndex`（10k 图层平均 **`0.0844 ms`**，提速 **`1,842.2×`**）；1,000 混合图层（含 200 文本）文本缓存优化后达 **`91.9 FPS`**；Test A 全流程零错误通过 |
| **专业矢量路径编辑与 5 类布尔运算** | `packages/geometry/` (`pathkit-wasm` + `bezier-js`)、`tests/p1/test-e-vector-booleans.test.ts` | **已通过自动化测试** | 支持钢笔/铅笔、`VectorNetwork`、复合路径、5 类布尔（含 `DIVIDE`）、简化/偏移/描边轮廓化与晶格变形 |
| **Auto Layout、Constraints、组件/变体与变量** | `packages/layout/`、`packages/design-system/`、`tests/p1/test-f-layout-components.test.ts` | **已通过自动化测试** | 支持嵌套 Auto Layout (`FIXED`/`HUG`/`FILL`/`WRAP`)、组件变体、实例覆盖传播、多模式变量与 DTCG Tokens |
| **字体排版、CJK 混排、竖排与实验字体** | `packages/typography/`、`tests/p1`、`tests/p2` | **已通过自动化测试** | 支持 `fontkit` OpenType/可变轴、标点禁则、日文 `VERTICAL_RL`、沿路径排布与 12 种实验字体模式；已加固 `fontSize <= 0` / `NaN` 退化字号防护 |
| **程序化生成器 (25+10)、流场与 2D 节点图** | `packages/procedural/`、`packages/node-graph/`、`tests/p2/test-g-procedural-nodegraph.test.ts` | **已通过真实工作流验证** | 25 类几何 + 10 类渐变 + 流场粒子（`2.58M steps/s`）+ 36 类节点 DAG 与本地探索引擎；`generateVoronoi` 上限已提升至 `2,000`（实测 `1,000` 单元 `19.37 ms`）；多套内置案例实测可调参并转普通图层 |
| **标准 MCP Server（`stdio` + `/mcp`）与 `use_design`** | `packages/mcp-server/`、`tests/p3/test-b/c/d`、`docs/14-test-report.md` | **已通过真实工作流验证** | **58 项工具** + 5 Resources + 4 Prompts；已通过真实 `StdioClientTransport` + `StreamableHTTPClientTransport` 两轮 AI 创作海报、真实截图目视迭代、人机 `STRICT` 冲突检测、SVG/PDF/`.gfxproj` 导出与回读验收 |
| **MCP Client 与 5 款外部客户端配置注入** | `packages/mcp-client/`、`docs/10-mcp-client-guides.md` | **存在已知限制** | 配置生成、Diff、`.bak` 备份、JSON & Codex TOML 回读校验及内置客户端连接均通过自动化测试；**5 款第三方外部桌面/CLI 宿主程序本机实际联网/登录握手未在外部进程中实测** |
| **插件 SDK、2-Hop 沙箱与 5 个内置插件** | `packages/plugin-sdk/`、`plugins/*`、`tests/p3/test-h-plugins.test.ts` | **已通过自动化测试** | 权限拦截、QuickJS（`32 MB`/`256 KB`/`5000 ms`）+ `<iframe sandbox>` 隔离、CLI `build`/`pack`/`dev` 及 5 个内置插件均已预编译并在 Electron 桌面端实测加载（尚无 `init` 脚手架子命令） |
| **无损 SVG 导入导出与 Figma Bridge** | `packages/io/`、`packages/io/figma-plugin/`、`tests/p3/test-i-io-figma.test.ts` | **存在已知限制** | SVG 净化（含 `1e309` 拦截）与矢量保真通过测试；**不直读 `.fig` 二进制**；**配套 Figma Plugin 尚未在在线 Figma Desktop 账号环境中实际点击加载实测** |
| **PDF 导出、PDF 矢量导入原型与 ICC/CMYK 软打样** | `packages/io/src/__tests__/p4-pdf-print.test.ts`、`packages/effects/` | **存在已知限制** | `pdf-lib` 出血/裁切导出与 UCR/GCR 软打样及 ICC v2/v4 矩阵解析已通过单测；**无认证 Pantone/FOGRA 分光光度计校准，PDF 矢量导入原型不支持 `shadingFill` 网格/Type3/XObject/加密 PDF** |
| **`.gfxproj`、WAL 崩溃恢复、快照、迁移与 24 套模板** | `packages/storage/`、`scripts/generate-templates.ts`、`apps/web/public/templates/`、`tests/p4/test-j` | **已通过真实工作流验证** | Test J 通过 `.gfxproj` 打包、迁移、WAL 残缺行恢复、快照还原与断连回退；24 套 `.gfxproj` 模板（完整覆盖第 26 节 20 方向）+ 24 张 PNG 缩略图均通过回环加载、非空白校验与 Test K 界面展示审查 |
| **Web & Electron 桌面视觉交互与 Windows 安装包** | `apps/desktop/`、`apps/web/`、`tests/p4/test-k-visual-desktop.spec.ts` | **已通过真实工作流验证** | 全站 549 处 `t()` 中英双语零缺失（含色彩能力中文声明）、24 套缩略图库排版实测审查、明暗主题与停靠栏拖拽零报错，Electron 实测加载守护进程与 5 个内置插件，Windows NSIS 安装包与便携版已重新打包 |
| **1,000 / 10,000 图层、复杂路径、流场与批处理性能基准** | `benchmarks/run-all.ts`、`docs/07-benchmark-report.md` | **已通过真实工作流验证** | 已在当前 Windows x64 宿主机完成优化后全部 6 项复测（1k 混合 `91.9 FPS`、10k 裁剪 `0.015 ms/帧`、10k 渲染 `1,221.5 FPS`、10k 命中 `0.0844 ms`、`use_design` 2k 批处理 `101.88 ms`） |
