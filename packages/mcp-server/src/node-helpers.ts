import * as crypto from 'node:crypto';
import {
  cloneDocument,
  createBaseNodeFields,
  createNodeId,
  type AssetRecord,
  type AutoLayoutConfig,
  type BaseNode,
  type BlendMode,
  type BooleanOperationKind,
  type BooleanOpNode,
  type ColorRGBA,
  type ConstraintsSpec,
  type DesignVariable,
  type DocOp,
  type DocumentState,
  type Effect,
  type FrameNode,
  type GeneratorType,
  type ImageAdjustments,
  type ImageNode,
  type Matrix2D,
  type NodeGraphNode,
  type NodeId,
  type NodeType,
  type OutputSummary,
  type Paint,
  type PrintTextureKind,
  type PrintTextureLayer,
  type ProceduralNode,
  type Rect,
  type SceneNode,
  type ShapeKind,
  type ShapeNode,
  type Stroke,
  type TextNode,
  type TextStyleRun,
  type VariableAlias,
  type VariableCollection,
  type VariableScope,
  type VariableValue,
  type VectorNetwork,
  type VectorPathNode,
  type VisualNodeGraph,
} from '@vector/core-doc';
import { createDefaultPrintTextureLayer, parseColor } from '@vector/effects';
import {
  booleanOperateNetworks,
  composeMatrix,
  computeNodeLocalBounds,
  computeNodeWorldBounds,
  decomposeMatrix,
  evaluateBooleanNode,
  getNodeWorldMatrix,
  getVectorNetworkBounds,
  invertMatrix,
  multiplyMatrices,
  shapeNodeToVectorNetwork,
  svgPathToVectorNetwork,
  transformRect,
  transformVectorNetwork,
} from '@vector/geometry';
import {
  compileNodeGraph,
  getNodeGraphTemplate,
  listNodeGraphTemplates,
  type NodeGraphTemplate,
} from '@vector/node-graph';
import {
  evaluateProceduralNode,
  getGeneratorDefaultParams,
  getGeneratorLabel,
} from '@vector/procedural';
import {
  defaultFontRegistry,
  layoutText,
  type FontRegistry,
} from '@vector/typography';

export interface LayoutNodePropsInput {
  constraints?: Partial<ConstraintsSpec>;
  layoutAlign?: BaseNode['layoutAlign'];
  layoutSizingHorizontal?: BaseNode['layoutSizingHorizontal'];
  layoutSizingVertical?: BaseNode['layoutSizingVertical'];
  layoutPositioning?: BaseNode['layoutPositioning'];
  minWidth?: number;
  maxWidth?: number;
  minHeight?: number;
  maxHeight?: number;
  boundVariables?: Record<string, VariableAlias>;
}

export interface CreateFrameInput extends LayoutNodePropsInput {
  id?: string;
  parentId?: string;
  name?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  isArtboard?: boolean;
  clipContent?: boolean;
  fills?: unknown;
  fill?: unknown;
  strokes?: unknown;
  stroke?: unknown;
  effects?: Effect[];
  opacity?: number;
  blendMode?: BlendMode;
  autoLayout?: Partial<AutoLayoutConfig> & { padding?: number };
  index?: number;
}

export interface CreateShapeInput extends LayoutNodePropsInput {
  id?: string;
  parentId?: string;
  shapeKind?: ShapeKind;
  name?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  rotationDeg?: number;
  fills?: unknown;
  fill?: unknown;
  strokes?: unknown;
  stroke?: unknown;
  effects?: Effect[];
  opacity?: number;
  blendMode?: BlendMode;
  cornerRadius?: number;
  cornerRadii?: [number, number, number, number];
  cornerSmoothing?: number;
  pointCount?: number;
  innerRadius?: number;
  arcData?: { startAngle: number; endAngle: number; innerRadius: number };
  arrowStart?: 'NONE' | 'ARROW' | 'DOT';
  arrowEnd?: 'NONE' | 'ARROW' | 'DOT';
  index?: number;
}

export interface CreatePathInput extends LayoutNodePropsInput {
  id?: string;
  parentId?: string;
  name?: string;
  svgPath?: string;
  network?: VectorNetwork;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  fills?: unknown;
  fill?: unknown;
  strokes?: unknown;
  stroke?: unknown;
  effects?: Effect[];
  opacity?: number;
  blendMode?: BlendMode;
  fillRule?: 'nonzero' | 'evenodd';
  isCompoundPath?: boolean;
  index?: number;
}

export interface CreateTextInput extends LayoutNodePropsInput {
  id?: string;
  parentId?: string;
  name?: string;
  text: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: number;
  fontStyle?: 'normal' | 'italic';
  color?: unknown;
  fills?: unknown;
  fill?: unknown;
  strokes?: unknown;
  textAlign?: 'LEFT' | 'CENTER' | 'RIGHT' | 'JUSTIFY';
  verticalAlign?: 'TOP' | 'MIDDLE' | 'BOTTOM';
  boxMode?: 'POINT' | 'AREA_AUTO_HEIGHT' | 'AREA_FIXED';
  writingMode?: 'HORIZONTAL_TB' | 'VERTICAL_RL';
  lineHeight?: { unit: 'AUTO' | 'PIXELS' | 'PERCENT'; value: number } | number;
  letterSpacing?: { unit: 'PIXELS' | 'PERCENT'; value: number } | number;
  opacity?: number;
  blendMode?: BlendMode;
  index?: number;
}

export interface CreateImageInput extends LayoutNodePropsInput {
  id?: string;
  parentId?: string;
  name?: string;
  assetId?: string;
  dataBase64?: string;
  mimeType?: string;
  width?: number;
  height?: number;
  x?: number;
  y?: number;
  scaleMode?: 'FILL' | 'FIT' | 'CROP' | 'TILE';
  opacity?: number;
  blendMode?: BlendMode;
  index?: number;
}

export function normalizeColorInput(
  input: unknown,
  fallback: ColorRGBA = { r: 0, g: 0, b: 0, a: 1 }
): ColorRGBA {
  if (typeof input === 'string') {
    const trimmed = input.trim().toLowerCase();
    if (trimmed === 'none' || trimmed === 'transparent') {
      return { r: 0, g: 0, b: 0, a: 0 };
    }
    const parsed = parseColor(input);
    if (parsed) return parsed;
    throw new Error(`Invalid color string: "${input}".`);
  }
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const obj = input as Record<string, unknown>;
    if (
      typeof obj.r === 'number' &&
      typeof obj.g === 'number' &&
      typeof obj.b === 'number'
    ) {
      // Support both 0..1 normalized and 0..255 if values > 1
      const scale =
        obj.r > 1 || obj.g > 1 || obj.b > 1 ? 1 / 255 : 1;
      const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
      return {
        r: clamp01(obj.r * scale),
        g: clamp01(obj.g * scale),
        b: clamp01(obj.b * scale),
        a: typeof obj.a === 'number' ? clamp01(obj.a) : 1,
      };
    }
  }
  return { ...fallback };
}

function normalizeBlendModeValue(raw: unknown): BlendMode {
  const valid = new Set<string>([
    'PASS_THROUGH',
    'NORMAL',
    'MULTIPLY',
    'SCREEN',
    'OVERLAY',
    'DARKEN',
    'LIGHTEN',
    'COLOR_DODGE',
    'COLOR_BURN',
    'HARD_LIGHT',
    'SOFT_LIGHT',
    'DIFFERENCE',
    'EXCLUSION',
    'HUE',
    'SATURATION',
    'COLOR',
    'LUMINOSITY',
  ]);
  if (typeof raw === 'string') {
    const up = raw.trim().toUpperCase().replace(/-/g, '_');
    if (valid.has(up)) return up as BlendMode;
  }
  return 'NORMAL';
}

function computeLinearGradientHandlesFromAngle(
  angleDeg: number
): [{ x: number; y: number }, { x: number; y: number }, { x: number; y: number }] {
  const rad = (angleDeg * Math.PI) / 180;
  const dx = Math.cos(rad) * 0.5;
  const dy = Math.sin(rad) * 0.5;
  const p0 = { x: 0.5 - dx, y: 0.5 - dy };
  const p1 = { x: 0.5 + dx, y: 0.5 + dy };
  const p2 = { x: p0.x - dy, y: p0.y + dx };
  return [p0, p1, p2];
}

function normalizeGradientHandles(
  rawHandles: unknown,
  gradType: 'GRADIENT_LINEAR' | 'GRADIENT_RADIAL' | 'GRADIENT_ANGULAR' | 'GRADIENT_DIAMOND',
  angleDeg?: number
): [{ x: number; y: number }, { x: number; y: number }, { x: number; y: number }] {
  const toPt = (v: unknown): { x: number; y: number } | null => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const o = v as Record<string, unknown>;
      if (typeof o.x === 'number' && typeof o.y === 'number') {
        return { x: o.x, y: o.y };
      }
    }
    return null;
  };

  if (Array.isArray(rawHandles)) {
    const pts = rawHandles.map(toPt).filter((p): p is { x: number; y: number } => p !== null);
    if (pts.length >= 3) {
      return [pts[0]!, pts[1]!, pts[2]!];
    }
    if (pts.length === 2) {
      const p0 = pts[0]!;
      const p1 = pts[1]!;
      const vx = p1.x - p0.x;
      const vy = p1.y - p0.y;
      return [p0, p1, { x: p0.x - vy, y: p0.y + vx }];
    }
  }

  if (gradType === 'GRADIENT_LINEAR') {
    if (typeof angleDeg === 'number' && Number.isFinite(angleDeg)) {
      return computeLinearGradientHandlesFromAngle(angleDeg);
    }
    return [
      { x: 0, y: 0.5 },
      { x: 1, y: 0.5 },
      { x: 0, y: 1 },
    ];
  }

  return [
    { x: 0.5, y: 0.5 },
    { x: 1, y: 0.5 },
    { x: 0.5, y: 1 },
  ];
}

export function normalizePaintInput(input: unknown): Paint {
  if (typeof input === 'string') {
    return {
      id: createNodeId(),
      type: 'SOLID',
      visible: true,
      opacity: 1,
      blendMode: 'NORMAL',
      color: normalizeColorInput(input),
    };
  }
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const obj = input as Record<string, unknown>;
    const baseId = typeof obj.id === 'string' && obj.id ? obj.id : createNodeId();
    const visible = typeof obj.visible === 'boolean' ? obj.visible : true;
    const opacity =
      typeof obj.opacity === 'number' && Number.isFinite(obj.opacity)
        ? Math.max(0, Math.min(1, obj.opacity))
        : 1;
    const blendMode = normalizeBlendModeValue(obj.blendMode);

    if (typeof obj.type === 'string') {
      const rawType = obj.type.trim().toUpperCase().replace(/-/g, '_');
      const mappedType =
        rawType === 'LINEAR' || rawType === 'LINEAR_GRADIENT'
          ? 'GRADIENT_LINEAR'
          : rawType === 'RADIAL' || rawType === 'RADIAL_GRADIENT'
            ? 'GRADIENT_RADIAL'
            : rawType === 'ANGULAR' ||
                rawType === 'ANGULAR_GRADIENT' ||
                rawType === 'CONIC' ||
                rawType === 'GRADIENT_CONIC'
              ? 'GRADIENT_ANGULAR'
              : rawType === 'DIAMOND' || rawType === 'DIAMOND_GRADIENT'
                ? 'GRADIENT_DIAMOND'
                : rawType === 'FREEFORM' ||
                    rawType === 'FREEFORM_GRADIENT' ||
                    rawType === 'MESH' ||
                    rawType === 'MESH_GRADIENT'
                  ? 'GRADIENT_FREEFORM'
                  : rawType;

      if (mappedType === 'SOLID') {
        return {
          id: baseId,
          type: 'SOLID',
          visible,
          opacity,
          blendMode,
          color: normalizeColorInput(obj.color),
          ...(typeof obj.boundVariableId === 'string'
            ? { boundVariableId: obj.boundVariableId }
            : {}),
        };
      }

      if (
        mappedType === 'GRADIENT_LINEAR' ||
        mappedType === 'GRADIENT_RADIAL' ||
        mappedType === 'GRADIENT_ANGULAR' ||
        mappedType === 'GRADIENT_DIAMOND'
      ) {
        const rawStops = Array.isArray(obj.stops)
          ? obj.stops
          : Array.isArray(obj.gradientStops)
            ? obj.gradientStops
            : Array.isArray(obj.colors)
              ? obj.colors
              : [];
        const stops =
          rawStops.length > 0
            ? rawStops.map((s, idx) => {
                if (typeof s === 'string') {
                  return {
                    position:
                      rawStops.length > 1 ? idx / (rawStops.length - 1) : 0,
                    color: normalizeColorInput(s),
                  };
                }
                const so = (s && typeof s === 'object' ? s : {}) as Record<
                  string,
                  unknown
                >;
                const rawPos =
                  typeof so.position === 'number'
                    ? so.position
                    : typeof so.offset === 'number'
                      ? so.offset
                      : rawStops.length > 1
                        ? idx / (rawStops.length - 1)
                        : 0;
                return {
                  position: Math.max(0, Math.min(1, rawPos)),
                  color: normalizeColorInput(so.color),
                  ...(typeof so.boundVariableId === 'string'
                    ? { boundVariableId: so.boundVariableId }
                    : {}),
                };
              })
            : [
                { position: 0, color: { r: 0, g: 0, b: 0, a: 1 } },
                { position: 1, color: { r: 1, g: 1, b: 1, a: 1 } },
              ];
        const angleDeg =
          typeof obj.angle === 'number'
            ? obj.angle
            : typeof obj.angleDeg === 'number'
              ? obj.angleDeg
              : undefined;
        return {
          id: baseId,
          type: mappedType,
          visible,
          opacity,
          blendMode,
          stops,
          handlePositions: normalizeGradientHandles(
            obj.handlePositions ?? obj.handles,
            mappedType,
            angleDeg
          ),
        };
      }

      if (mappedType === 'GRADIENT_FREEFORM') {
        const rawMode =
          typeof obj.mode === 'string' ? obj.mode.trim().toUpperCase() : 'FREEFORM';
        const mode: 'MESH' | 'FREEFORM' | 'RIBBON' | 'ALONG_PATH' =
          rawMode === 'MESH' || rawMode === 'RIBBON' || rawMode === 'ALONG_PATH'
            ? rawMode
            : 'FREEFORM';
        const rawPoints = Array.isArray(obj.points) ? obj.points : [];
        const points = rawPoints.map((pt, idx) => {
          const po = (pt && typeof pt === 'object' ? pt : {}) as Record<
            string,
            unknown
          >;
          return {
            id: typeof po.id === 'string' && po.id ? po.id : `pt_${idx}_${createNodeId().slice(0, 6)}`,
            x: typeof po.x === 'number' ? po.x : 0.5,
            y: typeof po.y === 'number' ? po.y : 0.5,
            color: normalizeColorInput(po.color),
            radius:
              typeof po.radius === 'number' && Number.isFinite(po.radius)
                ? Math.max(0, po.radius)
                : 0.45,
            strength:
              typeof po.strength === 'number' && Number.isFinite(po.strength)
                ? po.strength
                : 1,
          };
        });
        let meshGrid: Extract<Paint, { type: 'GRADIENT_FREEFORM' }>['meshGrid'];
        if (obj.meshGrid && typeof obj.meshGrid === 'object' && !Array.isArray(obj.meshGrid)) {
          const mg = obj.meshGrid as Record<string, unknown>;
          const cols = typeof mg.cols === 'number' && mg.cols >= 1 ? Math.round(mg.cols) : 2;
          const rows = typeof mg.rows === 'number' && mg.rows >= 1 ? Math.round(mg.rows) : 2;
          const verts = Array.isArray(mg.vertices)
            ? mg.vertices.map((v) => {
                const vo = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
                return {
                  x: typeof vo.x === 'number' ? vo.x : 0,
                  y: typeof vo.y === 'number' ? vo.y : 0,
                  color: normalizeColorInput(vo.color),
                };
              })
            : [];
          meshGrid = { cols, rows, vertices: verts };
        }
        return {
          id: baseId,
          type: 'GRADIENT_FREEFORM',
          visible,
          opacity,
          blendMode,
          mode,
          points,
          ...(meshGrid ? { meshGrid } : {}),
        };
      }

      if (mappedType === 'IMAGE') {
        const sm =
          obj.scaleMode === 'FIT' ||
          obj.scaleMode === 'CROP' ||
          obj.scaleMode === 'TILE'
            ? obj.scaleMode
            : 'FILL';
        return {
          id: baseId,
          type: 'IMAGE',
          visible,
          opacity,
          blendMode,
          assetId: typeof obj.assetId === 'string' && obj.assetId ? obj.assetId : 'missing',
          scaleMode: sm,
          ...(Array.isArray(obj.imageTransform) && obj.imageTransform.length === 6
            ? { imageTransform: obj.imageTransform as Matrix2D }
            : {}),
        };
      }

      return {
        id: baseId,
        visible,
        opacity,
        blendMode,
        ...(obj as Record<string, unknown>),
      } as Paint;
    }
    if ('r' in obj && 'g' in obj && 'b' in obj) {
      return {
        id: baseId,
        type: 'SOLID',
        visible,
        opacity,
        blendMode,
        color: normalizeColorInput(obj),
      };
    }
    if ('color' in obj) {
      return {
        id: baseId,
        type: 'SOLID',
        visible,
        opacity,
        blendMode,
        color: normalizeColorInput(obj.color),
      };
    }
  }
  throw new Error('Invalid paint input.');
}

export function normalizeEffectsInput(input: unknown): Effect[] {
  if (input === undefined || input === null) return [];
  const rawList = Array.isArray(input) ? input : [input];
  const out: Effect[] = [];

  for (const item of rawList) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const rawType =
      typeof obj.type === 'string' ? obj.type.trim().toUpperCase().replace(/-/g, '_') : '';
    const mappedType =
      rawType === 'SHADOW'
        ? 'DROP_SHADOW'
        : rawType === 'BLUR' || rawType === 'GAUSSIAN_BLUR'
          ? 'LAYER_BLUR'
          : rawType === 'FEATHER'
            ? 'EDGE_FEATHER'
            : rawType;

    const id = typeof obj.id === 'string' && obj.id ? obj.id : createNodeId();
    const visible = typeof obj.visible === 'boolean' ? obj.visible : true;
    const rasterDpi =
      typeof obj.rasterDpi === 'number' && obj.rasterDpi > 0
        ? obj.rasterDpi
        : undefined;

    if (mappedType === 'DROP_SHADOW' || mappedType === 'INNER_SHADOW') {
      const offObj =
        obj.offset && typeof obj.offset === 'object' && !Array.isArray(obj.offset)
          ? (obj.offset as Record<string, unknown>)
          : undefined;
      const ox =
        typeof offObj?.x === 'number'
          ? offObj.x
          : typeof obj.offsetX === 'number'
            ? obj.offsetX
            : typeof obj.x === 'number'
              ? obj.x
              : 0;
      const oy =
        typeof offObj?.y === 'number'
          ? offObj.y
          : typeof obj.offsetY === 'number'
            ? obj.offsetY
            : typeof obj.y === 'number'
              ? obj.y
              : 4;
      const radius =
        typeof obj.radius === 'number'
          ? Math.max(0, obj.radius)
          : typeof obj.blur === 'number'
            ? Math.max(0, obj.blur)
            : 8;
      const spread = typeof obj.spread === 'number' ? obj.spread : 0;
      out.push({
        id,
        type: mappedType,
        kind: 'RASTER',
        visible,
        color:
          obj.color !== undefined
            ? normalizeColorInput(obj.color)
            : { r: 0, g: 0, b: 0, a: 0.35 },
        offset: { x: ox, y: oy },
        radius,
        spread,
        blendMode: normalizeBlendModeValue(obj.blendMode),
        ...(rasterDpi !== undefined ? { rasterDpi } : {}),
      });
    } else if (mappedType === 'LAYER_BLUR' || mappedType === 'BACKGROUND_BLUR') {
      const radius =
        typeof obj.radius === 'number'
          ? Math.max(0, obj.radius)
          : typeof obj.blur === 'number'
            ? Math.max(0, obj.blur)
            : 8;
      out.push({
        id,
        type: mappedType,
        kind: 'RASTER',
        visible,
        radius,
        ...(rasterDpi !== undefined ? { rasterDpi } : {}),
      });
    } else if (mappedType === 'GLOW') {
      out.push({
        id,
        type: 'GLOW',
        kind: 'RASTER',
        visible,
        inner: Boolean(obj.inner),
        color:
          obj.color !== undefined
            ? normalizeColorInput(obj.color)
            : { r: 1, g: 1, b: 1, a: 0.8 },
        radius:
          typeof obj.radius === 'number'
            ? Math.max(0, obj.radius)
            : typeof obj.blur === 'number'
              ? Math.max(0, obj.blur)
              : 12,
        intensity:
          typeof obj.intensity === 'number' && Number.isFinite(obj.intensity)
            ? Math.max(0, obj.intensity)
            : 1,
        ...(rasterDpi !== undefined ? { rasterDpi } : {}),
      });
    } else if (mappedType === 'EDGE_FEATHER') {
      out.push({
        id,
        type: 'EDGE_FEATHER',
        kind: 'RASTER',
        visible,
        radius:
          typeof obj.radius === 'number'
            ? Math.max(0, obj.radius)
            : typeof obj.blur === 'number'
              ? Math.max(0, obj.blur)
              : 8,
        ...(rasterDpi !== undefined ? { rasterDpi } : {}),
      });
    } else if (mappedType === 'NOISE') {
      out.push({
        id,
        type: 'NOISE',
        kind: 'RASTER',
        visible,
        amount:
          typeof obj.amount === 'number' && Number.isFinite(obj.amount)
            ? Math.max(0, obj.amount)
            : 0.15,
        monochrome: obj.monochrome !== false,
        seed:
          typeof obj.seed === 'number' && Number.isFinite(obj.seed)
            ? obj.seed
            : 1,
        ...(rasterDpi !== undefined ? { rasterDpi } : {}),
      });
    }
  }
  return out;
}

export function normalizeFontWeightInput(raw: unknown, fallback = 400): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.max(100, Math.min(900, Math.round(raw)));
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim().toLowerCase();
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric) && numeric >= 100) {
      return Math.max(100, Math.min(900, Math.round(numeric)));
    }
    const map: Record<string, number> = {
      thin: 100,
      hairline: 100,
      extralight: 200,
      ultralight: 200,
      light: 300,
      normal: 400,
      regular: 400,
      medium: 500,
      semibold: 600,
      demibold: 600,
      bold: 700,
      extrabold: 800,
      ultrabold: 800,
      black: 900,
      heavy: 900,
    };
    if (trimmed in map) return map[trimmed]!;
  }
  return fallback;
}

export function normalizeFillsInput(
  fills?: unknown,
  singleFill?: unknown,
  defaultPaints: Paint[] = []
): Paint[] {
  const source = fills !== undefined ? fills : singleFill;
  if (source === undefined) {
    return cloneDocument(defaultPaints);
  }
  if (source === null || (typeof source === 'string' && source.trim().toLowerCase() === 'none')) {
    return [];
  }
  if (Array.isArray(source)) {
    return source
      .filter((item) => !(typeof item === 'string' && item.trim().toLowerCase() === 'none'))
      .map((item) => normalizePaintInput(item));
  }
  return [normalizePaintInput(source)];
}

export function normalizeStrokeInput(input: unknown): Stroke {
  if (typeof input === 'string') {
    return {
      id: createNodeId(),
      visible: true,
      paints: [normalizePaintInput(input)],
      weight: 1,
      align: 'CENTER',
      cap: 'NONE',
      join: 'MITER',
      miterLimit: 4,
      dashPattern: [],
      dashOffset: 0,
    };
  }
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const obj = input as Record<string, unknown>;
    const paints = Array.isArray(obj.paints)
      ? obj.paints.map((p) => normalizePaintInput(p))
      : obj.color !== undefined
        ? [normalizePaintInput(obj.color)]
        : [
            normalizePaintInput({
              r: 0,
              g: 0,
              b: 0,
              a: 1,
            }),
          ];

    return {
      id: typeof obj.id === 'string' && obj.id ? obj.id : createNodeId(),
      visible: typeof obj.visible === 'boolean' ? obj.visible : true,
      paints,
      weight: typeof obj.weight === 'number' ? Math.max(0, obj.weight) : 1,
      align:
        obj.align === 'INSIDE' || obj.align === 'OUTSIDE'
          ? obj.align
          : 'CENTER',
      cap:
        obj.cap === 'ROUND' || obj.cap === 'SQUARE' ? obj.cap : 'NONE',
      join:
        obj.join === 'ROUND' || obj.join === 'BEVEL' ? obj.join : 'MITER',
      miterLimit: typeof obj.miterLimit === 'number' ? obj.miterLimit : 4,
      dashPattern: Array.isArray(obj.dashPattern)
        ? obj.dashPattern.filter((n): n is number => typeof n === 'number' && n >= 0)
        : [],
      ...(Array.isArray(obj.widthProfile) ? { widthProfile: cloneDocument(obj.widthProfile) } : {}),
      dashOffset: typeof obj.dashOffset === 'number' ? obj.dashOffset : 0,
    };
  }
  throw new Error('Invalid stroke input.');
}

export function normalizeStrokesInput(
  strokes?: unknown,
  singleStroke?: unknown
): Stroke[] {
  const source = strokes !== undefined ? strokes : singleStroke;
  if (
    source === undefined ||
    source === null ||
    (typeof source === 'string' && source.trim().toLowerCase() === 'none')
  ) {
    return [];
  }
  if (Array.isArray(source)) {
    return source
      .filter((s) => !(typeof s === 'string' && s.trim().toLowerCase() === 'none'))
      .map((s) => normalizeStrokeInput(s));
  }
  return [normalizeStrokeInput(source)];
}

export function normalizeAutoLayoutInput(
  input: Partial<AutoLayoutConfig> & { padding?: number },
  existing?: AutoLayoutConfig
): AutoLayoutConfig {
  const base: AutoLayoutConfig = existing
    ? cloneDocument(existing)
    : {
        mode: 'VERTICAL',
        primaryAxisSizingMode: 'FIXED',
        counterAxisSizingMode: 'FIXED',
        primaryAxisAlignItems: 'MIN',
        counterAxisAlignItems: 'MIN',
        paddingTop: 0,
        paddingRight: 0,
        paddingBottom: 0,
        paddingLeft: 0,
        itemSpacing: 0,
        counterAxisSpacing: 0,
        strokesIncludedInLayout: false,
      };

  const padAll = typeof input.padding === 'number' ? input.padding : undefined;
  return {
    mode: input.mode ?? base.mode,
    primaryAxisSizingMode:
      input.primaryAxisSizingMode ?? base.primaryAxisSizingMode,
    counterAxisSizingMode:
      input.counterAxisSizingMode ?? base.counterAxisSizingMode,
    primaryAxisAlignItems:
      input.primaryAxisAlignItems ?? base.primaryAxisAlignItems,
    counterAxisAlignItems:
      input.counterAxisAlignItems ?? base.counterAxisAlignItems,
    paddingTop: input.paddingTop ?? padAll ?? base.paddingTop,
    paddingRight: input.paddingRight ?? padAll ?? base.paddingRight,
    paddingBottom: input.paddingBottom ?? padAll ?? base.paddingBottom,
    paddingLeft: input.paddingLeft ?? padAll ?? base.paddingLeft,
    itemSpacing: input.itemSpacing ?? base.itemSpacing,
    counterAxisSpacing: input.counterAxisSpacing ?? base.counterAxisSpacing,
    strokesIncludedInLayout:
      input.strokesIncludedInLayout ?? base.strokesIncludedInLayout,
  };
}

export function normalizeConstraintsInput(
  input: Partial<ConstraintsSpec>,
  existing?: ConstraintsSpec
): ConstraintsSpec {
  return {
    horizontal: input.horizontal ?? existing?.horizontal ?? 'LEFT',
    vertical: input.vertical ?? existing?.vertical ?? 'TOP',
  };
}

function extractLayoutBaseFields(
  input: LayoutNodePropsInput
): Partial<Omit<BaseNode, 'type'>> {
  return {
    ...(input.constraints
      ? { constraints: normalizeConstraintsInput(input.constraints) }
      : {}),
    ...(input.layoutAlign !== undefined ? { layoutAlign: input.layoutAlign } : {}),
    ...(input.layoutSizingHorizontal !== undefined
      ? { layoutSizingHorizontal: input.layoutSizingHorizontal }
      : {}),
    ...(input.layoutSizingVertical !== undefined
      ? { layoutSizingVertical: input.layoutSizingVertical }
      : {}),
    ...(input.layoutPositioning !== undefined
      ? { layoutPositioning: input.layoutPositioning }
      : {}),
    ...(input.minWidth !== undefined ? { minWidth: input.minWidth } : {}),
    ...(input.maxWidth !== undefined ? { maxWidth: input.maxWidth } : {}),
    ...(input.minHeight !== undefined ? { minHeight: input.minHeight } : {}),
    ...(input.maxHeight !== undefined ? { maxHeight: input.maxHeight } : {}),
    ...(input.boundVariables !== undefined
      ? { boundVariables: cloneDocument(input.boundVariables) }
      : {}),
  };
}

export function buildFrameNode(input: CreateFrameInput): FrameNode {
  const width = Math.max(1, input.width ?? 800);
  const height = Math.max(1, input.height ?? 600);
  const x = input.x ?? 0;
  const y = input.y ?? 0;

  const defaultFill: Paint[] = [
    {
      id: createNodeId(),
      type: 'SOLID',
      visible: true,
      opacity: 1,
      blendMode: 'NORMAL',
      color: { r: 1, g: 1, b: 1, a: 1 },
    },
  ];

  const normalizedAutoLayout = input.autoLayout
    ? normalizeAutoLayoutInput(input.autoLayout)
    : undefined;

  const rawIn = input as CreateFrameInput & Record<string, unknown>;
  const singleFill = input.fill ?? rawIn.background ?? rawIn.backgroundColor;

  return {
    ...createBaseNodeFields('FRAME', {
      id: input.id ?? createNodeId(),
      name: input.name ?? (input.isArtboard ? 'Artboard' : 'Frame'),
      parentId: input.parentId ?? null,
      transform: [1, 0, 0, 1, x, y],
      size: { width, height },
      fills: normalizeFillsInput(input.fills, singleFill, defaultFill),
      strokes: normalizeStrokesInput(input.strokes, input.stroke),
      effects: normalizeEffectsInput(input.effects),
      opacity: input.opacity ?? 1,
      blendMode: normalizeBlendModeValue(input.blendMode),
      ...extractLayoutBaseFields(input),
    }),
    clipContent: input.clipContent ?? true,
    ...(normalizedAutoLayout ? { autoLayout: normalizedAutoLayout } : {}),
    layoutGrids: [],
    isArtboard: input.isArtboard ?? true,
  };
}

export function buildShapeNode(input: CreateShapeInput): ShapeNode {
  const rawIn = input as CreateShapeInput & Record<string, unknown>;
  const mapShapeAlias = (val: unknown): ShapeKind | undefined => {
    if (typeof val !== 'string') return undefined;
    const up = val.trim().toUpperCase();
    if (up === 'RECT' || up === 'SQUARE') return 'RECTANGLE';
    if (up === 'CIRCLE' || up === 'OVAL') return 'ELLIPSE';
    if (
      ['RECTANGLE', 'ELLIPSE', 'POLYGON', 'STAR', 'LINE', 'ARROW', 'ARC'].includes(
        up
      )
    ) {
      return up as ShapeKind;
    }
    return undefined;
  };
  const shapeKind: ShapeKind =
    mapShapeAlias(input.shapeKind) ?? mapShapeAlias(rawIn.type) ?? 'RECTANGLE';
  const width = Math.max(0, input.width ?? 100);
  const height = Math.max(0, input.height ?? 100);
  const x = input.x ?? 0;
  const y = input.y ?? 0;
  const rotDeg =
    input.rotationDeg ??
    (typeof rawIn.rotation === 'number' ? rawIn.rotation : undefined);

  const transform: Matrix2D =
    rotDeg !== undefined && rotDeg !== 0
      ? composeMatrix({
          tx: x,
          ty: y,
          rotation: (rotDeg * Math.PI) / 180,
          originX: width * 0.5,
          originY: height * 0.5,
        })
      : [1, 0, 0, 1, x, y];

  const isLineLike = shapeKind === 'LINE' || shapeKind === 'ARROW';
  const defaultFills: Paint[] = isLineLike
    ? []
    : [
        {
          id: createNodeId(),
          type: 'SOLID',
          visible: true,
          opacity: 1,
          blendMode: 'NORMAL',
          color: { r: 0.85, g: 0.87, b: 0.91, a: 1 },
        },
      ];
  const defaultStrokes: Stroke[] = isLineLike
    ? [
        {
          id: createNodeId(),
          visible: true,
          paints: [
            {
              id: createNodeId(),
              type: 'SOLID',
              visible: true,
              opacity: 1,
              blendMode: 'NORMAL',
              color: { r: 0.1, g: 0.1, b: 0.12, a: 1 },
            },
          ],
          weight: 2,
          align: 'CENTER',
          cap: 'NONE',
          join: 'MITER',
          miterLimit: 4,
          dashPattern: [],
          dashOffset: 0,
        },
      ]
    : [];

  const resolvedCornerRadius =
    input.cornerRadius ??
    (typeof rawIn.radius === 'number'
      ? rawIn.radius
      : typeof rawIn.rx === 'number'
        ? rawIn.rx
        : undefined);
  const cornerRadii: [number, number, number, number] | undefined =
    input.cornerRadii ??
    (resolvedCornerRadius !== undefined
      ? [
          resolvedCornerRadius,
          resolvedCornerRadius,
          resolvedCornerRadius,
          resolvedCornerRadius,
        ]
      : undefined);

  const strokes = normalizeStrokesInput(input.strokes, input.stroke);

  return {
    ...createBaseNodeFields('SHAPE', {
      id: input.id ?? createNodeId(),
      name: input.name ?? shapeKind,
      parentId: input.parentId ?? null,
      transform,
      size: { width, height },
      fills: normalizeFillsInput(input.fills, input.fill, defaultFills),
      strokes:
        strokes.length > 0 || input.strokes !== undefined || input.stroke !== undefined
          ? strokes
          : defaultStrokes,
      effects: normalizeEffectsInput(input.effects),
      opacity: input.opacity ?? 1,
      blendMode: normalizeBlendModeValue(input.blendMode),
      ...extractLayoutBaseFields(input),
    }),
    shapeKind,
    ...(cornerRadii !== undefined ? { cornerRadii } : {}),
    ...(input.cornerSmoothing !== undefined
      ? { cornerSmoothing: input.cornerSmoothing }
      : {}),
    ...(input.pointCount !== undefined
      ? { pointCount: Math.max(3, Math.round(input.pointCount)) }
      : {}),
    ...(input.innerRadius !== undefined
      ? { innerRadius: Math.max(0, Math.min(1, input.innerRadius)) }
      : {}),
    ...(input.arcData !== undefined ? { arcData: input.arcData } : {}),
    ...(input.arrowStart !== undefined ? { arrowStart: input.arrowStart } : {}),
    ...(input.arrowEnd !== undefined ? { arrowEnd: input.arrowEnd } : {}),
  };
}

export function buildPathNode(input: CreatePathInput): VectorPathNode {
  const rawIn = input as CreatePathInput & Record<string, unknown>;
  const svgPathStr =
    typeof input.svgPath === 'string'
      ? input.svgPath
      : typeof rawIn.d === 'string'
        ? rawIn.d
        : typeof rawIn.path === 'string'
          ? rawIn.path
          : undefined;
  let network: VectorNetwork;
  if (input.network) {
    network = cloneDocument(input.network);
  } else if (typeof svgPathStr === 'string') {
    network = svgPathToVectorNetwork(svgPathStr);
  } else {
    throw new Error('Either svgPath (or d) or network must be provided to create_path.');
  }

  const bounds = getVectorNetworkBounds(network);
  const width = Math.max(0, input.width ?? bounds.width);
  const height = Math.max(0, input.height ?? bounds.height);
  const x = input.x ?? 0;
  const y = input.y ?? 0;

  const defaultFills: Paint[] =
    network.regions.length > 0
      ? [
          {
            id: createNodeId(),
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.2, g: 0.45, b: 0.95, a: 1 },
          },
        ]
      : [];

  return {
    ...createBaseNodeFields('VECTOR_PATH', {
      id: input.id ?? createNodeId(),
      name: input.name ?? 'Path',
      parentId: input.parentId ?? null,
      transform: [1, 0, 0, 1, x, y],
      size: { width, height },
      fills: normalizeFillsInput(input.fills, input.fill, defaultFills),
      strokes: normalizeStrokesInput(input.strokes, input.stroke),
      effects: normalizeEffectsInput(input.effects),
      opacity: input.opacity ?? 1,
      blendMode: normalizeBlendModeValue(input.blendMode),
      ...extractLayoutBaseFields(input),
    }),
    network,
    fillRule: input.fillRule ?? 'nonzero',
    ...(input.isCompoundPath !== undefined
      ? { isCompoundPath: input.isCompoundPath }
      : {}),
  };
}

export function buildTextNode(
  input: CreateTextInput,
  fontRegistry: FontRegistry = defaultFontRegistry
): TextNode {
  const rawIn = input as CreateTextInput & Record<string, unknown>;
  const rawText =
    typeof input.text === 'string'
      ? input.text
      : typeof rawIn.content === 'string'
        ? rawIn.content
        : typeof rawIn.rawText === 'string'
          ? rawIn.rawText
          : '';
  const fontFamily = input.fontFamily ?? 'Inter';
  const fontSize = Math.max(
    1,
    typeof input.fontSize === 'number'
      ? input.fontSize
      : typeof rawIn.size === 'number'
        ? rawIn.size
        : 16
  );
  const fontWeight = normalizeFontWeightInput(input.fontWeight, 400);
  const fontStyle = input.fontStyle === 'italic' ? 'italic' : 'normal';

  const lineHeight: TextStyleRun['lineHeight'] =
    typeof input.lineHeight === 'number'
      ? { unit: 'PIXELS', value: input.lineHeight }
      : input.lineHeight ?? { unit: 'AUTO', value: 0 };

  const letterSpacing: TextStyleRun['letterSpacing'] =
    typeof input.letterSpacing === 'number'
      ? { unit: 'PIXELS', value: input.letterSpacing }
      : input.letterSpacing ?? { unit: 'PIXELS', value: 0 };

  const defaultColor: ColorRGBA =
    input.color !== undefined
      ? normalizeColorInput(input.color)
      : { r: 0.08, g: 0.09, b: 0.11, a: 1 };

  const defaultFills: Paint[] = [
    {
      id: createNodeId(),
      type: 'SOLID',
      visible: true,
      opacity: 1,
      blendMode: 'NORMAL',
      color: defaultColor,
    },
  ];

  const fills = normalizeFillsInput(
    input.fills,
    input.fill ?? input.color,
    defaultFills
  );

  const run: TextStyleRun = {
    start: 0,
    end: rawText.length,
    fontFamily,
    fontWeight,
    fontStyle,
    fontSize,
    lineHeight,
    letterSpacing,
  };

  const boxMode =
    input.boxMode ??
    (input.width !== undefined && input.height !== undefined
      ? 'AREA_FIXED'
      : input.width !== undefined
        ? 'AREA_AUTO_HEIGHT'
        : 'POINT');

  const rawAlign = input.textAlign ?? (typeof rawIn.align === 'string' ? rawIn.align.toUpperCase() : undefined);
  const textAlign: TextNode['textAlign'] =
    rawAlign === 'CENTER' || rawAlign === 'RIGHT' || rawAlign === 'JUSTIFY'
      ? rawAlign
      : 'LEFT';
  const rotDeg =
    typeof rawIn.rotationDeg === 'number'
      ? rawIn.rotationDeg
      : typeof rawIn.rotation === 'number'
        ? rawIn.rotation
        : 0;
  const initW = Math.max(1, input.width ?? 200);
  const initH = Math.max(1, input.height ?? fontSize * 1.4);
  const textTransform: Matrix2D =
    rotDeg !== 0
      ? composeMatrix({
          tx: input.x ?? 0,
          ty: input.y ?? 0,
          rotation: (rotDeg * Math.PI) / 180,
        })
      : [1, 0, 0, 1, input.x ?? 0, input.y ?? 0];

  const node: TextNode = {
    ...createBaseNodeFields('TEXT', {
      id: input.id ?? createNodeId(),
      name: input.name ?? (rawText.slice(0, 24) || 'Text'),
      parentId: input.parentId ?? null,
      transform: textTransform,
      size: {
        width: initW,
        height: initH,
      },
      fills,
      strokes: normalizeStrokesInput(input.strokes, rawIn.stroke),
      effects: normalizeEffectsInput(rawIn.effects),
      opacity: input.opacity ?? 1,
      blendMode: normalizeBlendModeValue(input.blendMode),
      ...extractLayoutBaseFields(input),
    }),
    rawText,
    runs: [run],
    boxMode,
    writingMode: input.writingMode ?? 'HORIZONTAL_TB',
    verticalAlign: input.verticalAlign ?? 'TOP',
    textAlign,
  };

  if (boxMode === 'POINT' || boxMode === 'AREA_AUTO_HEIGHT') {
    const measured = layoutText(node, fontRegistry);
    node.size = {
      width:
        boxMode === 'POINT'
          ? Math.max(1, input.width ?? Math.ceil(measured.bounds.width))
          : Math.max(1, input.width ?? 200),
      height: Math.max(1, input.height ?? Math.ceil(measured.bounds.height)),
    };
  }

  return node;
}

export function buildNodePatch(
  existing: SceneNode,
  rawPatch: Record<string, unknown>
): Partial<SceneNode> & Record<string, unknown> {
  const patch: Record<string, unknown> = {};

  let needsTransformUpdate = false;
  const comps = decomposeMatrix(existing.transform);
  let nextTx = comps.tx;
  let nextTy = comps.ty;
  let nextRot = comps.rotation;
  let nextScaleX = comps.scaleX;
  let nextScaleY = comps.scaleY;
  let nextSkewX = comps.skewX;

  let nextWidth = existing.size.width;
  let nextHeight = existing.size.height;
  let sizeChanged = false;

  for (const [key, value] of Object.entries(rawPatch)) {
    if (key === 'id' || key === 'type' || key === 'parentId' || key === 'childIds') {
      continue;
    }
    if (key === 'x' && typeof value === 'number') {
      nextTx = value;
      needsTransformUpdate = true;
      continue;
    }
    if (key === 'y' && typeof value === 'number') {
      nextTy = value;
      needsTransformUpdate = true;
      continue;
    }
    if ((key === 'rotationDeg' || key === 'rotation') && typeof value === 'number') {
      nextRot = (value * Math.PI) / 180;
      needsTransformUpdate = true;
      continue;
    }
    if (key === 'width' && typeof value === 'number') {
      nextWidth = Math.max(0, value);
      sizeChanged = true;
      continue;
    }
    if (key === 'height' && typeof value === 'number') {
      nextHeight = Math.max(0, value);
      sizeChanged = true;
      continue;
    }
    if (key === 'fill' || (key === 'color' && existing.type === 'TEXT')) {
      patch.fills = normalizeFillsInput(undefined, value, []);
      continue;
    }
    if (key === 'fills') {
      patch.fills = normalizeFillsInput(value, undefined, []);
      continue;
    }
    if (key === 'stroke') {
      patch.strokes = normalizeStrokesInput(undefined, value);
      continue;
    }
    if (key === 'strokes') {
      patch.strokes = normalizeStrokesInput(value);
      continue;
    }
    if (key === 'effects') {
      patch.effects = normalizeEffectsInput(value);
      continue;
    }
    if (key === 'blendMode') {
      patch.blendMode = normalizeBlendModeValue(value);
      continue;
    }
    if (key === 'cornerRadius' && typeof value === 'number') {
      if (existing.type === 'SHAPE') {
        patch.cornerRadii = [value, value, value, value];
      }
      continue;
    }
    if (
      key === 'autoLayout' &&
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      (existing.type === 'FRAME' ||
        existing.type === 'COMPONENT' ||
        existing.type === 'COMPONENT_SET')
    ) {
      patch.autoLayout = normalizeAutoLayoutInput(
        value as Partial<AutoLayoutConfig> & { padding?: number },
        existing.autoLayout
      );
      continue;
    }
    if (
      key === 'constraints' &&
      value &&
      typeof value === 'object' &&
      !Array.isArray(value)
    ) {
      patch.constraints = normalizeConstraintsInput(
        value as Partial<ConstraintsSpec>,
        existing.constraints
      );
      continue;
    }
    if ((key === 'text' || key === 'content') && typeof value === 'string' && existing.type === 'TEXT') {
      patch.rawText = value;
      const baseRun = existing.runs[0] ?? {
        start: 0,
        end: value.length,
        fontFamily: 'Inter',
        fontWeight: 400,
        fontStyle: 'normal' as const,
        fontSize: 16,
        lineHeight: { unit: 'AUTO' as const, value: 0 },
        letterSpacing: { unit: 'PIXELS' as const, value: 0 },
      };
      patch.runs = [{ ...baseRun, start: 0, end: value.length }];
      continue;
    }
    if (
      (key === 'fontSize' || key === 'fontFamily' || key === 'fontWeight' || key === 'lineHeight' || key === 'letterSpacing') &&
      existing.type === 'TEXT'
    ) {
      const prevRuns = (patch.runs as TextStyleRun[] | undefined) ?? existing.runs;
      const normalizedVal =
        key === 'fontWeight'
          ? normalizeFontWeightInput(value, 400)
          : key === 'lineHeight' && typeof value === 'number'
            ? { unit: 'PIXELS' as const, value }
            : key === 'letterSpacing' && typeof value === 'number'
              ? { unit: 'PIXELS' as const, value }
              : value;
      patch.runs = prevRuns.map((r) => ({ ...r, [key]: normalizedVal }));
      continue;
    }
    patch[key] = cloneDocument(value);
  }

  if (sizeChanged && !patch.size) {
    patch.size = { width: nextWidth, height: nextHeight };
  }
  if (needsTransformUpdate && !patch.transform) {
    patch.transform = composeMatrix({
      tx: nextTx,
      ty: nextTy,
      rotation: nextRot,
      scaleX: nextScaleX,
      scaleY: nextScaleY,
      skewX: nextSkewX,
    });
  }

  return patch as Partial<SceneNode> & Record<string, unknown>;
}

export interface QueryNodesOptions {
  parentId?: NodeId;
  type?: NodeType;
  nameRegex?: string;
  cursor?: string;
  limit?: number;
  maxDepth?: number;
  fields?: string[];
  includeNodeIds?: Set<NodeId>;
}

export interface QueryNodesResult {
  items: Array<Record<string, unknown>>;
  totalMatched: number;
  nextCursor: string | null;
  hasMore: boolean;
}

export function projectNodeFields(
  node: SceneNode,
  fields?: string[]
): Record<string, unknown> {
  if (!fields || fields.length === 0) {
    return cloneDocument(node) as unknown as Record<string, unknown>;
  }
  const obj = node as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = { id: node.id };
  for (const field of fields) {
    if (field in obj) {
      out[field] = cloneDocument(obj[field]);
    }
  }
  return out;
}

/**
 * Compiles a user/LLM-supplied `nameRegex` safely for JS `RegExp`.
 * Accepts PCRE/Python-style leading inline flags such as `(?i)`, `(?im)`, `(?s)`, `(?-i)`
 * and JS slash literals such as `/brand|logo/i`, stripping stateful `g`/`y` flags.
 */
export function compileSafeNodeNameRegex(raw: string): RegExp {
  if (raw.length > 256) {
    throw new Error('nameRegex exceeds maximum length of 256 characters.');
  }

  let pattern = raw;
  let flags = '';

  const slashMatch = /^\/(.+)\/([dgimsuvy]*)$/.exec(pattern);
  if (slashMatch) {
    pattern = slashMatch[1]!;
    flags = slashMatch[2]!;
  } else {
    const inlineFlagMatch = /^\(\?([imsux-]+)\)/.exec(pattern);
    if (inlineFlagMatch) {
      pattern = pattern.slice(inlineFlagMatch[0].length);
      const enablePart = inlineFlagMatch[1]!.split('-')[0] ?? '';
      for (const ch of enablePart) {
        if (
          (ch === 'i' || ch === 'm' || ch === 's' || ch === 'u') &&
          !flags.includes(ch)
        ) {
          flags += ch;
        }
      }
    }
  }

  const statelessFlags = flags.replace(/[gy]/g, '');

  try {
    return new RegExp(pattern, statelessFlags);
  } catch (err) {
    throw new Error(
      `Invalid nameRegex: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

export function queryDocumentNodes(
  doc: DocumentState,
  options: QueryNodesOptions = {}
): QueryNodesResult {
  const rootId = options.parentId ?? doc.activePageId;
  const rootNode = doc.nodes[rootId];
  if (!rootNode) {
    throw new Error(`Parent node not found: ${rootId}`);
  }

  let regex: RegExp | null = null;
  if (options.nameRegex !== undefined && options.nameRegex !== '') {
    regex = compileSafeNodeNameRegex(options.nameRegex);
  }

  const maxDepth =
    options.maxDepth !== undefined ? Math.max(0, Math.floor(options.maxDepth)) : Infinity;

  const matched: SceneNode[] = [];
  const visited = new Set<NodeId>([rootId]);

  const visitChildren = (parentNode: SceneNode, depth: number): void => {
    if (depth > maxDepth) return;
    for (const childId of parentNode.childIds) {
      if (visited.has(childId)) continue;
      visited.add(childId);
      const child = doc.nodes[childId];
      if (!child) continue;

      const typeOk = !options.type || child.type === options.type;
      const nameOk = !regex || regex.test(child.name);
      const idOk = !options.includeNodeIds || options.includeNodeIds.has(child.id);
      if (typeOk && nameOk && idOk) {
        matched.push(child);
      }
      if (depth < maxDepth && child.childIds.length > 0) {
        visitChildren(child, depth + 1);
      }
    }
  };

  visitChildren(rootNode, 1);

  const totalMatched = matched.length;
  const limit = Math.max(1, Math.min(500, options.limit ?? 50));
  const startOffset =
    options.cursor !== undefined ? Math.max(0, Number.parseInt(options.cursor, 10) || 0) : 0;

  const slice = matched.slice(startOffset, startOffset + limit);
  const nextOffset = startOffset + slice.length;
  const hasMore = nextOffset < totalMatched;

  return {
    items: slice.map((node) => projectNodeFields(node, options.fields)),
    totalMatched,
    nextCursor: hasMore ? String(nextOffset) : null,
    hasMore,
  };
}

export function createDefaultImageAdjustments(): ImageAdjustments {
  return {
    exposure: 0,
    contrast: 0,
    hue: 0,
    saturation: 0,
    temperature: 0,
    tint: 0,
    grayscale: false,
    levels: { black: 0, gamma: 1, white: 1 },
    curves: {
      master: [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
      ],
    },
    sharpen: 0,
  };
}

function mimeTypeToExt(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes('jpeg') || lower.includes('jpg')) return 'jpg';
  if (lower.includes('webp')) return 'webp';
  if (lower.includes('svg')) return 'svg';
  if (lower.includes('gif')) return 'gif';
  return 'png';
}

export function buildImageNodeAndAsset(
  doc: DocumentState,
  input: CreateImageInput
): {
  imageNode: ImageNode;
  assetRecord?: AssetRecord;
  assetBytes?: Uint8Array;
} {
  const width = Math.max(1, input.width ?? 100);
  const height = Math.max(1, input.height ?? 100);
  const mimeType = input.mimeType ?? 'image/png';
  const scaleMode = input.scaleMode ?? 'FILL';

  let assetId = input.assetId;
  let assetRecord: AssetRecord | undefined;
  let assetBytes: Uint8Array | undefined;

  if (typeof input.dataBase64 === 'string' && input.dataBase64.length > 0) {
    const cleanBase64 = input.dataBase64.replace(/^data:[^;]+;base64,/, '').trim();
    const buf = Buffer.from(cleanBase64, 'base64');
    assetBytes = new Uint8Array(buf);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    assetId = assetId ?? `asset_${createNodeId()}`;
    const ext = mimeTypeToExt(mimeType);
    assetRecord = {
      id: assetId,
      mimeType,
      sha256,
      width: Math.round(width),
      height: Math.round(height),
      storage: 'EMBEDDED',
      pathOrArchiveKey: `assets/${assetId}.${ext}`,
      fileName: `${(input.name ?? assetId).replace(/[^a-zA-Z0-9_-]/g, '_')}.${ext}`,
    };
  } else if (assetId && doc.assets[assetId]) {
    // Reuse existing asset in document
  } else {
    assetId = assetId ?? `asset_${createNodeId()}`;
    const ext = mimeTypeToExt(mimeType);
    const emptyBytes = new Uint8Array(0);
    const sha256 = crypto.createHash('sha256').update(emptyBytes).digest('hex');
    assetRecord = {
      id: assetId,
      mimeType,
      sha256,
      width: Math.round(width),
      height: Math.round(height),
      storage: 'EMBEDDED',
      pathOrArchiveKey: `assets/${assetId}.${ext}`,
      fileName: `${(input.name ?? assetId).replace(/[^a-zA-Z0-9_-]/g, '_')}.${ext}`,
    };
  }

  const imageNode: ImageNode = {
    ...createBaseNodeFields('IMAGE', {
      id: input.id ?? createNodeId(),
      name: input.name ?? 'Image',
      parentId: input.parentId ?? doc.activePageId,
      transform: [1, 0, 0, 1, input.x ?? 0, input.y ?? 0],
      size: { width, height },
      opacity: input.opacity ?? 1,
      blendMode: input.blendMode ?? 'NORMAL',
      ...extractLayoutBaseFields(input),
    }),
    assetId,
    scaleMode,
    adjustments: createDefaultImageAdjustments(),
    printTextures: [],
  };

  return { imageNode, assetRecord, assetBytes };
}

export interface UpsertVariableInput {
  id?: string;
  collectionId?: string;
  collectionName?: string;
  modes?: Array<string | { modeId?: string; name: string }>;
  defaultModeName?: string;
  name: string;
  resolvedType: DesignVariable['resolvedType'];
  scopes?: VariableScope[];
  valuesByMode: Record<string, unknown>;
}

function isVariableAliasInput(val: unknown): val is VariableAlias {
  return (
    typeof val === 'object' &&
    val !== null &&
    (val as { type?: unknown }).type === 'VARIABLE_ALIAS' &&
    typeof (val as { variableId?: unknown }).variableId === 'string'
  );
}

export function normalizeVariableValueInput(
  rawVal: unknown,
  resolvedType: DesignVariable['resolvedType']
): VariableValue {
  if (isVariableAliasInput(rawVal)) {
    return { type: 'VARIABLE_ALIAS', variableId: rawVal.variableId };
  }
  switch (resolvedType) {
    case 'COLOR':
      return normalizeColorInput(rawVal);
    case 'FLOAT': {
      const n = typeof rawVal === 'number' ? rawVal : Number(rawVal);
      if (!Number.isFinite(n)) {
        throw new Error(`Invalid FLOAT variable value: ${String(rawVal)}`);
      }
      return n;
    }
    case 'BOOLEAN':
      return Boolean(rawVal);
    case 'STRING':
      return typeof rawVal === 'string' ? rawVal : String(rawVal ?? '');
  }
}

export function upsertVariableWithCollectionOps(
  doc: DocumentState,
  input: UpsertVariableInput
): {
  ops: DocOp[];
  variable: DesignVariable;
  collection: VariableCollection;
} {
  let existingCol: VariableCollection | undefined;
  if (input.collectionId && doc.variableCollections[input.collectionId]) {
    existingCol = doc.variableCollections[input.collectionId];
  } else if (input.collectionName) {
    existingCol = Object.values(doc.variableCollections).find(
      (c) => c.name === input.collectionName || c.id === input.collectionName
    );
  } else if (input.collectionId) {
    existingCol = Object.values(doc.variableCollections).find(
      (c) => c.name === input.collectionId
    );
  }

  let collection: VariableCollection;
  let collectionChanged = false;

  if (existingCol) {
    collection = cloneDocument(existingCol);
  } else {
    const colId = input.collectionId ?? `col_${createNodeId()}`;
    const colName = input.collectionName ?? input.collectionId ?? 'Default';
    const initialModes: Array<{ modeId: string; name: string }> = [];

    if (input.modes && input.modes.length > 0) {
      for (const m of input.modes) {
        const name = typeof m === 'string' ? m : m.name;
        const modeId = typeof m === 'string' ? m : (m.modeId ?? m.name);
        if (!initialModes.some((x) => x.modeId === modeId)) {
          initialModes.push({ modeId, name });
        }
      }
    } else {
      for (const k of Object.keys(input.valuesByMode)) {
        if (!initialModes.some((x) => x.modeId === k)) {
          initialModes.push({ modeId: k, name: k });
        }
      }
    }
    if (initialModes.length === 0) {
      initialModes.push({ modeId: 'Default', name: 'Default' });
    }

    const defMode =
      (input.defaultModeName
        ? initialModes.find(
            (m) =>
              m.name === input.defaultModeName ||
              m.modeId === input.defaultModeName
          )
        : undefined) ?? initialModes[0]!;

    collection = {
      id: colId,
      name: colName,
      modes: initialModes,
      defaultModeId: defMode.modeId,
    };
    collectionChanged = true;
  }

  // Ensure explicitly requested modes exist
  if (input.modes && input.modes.length > 0) {
    for (const m of input.modes) {
      const name = typeof m === 'string' ? m : m.name;
      const preferredId = typeof m === 'string' ? undefined : m.modeId;
      const found = collection.modes.find(
        (ex) =>
          (preferredId && ex.modeId === preferredId) ||
          ex.name === name ||
          ex.modeId === name
      );
      if (!found) {
        collection.modes.push({ modeId: preferredId ?? name, name });
        collectionChanged = true;
      }
    }
  }

  // Resolve valuesByMode keys (matching existing modeId or mode.name; auto-adding missing modes)
  const resolvedValues: Record<string, VariableValue> = {};
  for (const [rawModeKey, rawVal] of Object.entries(input.valuesByMode)) {
    let modeEntry = collection.modes.find(
      (m) => m.modeId === rawModeKey || m.name === rawModeKey
    );
    if (!modeEntry) {
      modeEntry = { modeId: rawModeKey, name: rawModeKey };
      collection.modes.push(modeEntry);
      collectionChanged = true;
    }
    resolvedValues[modeEntry.modeId] = normalizeVariableValueInput(
      rawVal,
      input.resolvedType
    );
  }

  if (input.defaultModeName) {
    const defMatch = collection.modes.find(
      (m) =>
        m.name === input.defaultModeName || m.modeId === input.defaultModeName
    );
    if (defMatch && defMatch.modeId !== collection.defaultModeId) {
      collection.defaultModeId = defMatch.modeId;
      collectionChanged = true;
    }
  }

  const existingVar =
    (input.id ? doc.variables[input.id] : undefined) ??
    Object.values(doc.variables).find(
      (v) => v.collectionId === collection.id && v.name === input.name
    );

  const variable: DesignVariable = {
    id: existingVar?.id ?? input.id ?? `var_${createNodeId()}`,
    collectionId: collection.id,
    name: input.name,
    resolvedType: input.resolvedType,
    scopes: input.scopes ?? existingVar?.scopes ?? ['ALL'],
    valuesByMode: {
      ...(existingVar?.valuesByMode ?? {}),
      ...resolvedValues,
    },
  };

  const ops: DocOp[] = [];
  if (collectionChanged) {
    ops.push({ op: 'set_variable_collection', collection });
  }
  ops.push({ op: 'set_variable', variable });

  return { ops, variable, collection };
}

export function resolveCollectionAndMode(
  doc: DocumentState,
  collectionIdOrName: string,
  modeIdOrName: string
): { collectionId: string; modeId: string } {
  const col =
    doc.variableCollections[collectionIdOrName] ??
    Object.values(doc.variableCollections).find(
      (c) => c.name === collectionIdOrName
    );
  if (!col) {
    throw new Error(`Variable collection "${collectionIdOrName}" not found.`);
  }
  const mode = col.modes.find(
    (m) => m.modeId === modeIdOrName || m.name === modeIdOrName
  );
  if (!mode) {
    throw new Error(
      `Mode "${modeIdOrName}" not found in collection "${col.name}".`
    );
  }
  return { collectionId: col.id, modeId: mode.modeId };
}

export function collectSubtreeNodeIds(
  nodes: Record<NodeId, SceneNode>,
  rootId: NodeId
): NodeId[] {
  const out: NodeId[] = [];
  const stack: NodeId[] = [rootId];
  const seen = new Set<NodeId>();
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = nodes[id];
    if (!node) continue;
    out.push(id);
    for (let i = node.childIds.length - 1; i >= 0; i -= 1) {
      stack.push(node.childIds[i]!);
    }
  }
  return out;
}

export function applyOpsToDocDraft(doc: DocumentState, ops: DocOp[]): void {
  for (const op of ops) {
    switch (op.op) {
      case 'create_node': {
        const parent = doc.nodes[op.parentId];
        if (!parent) {
          throw new Error(`Parent node "${op.parentId}" does not exist.`);
        }
        if (doc.nodes[op.node.id]) {
          throw new Error(`Duplicate node ID "${op.node.id}".`);
        }
        const newNode = cloneDocument(op.node);
        newNode.parentId = op.parentId;
        const insertIdx =
          op.index === undefined
            ? parent.childIds.length
            : Math.max(0, Math.min(op.index, parent.childIds.length));
        parent.childIds.splice(insertIdx, 0, newNode.id);
        doc.nodes[newNode.id] = newNode;
        if (newNode.type === 'PAGE') doc.pageIds = [...parent.childIds];
        if (
          (newNode.type === 'COMPONENT' || newNode.type === 'COMPONENT_SET') &&
          !doc.componentIds.includes(newNode.id)
        ) {
          doc.componentIds.push(newNode.id);
        }
        break;
      }
      case 'delete_node': {
        const target = doc.nodes[op.nodeId];
        if (!target) break;
        if (target.parentId && doc.nodes[target.parentId]) {
          const parent = doc.nodes[target.parentId]!;
          const idx = parent.childIds.indexOf(target.id);
          if (idx >= 0) parent.childIds.splice(idx, 1);
        }
        if (target.type === 'PAGE') {
          doc.pageIds = doc.pageIds.filter((id) => id !== target.id);
          if (doc.activePageId === target.id) doc.activePageId = doc.pageIds[0]!;
        }
        for (const sid of collectSubtreeNodeIds(doc.nodes, target.id)) {
          delete doc.nodes[sid];
          const compIdx = doc.componentIds.indexOf(sid);
          if (compIdx >= 0) doc.componentIds.splice(compIdx, 1);
        }
        break;
      }
      case 'update_node': {
        const node = doc.nodes[op.nodeId];
        if (!node) {
          throw new Error(`Node "${op.nodeId}" not found.`);
        }
        if (node.type === 'DOCUMENT' && typeof op.patch.activePageId === 'string') {
          doc.activePageId = op.patch.activePageId;
        }
        const rec = node as unknown as Record<string, unknown>;
        for (const [k, v] of Object.entries(op.patch)) {
          if (k === 'id' || k === 'type' || k === 'parentId' || k === 'childIds') {
            continue;
          }
          if (v === undefined) {
            delete rec[k];
          } else {
            rec[k] = cloneDocument(v);
          }
        }
        break;
      }
      case 'move_node': {
        const node = doc.nodes[op.nodeId];
        const newParent = doc.nodes[op.newParentId];
        if (!node || !newParent) {
          throw new Error(`move_node target not found (${op.nodeId} -> ${op.newParentId}).`);
        }
        if (node.parentId && doc.nodes[node.parentId]) {
          const oldParent = doc.nodes[node.parentId]!;
          const idx = oldParent.childIds.indexOf(node.id);
          if (idx >= 0) oldParent.childIds.splice(idx, 1);
        }
        const insertIdx = Math.max(0, Math.min(op.index, newParent.childIds.length));
        newParent.childIds.splice(insertIdx, 0, node.id);
        node.parentId = op.newParentId;
        break;
      }
      case 'set_variable_collection': {
        doc.variableCollections[op.collection.id] = cloneDocument(op.collection);
        break;
      }
      case 'delete_variable_collection': {
        delete doc.variableCollections[op.collectionId];
        break;
      }
      case 'set_variable': {
        doc.variables[op.variable.id] = cloneDocument(op.variable);
        break;
      }
      case 'delete_variable': {
        delete doc.variables[op.variableId];
        break;
      }
      case 'set_style': {
        doc.styles[op.style.id] = cloneDocument(op.style);
        break;
      }
      case 'delete_style': {
        delete doc.styles[op.styleId];
        break;
      }
      case 'set_asset': {
        doc.assets[op.asset.id] = cloneDocument(op.asset);
        break;
      }
      case 'delete_asset': {
        delete doc.assets[op.assetId];
        break;
      }
      case 'set_metadata': {
        const metaRecord = doc.metadata as unknown as Record<string, unknown>;
        for (const [key, val] of Object.entries(op.patch)) {
          if (
            Object.prototype.hasOwnProperty.call(op.patch, key) &&
            val === undefined
          ) {
            delete metaRecord[key];
          } else if (val !== undefined) {
            metaRecord[key] = cloneDocument(val);
          }
        }
        if (op.patch.title !== undefined) {
          const docNode = doc.nodes[doc.id];
          if (docNode) {
            docNode.name = op.patch.title;
          }
        }
        break;
      }
    }
  }
  const root = doc.nodes[doc.id];
  if (root?.type === 'DOCUMENT') {
    root.pageIds = [...doc.pageIds];
    root.activePageId = doc.activePageId;
  }
}

async function extractNodeNetworksInParentSpace(
  doc: DocumentState,
  nodeId: NodeId,
  invParentWorld: Matrix2D
): Promise<VectorNetwork[]> {
  const node = doc.nodes[nodeId];
  if (!node) return [];
  const nodeWorld = getNodeWorldMatrix(doc, nodeId);
  const toParent = multiplyMatrices(invParentWorld, nodeWorld);

  if (node.type === 'SHAPE') {
    return [transformVectorNetwork(shapeNodeToVectorNetwork(node), toParent)];
  }
  if (node.type === 'VECTOR_PATH') {
    return [transformVectorNetwork(node.network, toParent)];
  }
  if (node.type === 'BOOLEAN_OP') {
    const evaluated = await evaluateBooleanNode(doc, nodeId);
    return evaluated ? [transformVectorNetwork(evaluated, toParent)] : [];
  }
  if (node.type === 'GROUP') {
    const nets: VectorNetwork[] = [];
    for (const cid of node.childIds) {
      nets.push(...(await extractNodeNetworksInParentSpace(doc, cid, invParentWorld)));
    }
    return nets;
  }
  throw new Error(
    `Node "${nodeId}" of type "${node.type}" cannot be used in a boolean operation.`
  );
}

export async function buildBooleanOperationOps(
  doc: DocumentState,
  input: {
    nodeIds: NodeId[];
    operation: BooleanOperationKind;
    nonDestructive?: boolean;
    name?: string;
  }
): Promise<{
  ops: DocOp[];
  createdNodeIds: NodeId[];
  nonDestructive: boolean;
}> {
  const uniqueIds = Array.from(new Set(input.nodeIds)).filter((id) => {
    const node = doc.nodes[id];
    if (!node) throw new Error(`Node "${id}" not found.`);
    return node.type === 'SHAPE' || node.type === 'VECTOR_PATH' || node.type === 'BOOLEAN_OP';
  });
  if (uniqueIds.length === 0) {
    throw new Error('boolean_operation requires at least one geometry node.');
  }

  const first = doc.nodes[uniqueIds[0]!];
  if (!first || !first.parentId) {
    throw new Error(`Node "${uniqueIds[0]}" not found or has no parent.`);
  }
  const parentId = first.parentId;
  const parent = doc.nodes[parentId];
  if (!parent) {
    throw new Error(`Parent "${parentId}" not found.`);
  }

  const nonDestructive = Boolean(input.nonDestructive);
  const firstIdx = parent.childIds.indexOf(first.id);
  const insertIndex = firstIdx >= 0 ? firstIdx : parent.childIds.length;
  const parentWorld = getNodeWorldMatrix(doc, parentId);
  const invParentWorld =
    invertMatrix(parentWorld) ?? ([1, 0, 0, 1, 0, 0] as Matrix2D);

  if (nonDestructive) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const nid of uniqueIds) {
      const wb = computeNodeWorldBounds(doc, nid);
      if (wb.x < minX) minX = wb.x;
      if (wb.y < minY) minY = wb.y;
      if (wb.x + wb.width > maxX) maxX = wb.x + wb.width;
      if (wb.y + wb.height > maxY) maxY = wb.y + wb.height;
    }

    if (!Number.isFinite(minX)) {
      minX = 0;
      minY = 0;
      maxX = 100;
      maxY = 100;
    }

    const boolWorld: Matrix2D = [1, 0, 0, 1, minX, minY];
    const boolLocal = multiplyMatrices(invParentWorld, boolWorld);
    const invBoolWorld =
      invertMatrix(boolWorld) ?? ([1, 0, 0, 1, -minX, -minY] as Matrix2D);

    const boolId = createNodeId();
    const boolNode: BooleanOpNode = {
      ...createBaseNodeFields('BOOLEAN_OP', {
        id: boolId,
        name: input.name ?? `Boolean (${input.operation})`,
        parentId,
        transform: boolLocal,
        size: {
          width: Math.max(1, maxX - minX),
          height: Math.max(1, maxY - minY),
        },
        fills: cloneDocument(first.fills),
        strokes: cloneDocument(first.strokes),
        effects: cloneDocument(first.effects),
      }),
      booleanOperation: input.operation,
    };

    const ops: DocOp[] = [
      {
        op: 'create_node',
        parentId,
        index: insertIndex,
        node: boolNode,
      },
    ];

    for (let i = 0; i < uniqueIds.length; i += 1) {
      const nid = uniqueIds[i]!;
      const childWorld = getNodeWorldMatrix(doc, nid);
      const newLocal = multiplyMatrices(invBoolWorld, childWorld);
      ops.push({
        op: 'move_node',
        nodeId: nid,
        newParentId: boolId,
        index: i,
      });
      ops.push({
        op: 'update_node',
        nodeId: nid,
        patch: { transform: newLocal },
      });
    }

    return { ops, createdNodeIds: [boolId], nonDestructive: true };
  }

  // Destructive boolean conversion to editable VECTOR_PATH node(s)
  const operandNetworks: VectorNetwork[] = [];
  const participants: NodeId[] = [];
  for (const nid of uniqueIds) {
    const nets = await extractNodeNetworksInParentSpace(doc, nid, invParentWorld);
    const usable = nets.filter((net) => net.segments.length > 0);
    if (usable.length) participants.push(nid);
    operandNetworks.push(...usable);
  }

  const resultNetworks = (await booleanOperateNetworks(
    operandNetworks,
    input.operation
  )).filter((net) => net.segments.length > 0);
  if (!resultNetworks.length) {
    throw new Error('Boolean operation produced empty geometry; original nodes were preserved.');
  }

  const ops: DocOp[] = [];
  const createdNodeIds: NodeId[] = [];

  for (let i = 0; i < resultNetworks.length; i += 1) {
    const rawNet = resultNetworks[i]!;
    const bounds = getVectorNetworkBounds(rawNet);
    const shiftedNet = transformVectorNetwork(rawNet, [
      1,
      0,
      0,
      1,
      -bounds.x,
      -bounds.y,
    ]);
    const pathId = createNodeId();
    const pathNode: VectorPathNode = {
      ...createBaseNodeFields('VECTOR_PATH', {
        id: pathId,
        name:
          input.name ??
          (resultNetworks.length > 1
            ? `${input.operation} ${i + 1}`
            : `${input.operation} Path`),
        parentId,
        transform: [1, 0, 0, 1, bounds.x, bounds.y],
        size: {
          width: Math.max(0, bounds.width),
          height: Math.max(0, bounds.height),
        },
        fills: cloneDocument(first.fills),
        strokes: cloneDocument(first.strokes),
        effects: cloneDocument(first.effects),
        opacity: first.opacity,
        blendMode: first.blendMode,
      }),
      network: shiftedNet,
      fillRule: shiftedNet.regions[0]?.fillRule ?? 'nonzero',
      ...(shiftedNet.regions.some((r) => r.loops.length > 1)
        ? { isCompoundPath: true }
        : {}),
    };

    ops.push({
      op: 'create_node',
      parentId,
      index: insertIndex + i,
      node: pathNode,
    });
    createdNodeIds.push(pathId);
  }

  for (const nid of participants) {
    ops.push({ op: 'delete_node', nodeId: nid });
  }

  return { ops, createdNodeIds, nonDestructive: false };
}

export function computeOutputSummaryFromNodes(
  nodes: readonly SceneNode[],
  fallbackWidth: number,
  fallbackHeight: number
): OutputSummary {
  if (nodes.length === 0) {
    return {
      count: 0,
      bounds: { x: 0, y: 0, width: fallbackWidth, height: fallbackHeight },
    };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    const local = computeNodeLocalBounds(n);
    const rect = transformRect(n.transform, local);
    if (rect.x < minX) minX = rect.x;
    if (rect.y < minY) minY = rect.y;
    if (rect.x + rect.width > maxX) maxX = rect.x + rect.width;
    if (rect.y + rect.height > maxY) maxY = rect.y + rect.height;
  }
  const bounds: Rect =
    Number.isFinite(minX) && Number.isFinite(minY)
      ? {
          x: minX,
          y: minY,
          width: Math.max(0, maxX - minX),
          height: Math.max(0, maxY - minY),
        }
      : { x: 0, y: 0, width: fallbackWidth, height: fallbackHeight };
  return { count: nodes.length, bounds };
}

export interface CreateProceduralInput extends LayoutNodePropsInput {
  id?: string;
  parentId?: string;
  name?: string;
  generatorType: GeneratorType;
  seed?: number;
  params?: Record<string, unknown>;
  width?: number;
  height?: number;
  size?: { width: number; height: number };
  x?: number;
  y?: number;
  lockSeed?: boolean;
  opacity?: number;
  blendMode?: BlendMode;
  index?: number;
}

export function buildProceduralNode(input: CreateProceduralInput): ProceduralNode {
  const width = Math.max(1, input.size?.width ?? input.width ?? 480);
  const height = Math.max(1, input.size?.height ?? input.height ?? 480);
  const seed = Math.round(input.seed ?? 1337);
  const defaults = getGeneratorDefaultParams(input.generatorType);
  const params = {
    ...defaults,
    ...(input.params ? cloneDocument(input.params) : {}),
  };

  const node: ProceduralNode = {
    ...createBaseNodeFields('PROCEDURAL', {
      id: input.id ?? createNodeId(),
      name: input.name ?? getGeneratorLabel(input.generatorType, 'en-US'),
      parentId: input.parentId ?? null,
      transform: [1, 0, 0, 1, input.x ?? 0, input.y ?? 0],
      size: { width, height },
      opacity: input.opacity ?? 1,
      blendMode: input.blendMode ?? 'NORMAL',
      ...extractLayoutBaseFields(input),
    }),
    generatorType: input.generatorType,
    seed,
    params,
    lockSeed: input.lockSeed ?? true,
  };

  const previewNodes = evaluateProceduralNode(node);
  node.outputSummary = computeOutputSummaryFromNodes(previewNodes, width, height);
  return node;
}

export function resolveNodeGraphTemplateByNameOrId(
  nameOrId: string
): NodeGraphTemplate | undefined {
  const direct = getNodeGraphTemplate(nameOrId);
  if (direct) return direct;
  const lower = nameOrId.trim().toLowerCase();
  return listNodeGraphTemplates().find(
    (t) => t.id.toLowerCase() === lower || t.name.toLowerCase() === lower
  );
}

export interface CreateNodeGraphInput extends LayoutNodePropsInput {
  id?: string;
  parentId?: string;
  name?: string;
  template?: string;
  graph?: VisualNodeGraph;
  exposedParams?: Record<string, unknown>;
  seed?: number;
  width?: number;
  height?: number;
  size?: { width: number; height: number };
  x?: number;
  y?: number;
  opacity?: number;
  blendMode?: BlendMode;
  index?: number;
}

export function buildNodeGraphNode(input: CreateNodeGraphInput): NodeGraphNode {
  const tpl = input.template
    ? resolveNodeGraphTemplateByNameOrId(input.template)
    : undefined;

  if (input.template && !tpl) {
    const validNames = listNodeGraphTemplates()
      .map((t) => `"${t.name}" (${t.id})`)
      .join(', ');
    throw new Error(
      `NodeGraph template "${input.template}" not found. Available templates: ${validNames}`
    );
  }

  const graph = input.graph
    ? cloneDocument(input.graph)
    : tpl
      ? cloneDocument(tpl.graph)
      : undefined;

  if (!graph) {
    throw new Error('Either graph or template must be provided to create_node_graph.');
  }

  const compiled = compileNodeGraph(graph, { requireSceneOutput: false });
  if (!compiled.validation.ok) {
    const msg = compiled.validation.errors
      .map((e) => `[${e.code}] ${e.message}`)
      .join('; ');
    throw new Error(`Invalid node graph: ${msg}`);
  }

  const width = Math.max(
    1,
    input.size?.width ?? input.width ?? tpl?.width ?? 480
  );
  const height = Math.max(
    1,
    input.size?.height ?? input.height ?? tpl?.height ?? 480
  );
  const seed = Math.round(input.seed ?? tpl?.seed ?? 1337);
  const exposedParams = {
    ...(tpl?.exposedParams ? cloneDocument(tpl.exposedParams) : {}),
    ...(input.exposedParams ? cloneDocument(input.exposedParams) : {}),
  };

  return {
    ...createBaseNodeFields('NODE_GRAPH', {
      id: input.id ?? createNodeId(),
      name: input.name ?? tpl?.name ?? 'Node Graph',
      parentId: input.parentId ?? null,
      transform: [1, 0, 0, 1, input.x ?? 0, input.y ?? 0],
      size: { width, height },
      opacity: input.opacity ?? 1,
      blendMode: input.blendMode ?? 'NORMAL',
      ...extractLayoutBaseFields(input),
    }),
    graph,
    exposedParams,
    seed,
  };
}

export interface PrintTextureLayerInputLike {
  id?: string;
  kind: PrintTextureKind;
  visible?: boolean;
  scale?: number;
  density?: number;
  intensity?: number;
  angle?: number;
  angleDeg?: number;
  seed?: number;
  inkColors?: Array<unknown>;
  blendMode?: BlendMode;
}

export function normalizePrintTextureLayersInput(
  layers: readonly PrintTextureLayerInputLike[]
): PrintTextureLayer[] {
  return layers.map((layer, idx) => {
    const normalizedInkColors = Array.isArray(layer.inkColors)
      ? layer.inkColors.map((c) => normalizeColorInput(c))
      : undefined;

    return createDefaultPrintTextureLayer(layer.kind, {
      id: layer.id ?? `pt-${layer.kind}-${idx + 1}`,
      visible: layer.visible,
      scale: layer.scale,
      density: layer.density,
      intensity: layer.intensity,
      angle: layer.angle,
      angleDeg: layer.angleDeg,
      seed: layer.seed,
      blendMode: layer.blendMode,
      ...(normalizedInkColors !== undefined
        ? { inkColors: normalizedInkColors }
        : {}),
    });
  });
}

export function mergeImageAdjustmentsInput(
  existing: ImageAdjustments,
  patch: Partial<Omit<ImageAdjustments, 'levels' | 'curves'>> & {
    levels?: Partial<ImageAdjustments['levels']>;
    curves?: Partial<ImageAdjustments['curves']>;
  }
): ImageAdjustments {
  return {
    exposure: patch.exposure ?? existing.exposure,
    contrast: patch.contrast ?? existing.contrast,
    hue: patch.hue ?? existing.hue,
    saturation: patch.saturation ?? existing.saturation,
    temperature: patch.temperature ?? existing.temperature,
    tint: patch.tint ?? existing.tint,
    grayscale: patch.grayscale ?? existing.grayscale,
    levels: patch.levels
      ? {
          black: patch.levels.black ?? existing.levels.black,
          gamma: patch.levels.gamma ?? existing.levels.gamma,
          white: patch.levels.white ?? existing.levels.white,
        }
      : cloneDocument(existing.levels),
    curves: patch.curves
      ? {
          master: patch.curves.master
            ? cloneDocument(patch.curves.master)
            : cloneDocument(existing.curves.master),
          ...(patch.curves.r !== undefined
            ? { r: cloneDocument(patch.curves.r) }
            : existing.curves.r !== undefined
              ? { r: cloneDocument(existing.curves.r) }
              : {}),
          ...(patch.curves.g !== undefined
            ? { g: cloneDocument(patch.curves.g) }
            : existing.curves.g !== undefined
              ? { g: cloneDocument(existing.curves.g) }
              : {}),
          ...(patch.curves.b !== undefined
            ? { b: cloneDocument(patch.curves.b) }
            : existing.curves.b !== undefined
              ? { b: cloneDocument(existing.curves.b) }
              : {}),
        }
      : cloneDocument(existing.curves),
    sharpen: patch.sharpen ?? existing.sharpen,
  };
}
