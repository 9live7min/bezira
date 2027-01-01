import type {
  BlendMode,
  ColorRGBA,
  FreeformControlPoint,
  GradientStop,
  Matrix2D,
  Paint,
  Point,
  Stroke,
  StrokeWidthSample,
} from '@vector/core-doc';
import {
  clamp01,
  normalizeColorRGBA,
  oklchToRgba,
  rgbaToCssRgb,
  rgbaToHex,
  rgbaToOklch,
} from './color.js';

export type StandardGradientPaint = Extract<Paint, { stops: GradientStop[] }>;

export interface ResolvedGradientStop {
  position: number;
  color: ColorRGBA;
  cssColor: string;
  boundVariableId?: string;
}

export interface LinearGradientEndpoints {
  start: Point;
  end: Point;
  length: number;
  angleDeg: number;
}

export interface RadialGradientGeometry {
  center: Point;
  end: Point;
  widthHandle: Point;
  radius: number;
  radiusX: number;
  radiusY: number;
  angleRad: number;
}

export type ResolvedPaint =
  | {
      id: string;
      type: 'SOLID';
      visible: boolean;
      opacity: number;
      blendMode: BlendMode;
      color: ColorRGBA;
      css: string;
    }
  | {
      id: string;
      type: 'GRADIENT_LINEAR';
      visible: boolean;
      opacity: number;
      blendMode: BlendMode;
      stops: ResolvedGradientStop[];
      endpoints: LinearGradientEndpoints;
      css: string;
    }
  | {
      id: string;
      type: 'GRADIENT_RADIAL' | 'GRADIENT_ANGULAR' | 'GRADIENT_DIAMOND';
      visible: boolean;
      opacity: number;
      blendMode: BlendMode;
      stops: ResolvedGradientStop[];
      geometry: RadialGradientGeometry;
      css: string;
    }
  | {
      id: string;
      type: 'GRADIENT_FREEFORM';
      visible: boolean;
      opacity: number;
      blendMode: BlendMode;
      mode: 'MESH' | 'FREEFORM' | 'RIBBON' | 'ALONG_PATH';
      points: Array<FreeformControlPoint & { effectiveColor: ColorRGBA }>;
      css: string;
    }
  | {
      id: string;
      type: 'IMAGE';
      visible: boolean;
      opacity: number;
      blendMode: BlendMode;
      assetId: string;
      scaleMode: 'FILL' | 'FIT' | 'CROP' | 'TILE';
      imageTransform?: Matrix2D;
      css: string;
    };

export interface StrokeBoundsExpansion {
  innerOffset: number;
  outerOffset: number;
}

export interface ResolvedStroke {
  id: string;
  visible: boolean;
  weight: number;
  align: 'INSIDE' | 'CENTER' | 'OUTSIDE';
  cap: 'NONE' | 'ROUND' | 'SQUARE';
  join: 'MITER' | 'ROUND' | 'BEVEL';
  miterLimit: number;
  dashPattern: number[];
  dashOffset: number;
  widthProfile?: StrokeWidthSample[];
  paints: ResolvedPaint[];
  primaryCss: string;
  boundsExpansion: StrokeBoundsExpansion;
}

export function applyOpacityToColor(color: ColorRGBA, opacity: number): ColorRGBA {
  const norm = normalizeColorRGBA(color);
  return {
    ...norm,
    a: clamp01(norm.a * clamp01(opacity)),
  };
}

export function resolveGradientStops(
  stops: GradientStop[],
  opacity = 1
): ResolvedGradientStop[] {
  const alphaScale = clamp01(opacity);
  const resolved = stops.map((stop) => {
    const color = applyOpacityToColor(stop.color, alphaScale);
    return {
      position: clamp01(stop.position),
      color,
      cssColor: rgbaToCssRgb(color),
      ...(stop.boundVariableId !== undefined
        ? { boundVariableId: stop.boundVariableId }
        : {}),
    };
  });
  resolved.sort((a, b) => a.position - b.position);
  return resolved;
}

export function getLinearGradientEndpoints(
  paint: StandardGradientPaint,
  width: number,
  height: number
): LinearGradientEndpoints {
  const safeW = Number.isFinite(width) && width > 0 ? width : 100;
  const safeH = Number.isFinite(height) && height > 0 ? height : 100;

  const h0 = paint.handlePositions[0] ?? { x: 0, y: 0.5 };
  const h1 = paint.handlePositions[1] ?? { x: 1, y: 0.5 };

  const start: Point = { x: h0.x * safeW, y: h0.y * safeH };
  const end: Point = { x: h1.x * safeW, y: h1.y * safeH };
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.hypot(dx, dy);
  const angleDeg =
    length < 1e-6 ? 90 : (((Math.atan2(dy, dx) * 180) / Math.PI + 90) % 360 + 360) % 360;

  return { start, end, length, angleDeg };
}

export function getRadialGradientGeometry(
  paint: StandardGradientPaint,
  width: number,
  height: number
): RadialGradientGeometry {
  const safeW = Number.isFinite(width) && width > 0 ? width : 100;
  const safeH = Number.isFinite(height) && height > 0 ? height : 100;

  const h0 = paint.handlePositions[0] ?? { x: 0.5, y: 0.5 };
  const h1 = paint.handlePositions[1] ?? { x: 1, y: 0.5 };
  const h2 = paint.handlePositions[2] ?? { x: 0.5, y: 1 };

  const center: Point = { x: h0.x * safeW, y: h0.y * safeH };
  const end: Point = { x: h1.x * safeW, y: h1.y * safeH };
  const widthHandle: Point = { x: h2.x * safeW, y: h2.y * safeH };

  const rawRx = Math.hypot(end.x - center.x, end.y - center.y);
  const radiusX = rawRx > 1e-6 ? rawRx : Math.max(safeW, safeH) * 0.5;
  const rawRy = Math.hypot(widthHandle.x - center.x, widthHandle.y - center.y);
  const radiusY = rawRy > 1e-6 ? rawRy : radiusX;
  const angleRad = rawRx > 1e-6 ? Math.atan2(end.y - center.y, end.x - center.x) : 0;

  return {
    center,
    end,
    widthHandle,
    radius: Math.max(radiusX, radiusY),
    radiusX,
    radiusY,
    angleRad,
  };
}

function formatCssStopList(stops: ResolvedGradientStop[]): string {
  if (stops.length === 0) {
    return 'rgba(0, 0, 0, 0) 0%, rgba(0, 0, 0, 0) 100%';
  }
  if (stops.length === 1) {
    const only = stops[0]!;
    return `${only.cssColor} 0%, ${only.cssColor} 100%`;
  }
  return stops
    .map((s) => `${s.cssColor} ${Number((s.position * 100).toFixed(2))}%`)
    .join(', ');
}

export function paintToCss(
  paint: Paint,
  bounds: { width: number; height: number } = { width: 100, height: 100 }
): string {
  if (!paint.visible) return 'none';

  switch (paint.type) {
    case 'SOLID': {
      return rgbaToCssRgb(applyOpacityToColor(paint.color, paint.opacity));
    }
    case 'GRADIENT_LINEAR': {
      const stops = resolveGradientStops(paint.stops, paint.opacity);
      const { angleDeg } = getLinearGradientEndpoints(
        paint,
        bounds.width,
        bounds.height
      );
      return `linear-gradient(${Number(angleDeg.toFixed(2))}deg, ${formatCssStopList(stops)})`;
    }
    case 'GRADIENT_RADIAL': {
      const stops = resolveGradientStops(paint.stops, paint.opacity);
      const h0 = paint.handlePositions[0] ?? { x: 0.5, y: 0.5 };
      const cx = Number((h0.x * 100).toFixed(2));
      const cy = Number((h0.y * 100).toFixed(2));
      return `radial-gradient(circle at ${cx}% ${cy}%, ${formatCssStopList(stops)})`;
    }
    case 'GRADIENT_ANGULAR': {
      const stops = resolveGradientStops(paint.stops, paint.opacity);
      const geom = getRadialGradientGeometry(paint, bounds.width, bounds.height);
      const h0 = paint.handlePositions[0] ?? { x: 0.5, y: 0.5 };
      const cx = Number((h0.x * 100).toFixed(2));
      const cy = Number((h0.y * 100).toFixed(2));
      const fromDeg = Number(
        ((((geom.angleRad * 180) / Math.PI + 90) % 360 + 360) % 360).toFixed(2)
      );
      return `conic-gradient(from ${fromDeg}deg at ${cx}% ${cy}%, ${formatCssStopList(stops)})`;
    }
    case 'GRADIENT_DIAMOND': {
      const stops = resolveGradientStops(paint.stops, paint.opacity);
      const h0 = paint.handlePositions[0] ?? { x: 0.5, y: 0.5 };
      const cx = Number((h0.x * 100).toFixed(2));
      const cy = Number((h0.y * 100).toFixed(2));
      return `radial-gradient(farthest-corner at ${cx}% ${cy}%, ${formatCssStopList(stops)})`;
    }
    case 'GRADIENT_FREEFORM': {
      const pts =
        paint.points.length > 0
          ? paint.points
          : (paint.meshGrid?.vertices ?? []).map((v, idx) => ({
              id: `mesh-${idx}`,
              x: v.x,
              y: v.y,
              color: v.color,
              radius: 0.5,
              strength: 1,
            }));
      if (pts.length === 0) return 'none';
      const layers = pts.slice(0, 8).map((pt) => {
        const eff = applyOpacityToColor(pt.color, paint.opacity);
        const transparent = { ...eff, a: 0 };
        const px = Number((clamp01(pt.x) * 100).toFixed(2));
        const py = Number((clamp01(pt.y) * 100).toFixed(2));
        const rad = Number((Math.max(0.15, pt.radius) * 100).toFixed(2));
        return `radial-gradient(circle at ${px}% ${py}%, ${rgbaToCssRgb(eff)} 0%, ${rgbaToCssRgb(transparent)} ${rad}%)`;
      });
      return layers.join(', ');
    }
    case 'IMAGE': {
      return `url("asset://${paint.assetId}")`;
    }
  }
}

export function resolvePaint(
  paint: Paint,
  bounds: { width: number; height: number } = { width: 100, height: 100 }
): ResolvedPaint {
  const opacity = clamp01(paint.opacity);
  const css = paintToCss(paint, bounds);

  switch (paint.type) {
    case 'SOLID':
      return {
        id: paint.id,
        type: 'SOLID',
        visible: paint.visible,
        opacity,
        blendMode: paint.blendMode,
        color: applyOpacityToColor(paint.color, opacity),
        css,
      };
    case 'GRADIENT_LINEAR':
      return {
        id: paint.id,
        type: 'GRADIENT_LINEAR',
        visible: paint.visible,
        opacity,
        blendMode: paint.blendMode,
        stops: resolveGradientStops(paint.stops, opacity),
        endpoints: getLinearGradientEndpoints(paint, bounds.width, bounds.height),
        css,
      };
    case 'GRADIENT_RADIAL':
    case 'GRADIENT_ANGULAR':
    case 'GRADIENT_DIAMOND':
      return {
        id: paint.id,
        type: paint.type,
        visible: paint.visible,
        opacity,
        blendMode: paint.blendMode,
        stops: resolveGradientStops(paint.stops, opacity),
        geometry: getRadialGradientGeometry(paint, bounds.width, bounds.height),
        css,
      };
    case 'GRADIENT_FREEFORM':
      return {
        id: paint.id,
        type: 'GRADIENT_FREEFORM',
        visible: paint.visible,
        opacity,
        blendMode: paint.blendMode,
        mode: paint.mode,
        points: paint.points.map((pt) => ({
          ...pt,
          effectiveColor: applyOpacityToColor(pt.color, opacity),
        })),
        css,
      };
    case 'IMAGE':
      return {
        id: paint.id,
        type: 'IMAGE',
        visible: paint.visible,
        opacity,
        blendMode: paint.blendMode,
        assetId: paint.assetId,
        scaleMode: paint.scaleMode,
        ...(paint.imageTransform !== undefined
          ? { imageTransform: paint.imageTransform }
          : {}),
        css,
      };
  }
}

export function getStrokeBoundsExpansion(stroke: Stroke): StrokeBoundsExpansion {
  if (!stroke.visible || stroke.weight <= 0) {
    return { innerOffset: 0, outerOffset: 0 };
  }
  const weight = Math.max(0, stroke.weight);
  switch (stroke.align) {
    case 'INSIDE':
      return { innerOffset: weight, outerOffset: 0 };
    case 'OUTSIDE':
      return { innerOffset: 0, outerOffset: weight };
    case 'CENTER':
      return { innerOffset: weight * 0.5, outerOffset: weight * 0.5 };
  }
}

export function resolveStroke(
  stroke: Stroke,
  bounds: { width: number; height: number } = { width: 100, height: 100 }
): ResolvedStroke {
  const weight = Number.isFinite(stroke.weight) ? Math.max(0, stroke.weight) : 0;
  const miterLimit = Number.isFinite(stroke.miterLimit)
    ? Math.max(1, stroke.miterLimit)
    : 4;
  const dashPattern = stroke.dashPattern
    .map((d) => (Number.isFinite(d) && d >= 0 ? d : 0))
    .filter((d) => d >= 0);
  const dashOffset = Number.isFinite(stroke.dashOffset) ? stroke.dashOffset : 0;

  const visiblePaints = stroke.paints
    .filter((p) => p.visible)
    .map((p) => resolvePaint(p, bounds));

  const primaryCss = visiblePaints[0]?.css ?? 'none';

  return {
    id: stroke.id,
    visible: stroke.visible && weight > 0 && visiblePaints.length > 0,
    weight,
    align: stroke.align,
    cap: stroke.cap,
    join: stroke.join,
    miterLimit,
    dashPattern,
    dashOffset,
    ...(stroke.widthProfile !== undefined
      ? { widthProfile: [...stroke.widthProfile] }
      : {}),
    paints: visiblePaints,
    primaryCss,
    boundsExpansion: getStrokeBoundsExpansion(stroke),
  };
}

export interface SwatchItem {
  name: string;
  hex: string;
  color: ColorRGBA;
}

export interface SwatchGroup {
  id: string;
  name: string;
  swatches: SwatchItem[];
}

function makeSwatch(name: string, r255: number, g255: number, b255: number): SwatchItem {
  const color: ColorRGBA = {
    r: r255 / 255,
    g: g255 / 255,
    b: b255 / 255,
    a: 1,
  };
  return {
    name,
    color,
    hex: rgbaToHex(color),
  };
}

export const DEFAULT_SWATCHES: readonly SwatchGroup[] = [
  {
    id: 'neutrals',
    name: 'Studio Neutrals',
    swatches: [
      makeSwatch('Pure White', 255, 255, 255),
      makeSwatch('Paper 50', 248, 249, 251),
      makeSwatch('Slate 200', 226, 232, 240),
      makeSwatch('Slate 400', 148, 163, 184),
      makeSwatch('Slate 600', 71, 85, 105),
      makeSwatch('Obsidian 800', 30, 34, 42),
      makeSwatch('Canvas 900', 18, 20, 26),
      makeSwatch('Void Black', 0, 0, 0),
    ],
  },
  {
    id: 'swiss-signal',
    name: 'Swiss Signal',
    swatches: [
      makeSwatch('Signal Red', 230, 57, 46),
      makeSwatch('International Orange', 255, 92, 0),
      makeSwatch('Bauhaus Yellow', 245, 196, 0),
      makeSwatch('Cobalt Blue', 20, 86, 240),
      makeSwatch('Ultramarine', 54, 65, 214),
      makeSwatch('Emerald Ink', 16, 163, 106),
    ],
  },
  {
    id: 'risograph',
    name: 'Risograph Inks',
    swatches: [
      makeSwatch('Fluorescent Pink', 255, 72, 176),
      makeSwatch('Bright Red', 241, 80, 96),
      makeSwatch('Sunflower', 255, 181, 17),
      makeSwatch('Mint', 130, 216, 213),
      makeSwatch('Cornflower', 94, 142, 247),
      makeSwatch('Federal Blue', 61, 85, 136),
    ],
  },
  {
    id: 'ui-semantic',
    name: 'UI Semantic',
    swatches: [
      makeSwatch('Primary Accent', 59, 130, 246),
      makeSwatch('Success', 34, 197, 94),
      makeSwatch('Warning', 245, 158, 11),
      makeSwatch('Danger', 239, 68, 68),
      makeSwatch('Info', 6, 182, 212),
      makeSwatch('Violet', 139, 92, 246),
    ],
  },
];

export type OklchHarmonyScheme =
  | 'COMPLEMENTARY'
  | 'ANALOGOUS'
  | 'TRIADIC'
  | 'TETRADIC'
  | 'SPLIT_COMPLEMENTARY'
  | 'MONOCHROMATIC';

export interface OklchHarmonyGeneratorFn {
  (
    baseColor: ColorRGBA,
    scheme?: OklchHarmonyScheme,
    steps?: number
  ): ColorRGBA[];
  readonly schemes: readonly OklchHarmonyScheme[];
  generate(
    baseColor: ColorRGBA,
    scheme?: OklchHarmonyScheme,
    steps?: number
  ): ColorRGBA[];
}

export function generateOklchHarmony(
  baseColor: ColorRGBA,
  scheme: OklchHarmonyScheme = 'TRIADIC',
  steps = 5
): ColorRGBA[] {
  const base = rgbaToOklch(baseColor);
  const safeChroma = base.c < 0.02 ? 0.14 : base.c;
  const wrapHue = (delta: number): number => (((base.h + delta) % 360) + 360) % 360;

  switch (scheme) {
    case 'COMPLEMENTARY':
      return [
        oklchToRgba(base),
        oklchToRgba({ ...base, c: safeChroma, h: wrapHue(180) }),
      ];
    case 'ANALOGOUS':
      return [-30, 0, 30].map((offset) =>
        oklchToRgba({ ...base, c: safeChroma, h: wrapHue(offset) })
      );
    case 'TRIADIC':
      return [0, 120, 240].map((offset) =>
        oklchToRgba({ ...base, c: safeChroma, h: wrapHue(offset) })
      );
    case 'TETRADIC':
      return [0, 90, 180, 270].map((offset) =>
        oklchToRgba({ ...base, c: safeChroma, h: wrapHue(offset) })
      );
    case 'SPLIT_COMPLEMENTARY':
      return [0, 150, 210].map((offset) =>
        oklchToRgba({ ...base, c: safeChroma, h: wrapHue(offset) })
      );
    case 'MONOCHROMATIC': {
      const count = Math.max(2, Math.min(12, Math.floor(steps)));
      const result: ColorRGBA[] = [];
      for (let i = 0; i < count; i++) {
        const t = count === 1 ? 0.5 : i / (count - 1);
        const l = 0.22 + t * 0.68;
        result.push(oklchToRgba({ ...base, l }));
      }
      return result;
    }
  }
}

export const OKLCH_HARMONY_GENERATOR: OklchHarmonyGeneratorFn = Object.assign(
  generateOklchHarmony,
  {
    schemes: [
      'COMPLEMENTARY',
      'ANALOGOUS',
      'TRIADIC',
      'TETRADIC',
      'SPLIT_COMPLEMENTARY',
      'MONOCHROMATIC',
    ] as const,
    generate: generateOklchHarmony,
  }
);

function sameColor(a: ColorRGBA, b: ColorRGBA): boolean {
  const eps = 1 / 510;
  return (
    Math.abs(a.r - b.r) <= eps &&
    Math.abs(a.g - b.g) <= eps &&
    Math.abs(a.b - b.b) <= eps &&
    Math.abs(a.a - b.a) <= eps
  );
}

/**
 * Bounded MRU ring buffer for recently picked/used colors.
 */
export class ColorHistoryRingBuffer {
  readonly capacity: number;
  private items: ColorRGBA[] = [];

  constructor(capacity = 24, initial: ColorRGBA[] = []) {
    this.capacity = Math.max(1, Math.floor(capacity));
    for (let i = initial.length - 1; i >= 0; i--) {
      this.push(initial[i]!);
    }
  }

  get size(): number {
    return this.items.length;
  }

  push(color: ColorRGBA): ColorRGBA[] {
    const normalized = normalizeColorRGBA(color);
    this.items = this.items.filter((existing) => !sameColor(existing, normalized));
    this.items.unshift(normalized);
    if (this.items.length > this.capacity) {
      this.items.length = this.capacity;
    }
    return this.getAll();
  }

  getAll(): ColorRGBA[] {
    return this.items.map((c) => ({ ...c }));
  }

  clear(): void {
    this.items = [];
  }
}

export function createColorHistoryBuffer(
  capacity = 24,
  initial: ColorRGBA[] = []
): ColorHistoryRingBuffer {
  return new ColorHistoryRingBuffer(capacity, initial);
}
