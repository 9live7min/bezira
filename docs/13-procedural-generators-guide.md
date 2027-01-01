# Vector Studio 程序化生成器、流场、实验字体、印刷肌理与本地探索指南

**文档编号**：Deliverable 17 (`docs/13-procedural-generators-guide.md`)  
**覆盖源码**：
- [`packages/procedural/src/registry.ts`](../packages/procedural/src/registry.ts) & [`packages/procedural/src/flow-field.ts`](../packages/procedural/src/flow-field.ts)
- [`packages/typography/src/experimental.ts`](../packages/typography/src/experimental.ts)
- [`packages/effects/src/print-textures.ts`](../packages/effects/src/print-textures.ts)
- [`packages/node-graph/src/exploration.ts`](../packages/node-graph/src/exploration.ts)

> **确定性保证**：所有生成器、实验字体与印刷肌理均采用无外部状态的确定性伪随机算法（Mulberry32 / FNV-1a / 确定性整数 2D Hash），相同 `seed` + `params` + 画布尺寸在桌面端、Web 端与无头 MCP 渲染下 100% 复现一致图形。

---

## 1. 25 类程序化几何生成器（`category: 'GEOMETRY'`）

通过 `PROCEDURAL` 节点、UI 程序化面板、MCP `create_procedural_layer` 或 `vec.createProcedural({ generatorType, seed, params })` 调用；所有输出均可随时通过 **Convert to Editable Layers**（`convert_procedural_to_paths`）转化为可独立编辑的矢量路径。

| # | `generatorType` | 中文名 | 核心参数（默认值 / 范围） | 内置预设示例 |
|---:|---|---|---|---|
| 1 | `linearArray` | 线性阵列 | `count` (`12`, 2..120), `shapeKind` (`ELLIPSE`), `itemSize` (`36`, 4..240), `endScale` (`0.45`, 0.1..4), `rotationStep` (`12`, -180..180), `angle` (`0`), `jitter` (`0`, 0..1) | `linear-swiss`, `linear-diagonal` |
| 2 | `gridArray` | 网格阵列 | `cols` (`8`, 1..48), `rows` (`8`, 1..48), `shapeKind` (`ELLIPSE`), `padding` (`0.12`, 0..0.4), `fillRatio` (`0.72`, 0.1..1.3), `noiseScale` (`0.35`, 0.02..4), `jitter` (`0.1`, 0..1) | `grid-dots`, `grid-bauhaus` |
| 3 | `radialArray` | 径向阵列 | `count` (`18`, 3..180), `rings` (`3`, 1..12), `shapeKind`, `innerRadiusRatio` (`0.16`), `outerRadiusRatio` (`0.42`), `twist` (`18`, -180..180) | `radial-sunburst` |
| 4 | `polarArray` | 极坐标阵列 | `spokes` (`12`, 3..72), `steps` (`6`, 1..24), `startAngle` (`0`), `sweepAngle` (`360`, 30..360), `spiralOffset` (`0.25`, -2..2) | `polar-fan` |
| 5 | `symmetryMirror` | 万花筒对称 | `folds` (`8`, 2..24), `layers` (`4`, 1..10), `mirrorAxes` (`true`) | `sym-mandala` |
| 6 | `recursiveFractal` | 递归分形 | `fractalKind` (`tree` \| `koch` \| `sierpinski`), `depth` (`6`, 1..8), `branchAngle` (`26`, 5..75), `lengthRatio` (`0.72`, 0.4..0.9), `asymmetry` (`0.15`, 0..1) | `frac-tree`, `frac-koch` |
| 7 | `spiral` | 螺旋线 | `turns` (`6`, 1..24), `arms` (`2`, 1..8), `pointsPerTurn` (`24`, 8..64), `spiralType` (`archimedean` \| `logarithmic` \| `fermat`), `strokeWeight` (`2.5`, 0.5..20) | `spiral-dual` |
| 8 | `lissajous` | 利萨如曲线 | `freqA` (`3`, 1..15), `freqB` (`4`, 1..15), `delta` (`45`, 0..360), `layers` (`4`, 1..16), `samples` (`180`, 48..512), `strokeWeight` (`2`, 0.5..16) | `lissajous-3-4` |
| 9 | `superellipse` | 超椭圆 / 方形圆 | `exponent` (`2.6`, 0.25..12), `count` (`6`, 1..24), `rotationStep` (`6`, -45..45), `filled` (`false`) | `super-squircle` |
| 10 | `parametricCurve` | 参数曲线 | `curveKind` (`rose` \| `hypotrochoid` \| `epitrochoid` \| `butterfly`), `petals` (`5`, 2..16), `ratio` (`0.36`, 0.1..0.9), `layers` (`3`, 1..10), `samples` (`180`, 60..480) | `param-rose` |
| 11 | `waveform` | 声波波形 | `lines` (`14`, 1..64), `frequency` (`3.2`, 0.2..16), `amplitude` (`36`, 2..200), `noiseAmount` (`0.45`, 0..2), `samples` (`80`, 16..240) | `wave-pulsar` |
| 12 | `contourLines` | 等高线 (Marching Squares) | `levels` (`10`, 2..32), `resolution` (`44`, 16..96), `noiseScale` (`2.4`, 0.5..8), `smooth` (`true`) | `contour-topo` |
| 13 | `voronoi` | 泰森多边形 (Voronoi) | `sites` (`28`, 3..250 — 注：当前硬上限夹紧为 250), `relaxations` (`1`, 0..5), `inset` (`0.06`, 0..0.45), `filled` (`true`) | `voronoi-mosaic` |
| 14 | `delaunay` | 德劳内三角剖分 | `points` (`36`, 4..300), `includeCorners` (`true`), `filled` (`true`) | `delaunay-poly` |
| 15 | `moire` | 莫尔干涉条纹 | `pattern` (`rings` \| `lines`), `count` (`18`, 4..80), `offset` (`28`, 0..200), `angle` (`14`, -90..90), `strokeWeight` (`1.4`, 0.3..10) | `moire-rings` |
| 16 | `geometricCutout` | 几何镂空剪纸 | `layers` (`5`, 1..16), `outerSides` (`4`, 3..12), `innerSides` (`6`, 3..16)（使用 `evenodd` 规则） | `cutout-swiss` |
| 17 | `continuousFold` | 连续折纸带 | `folds` (`8`, 2..32), `amplitude` (`64`, 4..240), `ribbonHeight` (`180`, 20..480) | `fold-origami` |
| 18 | `accordionFold` | 手风琴百褶 | `pleats` (`12`, 2..48), `depth` (`20`, 2..120), `tilt` (`36`, 0..180) | `accordion-classic` |
| 19 | `shapeBlend` | 形状混合过渡 | `steps` (`12`, 2..64), `startShape` (`circle` \| `square` \| `triangle` \| `star`), `endShape` (`star` \| `hexagon` \| `square` \| `circle`), `samples` (`60`, 16..160) | `blend-circle-star` |
| 20 | `pathInterpolation` | 路径插值线 | `steps` (`18`, 2..80), `samples` (`48`, 12..160), `waveA` (`1.5`, 0.2..6), `waveB` (`3.5`, 0.2..8) | `path-interp-silk` |
| 21 | `shapeMorph` | 有机形变序列 | `frames` (`8`, 2..32), `organicNoise` (`0.35`, 0..1), `lobes` (`5`, 2..12) | `morph-bloom` |
| 22 | `imageLumaGrid` | 图像亮度网点阵列 | `cols` (`18`, 2..64), `rows` (`18`, 2..64), `shapeKind`, `invert` (`false`), `monochrome` (`false`), `minRatio` (`0.12`), `maxRatio` (`0.92`) | `luma-halftone` |
| 23 | `imageColorDistribution` | 图像色彩散点分布 | `count` (`140`, 8..600), `minSize` (`6`, 2..100), `maxSize` (`28`, 4..200), `shapeKind` | `imgcol-confetti` |
| 24 | `concentricRings` | 同心圆环 | `rings` (`12`, 2..60), `minWeight` (`1.5`), `maxWeight` (`8`), `dashed` (`false`), `centerDrift` (`0`, 0..1) | `rings-target` |
| 25 | `phyllotaxis` | 斐波那契叶序 | `count` (`140`, 10..800), `divergenceAngle` (`137.507764`, 90..180), `minSize` (`4`), `maxSize` (`18`), `shapeKind` | `phyllo-sunflower` |

> `shapeKind` 公共枚举值：`RECTANGLE`、`ELLIPSE`、`POLYGON`、`STAR`。多数生成器亦支持可选 `palette` 调色板数组覆盖默认配色。

---

## 2. 10 类程序化渐变艺术生成器（`category: 'GRADIENT'`）

| # | `generatorType` | 中文名 | 核心参数（默认值 / 范围） | 技术特征与预设 |
|---:|---|---|---|---|
| 1 | `multiPointMesh` | 多点网格渐变 | `cols` (`4`, 2..10), `rows` (`4`, 2..10), `warp` (`0.25`, 0..0.8) | OKLab 自由网格插值（`mesh-aurora`） |
| 2 | `freeformBlob` | 自由有机渐变团 | `blobs` (`4`, 1..12), `lobes` (`6`, 3..14), `irregularity` (`0.35`, 0.05..0.8) | 三次贝塞尔流体团与多点渐变（`blob-pastel`） |
| 3 | `fluidDomain` | 域扭曲流体渐变 | `streams` (`10`, 3..28), `warpStrength` (`1.6`, 0.2..4), `steps` (`36`, 12..80) | fBm 域扭曲矢量丝流 + 光晕基底（`fluid-silk`） |
| 4 | `ribbonBand` | 渐变丝带 | `bands` (`5`, 1..16), `ribbonWidth` (`64`, 8..240), `waves` (`1.6`, 0.5..5) | 渐变色带与粗细锥度过渡（`ribbon-wave`） |
| 5 | `pathAlongGradient` | 沿路径渐变 | `controlPoints` (`6`, 3..14), `strokeWidth` (`64`, 8..200) | `ALONG_PATH` 样条渐变条带（`pathgrad-flow`） |
| 6 | `multiLayerBlend` | 多层混合模式渐变 | `layers` (`6`, 2..16) | 复合 `SCREEN`/`OVERLAY`/`SOFT_LIGHT` 径向光层（`mlb-prism`） |
| 7 | `facetedGradient` | 晶格分面渐变 | `cols` (`8`, 2..28), `rows` (`8`, 2..28), `jitter` (`0.45`, 0..0.9) | `delaunator` 低多边形晶体线性渐变（`faceted-gem`） |
| 8 | `warpedGradient` | 扭曲条纹渐变 | `strips` (`14`, 3..40), `segments` (`24`, 8..64), `warpAmp` (`56`, 0..220) | 2D Simplex 变形条带（`warped-horizon`） |
| 9 | `chromaticJitter` | 色散微振渐变 | `shapes` (`8`, 2..24), `spread` (`22`, 2..120) | OKLCH 色相偏移光学色散叠加（`chroma-prism`） |
| 10 | `contourGradient` | 等高阶梯渐变 | `levels` (`9`, 3..24), `resolution` (`40`, 16..80), `noiseScale` (`2.2`, 0.5..6) | Marching Squares 分层 OKLab 阶梯地形（`cgrad-island`） |

---

## 3. 流场与粒子系统（`flowField` / `particleSystem`）

源码位于 [`packages/procedural/src/flow-field.ts`](../packages/procedural/src/flow-field.ts)，采用预分配 `Float64Array` 缓冲零热路径分配设计 + Catmull-Rom 三次贝塞尔曲线拟合（Bench 4 实测 `5,000` 粒子 × `100` 步仅 `250.33 ms`，吞吐 **`2.00M steps/sec`**）。

### 3.1 参数规范（`FlowFieldOptions`）

| 参数 | 类型 / 范围 | 默认值 | 说明 |
|---|---|---|---|
| `fieldType` | `'CURL' \| 'SIMPLEX' \| 'PERLIN'` | `'CURL'`（`particleSystem` 默认 `'SIMPLEX'`） | 矢量场噪声算法 |
| `count` | `int`（UI 1..10,000；引擎上限 20,000） | `180`（`particleSystem`: `160`） | 发射粒子/流线数 |
| `steps` | `int`（UI 2..300；引擎上限 1,000） | `48`（`particleSystem`: `42`） | 每条流线积分步数 |
| `stepSize` | `number`（0.5..64） | `6` | 单步推进距离（px） |
| `damping` | `number`（0..0.95） | `0.15` | 速度阻尼系数 |
| `noiseScale` | `number`（0.0002..0.1） | `0.0045` | 噪声空间频率 |
| `octaves` | `int`（1..6） | `2` | fBm 倍频层数 |
| `turbulence` | `number`（0..2） | `0.25` | 额外湍流角度扰动 |
| `densityVariation` | `number`（0..1） | `0.35` | 空间采样密度变化权重 |
| `strokeWeight` / `strokeOpacity` | `number` | `1.4` / `0.72` | 输出三次贝塞尔流线描边粗细与透明度 |
| `simplifyTolerance` | `number`（0.25..20） | `1.5` | 轨迹抽稀容差（降低冗余控制点数） |
| `attractors` / `repulsors` | `FlowForcePoint[]` | `[]` | 吸引点 / 排斥点 `{ x, y, strength, radius?, normalized? }` |
| `guidePath` | `VectorNetwork \| Point[]` | — | 矢量路径切线牵引引导 |
| `imageLuma` | `RgbaSampleSource \| RgbaImageSampler` | — | 图像亮度场（预采样为 `64×64` `Float32Array` 保持内循环 $O(1)$） |

---

## 4. 12 种实验字体排版模式（`EXPERIMENTAL_TYPE_MODES`）

通过 `TextNode.experimentalType`（或 `vec.setExperimentalTypography(nodeId, { mode, seed, params })`）附加在普通可编辑 `TEXT` 节点上，非破坏性重算每个字形的 `(x, y, rotationRad, fontSize, fontWeight, fills, pathD)`。

| # | `mode` | 视觉效果 | 核心参数（默认值） |
|---:|---|---|---|
| 1 | `radialArray` | 环形 / 多同心环 / 放射辐条排布 | `centerX`, `centerY`, `radius`, `rings`/`ringCount` (`1`), `ringSpacing`, `startAngleDeg` (`-90`), `sweepDeg` (`360`), `alignTangent` (`true`), `radialSpoke` (`false`), `spokes` |
| 2 | `wave` | 正弦波浪基线与切线旋转 | `amplitude` (`24`), `wavelength` (`0` 则取 `frequency`), `frequency` (`0.035`), `phase` (`0`), `rotateToTangent` (`true`) |
| 3 | `grid` | 等距字符网格矩阵 | `columns`/`cols`, `colSpacing`/`cellWidth`, `rowSpacing`/`cellHeight`, `originX` (`0`), `originY` (`0`), `centerInCell` (`true`) |
| 4 | `trackingGradient` | 字距渐进递增/递减 | `startTracking` (`-2`), `endTracking` (`24`), `easing` (`linear` \| `easeIn` \| `easeOut`) |
| 5 | `sizeGradient` | 字号连续渐变缩放 | `startScale` (`0.6`) 或 `startSize`, `endScale` (`2.2`) 或 `endSize`, `baselineAlign` (`BASELINE` \| `CENTER` \| `TOP`) |
| 6 | `randomJitter` | 确定性种子位置/旋转/缩放抖动 | `jitterX` (`8`), `jitterY` (`10`), `jitterAngleDeg`/`maxRotationDeg` (`18`), `jitterScale` (`0.25`) |
| 7 | `density` | 密度调制（字距+不透明度+字重联动） | `pattern` (`wave` \| `linear` \| `centerPeak` \| `noise`), `minSpacing` (`0.45`), `maxSpacing` (`2.1`), `minOpacity` (`0.25`), `maxOpacity` (`1.0`), `minWeight` (`200`), `maxWeight` (`900`) |
| 8 | `slice` | 切片错位裂变 | `slices`/`sliceCount` (`4`), `axis` (`HORIZONTAL` \| `VERTICAL`), `offsetX`/`shift` (`14`), `offsetY` (`0`), `gap` (`0`) |
| 9 | `stagger` | 奇偶分组阶梯交错 | `offsetY`/`staggerY` (`12`), `offsetX`/`staggerX` (`0`), `groupSize`/`step` (`1`) |
| 10 | `contourWarp` | 真实字形矢量轮廓点级几何变形 | `warpKind` (`bulge` \| `pinch` \| `twist` \| `arc`), `intensity`/`strength` (`0.65`), `radius`（直接变换 `pathD` 控制点） |
| 11 | `pathFill` | 封闭形状或自定义路径内部扫描线文字填充 | `shape` (`circle` \| `rect` \| `diamond` \| `triangle` \| `polygon`), `sides` (`6`), `pathData` 或 `node.pathBind`, `padding` (`6`), `lineSpacing` (`1.2`), `repeat` (`false`) |
| 12 | `flowField` | 字符沿 2D 旋度噪声流场积分前行 | `frequency` (`0.015`), `curlStrength` (`0.8`), `turbulence` (`Math.PI`), `rotateToFlow` (`true`), `stepLength`, `startX` (`0`), `startY` |

---

## 5. 13 种程序化印刷肌理（`PRINT_TEXTURE_CATALOG`）

定义于 [`packages/effects/src/print-textures.ts`](../packages/effects/src/print-textures.ts)，可通过 `set_print_textures` MCP 工具、`vec.setPrintTextures()` 或右侧检查器以多层非破坏性叠加方式绑定至任意 `SceneNode`（统一参数：`visible`、`scale`、`density`、`intensity`、`angle`/`angleDeg`、`seed`、`inkColors`、`blendMode`）。

| # | `kind` | 分类 | 中文名 | 默认 `scale` / `density` / `intensity` / `angle` / `blendMode` | 算法说明 |
|---:|---|---|---|---|---|
| 1 | `paper` | `SURFACE` | 纸张纤维与冷压纹理 | `2` / `0.55` / `0.45` / `25°` / `MULTIPLY` | 冷压纸纹 + 方向性纤维素纹理 |
| 2 | `filmGrain` | `SURFACE` | 胶片颗粒 | `1.5` / `0.5` / `0.35` / `0°` / `OVERLAY` | 中间调加权银盐胶片颗粒 |
| 3 | `halftone` | `SCREEN_HALFTONE` | 半色调网屏 | `2` / `0.6` / `0.85` / `45°` / `MULTIPLY` | 旋转调幅（AM）半调网点阵列 |
| 4 | `screenprint` | `PRINT_PRESS` | 丝网印刷质感 | `2` / `0.55` / `0.8` / `15°` / `NORMAL` | 双/多专色色调分离与网版边缘渗透 |
| 5 | `overprint` | `PRINT_PRESS` | 套印偏移 | `2.5` / `0.5` / `0.75` / `30°` / `MULTIPLY` | CMY/专色通道压印错位偏移模拟 |
| 6 | `colorSeparation` | `PRINT_PRESS` | 分色模拟与网点叠加 | `2` / `0.6` / `0.85` / `15°` / `NORMAL` | 四色玫瑰花结（Rosette）错角网屏分色 |
| 7 | `dither` | `DIGITAL_STYLIZE` | 抖动网点 | `1` / `0.5` / `0.9` / `0°` / `NORMAL` | Bayer 4×4 有序抖动与误差扩散抖动 |
| 8 | `pixelate` | `DIGITAL_STYLIZE` | 像素化网格 | `2` / `0.5` / `1.0` / `0°` / `NORMAL` | 网格均值采样像素马赛克 |
| 9 | `noise` | `DIGITAL_STYLIZE` | 可控种子噪点 | `1` / `0.5` / `0.4` / `0°` / `OVERLAY` | 可复现单色/彩色高频噪声 |
| 10 | `photocopy` | `PRINT_PRESS` | 复印机碳粉噪点 | `1.5` / `0.6` / `0.85` / `0°` / `NORMAL` | 高反差碳粉阈值、滚轴条纹与颗粒 |
| 11 | `etching` | `ENGRAVING` | 铜版蚀刻交叉排线 | `1.5` / `0.6` / `0.85` / `45°` / `MULTIPLY` | 亮度驱动的多向凹版交叉排线 |
| 12 | `lineHatch` | `ENGRAVING` | 线条排布调子 | `1.8` / `0.55` / `0.85` / `35°` / `MULTIPLY` | 平行/交叉变粗细阴影排线 |
| 13 | `dotDensity` | `SCREEN_HALFTONE` | 随机密度圆点网 | `1.5` / `0.6` / `0.85` / `0°` / `MULTIPLY` | 调频（FM）随机点描网点 |

---

## 6. 本地生成式探索引擎（Local Generative Exploration）

定义于 [`packages/node-graph/src/exploration.ts`](../packages/node-graph/src/exploration.ts)，**100% 本地离线计算、零云端模型调用**，同时支持 `PROCEDURAL` 生成器与 `NODE_GRAPH` 节点图：

1. **三种参数空间采样策略（`runLocalExplorationBatch`）**：
   - **`LATIN_HYPERCUBE`（默认，拉丁超立方采样）**：对每个参数维度均分 `count` 个区间并随机置换 + 区间内抖动，在少量样本下获得最高参数空间覆盖均匀度；
   - **`GRID`（网格笛卡尔采样）**：沿各参数区间均匀步进，适合系统对比两个核心变量；
   - **`RANDOM`（确定性种子随机采样）**：基于 `seedStart` 快速生成随机变体批次（程序接口上限 `256` 个，MCP 工具 `run_exploration_batch` 上限 `64` 个）。
2. **变异与融合（Mutation & Blending）**：
   - **`mutateExplorationVariation(variation, mutationStrength = 0.25, newSeed?)`**：围绕选中的满意变体，对数值与 RGBA 色彩参数施加受控幅度的确定性邻域微扰，适合“喜欢这一版，再微调出 6 个相近方案”；
   - **`interpolateExplorationVariations(a, b, t)`**：在两个候选变体 `a` 与 `b` 之间按 `t ∈ [0, 1]` 连续插值（数值线性插值、整数自动取整、颜色使用 **OKLab** 感知均匀空间插值）。
3. **一键落盘（`createVariationInsertionOps`）**：
   - 将选中变体以锁定种子（`lockSeed: true`）的 `PROCEDURAL` 或 `NODE_GRAPH` 节点直接插入当前画板，在 UI 中通过 **Exploration（探索画廊）** 弹窗或在 MCP 中通过 `run_exploration_batch({ ..., insertIndex: 2 })` 即可一步完成探索与入画。
