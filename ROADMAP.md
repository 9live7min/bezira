# Vector Studio 工程路线图（Roadmap）

本路线图基于 `v0.1.0` 实测性能基准（[docs/07-benchmark-report.md](./docs/07-benchmark-report.md)）与已知边界（[docs/15-known-issues.md](./docs/15-known-issues.md)）制定，优先解决已量化的工程瓶颈并逐步扩展渲染、印刷、协作与生态能力。

---

## v0.2.0 — 性能深挖与核心交互优化（短期）

- **万级图层交互点击提速（171 ms → < 1 ms）**
  - 为 `packages/geometry/src/bounds-and-hit.ts` 的 `hitTestDocument` 接入可选 `SpatialIndex`（`rbush`）候选预筛，消除 10,000 图层下的 $O(N)$ 全树线性遍历瓶颈。
- **高密度文本与矢量离屏缓存优化**
  - 在 `TransientRenderCache` 中缓存 `TextLayoutResult`、`Path2D` 对象及分块离屏瓦片，将 1,000 混合文本/矢量画板平移缩放从 `34 FPS` 提升至稳定 `60 FPS+`。
- **程序化引擎增强**
  - 放宽 `generateVoronoi` 的 `sites` 250 单元硬夹紧上限至 `2,000+`（保留 UI 推荐区间提示）；
  - 为程序化图层与节点图增加后台 Worker 异步求值通道，避免大参数拖动阻塞主线程 UI。
- **插件开发者工具完善**
  - 为 `vector-plugin` CLI 新增 `init` 交互式/模板脚手架命令与本地插件签名校验；
  - 增强桌面端插件面板热重载（结合 `vector-plugin dev` 自动刷新沙箱与 iframe）。
- **外部 MCP 客户端实机互操作验证矩阵**
  - 补齐 Antigravity、Codex、Claude Code、Claude Desktop、Cursor 实机宿主握手清单与自动化诊断命令（`vector-mcp doctor`）。

---

## v0.3.0 — WebGPU 渲染后端与矢量/印刷专业深化（中期）

- **WebGPU 矢量与滤镜加速后端**
  - 在 `@vector/renderer` 现有 Canvas2D / WebGL2 抽象层之上引入可选 WebGPU 渲染管线（保留 Canvas2D 稳定回退），加速高分辨率网格渐变、实时模糊与 13 种程序化印刷纹理 Shader 合成。
- **完整 ICC 多维 LUT 与专业印刷工作流**
  - 扩展 `@vector/effects` 支持 ICC v4 `A2B0`/`B2A0` 多维查找表（CLUT）色域映射与专色通道预览；
  - 增强 PDF 导出保留更多矢量渐变与专色叠印（Overprint）元数据，减少高 DPI 栅格降级面。
- **PDF 矢量导入增强**
  - 扩展 `packages/io/src/pdf-import.ts` 支持常见线性/径向 `shadingFill` 重构、嵌套 Form XObject 展开与透明度组（Soft Mask）解析。
- **跨平台桌面打包**
  - 在现有 Windows x64（NSIS + 便携版）基础上扩展 macOS（Universal DMG）与 Linux（AppImage）构建流水线及自动更新验证。

---

## v0.5.0 — 实时多人协同（CRDT）与插件市场基础（中长期）

- **基于统一事务模型的 CRDT 协同层**
  - 在现有 `DocumentStore` + `DocOp` + `NODE_LEVEL` 冲突检测基础上，引入可离线合并的 CRDT / OT 同步协议与多人光标/实时评论层，实现多人类设计师 + 多 AI Agent 并发协作。
- **扩展节点图与动画时间轴原型**
  - 激活 `TimeIndex` 节点与关键帧驱动通道，支持程序化动效导出（SVG SMIL / Lottie JSON / 序列帧 / WebM）。
- **开放插件目录与安全审核机制**
  - 支持 `.vplugin` 签名验证、权限变更二次确认弹窗与本地/私有团队插件源同步。

---

## v1.0.0 — 生产级稳定 API 与开放设计工作室生态（长期）

- 冻结 `@vector/core-doc` 文档模型 v1 持久化契约、`.gfxproj` 开放归档标准、`@vector/plugin-sdk` `apiVersion: "1.0"` 与 MCP Server 稳定工具语义；
- 提供完整的无头批量渲染 CLI 与 CI 设计回归视觉对比工具链，让 Vector 既可作为独立桌面矢量设计软件，也可作为 AI Agent 与自动化设计管线的底层几何引擎。
