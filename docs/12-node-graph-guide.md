# Vector Studio 2D 非破坏性节点图系统指南

**文档编号**：Deliverable 16 (`docs/12-node-graph-guide.md`)  
**覆盖源码**：[`packages/node-graph/src/`](../packages/node-graph/src/)（`types.ts`、`catalog.ts`、`compiler.ts`、`evaluator.ts`）与 UI 节点编辑器 [`apps/web/src/panels/node-graph/NodeGraphEditor.tsx`](../apps/web/src/panels/node-graph/NodeGraphEditor.tsx)

---

## 1. 设计理念与文档集成模型

Vector 的节点图系统以 **`NODE_GRAPH`** 节点（`SceneNode` 之一）的形式内嵌在统一文档模型中，做到**完全非破坏性**与**可随时烘焙为普通矢量图层**两全：

- `NODE_GRAPH` 节点存储完整的 `VisualNodeGraph`（`nodes`、`edges`、可选 `subgraphs`）、`exposedParams`、`seed` 与 `outputSummary`；
- 渲染阶段通过 `evaluateVisualNodeGraph()` 按需异步求值，产出瞬态 `SceneNode[]` 存入 `TransientRenderCache`（不污染持久化文档 JSON）；
- 支持通过 `DocLayerRef` 节点非破坏性引用文档内已有图层，实现“画布图层 → 节点图加工 → 实时画布绑定”闭环；
- 任何时刻可通过 **Convert to Editable Layers**（`convertNodeGraphToEditableLayersOps` / MCP 工具 `convert_procedural_to_paths` / `vec.convertToEditableLayers`）将求值结果物化为普通 `GROUP` + `VECTOR_PATH`/`SHAPE` 子图层（可选 `keepGraphInstance: true` 保留原节点图或替换原节点）。

---

## 2. 端口类型系统与严格类型校验（10 种 Socket）

`SOCKET_TYPES`（`packages/node-graph/src/catalog.ts`）定义 10 种强类型端口：

| 端口类型 (`NodeSocketType`) | 运行时数据形态 | 典型来源 / 消费节点 |
|---|---|---|
| `NUMBER` | 有限标量数值 | `Number`、`Seed`、`TimeIndex`、`MathOp`、`Trigonometry`、`MapRange`、`Noise1D`、`RandomRange` |
| `VEC2` | `{ x: number, y: number }` | `Vec2`、`CombineVec2`、`Transform`、`RepeatLinear`、`RepeatRadial` |
| `COLOR` | 归一化 RGBA `{ r, g, b, a }` | `Color`、`ColorRamp`、`SetFill`、`SetStroke`、`GradientArt` |
| `PATH` | `PathValue`（含 `VectorNetwork`、变换与填描） | `PrimitiveShape`、`BooleanOp`、`PathOffset`、`Lissajous`、`DocLayerRef` |
| `SHAPE_LIST` | `SceneNode[]` 图形集合 | 全部阵列/几何加工/样式节点与最终 `SceneOutput` |
| `FIELD` | `FieldValue`（含 `sample(x, y) -> { value, vx, vy }`） | `Noise2D` → `FlowStreamlines` |
| `IMAGE` | `ImageValue`（含像素缓冲区与 `sample(u, v) -> ColorRGBA`） | `ImageInput` |
| `STYLE` | `StyleValue`（`fills`/`strokes`/`opacity`/`blendMode`/`printTextures`） | `ColorRamp`、`PrintTexture` → `SetFill` / `SetStroke` |
| `NUMBER_CURVE` | `{ points: Point[], mode: 'LINEAR' \| 'SMOOTH' }` | `CurveRamp` → `ColorRamp` |
| `BOOLEAN` | 布尔值 | `Switch`、`RepeatRadial.alignToTangent`、`PathSample.alignRotation`、`Voronoi.filled` |

### 2.1 类型兼容规则（`areSocketTypesCompatible`）
- **精确匹配**：`fromType === toType` 恒有效；
- **安全拓宽**：仅允许单个 `PATH` 自动拓宽接入 `SHAPE_LIST` 端口；
- **其余跨类型连线一律拒绝**，在校验阶段返回 `TYPE_MISMATCH` 错误；
- 动态特化：`Switch` 节点可通过 `inputs.valueType` 指定多态端口类型；`Subgraph` 节点自动根据子图内标记 `exposed: true` 的节点或 `inputs.portTypes` 动态暴露输入端口。

---

## 3. 36 类节点完整目录（`NODE_CATALOG`）

### 3.1 输入类（`INPUTS`，8 种）

| 节点 `op` | 中文名 | 输入端口 | 输出端口 | 说明与关键默认参数 |
|---|---|---|---|---|
| `Number` | 数值 | `value: NUMBER` | `value: NUMBER` | 标量输入，支持 `exposed: true` + `name`/`min`/`max`/`step` 暴露为外部滑块参数 |
| `Vec2` | 二维向量 | `x: NUMBER`, `y: NUMBER` | `vec: VEC2` | 2D 坐标或偏移向量（默认 `{ x: 0, y: 0 }`） |
| `Color` | 颜色 | — | `color: COLOR` | RGBA 颜色（支持 hex/字符串解析或归一化对象） |
| `Seed` | 随机种子 | — | `seed: NUMBER` | 确定性整数种子（`useGraphSeed: true` 时继承画布 `NODE_GRAPH.seed + offset`） |
| `CurveRamp` | 曲线斜坡 | `t: NUMBER` | `curve: NUMBER_CURVE`, `value: NUMBER` | `LINEAR` / `SMOOTH` 0..1 映射曲线与单点采样 |
| `ImageInput` | 图像输入 | — | `image: IMAGE` | 引用 `assetId` 或像素缓冲区的双线性 UV 采样器 |
| `DocLayerRef` | 文档图层引用 | — | `shapes: SHAPE_LIST`, `path: PATH` | 按 `targetNodeId` 非破坏性引用当前文档中的 `SHAPE`/`VECTOR_PATH` 或容器子树 |
| `TimeIndex` | 时间/索引 | — | `time: NUMBER` | 输出当前求值 `timeIndex`（或默认值） |

### 3.2 数学与逻辑类（`MATH_LOGIC`，8 种）

| 节点 `op` | 中文名 | 输入端口 | 输出端口 | 说明与关键参数 |
|---|---|---|---|---|
| `MathOp` | 数学运算 | `a`, `b`, `c` (`NUMBER`) | `result: NUMBER` | 支持 `operator`: `ADD` / `SUBTRACT` / `MULTIPLY` / `DIVIDE` / `POWER` / `MOD` / `MIN` / `MAX` / `ABS` / `CLAMP` / `LERP` |
| `Trigonometry` | 三角函数 | `x`, `y` (`NUMBER`) | `value: NUMBER` | 支持 `fn`: `SIN` / `COS` / `TAN` / `ASIN` / `ACOS` / `ATAN` / `ATAN2`，可选 `degrees: boolean` |
| `MapRange` | 区间映射 | `value`, `fromMin`, `fromMax`, `toMin`, `toMax` | `value: NUMBER` | 线性区间重映射（可选 `clamp: true`） |
| `Noise1D` | 一维噪点 | `x`, `seed`, `scale` | `value: NUMBER` | 确定性 1D Simplex 噪点（`normalized: true` 输出 `[0, 1]`） |
| `Noise2D` | 二维噪点/场 | `pos: VEC2`, `seed`, `scale`, `octaves` | `value: NUMBER`, `field: FIELD` | 支持 `kind: 'SIMPLEX' \| 'PERLIN' \| 'CURL'`（默认 `CURL`，`octaves` 1..8），同时输出标量值与可复用矢量场 |
| `RandomRange` | 范围随机 | `seed`, `min`, `max` | `value: NUMBER` | 基于 Mulberry32 + `salt` 的确定性随机数（可选 `integer: true`） |
| `Switch` | 条件开关 | `condition: BOOLEAN`, `whenTrue`, `whenFalse` | `value` | 多态分支选择器（可通过 `valueType` 指定类型） |
| `CombineVec2` | 合成向量 | `x: NUMBER`, `y: NUMBER` | `vec: VEC2` | 将标量 `x`/`y` 合成 `VEC2` |

### 3.3 几何与生成类（`GEOMETRY`，12 种）

| 节点 `op` | 中文名 | 输入端口 | 输出端口 | 说明与关键参数 |
|---|---|---|---|---|
| `PrimitiveShape` | 基础图形 | `width`, `height`, `center: VEC2`, `pointCount`, `innerRadius` | `path: PATH`, `shapes: SHAPE_LIST` | `shapeKind`: `RECTANGLE` / `ELLIPSE` / `POLYGON` / `STAR` / `LINE` / `ARC`（支持 `cornerRadius`） |
| `Transform` | 空间变换 | `shapes`, `translate: VEC2`, `rotateDeg`, `scale: VEC2` | `shapes: SHAPE_LIST` | 矩阵平移/旋转/缩放/错切（`skewDeg`） |
| `RepeatLinear` | 线性阵列 | `shapes`, `count`, `offset: VEC2`, `stepRotateDeg`, `stepScale` | `shapes: SHAPE_LIST` | 线性递进偏移、旋转与缩放复制 |
| `RepeatRadial` | 放射阵列 | `shapes`, `count`, `radius`, `center: VEC2`, `startAngleDeg`, `sweepAngleDeg`, `alignToTangent: BOOLEAN` | `shapes: SHAPE_LIST` | 环形/扇形阵列（默认沿切线对齐） |
| `RepeatGrid` | 网格阵列 | `shapes`, `cols`, `rows`, `spacingX`, `spacingY`, `jitter`, `seed` | `shapes: SHAPE_LIST` | 二维行列网格与确定性种子位置抖动 |
| `BooleanOp` | 布尔运算 | `a: SHAPE_LIST`, `b: SHAPE_LIST` | `path: PATH`, `shapes: SHAPE_LIST` | 基于 `pathkit-wasm` 执行 `UNION` / `SUBTRACT` / `INTERSECT` / `EXCLUDE` / `DIVIDE` |
| `PathOffset` | 路径偏移 | `path: PATH`, `delta: NUMBER` | `path: PATH`, `shapes: SHAPE_LIST` | 向内收缩或向外扩张矢量轮廓（`join`: `round`/`miter`/`bevel`，`miterLimit`） |
| `PathSample` | 沿路径分布 | `shapes`, `guide: PATH`, `count`, `alignRotation: BOOLEAN` | `shapes: SHAPE_LIST` | 按引导路径弧长均匀分布并可选对齐切线方向 |
| `FlowStreamlines` | 流场流线 | `field: FIELD`, `count`, `steps`, `stepSize`, `seed`, `strokeColor: COLOR` | `shapes: SHAPE_LIST` | 在二维矢量场中追踪粒子并拟合三次贝塞尔流线 |
| `Voronoi` | 泰森多边形 | `sites`, `relaxations`, `inset`, `seed`, `filled: BOOLEAN` | `shapes: SHAPE_LIST` | Lloyd 松弛 Voronoi 细胞马赛克 |
| `Lissajous` | 利萨如曲线 | `freqX`, `freqY`, `phase`, `samples`, `seed` | `shapes: SHAPE_LIST`, `path: PATH` | 参数化谐振利萨如矢量曲线 |
| `Warp` | 路径扭曲变形 | `shapes`, `intensity: NUMBER` | `shapes: SHAPE_LIST` | 非破坏性 `WAVE` / `ARC` / `PERSPECTIVE` / 晶格变形（`cols`×`rows`） |

### 3.4 样式与输出类（`STYLE_OUTPUT`，6 种）

| 节点 `op` | 中文名 | 输入端口 | 输出端口 | 说明与关键参数 |
|---|---|---|---|---|
| `SetFill` | 设置填充 | `shapes`, `color: COLOR`, `style: STYLE`, `opacity: NUMBER` | `shapes: SHAPE_LIST` | 批量应用纯色或 `Style` 渐变填充与不透明度 |
| `SetStroke` | 设置描边 | `shapes`, `color: COLOR`, `weight: NUMBER`, `style: STYLE` | `shapes: SHAPE_LIST` | 批量应用描边颜色、线宽与 `dashPattern` 虚线 |
| `ColorRamp` | 色彩渐变斜坡 | `t: NUMBER`, `curve: NUMBER_CURVE`, `startColor: COLOR`, `endColor: COLOR` | `color: COLOR`, `style: STYLE` | 支持 `oklab` / `oklch` / `srgb` 色彩空间插值，同时输出单色与渐变 `Style` |
| `GradientArt` | 渐变艺术生成 | `seed`, `primaryColor: COLOR`, `secondaryColor: COLOR` | `shapes: SHAPE_LIST` | 调用 `@vector/procedural` 渐变艺术生成器（默认 `kind: 'multiPointMesh'`） |
| `PrintTexture` | 印刷肌理 | `shapes`, `scale`, `density`, `intensity`, `angle`, `seed` | `shapes: SHAPE_LIST`, `style: STYLE` | 为图形附加非破坏性印刷纹理修饰层（默认 `kind: 'halftone'`） |
| `SceneOutput` | 场景输出 | `shapes: SHAPE_LIST`（必填） | — | 顶层节点图的必需出口节点，汇总输出最终渲染 `SceneNode[]` |

### 3.5 组织与复用类（`ORGANIZATION`，2 种）

| 节点 `op` | 中文名 | 输入端口 | 输出端口 | 说明与关键参数 |
|---|---|---|---|---|
| `Subgraph` | 子图节点 | `shapes`, `seed`, `value`（+ 动态暴露端口） | `shapes: SHAPE_LIST` | 执行 `graph.subgraphs[subgraphId]` 或内联 `inputs.graph` 嵌套子图；**最大嵌套深度硬限 8 层** |
| `GroupFrame` | 分组框 | `shapes: SHAPE_LIST` | `shapes: SHAPE_LIST` | 画布可视化分组与注释框，透传图形流 |

---

## 4. 编译校验、环路检测与增量哈希缓存

### 4.1 静态校验与 Kahn 拓扑排序（`packages/node-graph/src/compiler.ts`）

每次求值或 JSON 导入前均会执行 `validateNodeGraph(graph)` / `compileNodeGraph(graph)`，按以下规则产生结构化错误（`GraphValidationErrorCode`）：

1. **`MISSING_NODE`**：连线引用了不存在的 `fromNode` 或 `toNode`；
2. **`TYPE_MISMATCH`**：未知端口名或违反 `areSocketTypesCompatible` 类型约束；
3. **`CYCLE`**：通过 Kahn 拓扑排序发现未全部排出的节点后，再反向裁剪出度为 0 的尾节点，**精准定位真正参与有向环路的节点 ID 集合**；
4. **`MISSING_OUTPUT`**：顶层图（`requireSceneOutput: true`）缺少 `SceneOutput` 节点；
5. **递归子图校验**：自动递归校验 `graph.subgraphs` 中每个嵌套子图（子图不强制要求 `SceneOutput`，允许回退取最后一个产出 `shapes`/`path` 的节点输出）。

### 4.2 双层增量缓存机制（`packages/node-graph/src/evaluator.ts`）

- **单节点级 LRU Memo 缓存（`LruNodeMemoCache`，默认容量 `4096` 条）**：
  - 为每个节点基于 `op`、原始 `inputs`、`exposed` 覆盖值、所有上游连线的 `memoKey`、文档引用签名（`DocLayerRef`）、画布尺寸与关联 `seed` 计算 FNV-1a 哈希键 `${node.id}::${inputValuesHash}::${nodeSeed}`；
  - 修改下游节点参数（例如仅调整 `SetFill` 颜色或 `PrintTexture` 强度）时，上游高开销节点（如 `Voronoi`、`FlowStreamlines`、`BooleanOp`）直接命中缓存（`stats.cacheHits`），实现真正的增量局部重算。
- **整图级 `TransientRenderCache`**：
  - 顶层 `NODE_GRAPH` 通过 `computeNodeGraphSourceHash()` 结合图结构、暴露参数、`seed`、尺寸与 `timeIndex` 缓存完整求值结果，在画布平移缩放时零重算。

---

## 5. 暴露参数、子图与 4 套内置可复用模板

任何 `Number` / `Color` / `Vec2` 节点设置 `exposed: true` 并指定 `inputs.name` 后，均会自动出现在右侧检查器、MCP `update_procedural_params` 工具与本地探索引擎的参数面板中。

`NODE_GRAPH_TEMPLATES`（`packages/node-graph/src/catalog.ts`）提供 4 套开箱即用的内置模板：

| 模板 ID | 模板名称 | 尺寸 / 默认种子 | 暴露参数 (`exposedParams`) | 节点管线摘要 |
|---|---|---|---|---|
| `radial-kinetic-ring` | Radial Kinetic Ring（放射动态环） | `480×480` / `1337` | `ringCount: 18`, `ringRadius: 150`, `petalPoints: 5` | `PrimitiveShape(STAR)` → `RepeatRadial` → `ColorRamp(oklch)` + `SetFill` → `SceneOutput` |
| `voronoi-mosaic` | Voronoi Mosaic（泰森多边形马赛克） | `480×480` / `2026` | `sites: 28`, `warpIntensity: 0.18` | `Seed` + `Voronoi(relaxations=2)` → `Warp(WAVE)` → `PrintTexture(paper)` → `SceneOutput` |
| `flow-field-streamlines` | Flow Field Streamlines（流场流线） | `480×480` / `777` | `streamCount: 72`, `fieldScale: 0.008` | `Noise2D(CURL)` → `FlowStreamlines` → `SetStroke` → `SceneOutput` |
| `swiss-noise-grid` | Swiss Noise Grid（瑞士噪点网格） | `480×480` / `1968` | `cols: 6`, `rows: 6`, `jitter: 8` | `PrimitiveShape(RECTANGLE)` → `RepeatGrid` → `ColorRamp(oklab)` + `SetFill` → `PrintTexture(halftone)` → `SceneOutput` |

---

## 6. JSON 导入导出与烘焙为可编辑图层

### 6.1 JSON 序列化与校验导入
- **`exportNodeGraphJson(graph)`**：经 `VisualNodeGraphSchema.parse` 校验后输出格式化 JSON 字符串，可跨项目、跨团队共享或在 Git 中做版本控制；
- **`importNodeGraphJson(json)`**：依次执行 `JSON.parse` → `VisualNodeGraphSchema.parse` → `compileNodeGraph`（含环路与端口类型全检），任一环节不通过即抛出清晰错误而不污染文档。

### 6.2 Convert to Editable Layers（烘焙为普通矢量图层）
- **UI 入口**：选中 `NODE_GRAPH` 图层后，在右侧检查器或节点编辑器点击 **Convert to Editable Layers**；
- **API / MCP 入口**：`convertNodeGraphToEditableLayersOps(doc, nodeId, { keepGraphInstance?, groupName? })`、MCP 工具 `convert_procedural_to_paths` 或沙箱脚本 `vec.convertToEditableLayers(nodeId, keepInstance)`；
- **结果**：在原节点同级位置创建保留变换/透明度/混合模式/效果的 `GROUP` 节点，并将全部求值输出克隆为带全新 `NodeId` 的独立可编辑 `VECTOR_PATH` / `SHAPE` 子图层。
