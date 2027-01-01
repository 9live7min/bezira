# Vector Studio MCP Tools、Resources 与 Prompts 完整参考手册

**文档编号**：Deliverable 11 (`docs/09-mcp-tools-reference.md`)  
**覆盖源码**：[`packages/mcp-server/src/mcp-server.ts`](../packages/mcp-server/src/mcp-server.ts)、[`packages/mcp-server/src/resources.ts`](../packages/mcp-server/src/resources.ts)、[`packages/mcp-server/src/prompts.ts`](../packages/mcp-server/src/prompts.ts)、[`packages/mcp-server/src/daemon.ts`](../packages/mcp-server/src/daemon.ts)、[`packages/mcp-server/src/sandbox/use-design.ts`](../packages/mcp-server/src/sandbox/use-design.ts)  
**协议规范**：基于 `@modelcontextprotocol/sdk` 实现，支持 `stdio` 与 `Streamable HTTP`（Express 5 显式路由 `POST`/`GET`/`DELETE /mcp`）双传输。

---

## 1. 服务能力与工具分布总览

Vector MCP Server（默认 `serverName: "vector-mcp-server"`，`serverVersion: "0.1.0"`）共注册 **58 个标准 MCP Tool**、**5 个 MCP Resource** 与 **4 个 MCP Prompt**，并启用 `tools.listChanged`、`resources.subscribe`、`resources.listChanged`、`prompts.listChanged` 及 `logging` 能力。

| 分组 | 对应章节 | 工具数量 | 典型职责 |
|---|---|---:|---|
| **检查与增量导航** | §17.1 | 9 | 文档元数据、分页、选区、单节点/增量查询、包围盒、系统字体 |
| **创建、编辑、样式与布局** | §17.2 | 18 | 节点创建、SVG 导入、更新/移动/排序/复制/删除/编组、样式、布尔、Auto Layout、约束与对齐分布 |
| **组件、变体与设计变量** | §17.3 | 10 | 组件/变体集、实例实例化与覆盖、解绑、变量集/多模式变量 |
| **程序化图形、节点图、探索与印刷纹理** | §17.4 | 8 | 25+10+流场生成器、节点图创建、参数更新、转可编辑图层、本地探索批处理、图像调色与印刷纹理 |
| **真实视觉捕获与客观指标** | §17.5 | 2 | 真实画布/无头 PNG·JPEG·WebP 截图、像素覆盖率/重叠/裁切/WCAG 对比度指标 |
| **多格式导出与项目保存** | §17.6 | 2 | 10 类格式受控路径导出、`.gfxproj` 归档保存 |
| **事务、历史与变更订阅** | §17.7 | 8 | 多调用暂存事务、选择性回滚、撤销/重做、历史、版本号、增量变更订阅 |
| **批量沙箱脚本** | §18 | 1 | `use_design` QuickJS WASM 隔离沙箱（数百至数千节点单事务原子提交） |
| **合计** | — | **58** | 另附 **5 Resources** + **4 Prompts** |

> **通用写入参数说明**：除显式只读工具外，几乎所有写入工具均支持以下 3 个可选协同参数：
> - `txId?: string`：若传入由 `begin_transaction` 返回的暂存事务 ID，操作将被缓冲而不立即提交，直到 `commit_transaction` 统一原子落盘。
> - `baseVersion?: number`（非负整数）：乐观并发控制基准文档版本号（来自 `get_document_version` 或上一次操作返回）。
> - `conflictPolicy?: 'STRICT' | 'NODE_LEVEL' | 'FORCE'`：冲突检测策略（默认 `NODE_LEVEL`）。

---

## 2. §17.1 检查与增量导航（9 项）

| 工具名 | 只读 | 核心输入参数 | 返回载荷摘要 |
|---|---|---|---|
| `get_document_info` | 是 | `docId?` | `{ id, title, version, activePageId, pages, nodeCount, componentCount, styleCount, variableCount, units, liveDaemonConnected, metadata }` |
| `list_pages` | 是 | `docId?` | `{ activePageId, pages: [{ id, name, childCount, background, isActive }] }` |
| `set_active_page` | 否 | `pageId`（必填）, `baseVersion?`, `conflictPolicy?` | `{ ok, activePageId, version }` |
| `get_selection` | 是 | `docId?` | `{ nodeIds, nodes: [{ id, type, name, parentId, size }] }` |
| `set_selection` | 否 | `nodeIds: string[]`（必填）, `docId?` | `{ ok, nodeIds }`（同步通过 Daemon WS 广播 `selection_changed`） |
| `get_node` | 是 | `nodeId`（必填）, `fields?: string[]` | 完整 `SceneNode` 或按 `fields` 投影后的对象 |
| `query_nodes` | 是 | `parentId?`, `type?`（15 类 `NodeType` 枚举）, `nameRegex?`, `cursor?`, `limit?`（`1..500`）, `maxDepth?`（`>=0`）, `fields?`, `sinceVersion?` | 分页节点列表与 `nextCursor`；若传入 `sinceVersion`，附加 `sinceVersion`、`currentVersion`、`deletedNodeIds` 实现增量同步 |
| `get_bounds` | 是 | `nodeIds: string[]`（至少 1 项） | `{ boundsById: Record<NodeId, Rect>, union: Rect }`（世界坐标包围盒） |
| `list_fonts` | 是 | `scanSystem?: boolean`, `filter?: string`, `limit?`（`1..500`，默认 `100`） | `{ total, fonts }`（支持扫描 Windows 系统字体目录并按族名过滤） |

`NodeType` 合法枚举值：`DOCUMENT`、`PAGE`、`FRAME`、`SECTION`、`GROUP`、`BOOLEAN_OP`、`SHAPE`、`VECTOR_PATH`、`TEXT`、`IMAGE`、`COMPONENT`、`COMPONENT_SET`、`INSTANCE`、`PROCEDURAL`、`NODE_GRAPH`。

---

## 3. §17.2 创建、编辑、样式与布局（18 项）

| 工具名 | 核心输入参数 | 返回载荷摘要 |
|---|---|---|
| `create_frame` | `parentId?`, `name?`, `x?`, `y?`, `width?`, `height?`, `isArtboard?`, `clipContent?`, `fill?`/`fills?`, `stroke?`/`strokes?`, `autoLayout?`（含简写 `padding`）, `constraints?`, `layoutAlign?`, `layoutSizingHorizontal?`, `layoutSizingVertical?`, `layoutPositioning?`, `minWidth?`/`maxWidth?`/`minHeight?`/`maxHeight?`, `boundVariables?`, `index?`, 通用事务参数 | `{ ok, nodeId, parentId, version, txId }` |
| `create_shape` | `parentId?`, `shapeKind`（默认 `RECTANGLE`，可选 `RECTANGLE` \| `ELLIPSE` \| `POLYGON` \| `STAR` \| `LINE` \| `ARROW` \| `ARC`）, `name?`, `x?`, `y?`, `width?`, `height?`, `rotationDeg?`, `fill?`/`fills?`, `stroke?`/`strokes?`, `cornerRadius?`, `cornerRadii?`（4 元组）, `pointCount?`（`>=3`）, `innerRadius?`（`0..1`）, `constraints?`, 布局尺寸/变量绑定/`index?`, 通用事务参数 | `{ ok, nodeId, parentId, version, txId }` |
| `create_path` | `parentId?`, `svgPath?`（SVG `d` 指令字符串）, `network?`（`{ vertices, segments, regions }`）, `name?`, `x?`, `y?`, `width?`, `height?`, `fill?`/`fills?`, `stroke?`/`strokes?`, `fillRule?`（`nonzero` \| `evenodd`）, `index?`, 通用事务参数 | `{ ok, nodeId, parentId, version, txId }` |
| `create_text` | `text`（必填）, `parentId?`, `name?`, `x?`, `y?`, `width?`, `height?`, `fontFamily?`, `fontSize?`, `fontWeight?`, `fontStyle?`（`normal` \| `italic`）, `color?`/`fills?`, `textAlign?`（`LEFT` \| `CENTER` \| `RIGHT` \| `JUSTIFY`）, `verticalAlign?`（`TOP` \| `MIDDLE` \| `BOTTOM`）, `boxMode?`（`POINT` \| `AREA_AUTO_HEIGHT` \| `AREA_FIXED`）, `writingMode?`（`HORIZONTAL_TB` \| `VERTICAL_RL`）, `constraints?`, 布局尺寸/变量绑定/`index?`, 通用事务参数 | `{ ok, nodeId, parentId, size, version, txId }` |
| `create_image` | `width`（必填）, `height`（必填）, `parentId?`, `name?`, `assetId?`, `dataBase64?`, `mimeType?`, `x?`, `y?`, `scaleMode?`（`FILL` \| `FIT` \| `CROP` \| `TILE`）, `opacity?`（`0..1`）, `constraints?`, 布局尺寸/`index?`, 通用事务参数 | `{ ok, nodeId, assetId, parentId, size, version, txId }`（传入 `dataBase64` 时同步写入嵌入式 `AssetRecord`） |
| `import_svg` | `svg`（必填 XML 字符串）, `parentId?`, `name?`, `x?`, `y?`, 通用事务参数 | `{ ok, rootFrameId, importedCount, warnings, version, txId }`（强制开启 `allowExternalUrls: false` 安全净化） |
| `update_nodes` | `updates: [{ nodeId, patch }]`（至少 1 项）, `label?`, 通用事务参数 | `{ ok, updatedNodeIds, version, txId }`（自动通过 `buildNodePatch` 兼容 `x`/`y`/`width`/`height`/`fill`/`stroke`/`text`/`cornerRadius` 等高层补丁） |
| `move_nodes` | `nodeIds`（至少 1 项）, `newParentId`（必填）, `index?`, 通用事务参数 | `{ ok, version, txId }` |
| `reorder_nodes` | `nodeIds`（至少 1 项）, `action`（`BRING_TO_FRONT` \| `SEND_TO_BACK` \| `BRING_FORWARD` \| `SEND_BACKWARD` \| `MOVE_TO_INDEX`）, `index?`, 通用事务参数 | `{ ok, version, txId }` |
| `duplicate_nodes` | `nodeIds`（至少 1 项）, `offsetX?`（默认 `20`）, `offsetY?`（默认 `20`）, `targetParentId?`, 通用事务参数 | `{ ok, duplicatedNodeIds, version, txId }`（深克隆子树并分配全新节点 ID） |
| `delete_nodes` | `nodeIds`（至少 1 项）, 通用事务参数 | `{ ok, deletedNodeIds, version, txId }` |
| `group_nodes` | `nodeIds`（至少 1 项）, `name?`, 通用事务参数 | `{ ok, groupId, childIds, version, txId }`（自动计算世界包围盒并转换子节点局部矩阵） |
| `ungroup_nodes` | `groupId`（必填）, 通用事务参数 | `{ ok, promotedNodeIds, version, txId }`（保持世界坐标无漂移并删除原 `GROUP`） |
| `apply_style` | `nodeIds`（至少 1 项）, `fills?`/`fill?`, `strokes?`/`stroke?`, `effects?`, `opacity?`（`0..1`）, `blendMode?`, `fillStyleId?`, `strokeStyleId?`, `effectStyleId?`, 通用事务参数 | `{ ok, version, txId }` |
| `boolean_operation` | `nodeIds`（至少 1 项）, `operation`（`UNION` \| `SUBTRACT` \| `INTERSECT` \| `EXCLUDE` \| `DIVIDE`）, `nonDestructive?`, `name?`, 通用事务参数 | `{ ok, operation, nonDestructive, nodeId \| nodeIds, version, txId }`（基于 `pathkit-wasm`） |
| `set_auto_layout` | `nodeId`（必填）, `autoLayout?`（`FRAME`/`COMPONENT`/`COMPONENT_SET` 可设，支持简写 `padding`）, `layoutAlign?`, `layoutSizingHorizontal?`/`Vertical?`（`FIXED` \| `HUG` \| `FILL`）, `layoutPositioning?`（`AUTO` \| `ABSOLUTE`）, `min/maxWidth/Height?`, `childrenSizing?: [{ nodeId, ... }]`, 通用事务参数 | `{ ok, nodeId, size, transform, version, txId }` |
| `set_constraints` | `nodeId`（必填）, `constraints`（`{ horizontal?, vertical? }`）, 通用事务参数 | `{ ok, nodeId, constraints, version, txId }` |
| `align_distribute` | `nodeIds`（至少 1 项）, `mode`（`ALIGN` \| `DISTRIBUTE` \| `TIDY_UP`）, `alignment?`（`LEFT` \| `CENTER_H` \| `RIGHT` \| `TOP` \| `CENTER_V` \| `BOTTOM`）, `alignTo?`（`SELECTION` \| `ARTBOARD` \| `KEY_OBJECT`）, `keyNodeId?`, `axis?`（`HORIZONTAL` \| `VERTICAL`）, `spacing?`, `gapX?`, `gapY?`, `columns?`, 通用事务参数 | `{ ok, mode, movedCount, version, txId }` |

---

## 4. §17.3 组件、变体与设计变量（10 项）

| 工具名 | 只读 | 核心输入参数 | 返回载荷摘要 |
|---|---|---|---|
| `list_components` | 是 | `includeSets?`（默认 `true`）, `docId?` | `{ components, componentSets }` |
| `create_component` | 否 | `nodeId`（必填）, `name?`, `description?`, `propertyDefs?`, 通用事务参数 | `{ ok, componentId, version, txId }` |
| `create_component_set` | 否 | `componentIds`（至少 1 项）, `name`（必填）, `axes: Record<string, string[]>`（必填）, 通用事务参数 | `{ ok, componentSetId, componentIds, version, txId }` |
| `set_component_properties` | 否 | `componentId`（必填）, `name?`, `description?`, `propertyDefs?`, `variantAxes?`, `mergePropertyDefs?`（默认 `true`）, 通用事务参数 | `{ ok, componentId, version, txId }` |
| `instantiate_component` | 否 | `componentId`（必填）, `parentId?`, `x?`, `y?`, `variantValues?: Record<string, string>`, `name?`, 通用事务参数 | `{ ok, instanceId, componentId, parentId, version, txId }` |
| `set_instance_override` | 否 | `instanceId`（必填）, `subNodePath?: string \| null`（`null` 表示实例根节点或切换 `variantValues`）, `patch: Record<string, unknown>`（支持 `text`/`fill`/`stroke`/`cornerRadius` 等便捷字段）, 通用事务参数 | `{ ok, instanceId, subNodePath, version, txId }` |
| `detach_instance` | 否 | `instanceId`（必填）, 通用事务参数 | `{ ok, frameId, version, txId }` |
| `list_variables` | 是 | `collectionId?`, `resolvedType?`（`COLOR` \| `FLOAT` \| `STRING` \| `BOOLEAN`）, `nameFilter?`, `docId?` | `{ collections, variables }` |
| `upsert_variable` | 否 | `name`（必填）, `resolvedType`（必填）, `valuesByMode: Record<string, unknown>`（必填）, `id?`, `collectionId?`, `collectionName?`, `modes?`, `defaultModeName?`, `scopes?`, 通用事务参数 | `{ ok, variableId, collectionId, modes, defaultModeId, version, txId }` |
| `set_variable_mode` | 否 | `nodeId`（必填）, `collectionId`（ID 或名称）, `modeId`（模式 ID 或名称）, 通用事务参数 | `{ ok, nodeId, collectionId, modeId, version, txId }` |

---

## 5. §17.4 程序化图形、节点图、探索与视觉效果（8 项）

| 工具名 | 只读 | 核心输入参数 | 返回载荷摘要 |
|---|---|---|---|
| `list_generators` | 是 | `category?`（`ALL` \| `GEOMETRY` \| `GRADIENT` \| `FLOW` \| `PRINT_TEXTURES` \| `EXPERIMENTAL_TYPE`，默认 `ALL`） | 返回全部 25 几何生成器、10 渐变艺术生成器、流场/粒子生成器、13 种印刷纹理、12 种实验字体模式与 4 个内置节点图模板元数据 |
| `create_procedural_layer` | 否 | `generatorType`（`GeneratorTypeSchema` 必填）, `parentId?`, `name?`, `seed?`, `params?`, `width?`/`height?`/`size?`, `x?`, `y?`, `lockSeed?`, `opacity?`, `blendMode?`, `index?`, 通用事务参数 | `{ ok, nodeId, generatorType, seed, outputSummary, parentId, version, txId }` |
| `update_procedural_params` | 否 | `nodeId`（必填，`PROCEDURAL` 或 `NODE_GRAPH`）, `params?`, `mergeParams?`（默认 `true`）, `seed?`, `lockSeed?`, `width?`, `height?`, `name?`, 通用事务参数 | 重新求值并更新 `outputSummary`，返回 `{ ok, nodeId, seed, params \| exposedParams, outputSummary, version, txId }` |
| `convert_procedural_to_paths` | 否 | `nodeId`（必填，`PROCEDURAL` 或 `NODE_GRAPH`）, `keepGeneratorInstance?`, `groupName?`, 通用事务参数 | `{ ok, groupId, createdNodeIds, count, version, txId }`（将程序化输出物化为可独立编辑的矢量图层组） |
| `create_node_graph` | 否 | `parentId?`, `name?`, `template?`（内置模板名称或 ID，如 `"Radial Kinetic Ring"` / `"Voronoi Mosaic"` / `"Flow Field Streamlines"` / `"Swiss Noise Grid"`）, `graph?`（`VisualNodeGraphSchema`）, `exposedParams?`, `seed?`, `width?`, `height?`, `x?`, `y?`, `opacity?`, `blendMode?`, `index?`, 通用事务参数 | `{ ok, nodeId, name, seed, exposedParams, outputSummary, parentId, version, txId }` |
| `run_exploration_batch` | 否 | 目标源（`target` \| `nodeId` \| `generatorType` \| `template` \| `graph` 五选一）, `baseParams?`, `width?`, `height?`, `ranges?: [{ key, min?, max?, values? }]`, `seedStart?`（默认 `1`）, `count?`（`1..64`，默认 `6`）, `mode?`（`GRID` \| `RANDOM` \| `LATIN_HYPERCUBE`，默认 `LATIN_HYPERCUBE`）, `name?`, `insertIndex?`（可选：直接将指定变体插入画布）, `parentId?`, `x?`, `y?`, 通用事务参数 | `{ ok, recipe, variations: [{ id, index, seed, params, summary }], durationMs, insertedNodeId?, version?, txId? }` |
| `update_image_adjustments` | 否 | `nodeId`（必填，`IMAGE`）, `adjustments`: `{ exposure? (-2..2), contrast? (-1..1), hue? (-180..180), saturation? (-1..1), temperature? (-1..1), tint? (-1..1), grayscale?, levels?: { black?, gamma?, white? }, curves?: { master?, r?, g?, b? }, sharpen? (0..1) }`, 通用事务参数 | `{ ok, nodeId, adjustments, version, txId }` |
| `set_print_textures` | 否 | `nodeId`（必填，任意 `SceneNode`）, `printTextures: [{ id?, kind, visible?, scale?, density?, intensity?, angle?, angleDeg?, seed?, inkColors?, blendMode? }]`, 通用事务参数 | `{ ok, nodeId, printTextures, version, txId }`（`IMAGE` 写入 `printTextures`，其余节点写入 `pluginData.__printTextures`） |

---

## 6. §17.5 真实视觉捕获与客观指标（2 项）

| 工具名 | 只读 | 核心输入参数 | 返回载荷摘要 |
|---|---|---|---|
| `capture_screenshot` | 是 | `target`（`VIEWPORT` \| `PAGE` \| `ARTBOARD` \| `NODE`，默认 `PAGE`）, `nodeId?`, `pageId?`, `width?`（`<=4096`）, `height?`（`<=4096`）, `scale?`（`0.1..4`）, `format`（`png` \| `jpeg` \| `webp`，默认 `png`）, `quality?`（`1..100`）, `background?`, `includeMetrics?`（默认 `true`） | 返回 **双块内容**：1）标准 MCP `image` 块（Base64 真实渲染图）；2）`text` 块 JSON `{ width, height, mimeType, bounds, metrics? }`。若 GUI 客户端在线则经 WS 抓取实时画布，否则回退至 `@napi-rs/canvas` 无头 Skia 渲染。 |
| `inspect_visual_metrics` | 是 | `target`（默认 `PAGE`）, `nodeId?`, `pageId?`, `width?`, `height?`, `scale?` | `{ width, height, bounds, metrics }`（含 `pixelCoverageRatio`、`nonEmptyPixelRatio`、`dominantColors`、`overlappingSiblingsCount`、`clippedChildrenCount`、`minTextContrastRatio`、`textReadabilityContrast`） |

---

## 7. §17.6 多格式导出与项目保存（2 项）

> **路径沙箱防线（Path Jail）**：`export_nodes` 与 `save_project` 强制经过 `assertAllowedOutputPath`（`packages/mcp-server/src/security.ts`）校验：
> - 仅允许写入白名单目录（当前工作目录 `cwd`、系统临时目录 `os.tmpdir()`、用户主目录 `os.homedir()`、Vector 应用数据目录，及环境变量 `VECTOR_MCP_ALLOWED_DIRS` 指定路径）内的合法文件；
> - 拦截空字节、UNC/设备路径（`\\\\?\\`、`\\\\.\\`、`\\\\`）、系统保护目录（`C:\Windows`、`C:\Program Files*`、`/etc`、`/usr/bin` 等）及符号链接逃逸；
> - 强制校验扩展名与目标 `format` 匹配，并采用“临时文件写入 + `fs.rename`”原子落盘。

| 工具名 | 核心输入参数 | 返回载荷摘要 |
|---|---|---|
| `export_nodes` | `outputPath`（必填）, `format`（`SVG` \| `PNG` \| `JPEG` \| `WEBP` \| `PDF` \| `JSON` \| `DESIGN_TOKENS` \| `CSS` \| `HTML` \| `FIGMA_BRIDGE`）, `nodeIds?`, `pageId?`, `scale?`（`0.1..8`）, `dpi?`（`36..600`）, `quality?`（`1..100`）, `transparent?`, `optimizeSvg?`, `includeBackground?` | `{ ok, outputPath, format, mimeType, byteLength, warnings }`。扩展名映射：`SVG→.svg`、`PNG→.png`、`JPEG→.jpg/.jpeg`、`WEBP→.webp`、`PDF→.pdf`、`JSON/DESIGN_TOKENS/FIGMA_BRIDGE→.json`、`CSS→.css`、`HTML→.html/.htm`。 |
| `save_project` | `outputPath`（必填，扩展名必须为 `.gfxproj`）, `docId?` | `{ ok, outputPath, docId, version }`（保存含 `manifest.json`、`document.json`、嵌入式资产与 SHA-256 校验和的 ZIP 包） |

---

## 8. §17.7 事务、历史与变更订阅（8 项）

| 工具名 | 只读 | 核心输入参数 | 返回载荷摘要 |
|---|---|---|---|
| `begin_transaction` | 否 | `label?`, `baseVersion?`, `conflictPolicy?`, `docId?` | `{ ok, txId, docId, baseVersion, conflictPolicy }`（开启多步暂存缓冲） |
| `commit_transaction` | 否 | `txId`（必填）, `ops?: DocOp[]`（可选附加底层操作） | `{ ok, txId, version, createdNodeIds, modifiedNodeIds, deletedNodeIds }`（一次性提交暂存操作与暂存图片资产） |
| `rollback_transaction` | 否 | `txId`（必填）, `force?: boolean`, `docId?` | 若 `txId` 尚在暂存中则丢弃缓冲（`staged: true`）；若已提交则执行选择性回滚 `undoTransaction`（`staged: false`，默认检查后续版本节点冲突，`force: true` 可强制覆盖） |
| `undo` | 否 | `steps?`（`1..50`，默认 `1`）, `docId?` | `{ ok, undoneCount, version, steps: [{ txId, version }] }` |
| `redo` | 否 | `steps?`（`1..50`，默认 `1`）, `docId?` | `{ ok, redoneCount, version, steps: [{ txId, version }] }` |
| `get_history` | 是 | `limit?`（`1..200`，默认 `50`）, `docId?` | `{ total, entries: [{ txId, actor, actorDetail, label, version, timestamp, opCount, affectedNodeIds, rolledBack }] }` |
| `get_document_version` | 是 | `docId?`, `sinceVersion?` | `{ docId, version, activePageId, updatedAt, sinceVersion?, hasChanges?, deltaCount?, changes? }` |
| `subscribe_changes` | 否 | `docId?`, `sinceVersion?`, `resourceUris?`, `enableNotifications?`（默认 `true`） | `{ ok, subscribed, docId, currentVersion, resourceUris, sinceVersion?, deltaCount, changes }`；启用后每当人类用户或 AI 提交事务，服务端即发送 MCP `notifications/resources/updated` 推送。 |

---

## 9. §18 高层脚本工具 `use_design`（1 项）

`use_design` 是 Vector 为 AI 批量设计提供的核心高吞吐工具，通过 `quickjs-emscripten` WASM 隔离沙箱执行同步 ES2020 JavaScript（完整 `vec.*` 绑定与 5 个 Cookbook 案例详见 [docs/05-use-design-api.md](./05-use-design-api.md)）。在 `docs/07-benchmark-report.md` 实测中，批量创建 2,000 个节点耗时 `127.54 ms`，较逐次调用 `create_shape` 提速 **`267.29×`**。

| 参数名 | 类型与约束 | 默认值 | 说明 |
|---|---|---|---|
| `code` | `string`（必填，非空） | — | 使用 `vec.*` 绑定的同步 ES2020 脚本，末行表达式可作为返回值 |
| `timeoutMs` | `int`（`100..30000`） | `5000` | CPU 超时中断阈值（毫秒） |
| `maxOps` / `opLimit` | `int`（`1..20000`） | `5000` | 单次脚本允许缓冲的最大 `DocOp` 数量 |
| `memoryMb` | `number`（`4..256`） | `64` | QuickJS WASM 线性内存上限（MB） |
| `dryRun` | `boolean` | `false` | 仅校验并返回预计变更清单，不落盘 |
| `baseVersion` | `int`（`>=0`） | — | 乐观并发控制基准版本号 |
| `conflictPolicy` | `STRICT` \| `NODE_LEVEL` \| `FORCE` | `NODE_LEVEL` | 冲突检测策略 |
| `label` | `string` | — | 写入撤销历史栈的事务标签 |
| `docId` | `string` | 当前活跃文档 | 目标文档 ID |

---

## 10. 并发冲突检测、事务与错误码参考

### 10.1 三种冲突策略（`conflictPolicy`）

当调用方携带 `baseVersion` 提交事务时，`DocumentStore.checkConflicts`（`packages/core-doc/src/store.ts`）按以下策略执行：

| 策略 | 行为说明 | 适用场景 |
|---|---|---|
| **`STRICT`** | 要求 `baseVersion === currentVersion`；只要期间发生任何变更（哪怕触碰不同节点），即拒绝事务并返回 `VERSION_CONFLICT`。 | 关键全局排版、整页批量重排 |
| **`NODE_LEVEL`**（默认） | 允许 `baseVersion < currentVersion`，仅检查本事务涉及的节点/资源在 `baseVersion` 之后是否被修改或删除；若人类与 AI 正在编辑不同节点则**无冲突自动合并**，若编辑同一节点则返回 `VERSION_CONFLICT` 及 `conflictingNodeIds`。 | 人类与 AI 同屏协同的日常编辑 |
| **`FORCE`** | 跳过版本冲突检查直接应用（仍保留基本结构合法性校验）。 | 强制覆盖、恢复性脚本或显式强制回滚 |

### 10.2 常见结构化错误码

| 错误码 | 来源模块 | 含义与处理建议 |
|---|---|---|
| `VERSION_CONFLICT` | `core-doc` / `use-design` | 文档版本或目标节点已被其他操作修改；请先调用 `get_document_version` / `query_nodes(sinceVersion)` 刷新后再重试 |
| `NODE_NOT_FOUND` | `core-doc` | 目标 `nodeId` 不存在或已被删除 |
| `PARENT_NOT_FOUND` | `core-doc` | 创建或移动节点时指定的 `parentId` / `newParentId` 不存在 |
| `DUPLICATE_NODE_ID` | `core-doc` | 尝试创建已存在的 `nodeId` |
| `VALIDATION_ERROR` | `core-doc` | 节点字段或文档结构未通过 Zod Schema 校验 |
| `INVALID_OPERATION` | `core-doc` | 非法操作（如删除根节点、循环嵌套父子关系、历史栈为空时撤销/重做） |
| `TRANSACTION_NOT_FOUND` | `mcp-server` | `txId` 未匹配到活动暂存事务 |
| `SANDBOX_SYNTAX_ERROR` | `use_design` | 脚本存在 JavaScript 语法错误（返回 `line`/`column`，零修改自动回滚） |
| `SANDBOX_RUNTIME_ERROR` | `use_design` | 脚本抛出未捕获运行时异常或超出 `maxOps` 配额（零修改自动回滚） |
| `SANDBOX_TIMEOUT` | `use_design` | 脚本执行超过 `timeoutMs` 被中断（零修改自动回滚） |
| `SANDBOX_OOM` | `use_design` | 脚本触发 QuickJS WASM 内存上限（零修改自动回滚） |
| `SANDBOX_HOST_ERROR` | `use_design` | 宿主事务调度层内部异常 |
| `-32001` / `-32000` (HTTP) | `daemon.ts` | Streamable HTTP 鉴权失败（`401`）、无效会话 ID（`404`）、缺少 `mcp-session-id`（`400`）或会话数达上限 `200`（`503`） |

---

## 11. MCP Resources（5 项）与 Prompts（4 项）

### 11.1 Registered Resources

客户端既可直接调用 `resources/read`，也可通过 `resources/subscribe`（或 `subscribe_changes` 工具）订阅实时 `notifications/resources/updated` 推送。

| Resource Name | URI | MIME Type | 内容说明 |
|---|---|---|---|
| `vector-document-summary` | `vector://document/summary` | `application/json` | 文档元数据、版本号、激活页、分页摘要、节点/组件/样式/变量统计 |
| `vector-document-selection` | `vector://document/selection` | `application/json` | 当前选中的 `nodeIds` 及各节点基础信息（`id`/`type`/`name`/`size`/`transform`） |
| `vector-document-history` | `vector://document/history` | `application/json` | 最近 50 笔事务日志（`txId`/`actor`/`label`/`version`/`opCount`/`affectedNodeIds`/`rolledBack`） |
| `vector-document-variables` | `vector://document/variables` | `application/json` | 全量 `variableCollections` 与 `variables` |
| `vector-use-design-api-docs` | `vector://docs/use_design-api` | `text/markdown` | `use_design` 沙箱 `vec.*` API 速查表与 3 个内置 Cookbook 脚本 |

### 11.2 Registered Prompts

| Prompt Name | 参数（`argsSchema`） | 典型用途 |
|---|---|---|
| `design-poster-workflow` | `topic`（必填）, `width?`（默认 `'1080'`）, `height?`（默认 `'1350'`） | 指导 AI 分层创建可编辑矢量海报并用 `capture_screenshot` + `inspect_visual_metrics` 校验对比度与排版 |
| `ui-screen-autolayout` | `screenName`（必填）, `viewport?`（默认 `'1440x900'`） | 指导 AI 使用 `use_design` 与语义化分层命名构建 UI 界面并自检视觉重叠 |
| `procedural-pattern-gen` | `style`（必填）, `size?`（默认 `'800x800'`）, `palette?` | 指导 AI 通过 `list_generators` → `create_procedural_layer` / `create_node_graph` / `run_exploration_batch` → `set_print_textures` → 截图检验与可选转路径 |
| `visual-critique-iterate` | `nodeId?` | 指导 AI 基于像素覆盖率、重叠计数、裁切子元素数和 WCAG 文本对比度进行并发安全迭代优化 |
