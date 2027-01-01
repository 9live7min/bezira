# Vector 第三方依赖与开源许可证合规清单

**文档编号**：Deliverable 02 (`docs/02-dependency-license-inventory.md`)  
**对应需求**：R1 依赖核查与许可证治理（`SPEC.md` §2.2）  
**核查基准日期**：`2026-12-30`  
**工具链与构建环境**：Windows x64、Node.js `v24.19.0`、pnpm `11.25.0`、无 Rust/Cargo、无 MSVC `cl.exe`/`cmake`。

---

## 1. 准入准则与合规基线

1. **许可证白名单**：项目**直接依赖**仅允许引入商业友好且无传染性义务的宽松开源许可证（Permissive Licenses），即 **`MIT`**、**`Apache-2.0`**、**`BSD-3-Clause`**、**`ISC`**。
2. **禁止与隔离条款**：严禁在运行时直接依赖 `GPL`、`AGPL`、`LGPL`、含糊双重许可（如未明确解除 GPL 约束的 `jszip`）或带有文件级弱传染条款（如 `MPL-2.0` 的 `resvg-js`）的包；对于构建工具或原生二进制所携带的**传递依赖**（如 `sharp` 预编译 `libvips`、`vite` 构建期的 `lightningcss`、`electron-builder` 辅助包），必须经 `pnpm licenses list --json` 全量盘点、隔离边界并如实记录合规义务（详见第 2.7 节）。
3. **打包解包约束**：所有包含 N-API 原生动态库（`.node`）、WebAssembly 二进制（`.wasm`）或独立拉起子进程的脚本包，必须在 `apps/desktop/electron-builder.yml` 的 `asarUnpack` 中显式声明，并统一经由 `resolveUnpackedAssetPath(relPath)` 定位。

### 许可证分布概览（直接依赖 44 项，全量已核准；传递依赖见 §2.7）

| 许可证类型 | 数量 | 代表核心依赖 |
|---|---|---|
| **`MIT`** | 33 | `electron`、`react`、`vite`、`esbuild`、`zustand`、`@modelcontextprotocol/sdk`、`zod`、`bezier-js`、`rbush`、`fontkit`、`culori`、`pdf-lib`、`fflate`、`quickjs-emscripten`、`@napi-rs/canvas`、`vitest` 等 |
| **`Apache-2.0`** | 5 | `typescript`、`pdfjs-dist`、`sharp`、`playwright`、`@playwright/test` |
| **`BSD-3-Clause`** | 2 | `pathkit-wasm`、`smol-toml` |
| **`ISC`** | 4 | `delaunator`、`d3-delaunay`、`earcut`、`lucide-react` |

---

## 2. 全量已核准第三方依赖清单

### 2.1 桌面运行时、前端框架与构建工具链

| 包名 | 锁定版本 | 许可证 | 模块格式 | 所属模块 | 角色、兼容性及风险说明 |
|---|---|---|---|---|---|
| `electron` | `^45.8.3` | `MIT` | CJS / Main | `apps/desktop` | 桌面应用外壳；兼容 Node `>= 22.12.0`。若 CI 或离线环境无法拉取 `45.8.3`，回退使用本地已缓存的 `33.4.11` |
| `electron-builder` | `^26.18.0` | `MIT` | CJS | `apps/desktop` | Windows NSIS 与便携包打包；强制配合 `asarUnpack` 解包原生二进制与 MCP 子进程入口 |
| `react` | `^19.3.1` | `MIT` | ESM | `apps/web` | 桌面与 Web 工作区 UI 视图层框架 |
| `react-dom` | `^19.3.1` | `MIT` | ESM | `apps/web` | React DOM 渲染宿主 |
| `typescript` | `~5.8.3` | `Apache-2.0` | CJS / ESM | 全仓库 | 统一通过 `tsc -b` 执行 Project References 类型检查与 `.d.ts` 生成；明确锁定 `5.8.x` 以规避 TS 7 (`tsgo`) 生态不兼容 |
| `vite` | `^8.4.6` | `MIT` | ESM | `apps/web` | Web 开发调试服务器与 Renderer 产物构建器 |
| `@vitejs/plugin-react` | `^6.4.0` | `MIT` | ESM | `apps/web` | React JSX 编译与开发热更新（Fast Refresh） |
| `esbuild` | `^0.28.2` | `MIT` | ESM / CJS | 构建管线 / `N` | 用于构建 Electron Main/Preload、Node MCP Server 及 `vector-plugin` 插件打包（替代 `tsup`） |
| `zustand` | `^5.1.1` | `MIT` | ESM | `apps/web` | 轻量级编辑器 UI/视口/选区状态 store，订阅 `@vector/core-doc` 事务流 |
| `immer` | `^11.2.26` | `MIT` | ESM | `A` (`core-doc`) | 不可变文档草稿更新，配合 `PostTransactionResolver` 事务原子提交 |
| `lucide-react` | `^1.97.0` | `ISC` | ESM | `apps/web` | 专业矢量编辑器图标系统（Tree-shakable SVG 组件） |
| `i18next` | `^27.2.17` | `MIT` | ESM | `apps/web` | 多语言核心引擎，支撑 `zh-CN`、`en-US` 及动态语言包扩展 |
| `react-i18next` | `^18.0.5` | `MIT` | ESM | `apps/web` | React 国际化钩子与组件绑定 |
| `tsx` | `^4.23.18` | `MIT` | ESM | `P` / 脚本 | 运行 TypeScript 脚本与性能基准测试入口（`benchmarks/run-all.ts`） |

### 2.2 协议通信、校验与配置解析

| 包名 | 锁定版本 | 许可证 | 模块格式 | 所属模块 | 角色、兼容性及风险说明 |
|---|---|---|---|---|---|
| `@modelcontextprotocol/sdk` | `^1.32.3` | `MIT` | ESM / CJS | `L`, `M` | 官方 MCP 协议 SDK，实现标准 `StdioServerTransport`、`StreamableHTTPServerTransport` 与 MCP Client |
| `@cfworker/json-schema` | `^4.2.0` | `MIT` | ESM | `L` | `@modelcontextprotocol/sdk` 必需的 peerDependency，用于标准 JSON Schema 运行时校验 |
| `zod` | `^4.6.7` | `MIT` | ESM / CJS | `A`, `J`, `L`, `N` | 统一校验 `DocOp`、`SceneNode`、MCP 工具输入输出、`.gfxproj` 清单及插件 Manifest |
| `express` | `^5.3.0` | `MIT` | CJS | `L` | 承载本地回环 `Streamable HTTP` 服务；需严格按 Express 5 规范显式注册 `POST/GET/DELETE /mcp`（禁止裸 `*` 路由） |
| `ws` | `^8.23.4` | `MIT` | ESM / CJS | `A`, `L`, `O` | GUI 守护进程与独立 `stdio` MCP Server 间的实时文档同步及 `capture_screenshot` RPC 通道 |
| `smol-toml` | `^1.9.1` | `BSD-3-Clause` | ESM | `M` | 安全解析、修改与回写 OpenAI Codex 的 `~/.codex/config.toml` 配置，避免破坏既有 TOML 节 |
| `nanoid` | `^6.0.2` | `MIT` | ESM | `A`, `J` | 生成无碰撞的节点 ID（`nanoid(12)`）与事务 `txId` |

### 2.3 计算几何、空间索引与程序化数学引擎

| 包名 | 锁定版本 | 许可证 | 模块格式 | 所属模块 | 角色、兼容性及风险说明 |
|---|---|---|---|---|---|
| `pathkit-wasm` | `^1.0.0` | `BSD-3-Clause` | UMD / WASM | `B` (`geometry`) | Skia PathOps 几何内核（5 类精确三次贝塞尔布尔、简化、描边转轮廓）；**需自备 `pathkit-wasm.d.ts` 与浏览器/Node 双环境 `locateFile` 加载器** |
| `bezier-js` | `^6.1.4` | `MIT` | ESM | `B` (`geometry`) | 贝塞尔曲线分割、极值包围盒、曲线偏移、求交与弧长 LUT（零全局状态污染） |
| `rbush` | `^4.0.1` | `MIT` | ESM | `B`, `C` | 二维 R-Tree 空间索引，保障 10,000+ 图层的视口裁剪、命中测试与吸附响应 |
| `delaunator` | `^5.1.0` | `ISC` | ESM | `G` (`procedural`) | 高性能平面 Delaunay 三角剖分核心算法 |
| `d3-delaunay` | `^6.0.6` | `ISC` | ESM | `G` (`procedural`) | 基于 `delaunator` 封装的裁剪 Voronoi 图与细胞几何生成器 |
| `earcut` | `^3.3.0` | `ISC` | ESM | `B`, `C` | 复杂带孔洞多边形高速三角化，供给 WebGL2 矢量填充与 Mesh 渐变渲染 |
| `simplex-noise` | `^4.0.3` | `MIT` | ESM | `F`, `G` | 确定性可复现种子的 Perlin/Simplex/Curl Noise，支撑流场粒子与程序化印刷噪声 |

### 2.4 字体排版、色彩空间、图像与无头渲染

| 包名 | 锁定版本 | 许可证 | 模块格式 | 所属模块 | 角色、兼容性及风险说明 |
|---|---|---|---|---|---|
| `fontkit` | `^3.1.1` | `MIT` | ESM | `E` (`typography`) | OpenType `GSUB`/`GPOS` 排版塑形、可变字体轴（`wght`/`wdth`/`opsz`）、字形度量与矢量轮廓路径提取 |
| `opentype.js` | `^2.0.2` | `MIT` | ESM | `E` (`typography`) | 轻量 TTF/OTF/WOFF 解析与字符路径边界补充工具 |
| `culori` | `^4.0.2` | `MIT` | ESM | `F` (`effects`) | sRGB、HSL、HSV、OKLab、OKLCH、Lab、XYZ 精确色彩空间转换与 WCAG 对比度计算 |
| `@napi-rs/canvas` | `^1.2.1` | `MIT` | CJS / N-API | `C` (`renderer`) | 预编译 Skia N-API 原生画布（`win32-x64-msvc` 开箱可用，无需 MSVC），用于无头 MCP 截图与 CLI 导出 |
| `sharp` | `^0.35.6` | `Apache-2.0` | ESM / N-API | `F`, `K` | 预编译 libvips 原生图像编解码（PNG/JPEG/WebP 缩放、DPI 元数据与 ICC Buffer 操作） |

### 2.5 导入导出、文档持久化与安全沙箱

| 包名 | 锁定版本 | 许可证 | 模块格式 | 所属模块 | 角色、兼容性及风险说明 |
|---|---|---|---|---|---|
| `pdf-lib` | `^1.17.1` | `MIT` | ESM / CJS | `K` (`io`) | 生成矢量与高 DPI 栅格混合 PDF，原生支持出血框（BleedBox）、裁切框（TrimBox）与印刷裁切标记 |
| `pdfjs-dist` | `^6.5.438` | `Apache-2.0` | ESM | `K` (`io`) | P3/P4 PDF 矢量导入研究原型（通过 `getOperatorList()` 提取基础矢量路径与文本；复杂网格渐变/加密 PDF 列为已知边界） |
| `fflate` | `^0.8.4` | `MIT` | ESM | `J` (`storage`) | 纯 MIT 高速流式 ZIP 压缩/解压库，用于 `.gfxproj` 与 `.vplugin` 归档（全面替代存在双许可风险的 `jszip`） |
| `svg-pathdata` | `^9.0.0` | `MIT` | ESM | `K` (`io`) | 无损解析 SVG `d` 属性路径指令序列（支持绝对/相对命令、弧线转贝塞尔预处理） |
| `svg-parser` | `^2.1.0` | `MIT` | ESM | `K` (`io`) | 构建 SVG AST 结构树，保留分组、属性与层级拓扑 |
| `svgo` | `^4.1.0` | `MIT` | ESM | `K` (`io`) | 可配置 SVG 导出精简与路径归一化优化 |
| `fast-xml-parser` | `^5.12.2` | `MIT` | ESM | `K` (`io`) | 严格 XML 解析与安全净化前置器（限制嵌套深度 `<= 64`、拦截 `<script>`/`on*`/`javascript:` 与外部 URL） |
| `quickjs-emscripten` | `^0.32.0` | `MIT` | ESM / WASM | `L`, `N` | 纯 WASM QuickJS 隔离沙箱，用于 `use_design` 与插件运行时；需强制调用 `ctx.dispose()` + `runtime.dispose()` 防止线性内存泄漏 |

### 2.6 自动化测试与端到端验收

| 包名 | 锁定版本 | 许可证 | 模块格式 | 所属模块 | 角色、兼容性及风险说明 |
|---|---|---|---|---|---|
| `vitest` | `^5.1.2` | `MIT` | ESM | `P` (`tests/`) | 单元测试、几何边界测试、MCP 协议集成测试（Tests B–J）运行器 |
| `playwright` | `^1.66.1` | `Apache-2.0` | ESM | `P` (`tests/`) | 浏览器（Chromium `1259`）及 Electron (`_electron`) 真实交互与视觉截图自动化核心 |
| `@playwright/test` | `^1.66.1` | `Apache-2.0` | ESM | `P` (`tests/`) | Test A、Test D、Test H 与 Test K 的端到端测试断言框架 |

### 2.7 传递依赖许可证全量透明审计（`pnpm licenses list --json` 实测）

通过执行 `pnpm licenses list --json` 对当前工作区 `pnpm-lock.yaml` 解析后的全部传递依赖进行实际盘点：所有直接依赖均符合白名单要求；同时存在以下需透明披露与边界控制的传递依赖许可证：

| 传递包名与版本 | 实际许可证标识 | 引入链路 / 作用域 | 影响评估与合规缓解措施 |
|---|---|---|---|
| **`@img/sharp-win32-x64@0.35.6`** | `Apache-2.0 AND LGPL-3.0-or-later` | 由直接依赖 `sharp@0.35.6` (`Apache-2.0`) 自动拉取的 Windows x64 预编译原生包（内含 `libvips` C 库） | **随桌面客户端运行时分发**。合规处理：`sharp` 胶水层为 `Apache-2.0`，内嵌动态库 `libvips` 适用 `LGPL-3.0-or-later`；项目**未修改 `libvips` 源码**，且在 `electron-builder.yml` 中配置 `asarUnpack: ["**/node_modules/sharp/**"]` 将其保持在独立动态库边界之外，分发安装包时须附带上游 `libvips` LGPL-3.0 许可证及源码获取声明。 |
| **`lightningcss@1.33.0`**<br>**`lightningcss-win32-x64-msvc@1.33.0`** | `MPL-2.0` | 由 `vite@8.4.6` 传递引入的 CSS 转换/压缩工具 | **仅开发与前端打包构建期运行（`devDependency`）**，不进入最终打包后的桌面客户端或 MCP Server 运行时。 |
| **`sanitize-filename@1.6.5`** | `WTFPL OR ISC` | 由 `electron-builder@26.18.0` 传递引入 | **仅安装包构建期使用（`devDependency`）**，且可依据双重许可中的 `ISC` 条款合规使用，不进入客户端运行时。 |
| **`utf8-byte-length@1.0.5`** | `WTFPL OR MIT` | 由 `electron-builder@26.18.0` 传递引入 | **仅安装包构建期使用（`devDependency`）**，且可依据双重许可中的 `MIT` 条款合规使用，不进入客户端运行时。 |
| **`truncate-utf8-bytes@1.0.2`** | `WTFPL` | 由 `electron-builder@26.18.0` 传递引入 | **仅安装包构建期使用（`devDependency`）**，用于构建期文件名截断辅助，不进入最终用户运行时产物。 |
| **`argparse@2.0.1`** / **`pako@1.0.11`** / **`type-fest@0.13.1`** | `Python-2.0` / `(MIT AND Zlib)` / `(MIT OR CC0-1.0)` | 各类工具链传递依赖（加之 `BSD-2-Clause`、`BlueOak-1.0.0`、`CC0-1.0`、`0BSD`、`Unlicense`） | 均为宽松或公共领域等效许可证，无传染性风险。 |

---

## 3. 明确淘汰/否决的候选依赖清单

以下包在 R1 技术与许可证评估阶段被明确拒绝，禁止引入项目任何工作区：

| 被否决包名 | 否决版本/属性 | 否决原因与潜在风险 | 替代方案 |
|---|---|---|---|
| **`jszip`** | 常见版本（MIT / GPLv3 双重许可） | 许可证声明存在 GPLv3 约束与法务模糊性，且同步/大包体压缩内存峰值偏高，不符合纯粹宽松许可证合规要求 | **`fflate@^0.8.4`**（纯 `MIT`，支持流式压缩与更低内存占用） |
| **`resvg-js` / `@resvg/resvg-js`** | `MPL-2.0` | `MPL-2.0` 属于文件级弱传染性（Copyleft）许可证，且高度依赖 Rust N-API 产物绑定 | **`@napi-rs/canvas@^1.2.1`**（纯 `MIT`，预编译 Skia N-API，与 Canvas2D API 高度同构） |
| **`typescript@7.1.2`** | TS-Go 原生重写版 | 处于向 Go 原生二进制迁移阶段，JS Compiler API 行为变更且与 `vite`、`vitest`、`tsc -b` 现有 TypeScript 插件生态存在兼容性断层风险 | **`typescript@~5.8.3`**（`Apache-2.0`，稳定支持 `composite` + `.d.ts` 构建） |
| **`paper`** | `0.17.1` | 强依赖 UMD 全局单例 `paper.project` 隐式上下文，多文档、并发 MCP 调用及无头渲染下存在致命状态串扰与泄漏 | **`pathkit-wasm@^1.0.0`** + **`bezier-js@^6.1.4`** |
| **`isolated-vm`** | 原生 V8 Isolate C++ 绑定 | 依赖 `node-gyp` 与本机 MSVC `cl.exe` 工具链现场编译，在无编译器环境与不同 Node ABI 下极易构建失败 | **`quickjs-emscripten@^0.32.0`**（纯 WASM，零原生编译依赖且跨 Node/Browser 行为一致） |
| **`better-sqlite3`** | 原生 SQLite C++ 绑定 | 同上，缺乏无 MSVC 环境的确定性离线构建保障，且单机设计文件更适合可归档、易增量追踪的开放包结构 | **`.gfxproj`（`fflate` ZIP）+ NDJSON WAL 恢复日志** |
| **`tsup`** | 构建封装器 | 与特定 TypeScript 编译内核耦合且为多余封装层 | **`tsc -b` + `vite` + `esbuild`** |
| **`canvaskit-wasm`（全量）** | 数 MB 全量 Skia WASM | 包体过大且缺少桌面原生 CJK 字体回退与 DirectWrite 混排能力 | **`pathkit-wasm`**（几何）+ **Canvas2D/WebGL2/`@napi-rs/canvas`**（混合渲染） |

---

## 4. 原生二进制、WASM 打包与风险缓解策略

### 4.1 Electron ASAR 解包清单（`asarUnpack`）
Electron 打包生成的 `app.asar` 默认只读且无法被 Windows `LoadLibrary`、Node `dlopen` 或子进程 `spawn` 直接执行内部原生库与独立脚本。因此 `apps/desktop/electron-builder.yml` 必须强制配置：

```yaml
asar: true
asarUnpack:
  - "**/*.node"
  - "**/*.wasm"
  - "packages/mcp-server/dist/**"
```

**直接受控的高风险资源列表**：
1. **`@napi-rs/canvas`**：原生 `.node` 动态库（`skia.win32-x64-msvc.node`）。
2. **`sharp`**：原生 `.node` 及预编译 `libvips` 共享库。
3. **`pathkit-wasm`**：`pathkit.wasm`（同时服务浏览器 `public/` 静态资产与 Node 解包路径）。
4. **`quickjs-emscripten`**：QuickJS WASM 二进制（`@jitl/quickjs-wasmfile-*` 等 `.wasm` 变体）。
5. **`packages/mcp-server/dist/**`**：供桌面端派生或外部客户端注册调用的独立 Node `stdio` MCP Server 可执行入口。

**统一路径解析契约**：在共享底层工具中提供 `resolveUnpackedAssetPath(relPath)`，当检测到路径位于 `app.asar` 内部时自动重写为 `app.asar.unpacked`，保证开发态（`pnpm dev:desktop`）与生产态（`pnpm dist:win` 安装包）行为完全一致。

### 4.2 pnpm 构建白名单与离线容错
1. **构建脚本安全白名单**：在根目录配置 `pnpm-workspace.yaml` 的 `onlyBuiltDependencies: ["electron", "esbuild", "@napi-rs/canvas", "sharp"]`，仅放行上述四个已验证拥有预编译产物下载/解包逻辑的包执行 install script，拦截未知三方包的隐式脚本执行。
2. **Electron 二进制离线回退**：优先使用 `electron@^45.8.3`；若在受限网络 CI 环境中二进制拉取失败，构建脚本自动探测 `%LOCALAPPDATA%\electron\Cache` 下已验证存在的 `electron-v33.4.11-win32-x64.zip` 进行降级锁定打包，确保桌面端构建 100% 可复现。
3. **WASM 内存泄漏治理**：针对 `quickjs-emscripten` 与 `pathkit-wasm`（手动分配的 `Path` 对象），在封装层强制推行 `try ... finally` 确定性释放策略（`path.delete()`、`ctx.dispose()`、`runtime.dispose()`），并在 Test C 与性能基准中监控连续 500 次调用后的堆内存增长。
4. **传递依赖持续审计**：每次变更 `pnpm-lock.yaml` 后必须运行 `pnpm licenses list` 核对传递依赖，确保不引入任何隐藏的 `GPL`/`AGPL`/`LGPL` 许可证包。
