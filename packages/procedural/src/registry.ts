import type { GeneratorType } from '@vector/core-doc';
import type {
  BilingualText,
  GeneratorCatalogEntry,
  GeneratorCategory,
  GeneratorParamSchema,
  GeneratorPreset,
} from './types.js';

function numParam(
  key: string,
  zh: string,
  en: string,
  def: number,
  min: number,
  max: number,
  step = 1
): GeneratorParamSchema {
  return {
    key,
    label: { 'zh-CN': zh, 'en-US': en },
    type: 'number',
    default: def,
    min,
    max,
    step,
  };
}

function intParam(
  key: string,
  zh: string,
  en: string,
  def: number,
  min: number,
  max: number,
  step = 1
): GeneratorParamSchema {
  return {
    key,
    label: { 'zh-CN': zh, 'en-US': en },
    type: 'integer',
    default: def,
    min,
    max,
    step,
  };
}

function boolParam(
  key: string,
  zh: string,
  en: string,
  def: boolean
): GeneratorParamSchema {
  return {
    key,
    label: { 'zh-CN': zh, 'en-US': en },
    type: 'boolean',
    default: def,
  };
}

function selectParam(
  key: string,
  zh: string,
  en: string,
  def: string,
  options: Array<{ value: string; zh: string; en: string }>
): GeneratorParamSchema {
  return {
    key,
    label: { 'zh-CN': zh, 'en-US': en },
    type: 'select',
    default: def,
    options: options.map((o) => ({
      value: o.value,
      label: { 'zh-CN': o.zh, 'en-US': o.en },
    })),
  };
}

const SHAPE_KIND_PARAM = selectParam(
  'shapeKind',
  '基础图形',
  'Shape Kind',
  'ELLIPSE',
  [
    { value: 'RECTANGLE', zh: '矩形', en: 'Rectangle' },
    { value: 'ELLIPSE', zh: '椭圆/圆', en: 'Ellipse' },
    { value: 'POLYGON', zh: '多边形', en: 'Polygon' },
    { value: 'STAR', zh: '星形', en: 'Star' },
  ]
);

function entry(
  type: GeneratorType,
  category: GeneratorCategory,
  zhName: string,
  enName: string,
  zhDesc: string,
  enDesc: string,
  paramsSchema: GeneratorParamSchema[],
  presets: GeneratorPreset[]
): GeneratorCatalogEntry {
  return {
    type,
    category,
    labels: { 'zh-CN': zhName, 'en-US': enName },
    description: { 'zh-CN': zhDesc, 'en-US': enDesc },
    paramsSchema,
    presets,
  };
}

function preset(
  id: string,
  zh: string,
  en: string,
  params: Record<string, unknown>,
  seed = 1337
): GeneratorPreset {
  return {
    id,
    name: { 'zh-CN': zh, 'en-US': en },
    seed,
    params,
  };
}

export const GENERATOR_CATALOG: Record<GeneratorType, GeneratorCatalogEntry> = {
  // === 25 Geometry Generators ===
  linearArray: entry(
    'linearArray',
    'GEOMETRY',
    '线性阵列',
    'Linear Array',
    '沿指定方向生成渐进缩放与旋转的图形序列',
    'Generate a progressive linear sequence of scaled and rotated shapes',
    [
      intParam('count', '数量', 'Count', 12, 2, 120),
      SHAPE_KIND_PARAM,
      numParam('itemSize', '基础尺寸', 'Item Size', 36, 4, 240, 2),
      numParam('endScale', '末端缩放', 'End Scale', 0.45, 0.1, 4, 0.05),
      numParam('rotationStep', '步进旋转', 'Rotation Step', 12, -180, 180, 1),
      numParam('angle', '方向角度', 'Angle', 0, -180, 180, 1),
      numParam('jitter', '随机抖动', 'Jitter', 0, 0, 1, 0.05),
    ],
    [
      preset('linear-swiss', '瑞士渐进方块', 'Swiss Progressive', {
        count: 14,
        shapeKind: 'RECTANGLE',
        endScale: 0.35,
        rotationStep: 8,
        angle: 0,
      }),
      preset('linear-diagonal', '对角旋星', 'Diagonal Stars', {
        count: 10,
        shapeKind: 'STAR',
        endScale: 1.5,
        rotationStep: 18,
        angle: 35,
      }),
    ]
  ),

  gridArray: entry(
    'gridArray',
    'GEOMETRY',
    '网格阵列',
    'Grid Array',
    '基于噪声调制尺寸与旋转的二维规则或扰动网格',
    '2D grid with noise-modulated scale, rotation, and jitter',
    [
      intParam('cols', '列数', 'Columns', 8, 1, 48),
      intParam('rows', '行数', 'Rows', 8, 1, 48),
      SHAPE_KIND_PARAM,
      numParam('padding', '边距比例', 'Padding', 0.12, 0, 0.4, 0.02),
      numParam('fillRatio', '填充比例', 'Fill Ratio', 0.72, 0.1, 1.3, 0.05),
      numParam('noiseScale', '噪声尺度', 'Noise Scale', 0.35, 0.02, 4, 0.05),
      numParam('jitter', '位置抖动', 'Jitter', 0.1, 0, 1, 0.05),
    ],
    [
      preset('grid-dots', '波普圆点阵', 'Halftone Dots', {
        cols: 12,
        rows: 12,
        shapeKind: 'ELLIPSE',
        fillRatio: 0.85,
        jitter: 0,
      }),
      preset('grid-bauhaus', '包豪斯块阵', 'Bauhaus Blocks', {
        cols: 7,
        rows: 7,
        shapeKind: 'RECTANGLE',
        fillRatio: 0.75,
        jitter: 0.18,
      }),
    ]
  ),

  radialArray: entry(
    'radialArray',
    'GEOMETRY',
    '径向阵列',
    'Radial Array',
    '多层同心环绕中心的放射状图形排布',
    'Concentric multi-ring radial distribution around center',
    [
      intParam('count', '每环数量', 'Items Per Ring', 18, 3, 180),
      intParam('rings', '环数', 'Rings', 3, 1, 12),
      SHAPE_KIND_PARAM,
      numParam('innerRadiusRatio', '内径比例', 'Inner Radius', 0.16, 0.02, 0.8, 0.02),
      numParam('outerRadiusRatio', '外径比例', 'Outer Radius', 0.42, 0.1, 0.9, 0.02),
      numParam('twist', '层间扭转', 'Twist Angle', 18, -180, 180, 1),
    ],
    [
      preset('radial-sunburst', '日光放射', 'Sunburst', {
        count: 24,
        rings: 4,
        shapeKind: 'RECTANGLE',
        twist: 15,
      }),
    ]
  ),

  polarArray: entry(
    'polarArray',
    'GEOMETRY',
    '极坐标阵列',
    'Polar Array',
    '按极坐标辐条与螺距排布的扇形阵列',
    'Polar spoke-and-step distribution with spiral sweep',
    [
      intParam('spokes', '辐条数', 'Spokes', 12, 3, 72),
      intParam('steps', '径向步数', 'Radial Steps', 6, 1, 24),
      numParam('startAngle', '起始角', 'Start Angle', 0, -360, 360, 5),
      numParam('sweepAngle', '扫掠角', 'Sweep Angle', 360, 30, 360, 5),
      numParam('spiralOffset', '螺旋偏移', 'Spiral Offset', 0.25, -2, 2, 0.05),
    ],
    [
      preset('polar-fan', '极坐标旋涡', 'Polar Vortex', {
        spokes: 16,
        steps: 7,
        sweepAngle: 360,
        spiralOffset: 0.45,
      }),
    ]
  ),

  symmetryMirror: entry(
    'symmetryMirror',
    'GEOMETRY',
    '万花筒对称',
    'Symmetry Mirror',
    '二面体旋转与轴向镜像结合的对称图案',
    'Dihedral rotational and mirror symmetry motif',
    [
      intParam('folds', '对称折数', 'Folds', 8, 2, 24),
      intParam('layers', '层数', 'Layers', 4, 1, 10),
      boolParam('mirrorAxes', '启用镜像', 'Mirror Axes', true),
    ],
    [
      preset('sym-mandala', '八瓣曼陀罗', '8-Fold Mandala', {
        folds: 8,
        layers: 4,
        mirrorAxes: true,
      }),
    ]
  ),

  recursiveFractal: entry(
    'recursiveFractal',
    'GEOMETRY',
    '递归分形',
    'Recursive Fractal',
    '支持分形树、科赫雪花与谢尔宾斯基三角的递归几何',
    'Recursive fractal tree, Koch snowflake, and Sierpinski triangle',
    [
      selectParam('fractalKind', '分形类型', 'Fractal Type', 'tree', [
        { value: 'tree', zh: '分形树', en: 'Fractal Tree' },
        { value: 'koch', zh: '科赫雪花', en: 'Koch Snowflake' },
        { value: 'sierpinski', zh: '谢尔宾斯基三角', en: 'Sierpinski Triangle' },
      ]),
      intParam('depth', '递归深度', 'Depth', 6, 1, 8),
      numParam('branchAngle', '分支角', 'Branch Angle', 26, 5, 75, 1),
      numParam('lengthRatio', '缩放比', 'Length Ratio', 0.72, 0.4, 0.9, 0.02),
      numParam('asymmetry', '非对称度', 'Asymmetry', 0.15, 0, 1, 0.05),
    ],
    [
      preset('frac-tree', '有机分形树', 'Organic Tree', {
        fractalKind: 'tree',
        depth: 6,
        branchAngle: 24,
        asymmetry: 0.2,
      }),
      preset('frac-koch', '科赫晶体', 'Koch Crystal', {
        fractalKind: 'koch',
        depth: 3,
      }),
    ]
  ),

  spiral: entry(
    'spiral',
    'GEOMETRY',
    '螺旋线',
    'Spiral',
    '阿基米德、对数与费马多臂平滑贝塞尔螺旋',
    'Multi-arm Archimedean, logarithmic, and Fermat smooth spirals',
    [
      numParam('turns', '圈数', 'Turns', 6, 1, 24, 0.5),
      intParam('arms', '旋臂数', 'Arms', 2, 1, 8),
      intParam('pointsPerTurn', '每圈点数', 'Points/Turn', 24, 8, 64),
      selectParam('spiralType', '螺旋类型', 'Spiral Type', 'archimedean', [
        { value: 'archimedean', zh: '阿基米德螺线', en: 'Archimedean' },
        { value: 'logarithmic', zh: '对数螺线', en: 'Logarithmic' },
        { value: 'fermat', zh: '费马螺线', en: 'Fermat' },
      ]),
      numParam('strokeWeight', '线宽', 'Stroke Weight', 2.5, 0.5, 20, 0.5),
    ],
    [
      preset('spiral-dual', '双臂阿基米德', 'Dual Archimedean', {
        turns: 6,
        arms: 2,
        spiralType: 'archimedean',
      }),
    ]
  ),

  lissajous: entry(
    'lissajous',
    'GEOMETRY',
    '利萨如曲线',
    'Lissajous Curve',
    '多层谐波相位差的利萨如参数曲线',
    'Multi-layer harmonic Lissajous figures',
    [
      intParam('freqA', 'X 频率', 'Freq A', 3, 1, 15),
      intParam('freqB', 'Y 频率', 'Freq B', 4, 1, 15),
      numParam('delta', '相位差(°)', 'Phase Delta', 45, 0, 360, 5),
      intParam('layers', '叠加层数', 'Layers', 4, 1, 16),
      intParam('samples', '采样点数', 'Samples', 180, 48, 512),
      numParam('strokeWeight', '线宽', 'Stroke Weight', 2, 0.5, 16, 0.5),
    ],
    [
      preset('lissajous-3-4', '3:4 谐波网', '3:4 Harmonic', {
        freqA: 3,
        freqB: 4,
        delta: 45,
        layers: 5,
      }),
    ]
  ),

  superellipse: entry(
    'superellipse',
    'GEOMETRY',
    '超椭圆 / 方形圆',
    'Superellipse',
    '拉梅超椭圆曲线族，生成经典方形圆与星形曲率变化',
    'Lame superellipse family from concave stars to squircles',
    [
      numParam('exponent', '指数 n', 'Exponent', 2.6, 0.25, 12, 0.1),
      intParam('count', '层数', 'Count', 6, 1, 24),
      numParam('rotationStep', '步进旋转', 'Rotation Step', 6, -45, 45, 1),
      boolParam('filled', '填充颜色', 'Filled', false),
    ],
    [
      preset('super-squircle', '渐进方形圆', 'Nested Squircles', {
        exponent: 3.4,
        count: 8,
        rotationStep: 5,
      }),
    ]
  ),

  parametricCurve: entry(
    'parametricCurve',
    'GEOMETRY',
    '参数曲线',
    'Parametric Curve',
    '玫瑰线、内/外摆线与蝴蝶参数曲线',
    'Rose, hypotrochoid, epitrochoid, and butterfly parametric curves',
    [
      selectParam('curveKind', '曲线类型', 'Curve Type', 'rose', [
        { value: 'rose', zh: '玫瑰线', en: 'Rose' },
        { value: 'hypotrochoid', zh: '内旋轮线', en: 'Hypotrochoid' },
        { value: 'epitrochoid', zh: '外旋轮线', en: 'Epitrochoid' },
        { value: 'butterfly', zh: '蝴蝶曲线', en: 'Butterfly' },
      ]),
      intParam('petals', '花瓣/参数', 'Petals', 5, 2, 16),
      numParam('ratio', '半径比', 'Ratio', 0.36, 0.1, 0.9, 0.02),
      intParam('layers', '层数', 'Layers', 3, 1, 10),
      intParam('samples', '采样数', 'Samples', 180, 60, 480),
    ],
    [
      preset('param-rose', '五瓣玫瑰', '5-Petal Rose', {
        curveKind: 'rose',
        petals: 5,
        layers: 3,
      }),
    ]
  ),

  waveform: entry(
    'waveform',
    'GEOMETRY',
    '声波波形',
    'Waveform',
    '多层噪声调制包络波形线条',
    'Multi-line noise-modulated envelope waveforms',
    [
      intParam('lines', '线条数', 'Lines', 14, 1, 64),
      numParam('frequency', '频率', 'Frequency', 3.2, 0.2, 16, 0.2),
      numParam('amplitude', '振幅', 'Amplitude', 36, 2, 200, 2),
      numParam('noiseAmount', '噪声调制', 'Noise Amount', 0.45, 0, 2, 0.05),
      intParam('samples', '采样点', 'Samples', 80, 16, 240),
    ],
    [
      preset('wave-pulsar', '脉冲声波', 'Pulsar Waves', {
        lines: 18,
        frequency: 3.6,
        noiseAmount: 0.55,
      }),
    ]
  ),

  contourLines: entry(
    'contourLines',
    'GEOMETRY',
    '等高线 (Marching Squares)',
    'Contour Lines',
    '基于 Marching Squares 的标量场平滑等高线提取',
    'Marching Squares scalar-field contour line extraction',
    [
      intParam('levels', '等高层级', 'Levels', 10, 2, 32),
      intParam('resolution', '网格分辨率', 'Grid Resolution', 44, 16, 96),
      numParam('noiseScale', '场尺度', 'Field Scale', 2.4, 0.5, 8, 0.2),
      boolParam('smooth', '平滑曲线', 'Smooth Curves', true),
    ],
    [
      preset('contour-topo', '地形等高线', 'Topographic', {
        levels: 12,
        resolution: 48,
        noiseScale: 2.6,
        smooth: true,
      }),
    ]
  ),

  voronoi: entry(
    'voronoi',
    'GEOMETRY',
    '泰森多边形 (Voronoi)',
    'Voronoi Tessellation',
    '基于 d3-delaunay 与 Lloyd 松弛的细胞剖分',
    'Voronoi diagram via d3-delaunay with Lloyd relaxation',
    [
      intParam('sites', '站点数量', 'Sites', 28, 3, 2000),
      intParam('relaxations', 'Lloyd 松弛次数', 'Relaxations', 1, 0, 5),
      numParam('inset', '内缩间隙', 'Cell Inset', 0.06, 0, 0.45, 0.02),
      boolParam('filled', '填充单元', 'Filled Cells', true),
    ],
    [
      preset('voronoi-mosaic', '晶格马赛克', 'Crystal Mosaic', {
        sites: 36,
        relaxations: 2,
        inset: 0.08,
        filled: true,
      }),
    ]
  ),

  delaunay: entry(
    'delaunay',
    'GEOMETRY',
    '德劳内三角剖分',
    'Delaunay Triangulation',
    '基于 delaunator 的点集三角剖分网格',
    'Delaunay triangulation mesh via delaunator',
    [
      intParam('points', '采样点数', 'Points', 36, 4, 300),
      boolParam('includeCorners', '包含画布角点', 'Include Corners', true),
      boolParam('filled', '填充三角面', 'Filled Triangles', true),
    ],
    [
      preset('delaunay-poly', '低多边形三角网', 'Low-Poly Mesh', {
        points: 42,
        includeCorners: true,
        filled: true,
      }),
    ]
  ),

  moire: entry(
    'moire',
    'GEOMETRY',
    '莫尔干涉条纹',
    'Moire Interference',
    '错位同心圆或斜交光栅产生的光学莫尔干涉',
    'Optical Moire interference from offset rings or rotated gratings',
    [
      selectParam('pattern', '干涉模式', 'Pattern', 'rings', [
        { value: 'rings', zh: '同心环', en: 'Concentric Rings' },
        { value: 'lines', zh: '斜交光栅', en: 'Line Grating' },
      ]),
      intParam('count', '密度', 'Count', 18, 4, 80),
      numParam('offset', '偏移距离', 'Offset', 28, 0, 200, 2),
      numParam('angle', '光栅角度', 'Grating Angle', 14, -90, 90, 1),
      numParam('strokeWeight', '线宽', 'Stroke Weight', 1.4, 0.3, 10, 0.1),
    ],
    [
      preset('moire-rings', '双心干涉环', 'Dual Ring Moire', {
        pattern: 'rings',
        count: 22,
        offset: 32,
      }),
    ]
  ),

  geometricCutout: entry(
    'geometricCutout',
    'GEOMETRY',
    '几何镂空剪纸',
    'Geometric Cutout',
    '基于 evenodd 奇偶规则的多层嵌套正负形镂空',
    'Multi-layer nested evenodd cutout polygons',
    [
      intParam('layers', '层数', 'Layers', 5, 1, 16),
      intParam('outerSides', '外轮廓边数', 'Outer Sides', 4, 3, 12),
      intParam('innerSides', '内镂空边数', 'Inner Sides', 6, 3, 16),
    ],
    [
      preset('cutout-swiss', '瑞士负空间', 'Swiss Negative Space', {
        layers: 5,
        outerSides: 4,
        innerSides: 8,
      }),
    ]
  ),

  continuousFold: entry(
    'continuousFold',
    'GEOMETRY',
    '连续折纸带',
    'Continuous Fold',
    '具有明暗折面过渡的连续之字形折纸彩带',
    'Continuous zig-zag origami ribbon with shaded facets',
    [
      intParam('folds', '折段数', 'Folds', 8, 2, 32),
      numParam('amplitude', '起伏振幅', 'Amplitude', 64, 4, 240, 4),
      numParam('ribbonHeight', '带高', 'Ribbon Height', 180, 20, 480, 8),
    ],
    [
      preset('fold-origami', '折纸光影带', 'Origami Band', {
        folds: 10,
        amplitude: 56,
      }),
    ]
  ),

  accordionFold: entry(
    'accordionFold',
    'GEOMETRY',
    '手风琴百褶',
    'Accordion Fold',
    '立体交错百褶条纹与光影面片',
    'Alternating pleated accordion facets with light/shadow shading',
    [
      intParam('pleats', '褶皱数', 'Pleats', 12, 2, 48),
      numParam('depth', '折深', 'Depth', 20, 2, 120, 2),
      numParam('tilt', '倾斜高度', 'Tilt', 36, 0, 180, 2),
    ],
    [
      preset('accordion-classic', '经典百褶面', 'Classic Pleats', {
        pleats: 14,
        depth: 24,
        tilt: 40,
      }),
    ]
  ),

  shapeBlend: entry(
    'shapeBlend',
    'GEOMETRY',
    '形状混合过渡',
    'Shape Blend',
    '在两种几何轮廓间逐帧插值生成混合序列',
    'Interpolate intermediate contours between two distinct shapes',
    [
      intParam('steps', '过渡步数', 'Steps', 12, 2, 64),
      selectParam('startShape', '起始形状', 'Start Shape', 'circle', [
        { value: 'circle', zh: '圆形', en: 'Circle' },
        { value: 'square', zh: '方形', en: 'Square' },
        { value: 'triangle', zh: '三角形', en: 'Triangle' },
        { value: 'star', zh: '星形', en: 'Star' },
      ]),
      selectParam('endShape', '结束形状', 'End Shape', 'star', [
        { value: 'star', zh: '星形', en: 'Star' },
        { value: 'hexagon', zh: '六边形', en: 'Hexagon' },
        { value: 'square', zh: '方形', en: 'Square' },
        { value: 'circle', zh: '圆形', en: 'Circle' },
      ]),
      intParam('samples', '轮廓采样', 'Samples', 60, 16, 160),
    ],
    [
      preset('blend-circle-star', '圆转星形融合', 'Circle to Star', {
        steps: 14,
        startShape: 'circle',
        endShape: 'star',
      }),
    ]
  ),

  pathInterpolation: entry(
    'pathInterpolation',
    'GEOMETRY',
    '路径插值线',
    'Path Interpolation',
    '在两条谐波轮廓曲线之间生成渐变插值流线',
    'Interpolate smooth Bezier curves between two boundary profiles',
    [
      intParam('steps', '插值线数', 'Steps', 18, 2, 80),
      intParam('samples', '曲线采样', 'Samples', 48, 12, 160),
      numParam('waveA', '上边界频率', 'Top Wave Freq', 1.5, 0.2, 6, 0.1),
      numParam('waveB', '下边界频率', 'Bottom Wave Freq', 3.5, 0.2, 8, 0.1),
    ],
    [
      preset('path-interp-silk', '丝绸波浪线', 'Silk Ribbons', {
        steps: 22,
        waveA: 1.5,
        waveB: 3.2,
      }),
    ]
  ),

  shapeMorph: entry(
    'shapeMorph',
    'GEOMETRY',
    '有机形变序列',
    'Shape Morph',
    '沿水平轴向演化出具有噪声有机瓣叶的形变序列',
    'Organic harmonic-and-noise shape morphing sequence',
    [
      intParam('frames', '帧数', 'Frames', 8, 2, 32),
      numParam('organicNoise', '噪声扰动', 'Organic Noise', 0.35, 0, 1, 0.05),
      intParam('lobes', '瓣叶数', 'Lobes', 5, 2, 12),
    ],
    [
      preset('morph-bloom', '花瓣演化', 'Organic Bloom', {
        frames: 9,
        organicNoise: 0.35,
        lobes: 6,
      }),
    ]
  ),

  imageLumaGrid: entry(
    'imageLumaGrid',
    'GEOMETRY',
    '图像亮度网点阵列',
    'Image Luma Grid',
    '采样图像（或程序回退亮度场）映射为大小不一的矢量网点',
    'Sample image luminance (with procedural fallback) into halftone shapes',
    [
      intParam('cols', '列数', 'Columns', 18, 2, 64),
      intParam('rows', '行数', 'Rows', 18, 2, 64),
      SHAPE_KIND_PARAM,
      boolParam('invert', '反转亮度', 'Invert Luma', false),
      boolParam('monochrome', '单色灰度', 'Monochrome', false),
      numParam('minRatio', '最小比例', 'Min Ratio', 0.12, 0.02, 0.9, 0.02),
      numParam('maxRatio', '最大比例', 'Max Ratio', 0.92, 0.1, 1.2, 0.02),
    ],
    [
      preset('luma-halftone', '半调网点矩阵', 'Halftone Matrix', {
        cols: 20,
        rows: 20,
        shapeKind: 'ELLIPSE',
      }),
    ]
  ),

  imageColorDistribution: entry(
    'imageColorDistribution',
    'GEOMETRY',
    '图像色彩散点分布',
    'Image Color Distribution',
    '采样图像色彩与饱和度生成有机散落矢量色块',
    'Distribute color-sampled shapes sized by luminance and chroma',
    [
      intParam('count', '散点数量', 'Count', 140, 8, 600),
      numParam('minSize', '最小尺寸', 'Min Size', 6, 2, 100, 1),
      numParam('maxSize', '最大尺寸', 'Max Size', 28, 4, 200, 1),
      SHAPE_KIND_PARAM,
    ],
    [
      preset('imgcol-confetti', '色彩粒子雨', 'Chroma Confetti', {
        count: 160,
        minSize: 5,
        maxSize: 24,
      }),
    ]
  ),

  concentricRings: entry(
    'concentricRings',
    'GEOMETRY',
    '同心圆环',
    'Concentric Rings',
    '支持虚线与线宽渐变的同心圆环构造',
    'Concentric rings with progressive stroke weight and optional dashes',
    [
      intParam('rings', '环数', 'Rings', 12, 2, 60),
      numParam('minWeight', '最小线宽', 'Min Weight', 1.5, 0.5, 20, 0.5),
      numParam('maxWeight', '最大线宽', 'Max Weight', 8, 1, 40, 0.5),
      boolParam('dashed', '虚线环', 'Dashed', false),
      numParam('centerDrift', '中心漂移', 'Center Drift', 0, 0, 1, 0.05),
    ],
    [
      preset('rings-target', '光学同心环', 'Optical Rings', {
        rings: 14,
        dashed: true,
        centerDrift: 0.15,
      }),
    ]
  ),

  phyllotaxis: entry(
    'phyllotaxis',
    'GEOMETRY',
    '斐波那契叶序',
    'Phyllotaxis',
    '基于黄金角 137.508° 的植物螺旋叶序排列',
    'Golden-angle (137.508°) phyllotaxis spiral packing',
    [
      intParam('count', '元素数量', 'Count', 140, 10, 800),
      numParam('divergenceAngle', '发散角(°)', 'Divergence Angle', 137.507764, 90, 180, 0.1),
      numParam('minSize', '中心尺寸', 'Min Size', 4, 1, 50, 0.5),
      numParam('maxSize', '外围尺寸', 'Max Size', 18, 2, 100, 0.5),
      SHAPE_KIND_PARAM,
    ],
    [
      preset('phyllo-sunflower', '向日葵叶序', 'Sunflower Spiral', {
        count: 160,
        divergenceAngle: 137.507764,
        shapeKind: 'ELLIPSE',
      }),
    ]
  ),

  // === 10 Gradient Art Generators ===
  multiPointMesh: entry(
    'multiPointMesh',
    'GRADIENT',
    '多点网格渐变',
    'Multi-Point Mesh',
    '可扰动控制网格的多顶点 OKLab 自由网格渐变',
    'Multi-point perturbed OKLab freeform mesh gradient',
    [
      intParam('cols', '网格列数', 'Grid Columns', 4, 2, 10),
      intParam('rows', '网格行数', 'Grid Rows', 4, 2, 10),
      numParam('warp', '顶点扰动', 'Vertex Warp', 0.25, 0, 0.8, 0.05),
    ],
    [
      preset('mesh-aurora', '极光网格', 'Aurora Mesh', {
        cols: 4,
        rows: 4,
        warp: 0.3,
      }),
    ]
  ),

  freeformBlob: entry(
    'freeformBlob',
    'GRADIENT',
    '自由有机渐变团',
    'Freeform Blob',
    '带有自由多点插值的有机流体贝塞尔色团',
    'Organic cubic Bezier blobs with freeform multi-point gradients',
    [
      intParam('blobs', '色团数', 'Blobs', 4, 1, 12),
      intParam('lobes', '瓣数', 'Lobes', 6, 3, 14),
      numParam('irregularity', '不规则度', 'Irregularity', 0.35, 0.05, 0.8, 0.05),
    ],
    [
      preset('blob-pastel', '柔和流体斑', 'Soft Pastel Blobs', {
        blobs: 4,
        lobes: 6,
        irregularity: 0.35,
      }),
    ]
  ),

  fluidDomain: entry(
    'fluidDomain',
    'GRADIENT',
    '域扭曲流体渐变',
    'Fluid Domain',
    '基于 fBm 域扭曲算法的流动态矢量条带与光晕基底',
    'Domain-warped fBm fluid ribbons over freeform gradient backdrop',
    [
      intParam('streams', '流带数', 'Streams', 10, 3, 28),
      numParam('warpStrength', '扭曲强度', 'Warp Strength', 1.6, 0.2, 4, 0.1),
      intParam('steps', '流带采样', 'Steps', 36, 12, 80),
    ],
    [
      preset('fluid-silk', '域扭曲丝流', 'Silk Domain Warp', {
        streams: 12,
        warpStrength: 1.8,
      }),
    ]
  ),

  ribbonBand: entry(
    'ribbonBand',
    'GRADIENT',
    '渐变丝带',
    'Ribbon Band',
    '沿平滑曲线延展的多色停靠点渐变丝带',
    'Flowing gradient-filled ribbon bands with smooth thickness taper',
    [
      intParam('bands', '丝带数', 'Bands', 5, 1, 16),
      numParam('ribbonWidth', '丝带宽度', 'Ribbon Width', 64, 8, 240, 4),
      numParam('waves', '波浪周期', 'Waves', 1.6, 0.5, 5, 0.1),
    ],
    [
      preset('ribbon-wave', '波浪霓虹带', 'Neon Waves', {
        bands: 5,
        waves: 1.8,
      }),
    ]
  ),

  pathAlongGradient: entry(
    'pathAlongGradient',
    'GRADIENT',
    '沿路径渐变',
    'Path Along Gradient',
    '沿矢量样条主轴排布控制点的路径渐变条带',
    'ALONG_PATH freeform gradient mapped along a smooth spline',
    [
      intParam('controlPoints', '控制点数', 'Control Points', 6, 3, 14),
      numParam('strokeWidth', '路径宽幅', 'Ribbon Width', 64, 8, 200, 4),
    ],
    [
      preset('pathgrad-flow', '沿径彩虹流', 'Spline Gradient', {
        controlPoints: 6,
        strokeWidth: 72,
      }),
    ]
  ),

  multiLayerBlend: entry(
    'multiLayerBlend',
    'GRADIENT',
    '多层混合模式渐变',
    'Multi-Layer Blend',
    '叠加多种混合模式与径向渐变的复合光影层',
    'Layered radial gradients using SCREEN, OVERLAY, and SOFT_LIGHT blends',
    [
      intParam('layers', '叠加层数', 'Layers', 6, 2, 16),
    ],
    [
      preset('mlb-prism', '棱镜叠光', 'Prism Overlay', { layers: 7 }),
    ]
  ),

  facetedGradient: entry(
    'facetedGradient',
    'GRADIENT',
    '晶格分面渐变',
    'Faceted Gradient',
    '基于 delaunator 三角剖分的低多边形渐变晶体面片',
    'Delaunator triangulated low-poly faceted linear gradients',
    [
      intParam('cols', '网格列数', 'Columns', 8, 2, 28),
      intParam('rows', '网格行数', 'Rows', 8, 2, 28),
      numParam('jitter', '顶点抖动', 'Jitter', 0.45, 0, 0.9, 0.05),
    ],
    [
      preset('faceted-gem', '宝石切面', 'Gemstone Facets', {
        cols: 8,
        rows: 8,
        jitter: 0.45,
      }),
    ]
  ),

  warpedGradient: entry(
    'warpedGradient',
    'GRADIENT',
    '扭曲条纹渐变',
    'Warped Gradient',
    '受 2D Simplex 噪声变形的连续彩色渐变条纹',
    'Simplex-warped horizontal gradient strips',
    [
      intParam('strips', '条带数', 'Strips', 14, 3, 40),
      intParam('segments', '分段数', 'Segments', 24, 8, 64),
      numParam('warpAmp', '扭曲幅度', 'Warp Amplitude', 56, 0, 220, 4),
    ],
    [
      preset('warped-horizon', '地平线波动', 'Horizon Ripple', {
        strips: 16,
        segments: 28,
      }),
    ]
  ),

  chromaticJitter: entry(
    'chromaticJitter',
    'GRADIENT',
    '色散微振渐变',
    'Chromatic Jitter',
    '基于 OKLCH 色相偏移与滤色叠加的光学色散光斑',
    'OKLCH hue-shifted chromatic aberration glow shapes',
    [
      intParam('shapes', '光斑组数', 'Shape Groups', 8, 2, 24),
      numParam('spread', '色散偏移', 'Spread', 22, 2, 120, 2),
    ],
    [
      preset('chroma-prism', '光学色散', 'Optical Dispersion', {
        shapes: 8,
        spread: 24,
      }),
    ]
  ),

  contourGradient: entry(
    'contourGradient',
    'GRADIENT',
    '等高阶梯渐变',
    'Contour Gradient',
    '结合 Marching Squares 等高线与分层渐变填充的地形艺术',
    'Marching Squares elevation bands with stepped OKLab gradients',
    [
      intParam('levels', '等高阶数', 'Levels', 9, 3, 24),
      intParam('resolution', '采样网格', 'Resolution', 40, 16, 80),
      numParam('noiseScale', '场尺度', 'Field Scale', 2.2, 0.5, 6, 0.2),
    ],
    [
      preset('cgrad-island', '渐变群岛', 'Gradient Archipelago', {
        levels: 10,
        resolution: 42,
      }),
    ]
  ),

  // === Flow Field & Particle System ===
  flowField: entry(
    'flowField',
    'FLOW',
    '流场粒子系统',
    'Flow Field & Particles',
    '支持 Perlin/Simplex/Curl 噪声、吸引/排斥力场与路径/亮度引导的高性能流线系统',
    'High-speed particle flow field (Perlin/Simplex/Curl) outputting cubic Bezier streamlines',
    [
      selectParam('fieldType', '噪声场类型', 'Field Type', 'CURL', [
        { value: 'CURL', zh: '旋度场 (Curl)', en: 'Curl Noise' },
        { value: 'SIMPLEX', zh: 'Simplex 噪声', en: 'Simplex Noise' },
        { value: 'PERLIN', zh: 'Perlin 噪声', en: 'Perlin Noise' },
      ]),
      intParam('count', '粒子数量', 'Particle Count', 180, 1, 10000, 10),
      intParam('steps', '模拟步数', 'Steps', 48, 2, 300, 2),
      numParam('stepSize', '步长', 'Step Size', 6, 0.5, 32, 0.5),
      numParam('damping', '阻尼', 'Damping', 0.15, 0, 0.95, 0.05),
      numParam('noiseScale', '噪声频率', 'Noise Scale', 0.0045, 0.0005, 0.05, 0.0005),
      numParam('turbulence', '湍流扰动', 'Turbulence', 0.25, 0, 2, 0.05),
      numParam('densityVariation', '密度变化', 'Density Variation', 0.35, 0, 1, 0.05),
      numParam('strokeWeight', '线宽', 'Stroke Weight', 1.4, 0.2, 12, 0.2),
    ],
    [
      preset('flow-curl', '旋度流线', 'Curl Streamlines', {
        fieldType: 'CURL',
        count: 220,
        steps: 56,
        stepSize: 6,
        turbulence: 0.2,
      }),
      preset('flow-perlin', 'Perlin 风场', 'Perlin Wind', {
        fieldType: 'PERLIN',
        count: 200,
        steps: 48,
        stepSize: 7,
        damping: 0.2,
      }),
    ]
  ),

  particleSystem: entry(
    'particleSystem',
    'FLOW',
    '粒子轨迹系统',
    'Particle System',
    '与流场共享的高效粒子轨迹模拟与立方曲线拟合',
    'Particle trajectory simulation outputting smooth cubic streamlines',
    [
      selectParam('fieldType', '力场类型', 'Field Type', 'SIMPLEX', [
        { value: 'SIMPLEX', zh: 'Simplex 噪声', en: 'Simplex Noise' },
        { value: 'CURL', zh: '旋度场 (Curl)', en: 'Curl Noise' },
        { value: 'PERLIN', zh: 'Perlin 噪声', en: 'Perlin Noise' },
      ]),
      intParam('count', '粒子数', 'Particle Count', 160, 1, 10000, 10),
      intParam('steps', '步数', 'Steps', 42, 2, 300, 2),
      numParam('stepSize', '步长', 'Step Size', 6, 0.5, 32, 0.5),
      numParam('damping', '阻尼', 'Damping', 0.15, 0, 0.95, 0.05),
      numParam('turbulence', '湍流强度', 'Turbulence', 0.35, 0, 2, 0.05),
    ],
    [
      preset('particles-swirl', '星尘轨迹', 'Stardust Trails', {
        fieldType: 'CURL',
        count: 180,
        steps: 44,
        turbulence: 0.35,
      }),
    ]
  ),
};

export function getGeneratorCatalog(): GeneratorCatalogEntry[] {
  return Object.values(GENERATOR_CATALOG);
}

export function getGeneratorSpec(
  type: GeneratorType
): GeneratorCatalogEntry | undefined {
  return GENERATOR_CATALOG[type];
}

export function listGeneratorsByCategory(
  category: GeneratorCategory
): GeneratorCatalogEntry[] {
  return Object.values(GENERATOR_CATALOG).filter(
    (entryItem) => entryItem.category === category
  );
}

export function getGeneratorDefaultParams(
  type: GeneratorType
): Record<string, unknown> {
  const spec = GENERATOR_CATALOG[type];
  if (!spec) return {};
  const defaults: Record<string, unknown> = {};
  for (const p of spec.paramsSchema) {
    defaults[p.key] = p.default;
  }
  return defaults;
}

export function getGeneratorLabel(
  type: GeneratorType,
  locale: keyof BilingualText = 'en-US'
): string {
  return GENERATOR_CATALOG[type]?.labels[locale] ?? type;
}
