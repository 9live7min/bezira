# Vector 与 Figma 互操作指南

**文档编号**：Deliverable 14 (`docs/04-figma-interop.md`)  
**覆盖模块**：`packages/io/src/svg-import.ts`、`packages/io/src/svg-export.ts`、`packages/io/src/figma-bridge.ts`、`packages/io/figma-plugin/`  
**诚实能力声明**：**Vector Studio 不直接读写专有二进制 `.fig` 文件**。跨软件互操作通过两条开放且可验证的通道实现：1）无损优先的标准 **SVG 导入/导出管道**；2）结构化交换包 **`@vector/figma-bridge/v1`** 与配套 **Figma Plugin（Vector Studio Bridge）**。

---

## 1. 架构设计：双通道无损互操作

由于 `.fig` 为 Figma 私有未公开二进制格式，任何未经官方规范授权的逆向解析都无法保证长期兼容性。Vector 选择以标准向量语义与 Figma 官方 Plugin API 作为互操作边界：

1. **标准 SVG 通道**：适用于纯图形、路径、图标、渐变、布尔结果与静态版面的轻量往返。Vector 在导出与导入时尽最大可能保留独立图层树、分组、贝塞尔曲线、渐变、描边、透明度、蒙版与 2D 变换矩阵，**绝不默认栅格化**。
2. **`@vector/figma-bridge/v1` 结构化通道**：在标准 SVG 之上附带完整场景树元数据（`nodes`、`autoLayouts`、`variables`、`compatibilityNotes`），配合配套 Figma 插件在导入 Figma 时自动将 SVG `<g>` 组升级还原为真实的 **Figma Auto Layout Frame**、恢复 **Constraints** 并写入 **Figma Variables**；反向导出时同样保留 Figma Auto Layout、Constraints 与 Variables 元数据供 Vector 恢复。

---

## 2. `@vector/figma-bridge/v1` 数据包格式规范

```ts
export interface VectorFigmaBridgeBundle {
  format: '@vector/figma-bridge/v1';
  version: string;
  exportedAt: string;
  documentTitle: string;
  svg: string;                                          // 经安全净化与保真导出的标准 SVG
  nodes: FigmaBridgeNodeMeta[];                         // 节点层级、变换矩阵、Constraints、Sizing、Component/Instance 元数据
  autoLayouts: Record<NodeId, FigmaBridgeAutoLayoutMeta>;
  variables: {
    collections: VariableCollection[];
    items: DesignVariable[];
  };
  compatibilityNotes: string[];                       // 如实记录降级、烘焙或近似转换项
}
```

### 在 Vector Studio 中使用
- **导出 Bridge 包**：`文件 -> 导出 Figma Bridge (.json)`（或调用 MCP 工具 `export_nodes` 指定 `format: "FIGMA_BRIDGE"`，或通过 `exportToFigmaBridgeBundle()` / `exportToFigmaBridgeBundleAsync()`）。
- **导入 Bridge 包**：`文件 -> 导入 Figma Bridge (.json)`（调用 `importFromFigmaBridgeBundle()` / `insertFigmaBridgeIntoStore()`），自动解析 SVG 矢量节点并按名称与兼容类型（如 `GROUP -> FRAME/COMPONENT/INSTANCE`）还原 Auto Layout、Constraints、Variables 与组件关系。

---

## 3. 配套 Figma Plugin 安装与使用（`packages/io/figma-plugin/`）

配套插件源码位于 `packages/io/figma-plugin/`，包含 `manifest.json`、`code.ts`、`code.js` 与 `ui.html`，已配置 `networkAccess: { allowedDomains: ["none"] }`（纯本地无外网传输）。

### 构建与加载步骤
1. 编译插件脚本（仓库内已预生成 `code.js`，修改 `code.ts` 后重新打包）：
   ```powershell
   npx esbuild packages/io/figma-plugin/code.ts --bundle --target=es2020 --outfile=packages/io/figma-plugin/code.js
   ```
2. 打开 **Figma Desktop**：
   - 菜单选择 `Plugins -> Development -> Import plugin from manifest...`
   - 选取 `<path-to-Vevtor>/packages/io/figma-plugin/manifest.json`
3. **Vector → Figma**：在 Vector 导出 `@vector/figma-bridge/v1` JSON 文件后，在 Figma 中运行 **Vector Studio Bridge**，粘贴或上传该 JSON 并点击 Import，插件将调用 `figma.createNodeFromSvg()` 创建矢量图形，将带 Auto Layout 的节点升级为真实 `FrameNode` 并设置 `layoutMode`/`layoutWrap`/`padding`/`itemSpacing`/`constraints`，同时通过 `figma.variables` 创建对应 Variable Collection 与变量值。
4. **Figma → Vector**：在 Figma 中选中目标 Frame 或组件，在插件界面点击 Export，插件通过 `exportAsync({ format: 'SVG_STRING' })` 提取 SVG 并采集节点 Auto Layout/Constraints/Variables 生成 `@vector/figma-bridge/v1` JSON，随后在 Vector 中通过 `导入 Figma Bridge` 还原编辑。

*(注：若在本地仅连接 Figma Desktop MCP Server 读取设计上下文，亦可通过 Vector 内置 MCP Client 的 `Figma Desktop MCP (Local Dev Mode)` 预设接入 `http://127.0.0.1:3845/mcp`，需在 Figma Desktop 偏好设置中开启 Dev Mode MCP Server。)*

---

## 4. 无损保留 vs 转换/降级对照表

下表如实标注 Vector 与 Figma 往返过程中的保真边界，所有发生烘焙或近似转换的元素均会写入 `bundle.compatibilityNotes`：

| 设计特性 | Vector → Figma | Figma → Vector | 转换说明与限制 |
|---|---|---|---|
| 基础形状与三次贝塞尔路径（`SHAPE` / `VECTOR_PATH` / 复合路径 `evenodd`） | **无损 SVG** | **无损 SVG** | 完整保留曲线控制柄与多环孔洞（Compound Path） |
| 布尔运算容器（`BOOLEAN_OP`） | **静态矢量路径** | **静态矢量路径** | 通过 Skia PathOps (`pathkit-wasm`) 解析为准确 `<path>` 轮廓导出 |
| 纯色、线性渐变与径向渐变 | **无损 SVG** | **无损 SVG** | 直接映射为 `<linearGradient>` / `<radialGradient>` 色标 |
| 角度渐变 / 菱形渐变 / 自由网格渐变（`GRADIENT_FREEFORM`） | **近似 / 兼容性警告** | **近似** | SVG 1.1 无原生 Mesh/Angular/Diamond 渐变原语，导出时标记警告或降级近似 |
| Auto Layout（`HORIZONTAL`、`VERTICAL`、`WRAP`、`padding`、`gap`、`HUG`/`FILL`） | **通过 Bridge 还原** | **通过 Bridge 导出** | 配套插件将 SVG `<g>` 提升为 Figma Auto Layout Frame |
| 响应式 Constraints（`LEFT`/`RIGHT`/`BOTH`/`CENTER`/`SCALE`） | **通过 Bridge 还原** | **通过 Bridge 导出** | 双向映射至 Figma `MIN`/`MAX`/`STRETCH`/`CENTER`/`SCALE` |
| 设计变量（`VariableCollection` & `DesignVariable`） | **通过 `figma.variables` 导入** | **导出为 Bridge 变量表** | 保留 `COLOR`/`FLOAT`/`STRING`/`BOOLEAN` 类型及集合归属；多模式与深层 Alias 视目标 Figma 套餐权限而定 |
| 文本（字体、字号、字重、颜色、位置） | **保留 `<text>`** | **保留 `TEXT` 节点** | 横排文本可继续编辑；实验性排版变形与路径文字按兼容性策略处理 |
| 可变宽度描边（`widthProfile`）与晶格变形（`WarpModifier`） | **轮廓化 `<path>`** | **可编辑 `VECTOR_PATH`** | 为保证视觉一致性，在导出阶段烘焙为闭合矢量轮廓 |
| `PROCEDURAL` / `NODE_GRAPH` / 13.2 印刷纹理 | **展平 / 栅格降级并附警告** | **N/A** | 属于 Vector 特有非破坏性程序化图层，导出至 Figma 需展平为静态矢量或提示警告 |
| 专有 `.fig` 二进制文件直读直写 | **不支持** | **不支持** | **明确不声称支持直接解析或生成专有 `.fig` 二进制文件** |
