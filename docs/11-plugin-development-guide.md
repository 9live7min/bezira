# Vector Studio 插件系统架构与开发者教程

**文档编号**：Deliverables 13 & 14 (`docs/11-plugin-development-guide.md`)  
**覆盖源码**：[`packages/plugin-sdk/src/`](../packages/plugin-sdk/src/)（`manifest.ts`、`sdk-types.ts`、`runtime.ts`、`ui-bridge.ts`、`manager.ts`、`cli.ts`）与 [`plugins/`](../plugins/)（5 个内置实战插件）

---

## 1. 架构总览：2-Hop 双沙箱安全隔离

Vector 插件系统采用**逻辑层与视图层完全解耦的 2-Hop 隔离架构**，通过宿主的最小权限网关转发全部文档读取、写入、导出与本地存储请求：

```text
┌───────────────────────────┐   postMessage    ┌──────────────────────────────┐   宿主权限网关    ┌───────────────────────────┐
│  插件 UI 面板 (<iframe     │ ◀──────────────▶ │  Vector 宿主网关 (Host)       │ ◀──────────────▶ │  插件逻辑 (QuickJS WASM)   │
│   sandbox="allow-scripts">)│  channel:        │  - 校验 apiVersion === "1.0"  │  vector.* API    │  - 内存上限 32 MB          │
│  - 强制注入严格 CSP        │  'plugin-ui'     │  - 逐项核验 permissions       │  + 事务缓冲       │  - 栈上限 256 KB           │
│  - 仅暴露 window.vectorUi  │  - 拒绝跨插件伪造 │  - 异常 100% 原子回滚         │                  │  - CPU 超时 5000 ms        │
└───────────────────────────┘                  └──────────────────────────────┘                  │  - 单次上限 5000 ops       │
                                                                                                 └───────────────────────────┘
```

### 1.1 QuickJS WASM 逻辑沙箱默认值（`packages/plugin-sdk/src/runtime.ts`）

| 常量 | 默认值 | 说明 |
|---|---|---|
| `DEFAULT_PLUGIN_TIMEOUT_MS` | `5000` (`5s`) | 通过 `setInterruptHandler` 强制中断死循环，抛出 `SANDBOX_TIMEOUT` |
| `DEFAULT_PLUGIN_MEMORY_BYTES` | `32 * 1024 * 1024` (`32 MB`) | 通过 `setMemoryLimit` 防止内存耗尽，抛出 `SANDBOX_OOM` |
| `DEFAULT_PLUGIN_STACK_BYTES` | `256 * 1024` (`256 KB`) | 防止无限递归栈溢出 |
| `DEFAULT_PLUGIN_MAX_OPS` | `5000` | 单次运行最多允许缓冲 5,000 个 `DocOp`，超限立即中止并原子回滚 |

- 沙箱中 `process`、`fs`、`require`、`fetch`、`window`、`document` 均不可访问；
- 插件执行期间所有文档修改在工作副本中缓冲，仅当执行无异常结束后才以单个原子 `Transaction` 提交至 `DocumentStore`，任何异常均 100% 原子回滚（`rolledBack: true`）。

### 1.2 UI 沙箱与强制 CSP（`packages/plugin-sdk/src/ui-bridge.ts`）

- 宿主渲染插件面板时强制使用 `sandbox="allow-scripts"`（**不授予** `allow-same-origin`，使 iframe 处于不透明 `"null"` 源，无法读取宿主 DOM、Cookie 或 LocalStorage）；
- `createIframeUiBridge().buildSrcDocHtml()` 自动在 `<head>` 中注入：
  - CSP：`"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:;"`
  - 客户端桥接脚本 `window.vectorUi`（仅暴露 `pluginId`、`postMessage(type, payload?, requestId?)` 与 `onMessage(cb)`）；
- 宿主在 `handleIframeMessage` 中严格校验 `channel === 'plugin-ui'` 且 `pluginId === manifest.id`，拦截任何跨插件消息伪造（抛出 `PERMISSION_DENIED`）。

---

## 2. `vector-plugin.json` 清单规范与权限体系

每个插件根目录下必须存在 `vector-plugin.json`，由 `PluginManifestSchema`（`packages/plugin-sdk/src/manifest.ts`）校验：

```json
{
  "id": "acme.my-plugin",
  "name": "My Vector Plugin",
  "version": "1.0.0",
  "apiVersion": "1.0",
  "description": "One-sentence summary of what the plugin does.",
  "author": "Your Name",
  "entry": "dist/index.js",
  "ui": {
    "entry": "ui/index.html",
    "title": "My Plugin Panel",
    "width": 320,
    "height": 380
  },
  "permissions": ["doc:read", "doc:write", "ui:panel"],
  "commands": [
    { "id": "run-default", "title": "Run Default Action", "description": "Optional" }
  ]
}
```

### 2.1 字段校验规则
- `id`：匹配 `/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/`（推荐反向域名或 `namespace.slug`）。
- `version`：严格 SemVer（如 `1.0.0`、`1.2.0-beta.1`）。
- `apiVersion`：必须为字面量 **`"1.0"`**（`API_COMPATIBILITY_VERSION`），不匹配时在安装阶段即被拒绝并返回 `API_INCOMPATIBLE`。
- `entry`：构建后的插件入口文件相对路径（如 `dist/index.js`）。
- `ui`：可选，支持简写字符串 `"ui/index.html"` 或对象 `{ entry, title?, width?, height? }`。
- `permissions`：不允许重复声明，仅允许下列 5 种权限枚举值。

### 2.2 最小权限矩阵（`PLUGIN_PERMISSIONS`）

| 权限标识 | 允许调用的宿主能力 | 缺少该权限时的行为 |
|---|---|---|
| `doc:read` | `getDocInfo()`、`getSelection()`、`queryNodes(filter?)`、`getNode(id)` | 抛出 `PERMISSION_DENIED` |
| `doc:write` | `createFrame()`、`createShape()`、`createText()`、`createPath()`、`updateNode()`、`deleteNode()`、`setSelection()`、`commitBatch()` | 抛出 `PERMISSION_DENIED` 并回滚 |
| `ui:panel` | 加载 `ui` 面板、`vector.ui.postMessage()`、`vector.ui.onUiMessage()` | 禁止创建/收发 UI Bridge 消息，抛出 `PERMISSION_DENIED` |
| `export` | `vector.requestExport({ format: 'SVG' \| 'JSON' \| 'PNG', ... })` | 抛出 `PERMISSION_DENIED` |
| `storage:local` | 插件隔离键值存储 `vector.storage.get / set / delete / keys` | 抛出 `PERMISSION_DENIED` |

---

## 3. `@vector/plugin-sdk` 运行时 API 参考

在插件源码（如 `src/index.ts`）中引入类型并声明沙箱全局变量 `vector`：

```ts
import type {
  PluginBatchOp,
  PluginUiMessage,
  VectorPluginApi,
} from '@vector/plugin-sdk';

declare const vector: VectorPluginApi;
```

### 3.1 `vector` 全局对象成员（`VectorPluginApi`）

| 分组 | 方法 / 属性 | 说明 |
|---|---|---|
| **元信息** | `vector.manifest` | 只读的当前插件 `PluginManifest` |
| **文档读取** (`doc:read`) | `vector.getDocInfo()` | 返回 `{ id, title, version, activePageId, pageIds, units }` |
| | `vector.getSelection()` | 返回当前选中 `NodeId[]` |
| | `vector.queryNodes(filter?)` | 按 `{ parentId?, type?, nameRegex?, limit?, maxDepth?, includeProperties? }` 查询 `PluginNodeSummary[]` |
| | `vector.getNode(id)` | 返回完整 `SceneNode \| null` |
| **文档写入** (`doc:write`) | `vector.createFrame(input?)` | 创建画框/画板并返回 `NodeId` |
| | `vector.createShape(input?)` | 创建 `RECTANGLE`/`ELLIPSE`/`POLYGON`/`STAR`/`LINE`/`ARROW`/`ARC` 并返回 `NodeId` |
| | `vector.createText(input)` | 创建矢量文本并返回 `NodeId` |
| | `vector.createPath(input)` | 从 `svgPath` 或 `VectorNetwork` 创建路径并返回 `NodeId` |
| | `vector.updateNode(id, patch)` | 更新名称、坐标、尺寸、旋转、填描、透明度、文本或 `pluginData` |
| | `vector.deleteNode(id)` | 删除节点及其子树 |
| | `vector.setSelection(ids)` | 更新选区并返回生效后的 `NodeId[]` |
| | `vector.commitBatch(label, ops)` | 批量执行 `PluginBatchOp[]`（支持 `create_shape`/`create_frame`/`create_text`/`create_path`/`update_node`/`delete_node`/`move_node` 或底层 `DocOp`），返回 `{ opCount, createdNodeIds, modifiedNodeIds, deletedNodeIds }` |
| **存储** (`storage:local`) | `vector.storage.get<T>(key)` / `set(key, val)` / `delete(key)` / `keys()` | 按插件 ID 隔离的本地键值持久化空间 |
| **导出** (`export`) | `vector.requestExport(req)` | 请求导出 `SVG` / `JSON` / `PNG`，返回 `{ ok, format, mimeType, content, nodeCount, warnings? }` |
| **UI 通信** (`ui:panel`) | `vector.ui.postMessage(type, payload?, requestId?)` | 向插件 iframe 发送消息 |
| | `vector.ui.onUiMessage(handler)` | 注册 UI 消息回调（亦可通过导出 `onUiMessage` 函数处理） |
| **日志** | `vector.log(...args)` | 写入本次执行的 `logs` 数组，便于开发者调试 |

### 3.2 插件模块导出约定（`VectorPluginModule`）

`esbuild` 构建时以 `format: 'iife', globalName: '__VectorPluginModule', platform: 'neutral', target: 'es2022'` 打包入口文件，宿主会查找以下两个导出函数（亦可用 `defineVectorPlugin(...)` 辅助类型检查）：

```ts
export function run(command = 'default', payload: Record<string, unknown> = {}) {
  // 通过命令面板、菜单或测试直接触发时调用
  return { ok: true };
}

export function onUiMessage(msg: PluginUiMessage) {
  // 当 UI iframe 调用 window.vectorUi.postMessage(type, payload) 时由宿主转交
  if (msg.type === 'apply') {
    const id = vector.createShape({ shapeKind: 'RECTANGLE', width: 120, height: 80, fill: '#2563EB' });
    vector.ui.postMessage('applied', { nodeId: id }, msg.requestId);
    return { nodeId: id };
  }
}
```

---

## 4. `vector-plugin` CLI 工具链与从零构建教程

`@vector/plugin-sdk` 提供可执行 CLI `vector-plugin`（定义于 `packages/plugin-sdk/package.json` 的 `bin.vector-plugin -> ./dist/cli.js`，源码 [`packages/plugin-sdk/src/cli.ts`](../packages/plugin-sdk/src/cli.ts)）。

### 4.1 已实现的 CLI 命令

> **诚实说明**：当前 `cli.ts` 实现了 **`build`**、**`pack`** 与 **`dev`** 三个子命令（加上程序化导出 `unpackPlugin` 用于校验并解压 `.vplugin` 包）；尚未内置 `init` 脚手架子命令，新建插件可直接复制下方目录模板或任一 `plugins/*` 目录。

```powershell
# 前提：先在仓库根目录构建 @vector/plugin-sdk
pnpm build

# 1. 构建单个插件（读取 vector-plugin.json，使用 esbuild 打包 src/index.ts -> manifest.entry）
node packages\plugin-sdk\dist\cli.js build plugins\geometric-composer

# 2. 开发监听模式（监听 src/ 与 vector-plugin.json，120ms 防抖热重建）
node packages\plugin-sdk\dist\cli.js dev plugins\geometric-composer

# 3. 打包为可分发 .vplugin 归档（自动先执行 build，再打包为含逐文件 SHA-256 的 gzip 归档）
node packages\plugin-sdk\dist\cli.js pack plugins\geometric-composer --out dist\geometric-composer.vplugin
```

- `.vplugin` 归档格式（`vector-plugin-bundle/v1`）：采用 gzip 压缩 JSON，包含 `manifest`、`packedAt` 及全部资源文件的 Base64 与 `sha256` 校验和；调用 `unpackPlugin(vpluginFile, destDir)` 时自动拒绝路径穿越（`..` 或绝对路径）并校验每一个文件的 SHA-256。

### 4.2 5 分钟创建自定义插件

1. **创建目录结构**：
   ```text
   plugins/my-grid-helper/
   ├── vector-plugin.json
   ├── src/
   │   └── index.ts
   └── ui/
       └── index.html
   ```
2. **编写 `vector-plugin.json`**（声明 `apiVersion: "1.0"` 与所需最小权限 `["doc:read", "doc:write", "ui:panel"]`）。
3. **编写 `src/index.ts`**：实现 `run(command, payload)` 与 `onUiMessage(msg)`，批量节点操作优先使用 `vector.commitBatch()` 以减少跨边界调用。
4. **编写 `ui/index.html`**：使用内联 `<style>` 和 `<script>`（符合强制 CSP），通过 `window.vectorUi.postMessage('generate', params)` 和 `window.vectorUi.onMessage(handler)` 与逻辑层双向通信。
5. **构建与验证**：运行 `node packages\plugin-sdk\dist\cli.js build plugins\my-grid-helper`，在 Vector 桌面端打开 **Plugins（插件管理器）** 加载或重新加载即可生效。

---

## 5. 五个内置实战插件源码导览（`plugins/`）

仓库内置 5 个真实可运行且已预编译（含 `dist/index.js` 与 `ui/index.html`）的官方示例插件，可作为开发参考样板：

| 插件目录 | `manifest.id` | 声明权限 | 注册命令 (`commands`) | 核心技术示范点 |
|---|---|---|---|---|
| [`plugins/geometric-composer`](../plugins/geometric-composer/) | `vector.geometric-composer` | `doc:read`, `doc:write`, `ui:panel`, `storage:local` | `rings`、`grid`、`radial-star` | `createFrame` + `commitBatch` 批量构图 + `vector.storage` 记忆上次配置 + UI 面板双向消息 |
| [`plugins/palette-extractor`](../plugins/palette-extractor/) | `vector.palette-extractor` | `doc:read`, `doc:write`, `ui:panel`, `storage:local` | `extract` | 遍历选中/当前页节点提取填描色彩，生成带 OKLCH 标签的色板条并缓存提取历史 |
| [`plugins/batch-layer-ops`](../plugins/batch-layer-ops/) | `vector.batch-layer-ops` | `doc:read`, `doc:write`, `ui:panel` | `rename`、`number`、`lock`、`opacity`、`align` | 正则批量重命名、序号编号、批量锁定/透明度/对齐的典型生产力插件范式 |
| [`plugins/experimental-type-lab`](../plugins/experimental-type-lab/) | `vector.experimental-type-lab` | `doc:read`, `doc:write`, `ui:panel` | `wave`、`radial`、`stagger` | 动态生成波浪、环形与错落级联实验排版图层组 |
| [`plugins/svg-batch-bridge`](../plugins/svg-batch-bridge/) | `vector.svg-batch-bridge` | `doc:read`, `doc:write`, `export`, `ui:panel` | `prepare-export`、`import-snippets` | 演示 `export` 权限调用 `vector.requestExport({ format: 'SVG' })` 以及批量导入 SVG 路径片段 |

---

## 6. 与 Figma Plugin API 的兼容性边界说明

- **Vector 插件运行时与 Figma Plugin API（`figma.*`）并不直接兼容**：两者在文档对象模型、坐标/事务缓冲机制与沙箱 API 命名（Vector 使用 `vector.*` + `window.vectorUi`）上均为独立设计，因此不能将第三方 Figma 插件代码未经改写直接安装到 Vector 中运行。
- **Figma 资产互操作的正确途径**：如需与 Figma 往返设计稿、Auto Layout、Constraints 与 Design Variables，请使用仓库单独提供的 Figma 互操作桥接套件 [`packages/io/figma-plugin/`](../packages/io/figma-plugin/) 及标准无损 SVG / `@vector/figma-bridge/v1` 元数据包（详见 [docs/04-figma-interop.md](./04-figma-interop.md)）。
