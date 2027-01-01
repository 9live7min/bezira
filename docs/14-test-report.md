# Vector Studio 自动化测试与真机工作流验收报告

**文档编号**：Deliverable 20 (`docs/14-test-report.md`)  
**测试时间**：`2026-12-31`（Windows 11 x64 `10.0.26300` / Node.js `v24.19.0` / Electron `45.8.3` / Vitest `5.1.2` / Playwright `1.66.1`）  
**工作区**：`<repo-root>`

> **真实性声明**：本报告全部测试数据均由本机实际执行命令测得，不存在任何模拟替代或虚报通过。

---

## 1. 总体验收矩阵

| 检验类别 | 执行命令 | 实测结果 | 覆盖范围与细节 |
|---|---|---|---|
| **全仓 TypeScript 类型检查** | `pnpm typecheck` (`tsc -b tsconfig.json`) | **PASS (`0`)** | 全部 16 个工作区包/应用零类型错误 |
| **全仓 Monorepo 构建** | `pnpm build` | **PASS (`0`)** | 14 个 `packages/*` + `apps/web` + `apps/desktop` |
| **Web 生产包构建** | `pnpm --filter @vector/web build` | **PASS (`0`)** | 产出 `apps/web/dist-web/` 与 `pathkit.wasm` |
| **桌面构建与依赖装配** | `pnpm --filter @vector/desktop build` | **PASS (`0`)** | 编译主进程、复制 `preload.cjs`、staged 165 个依赖 |
| **Vitest 全仓单元/集成/对抗套件** | `pnpm test` (`vitest run`) | **PASS — 50/50 文件，296/296 用例** | 耗时 `7.80s`，覆盖全部核心包、Tests B–J、18 项对抗安全探测及空间索引/文本缓存/双语回归 |
| **Playwright Web & Electron E2E** | `pnpm test:e2e` (`playwright test`) | **PASS — 8/8 规格用例** | 耗时 `24.3s`，覆盖 P0–P4 & Tests A / K，零控制台错误、零未捕获异常 |
| **实时 MCP 双传输端到端演练** | `StdioClientTransport` + `StreamableHTTPClientTransport` 实机脚本 | **PASS** | `stdio` + `Streamable HTTP` 均发现 `58` 工具 / `5` Resources / `4` Prompts；两轮 `use_design` + 截图目视迭代 + 人机冲突检测 + SVG/PDF/`.gfxproj` 导出回读全通 |
| **性能基准复测** | `pnpm bench` (`tsx benchmarks/run-all.ts`) | **PASS (`0`)** | 6/6 基准完成，实测结果归档于 [docs/07-benchmark-report.md](./07-benchmark-report.md) |
| **启动脚本语法校验** | PowerShell AST `Parser::ParseFile` | **PASS (`0` 解析错误)** | `scripts/start-windows.ps1`、`scripts/start-web-dev.ps1` |
| **24 套内置模板回环与非空白校验** | `pnpm exec tsx scripts/generate-templates.ts` | **PASS (`0`)** | 24/24 `.gfxproj` Zod+SHA256 校验通过；24/24 PNG 缩略图 RGB σ=`33.6–108.0`、目视审查通过 |

---

## 2. 第 29 节 Tests A–K 逐项验收映射

| 测试编号 | 测试目标 | 对应测试文件 | 结果与实测证据 |
|---|---|---|---|
| **Test A** | 人工设计工作流（多页、绘制、变换/斜切/重复变换、重命名、撤销重做、`.gfxproj` 保存重开） | `tests/p4/test-a-human-design.spec.ts` | **PASS**（Playwright 实测零报错） |
| **Test B** | 真实 MCP 协议调用（`stdio` 与 `Streamable HTTP` 官方 SDK 连接、工具发现、Zod 校验、Resources/Prompts、分页与订阅） | `tests/p3/test-b-mcp-protocol.test.ts` + 实机双传输演练 | **PASS**（实测 `58` 工具 / `5` Resources / `4` Prompts） |
| **Test C** | `use_design` 千级元素批量脚本、实时同步、性能、报错行列定位、原子回滚与 QuickJS 沙箱隔离 | `tests/p3/test-c-use-design-sandbox.test.ts` | **PASS**（1,006 节点单事务提交 + 超时/OOM/栈溢出/宿主隔离全通） |
| **Test D** | 人机协同、版本冲突（`STRICT`/`NODE_LEVEL`）、增量读取与选择性回滚（`undoTransaction`） | `tests/p3/test-d-collab-conflict.test.ts` + 实机双轮演练 | **PASS**（重叠冲突拦截、非重叠合并、单 AI 事务精准撤销） |
| **Test E** | 专业矢量路径编辑、5 类布尔运算（含 `DIVIDE`）、复杂自相交/孔洞、简化偏移与描边轮廓化 | `tests/p1/test-e-vector-booleans.test.ts` | **PASS**（4/4） |
| **Test F** | 嵌套 Auto Layout、Constraints、Component/Variant 实例覆盖传播与多模式 Design Variables | `tests/p1/test-f-layout-components.test.ts` | **PASS**（3/3） |
| **Test G** | 25 几何 + 10 渐变 + 流场粒子 + 12 实验字体 + 13 印刷肌理 + 节点图求值与转可编辑图层 | `tests/p2/test-g-procedural-nodegraph.test.ts` | **PASS**（3/3） |
| **Test H** | 插件 SDK、2-Hop QuickJS + `<iframe sandbox>` 隔离、权限网关、CLI 打包与 5 个内置插件 | `tests/p3/test-h-plugins.test.ts` + `packages/plugin-sdk` | **PASS**（11/11） |
| **Test I** | 无损 SVG 导入导出、安全净化、Figma Bridge 往返、配套 Figma 插件校验与 PDF 矢量导入原型 | `tests/p3/test-i-io-figma.test.ts` | **PASS**（2/2；真实在线 Figma Desktop 人工加载尚未在外部账号实测，已如实标注限制） |
| **Test J** | `.gfxproj` 存取、0.9→1.0 迁移、WAL 残缺行崩溃恢复、快照回滚、异常参数与断连恢复 | `tests/p4/test-j-reliability-recovery.test.ts` | **PASS**（4/4） |
| **Test K** | 真实浏览器与 Electron 桌面端界面截图审查（24 模板缩略图库、软打样、中英切换、深浅主题、面板拖拽、5 插件加载） | `tests/p4/test-k-visual-desktop.spec.ts` | **PASS**（Web + Electron 2/2 零控制台/页面错误，已逐张目视核查并修复模板卡片网格高度裁切问题） |
| **Gate 2** | 对抗性安全与退化几何探测（Host 头 DNS Rebinding、Bearer 鉴权、路径穿越、XXE/XSS/1e309 SVG、栈溢出/OOM、退化字号） | `tests/challenger/adversarial-probes.test.ts` | **PASS**（18/18） |

---

## 3. 实时 AI 经 MCP 双轮创作与视觉反馈实测记录

使用官方 `@modelcontextprotocol/sdk` 客户端实测两条真实链路：

1. **Stdio 链路**（`node packages/mcp-server/dist/cli-stdio.js --local`）：
   - `listTools` = `58`、`listResources` = `5`、`listPrompts` = `4`；
   - 通过 `create_frame` + `create_shape` + `capture_screenshot` 成功返回 `5,784 B` 真实 PNG。
2. **Streamable HTTP 链路**（`VectorDaemonServer` 监听 `127.0.0.1` + Bearer 鉴权）：
   - **第一轮创作**：AI 单次调用 `use_design` 创建 `800×1120` 中日英现代几何展海报（含画板、暗色舞台、红蓝几何圆盘、12 重轨道圆环、斜向建筑梁、标题/中日文副标题与三栏信息），再通过 `create_procedural_layer` 叠加 `lissajous` 参数化曲线；调用 `capture_screenshot(includeMetrics: true)` 获取 `256,796 B` 真实 PNG 及客观指标（`minTextContrastRatio: 4.44`、`avgTextContrastRatio: 8.49`）。
   - **人机协同冲突演练**：人类用户在共享 `DocumentStore` 上修改红盘节点 → AI 携带旧 `baseVersion` 以 `STRICT` 策略更新被准确拦截（`conflictDetected: true`）→ AI 调用 `get_document_version(sinceVersion)` 感知增量变更（`deltaHasChanges: true`）。
   - **第二轮视觉精修与导出**：AI 在最新版本上追加底部徽章与金色强调线，二次截图（`258,163 B` PNG，`avgTextContrastRatio` 提升至 `8.67`，徽章对比度 `10.48` AAA）；随后通过 `export_nodes` / `save_project` 导出 `SVG`（`4,947 B`）、`PDF`（`341,930 B`）与 `.gfxproj`，并经 `loadGfxProjFromBytes` 回读验证全部 `35` 个可编辑节点与人类修改完整保留。

---

## 4. 新增回归单测明细（本轮优化补充）

- `packages/geometry/src/__tests__/spatial-hit-test.test.ts`（2 组综合用例）：验证带/不带 `SpatialIndex` 的 `hitTestDocument` 在旋转、外描边、箭头、嵌套组、裁切容器、锁定隐藏祖先及 2,000 节点场景下输出 100% 等价且平均查询 `< 2 ms`。
- `packages/renderer/src/__tests__/text-layout-cache.test.ts`（2 组综合用例）：验证 `computeTextLayoutHash` 确定性、重复平移缩放帧缓存命中、属性变更自动失效及冷热渲染逐像素一致。
- `apps/web/src/__tests__/i18n-ui-polish.test.ts`（5 项用例）：验证 `en-US` 与 `zh-CN` 全部递归词典键 100% 对称、全工具提示完整、`COLOR_MANAGEMENT_CAPABILITIES` 中文字段及模板双语/缩略图契约。
- `packages/procedural/src/__tests__/procedural.test.ts`：新增 `evaluateGenerator('voronoi', { sites: 1000 })` 完整产出校验。
