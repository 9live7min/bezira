import {
  createBaseNodeFields,
  type BlendMode,
  type ColorRGBA,
  type GradientStop,
  type Matrix2D,
  type NodeId,
  type Paint,
  type Point,
  type ShapeKind,
  type ShapeNode,
  type Stroke,
  type VectorNetwork,
  type VectorPathNode,
  type VectorSegment,
  type VectorVertex,
} from '@vector/core-doc';
import {
  clamp01,
  interpolateColors,
  oklchToRgba,
  parseColor,
} from '@vector/effects';
import { composeMatrix, getVectorNetworkBounds } from '@vector/geometry';
import { hashSeed, mulberry32 } from './prng.js';
import type { RgbaImageSampler, RgbaSampleSource } from './types.js';

export function paramNumber(
  params: Record<string, unknown>,
  key: string,
  fallback: number,
  min = -Infinity,
  max = Infinity
): number {
  const raw = params[key];
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function paramInt(
  params: Record<string, unknown>,
  key: string,
  fallback: number,
  min = -Infinity,
  max = Infinity
): number {
  return Math.round(paramNumber(params, key, fallback, min, max));
}

export function paramBool(
  params: Record<string, unknown>,
  key: string,
  fallback: boolean
): boolean {
  const raw = params[key];
  if (typeof raw === 'boolean') return raw;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return fallback;
}

export function paramString(
  params: Record<string, unknown>,
  key: string,
  fallback: string
): string {
  const raw = params[key];
  return typeof raw === 'string' && raw.length > 0 ? raw : fallback;
}

export function paramColor(
  params: Record<string, unknown>,
  key: string,
  fallback: ColorRGBA
): ColorRGBA {
  const raw = params[key];
  if (typeof raw === 'string') {
    const parsed = parseColor(raw);
    if (parsed) return parsed;
  } else if (raw && typeof raw === 'object') {
    const obj = raw as Partial<ColorRGBA>;
    if (
      typeof obj.r === 'number' &&
      typeof obj.g === 'number' &&
      typeof obj.b === 'number'
    ) {
      return {
        r: clamp01(obj.r),
        g: clamp01(obj.g),
        b: clamp01(obj.b),
        a: clamp01(obj.a ?? 1),
      };
    }
  }
  return fallback;
}

export function makePalette(
  seed: number,
  params: Record<string, unknown>,
  count = 5
): ColorRGBA[] {
  const rawPalette = params.palette;
  if (Array.isArray(rawPalette) && rawPalette.length > 0) {
    const parsed: ColorRGBA[] = [];
    for (const item of rawPalette) {
      if (typeof item === 'string') {
        const c = parseColor(item);
        if (c) parsed.push(c);
      } else if (item && typeof item === 'object') {
        const obj = item as Partial<ColorRGBA>;
        if (
          typeof obj.r === 'number' &&
          typeof obj.g === 'number' &&
          typeof obj.b === 'number'
        ) {
          parsed.push({
            r: clamp01(obj.r),
            g: clamp01(obj.g),
            b: clamp01(obj.b),
            a: clamp01(obj.a ?? 1),
          });
        }
      }
    }
    if (parsed.length > 0) return parsed;
  }

  const primary = params.primaryColor
    ? paramColor(params, 'primaryColor', { r: 0.2, g: 0.5, b: 0.95, a: 1 })
    : undefined;
  const secondary = params.secondaryColor
    ? paramColor(params, 'secondaryColor', { r: 0.95, g: 0.32, b: 0.5, a: 1 })
    : undefined;
  if (primary && secondary) {
    const out: ColorRGBA[] = [];
    for (let i = 0; i < count; i += 1) {
      const t = count <= 1 ? 0 : i / (count - 1);
      out.push(interpolateColors(primary, secondary, t, 'oklab'));
    }
    return out;
  }

  const rng = mulberry32(hashSeed(seed, 'palette'));
  const baseHue = paramNumber(params, 'baseHue', rng() * 360, 0, 360);
  const hueSpan = paramNumber(params, 'hueSpan', 140, 10, 360);
  const colors: ColorRGBA[] = [];
  for (let i = 0; i < count; i += 1) {
    const t = count <= 1 ? 0 : i / (count - 1);
    const h = (baseHue + t * hueSpan + rng() * 14) % 360;
    const l = 0.45 + 0.32 * Math.sin(t * Math.PI * 0.85 + 0.2);
    const c = 0.14 + 0.08 * (1 - Math.abs(t - 0.5));
    colors.push(oklchToRgba({ l, c, h, alpha: 1 }));
  }
  return colors;
}

export function samplePaletteColor(
  palette: readonly ColorRGBA[],
  t: number
): ColorRGBA {
  if (palette.length === 0) return { r: 0.3, g: 0.5, b: 0.9, a: 1 };
  if (palette.length === 1) return palette[0]!;
  const u = clamp01(t) * (palette.length - 1);
  const idx = Math.min(palette.length - 2, Math.floor(u));
  const localT = u - idx;
  return interpolateColors(palette[idx]!, palette[idx + 1]!, localT, 'oklab');
}

export function makeSolidFill(
  color: ColorRGBA,
  id = 'fill_0',
  opacity = 1,
  blendMode: BlendMode = 'NORMAL'
): Paint {
  return {
    id,
    type: 'SOLID',
    visible: true,
    opacity: clamp01(opacity),
    blendMode,
    color: {
      r: clamp01(color.r),
      g: clamp01(color.g),
      b: clamp01(color.b),
      a: clamp01(color.a),
    },
  };
}

export function makeLinearGradientFill(
  stops: GradientStop[],
  start: Point = { x: 0, y: 0 },
  end: Point = { x: 1, y: 1 },
  id = 'fill_grad',
  opacity = 1,
  blendMode: BlendMode = 'NORMAL'
): Paint {
  return {
    id,
    type: 'GRADIENT_LINEAR',
    visible: true,
    opacity: clamp01(opacity),
    blendMode,
    stops,
    handlePositions: [start, end, { x: end.x, y: start.y }],
  };
}

export function makeRadialGradientFill(
  stops: GradientStop[],
  center: Point = { x: 0.5, y: 0.5 },
  edge: Point = { x: 1, y: 0.5 },
  widthPt: Point = { x: 0.5, y: 1 },
  id = 'fill_rad',
  opacity = 1,
  blendMode: BlendMode = 'NORMAL'
): Paint {
  return {
    id,
    type: 'GRADIENT_RADIAL',
    visible: true,
    opacity: clamp01(opacity),
    blendMode,
    stops,
    handlePositions: [center, edge, widthPt],
  };
}

export function makeStroke(
  color: ColorRGBA,
  weight = 1.5,
  id = 'stroke_0',
  opacity = 1,
  dashPattern: number[] = []
): Stroke {
  return {
    id,
    visible: true,
    paints: [makeSolidFill(color, `${id}_paint`, opacity)],
    weight: Math.max(0, weight),
    align: 'CENTER',
    cap: 'ROUND',
    join: 'ROUND',
    miterLimit: 4,
    dashPattern,
    dashOffset: 0,
  };
}

/**
 * Converts a polyline (list of points) into a clean VectorNetwork.
 * Points are stored relative to local origin (0,0) unless normalized.
 */
export function polylineToVectorNetwork(
  points: readonly Point[],
  closed = false,
  fillRule: 'nonzero' | 'evenodd' = 'nonzero'
): VectorNetwork {
  if (points.length < 2) {
    return { vertices: [], segments: [], regions: [] };
  }

  const vertices: VectorVertex[] = points.map((pt, idx) => ({
    id: `v_${idx}`,
    x: pt.x,
    y: pt.y,
    handleMirroring: 'NONE',
  }));

  const segments: VectorSegment[] = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    segments.push({
      id: `s_${i}`,
      start: `v_${i}`,
      end: `v_${i + 1}`,
    });
  }

  if (closed && points.length >= 3) {
    segments.push({
      id: `s_${segments.length}`,
      start: `v_${points.length - 1}`,
      end: 'v_0',
    });
    return {
      vertices,
      segments,
      regions: [{ fillRule, loops: [segments.map((s) => s.id)] }],
    };
  }

  return { vertices, segments, regions: [] };
}

/**
 * Builds a multi-loop VectorNetwork (e.g. shapes with cutout holes).
 */
export function multiLoopToVectorNetwork(
  loops: readonly (readonly Point[])[],
  fillRule: 'nonzero' | 'evenodd' = 'evenodd'
): VectorNetwork {
  const vertices: VectorVertex[] = [];
  const segments: VectorSegment[] = [];
  const regionLoops: string[][] = [];

  for (const loopPts of loops) {
    if (loopPts.length < 3) continue;
    const baseV = vertices.length;
    const loopSegIds: string[] = [];

    for (let i = 0; i < loopPts.length; i += 1) {
      vertices.push({
        id: `v_${baseV + i}`,
        x: loopPts[i]!.x,
        y: loopPts[i]!.y,
        handleMirroring: 'NONE',
      });
    }

    for (let i = 0; i < loopPts.length; i += 1) {
      const segId = `s_${segments.length}`;
      segments.push({
        id: segId,
        start: `v_${baseV + i}`,
        end: `v_${baseV + ((i + 1) % loopPts.length)}`,
      });
      loopSegIds.push(segId);
    }

    regionLoops.push(loopSegIds);
  }

  return {
    vertices,
    segments,
    regions: regionLoops.length > 0 ? [{ fillRule, loops: regionLoops }] : [],
  };
}

/**
 * Fits a smooth Catmull-Rom spline through points as cubic Bezier segments in a VectorNetwork.
 */
export function catmullRomToVectorNetwork(
  points: readonly Point[],
  closed = false,
  tension = 0.5,
  fillRule: 'nonzero' | 'evenodd' = 'nonzero'
): VectorNetwork {
  const n = points.length;
  if (n < 2) return { vertices: [], segments: [], regions: [] };
  if (n === 2) return polylineToVectorNetwork(points, false, fillRule);

  const vertices: VectorVertex[] = points.map((pt, idx) => ({
    id: `v_${idx}`,
    x: pt.x,
    y: pt.y,
    handleMirroring: 'ANGLE_AND_LENGTH',
  }));

  const segments: VectorSegment[] = [];
  const segCount = closed ? n : n - 1;
  const k = tension / 3;

  const ptAt = (idx: number): Point => {
    if (closed) {
      return points[((idx % n) + n) % n]!;
    }
    if (idx < 0) return points[0]!;
    if (idx >= n) return points[n - 1]!;
    return points[idx]!;
  };

  for (let i = 0; i < segCount; i += 1) {
    const p0 = ptAt(i - 1);
    const p1 = ptAt(i);
    const p2 = ptAt(i + 1);
    const p3 = ptAt(i + 2);

    const t1 = {
      x: (p2.x - p0.x) * k,
      y: (p2.y - p0.y) * k,
    };
    const t2 = {
      x: -(p3.x - p1.x) * k,
      y: -(p3.y - p1.y) * k,
    };

    segments.push({
      id: `s_${i}`,
      start: `v_${i}`,
      end: `v_${(i + 1) % n}`,
      tangentStart: t1,
      tangentEnd: t2,
    });
  }

  return {
    vertices,
    segments,
    regions: closed
      ? [{ fillRule, loops: [segments.map((s) => s.id)] }]
      : [],
  };
}

/**
 * Normalizes a VectorNetwork so its bounding box starts at (0, 0) and places
 * its offset into node.transform (tx, ty) and node.size accurately.
 */
export function buildVectorPathNode(options: {
  id: NodeId;
  name: string;
  parentId?: NodeId | null;
  network: VectorNetwork;
  fillRule?: 'nonzero' | 'evenodd';
  fills?: Paint[];
  strokes?: Stroke[];
  opacity?: number;
  blendMode?: BlendMode;
  transform?: Matrix2D;
  normalizeToBounds?: boolean;
}): VectorPathNode {
  const {
    id,
    name,
    parentId = null,
    network,
    fillRule = 'nonzero',
    fills = [],
    strokes = [],
    opacity = 1,
    blendMode = 'NORMAL',
    transform,
    normalizeToBounds = true,
  } = options;

  let finalNetwork = network;
  let finalTransform: Matrix2D = transform ?? [1, 0, 0, 1, 0, 0];
  const rawBounds = getVectorNetworkBounds(network);

  if (
    normalizeToBounds &&
    network.vertices.length > 0 &&
    !transform &&
    (Math.abs(rawBounds.x) > 1e-6 || Math.abs(rawBounds.y) > 1e-6)
  ) {
    finalNetwork = {
      vertices: network.vertices.map((v) => ({
        ...v,
        x: v.x - rawBounds.x,
        y: v.y - rawBounds.y,
      })),
      segments: network.segments,
      regions: network.regions,
    };
    finalTransform = [1, 0, 0, 1, rawBounds.x, rawBounds.y];
  }

  return {
    ...createBaseNodeFields('VECTOR_PATH', {
      id,
      name,
      parentId,
      transform: finalTransform,
      size: {
        width: Math.max(1, rawBounds.width),
        height: Math.max(1, rawBounds.height),
      },
      fills,
      strokes,
      opacity: clamp01(opacity),
      blendMode,
    }),
    network: finalNetwork,
    fillRule,
  };
}

export function buildShapeNode(options: {
  id: NodeId;
  name: string;
  parentId?: NodeId | null;
  shapeKind: ShapeKind;
  x: number;
  y: number;
  width: number;
  height: number;
  rotationRad?: number;
  fills?: Paint[];
  strokes?: Stroke[];
  opacity?: number;
  blendMode?: BlendMode;
  cornerRadii?: [number, number, number, number];
  pointCount?: number;
  innerRadius?: number;
}): ShapeNode {
  const w = Math.max(0.5, options.width);
  const h = Math.max(0.5, options.height);
  const rot = options.rotationRad ?? 0;
  const transform: Matrix2D =
    Math.abs(rot) > 1e-6
      ? composeMatrix({
          tx: options.x,
          ty: options.y,
          rotation: rot,
          originX: w * 0.5,
          originY: h * 0.5,
        })
      : [1, 0, 0, 1, options.x, options.y];

  return {
    ...createBaseNodeFields('SHAPE', {
      id: options.id,
      name: options.name,
      parentId: options.parentId ?? null,
      transform,
      size: { width: w, height: h },
      fills: options.fills ?? [],
      strokes: options.strokes ?? [],
      opacity: clamp01(options.opacity ?? 1),
      blendMode: options.blendMode ?? 'NORMAL',
    }),
    shapeKind: options.shapeKind,
    ...(options.cornerRadii ? { cornerRadii: options.cornerRadii } : {}),
    ...(options.pointCount !== undefined
      ? { pointCount: Math.max(3, Math.round(options.pointCount)) }
      : {}),
    ...(options.innerRadius !== undefined
      ? { innerRadius: clamp01(options.innerRadius) }
      : {}),
  };
}

/**
 * Sample an RgbaSampleSource or RgbaImageSampler at normalized UV in [0, 1].
 */
export function sampleRgbaSource(
  source: RgbaSampleSource | RgbaImageSampler | undefined,
  u: number,
  v: number,
  fallbackNoise?: (x: number, y: number) => number
): ColorRGBA {
  const cu = clamp01(u);
  const cv = clamp01(v);

  if (typeof source === 'function') {
    const c = source(cu, cv);
    return {
      r: clamp01(c.r),
      g: clamp01(c.g),
      b: clamp01(c.b),
      a: clamp01(c.a),
    };
  }

  if (source && 'sample' in source && typeof source.sample === 'function') {
    const c = source.sample(cu, cv);
    return {
      r: clamp01(c.r),
      g: clamp01(c.g),
      b: clamp01(c.b),
      a: clamp01(c.a),
    };
  }

  if (source && 'data' in source && source.width > 0 && source.height > 0) {
    const px = Math.min(source.width - 1, Math.floor(cu * source.width));
    const py = Math.min(source.height - 1, Math.floor(cv * source.height));
    const idx = (py * source.width + px) * 4;
    if (idx + 3 < source.data.length) {
      return {
        r: (source.data[idx] ?? 0) / 255,
        g: (source.data[idx + 1] ?? 0) / 255,
        b: (source.data[idx + 2] ?? 0) / 255,
        a: (source.data[idx + 3] ?? 255) / 255,
      };
    }
  }

  // Procedural fallback field
  const n1 = fallbackNoise
    ? fallbackNoise(cu * 3.2, cv * 3.2)
    : Math.sin(cu * Math.PI * 2) * Math.cos(cv * Math.PI * 2);
  const n2 = fallbackNoise
    ? fallbackNoise(cu * 3.2 + 13.7, cv * 3.2 - 7.1)
    : Math.cos((cu + cv) * Math.PI * 2);
  const dx = cu - 0.5;
  const dy = cv - 0.5;
  const radial = Math.max(0, 1 - Math.hypot(dx, dy) * 1.6);
  const l = clamp01(0.42 + 0.35 * n1 + 0.23 * radial);
  const c = clamp01(0.12 + 0.1 * (0.5 + 0.5 * n2));
  const h = (((cu * 180 + cv * 140 + n2 * 60) % 360) + 360) % 360;
  return oklchToRgba({ l, c, h, alpha: 1 });
}

export function colorLuminance(c: ColorRGBA): number {
  return clamp01(0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b);
}
