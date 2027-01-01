# Vector 统一文档模型与持久化规范

**文档编号**：Deliverable 03 (`docs/03-document-model.md`)  
**覆盖模块**：`@vector/core-doc` (`packages/core-doc/`) 与 `@vector/storage` (`packages/storage/`)  
**核心原则**：单一真相源（Single Source of Truth）——人工 GUI 编辑、标准 MCP 工具调用、`use_design` 沙箱脚本、程序化生成器、节点图与第三方插件均通过同一套 `DocumentStore` + `Transaction` 原语驱动同一份文档树。

---

## 1. `DocumentState` 顶层结构与层间依赖规则

`@vector/core-doc` 处于 Monorepo 依赖 DAG 的 **Layer 0**，仅依赖 `zod`、`nanoid` 与 `immer`，严禁向上导入渲染、布局或几何包。

```ts
export interface DocumentState {
  id: NodeId;                                      // 根 DOCUMENT 节点 ID (nanoid(12))
  formatVersion: string;                           // "1.0.0"
  version: number;                                 // 单调递增事务版本号
  activePageId: NodeId;                            // 当前激活画页 ID
  pageIds: NodeId[];                               // 与 DOCUMENT.childIds 保持同步
  nodes: Record<NodeId, SceneNode>;                // 扁平化 O(1) 索引节点池
  styles: Record<string, SharedStyle>;             // 共享 PAINT / TEXT / EFFECT / GRID 样式
  variableCollections: Record<string, VariableCollection>;
  variables: Record<string, DesignVariable>;
  componentIds: NodeId[];                          // COMPONENT 与 COMPONENT_SET 索引
  assets: Record<string, AssetRecord>;             // 嵌入/外部资源元数据
  metadata: DocumentMetadata;                      // 标题、单位、色彩配置、自定义快捷键、时间戳
}
```

### 1.1 `BaseNode` 公共字段契约

所有 15 类节点共享 `BaseNode`：
- **拓扑字段**：`id`、`type`、`name`、`parentId`、`childIds`（由后到前绘制顺序）
- **可见性与混合**：`visible`、`locked`、`opacity` (`0..1`)、`blendMode`（17 种混合模式：`PASS_THROUGH`、`NORMAL`、`MULTIPLY`、`SCREEN`、`OVERLAY`、`DARKEN`、`LIGHTEN`、`COLOR_DODGE`、`COLOR_BURN`、`HARD_LIGHT`、`SOFT_LIGHT`、`DIFFERENCE`、`EXCLUSION`、`HUE`、`SATURATION`、`COLOR`、`LUMINOSITY`）
- **几何与变换**：`transform: Matrix2D` (`[a, b, c, d, tx, ty]`)、`transformOrigin: Point`（归一化枢轴 `0..1`，默认 `{ x: 0.5, y: 0.5 }`）、`size: { width, height }`
- **布局与约束**：`constraints: ConstraintsSpec`、`layoutAlign`、`layoutSizingHorizontal`/`layoutSizingVertical` (`'FIXED' | 'HUG' | 'FILL'`)、`layoutPositioning` (`'AUTO' | 'ABSOLUTE'`)、`minWidth`/`maxWidth`/`minHeight`/`maxHeight`
- **外观栈与样式引用**：`fills: Paint[]`、`strokes: Stroke[]`、`effects: Effect[]`、`fillStyleId`、`strokeStyleId`、`effectStyleId`
- **蒙版、变量与插件扩展**：`isMask`、`maskType` (`'ALPHA' | 'OUTLINE' | 'LUMINANCE'`)、`boundVariables?: Record<string, VariableAlias>`、`pluginData?: Record<string, Record<string, unknown>>`

---

## 2. 15 类 `SceneNode` 节点类型完整参考

| # | `NodeType` | 核心专属字段 | 语义与持久化说明 |
|---|---|---|---|
| 1 | `DOCUMENT` | `formatVersion`, `version`, `activePageId`, `pageIds` | 文档根节点，其直接子节点严格限制为 `PAGE` |
| 2 | `PAGE` | `guides`, `layoutGridVisible`, `background`, `modeOverrides`, `viewportBookmark` | 独立画页，支持参考线、页面级变量模式覆盖与视口书签 |
| 3 | `FRAME` | `clipContent`, `autoLayout`, `layoutGrids`, `isArtboard`, `presetId`, `modeOverrides` | 容器/画板节点，支持嵌套 Auto Layout（`NONE \| HORIZONTAL \| VERTICAL \| WRAP`）与布局网格 |
| 4 | `SECTION` | `background`, `collapsed` | 画布区域分组容器 |
| 5 | `GROUP` | 无额外专属字段 | 轻量图层编组 |
| 6 | `BOOLEAN_OP` | `booleanOperation` (`'UNION' \| 'SUBTRACT' \| 'INTERSECT' \| 'EXCLUDE' \| 'DIVIDE'`) | 非破坏性布尔组合容器；求值结果仅存于 `TransientRenderCache`，`flatten` 时转为 `VECTOR_PATH` |
| 7 | `SHAPE` | `shapeKind` (`RECTANGLE \| ELLIPSE \| POLYGON \| STAR \| LINE \| ARROW \| ARC`), `cornerRadii`, `cornerSmoothing`, `pointCount`, `innerRadius`, `arcData`, `arrowStart`, `arrowEnd` | 参数化基础几何体 |
| 8 | `VECTOR_PATH` | `network: VectorNetwork`, `fillRule` (`'nonzero' \| 'evenodd'`), `isCompoundPath`, `warpModifier` | 统一矢量网络（顶点-线段-区域拓扑）与自由晶格/波浪/透视变形修改器 |
| 9 | `TEXT` | `rawText`, `runs: TextStyleRun[]`, `boxMode`, `writingMode` (`HORIZONTAL_TB \| VERTICAL_RL`), `verticalAlign`, `textAlign`, `pathBind`, `experimental`, `missingFonts`, `fontReplacements` | UTF-16 富文本样式段、横竖排、路径文字绑定与 12 种非破坏性实验排版 |
| 10 | `IMAGE` | `assetId`, `scaleMode` (`FILL \| FIT \| CROP \| TILE`), `cropRect`, `adjustments`, `printTextures` | 非破坏性调色栈（曝光/对比度/色相/饱和度/色温/色调/灰度/色阶/曲线/锐化）与 13.2 程序化印刷纹理栈 |
| 11 | `COMPONENT` | `componentKey`, `description`, `propertyDefs`, `variantAxes`, `clipContent`, `autoLayout`, `layoutGrids` | 可复用主组件，支持属性定义与 Auto Layout |
| 12 | `COMPONENT_SET` | 同 `COMPONENT` | 多轴变体集合容器 |
| 13 | `INSTANCE` | `componentId`, `variantValues`, `overrides` | 关联主组件的实例，支持子树属性覆盖、变体切换与分离（`detachInstance`） |
| 14 | `PROCEDURAL` | `generatorType`, `seed`, `params`, `lockSeed`, `outputSummary` | 25 类几何/10 类渐变/流场粒子生成器；生成图元绝不写入 `SceneNode` 持久化树 |
| 15 | `NODE_GRAPH` | `graph: VisualNodeGraph`, `exposedParams`, `seed`, `outputSummary` | 非破坏性二维视觉节点网络（含 `nodes`/`edges`/`subgraphs`）；求值图元仅入 `TransientRenderCache` |

---

## 3. `DocOp`、`Transaction` 与并发冲突检测

### 3.1 13 种原子 `DocOp` 原语

```ts
export type ActorKind = 'human' | 'mcp' | 'script' | 'plugin' | 'system';

export type DocOp =
  | { op: 'create_node'; parentId: NodeId; index?: number; node: SceneNode }
  | { op: 'delete_node'; nodeId: NodeId }
  | { op: 'update_node'; nodeId: NodeId; patch: Partial<SceneNode> & Record<string, unknown> }
  | { op: 'move_node'; nodeId: NodeId; newParentId: NodeId; index: number }
  | { op: 'set_variable_collection'; collection: VariableCollection }
  | { op: 'delete_variable_collection'; collectionId: string }
  | { op: 'set_variable'; variable: DesignVariable }
  | { op: 'delete_variable'; variableId: string }
  | { op: 'set_style'; style: SharedStyle }
  | { op: 'delete_style'; styleId: string }
  | { op: 'set_asset'; asset: AssetRecord }
  | { op: 'delete_asset'; assetId: string }
  | { op: 'set_metadata'; patch: Partial<DocumentMetadata> };
```

### 3.2 三级冲突检测策略（`ConflictPolicy`）

`DocumentStore` 内部维护 `lastModifiedVersion`（节点最后修改版本）、`deletedAtVersion`（节点删除版本）与 `lastResourceVersion`（样式/变量/资源/元数据版本）。当 `Transaction` 携带 `baseVersion` 时按以下规则校验：

1. **`STRICT`**：要求 `baseVersion === currentVersion`，否则直接拒绝并返回 `VERSION_CONFLICT`。
2. **`NODE_LEVEL`（默认策略）**：逐个检查 `tx.ops` 涉及的 `nodeId`、父容器 `parentId` 与资源键：
   - 若目标节点或子树在 `baseVersion` 之后发生过修改或删除，则拒绝事务并在 `TransactionError.conflictingNodeIds` 中精确列出冲突节点 ID；
   - 若人工编辑节点 A、AI 编辑互不重叠的节点 B，即使 `baseVersion < currentVersion`，系统也允许无冲突并发合并提交。
3. **`FORCE`**：跳过版本比对（主要用于系统撤销/重做、快照恢复）。

### 3.3 撤销、重做与按事务选择性回滚

- 每次 `dispatch()` 自动录制 `HistoryEntry { tx, version, timestamp, forwardOps, inverseOps, affectedNodeIds, rolledBack }`（默认保留上限 `500` 条）。
- **`undo()` / `redo()`**：回放 `inverseOps` / `forwardOps`（执行期间 `runResolvers: false`，确保精确恢复历史快照而非再次触发布局覆盖）。
- **`undoTransaction(txId, { force? })`**：支持 AI 审阅抽屉（`AiReviewBar`）按事务 ID 精准撤销特定 AI/插件变更；若非栈顶事务，会检查 `affectedNodeIds` 是否已被后续事务修改，未冲突时直接安全回滚，否则返回 `VERSION_CONFLICT` 供用户决定是否 `force`。
- **内存检查点**：`createCheckpoint(label)` 与 `restoreCheckpoint(id)` 支持即时保存和还原完整文档状态。

---

## 4. `PostTransactionResolver` 钩子机制

为保持 `@vector/core-doc` 零向上依赖，上层引擎通过 `store.registerResolver(resolver)` 注入事务后置解析器：

```ts
export interface PostTransactionResolver {
  name: string;
  resolve(draftDoc: DocumentState, event: DocChangeEvent): DocOp[] | void;
}
```

- 在 `DocumentStore.dispatch()` 提交版本号之前，`immer` 草稿会依次经过已注册的解析器（如 `@vector/layout` 的 Auto Layout 解算器、`@vector/design-system` 的组件实例覆盖传播器）。
- 解析器返回的 `DocOp[]`（或对 `draft` 的原地修改所合成的逆操作）会一并合并入当前 `Transaction` 的 `forwardOps` 与 `inverseOps`，因此单次 `undo()` 可同时回滚用户的原始编辑及由其触发的自动布局/实例联级更新。

---

## 5. `TransientRenderCache` 内存瞬态缓存

位于 `packages/core-doc/src/cache.ts`，专用于隔离 `PROCEDURAL`、`NODE_GRAPH` 与 `BOOLEAN_OP` 的求值结果及离屏位图：
- **双维度 LRU 容量控制**：默认 `maxEntries = 2048`、`maxBytes = 512 MiB`；当条目超出预算时自动淘汰最久未访问键。
- **键格式与失效**：以 `${nodeId}::${sourceHash}` 为键，并提供 `nodeIndex` 支持 `invalidateNode(nodeId)` $O(1)$ 级联失效。
- **持久化隔离保证**：`sanitizeDocumentForPersistence()` 在保存 `.gfxproj` 时显式剥离所有 `_cache` / `_transient` / `cachedOutput` 等临时属性，并清空 `PROCEDURAL` 与 `NODE_GRAPH` 节点下任何临时 `childIds`，确保磁盘文件纯净且无状态漂移。

---

## 6. `.gfxproj` 归档格式、WAL 崩溃恢复与跨文档剪贴板

### 6.1 `.gfxproj` ZIP 归档结构（`formatVersion: "1.0.0"`）

由 `@vector/storage` 基于纯 `MIT` 流式库 `fflate` 生成与校验：

```text
example.gfxproj (ZIP Archive)
├── manifest.json           # GfxProjManifest（含 docId、fontInventory、embeddedAssets、document.json SHA-256）
├── document.json           # 经过 sanitizeDocumentForPersistence 净化与 Zod 校验的完整 DocumentState
├── history/
│   ├── oplog.ndjson        # 可选：事务历史日志（NDJSON）
│   └── snapshots.json      # 可选：手动命名快照（ProjectSnapshot[]）
├── assets/
│   └── <assetId>.<ext>     # 嵌入位图/SVG/字体二进制资产
├── plugins/
│   └── <pluginId>.json     # 插件持久化扩展数据
└── thumbnail.png           # 可选：项目缩略图
```

- **完整性与路径安全**：加载时严格校验 `document.json` 的 SHA-256 摘要，并拦截所有包含 `..` 或绝对路径的 ZIP 路径遍历条目（`UNSAFE_PATH`）。
- **原子落盘**：`saveGfxProjFile()` 采用“写入同目录临时文件 → `fsync` → `rename`”原子替换，防止断电导致目标工程文件损坏。
- **格式迁移**：`migrateProjectFormat()` 支持将 `0.x` 旧版本格式（如遗留 `x`/`y` 坐标、`layoutGrow` 等字段）无损迁移至 `1.0.0` 并附带迁移说明。

### 6.2 WAL 预写日志与自动备份（`packages/storage/src/node-fs.ts`）

- **WAL 路径**：`%LOCALAPPDATA%\Vector\recovery\<docId>.wal.ndjson`（每条事务同步 `appendFile` + `fsync`）。
- **崩溃重放容错**：`WalRecoveryStore.replay(docId)` 逐行解析并经过 `validateTransaction` 校验；**若检测到最后一行因崩溃写入不完整或 JSON 截断，显式丢弃该尾部残缺行（`discardedTrailingLine: true`）并完整恢复此前所有已提交事务**。若中间行损坏则报错阻断，防止静默数据错乱。
- **自动备份轮转与最近文档**：`AutoBackupStore`（默认保留最近 10 份时间戳 `.gfxproj` 备份于 `%LOCALAPPDATA%\Vector\backups\<docId>\`）与 `RecentDocsStore`（记录 `%LOCALAPPDATA%\Vector\recent.json`）。

### 6.3 跨文档剪贴板包（`@vector/clipboard/v1`）

`serializeClipboardBundle()` 与 `pasteClipboardBundle()` 在复制节点时自动收集并打包其传递依赖（关联的 `assets`、`styles`、`variableCollections`、`variables` 以及实例所引用的主 `components` 定义），跨文档/跨标签页粘贴时自动重映射所有冲突 ID，避免出现悬空资产或失效组件引用。
