import type { VisualNodeGraph, VisualNodeGraphNode } from '@vector/core-doc';
import type {
  NodeCatalogEntry,
  NodeGraphTemplate,
  NodeSocketType,
} from './types.js';

export const SOCKET_TYPES: readonly NodeSocketType[] = [
  'NUMBER',
  'VEC2',
  'COLOR',
  'PATH',
  'SHAPE_LIST',
  'FIELD',
  'IMAGE',
  'STYLE',
  'NUMBER_CURVE',
  'BOOLEAN',
];

/**
 * Strict socket type compatibility check.
 * Exact matches are always valid. A single PATH widens safely to SHAPE_LIST.
 * All other distinct socket types are incompatible.
 */
export function areSocketTypesCompatible(
  fromType: NodeSocketType,
  toType: NodeSocketType
): boolean {
  if (fromType === toType) return true;
  if (fromType === 'PATH' && toType === 'SHAPE_LIST') return true;
  return false;
}

export const NODE_CATALOG: Record<string, NodeCatalogEntry> = {
  // ==================== INPUTS ====================
  Number: {
    op: 'Number',
    category: 'INPUTS',
    labels: { 'zh-CN': '数值', 'en-US': 'Number' },
    description: {
      'zh-CN': '输出可控标量数值，支持暴露为外部参数',
      'en-US': 'Outputs a scalar number, optionally exposed as an external parameter',
    },
    inputs: [
      {
        port: 'value',
        type: 'NUMBER',
        label: { 'zh-CN': '数值', 'en-US': 'Value' },
        defaultValue: 1,
      },
    ],
    outputs: [
      {
        port: 'value',
        type: 'NUMBER',
        label: { 'zh-CN': '数值', 'en-US': 'Value' },
      },
    ],
    defaultInputs: { value: 1, name: 'value', min: 0, max: 100, step: 1 },
  },

  Vec2: {
    op: 'Vec2',
    category: 'INPUTS',
    labels: { 'zh-CN': '二维向量', 'en-US': 'Vec2' },
    description: {
      'zh-CN': '输出二维坐标或偏移向量',
      'en-US': 'Outputs a 2D vector (x, y)',
    },
    inputs: [
      {
        port: 'x',
        type: 'NUMBER',
        label: { 'zh-CN': 'X', 'en-US': 'X' },
        defaultValue: 0,
      },
      {
        port: 'y',
        type: 'NUMBER',
        label: { 'zh-CN': 'Y', 'en-US': 'Y' },
        defaultValue: 0,
      },
    ],
    outputs: [
      {
        port: 'vec',
        type: 'VEC2',
        label: { 'zh-CN': '向量', 'en-US': 'Vec2' },
      },
    ],
    defaultInputs: { x: 0, y: 0 },
  },

  Color: {
    op: 'Color',
    category: 'INPUTS',
    labels: { 'zh-CN': '颜色', 'en-US': 'Color' },
    description: {
      'zh-CN': '输出 RGBA 颜色值',
      'en-US': 'Outputs a normalized RGBA color',
    },
    inputs: [],
    outputs: [
      {
        port: 'color',
        type: 'COLOR',
        label: { 'zh-CN': '颜色', 'en-US': 'Color' },
      },
    ],
    defaultInputs: {
      color: { r: 0.18, g: 0.45, b: 0.96, a: 1 },
    },
  },

  Seed: {
    op: 'Seed',
    category: 'INPUTS',
    labels: { 'zh-CN': '随机种子', 'en-US': 'Seed' },
    description: {
      'zh-CN': '提供确定性随机种子整数',
      'en-US': 'Provides a deterministic integer seed',
    },
    inputs: [],
    outputs: [
      {
        port: 'seed',
        type: 'NUMBER',
        label: { 'zh-CN': '种子', 'en-US': 'Seed' },
      },
    ],
    defaultInputs: { value: 1337, offset: 0, useGraphSeed: true },
  },

  CurveRamp: {
    op: 'CurveRamp',
    category: 'INPUTS',
    labels: { 'zh-CN': '曲线斜坡', 'en-US': 'Curve Ramp' },
    description: {
      'zh-CN': '定义并采样 0..1 映射曲线',
      'en-US': 'Defines and samples a 0..1 curve ramp',
    },
    inputs: [
      {
        port: 't',
        type: 'NUMBER',
        label: { 'zh-CN': '采样位置', 'en-US': 'T' },
        defaultValue: 0.5,
        min: 0,
        max: 1,
      },
    ],
    outputs: [
      {
        port: 'curve',
        type: 'NUMBER_CURVE',
        label: { 'zh-CN': '曲线', 'en-US': 'Curve' },
      },
      {
        port: 'value',
        type: 'NUMBER',
        label: { 'zh-CN': '采样值', 'en-US': 'Sampled Value' },
      },
    ],
    defaultInputs: {
      t: 0.5,
      mode: 'SMOOTH',
      points: [
        { x: 0, y: 0 },
        { x: 0.5, y: 0.65 },
        { x: 1, y: 1 },
      ],
    },
  },

  ImageInput: {
    op: 'ImageInput',
    category: 'INPUTS',
    labels: { 'zh-CN': '图像输入', 'en-US': 'Image Input' },
    description: {
      'zh-CN': '引用文档图像资源或采样缓冲区',
      'en-US': 'Provides an image sampler from document assets or procedural buffer',
    },
    inputs: [],
    outputs: [
      {
        port: 'image',
        type: 'IMAGE',
        label: { 'zh-CN': '图像', 'en-US': 'Image' },
      },
    ],
    defaultInputs: { assetId: '', width: 64, height: 64 },
  },

  DocLayerRef: {
    op: 'DocLayerRef',
    category: 'INPUTS',
    labels: { 'zh-CN': '文档图层引用', 'en-US': 'Document Layer Ref' },
    description: {
      'zh-CN': '非破坏性引用当前文档中的已有图层节点',
      'en-US': 'References an existing layer node from the current document',
    },
    inputs: [],
    outputs: [
      {
        port: 'shapes',
        type: 'SHAPE_LIST',
        label: { 'zh-CN': '图形列表', 'en-US': 'Shapes' },
      },
      {
        port: 'path',
        type: 'PATH',
        label: { 'zh-CN': '路径', 'en-US': 'Path' },
      },
    ],
    defaultInputs: { targetNodeId: '' },
  },

  TimeIndex: {
    op: 'TimeIndex',
    category: 'INPUTS',
    labels: { 'zh-CN': '时间/索引', 'en-US': 'Time / Index' },
    description: {
      'zh-CN': '输出当前帧时间或循环索引参数',
      'en-US': 'Outputs the current evaluation time or iteration index',
    },
    inputs: [],
    outputs: [
      {
        port: 'time',
        type: 'NUMBER',
        label: { 'zh-CN': '时间', 'en-US': 'Time' },
      },
    ],
    defaultInputs: { value: 0 },
  },

  // ==================== MATH / LOGIC ====================
  MathOp: {
    op: 'MathOp',
    category: 'MATH_LOGIC',
    labels: { 'zh-CN': '数学运算', 'en-US': 'Math Op' },
    description: {
      'zh-CN': '执行标量加减乘除、幂、取模与插值运算',
      'en-US': 'Performs scalar arithmetic, power, modulo, min/max, clamp, and lerp',
    },
    inputs: [
      { port: 'a', type: 'NUMBER', label: { 'zh-CN': 'A', 'en-US': 'A' }, defaultValue: 0 },
      { port: 'b', type: 'NUMBER', label: { 'zh-CN': 'B', 'en-US': 'B' }, defaultValue: 1 },
      { port: 'c', type: 'NUMBER', label: { 'zh-CN': 'C', 'en-US': 'C' }, defaultValue: 0.5 },
    ],
    outputs: [
      { port: 'result', type: 'NUMBER', label: { 'zh-CN': '结果', 'en-US': 'Result' } },
    ],
    defaultInputs: { operator: 'ADD', a: 0, b: 1, c: 0.5 },
  },

  Trigonometry: {
    op: 'Trigonometry',
    category: 'MATH_LOGIC',
    labels: { 'zh-CN': '三角函数', 'en-US': 'Trigonometry' },
    description: {
      'zh-CN': '计算正弦、余弦、正切及反三角函数（角度/弧度可选）',
      'en-US': 'Computes sin, cos, tan, asin, acos, atan, atan2',
    },
    inputs: [
      { port: 'x', type: 'NUMBER', label: { 'zh-CN': '输入', 'en-US': 'X' }, defaultValue: 0 },
      { port: 'y', type: 'NUMBER', label: { 'zh-CN': 'Y', 'en-US': 'Y' }, defaultValue: 1 },
    ],
    outputs: [
      { port: 'value', type: 'NUMBER', label: { 'zh-CN': '结果', 'en-US': 'Value' } },
    ],
    defaultInputs: { fn: 'SIN', x: 0, y: 1, degrees: false },
  },

  MapRange: {
    op: 'MapRange',
    category: 'MATH_LOGIC',
    labels: { 'zh-CN': '区间映射', 'en-US': 'Map Range' },
    description: {
      'zh-CN': '将输入值从源区间线性映射到目标区间',
      'en-US': 'Remaps a number from [fromMin, fromMax] to [toMin, toMax]',
    },
    inputs: [
      { port: 'value', type: 'NUMBER', label: { 'zh-CN': '输入值', 'en-US': 'Value' }, defaultValue: 0.5 },
      { port: 'fromMin', type: 'NUMBER', label: { 'zh-CN': '源最小', 'en-US': 'From Min' }, defaultValue: 0 },
      { port: 'fromMax', type: 'NUMBER', label: { 'zh-CN': '源最大', 'en-US': 'From Max' }, defaultValue: 1 },
      { port: 'toMin', type: 'NUMBER', label: { 'zh-CN': '目标最小', 'en-US': 'To Min' }, defaultValue: 0 },
      { port: 'toMax', type: 'NUMBER', label: { 'zh-CN': '目标最大', 'en-US': 'To Max' }, defaultValue: 100 },
    ],
    outputs: [
      { port: 'value', type: 'NUMBER', label: { 'zh-CN': '结果', 'en-US': 'Value' } },
    ],
    defaultInputs: { value: 0.5, fromMin: 0, fromMax: 1, toMin: 0, toMax: 100, clamp: true },
  },

  Noise1D: {
    op: 'Noise1D',
    category: 'MATH_LOGIC',
    labels: { 'zh-CN': '一维噪点', 'en-US': 'Noise 1D' },
    description: {
      'zh-CN': '基于确定性种子的 1D 平滑噪点',
      'en-US': 'Deterministic 1D Simplex noise value in [-1, 1] or [0, 1]',
    },
    inputs: [
      { port: 'x', type: 'NUMBER', label: { 'zh-CN': '位置', 'en-US': 'X' }, defaultValue: 0 },
      { port: 'seed', type: 'NUMBER', label: { 'zh-CN': '种子', 'en-US': 'Seed' }, defaultValue: 1337 },
      { port: 'scale', type: 'NUMBER', label: { 'zh-CN': '缩放', 'en-US': 'Scale' }, defaultValue: 1 },
    ],
    outputs: [
      { port: 'value', type: 'NUMBER', label: { 'zh-CN': '噪点值', 'en-US': 'Value' } },
    ],
    defaultInputs: { x: 0, seed: 1337, scale: 1, normalized: true },
  },

  Noise2D: {
    op: 'Noise2D',
    category: 'MATH_LOGIC',
    labels: { 'zh-CN': '二维噪点/场', 'en-US': 'Noise 2D' },
    description: {
      'zh-CN': '生成 2D Simplex / Perlin / Curl 噪点值与标量矢量场',
      'en-US': 'Samples 2D Simplex/Perlin/Curl noise and outputs a reusable 2D field',
    },
    inputs: [
      { port: 'pos', type: 'VEC2', label: { 'zh-CN': '坐标', 'en-US': 'Position' }, defaultValue: { x: 0.5, y: 0.5 } },
      { port: 'seed', type: 'NUMBER', label: { 'zh-CN': '种子', 'en-US': 'Seed' }, defaultValue: 1337 },
      { port: 'scale', type: 'NUMBER', label: { 'zh-CN': '频率缩放', 'en-US': 'Scale' }, defaultValue: 0.008 },
      { port: 'octaves', type: 'NUMBER', label: { 'zh-CN': '倍频', 'en-US': 'Octaves' }, defaultValue: 3 },
    ],
    outputs: [
      { port: 'value', type: 'NUMBER', label: { 'zh-CN': '噪点值', 'en-US': 'Value' } },
      { port: 'field', type: 'FIELD', label: { 'zh-CN': '矢量场', 'en-US': 'Field' } },
    ],
    defaultInputs: {
      kind: 'CURL',
      pos: { x: 0.5, y: 0.5 },
      seed: 1337,
      scale: 0.008,
      octaves: 3,
      normalized: true,
    },
  },

  RandomRange: {
    op: 'RandomRange',
    category: 'MATH_LOGIC',
    labels: { 'zh-CN': '范围随机', 'en-US': 'Random Range' },
    description: {
      'zh-CN': '根据种子在 [min, max] 间生成确定性随机数',
      'en-US': 'Generates a deterministic random number between min and max from seed',
    },
    inputs: [
      { port: 'seed', type: 'NUMBER', label: { 'zh-CN': '种子', 'en-US': 'Seed' }, defaultValue: 1337 },
      { port: 'min', type: 'NUMBER', label: { 'zh-CN': '最小值', 'en-US': 'Min' }, defaultValue: 0 },
      { port: 'max', type: 'NUMBER', label: { 'zh-CN': '最大值', 'en-US': 'Max' }, defaultValue: 1 },
    ],
    outputs: [
      { port: 'value', type: 'NUMBER', label: { 'zh-CN': '随机值', 'en-US': 'Value' } },
    ],
    defaultInputs: { seed: 1337, salt: 0, min: 0, max: 1, integer: false },
  },

  Switch: {
    op: 'Switch',
    category: 'MATH_LOGIC',
    labels: { 'zh-CN': '条件开关', 'en-US': 'Switch' },
    description: {
      'zh-CN': '根据布尔条件在两个同类型分支之间切换',
      'en-US': 'Selects between whenTrue and whenFalse based on boolean condition',
    },
    inputs: [
      { port: 'condition', type: 'BOOLEAN', label: { 'zh-CN': '条件', 'en-US': 'Condition' }, defaultValue: true },
      { port: 'whenTrue', type: 'NUMBER', label: { 'zh-CN': '为真时', 'en-US': 'When True' }, defaultValue: 1 },
      { port: 'whenFalse', type: 'NUMBER', label: { 'zh-CN': '为假时', 'en-US': 'When False' }, defaultValue: 0 },
    ],
    outputs: [
      { port: 'value', type: 'NUMBER', label: { 'zh-CN': '输出', 'en-US': 'Value' } },
    ],
    defaultInputs: { condition: true, whenTrue: 1, whenFalse: 0, valueType: 'NUMBER' },
  },

  CombineVec2: {
    op: 'CombineVec2',
    category: 'MATH_LOGIC',
    labels: { 'zh-CN': '合成向量', 'en-US': 'Combine Vec2' },
    description: {
      'zh-CN': '将 X、Y 两个数值合成为二维向量',
      'en-US': 'Combines X and Y scalar inputs into a Vec2',
    },
    inputs: [
      { port: 'x', type: 'NUMBER', label: { 'zh-CN': 'X', 'en-US': 'X' }, defaultValue: 0 },
      { port: 'y', type: 'NUMBER', label: { 'zh-CN': 'Y', 'en-US': 'Y' }, defaultValue: 0 },
    ],
    outputs: [
      { port: 'vec', type: 'VEC2', label: { 'zh-CN': '向量', 'en-US': 'Vec2' } },
    ],
    defaultInputs: { x: 0, y: 0 },
  },

  // ==================== GEOMETRY ====================
  PrimitiveShape: {
    op: 'PrimitiveShape',
    category: 'GEOMETRY',
    labels: { 'zh-CN': '基础图形', 'en-US': 'Primitive Shape' },
    description: {
      'zh-CN': '生成矩形、椭圆、多边形、星形、线段或圆弧路径',
      'en-US': 'Creates a vector primitive (RECTANGLE, ELLIPSE, POLYGON, STAR, LINE, ARC)',
    },
    inputs: [
      { port: 'width', type: 'NUMBER', label: { 'zh-CN': '宽度', 'en-US': 'Width' }, defaultValue: 80 },
      { port: 'height', type: 'NUMBER', label: { 'zh-CN': '高度', 'en-US': 'Height' }, defaultValue: 80 },
      { port: 'center', type: 'VEC2', label: { 'zh-CN': '中心', 'en-US': 'Center' }, defaultValue: { x: 0, y: 0 } },
      { port: 'pointCount', type: 'NUMBER', label: { 'zh-CN': '边/角数', 'en-US': 'Point Count' }, defaultValue: 5 },
      { port: 'innerRadius', type: 'NUMBER', label: { 'zh-CN': '内半径比', 'en-US': 'Inner Radius' }, defaultValue: 0.45 },
    ],
    outputs: [
      { port: 'path', type: 'PATH', label: { 'zh-CN': '路径', 'en-US': 'Path' } },
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '图形列表', 'en-US': 'Shapes' } },
    ],
    defaultInputs: {
      shapeKind: 'RECTANGLE',
      width: 80,
      height: 80,
      center: { x: 0, y: 0 },
      pointCount: 5,
      innerRadius: 0.45,
      cornerRadius: 0,
    },
  },

  Transform: {
    op: 'Transform',
    category: 'GEOMETRY',
    labels: { 'zh-CN': '空间变换', 'en-US': 'Transform' },
    description: {
      'zh-CN': '对路径或图形列表应用平移、旋转、缩放与错切矩阵',
      'en-US': 'Applies translate, rotate, scale, and skew transforms to geometry',
    },
    inputs: [
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '输入图形', 'en-US': 'Shapes' } },
      { port: 'translate', type: 'VEC2', label: { 'zh-CN': '平移', 'en-US': 'Translate' }, defaultValue: { x: 0, y: 0 } },
      { port: 'rotateDeg', type: 'NUMBER', label: { 'zh-CN': '旋转(°)', 'en-US': 'Rotate (deg)' }, defaultValue: 0 },
      { port: 'scale', type: 'VEC2', label: { 'zh-CN': '缩放', 'en-US': 'Scale' }, defaultValue: { x: 1, y: 1 } },
    ],
    outputs: [
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '输出图形', 'en-US': 'Shapes' } },
    ],
    defaultInputs: {
      translate: { x: 0, y: 0 },
      rotateDeg: 0,
      scale: { x: 1, y: 1 },
      skewDeg: 0,
    },
  },

  RepeatLinear: {
    op: 'RepeatLinear',
    category: 'GEOMETRY',
    labels: { 'zh-CN': '线性阵列', 'en-US': 'Repeat Linear' },
    description: {
      'zh-CN': '沿步进偏移、递进旋转与递进缩放重复图形',
      'en-US': 'Repeats shapes linearly with incremental offset, rotation, and scale',
    },
    inputs: [
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '输入图形', 'en-US': 'Shapes' } },
      { port: 'count', type: 'NUMBER', label: { 'zh-CN': '数量', 'en-US': 'Count' }, defaultValue: 8 },
      { port: 'offset', type: 'VEC2', label: { 'zh-CN': '步进偏移', 'en-US': 'Step Offset' }, defaultValue: { x: 40, y: 0 } },
      { port: 'stepRotateDeg', type: 'NUMBER', label: { 'zh-CN': '步进旋转', 'en-US': 'Step Rotate' }, defaultValue: 0 },
      { port: 'stepScale', type: 'NUMBER', label: { 'zh-CN': '步进缩放', 'en-US': 'Step Scale' }, defaultValue: 1 },
    ],
    outputs: [
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '图形列表', 'en-US': 'Shapes' } },
    ],
    defaultInputs: {
      count: 8,
      offset: { x: 40, y: 0 },
      stepRotateDeg: 0,
      stepScale: 1,
    },
  },

  RepeatRadial: {
    op: 'RepeatRadial',
    category: 'GEOMETRY',
    labels: { 'zh-CN': '放射阵列', 'en-US': 'Repeat Radial' },
    description: {
      'zh-CN': '围绕中心点按半径与角度范围环形排布图形',
      'en-US': 'Arranges copies of shapes around a circular arc',
    },
    inputs: [
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '输入图形', 'en-US': 'Shapes' } },
      { port: 'count', type: 'NUMBER', label: { 'zh-CN': '数量', 'en-US': 'Count' }, defaultValue: 12 },
      { port: 'radius', type: 'NUMBER', label: { 'zh-CN': '半径', 'en-US': 'Radius' }, defaultValue: 120 },
      { port: 'center', type: 'VEC2', label: { 'zh-CN': '中心', 'en-US': 'Center' }, defaultValue: { x: 200, y: 200 } },
      { port: 'startAngleDeg', type: 'NUMBER', label: { 'zh-CN': '起始角度', 'en-US': 'Start Angle' }, defaultValue: 0 },
      { port: 'sweepAngleDeg', type: 'NUMBER', label: { 'zh-CN': '扫描角度', 'en-US': 'Sweep Angle' }, defaultValue: 360 },
      { port: 'alignToTangent', type: 'BOOLEAN', label: { 'zh-CN': '切线对齐', 'en-US': 'Align Tangent' }, defaultValue: true },
    ],
    outputs: [
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '图形列表', 'en-US': 'Shapes' } },
    ],
    defaultInputs: {
      count: 12,
      radius: 120,
      center: { x: 200, y: 200 },
      startAngleDeg: 0,
      sweepAngleDeg: 360,
      alignToTangent: true,
    },
  },

  RepeatGrid: {
    op: 'RepeatGrid',
    category: 'GEOMETRY',
    labels: { 'zh-CN': '网格阵列', 'en-US': 'Repeat Grid' },
    description: {
      'zh-CN': '按行列间距与可选噪点抖动在二维网格中重复图形',
      'en-US': 'Repeats shapes across a 2D grid with optional jitter and seed',
    },
    inputs: [
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '输入图形', 'en-US': 'Shapes' } },
      { port: 'cols', type: 'NUMBER', label: { 'zh-CN': '列数', 'en-US': 'Columns' }, defaultValue: 5 },
      { port: 'rows', type: 'NUMBER', label: { 'zh-CN': '行数', 'en-US': 'Rows' }, defaultValue: 5 },
      { port: 'spacingX', type: 'NUMBER', label: { 'zh-CN': '水平间距', 'en-US': 'Spacing X' }, defaultValue: 64 },
      { port: 'spacingY', type: 'NUMBER', label: { 'zh-CN': '垂直间距', 'en-US': 'Spacing Y' }, defaultValue: 64 },
      { port: 'jitter', type: 'NUMBER', label: { 'zh-CN': '抖动幅度', 'en-US': 'Jitter' }, defaultValue: 0 },
      { port: 'seed', type: 'NUMBER', label: { 'zh-CN': '种子', 'en-US': 'Seed' }, defaultValue: 1337 },
    ],
    outputs: [
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '图形列表', 'en-US': 'Shapes' } },
    ],
    defaultInputs: {
      cols: 5,
      rows: 5,
      spacingX: 64,
      spacingY: 64,
      origin: { x: 48, y: 48 },
      jitter: 0,
      seed: 1337,
    },
  },

  BooleanOp: {
    op: 'BooleanOp',
    category: 'GEOMETRY',
    labels: { 'zh-CN': '布尔运算', 'en-US': 'Boolean Op' },
    description: {
      'zh-CN': '基于 PathKit 对两组路径执行并集/差集/交集/异或/分割',
      'en-US': 'Performs exact PathKit boolean operation (UNION, SUBTRACT, INTERSECT, EXCLUDE, DIVIDE)',
    },
    inputs: [
      { port: 'a', type: 'SHAPE_LIST', label: { 'zh-CN': '图形 A', 'en-US': 'A' } },
      { port: 'b', type: 'SHAPE_LIST', label: { 'zh-CN': '图形 B', 'en-US': 'B' } },
    ],
    outputs: [
      { port: 'path', type: 'PATH', label: { 'zh-CN': '主路径', 'en-US': 'Path' } },
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '图形列表', 'en-US': 'Shapes' } },
    ],
    defaultInputs: { operation: 'UNION' },
  },

  PathOffset: {
    op: 'PathOffset',
    category: 'GEOMETRY',
    labels: { 'zh-CN': '路径偏移', 'en-US': 'Path Offset' },
    description: {
      'zh-CN': '向内收缩或向外扩张矢量路径边界',
      'en-US': 'Offsets a vector path inward or outward',
    },
    inputs: [
      { port: 'path', type: 'PATH', label: { 'zh-CN': '路径', 'en-US': 'Path' } },
      { port: 'delta', type: 'NUMBER', label: { 'zh-CN': '偏移量', 'en-US': 'Delta' }, defaultValue: 8 },
    ],
    outputs: [
      { port: 'path', type: 'PATH', label: { 'zh-CN': '路径', 'en-US': 'Path' } },
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '图形列表', 'en-US': 'Shapes' } },
    ],
    defaultInputs: { delta: 8, join: 'round', miterLimit: 4 },
  },

  PathSample: {
    op: 'PathSample',
    category: 'GEOMETRY',
    labels: { 'zh-CN': '沿路径分布', 'en-US': 'Path Sample' },
    description: {
      'zh-CN': '沿引导路径弧长均匀分布图形并可选对齐切线',
      'en-US': 'Distributes shapes evenly along a guide path',
    },
    inputs: [
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '元素图形', 'en-US': 'Shapes' } },
      { port: 'guide', type: 'PATH', label: { 'zh-CN': '引导路径', 'en-US': 'Guide Path' } },
      { port: 'count', type: 'NUMBER', label: { 'zh-CN': '采样数', 'en-US': 'Count' }, defaultValue: 12 },
      { port: 'alignRotation', type: 'BOOLEAN', label: { 'zh-CN': '对齐切线', 'en-US': 'Align Rotation' }, defaultValue: true },
    ],
    outputs: [
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '图形列表', 'en-US': 'Shapes' } },
    ],
    defaultInputs: { count: 12, alignRotation: true },
  },

  FlowStreamlines: {
    op: 'FlowStreamlines',
    category: 'GEOMETRY',
    labels: { 'zh-CN': '流场流线', 'en-US': 'Flow Streamlines' },
    description: {
      'zh-CN': '在二维矢量场中追踪粒子轨迹并拟合三次贝塞尔流线',
      'en-US': 'Integrates streamlines through a 2D Field into cubic Bezier vector paths',
    },
    inputs: [
      { port: 'field', type: 'FIELD', label: { 'zh-CN': '矢量场', 'en-US': 'Field' } },
      { port: 'count', type: 'NUMBER', label: { 'zh-CN': '流线数', 'en-US': 'Count' }, defaultValue: 64 },
      { port: 'steps', type: 'NUMBER', label: { 'zh-CN': '步数', 'en-US': 'Steps' }, defaultValue: 28 },
      { port: 'stepSize', type: 'NUMBER', label: { 'zh-CN': '步长', 'en-US': 'Step Size' }, defaultValue: 6 },
      { port: 'seed', type: 'NUMBER', label: { 'zh-CN': '种子', 'en-US': 'Seed' }, defaultValue: 1337 },
      { port: 'strokeColor', type: 'COLOR', label: { 'zh-CN': '描边颜色', 'en-US': 'Stroke Color' } },
    ],
    outputs: [
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '流线图形', 'en-US': 'Streamlines' } },
    ],
    defaultInputs: {
      count: 64,
      steps: 28,
      stepSize: 6,
      width: 400,
      height: 400,
      seed: 1337,
      strokeWidth: 1.5,
    },
  },

  Voronoi: {
    op: 'Voronoi',
    category: 'GEOMETRY',
    labels: { 'zh-CN': '泰森多边形', 'en-US': 'Voronoi' },
    description: {
      'zh-CN': '生成支持 Lloyd 松弛与内缩的 Voronoi 晶格图形',
      'en-US': 'Generates relaxed Voronoi cellular mosaic paths',
    },
    inputs: [
      { port: 'sites', type: 'NUMBER', label: { 'zh-CN': '点数', 'en-US': 'Sites' }, defaultValue: 24 },
      { port: 'relaxations', type: 'NUMBER', label: { 'zh-CN': '松弛迭代', 'en-US': 'Relaxations' }, defaultValue: 1 },
      { port: 'inset', type: 'NUMBER', label: { 'zh-CN': '内缩比例', 'en-US': 'Inset' }, defaultValue: 0.06 },
      { port: 'seed', type: 'NUMBER', label: { 'zh-CN': '种子', 'en-US': 'Seed' }, defaultValue: 1337 },
      { port: 'filled', type: 'BOOLEAN', label: { 'zh-CN': '填充', 'en-US': 'Filled' }, defaultValue: true },
    ],
    outputs: [
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '晶格列表', 'en-US': 'Cells' } },
    ],
    defaultInputs: {
      sites: 24,
      relaxations: 1,
      inset: 0.06,
      width: 400,
      height: 400,
      seed: 1337,
      filled: true,
    },
  },

  Lissajous: {
    op: 'Lissajous',
    category: 'GEOMETRY',
    labels: { 'zh-CN': '利萨如曲线', 'en-US': 'Lissajous' },
    description: {
      'zh-CN': '生成参数化利萨如谐振曲线',
      'en-US': 'Generates parametric Lissajous harmonic vector curves',
    },
    inputs: [
      { port: 'freqX', type: 'NUMBER', label: { 'zh-CN': 'X 频率', 'en-US': 'Freq X' }, defaultValue: 3 },
      { port: 'freqY', type: 'NUMBER', label: { 'zh-CN': 'Y 频率', 'en-US': 'Freq Y' }, defaultValue: 4 },
      { port: 'phase', type: 'NUMBER', label: { 'zh-CN': '相位', 'en-US': 'Phase' }, defaultValue: 1.57 },
      { port: 'samples', type: 'NUMBER', label: { 'zh-CN': '采样点数', 'en-US': 'Samples' }, defaultValue: 240 },
      { port: 'seed', type: 'NUMBER', label: { 'zh-CN': '种子', 'en-US': 'Seed' }, defaultValue: 1337 },
    ],
    outputs: [
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '曲线图形', 'en-US': 'Shapes' } },
      { port: 'path', type: 'PATH', label: { 'zh-CN': '路径', 'en-US': 'Path' } },
    ],
    defaultInputs: {
      freqX: 3,
      freqY: 4,
      phase: 1.570796,
      samples: 240,
      width: 400,
      height: 400,
      seed: 1337,
    },
  },

  Warp: {
    op: 'Warp',
    category: 'GEOMETRY',
    labels: { 'zh-CN': '路径扭曲变形', 'en-US': 'Warp' },
    description: {
      'zh-CN': '对图形施加波形、圆弧、透视或自由晶格扭曲修饰',
      'en-US': 'Applies non-destructive wave, arc, perspective, or lattice warp to shapes',
    },
    inputs: [
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '输入图形', 'en-US': 'Shapes' } },
      { port: 'intensity', type: 'NUMBER', label: { 'zh-CN': '强度', 'en-US': 'Intensity' }, defaultValue: 0.35 },
    ],
    outputs: [
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '变形后图形', 'en-US': 'Shapes' } },
    ],
    defaultInputs: { kind: 'WAVE', intensity: 0.35, cols: 3, rows: 3 },
  },

  // ==================== STYLE / OUTPUT ====================
  SetFill: {
    op: 'SetFill',
    category: 'STYLE_OUTPUT',
    labels: { 'zh-CN': '设置填充', 'en-US': 'Set Fill' },
    description: {
      'zh-CN': '为图形列表设置纯色、样式或渐变填充及透明度',
      'en-US': 'Applies solid color or Style fill and opacity to shapes',
    },
    inputs: [
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '图形', 'en-US': 'Shapes' } },
      { port: 'color', type: 'COLOR', label: { 'zh-CN': '填充色', 'en-US': 'Color' } },
      { port: 'style', type: 'STYLE', label: { 'zh-CN': '样式', 'en-US': 'Style' } },
      { port: 'opacity', type: 'NUMBER', label: { 'zh-CN': '不透明度', 'en-US': 'Opacity' }, defaultValue: 1 },
    ],
    outputs: [
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '图形', 'en-US': 'Shapes' } },
    ],
    defaultInputs: {
      color: { r: 0.16, g: 0.44, b: 0.96, a: 1 },
      opacity: 1,
    },
  },

  SetStroke: {
    op: 'SetStroke',
    category: 'STYLE_OUTPUT',
    labels: { 'zh-CN': '设置描边', 'en-US': 'Set Stroke' },
    description: {
      'zh-CN': '为图形列表设置描边颜色、线宽与虚线样式',
      'en-US': 'Applies stroke color, weight, and dash pattern to shapes',
    },
    inputs: [
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '图形', 'en-US': 'Shapes' } },
      { port: 'color', type: 'COLOR', label: { 'zh-CN': '描边色', 'en-US': 'Color' } },
      { port: 'weight', type: 'NUMBER', label: { 'zh-CN': '线宽', 'en-US': 'Weight' }, defaultValue: 2 },
      { port: 'style', type: 'STYLE', label: { 'zh-CN': '样式', 'en-US': 'Style' } },
    ],
    outputs: [
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '图形', 'en-US': 'Shapes' } },
    ],
    defaultInputs: {
      color: { r: 0.08, g: 0.1, b: 0.14, a: 1 },
      weight: 2,
      dashPattern: [],
    },
  },

  ColorRamp: {
    op: 'ColorRamp',
    category: 'STYLE_OUTPUT',
    labels: { 'zh-CN': '色彩渐变斜坡', 'en-US': 'Color Ramp' },
    description: {
      'zh-CN': '在起止颜色间基于 OKLab/OKLCH/sRGB 插值，输出颜色与渐变样式',
      'en-US': 'Interpolates colors along a ramp and outputs both Color and Style',
    },
    inputs: [
      { port: 't', type: 'NUMBER', label: { 'zh-CN': '位置 T', 'en-US': 'T' }, defaultValue: 0.5 },
      { port: 'curve', type: 'NUMBER_CURVE', label: { 'zh-CN': '曲线', 'en-US': 'Curve' } },
      { port: 'startColor', type: 'COLOR', label: { 'zh-CN': '起始色', 'en-US': 'Start Color' } },
      { port: 'endColor', type: 'COLOR', label: { 'zh-CN': '结束色', 'en-US': 'End Color' } },
    ],
    outputs: [
      { port: 'color', type: 'COLOR', label: { 'zh-CN': '采样颜色', 'en-US': 'Color' } },
      { port: 'style', type: 'STYLE', label: { 'zh-CN': '渐变样式', 'en-US': 'Style' } },
    ],
    defaultInputs: {
      t: 0.5,
      space: 'oklab',
      startColor: { r: 0.12, g: 0.35, b: 0.96, a: 1 },
      endColor: { r: 0.96, g: 0.28, b: 0.45, a: 1 },
    },
  },

  GradientArt: {
    op: 'GradientArt',
    category: 'STYLE_OUTPUT',
    labels: { 'zh-CN': '渐变艺术生成', 'en-US': 'Gradient Art' },
    description: {
      'zh-CN': '调用梯度艺术生成器创建多点网格、流体域或色散渐变图层',
      'en-US': 'Generates procedural gradient art layers (mesh, fluid, ribbon, contour)',
    },
    inputs: [
      { port: 'seed', type: 'NUMBER', label: { 'zh-CN': '种子', 'en-US': 'Seed' }, defaultValue: 1337 },
      { port: 'primaryColor', type: 'COLOR', label: { 'zh-CN': '主色', 'en-US': 'Primary Color' } },
      { port: 'secondaryColor', type: 'COLOR', label: { 'zh-CN': '辅色', 'en-US': 'Secondary Color' } },
    ],
    outputs: [
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '渐变图形', 'en-US': 'Shapes' } },
    ],
    defaultInputs: {
      kind: 'multiPointMesh',
      width: 400,
      height: 400,
      seed: 1337,
    },
  },

  PrintTexture: {
    op: 'PrintTexture',
    category: 'STYLE_OUTPUT',
    labels: { 'zh-CN': '印刷肌理', 'en-US': 'Print Texture' },
    description: {
      'zh-CN': '附加非破坏性印刷纹理修饰层元数据（半调/丝网/纸张等）',
      'en-US': 'Attaches non-destructive procedural print texture metadata to shapes',
    },
    inputs: [
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '图形', 'en-US': 'Shapes' } },
      { port: 'scale', type: 'NUMBER', label: { 'zh-CN': '缩放', 'en-US': 'Scale' }, defaultValue: 2 },
      { port: 'density', type: 'NUMBER', label: { 'zh-CN': '密度', 'en-US': 'Density' }, defaultValue: 0.6 },
      { port: 'intensity', type: 'NUMBER', label: { 'zh-CN': '强度', 'en-US': 'Intensity' }, defaultValue: 0.65 },
      { port: 'angle', type: 'NUMBER', label: { 'zh-CN': '角度', 'en-US': 'Angle' }, defaultValue: 45 },
      { port: 'seed', type: 'NUMBER', label: { 'zh-CN': '种子', 'en-US': 'Seed' }, defaultValue: 1337 },
    ],
    outputs: [
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '图形', 'en-US': 'Shapes' } },
      { port: 'style', type: 'STYLE', label: { 'zh-CN': '纹理样式', 'en-US': 'Style' } },
    ],
    defaultInputs: {
      kind: 'halftone',
      scale: 2,
      density: 0.6,
      intensity: 0.65,
      angle: 45,
      seed: 1337,
    },
  },

  SceneOutput: {
    op: 'SceneOutput',
    category: 'STYLE_OUTPUT',
    labels: { 'zh-CN': '场景输出', 'en-US': 'Scene Output' },
    description: {
      'zh-CN': '汇总并输出最终渲染 SceneNode[] 图层结果',
      'en-US': 'Collects and emits final evaluated SceneNode[] output',
    },
    inputs: [
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '输出图形', 'en-US': 'Shapes' }, required: true },
    ],
    outputs: [],
    defaultInputs: { name: 'NodeGraph Output' },
  },

  // ==================== ORGANIZATION ====================
  Subgraph: {
    op: 'Subgraph',
    category: 'ORGANIZATION',
    labels: { 'zh-CN': '子图节点', 'en-US': 'Subgraph' },
    description: {
      'zh-CN': '封装并嵌套执行可复用的 VisualNodeGraph 子图',
      'en-US': 'Executes a nested reusable VisualNodeGraph',
    },
    inputs: [
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '输入图形', 'en-US': 'Shapes' } },
      { port: 'seed', type: 'NUMBER', label: { 'zh-CN': '种子', 'en-US': 'Seed' }, defaultValue: 1337 },
      { port: 'value', type: 'NUMBER', label: { 'zh-CN': '参数值', 'en-US': 'Value' }, defaultValue: 1 },
    ],
    outputs: [
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '输出图形', 'en-US': 'Shapes' } },
    ],
    defaultInputs: { subgraphId: '', params: {} },
  },

  GroupFrame: {
    op: 'GroupFrame',
    category: 'ORGANIZATION',
    labels: { 'zh-CN': '分组框', 'en-US': 'Group Frame' },
    description: {
      'zh-CN': '用于在画布中组织和注释节点分组的视觉容器',
      'en-US': 'Visual frame for organizing and annotating node groups',
    },
    inputs: [
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '透传图形', 'en-US': 'Shapes' } },
    ],
    outputs: [
      { port: 'shapes', type: 'SHAPE_LIST', label: { 'zh-CN': '透传图形', 'en-US': 'Shapes' } },
    ],
    defaultInputs: { label: 'Group', color: '#3b82f6', width: 320, height: 240 },
  },
};

export function getNodeCatalogList(): NodeCatalogEntry[] {
  return Object.values(NODE_CATALOG);
}

export function getNodeSpec(op: string): NodeCatalogEntry | undefined {
  return NODE_CATALOG[op];
}

export function resolveNodePortTypes(
  node: VisualNodeGraphNode,
  graph?: VisualNodeGraph
): {
  inputs: Record<string, NodeSocketType>;
  outputs: Record<string, NodeSocketType>;
} {
  const entry = NODE_CATALOG[node.op];
  const inputs: Record<string, NodeSocketType> = {};
  const outputs: Record<string, NodeSocketType> = {};

  if (entry) {
    for (const s of entry.inputs) {
      inputs[s.port] = s.type;
    }
    for (const s of entry.outputs) {
      outputs[s.port] = s.type;
    }
  }

  // Dynamic Switch type specialization if declared
  if (node.op === 'Switch') {
    const declared = node.inputs.valueType;
    if (
      typeof declared === 'string' &&
      SOCKET_TYPES.includes(declared as NodeSocketType)
    ) {
      const vt = declared as NodeSocketType;
      inputs.whenTrue = vt;
      inputs.whenFalse = vt;
      outputs.value = vt;
    }
  }

  // Dynamic Subgraph port overrides if declared in node.inputs.portTypes or subgraph
  if (node.op === 'Subgraph') {
    const portTypes = node.inputs.portTypes as
      | { inputs?: Record<string, NodeSocketType>; outputs?: Record<string, NodeSocketType> }
      | undefined;
    if (portTypes?.inputs) {
      Object.assign(inputs, portTypes.inputs);
    }
    if (portTypes?.outputs) {
      Object.assign(outputs, portTypes.outputs);
    }
    const subgraphId =
      typeof node.inputs.subgraphId === 'string' ? node.inputs.subgraphId : '';
    const sub =
      (subgraphId && graph?.subgraphs?.[subgraphId]) ||
      (node.inputs.graph as VisualNodeGraph | undefined);
    if (sub) {
      for (const inner of sub.nodes) {
        if (inner.exposed) {
          const key =
            typeof inner.inputs.name === 'string' && inner.inputs.name.length > 0
              ? inner.inputs.name
              : inner.id;
          const innerSpec = NODE_CATALOG[inner.op];
          const primaryOut = innerSpec?.outputs[0]?.type;
          if (primaryOut && !inputs[key]) {
            inputs[key] = primaryOut;
          }
        }
      }
    }
  }

  return { inputs, outputs };
}

// ==================== 4 BUILT-IN REUSABLE TEMPLATES ====================

export const NODE_GRAPH_TEMPLATES: readonly NodeGraphTemplate[] = [
  {
    id: 'radial-kinetic-ring',
    name: 'Radial Kinetic Ring',
    labels: { 'zh-CN': '放射动态环', 'en-US': 'Radial Kinetic Ring' },
    description: {
      'zh-CN': '星形/多边形经放射阵列与色彩斜坡构成的动态环形构图',
      'en-US': 'Kinetic radial ring driven by star primitives, radial repeat, and color ramp',
    },
    width: 480,
    height: 480,
    seed: 1337,
    exposedParams: {
      ringCount: 18,
      ringRadius: 150,
      petalPoints: 5,
    },
    graph: {
      nodes: [
        {
          id: 'n_count',
          op: 'Number',
          position: { x: 40, y: 40 },
          inputs: { name: 'ringCount', value: 18, min: 4, max: 64, step: 1 },
          exposed: true,
        },
        {
          id: 'n_radius',
          op: 'Number',
          position: { x: 40, y: 140 },
          inputs: { name: 'ringRadius', value: 150, min: 40, max: 220, step: 5 },
          exposed: true,
        },
        {
          id: 'n_points',
          op: 'Number',
          position: { x: 40, y: 240 },
          inputs: { name: 'petalPoints', value: 5, min: 3, max: 12, step: 1 },
          exposed: true,
        },
        {
          id: 'n_prim',
          op: 'PrimitiveShape',
          position: { x: 240, y: 160 },
          inputs: {
            shapeKind: 'STAR',
            width: 54,
            height: 54,
            innerRadius: 0.42,
          },
        },
        {
          id: 'n_radial',
          op: 'RepeatRadial',
          position: { x: 460, y: 120 },
          inputs: {
            center: { x: 240, y: 240 },
            startAngleDeg: 0,
            sweepAngleDeg: 360,
            alignToTangent: true,
          },
        },
        {
          id: 'n_ramp',
          op: 'ColorRamp',
          position: { x: 460, y: 300 },
          inputs: {
            t: 0.4,
            space: 'oklch',
            startColor: { r: 0.14, g: 0.45, b: 0.98, a: 1 },
            endColor: { r: 0.96, g: 0.25, b: 0.48, a: 1 },
          },
        },
        {
          id: 'n_fill',
          op: 'SetFill',
          position: { x: 680, y: 160 },
          inputs: { opacity: 0.9 },
        },
        {
          id: 'n_out',
          op: 'SceneOutput',
          position: { x: 880, y: 160 },
          inputs: { name: 'Radial Kinetic Ring' },
        },
      ],
      edges: [
        { id: 'e1', fromNode: 'n_points', fromPort: 'value', toNode: 'n_prim', toPort: 'pointCount' },
        { id: 'e2', fromNode: 'n_prim', fromPort: 'path', toNode: 'n_radial', toPort: 'shapes' },
        { id: 'e3', fromNode: 'n_count', fromPort: 'value', toNode: 'n_radial', toPort: 'count' },
        { id: 'e4', fromNode: 'n_radius', fromPort: 'value', toNode: 'n_radial', toPort: 'radius' },
        { id: 'e5', fromNode: 'n_radial', fromPort: 'shapes', toNode: 'n_fill', toPort: 'shapes' },
        { id: 'e6', fromNode: 'n_ramp', fromPort: 'style', toNode: 'n_fill', toPort: 'style' },
        { id: 'e7', fromNode: 'n_fill', fromPort: 'shapes', toNode: 'n_out', toPort: 'shapes' },
      ],
    },
  },

  {
    id: 'voronoi-mosaic',
    name: 'Voronoi Mosaic',
    labels: { 'zh-CN': '泰森多边形马赛克', 'en-US': 'Voronoi Mosaic' },
    description: {
      'zh-CN': '带 Lloyd 松弛、波形扭曲与半调印刷纹理的 Voronoi 马赛克',
      'en-US': 'Lloyd-relaxed Voronoi cellular mosaic with wave warp and print texture',
    },
    width: 480,
    height: 480,
    seed: 2026,
    exposedParams: {
      sites: 28,
      warpIntensity: 0.18,
    },
    graph: {
      nodes: [
        {
          id: 'v_seed',
          op: 'Seed',
          position: { x: 40, y: 60 },
          inputs: { value: 2026, useGraphSeed: true },
        },
        {
          id: 'v_sites',
          op: 'Number',
          position: { x: 40, y: 160 },
          inputs: { name: 'sites', value: 28, min: 6, max: 120, step: 2 },
          exposed: true,
        },
        {
          id: 'v_warp_amt',
          op: 'Number',
          position: { x: 40, y: 260 },
          inputs: { name: 'warpIntensity', value: 0.18, min: 0, max: 1, step: 0.02 },
          exposed: true,
        },
        {
          id: 'v_voronoi',
          op: 'Voronoi',
          position: { x: 260, y: 100 },
          inputs: { relaxations: 2, inset: 0.07, width: 480, height: 480, filled: true },
        },
        {
          id: 'v_warp',
          op: 'Warp',
          position: { x: 480, y: 140 },
          inputs: { kind: 'WAVE', cols: 3, rows: 3 },
        },
        {
          id: 'v_tex',
          op: 'PrintTexture',
          position: { x: 680, y: 140 },
          inputs: { kind: 'paper', scale: 2, density: 0.55, intensity: 0.5 },
        },
        {
          id: 'v_out',
          op: 'SceneOutput',
          position: { x: 880, y: 140 },
          inputs: { name: 'Voronoi Mosaic' },
        },
      ],
      edges: [
        { id: 've1', fromNode: 'v_seed', fromPort: 'seed', toNode: 'v_voronoi', toPort: 'seed' },
        { id: 've2', fromNode: 'v_sites', fromPort: 'value', toNode: 'v_voronoi', toPort: 'sites' },
        { id: 've3', fromNode: 'v_voronoi', fromPort: 'shapes', toNode: 'v_warp', toPort: 'shapes' },
        { id: 've4', fromNode: 'v_warp_amt', fromPort: 'value', toNode: 'v_warp', toPort: 'intensity' },
        { id: 've5', fromNode: 'v_warp', fromPort: 'shapes', toNode: 'v_tex', toPort: 'shapes' },
        { id: 've6', fromNode: 'v_tex', fromPort: 'shapes', toNode: 'v_out', toPort: 'shapes' },
      ],
    },
  },

  {
    id: 'flow-field-streamlines',
    name: 'Flow Field Streamlines',
    labels: { 'zh-CN': '流场流线', 'en-US': 'Flow Field Streamlines' },
    description: {
      'zh-CN': 'Curl 旋度噪点矢量场驱动的三次贝塞尔曲线流线网络',
      'en-US': 'Curl-noise 2D field integrated into smooth cubic Bezier streamlines',
    },
    width: 480,
    height: 480,
    seed: 777,
    exposedParams: {
      streamCount: 72,
      fieldScale: 0.008,
    },
    graph: {
      nodes: [
        {
          id: 'f_seed',
          op: 'Seed',
          position: { x: 40, y: 60 },
          inputs: { value: 777, useGraphSeed: true },
        },
        {
          id: 'f_scale',
          op: 'Number',
          position: { x: 40, y: 160 },
          inputs: { name: 'fieldScale', value: 0.008, min: 0.001, max: 0.05, step: 0.001 },
          exposed: true,
        },
        {
          id: 'f_count',
          op: 'Number',
          position: { x: 40, y: 260 },
          inputs: { name: 'streamCount', value: 72, min: 10, max: 400, step: 4 },
          exposed: true,
        },
        {
          id: 'f_noise',
          op: 'Noise2D',
          position: { x: 260, y: 80 },
          inputs: { kind: 'CURL', octaves: 3 },
        },
        {
          id: 'f_color',
          op: 'Color',
          position: { x: 260, y: 280 },
          inputs: { color: { r: 0.08, g: 0.62, b: 0.88, a: 0.85 } },
        },
        {
          id: 'f_stream',
          op: 'FlowStreamlines',
          position: { x: 480, y: 140 },
          inputs: { steps: 30, stepSize: 6, width: 480, height: 480, strokeWidth: 1.6 },
        },
        {
          id: 'f_stroke',
          op: 'SetStroke',
          position: { x: 700, y: 160 },
          inputs: { weight: 1.6 },
        },
        {
          id: 'f_out',
          op: 'SceneOutput',
          position: { x: 900, y: 160 },
          inputs: { name: 'Flow Field Streamlines' },
        },
      ],
      edges: [
        { id: 'fe1', fromNode: 'f_seed', fromPort: 'seed', toNode: 'f_noise', toPort: 'seed' },
        { id: 'fe2', fromNode: 'f_scale', fromPort: 'value', toNode: 'f_noise', toPort: 'scale' },
        { id: 'fe3', fromNode: 'f_noise', fromPort: 'field', toNode: 'f_stream', toPort: 'field' },
        { id: 'fe4', fromNode: 'f_count', fromPort: 'value', toNode: 'f_stream', toPort: 'count' },
        { id: 'fe5', fromNode: 'f_seed', fromPort: 'seed', toNode: 'f_stream', toPort: 'seed' },
        { id: 'fe6', fromNode: 'f_color', fromPort: 'color', toNode: 'f_stream', toPort: 'strokeColor' },
        { id: 'fe7', fromNode: 'f_stream', fromPort: 'shapes', toNode: 'f_stroke', toPort: 'shapes' },
        { id: 'fe8', fromNode: 'f_color', fromPort: 'color', toNode: 'f_stroke', toPort: 'color' },
        { id: 'fe9', fromNode: 'f_stroke', fromPort: 'shapes', toNode: 'f_out', toPort: 'shapes' },
      ],
    },
  },

  {
    id: 'swiss-noise-grid',
    name: 'Swiss Noise Grid',
    labels: { 'zh-CN': '瑞士噪点网格', 'en-US': 'Swiss Noise Grid' },
    description: {
      'zh-CN': '受瑞士平面网格与噪点抖动驱动的几何模块阵列',
      'en-US': 'Swiss modular grid with jittered geometry, signal palette, and halftone texture',
    },
    width: 480,
    height: 480,
    seed: 1968,
    exposedParams: {
      cols: 6,
      rows: 6,
      jitter: 8,
    },
    graph: {
      nodes: [
        {
          id: 's_seed',
          op: 'Seed',
          position: { x: 40, y: 40 },
          inputs: { value: 1968, useGraphSeed: true },
        },
        {
          id: 's_cols',
          op: 'Number',
          position: { x: 40, y: 130 },
          inputs: { name: 'cols', value: 6, min: 2, max: 16, step: 1 },
          exposed: true,
        },
        {
          id: 's_rows',
          op: 'Number',
          position: { x: 40, y: 220 },
          inputs: { name: 'rows', value: 6, min: 2, max: 16, step: 1 },
          exposed: true,
        },
        {
          id: 's_jitter',
          op: 'Number',
          position: { x: 40, y: 310 },
          inputs: { name: 'jitter', value: 8, min: 0, max: 40, step: 1 },
          exposed: true,
        },
        {
          id: 's_prim',
          op: 'PrimitiveShape',
          position: { x: 240, y: 60 },
          inputs: { shapeKind: 'RECTANGLE', width: 48, height: 48, cornerRadius: 4 },
        },
        {
          id: 's_grid',
          op: 'RepeatGrid',
          position: { x: 460, y: 120 },
          inputs: { spacingX: 68, spacingY: 68, origin: { x: 44, y: 44 } },
        },
        {
          id: 's_ramp',
          op: 'ColorRamp',
          position: { x: 460, y: 300 },
          inputs: {
            t: 0.35,
            space: 'oklab',
            startColor: { r: 0.9, g: 0.22, b: 0.18, a: 1 },
            endColor: { r: 0.08, g: 0.1, b: 0.14, a: 1 },
          },
        },
        {
          id: 's_fill',
          op: 'SetFill',
          position: { x: 660, y: 140 },
          inputs: { opacity: 0.95 },
        },
        {
          id: 's_tex',
          op: 'PrintTexture',
          position: { x: 840, y: 140 },
          inputs: { kind: 'halftone', scale: 2, density: 0.65, intensity: 0.7, angle: 45 },
        },
        {
          id: 's_out',
          op: 'SceneOutput',
          position: { x: 1020, y: 140 },
          inputs: { name: 'Swiss Noise Grid' },
        },
      ],
      edges: [
        { id: 'se1', fromNode: 's_prim', fromPort: 'path', toNode: 's_grid', toPort: 'shapes' },
        { id: 'se2', fromNode: 's_cols', fromPort: 'value', toNode: 's_grid', toPort: 'cols' },
        { id: 'se3', fromNode: 's_rows', fromPort: 'value', toNode: 's_grid', toPort: 'rows' },
        { id: 'se4', fromNode: 's_jitter', fromPort: 'value', toNode: 's_grid', toPort: 'jitter' },
        { id: 'se5', fromNode: 's_seed', fromPort: 'seed', toNode: 's_grid', toPort: 'seed' },
        { id: 'se6', fromNode: 's_grid', fromPort: 'shapes', toNode: 's_fill', toPort: 'shapes' },
        { id: 'se7', fromNode: 's_ramp', fromPort: 'style', toNode: 's_fill', toPort: 'style' },
        { id: 'se8', fromNode: 's_fill', fromPort: 'shapes', toNode: 's_tex', toPort: 'shapes' },
        { id: 'se9', fromNode: 's_tex', fromPort: 'shapes', toNode: 's_out', toPort: 'shapes' },
      ],
    },
  },
];

export function listNodeGraphTemplates(): NodeGraphTemplate[] {
  return [...NODE_GRAPH_TEMPLATES];
}

export function getNodeGraphTemplate(id: string): NodeGraphTemplate | undefined {
  return NODE_GRAPH_TEMPLATES.find((tpl) => tpl.id === id);
}
