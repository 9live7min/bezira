# Vector Studio P4 性能基准测试报告

**文档编号**：Deliverable 21 (`docs/07-benchmark-report.md`)  
**对应阶段**：P4 性能基准实测与深度优化复测  
**执行命令**：`pnpm bench`（调用 `tsx benchmarks/run-all.ts`，退出码 `0`）  
**测试脚本**：[`benchmarks/run-all.ts`](../benchmarks/run-all.ts)（说明见 [`benchmarks/README.md`](../benchmarks/README.md)）

> **真实性声明**：本报告所有数据均来自 `2026-12-31T01:42:19.427Z` 在当前 Windows x64 宿主机上实际运行 `pnpm bench` 的实时测量输出（使用 `performance.now()`、`process.memoryUsage().heapUsed` 与 `os` 系统信息），未包含任何估算或虚构数值。

---

## 1. 测试硬件与运行时环境

| 维度 | 实测值 |
|---|---|
| **测试时间 (UTC)** | `2026-12-31T01:42:19.427Z` |
| **操作系统** | `win32 x64`（Windows `10.0.26300`） |
| **处理器 (CPU)** | `Intel(R) Core(TM) Ultra 7 255HX`（20 逻辑核心 @ `2880 MHz`） |
| **系统内存** | 总计 `15707.23 MB`（`16,470,224,896 bytes`），测试启动时可用 `3055.63 MB` |
| **Node.js / V8** | `Node.js v24.19.0`（`V8 13.6.233.17-node.51`） |
| **字体环境** | `Arial`, `Segoe UI`（加载自 `C:\Windows\Fonts`） |

---

## 2. 六项核心基准实测汇总（优化后复测）

| 基准项 | 测试场景与规模 | 核心耗时 / 吞吐指标 | 内存 (`heapUsed` Δ) | 较初版优化幅度 |
|---|---|---|---|---|
| **Bench 1** | 1,000 混合矢量/文本图层渲染 + 10 帧平移缩放 (`1280×720`) | 完整 PNG 截图 `190.93 ms`；10 帧平均 **`10.88 ms/帧`**（**`91.9 FPS`**，min `3.57 ms`, max `27.97 ms`） | `-0.90 MB`（含 GC 回收） | `29.23 → 10.88 ms/帧`（**`2.69×`**，跨过 60 FPS） |
| **Bench 2** | 10,000 图层 `SpatialIndex` (`rbush`)、视口裁剪、命中测试与渲染 | R-Tree 构建 `62.76 ms`；视口裁剪 **`0.0150 ms/帧`**；带索引 `hitTestDocument` **`0.0844 ms`** vs 未索引 `155.44 ms`（**`1,842.2×` 加速**）；10 帧渲染 **`0.82 ms/帧`**（**`1,221.5 FPS`**） | 构建 `+42.65 MB` | 命中 `171.20 → 0.0844 ms`（**`>1,840×`**）；渲染 `2.49 → 0.82 ms/帧` |
| **Bench 3** | 复杂三次贝塞尔路径 (`1,024` 段/图形) `pathkit-wasm` 布尔与简化 | WASM 冷启动 `10.83 ms`；`UNION` **`39.76 ms`**；`SUBTRACT` **`35.84 ms`**；`simplifyVectorNetwork` **`6.61 ms`**（`1,024 → 100` 段） | `+53.11 MB` | 稳定 |
| **Bench 4** | 程序化流场 (`5,000` 粒子 × `100` 步) 与 Voronoi (`1,000` 站点) | 流场 **`194.11 ms`**（**`2.58M steps/sec`**，`169,328` 三次段）；`evaluateGenerator('voronoi', sites=1000)` **`19.37 ms`**（完整 **`1,000` 单元**）；直接 `d3-delaunay` `10.53 ms` | 流场 `+101.01 MB`；Voronoi `-28.99 MB`（GC） | 解除 `250` 单元硬上限，完整产出 `1,000` 单元 |
| **Bench 5** | 顺序 MCP 工具调用 vs 单次 `use_design` QuickJS 沙箱批处理 | **500 节点**：`4,648.22 ms` vs **`60.25 ms`**（**`77.15×` 加速**）；**2,000 节点**：`24,448.72 ms` vs **`101.88 ms`**（**`239.98×` 加速**，`19,631.2 ops/s`） | 顺序 `+34.88 / +87.16 MB`；批处理 `+31.25 / -10.97 MB` | 稳定高吞吐 |
| **Bench 6** | 10,003 节点 + 嵌入式 PNG `.gfxproj` 存取与 WAL 重放 (`500` tx) | `saveGfxProjToBytes` **`295.37 ms`**（`0.78 MB` ZIP）；`loadGfxProjFromBytes` **`141.53 ms`**；WAL 追加 `493.49 ms` / 重放 **`4.05 ms`**（**`123,401.9 tx/sec`**） | 保存 `+15.67 MB`；加载 `+43.00 MB`；WAL `+11.40 MB` | 稳定 |

---

## 3. 分项详细实测结果

### 3.1 Bench 1：1,000 混合矢量/文本图层渲染与 10 帧平移缩放

- **场景构建**：单个 `2400×1800` 画板包含 `400` 个 `SHAPE`（矩形/椭圆/多边形/星形）、`400` 个三次贝塞尔 `VECTOR_PATH` 与 `200` 个 `TEXT` 节点（共 `1,000` 图层）。
- **核心优化**：在 `TransientRenderCache` 中引入 `textlayout:${nodeId}` 文本排版结果缓存（`computeTextLayoutHash`）、字形路径指令 `WeakMap` 预编译缓存、原生形状直接路径发射（消除每帧 `shapeNodeToVectorNetwork` 分配）及 `VectorNetwork` 编译缓存。

| 指标 | 优化前（初版） | 优化后（最新实测） |
|---|---:|---:|
| `HeadlessCanvasBackend.captureRegion` (PNG 1280×720) | `207.98 ms` | **`190.93 ms`**（`216.8 KB`） |
| 10 帧平移缩放平均渲染耗时 | `29.23 ms/frame` | **`10.88 ms/frame`** |
| 10 帧耗时区间 (Min / Max) | `8.84 ms` / `50.90 ms` | **`3.57 ms` / `27.97 ms`** |
| 等效渲染帧率 (Effective FPS) | `34.2 FPS` | **`91.9 FPS`** |
| 每帧平均渲染节点 / 裁剪节点 | `467.1` / `533.9` | `467.1` / `533.9` |
| `heapUsed` 增量 | `-0.89 MB` | `-0.90 MB` |

### 3.2 Bench 2：10,000 图层 `SpatialIndex` (`rbush`)、视口裁剪、命中测试与渲染

- **场景构建**：`10,000` 个可见矢量节点（8,000 `SHAPE` + 2,000 三次贝塞尔 `VECTOR_PATH`）按 `100×100` 网格分布于 `12000×12000` 世界坐标空间。
- **核心优化**：`hitTestDocument` 支持可选 `spatialIndex?: SpatialIndex`，`SpatialIndex` 自动按描边外扩/箭头翼扩展局部包围盒（`computeNodePaddedLocalBounds`），并在 `InfiniteCanvas.tsx` 全部 4 处交互点击/双击/右键命中入口全面启用（`editor-store.ts` 同步保障容器平移与图层重排时索引一致）。

| 测试子项 | 实测数值 | 说明 |
|---|---|---|
| `SpatialIndex.rebuild(10,000)` | `62.76 ms` | `heapUsed` 增量 `+42.65 MB`（`size = 10,000`） |
| `SpatialIndex.searchRect` 视口裁剪（10 帧平均） | `0.0150 ms/frame` | 平均每帧可见候选 `79.3 / 10,000`（裁剪率 `99.21%`） |
| `hitTestDocument`（**带 `SpatialIndex`**，50 点平均 / 最大） | **`0.0844 ms`** / `0.86 ms` | 精确矢量/裁切/组冒泡等价命中（平均命中 `1.0`），较线性基线提速 **`1,842.2×`** |
| `hitTestDocument`（未索引基线，50 点平均 / 最大） | `155.44 ms` / `224.29 ms` | 全树线性遍历对照基线（平均命中 `1.0`） |
| `SpatialIndex.hitPoint` 纯 R-Tree 候选框检索（50 点平均） | `0.0014 ms` | 纯包围盒初筛耗时 |
| 10 帧平移渲染（启用 `SpatialIndex`，`1280×720`） | **`0.82 ms/frame`**（**`1,221.5 FPS`**） | 平均每帧渲染 `79.3` 节点、裁剪 `9,920.7` 节点 |
| `HeadlessCanvasBackend.captureRegion` (PNG 1280×720) | `73.63 ms` | PNG 大小 `84.4 KB`（`86,394 bytes`） |

### 3.3 Bench 3：复杂三次贝塞尔路径（`1,024` 段/路径）、布尔运算与路径简化

- **测试几何**：两条相互重叠的封闭周期波浪三次贝塞尔 `VectorNetwork`（每条精确包含 `1,024` 个三次曲线段与 `1,024` 个顶点）。

| 操作 | 迭代次数 | 平均耗时 | Min / Max | 输出拓扑规模 |
|---|---|---|---|---|
| `initPathKit()` WASM 冷启动 | 1 | `10.83 ms` | — | — |
| `booleanOperateNetworks(..., 'UNION')` | 5 | `39.76 ms` | `33.40 ms` / `47.96 ms` | `1,188` 段，`1,188` 顶点 |
| `booleanOperateNetworks(..., 'SUBTRACT')` | 5 | `35.84 ms` | `31.26 ms` / `40.95 ms` | `1,148` 段，`1,148` 顶点 |
| `simplifyVectorNetwork(netA, 1.5)` | 5 | `6.61 ms` | `4.22 ms` / `13.17 ms` | `100` 段，`100` 顶点（段数压缩 `90.2%`） |

- **整体 `heapUsed` 增量**：`+53.11 MB`（`55,684,656 bytes`）。

### 3.4 Bench 4：程序化流场 (`5,000 × 100` 步) 与 Voronoi (`1,000` 站点)

| 子项 | 实测耗时 | 吞吐 / 产出规模 | `heapUsed` Δ |
|---|---|---|---|
| `evaluateFlowField` (`CURL`, `5,000` 粒子 × `100` 步) | **`194.11 ms`** | **`2.58M steps/sec`**（`2,575,818 steps/s`）；产出 `5,000` 条流线、`174,328` 顶点、`169,328` 三次贝塞尔段 | `+101.01 MB` |
| `evaluateGenerator('voronoi', { sites: 1000, relaxations: 1 })` | **`19.37 ms`** | 完整产出 **`1,000` 单元**（`5,889` 顶点、`5,889` 线段；上限已放宽至 `2,000`） | `-28.99 MB`（含 GC） |
| 直接 `d3-delaunay` 1,000 站点 + 1 次 Lloyd 松弛 + `VectorPathNode` 构建 | `10.53 ms` | 产出 `1,000` 单元、`5,885` 顶点、`5,885` 线段 | `+18.90 MB` |

### 3.5 Bench 5：顺序 MCP 工具调用 vs 单次 `use_design` QuickJS 沙箱批处理

| 节点规模 | 顺序 `create_shape` (HTTP MCP) | 单次 `use_design` (QuickJS 沙箱) | 加速比 |
|---|---|---|---|
| **500 节点** | `4,648.22 ms`（`9.30 ms/次`，`107.6 ops/s`） | **`60.25 ms`**（沙箱内部 `56 ms`，`8,299.0 ops/s`） | **`77.15×`** |
| **2,000 节点** | `24,448.72 ms`（`12.22 ms/次`，`81.8 ops/s`） | **`101.88 ms`**（沙箱内部 `92 ms`，**`19,631.2 ops/s`**） | **`239.98×`** |

### 3.6 Bench 6：大型 `.gfxproj` (`10,000` 节点 + 嵌入式 PNG) 存取与 WAL 重放 (`500` tx)

| 操作 | 实测耗时 | 体积 / 吞吐指标 | `heapUsed` Δ |
|---|---|---|---|
| `saveGfxProjToBytes`（Zod 净化 + SHA-256 + ZIP level 6） | **`295.37 ms`** | 输出 `.gfxproj` 压缩包 `0.78 MB`（`813,906 bytes`） | `+15.67 MB` |
| `loadGfxProjFromBytes`（unzip + SHA-256 校验 + 全量 Zod 校验） | **`141.53 ms`** | 完整恢复 `10,003` 节点与嵌入式资源 | `+43.00 MB` |
| `WalRecoveryStore.appendTransaction` × 500（每笔含 `handle.sync()`） | `493.49 ms` | NDJSON 日志 `100.0 KB`（`102,450 bytes`），约 `0.99 ms/tx` | — |
| `WalRecoveryStore.replay`（500 tx + 逐行 Zod 校验） | **`4.05 ms`** | **`123,401.9 tx/sec`** | `+11.40 MB` |

---

## 4. 已解决瓶颈与后续演进方向

### 4.1 本轮已实测修复的 3 项初版瓶颈
1. **`hitTestDocument` 万级图层线性扫描**（`171.20 ms → 0.0844 ms`，提速 **`1,842.2×`**）：已接入 `SpatialIndex` 与描边外扩包围盒，并通过 2,000 节点精确等价单测与画布全入口集成。
2. **高密度混合/文本画板帧耗时**（`29.23 ms / 34.2 FPS → 10.88 ms / 91.9 FPS`）：已为文本排版、原生图形路径和 `VectorNetwork` 编译结果增加缓存，实测轻松突破 60 FPS。
3. **`generateVoronoi` 参数硬夹紧（250 上限）**：已提升上限至 `2,000` 站点并同步 schema，实测 `sites: 1000` 在 `19.37 ms` 内完整产出 `1,000` 单元。

### 4.2 仍需关注的工程特征与后续优化方向
1. **单次超大规模批量写入的 `SpatialIndex.rebuild` 耗时（`62.76 ms` / 10k 节点）**：当单笔事务一次性变更超过 `24` 个节点或涉及全树重排时，会触发全量 R-Tree 重建；后续版本可将超大文档的增量索引构建迁移至 Web Worker 或后台分片更新。
2. **顺序 MCP 单工具调用的协议往返固定开销（`9–12 ms/次`）**：AI 创建或修改超过 `20` 个节点时，应始终优先使用 `use_design` 沙箱脚本（实测 `19,631 ops/s`、`239.98×` 加速）。
3. **WAL 逐笔 `fsync` 落盘开销（`~0.99 ms/tx`）**：当前已由 `DocumentStore` 在拖拽结束时合并事务，避免高频拖动触发频繁 `fsync`；如后续接入高频远程协同，可引入组提交（Group Commit）批落盘。
