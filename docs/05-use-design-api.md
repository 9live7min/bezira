# Vector `use_design` 沙箱 API 与 MCP 接入指南

**文档编号**：Deliverable 16 (`docs/05-use-design-api.md`)  
**覆盖模块**：`@vector/mcp-server` (`packages/mcp-server/`) 与 `@vector/mcp-client` (`packages/mcp-client/`)  
**核心能力**：符合官方 `@modelcontextprotocol/sdk` 规范的 MCP Server（`stdio` + `Streamable HTTP`）及内置高优先级的 QuickJS WASM 批量脚本工具 **`use_design`**。

---

## 1. `use_design` QuickJS WASM 隔离沙箱规范

`use_design` 允许外部 AI 在单次 MCP 调用中通过同步 ES2020 JavaScript 脚本批量创建、查询、排版与修改数百至数千个可编辑设计对象，并与人类用户实时共享同一画布。

### 1.1 运行时隔离与资源配额

| 控制维度 | 默认值 | 可调范围 / 机制 | 说明 |
|---|---|---|---|
| **隔离运行时** | `quickjs-emscripten` WASM VM | 每次调用新建独立 `QuickJSRuntime` + `QuickJSContext` | 禁止 `eval()`/`new Function()` 或正则过滤；沙箱内 `process`、`require`、`fs`、`fetch`、`Buffer` 及 DOM 全局对象均为 `undefined` |
| **执行超时** | `5000 ms` | `100 .. 30,000 ms`（参数 `timeoutMs`） | 基于 `runtime.setInterruptHandler()` 强制中断死循环，返回 `SANDBOX_TIMEOUT` |
| **内存上限** | `64 MB` | `4 .. 256 MB`（参数 `memoryMb` / `memoryLimitBytes`） | 通过 `runtime.setMemoryLimit()` 限制 WASM 线性堆增长，超限返回 `SANDBOX_OOM` |
| **调用栈上限** | `512 KB` | `>= 64 KB`（参数 `maxStackSizeBytes`） | 防止无限递归导致宿主栈溢出 |
| **操作数上限** | `5000` ops | `1 .. 20,000` ops（参数 `maxOps` / `opLimit`） | 单次脚本缓冲产生的 `DocOp` 超过配额即中止并回滚 |
| **零泄漏回收** | `finally` 强制释放 | 释放全部 `QuickJSHandle` + `ctx.dispose()` + `runtime.dispose()` | 无论成功、语法错误、超时或 OOM，均确保 WASM 内存 100% 释放 |

### 1.2 原子事务提交、回滚与结构化报错

- **全量缓冲与 100% 原子回滚**：脚本运行期间所有修改操作均在隔离的工作副本中暂存为 `DocOp[]`；仅当脚本无异常完成且通过 `conflictPolicy`（支持 `STRICT` / `NODE_LEVEL` / `FORCE`，默认 `NODE_LEVEL`）冲突校验后，才作为**单个原子 `Transaction`**（`actor: 'script'`、`actorDetail: 'use_design'`）提交至 `DocumentStore`。
- **支持 `dryRun`**：传入 `dryRun: true` 可预演脚本并返回预计创建/修改/删除节点清单，而不修改真实文档。
- **成功响应结构**：
  ```json
  {
    "ok": true,
    "dryRun": false,
    "version": 12,
    "txId": "use_design_abc123def456",
    "createdNodeIds": ["..."],
    "modifiedNodeIds": ["..."],
    "deletedNodeIds": [],
    "opCount": 42,
    "durationMs": 18,
    "logs": ["created 4x4 grid"]
  }
  ```
- **失败响应与精准行列定位**（`ok: false` 必伴随 `rolledBack: true`）：
  ```json
  {
    "ok": false,
    "rolledBack": true,
    "durationMs": 4,
    "logs": [],
    "error": {
      "code": "SANDBOX_RUNTIME_ERROR",
      "message": "ReferenceError: 'missingVar' is not defined",
      "line": 7,
      "column": 12,
      "stack": "..."
    }
  }
  ```
  错误码涵盖：`SANDBOX_SYNTAX_ERROR`、`SANDBOX_RUNTIME_ERROR`、`SANDBOX_TIMEOUT`、`SANDBOX_OOM`、`SANDBOX_HOST_ERROR`、`VERSION_CONFLICT`。

---

## 2. `vec.*` 沙箱宿主 API 完整参考

沙箱全局暴露 `vec` 对象与 `console.log`（等同 `vec.log`，单次最多收集 200 条日志）。

### 2.1 文档读取与增量查询
- `vec.getDocInfo()` → `{ id, title, version, activePageId, pageIds, units }`
- `vec.getPageId()` → `string`（当前激活画页 ID）
- `vec.getNode(id)` → `SceneNode | null`
- `vec.queryNodes(filter?)` → `SceneNode[]`（支持 `{ parentId?, type?, nameRegex?, cursor?, limit?, maxDepth?, fields? }`，默认 `limit: 200`）
- `vec.getSelection()` → `string[]`
- `vec.setSelection(ids)` → `string[]`

### 2.2 节点创建、编辑与组织
- `vec.createFrame({ parentId?, name?, x?, y?, width?, height?, isArtboard?, clipContent?, fill?, fills?, stroke?, strokes?, autoLayout?, constraints?, layoutAlign?, layoutSizingHorizontal?, layoutSizingVertical?, layoutPositioning?, boundVariables?, index? })` → `nodeId`
- `vec.createShape({ parentId?, shapeKind?, name?, x?, y?, width?, height?, rotationDeg?, fill?, fills?, stroke?, strokes?, cornerRadius?, cornerRadii?, pointCount?, innerRadius?, constraints?, layoutAlign?, layoutSizingHorizontal?, layoutSizingVertical?, layoutPositioning?, boundVariables?, index? })` → `nodeId`
- `vec.createPath({ parentId?, svgPath?, network?, name?, x?, y?, fill?, fills?, stroke?, strokes?, fillRule?, constraints?, layoutAlign?, layoutSizingHorizontal?, layoutSizingVertical?, layoutPositioning?, boundVariables?, index? })` → `nodeId`
- `vec.createText({ parentId?, text, name?, x?, y?, width?, height?, fontFamily?, fontSize?, fontWeight?, fontStyle?, color?, fills?, textAlign?, verticalAlign?, boxMode?, writingMode?, constraints?, layoutAlign?, layoutSizingHorizontal?, layoutSizingVertical?, layoutPositioning?, boundVariables?, index? })` → `nodeId`
- `vec.createImage({ parentId?, name?, assetId?, dataBase64?, mimeType?, width, height, x?, y?, scaleMode?, opacity?, constraints?, layoutSizingHorizontal?, layoutSizingVertical?, layoutPositioning?, index? })` → `nodeId`
- `vec.updateNode(id, patch)` → `true`（支持 `x`、`y`、`width`、`height`、`rotationDeg`、`fill`/`fills`、`stroke`/`strokes`、`opacity`、`name`、`cornerRadius`、`text`、`fontSize`、`fontFamily`、`autoLayout`、`constraints`、`layoutSizingHorizontal`/`Vertical`、`layoutPositioning`、`boundVariables` 等）
- `vec.deleteNode(id)` → `true`
- `vec.moveNode(id, parentId, index?)` → `true`
- `vec.groupNodes(ids, name?)` → `groupId`

### 2.3 自动布局、约束与智能对齐分布
- `vec.setAutoLayout(frameId, config)` → `true`（支持 `mode`、`padding` / `paddingTop|Right|Bottom|Left`、`itemSpacing`、`counterAxisSpacing`、`primaryAxisSizingMode`、`counterAxisSizingMode`、`primaryAxisAlignItems`、`counterAxisAlignItems`、`childrenSizing` 等，并在沙箱内即时求解子元素坐标）
- `vec.setConstraints(nodeId, { horizontal?, vertical? })` → `true`
- `vec.alignNodes(nodeIds, alignment, alignTo?, keyNodeId?)` → `movedCount`（`alignTo`: `'SELECTION' | 'ARTBOARD' | 'KEY_OBJECT'`）
- `vec.distributeNodes(nodeIds, axis, spacing?)` → `movedCount`（`axis`: `'HORIZONTAL' | 'VERTICAL'`）
- `vec.tidyUpNodes(nodeIds, opts?)` → `movedCount`

### 2.4 组件、变体与设计变量
- `vec.createComponent(nodeId, opts?)` → `componentId`
- `vec.createComponentSet(componentIds, { name, axes })` → `componentSetId`
- `vec.instantiateComponent(compId, parentId?, opts?)` → `instanceId`（`opts`: `{ x?, y?, variantValues?, name? }`）
- `vec.setInstanceOverride(instanceId, subPath, patch)` → `true`（`subPath: null` 修改根实例或 `variantValues`，或传入子节点 ID/名称/路径）
- `vec.detachInstance(instanceId)` → `frameId`
- `vec.upsertVariable(collectionName, varDef)` → `{ id, variableId, collectionId, modes, defaultModeId }`
- `vec.setVariableMode(nodeId, collectionId, modeId)` → `true`

### 2.5 程序化图形、节点图、实验字体与印刷纹理
- `vec.createProcedural({ parentId?, name?, generatorType, seed?, params?, width?, height?, x?, y?, lockSeed?, opacity?, blendMode?, index? })` → `nodeId`
- `vec.createNodeGraph({ parentId?, name?, template?, graph?, exposedParams?, seed?, width?, height?, x?, y?, opacity?, blendMode?, index? })` → `nodeId`
- `vec.convertToEditableLayers(nodeId, keepInstance?)` → `groupId`（将 `PROCEDURAL` 或 `NODE_GRAPH` 求值结果转化为普通可编辑矢量图层）
- `vec.setExperimentalTypography(nodeId, { mode, seed?, params? } | null)` → `true`
- `vec.setPrintTextures(nodeId, layers)` → `true`
- `vec.log(...args)` → `void`

---

## 3. 5 个可运行实战脚本案例（Cookbook）

### 案例 1：国际瑞士网格海报（画板 + 模数色块 + 标题 + 纸张纹理）
```js
const pageId = vec.getPageId();
const poster = vec.createFrame({
  parentId: pageId,
  name: 'Swiss Grid Poster',
  width: 800,
  height: 1131,
  isArtboard: true,
  fill: '#f8fafc',
});

for (let row = 0; row < 3; row++) {
  for (let col = 0; col < 4; col++) {
    vec.createShape({
      parentId: poster,
      shapeKind: 'RECTANGLE',
      name: `Module_${row}_${col}`,
      x: 56 + col * 176,
      y: 64 + row * 176,
      width: 156,
      height: 156,
      fill: (row + col) % 3 === 0 ? '#ef4444' : '#0f172a',
    });
  }
}

vec.createText({
  parentId: poster,
  name: 'Headline',
  text: 'CONSTRUCTIVE\nVECTOR GRID',
  x: 56,
  y: 660,
  width: 680,
  height: 220,
  fontSize: 64,
  fontWeight: 700,
  color: '#0f172a',
});

vec.setPrintTextures(poster, [{ kind: 'paper', intensity: 0.25, scale: 1.0 }]);
poster;
```

### 案例 2：Auto Layout 卡片组件 + 明暗变量模式与实例覆盖
```js
const pageId = vec.getPageId();
const surfaceVar = vec.upsertVariable('Theme', {
  modes: ['Light', 'Dark'],
  defaultModeName: 'Light',
  name: 'surface/card',
  resolvedType: 'COLOR',
  valuesByMode: { Light: '#ffffff', Dark: '#111827' },
});

const card = vec.createFrame({
  name: 'PricingCard',
  width: 280,
  height: 140,
  isArtboard: false,
  boundVariables: { fill: { type: 'VARIABLE_ALIAS', variableId: surfaceVar.id } },
});

vec.setAutoLayout(card, {
  mode: 'VERTICAL',
  primaryAxisSizingMode: 'AUTO',
  counterAxisSizingMode: 'FIXED',
  padding: 20,
  itemSpacing: 10,
});

vec.createText({
  parentId: card,
  name: 'Title',
  text: 'Starter Plan',
  fontSize: 20,
  fontWeight: 700,
  layoutSizingHorizontal: 'FILL',
});

vec.createText({
  parentId: card,
  name: 'Price',
  text: '$0 / month',
  fontSize: 14,
  layoutSizingHorizontal: 'FILL',
});

const compId = vec.createComponent(card, { name: 'PricingCard' });
const lightInst = vec.instantiateComponent(compId, pageId, { x: 60, y: 80, name: 'LightCard' });
const darkInst = vec.instantiateComponent(compId, pageId, { x: 380, y: 80, name: 'DarkCard' });

vec.setInstanceOverride(darkInst, 'Title', { text: 'Studio Pro' });
vec.setInstanceOverride(darkInst, 'Price', { text: '$29 / month' });
vec.setVariableMode(darkInst, surfaceVar.collectionId, 'Dark');
({ compId, lightInst, darkInst });
```

### 案例 3：旋度流场生成 + 烘焙为独立可编辑矢量路径
```js
const pageId = vec.getPageId();
const art = vec.createFrame({
  parentId: pageId,
  name: 'Flow Poster',
  width: 600,
  height: 600,
  isArtboard: true,
  fill: '#090d16',
});

const flowId = vec.createProcedural({
  parentId: art,
  name: 'Curl Streamlines',
  generatorType: 'flowField',
  seed: 2026,
  x: 40,
  y: 40,
  width: 520,
  height: 520,
  params: { fieldType: 'CURL', count: 80, steps: 24, strokeWeight: 1.6 },
});

const editableGroupId = vec.convertToEditableLayers(flowId, false);
const kids = vec.queryNodes({ parentId: editableGroupId, limit: 10 });
console.log('Converted editable paths sample:', kids.length);
({ art, editableGroupId });
```

### 案例 4：节点图模板 + 实验字体排版 + 半调套印
```js
const pageId = vec.getPageId();
const sleeve = vec.createFrame({
  parentId: pageId,
  name: 'Album Sleeve',
  width: 800,
  height: 800,
  isArtboard: true,
  fill: '#0f172a',
});

const ngId = vec.createNodeGraph({
  parentId: sleeve,
  name: 'Kinetic Ring',
  template: 'Radial Kinetic Ring',
  seed: 99,
  x: 100,
  y: 100,
  width: 600,
  height: 600,
});

const titleId = vec.createText({
  parentId: sleeve,
  name: 'WaveTitle',
  text: 'SONIC RESONANCE',
  x: 80,
  y: 360,
  fontSize: 52,
  fontWeight: 700,
  color: '#f8fafc',
});

vec.setExperimentalTypography(titleId, {
  mode: 'wave',
  seed: 11,
  params: { amplitude: 18, frequency: 0.045 },
});
vec.setPrintTextures(sleeve, [{ kind: 'halftone', intensity: 0.3, angle: 45 }]);
({ sleeve, ngId, titleId });
```

### 案例 5：大规模批量创建（500 元素数据矩阵）+ 智能对齐分布
```js
const pageId = vec.getPageId();
const matrix = vec.createFrame({
  parentId: pageId,
  name: '500 Dot Matrix',
  width: 1000,
  height: 1000,
  isArtboard: true,
  fill: '#111827',
});

const created = [];
for (let i = 0; i < 500; i++) {
  const row = Math.floor(i / 25);
  const col = i % 25;
  const id = vec.createShape({
    parentId: matrix,
    shapeKind: 'ELLIPSE',
    name: `Dot_${i}`,
    x: 40 + col * 36,
    y: 40 + row * 44,
    width: 18,
    height: 18,
    fill: row % 2 === 0 ? '#38bdf8' : '#a855f7',
  });
  created.push(id);
}

vec.setSelection(created.slice(0, 25));
({ totalCreated: created.length });
```

---

## 4. MCP Server 传输模式、工具面与外部客户端接入

### 4.1 双传输启动方式与实时画布协同

1. **构建产物**：先执行 `pnpm build` 生成 `packages/mcp-server/dist/cli-stdio.js` 与 `cli-daemon.js`。
2. **`stdio` 模式**（推荐用于 Claude Desktop / Cursor / Codex / Antigravity）：
   ```powershell
   .\scripts\mcp-stdio.ps1
   # 可选参数：-File path\to\project.gfxproj  -Local（强制离线独立模式）
   ```
   - 启动时读取 `%LOCALAPPDATA%\Vector\runtime.json` 校验主程序 `pid` 存活与 WebSocket Bearer Token；若桌面端或 `pnpm dev:web` 守护进程在线，则自动代理全部变更至实时画布（`capture_screenshot` 直接抓取 live GUI 画布）；若无 GUI 运行，无缝降级为本地 `.gfxproj` + `@napi-rs/canvas` 无头渲染。
3. **`Streamable HTTP` 模式**（基于 Express 5 显式路由 `POST`/`GET`/`DELETE /mcp`）：
   ```powershell
   .\scripts\mcp-http.ps1 -HostAddress 127.0.0.1 -Port 43110
   # 如需显式开启鉴权：.\scripts\mcp-http.ps1 -RequireAuth -Token "<secret>"
   ```

### 4.2 完整 MCP 工具、Resources 与 Prompts 总览（58 项工具）

- **17.1 检查与增量导航（9）**：`get_document_info`、`list_pages`、`set_active_page`、`get_selection`、`set_selection`、`get_node`、`query_nodes`（支持 `parentId`/`type`/`nameRegex`/`cursor`/`limit`/`maxDepth`/`fields`/`sinceVersion`）、`get_bounds`、`list_fonts`
- **17.2 创建、编辑与样式（18）**：`create_frame`、`create_shape`、`create_path`、`create_text`、`create_image`、`import_svg`、`update_nodes`、`move_nodes`、`reorder_nodes`、`duplicate_nodes`、`delete_nodes`、`group_nodes`、`ungroup_nodes`、`apply_style`、`boolean_operation`、`set_auto_layout`、`set_constraints`、`align_distribute`
- **17.3 组件与设计变量（10）**：`list_components`、`create_component`、`create_component_set`、`set_component_properties`、`instantiate_component`、`set_instance_override`、`detach_instance`、`list_variables`、`upsert_variable`、`set_variable_mode`
- **17.4 程序化、节点图与视觉效果（8）**：`list_generators`、`create_procedural_layer`、`update_procedural_params`、`convert_procedural_to_paths`、`create_node_graph`、`run_exploration_batch`、`update_image_adjustments`、`set_print_textures`
- **17.5 真实视觉捕获与指标（2）**：`capture_screenshot`、`inspect_visual_metrics`
- **17.6 导出与保存（2）**：`export_nodes`、`save_project`
- **17.7 事务、历史与订阅（8）**：`begin_transaction`、`commit_transaction`、`rollback_transaction`、`undo`、`redo`、`get_history`、`get_document_version`、`subscribe_changes`
- **高层脚本（1）**：`use_design`
- **MCP Resources**：`vector://document/summary`、`vector://document/selection`、`vector://document/history`、`vector://document/variables`、`vector://docs/use_design-api`
- **MCP Prompts**：`design-poster-workflow`、`ui-screen-autolayout`、`procedural-pattern-gen`、`visual-critique-iterate`

### 4.3 5 款主流 AI 客户端接入配置与安全一键注册

`@vector/mcp-client` 提供桌面端图形化客户端检测、Diff 预览、`.bak` 备份、确认写入、回读校验与一键还原（`detectLocalClients` / `previewClientRegistration` / `applyClientRegistration` / `revertClientRegistration`）：

| 客户端 | 配置文件路径 | 格式 | 注册结构示例 / 说明 |
|---|---|---|---|
| **Google Antigravity** | `~/.gemini/config/mcp_config.json` | JSON | `mcpServers.vector` (`stdio`: `node` + `packages/mcp-server/dist/cli-stdio.js`，或 `url: "http://127.0.0.1:43110/mcp"`) |
| **OpenAI Codex** | `~/.codex/config.toml` | TOML | 通过 `smol-toml` 写入 `[mcp_servers.vector]`，完整保留既有 TOML 配置与服务表 |
| **Claude Code** | `~/.claude.json` | JSON | 写入 `mcpServers.vector` 并保留原有配置项 |
| **Claude Desktop** | `%APPDATA%\Claude\claude_desktop_config.json` (Win) | JSON | 写入 `mcpServers.vector`（`stdio` 入口） |
| **Cursor** | `~/.cursor/mcp.json` | JSON | 写入 `mcpServers.vector` |

> **安全边界提示**：所有配置注入必须经由 `confirmed: true` 显式确认后才执行原子写入；外部客户端二进制是否已安装及配置格式均在本地检测，**未实际在外部宿主软件内手动点击激活的客户端会如实标注为 `detected_unverified` / `verified_format`**。
