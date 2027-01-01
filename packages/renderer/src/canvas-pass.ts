import type {
  ArtboardRefNode,
  BlendMode,
  BooleanOpNode,
  ColorRGBA,
  DocumentState,
  Effect,
  FrameNode,
  ImageNode,
  LayoutGrid,
  Matrix2D,
  NodeId,
  NodeGraphNode,
  PageNode,
  Paint,
  Point,
  PrintTextureLayer,
  ProceduralNode,
  Rect,
  SceneNode,
  ShapeNode,
  Stroke,
  TextNode,
  VectorNetwork,
  VectorPathNode,
  VectorSegment,
  VectorVertex,
} from '@vector/core-doc';
import { TransientRenderCache } from '@vector/core-doc';
import {
  applyOpacityToColor,
  applyPrintTexturesToRgba,
  getAngularGradientFactor,
  getDiamondGradientFactor,
  getEffectBoundsPadding,
  getLinearGradientEndpoints,
  getRadialGradientGeometry,
  normalizeEffects,
  partitionMaskGroups,
  renderFreeformGradientRgba,
  resolveGradientStops,
  rgbaToCssRgb,
  sampleGradientStops,
  sampleStrokeWidthAt,
  type StandardGradientPaint,
  type UnnormalizedEffect,
} from '@vector/effects';
import {
  applyWarpModifier,
  computeNodeLocalBounds,
  computeNodeWorldBounds,
  getNodeWorldMatrix,
  getVectorNetworkBounds,
  invertMatrix,
  multiplyMatrices,
  shapeNodeToVectorNetwork,
  SpatialIndex,
  transformRect,
  transformVectorNetwork,
} from '@vector/geometry';
import {
  defaultFontRegistry,
  FontRegistry,
  layoutText,
  type TextLayoutResult,
} from '@vector/typography';
import {
  computeDiamondPaintHash,
  computeFreeformPaintHash,
  computeImageProcessHash,
  computeNodeSourceHash,
  computeNodeVisualAppearanceHash,
  computeProceduralCompatHash,
  computeSpatialIndexCacheHash,
  computeSpatialIndexCacheNodeId,
  computeStrokeOutlineHash,
  computeTextLayoutCacheNodeId,
  computeTextLayoutHash,
  computeWarpHash,
  resolveBooleanEffectivePaints,
} from './cache-keys.js';
import {
  hasActiveImageAdjustments,
  hasActivePrintTextures,
  processImagePixels,
  softProofRgba,
  type SoftProofOptions,
} from './image-pipeline.js';
import {
  clampZoom,
  fitRectInViewport,
  getViewportWorldBounds,
  type ViewportCamera,
} from './viewport.js';
import {
  computeCappedRasterDimensions,
  MAX_CAPTURE_DIMENSION,
  MAX_CAPTURE_PIXEL_BUDGET,
  renderArtboardRefPass,
  traceArtboardRefClipPath,
} from './artboard-ref-pass.js';
import {
  buildAncestorInclusiveVisibleSet,
  getOrderedVisibleChildren,
} from './zorder-culling.js';

export { computeNodeSourceHash } from './cache-keys.js';

export type CanvasCompositeOp =
  | 'source-over'
  | 'source-in'
  | 'source-out'
  | 'source-atop'
  | 'destination-over'
  | 'destination-in'
  | 'destination-out'
  | 'destination-atop'
  | 'lighter'
  | 'copy'
  | 'xor'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten'
  | 'color-dodge'
  | 'color-burn'
  | 'hard-light'
  | 'soft-light'
  | 'difference'
  | 'exclusion'
  | 'hue'
  | 'saturation'
  | 'color'
  | 'luminosity';

export interface CanvasGradientLike {
  addColorStop(offset: number, color: string): void;
}

export interface CanvasPatternLike {
  setTransform(transform?: {
    a?: number;
    b?: number;
    c?: number;
    d?: number;
    e?: number;
    f?: number;
  }): void;
}

export interface CanvasImageLike {
  width: number;
  height: number;
  naturalWidth?: number;
  naturalHeight?: number;
}

export interface CanvasImageDataLike {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface CanvasRenderContext {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  canvas?: any;
  save(): void;
  restore(): void;
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  bezierCurveTo(
    cp1x: number,
    cp1y: number,
    cp2x: number,
    cp2y: number,
    x: number,
    y: number
  ): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
  rect(x: number, y: number, w: number, h: number): void;
  arc(
    x: number,
    y: number,
    radius: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean
  ): void;
  ellipse(
    x: number,
    y: number,
    radiusX: number,
    radiusY: number,
    rotation: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean
  ): void;
  fill(fillRule?: 'nonzero' | 'evenodd'): void;
  stroke(): void;
  clip(fillRule?: 'nonzero' | 'evenodd'): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number, maxWidth?: number): void;
  strokeText(text: string, x: number, y: number, maxWidth?: number): void;
  setTransform(
    a: number,
    b: number,
    c: number,
    d: number,
    e: number,
    f: number
  ): void;
  transform(
    a: number,
    b: number,
    c: number,
    d: number,
    e: number,
    f: number
  ): void;
  translate(x: number, y: number): void;
  scale(x: number, y: number): void;
  rotate(angle: number): void;
  setLineDash(segments: number[]): void;
  createLinearGradient(
    x0: number,
    y0: number,
    x1: number,
    y1: number
  ): CanvasGradientLike;
  createRadialGradient(
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number
  ): CanvasGradientLike;
  createConicGradient?(
    startAngle: number,
    x: number,
    y: number
  ): CanvasGradientLike;
  createPattern(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    image: any,
    repetition: 'repeat' | 'repeat-x' | 'repeat-y' | 'no-repeat' | '' | null
  ): CanvasPatternLike | null;
  drawImage(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    image: any,
    dx: number,
    dy: number,
    dw?: number,
    dh?: number
  ): void;
  drawImage(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    image: any,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number
  ): void;
  getImageData?(
    sx: number,
    sy: number,
    sw: number,
    sh: number
  ): CanvasImageDataLike;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  putImageData?(imagedata: any, dx: number, dy: number): void;
  createImageData?(sw: number, sh: number): CanvasImageDataLike;
  globalAlpha: number;
  globalCompositeOperation: CanvasCompositeOp;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  fillStyle: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  strokeStyle: any;
  lineWidth: number;
  lineCap: 'butt' | 'round' | 'square';
  lineJoin: 'bevel' | 'miter' | 'round';
  miterLimit: number;
  lineDashOffset: number;
  font: string;
  textAlign: 'center' | 'end' | 'left' | 'right' | 'start';
  textBaseline:
    | 'alphabetic'
    | 'bottom'
    | 'hanging'
    | 'ideographic'
    | 'middle'
    | 'top';
  shadowColor: string;
  shadowBlur: number;
  shadowOffsetX: number;
  shadowOffsetY: number;
  filter?: string;
  imageSmoothingEnabled?: boolean;
  imageSmoothingQuality?: 'low' | 'medium' | 'high';
}

export interface OffscreenCanvasLike {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  canvas: any;
  ctx: CanvasRenderContext;
  width: number;
  height: number;
}

export type OffscreenCanvasFactory = (
  width: number,
  height: number
) => OffscreenCanvasLike | null;

export interface ImageAssetEntry {
  image: CanvasImageLike;
  width: number;
  height: number;
}

export type ImageLoader =
  | ((assetId: string) => CanvasImageLike | ImageAssetEntry | null | undefined)
  | Map<string, CanvasImageLike | ImageAssetEntry>;

export interface RenderDocumentOptions {
  pageId: NodeId;
  camera?: ViewportCamera;
  width: number;
  height: number;
  devicePixelRatio?: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  cache?: TransientRenderCache<any>;
  spatialIndex?: SpatialIndex;
  alwaysIncludeNodeIds?: Iterable<NodeId>;
  fontRegistry?: FontRegistry;
  imageLoader?: ImageLoader;
  showGrid?: boolean;
  showGuides?: boolean;
  showArtboardTitles?: boolean;
  showLayoutGrids?: boolean;
  selectionIds?: NodeId[];
  targetRect?: Rect;
  background?: ColorRGBA | string | 'transparent';
  createOffscreenCanvas?: OffscreenCanvasFactory;
  lodMinScreenPx?: number;
  softProof?: SoftProofOptions;
  /**
   * True while dragging color pickers, sliders, or active handles so heavy CPU
   * passes (print textures, freeform gradients, image adjustments, effects)
   * downsample on cache miss for ~60 FPS interactivity, then snap to full-res on commit.
   */
  interactivePreview?: boolean;
  /**
   * True during export / headless capture so screen-only bitmap caches
   * (`artboardref:*`, `effect:*`, `effect-preview:*`) are bypassed.
   */
  isExport?: boolean;
}

export interface RenderDocumentStats {
  renderedNodes: number;
  culledNodes: number;
  camera: ViewportCamera;
  worldBounds: Rect;
}

const MAX_OFFSCREEN_DIM = MAX_CAPTURE_DIMENSION;
const MAX_OFFSCREEN_PIXEL_BUDGET = MAX_CAPTURE_PIXEL_BUDGET;
const MAX_GRADIENT_BITMAP_DIM = 1024;
const PREVIEW_GRADIENT_BITMAP_DIM = 160;

const fallbackGradientBitmapCache = new TransientRenderCache<Uint8ClampedArray>(
  {
    maxEntries: 128,
    maxBytes: 32 * 1024 * 1024,
  }
);

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  if (v <= 0) return 0;
  if (v >= 1) return 1;
  return v;
}

function mapBlendMode(mode: BlendMode): CanvasCompositeOp {
  switch (mode) {
    case 'PASS_THROUGH':
    case 'NORMAL':
      return 'source-over';
    case 'MULTIPLY':
      return 'multiply';
    case 'SCREEN':
      return 'screen';
    case 'OVERLAY':
      return 'overlay';
    case 'DARKEN':
      return 'darken';
    case 'LIGHTEN':
      return 'lighten';
    case 'COLOR_DODGE':
      return 'color-dodge';
    case 'COLOR_BURN':
      return 'color-burn';
    case 'HARD_LIGHT':
      return 'hard-light';
    case 'SOFT_LIGHT':
      return 'soft-light';
    case 'DIFFERENCE':
      return 'difference';
    case 'EXCLUSION':
      return 'exclusion';
    case 'HUE':
      return 'hue';
    case 'SATURATION':
      return 'saturation';
    case 'COLOR':
      return 'color';
    case 'LUMINOSITY':
      return 'luminosity';
  }
}

function mapLineCap(cap: Stroke['cap']): 'butt' | 'round' | 'square' {
  switch (cap) {
    case 'ROUND':
      return 'round';
    case 'SQUARE':
      return 'square';
    case 'NONE':
    default:
      return 'butt';
  }
}

function mapLineJoin(join: Stroke['join']): 'miter' | 'round' | 'bevel' {
  switch (join) {
    case 'ROUND':
      return 'round';
    case 'BEVEL':
      return 'bevel';
    case 'MITER':
    default:
      return 'miter';
  }
}

function isNonZeroPoint(pt: Point | undefined): boolean {
  if (!pt) return false;
  return Math.abs(pt.x) > 1e-9 || Math.abs(pt.y) > 1e-9;
}

function createOffscreenSurface(
  ctx: CanvasRenderContext,
  customFactory: OffscreenCanvasFactory | undefined,
  width: number,
  height: number
): OffscreenCanvasLike | null {
  const { pixelWidth: w, pixelHeight: h } = computeCappedRasterDimensions(
    Math.max(1, Math.round(width)),
    Math.max(1, Math.round(height)),
    1,
    MAX_OFFSCREEN_DIM,
    MAX_OFFSCREEN_PIXEL_BUDGET
  );

  if (customFactory) {
    try {
      const created = customFactory(w, h);
      if (created) return created;
    } catch {
      // Fall through to environment detectors
    }
  }

  try {
    const g = globalThis as unknown as {
      OffscreenCanvas?: new (
        width: number,
        height: number
      ) => {
        width: number;
        height: number;
        getContext(id: '2d'): CanvasRenderContext | null;
      };
      document?: {
        createElement(tag: string): {
          width: number;
          height: number;
          getContext(id: '2d'): CanvasRenderContext | null;
        };
      };
    };

    if (typeof g.OffscreenCanvas === 'function') {
      const oc = new g.OffscreenCanvas(w, h);
      const ocCtx = oc.getContext('2d');
      if (ocCtx) {
        ocCtx.imageSmoothingEnabled = true;
        ocCtx.imageSmoothingQuality = 'high';
        return { canvas: oc, ctx: ocCtx, width: w, height: h };
      }
    }

    if (g.document && typeof g.document.createElement === 'function') {
      const el = g.document.createElement('canvas');
      el.width = w;
      el.height = h;
      const elCtx = el.getContext('2d');
      if (elCtx) {
        elCtx.imageSmoothingEnabled = true;
        elCtx.imageSmoothingQuality = 'high';
        return { canvas: el, ctx: elCtx, width: w, height: h };
      }
    }

    const canvasCtor = ctx.canvas?.constructor as
      | (new (
          width: number,
          height: number
        ) => {
          width: number;
          height: number;
          getContext(id: '2d'): CanvasRenderContext | null;
        })
      | undefined;

    if (typeof canvasCtor === 'function') {
      const instance = new canvasCtor(w, h);
      if (instance && typeof instance.getContext === 'function') {
        const instCtx = instance.getContext('2d');
        if (instCtx) {
          instCtx.imageSmoothingEnabled = true;
          instCtx.imageSmoothingQuality = 'high';
          return { canvas: instance, ctx: instCtx, width: w, height: h };
        }
      }
    }
  } catch {
    return null;
  }

  return null;
}

function resolveImageEntry(
  loader: ImageLoader | undefined,
  assetId: string
): ImageAssetEntry | null {
  if (!loader || !assetId) return null;
  const raw = loader instanceof Map ? loader.get(assetId) : loader(assetId);
  if (!raw) return null;
  if ('image' in raw) {
    return raw;
  }
  const width = raw.naturalWidth ?? raw.width ?? 0;
  const height = raw.naturalHeight ?? raw.height ?? 0;
  if (width <= 0 || height <= 0) return null;
  return { image: raw, width, height };
}

const SHAPE_KAPPA = 0.5522847498307936;
const SHAPE_EPSILON = 1e-6;

// Path command opcodes for flat numeric replay buffers:
// 0: moveTo(x, y)
// 1: lineTo(x, y)
// 2: bezierCurveTo(c1x, c1y, c2x, c2y, x, y)
// 3: quadraticCurveTo(qx, qy, x, y)
// 4: closePath()
interface CompiledVectorNetwork {
  vLen: number;
  sLen: number;
  rLen: number;
  v0x: number;
  v0y: number;
  vLastX: number;
  vLastY: number;
  hasClosedRegions: boolean;
  closedOps: number[];
  openOps: number[];
  bounds: Rect | null;
}

const compiledVectorNetworkCache = new WeakMap<
  VectorNetwork,
  CompiledVectorNetwork
>();

function appendSegmentOps(
  ops: number[],
  seg: VectorSegment,
  forward: boolean,
  vertexMap: Map<string, VectorVertex>
): string | null {
  const startId = forward ? seg.start : seg.end;
  const endId = forward ? seg.end : seg.start;
  const v0 = vertexMap.get(startId);
  const v1 = vertexMap.get(endId);
  if (!v0 || !v1) return null;

  const t0 = forward ? seg.tangentStart : seg.tangentEnd;
  const t1 = forward ? seg.tangentEnd : seg.tangentStart;

  if (isNonZeroPoint(t0) || isNonZeroPoint(t1)) {
    ops.push(
      2,
      v0.x + (t0?.x ?? 0),
      v0.y + (t0?.y ?? 0),
      v1.x + (t1?.x ?? 0),
      v1.y + (t1?.y ?? 0),
      v1.x,
      v1.y
    );
  } else {
    ops.push(1, v1.x, v1.y);
  }

  return endId;
}

function getCompiledVectorNetwork(
  network: VectorNetwork
): CompiledVectorNetwork {
  const vLen = network.vertices.length;
  const sLen = network.segments.length;
  const rLen = network.regions.length;
  const v0 = vLen > 0 ? network.vertices[0] : undefined;
  const vLast = vLen > 0 ? network.vertices[vLen - 1] : undefined;
  const v0x = v0 ? v0.x : 0;
  const v0y = v0 ? v0.y : 0;
  const vLastX = vLast ? vLast.x : 0;
  const vLastY = vLast ? vLast.y : 0;

  const existing = compiledVectorNetworkCache.get(network);
  if (
    existing &&
    existing.vLen === vLen &&
    existing.sLen === sLen &&
    existing.rLen === rLen &&
    existing.v0x === v0x &&
    existing.v0y === v0y &&
    existing.vLastX === vLastX &&
    existing.vLastY === vLastY
  ) {
    return existing;
  }

  const vertexMap = new Map<string, VectorVertex>();
  for (let i = 0; i < vLen; i += 1) {
    const v = network.vertices[i]!;
    vertexMap.set(v.id, v);
  }
  const segmentMap = new Map<string, VectorSegment>();
  for (let i = 0; i < sLen; i += 1) {
    const s = network.segments[i]!;
    segmentMap.set(s.id, s);
  }

  const emittedSegments = new Set<string>();
  const closedOps: number[] = [];
  const openOps: number[] = [];
  let hasClosedRegions = false;

  for (const region of network.regions) {
    for (const loop of region.loops) {
      if (loop.length === 0) continue;
      const firstSeg = segmentMap.get(loop[0]!);
      if (!firstSeg) continue;

      let startVertexId = firstSeg.start;
      if (loop.length > 1) {
        const secondSeg = segmentMap.get(loop[1]!);
        if (
          secondSeg &&
          firstSeg.end !== secondSeg.start &&
          firstSeg.end !== secondSeg.end &&
          (firstSeg.start === secondSeg.start ||
            firstSeg.start === secondSeg.end)
        ) {
          startVertexId = firstSeg.end;
        }
      }

      const startVertex = vertexMap.get(startVertexId);
      if (!startVertex) continue;

      closedOps.push(0, startVertex.x, startVertex.y);
      let currId = startVertexId;
      for (let i = 0; i < loop.length; i += 1) {
        const segId = loop[i]!;
        const seg = segmentMap.get(segId);
        if (!seg) continue;
        emittedSegments.add(segId);
        const forward = seg.start === currId;
        const nextId = appendSegmentOps(closedOps, seg, forward, vertexMap);
        if (nextId) currId = nextId;
      }
      closedOps.push(4);
      hasClosedRegions = true;
    }
  }

  let openEndVertexId: string | null = null;
  for (let i = 0; i < sLen; i += 1) {
    const seg = network.segments[i]!;
    if (emittedSegments.has(seg.id)) continue;
    emittedSegments.add(seg.id);

    const vStart = vertexMap.get(seg.start);
    const vEnd = vertexMap.get(seg.end);
    if (!vStart || !vEnd) continue;

    if (openEndVertexId === seg.start) {
      openEndVertexId = appendSegmentOps(openOps, seg, true, vertexMap);
    } else if (openEndVertexId === seg.end) {
      openEndVertexId = appendSegmentOps(openOps, seg, false, vertexMap);
    } else {
      openOps.push(0, vStart.x, vStart.y);
      openEndVertexId = appendSegmentOps(openOps, seg, true, vertexMap);
    }
  }

  const compiled: CompiledVectorNetwork = {
    vLen,
    sLen,
    rLen,
    v0x,
    v0y,
    vLastX,
    vLastY,
    hasClosedRegions,
    closedOps,
    openOps,
    bounds: null,
  };
  compiledVectorNetworkCache.set(network, compiled);
  return compiled;
}

function getCachedVectorNetworkBounds(network: VectorNetwork): Rect {
  const compiled = getCompiledVectorNetwork(network);
  if (!compiled.bounds) {
    compiled.bounds = getVectorNetworkBounds(network);
  }
  return compiled.bounds;
}

function replayPathOps(ctx: CanvasRenderContext, ops: number[]): void {
  const len = ops.length;
  let i = 0;
  while (i < len) {
    const op = ops[i++]!;
    if (op === 0) {
      ctx.moveTo(ops[i++]!, ops[i++]!);
    } else if (op === 1) {
      ctx.lineTo(ops[i++]!, ops[i++]!);
    } else if (op === 2) {
      ctx.bezierCurveTo(
        ops[i++]!,
        ops[i++]!,
        ops[i++]!,
        ops[i++]!,
        ops[i++]!,
        ops[i++]!
      );
    } else if (op === 3) {
      ctx.quadraticCurveTo(ops[i++]!, ops[i++]!, ops[i++]!, ops[i++]!);
    } else if (op === 4) {
      ctx.closePath();
    }
  }
}

function traceVectorNetwork(
  ctx: CanvasRenderContext,
  network: VectorNetwork,
  options: { appendToCurrentPath?: boolean; closedOnly?: boolean } = {}
): { hasClosedRegions: boolean } {
  if (!options.appendToCurrentPath) {
    ctx.beginPath();
  }

  const compiled = getCompiledVectorNetwork(network);
  if (compiled.closedOps.length > 0) {
    replayPathOps(ctx, compiled.closedOps);
  }
  if (!options.closedOnly && compiled.openOps.length > 0) {
    replayPathOps(ctx, compiled.openOps);
  }

  return { hasClosedRegions: compiled.hasClosedRegions };
}

function traceShapeNode(
  ctx: CanvasRenderContext,
  node: ShapeNode,
  appendToCurrentPath = false
): { hasClosedRegions: boolean } {
  const w = node.size.width;
  const h = node.size.height;

  switch (node.shapeKind) {
    case 'RECTANGLE': {
      if (!appendToCurrentPath) {
        ctx.beginPath();
      }
      const rawRadii = node.cornerRadii;
      if (
        !rawRadii ||
        (rawRadii[0] <= 0 &&
          rawRadii[1] <= 0 &&
          rawRadii[2] <= 0 &&
          rawRadii[3] <= 0)
      ) {
        ctx.rect(0, 0, w, h);
        return { hasClosedRegions: true };
      }

      let tl = Math.max(0, rawRadii[0]);
      let tr = Math.max(0, rawRadii[1]);
      let br = Math.max(0, rawRadii[2]);
      let bl = Math.max(0, rawRadii[3]);

      const scale = Math.min(
        1,
        tl + tr > 0 ? w / (tl + tr) : 1,
        bl + br > 0 ? w / (bl + br) : 1,
        tl + bl > 0 ? h / (tl + bl) : 1,
        tr + br > 0 ? h / (tr + br) : 1
      );
      tl *= scale;
      tr *= scale;
      br *= scale;
      bl *= scale;

      ctx.moveTo(tl, 0);
      if (w - tr - tl > SHAPE_EPSILON) {
        ctx.lineTo(w - tr, 0);
      }
      if (tr > SHAPE_EPSILON) {
        ctx.bezierCurveTo(
          w - tr + SHAPE_KAPPA * tr,
          0,
          w,
          tr - SHAPE_KAPPA * tr,
          w,
          tr
        );
      }
      if (h - br - tr > SHAPE_EPSILON) {
        ctx.lineTo(w, h - br);
      }
      if (br > SHAPE_EPSILON) {
        ctx.bezierCurveTo(
          w,
          h - br + SHAPE_KAPPA * br,
          w - br + SHAPE_KAPPA * br,
          h,
          w - br,
          h
        );
      }
      if (w - br - bl > SHAPE_EPSILON) {
        ctx.lineTo(bl, h);
      }
      if (bl > SHAPE_EPSILON) {
        ctx.bezierCurveTo(
          bl - SHAPE_KAPPA * bl,
          h,
          0,
          h - bl + SHAPE_KAPPA * bl,
          0,
          h - bl
        );
      }
      if (h - bl - tl > SHAPE_EPSILON) {
        ctx.lineTo(0, tl);
      }
      if (tl > SHAPE_EPSILON) {
        ctx.bezierCurveTo(
          0,
          tl - SHAPE_KAPPA * tl,
          tl - SHAPE_KAPPA * tl,
          0,
          tl,
          0
        );
      }
      ctx.closePath();
      return { hasClosedRegions: true };
    }

    case 'ELLIPSE': {
      if (!appendToCurrentPath) {
        ctx.beginPath();
      }
      const cx = w * 0.5;
      const cy = h * 0.5;
      const kx = cx * SHAPE_KAPPA;
      const ky = cy * SHAPE_KAPPA;
      ctx.moveTo(cx, 0);
      ctx.bezierCurveTo(cx + kx, 0, w, cy - ky, w, cy);
      ctx.bezierCurveTo(w, cy + ky, cx + kx, h, cx, h);
      ctx.bezierCurveTo(cx - kx, h, 0, cy + ky, 0, cy);
      ctx.bezierCurveTo(0, cy - ky, cx - kx, 0, cx, 0);
      ctx.closePath();
      return { hasClosedRegions: true };
    }

    case 'POLYGON': {
      if (!appendToCurrentPath) {
        ctx.beginPath();
      }
      const count = Math.max(3, Math.round(node.pointCount ?? 3));
      const cx = w * 0.5;
      const cy = h * 0.5;
      const step = (Math.PI * 2) / count;
      for (let i = 0; i < count; i += 1) {
        const angle = -Math.PI * 0.5 + step * i;
        const px = cx + cx * Math.cos(angle);
        const py = cy + cy * Math.sin(angle);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      return { hasClosedRegions: true };
    }

    case 'STAR': {
      if (!appendToCurrentPath) {
        ctx.beginPath();
      }
      const spikes = Math.max(3, Math.round(node.pointCount ?? 5));
      const innerRatio = Math.max(
        0.01,
        Math.min(0.99, node.innerRadius ?? 0.381966)
      );
      const cx = w * 0.5;
      const cy = h * 0.5;
      const total = spikes * 2;
      const step = Math.PI / spikes;
      for (let i = 0; i < total; i += 1) {
        const rScale = (i & 1) === 0 ? 1 : innerRatio;
        const angle = -Math.PI * 0.5 + step * i;
        const px = cx + cx * rScale * Math.cos(angle);
        const py = cy + cy * rScale * Math.sin(angle);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      return { hasClosedRegions: true };
    }

    case 'LINE': {
      if (!appendToCurrentPath) {
        ctx.beginPath();
      }
      ctx.moveTo(0, 0);
      ctx.lineTo(w, h);
      return { hasClosedRegions: false };
    }

    default: {
      const network = shapeNodeToVectorNetwork(node);
      traceVectorNetwork(ctx, network, { appendToCurrentPath });

      if (
        node.shapeKind === 'ARROW' &&
        (node.arrowStart === 'DOT' || node.arrowEnd === 'DOT')
      ) {
        const r = 4;
        if (node.arrowStart === 'DOT') {
          ctx.moveTo(r, 0);
          ctx.arc(0, 0, r, 0, Math.PI * 2);
        }
        if (node.arrowEnd === 'DOT') {
          ctx.moveTo(w + r, h);
          ctx.arc(w, h, r, 0, Math.PI * 2);
        }
      }

      return {
        hasClosedRegions: network.regions.length > 0,
      };
    }
  }
}

const layoutParsedGlyphPathsCache = new WeakMap<
  TextLayoutResult,
  Array<number[] | null>
>();

function parseSvgPathDToOps(d: string): number[] {
  const ops: number[] = [];
  const tokens = d.match(
    /[MLHVCSQTZAmlhvcsqtza]|[-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?/g
  );
  if (!tokens) return ops;

  let i = 0;
  let cmd = '';
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let lastCpX = 0;
  let lastCpY = 0;
  let lastCmd = '';

  const nextNum = (): number => {
    const raw = tokens[i++];
    const n = raw !== undefined ? Number.parseFloat(raw) : 0;
    return Number.isFinite(n) ? n : 0;
  };
  const hasNum = (): boolean =>
    i < tokens.length && !/^[A-Za-z]$/.test(tokens[i]!);

  while (i < tokens.length) {
    if (/^[A-Za-z]$/.test(tokens[i]!)) {
      cmd = tokens[i++]!;
      if (cmd === 'Z' || cmd === 'z') {
        ops.push(4);
        cx = sx;
        cy = sy;
        lastCmd = cmd;
        continue;
      }
    }

    switch (cmd) {
      case 'M':
      case 'm': {
        const rel = cmd === 'm';
        const nx = (rel ? cx : 0) + nextNum();
        const ny = (rel ? cy : 0) + nextNum();
        ops.push(0, nx, ny);
        cx = nx;
        cy = ny;
        sx = nx;
        sy = ny;
        lastCmd = cmd;
        cmd = rel ? 'l' : 'L';
        break;
      }
      case 'L':
      case 'l': {
        const rel = cmd === 'l';
        const nx = (rel ? cx : 0) + nextNum();
        const ny = (rel ? cy : 0) + nextNum();
        ops.push(1, nx, ny);
        cx = nx;
        cy = ny;
        lastCmd = cmd;
        break;
      }
      case 'H':
      case 'h': {
        const rel = cmd === 'h';
        const nx = (rel ? cx : 0) + nextNum();
        ops.push(1, nx, cy);
        cx = nx;
        lastCmd = cmd;
        break;
      }
      case 'V':
      case 'v': {
        const rel = cmd === 'v';
        const ny = (rel ? cy : 0) + nextNum();
        ops.push(1, cx, ny);
        cy = ny;
        lastCmd = cmd;
        break;
      }
      case 'C':
      case 'c': {
        const rel = cmd === 'c';
        const x1 = (rel ? cx : 0) + nextNum();
        const y1 = (rel ? cy : 0) + nextNum();
        const x2 = (rel ? cx : 0) + nextNum();
        const y2 = (rel ? cy : 0) + nextNum();
        const nx = (rel ? cx : 0) + nextNum();
        const ny = (rel ? cy : 0) + nextNum();
        ops.push(2, x1, y1, x2, y2, nx, ny);
        lastCpX = x2;
        lastCpY = y2;
        cx = nx;
        cy = ny;
        lastCmd = cmd;
        break;
      }
      case 'S':
      case 's': {
        const rel = cmd === 's';
        const prevCubic =
          lastCmd === 'C' || lastCmd === 'c' || lastCmd === 'S' || lastCmd === 's';
        const x1 = prevCubic ? 2 * cx - lastCpX : cx;
        const y1 = prevCubic ? 2 * cy - lastCpY : cy;
        const x2 = (rel ? cx : 0) + nextNum();
        const y2 = (rel ? cy : 0) + nextNum();
        const nx = (rel ? cx : 0) + nextNum();
        const ny = (rel ? cy : 0) + nextNum();
        ops.push(2, x1, y1, x2, y2, nx, ny);
        lastCpX = x2;
        lastCpY = y2;
        cx = nx;
        cy = ny;
        lastCmd = cmd;
        break;
      }
      case 'Q':
      case 'q': {
        const rel = cmd === 'q';
        const qx = (rel ? cx : 0) + nextNum();
        const qy = (rel ? cy : 0) + nextNum();
        const nx = (rel ? cx : 0) + nextNum();
        const ny = (rel ? cy : 0) + nextNum();
        ops.push(3, qx, qy, nx, ny);
        lastCpX = qx;
        lastCpY = qy;
        cx = nx;
        cy = ny;
        lastCmd = cmd;
        break;
      }
      case 'T':
      case 't': {
        const rel = cmd === 't';
        const prevQuad =
          lastCmd === 'Q' || lastCmd === 'q' || lastCmd === 'T' || lastCmd === 't';
        const qx = prevQuad ? 2 * cx - lastCpX : cx;
        const qy = prevQuad ? 2 * cy - lastCpY : cy;
        const nx = (rel ? cx : 0) + nextNum();
        const ny = (rel ? cy : 0) + nextNum();
        ops.push(3, qx, qy, nx, ny);
        lastCpX = qx;
        lastCpY = qy;
        cx = nx;
        cy = ny;
        lastCmd = cmd;
        break;
      }
      case 'A':
      case 'a': {
        const rel = cmd === 'a';
        nextNum();
        nextNum();
        nextNum();
        nextNum();
        nextNum();
        const nx = (rel ? cx : 0) + nextNum();
        const ny = (rel ? cy : 0) + nextNum();
        ops.push(1, nx, ny);
        cx = nx;
        cy = ny;
        lastCmd = cmd;
        break;
      }
      default: {
        i += 1;
        break;
      }
    }

    if (!hasNum()) {
      continue;
    }
  }

  return ops;
}

function getParsedGlyphPathsForLayout(
  layout: TextLayoutResult
): Array<number[] | null> {
  let cached = layoutParsedGlyphPathsCache.get(layout);
  if (!cached) {
    cached = new Array<number[] | null>(layout.glyphs.length);
    for (let i = 0; i < layout.glyphs.length; i += 1) {
      const d = layout.glyphs[i]!.pathD;
      cached[i] = d ? parseSvgPathDToOps(d) : null;
    }
    layoutParsedGlyphPathsCache.set(layout, cached);
  }
  return cached;
}

interface PaintBoundsBox {
  x?: number;
  y?: number;
  width: number;
  height: number;
}

interface PaintRenderHelpers {
  nodeId: NodeId;
  cache: TransientRenderCache<unknown>;
  offscreenFactory: (w: number, h: number) => OffscreenCanvasLike | null;
  interactivePreview?: boolean;
}

function renderDiamondGradientRgba(
  paint: StandardGradientPaint,
  width: number,
  height: number
): Uint8ClampedArray {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const buffer = new Uint8ClampedArray(w * h * 4);
  const opacity = clamp01(paint.opacity);
  if (!paint.visible || opacity <= 0 || paint.stops.length === 0) {
    return buffer;
  }

  const center = paint.handlePositions[0] ?? { x: 0.5, y: 0.5 };
  const endHandle = paint.handlePositions[1] ?? { x: 1, y: 0.5 };
  const widthHandle = paint.handlePositions[2];

  for (let py = 0; py < h; py += 1) {
    const v = h === 1 ? 0.5 : (py + 0.5) / h;
    for (let px = 0; px < w; px += 1) {
      const u = w === 1 ? 0.5 : (px + 0.5) / w;
      const factor = getDiamondGradientFactor(
        { x: u, y: v },
        center,
        endHandle,
        widthHandle,
        true
      );
      const rgba = sampleGradientStops(paint.stops, factor, opacity, 'oklab');
      const offset = (py * w + px) * 4;
      buffer[offset] = Math.round(rgba.r * 255);
      buffer[offset + 1] = Math.round(rgba.g * 255);
      buffer[offset + 2] = Math.round(rgba.b * 255);
      buffer[offset + 3] = Math.round(rgba.a * 255);
    }
  }

  return buffer;
}

function renderAngularGradientRgba(
  paint: StandardGradientPaint,
  width: number,
  height: number
): Uint8ClampedArray {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const buffer = new Uint8ClampedArray(w * h * 4);
  const opacity = clamp01(paint.opacity);
  if (!paint.visible || opacity <= 0 || paint.stops.length === 0) {
    return buffer;
  }

  const center = paint.handlePositions[0] ?? { x: 0.5, y: 0.5 };
  const endHandle = paint.handlePositions[1] ?? { x: 1, y: 0.5 };
  const startAngle = Math.atan2(
    (endHandle.y - center.y) * h,
    (endHandle.x - center.x) * w
  );

  for (let py = 0; py < h; py += 1) {
    const v = h === 1 ? 0.5 : (py + 0.5) / h;
    for (let px = 0; px < w; px += 1) {
      const u = w === 1 ? 0.5 : (px + 0.5) / w;
      const factor = getAngularGradientFactor(
        { x: u * w, y: v * h },
        { x: center.x * w, y: center.y * h },
        startAngle
      );
      const rgba = sampleGradientStops(paint.stops, factor, opacity, 'oklab');
      const offset = (py * w + px) * 4;
      buffer[offset] = Math.round(rgba.r * 255);
      buffer[offset + 1] = Math.round(rgba.g * 255);
      buffer[offset + 2] = Math.round(rgba.b * 255);
      buffer[offset + 3] = Math.round(rgba.a * 255);
    }
  }

  return buffer;
}

const rgbaOffscreenCanvasCache = new WeakMap<
  Uint8ClampedArray,
  { canvas: unknown; w: number; h: number; ctxCtor: unknown }
>();

function getOrUploadRgbaCanvas(
  ctx: CanvasRenderContext,
  rgba: Uint8ClampedArray,
  bufW: number,
  bufH: number,
  offscreenFactory: (w: number, h: number) => OffscreenCanvasLike | null
): unknown | null {
  const ctxCtor = (ctx as { constructor?: unknown }).constructor;
  const cached = rgbaOffscreenCanvasCache.get(rgba);
  if (
    cached &&
    cached.w === bufW &&
    cached.h === bufH &&
    cached.ctxCtor === ctxCtor
  ) {
    return cached.canvas;
  }
  const off = offscreenFactory(bufW, bufH);
  if (
    !off ||
    typeof off.ctx.createImageData !== 'function' ||
    typeof off.ctx.putImageData !== 'function'
  ) {
    return null;
  }
  const imgData = off.ctx.createImageData(bufW, bufH);
  imgData.data.set(rgba);
  off.ctx.putImageData(imgData, 0, 0);
  rgbaOffscreenCanvasCache.set(rgba, {
    canvas: off.canvas,
    w: bufW,
    h: bufH,
    ctxCtor,
  });
  return off.canvas;
}

function drawRgbaBufferToContext(
  ctx: CanvasRenderContext,
  rgba: Uint8ClampedArray,
  bufW: number,
  bufH: number,
  dest: { x: number; y: number; width: number; height: number },
  offscreenFactory: (w: number, h: number) => OffscreenCanvasLike | null
): boolean {
  const uploaded = getOrUploadRgbaCanvas(ctx, rgba, bufW, bufH, offscreenFactory);
  if (!uploaded) return false;
  ctx.drawImage(uploaded, dest.x, dest.y, dest.width, dest.height);
  return true;
}

function paintToCanvasStyle(
  ctx: CanvasRenderContext,
  paint: Paint,
  bounds: PaintBoundsBox,
  imageLoader: ImageLoader | undefined
): string | CanvasGradientLike | CanvasPatternLike | null {
  if (!paint.visible) return null;
  const paintOpacity = clamp01(paint.opacity);
  if (paintOpacity <= 0) return null;

  const ox = bounds.x ?? 0;
  const oy = bounds.y ?? 0;

  switch (paint.type) {
    case 'SOLID': {
      return rgbaToCssRgb(applyOpacityToColor(paint.color, paintOpacity));
    }
    case 'GRADIENT_LINEAR': {
      const stops = resolveGradientStops(paint.stops, paintOpacity);
      if (stops.length === 0) return null;
      const { start, end } = getLinearGradientEndpoints(
        paint,
        bounds.width,
        bounds.height
      );
      if (Math.hypot(end.x - start.x, end.y - start.y) < 1e-6) {
        return stops[0]!.cssColor;
      }
      const grad = ctx.createLinearGradient(
        ox + start.x,
        oy + start.y,
        ox + end.x,
        oy + end.y
      );
      for (const stop of stops) {
        grad.addColorStop(stop.position, stop.cssColor);
      }
      return grad;
    }
    case 'GRADIENT_RADIAL': {
      const stops = resolveGradientStops(paint.stops, paintOpacity);
      if (stops.length === 0) return null;
      const geom = getRadialGradientGeometry(
        paint,
        bounds.width,
        bounds.height
      );
      const radius = Math.max(1e-3, geom.radius);
      const grad = ctx.createRadialGradient(
        ox + geom.center.x,
        oy + geom.center.y,
        0,
        ox + geom.center.x,
        oy + geom.center.y,
        radius
      );
      for (const stop of stops) {
        grad.addColorStop(stop.position, stop.cssColor);
      }
      return grad;
    }
    case 'GRADIENT_DIAMOND': {
      const stops = resolveGradientStops(paint.stops, paintOpacity);
      if (stops.length === 0) return null;
      const geom = getRadialGradientGeometry(
        paint,
        bounds.width,
        bounds.height
      );
      const radius = Math.max(1e-3, geom.radius);
      const grad = ctx.createRadialGradient(
        ox + geom.center.x,
        oy + geom.center.y,
        0,
        ox + geom.center.x,
        oy + geom.center.y,
        radius
      );
      for (const stop of stops) {
        grad.addColorStop(stop.position, stop.cssColor);
      }
      return grad;
    }
    case 'GRADIENT_ANGULAR': {
      const stops = resolveGradientStops(paint.stops, paintOpacity);
      if (stops.length === 0) return null;
      const geom = getRadialGradientGeometry(
        paint,
        bounds.width,
        bounds.height
      );
      if (typeof ctx.createConicGradient === 'function') {
        const grad = ctx.createConicGradient(
          geom.angleRad,
          ox + geom.center.x,
          oy + geom.center.y
        );
        for (const stop of stops) {
          grad.addColorStop(stop.position, stop.cssColor);
        }
        return grad;
      }
      return stops[0]!.cssColor;
    }
    case 'GRADIENT_FREEFORM': {
      const firstPt = paint.points[0] ?? paint.meshGrid?.vertices[0];
      if (!firstPt) return null;
      return rgbaToCssRgb(applyOpacityToColor(firstPt.color, paintOpacity));
    }
    case 'IMAGE': {
      const entry = resolveImageEntry(imageLoader, paint.assetId);
      if (!entry) return null;
      const pattern = ctx.createPattern(
        entry.image,
        paint.scaleMode === 'TILE' ? 'repeat' : 'no-repeat'
      );
      return pattern;
    }
  }
}

function drawImageScaled(
  ctx: CanvasRenderContext,
  entry: ImageAssetEntry,
  targetW: number,
  targetH: number,
  scaleMode: ImageNode['scaleMode'],
  cropRect?: Rect
): void {
  const srcW = entry.width;
  const srcH = entry.height;
  if (srcW <= 0 || srcH <= 0 || targetW <= 0 || targetH <= 0) return;

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, targetW, targetH);
  ctx.clip();

  if (scaleMode === 'TILE') {
    const pattern = ctx.createPattern(entry.image, 'repeat');
    if (pattern) {
      ctx.fillStyle = pattern;
      ctx.fillRect(0, 0, targetW, targetH);
    } else {
      for (let y = 0; y < targetH; y += srcH) {
        for (let x = 0; x < targetW; x += srcW) {
          ctx.drawImage(entry.image, x, y, srcW, srcH);
        }
      }
    }
    ctx.restore();
    return;
  }

  if (scaleMode === 'CROP' && cropRect && cropRect.width > 0 && cropRect.height > 0) {
    ctx.drawImage(
      entry.image,
      cropRect.x,
      cropRect.y,
      cropRect.width,
      cropRect.height,
      0,
      0,
      targetW,
      targetH
    );
    ctx.restore();
    return;
  }

  if (scaleMode === 'FIT') {
    const scale = Math.min(targetW / srcW, targetH / srcH);
    const dw = srcW * scale;
    const dh = srcH * scale;
    const dx = (targetW - dw) * 0.5;
    const dy = (targetH - dh) * 0.5;
    ctx.drawImage(entry.image, dx, dy, dw, dh);
    ctx.restore();
    return;
  }

  // FILL (cover)
  const scale = Math.max(targetW / srcW, targetH / srcH);
  const dw = srcW * scale;
  const dh = srcH * scale;
  const dx = (targetW - dw) * 0.5;
  const dy = (targetH - dh) * 0.5;
  ctx.drawImage(entry.image, dx, dy, dw, dh);
  ctx.restore();
}

function drawFreeformGradientLayers(
  ctx: CanvasRenderContext,
  paint: Extract<Paint, { type: 'GRADIENT_FREEFORM' }>,
  bounds: PaintBoundsBox
): void {
  const pts =
    paint.points.length > 0
      ? paint.points
      : (paint.meshGrid?.vertices ?? []).map((v, idx) => ({
          id: `mesh-${idx}`,
          x: v.x,
          y: v.y,
          color: v.color,
          radius: 0.65,
          strength: 1,
        }));

  if (pts.length === 0) return;

  const ox = bounds.x ?? 0;
  const oy = bounds.y ?? 0;
  const baseColor = applyOpacityToColor(pts[0]!.color, paint.opacity);
  ctx.fillStyle = rgbaToCssRgb(baseColor);
  ctx.fillRect(ox, oy, bounds.width, bounds.height);

  const diag = Math.max(1, Math.hypot(bounds.width, bounds.height));
  for (const pt of pts) {
    const cx = ox + pt.x * bounds.width;
    const cy = oy + pt.y * bounds.height;
    const radius = Math.max(1, pt.radius * diag * 0.75);
    const eff = applyOpacityToColor(pt.color, paint.opacity * clamp01(pt.strength));
    const transparent: ColorRGBA = { ...eff, a: 0 };
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
    grad.addColorStop(0, rgbaToCssRgb(eff));
    grad.addColorStop(1, rgbaToCssRgb(transparent));
    ctx.fillStyle = grad;
    ctx.fillRect(ox, oy, bounds.width, bounds.height);
  }
}

function drawBufferedGradientPaint(
  ctx: CanvasRenderContext,
  paint: Paint,
  bounds: PaintBoundsBox,
  helpers: PaintRenderHelpers
): boolean {
  const ox = bounds.x ?? 0;
  const oy = bounds.y ?? 0;
  const w = Math.max(1, bounds.width);
  const h = Math.max(1, bounds.height);
  const fullBufW = Math.max(1, Math.min(MAX_GRADIENT_BITMAP_DIM, Math.ceil(w)));
  const fullBufH = Math.max(1, Math.min(MAX_GRADIENT_BITMAP_DIM, Math.ceil(h)));

  if (paint.type === 'GRADIENT_FREEFORM') {
    const fullHash = computeFreeformPaintHash(paint, fullBufW, fullBufH);
    const fullCached = helpers.cache.get(helpers.nodeId, fullHash);
    if (fullCached instanceof Uint8ClampedArray) {
      return drawRgbaBufferToContext(
        ctx,
        fullCached,
        fullBufW,
        fullBufH,
        { x: ox, y: oy, width: w, height: h },
        helpers.offscreenFactory
      );
    }
    const maxDim = helpers.interactivePreview
      ? PREVIEW_GRADIENT_BITMAP_DIM
      : MAX_GRADIENT_BITMAP_DIM;
    const bufW = Math.max(1, Math.min(maxDim, Math.ceil(w)));
    const bufH = Math.max(1, Math.min(maxDim, Math.ceil(h)));
    const cacheId = helpers.interactivePreview
      ? (`grad-preview:${helpers.nodeId}` as NodeId)
      : helpers.nodeId;
    const paintHash = computeFreeformPaintHash(paint, bufW, bufH);
    let rgba = helpers.cache.get(cacheId, paintHash) as
      | Uint8ClampedArray
      | undefined;
    if (!(rgba instanceof Uint8ClampedArray)) {
      rgba = renderFreeformGradientRgba(paint, bufW, bufH);
      helpers.cache.set(cacheId, paintHash, rgba, rgba.byteLength);
    }
    return drawRgbaBufferToContext(
      ctx,
      rgba,
      bufW,
      bufH,
      { x: ox, y: oy, width: w, height: h },
      helpers.offscreenFactory
    );
  }

  if (paint.type === 'GRADIENT_DIAMOND') {
    const fullHash = computeDiamondPaintHash(paint, fullBufW, fullBufH);
    const fullCached = helpers.cache.get(helpers.nodeId, fullHash);
    if (fullCached instanceof Uint8ClampedArray) {
      return drawRgbaBufferToContext(
        ctx,
        fullCached,
        fullBufW,
        fullBufH,
        { x: ox, y: oy, width: w, height: h },
        helpers.offscreenFactory
      );
    }
    const maxDim = helpers.interactivePreview
      ? PREVIEW_GRADIENT_BITMAP_DIM
      : MAX_GRADIENT_BITMAP_DIM;
    const bufW = Math.max(1, Math.min(maxDim, Math.ceil(w)));
    const bufH = Math.max(1, Math.min(maxDim, Math.ceil(h)));
    const cacheId = helpers.interactivePreview
      ? (`grad-preview:${helpers.nodeId}` as NodeId)
      : helpers.nodeId;
    const paintHash = computeDiamondPaintHash(paint, bufW, bufH);
    let rgba = helpers.cache.get(cacheId, paintHash) as
      | Uint8ClampedArray
      | undefined;
    if (!(rgba instanceof Uint8ClampedArray)) {
      rgba = renderDiamondGradientRgba(paint, bufW, bufH);
      helpers.cache.set(cacheId, paintHash, rgba, rgba.byteLength);
    }
    return drawRgbaBufferToContext(
      ctx,
      rgba,
      bufW,
      bufH,
      { x: ox, y: oy, width: w, height: h },
      helpers.offscreenFactory
    );
  }

  if (
    paint.type === 'GRADIENT_ANGULAR' &&
    typeof ctx.createConicGradient !== 'function'
  ) {
    const maxDim = helpers.interactivePreview
      ? PREVIEW_GRADIENT_BITMAP_DIM
      : MAX_GRADIENT_BITMAP_DIM;
    const bufW = Math.max(1, Math.min(maxDim, Math.ceil(w)));
    const bufH = Math.max(1, Math.min(maxDim, Math.ceil(h)));
    const rgba = renderAngularGradientRgba(paint, bufW, bufH);
    return drawRgbaBufferToContext(
      ctx,
      rgba,
      bufW,
      bufH,
      { x: ox, y: oy, width: w, height: h },
      helpers.offscreenFactory
    );
  }

  return false;
}

function fillCurrentPathWithPaints(
  ctx: CanvasRenderContext,
  fills: Paint[],
  bounds: PaintBoundsBox,
  fillRule: 'nonzero' | 'evenodd',
  imageLoader: ImageLoader | undefined,
  retracePath?: () => void,
  helpers?: PaintRenderHelpers
): void {
  const ox = bounds.x ?? 0;
  const oy = bounds.y ?? 0;

  for (let i = 0; i < fills.length; i += 1) {
    const paint = fills[i]!;
    if (!paint.visible || paint.opacity <= 0) continue;

    const hasCustomBlend =
      paint.blendMode !== 'NORMAL' && paint.blendMode !== 'PASS_THROUGH';

    if (
      paint.type === 'GRADIENT_FREEFORM' ||
      paint.type === 'GRADIENT_DIAMOND' ||
      (paint.type === 'GRADIENT_ANGULAR' &&
        typeof ctx.createConicGradient !== 'function')
    ) {
      if (helpers) {
        ctx.save();
        if (hasCustomBlend) {
          ctx.globalCompositeOperation = mapBlendMode(paint.blendMode);
        }
        ctx.clip(fillRule);
        const drawn = drawBufferedGradientPaint(ctx, paint, bounds, helpers);
        if (!drawn && paint.type === 'GRADIENT_FREEFORM') {
          drawFreeformGradientLayers(ctx, paint, bounds);
        } else if (!drawn) {
          const style = paintToCanvasStyle(ctx, paint, bounds, imageLoader);
          if (style !== null) {
            ctx.fillStyle = style;
            ctx.fillRect(ox, oy, bounds.width, bounds.height);
          }
        }
        ctx.restore();
        if (retracePath) retracePath();
        continue;
      }
      if (paint.type === 'GRADIENT_FREEFORM') {
        ctx.save();
        if (hasCustomBlend) {
          ctx.globalCompositeOperation = mapBlendMode(paint.blendMode);
        }
        ctx.clip(fillRule);
        drawFreeformGradientLayers(ctx, paint, bounds);
        ctx.restore();
        if (retracePath) retracePath();
        continue;
      }
    }

    if (paint.type === 'IMAGE') {
      ctx.save();
      if (hasCustomBlend) {
        ctx.globalCompositeOperation = mapBlendMode(paint.blendMode);
      }
      const entry = resolveImageEntry(imageLoader, paint.assetId);
      if (entry) {
        ctx.globalAlpha *= clamp01(paint.opacity);
        ctx.clip(fillRule);
        if (ox !== 0 || oy !== 0) {
          ctx.translate(ox, oy);
        }
        drawImageScaled(
          ctx,
          entry,
          bounds.width,
          bounds.height,
          paint.scaleMode
        );
      }
      ctx.restore();
      if (retracePath) retracePath();
      continue;
    }

    const style = paintToCanvasStyle(ctx, paint, bounds, imageLoader);
    if (style !== null) {
      if (hasCustomBlend) {
        ctx.save();
        ctx.globalCompositeOperation = mapBlendMode(paint.blendMode);
        ctx.fillStyle = style;
        ctx.fill(fillRule);
        ctx.restore();
      } else {
        ctx.fillStyle = style;
        ctx.fill(fillRule);
      }
    }
  }
}

function evalOrientedSegmentSync(
  seg: VectorSegment,
  forward: boolean,
  v0: VectorVertex,
  v1: VectorVertex,
  t: number
): Point {
  const p0 = forward ? v0 : v1;
  const p3 = forward ? v1 : v0;
  const tStart = forward ? seg.tangentStart : seg.tangentEnd;
  const tEnd = forward ? seg.tangentEnd : seg.tangentStart;

  if (!isNonZeroPoint(tStart) && !isNonZeroPoint(tEnd)) {
    return {
      x: p0.x + (p3.x - p0.x) * t,
      y: p0.y + (p3.y - p0.y) * t,
    };
  }
  const mt = 1 - t;
  const p1x = p0.x + (tStart?.x ?? 0);
  const p1y = p0.y + (tStart?.y ?? 0);
  const p2x = p3.x + (tEnd?.x ?? 0);
  const p2y = p3.y + (tEnd?.y ?? 0);
  return {
    x:
      mt * mt * mt * p0.x +
      3 * mt * mt * t * p1x +
      3 * mt * t * t * p2x +
      t * t * t * p3.x,
    y:
      mt * mt * mt * p0.y +
      3 * mt * mt * t * p1y +
      3 * mt * t * t * p2y +
      t * t * t * p3.y,
  };
}

function traceVariableWidthEnvelopeSync(
  ctx: CanvasRenderContext,
  network: VectorNetwork,
  stroke: Stroke
): boolean {
  const profile = stroke.widthProfile;
  if (!profile || profile.length === 0 || network.segments.length === 0) {
    return false;
  }

  const vertexMap = new Map(network.vertices.map((v) => [v.id, v]));
  const segmentMap = new Map(network.segments.map((s) => [s.id, s]));
  const emitted = new Set<string>();

  interface ChainSpec {
    closed: boolean;
    items: Array<{ seg: VectorSegment; forward: boolean; v0: VectorVertex; v1: VectorVertex }>;
  }
  const chains: ChainSpec[] = [];

  for (const region of network.regions) {
    for (const loop of region.loops) {
      if (loop.length === 0) continue;
      const firstSeg = segmentMap.get(loop[0]!);
      if (!firstSeg) continue;
      let currId = firstSeg.start;
      if (loop.length > 1) {
        const secondSeg = segmentMap.get(loop[1]!);
        if (
          secondSeg &&
          firstSeg.end !== secondSeg.start &&
          firstSeg.end !== secondSeg.end &&
          (firstSeg.start === secondSeg.start ||
            firstSeg.start === secondSeg.end)
        ) {
          currId = firstSeg.end;
        }
      }
      const items: ChainSpec['items'] = [];
      for (const segId of loop) {
        const seg = segmentMap.get(segId);
        if (!seg) continue;
        emitted.add(segId);
        const forward = seg.start === currId;
        const v0 = vertexMap.get(forward ? seg.start : seg.end);
        const v1 = vertexMap.get(forward ? seg.end : seg.start);
        if (v0 && v1) {
          items.push({ seg, forward, v0, v1 });
          currId = v1.id;
        }
      }
      if (items.length > 0) chains.push({ closed: true, items });
    }
  }

  let currOpen: ChainSpec | null = null;
  let openEndId: string | null = null;
  for (const seg of network.segments) {
    if (emitted.has(seg.id)) continue;
    emitted.add(seg.id);
    const vStart = vertexMap.get(seg.start);
    const vEnd = vertexMap.get(seg.end);
    if (!vStart || !vEnd) continue;

    if (currOpen && openEndId === seg.start) {
      currOpen.items.push({ seg, forward: true, v0: vStart, v1: vEnd });
      openEndId = seg.end;
    } else if (currOpen && openEndId === seg.end) {
      currOpen.items.push({ seg, forward: false, v0: vEnd, v1: vStart });
      openEndId = seg.start;
    } else {
      currOpen = {
        closed: false,
        items: [{ seg, forward: true, v0: vStart, v1: vEnd }],
      };
      chains.push(currOpen);
      openEndId = seg.end;
    }
  }

  ctx.beginPath();
  let drewAny = false;

  for (const chain of chains) {
    const samples: Array<{ pt: Point; tan: Point; s: number }> = [];
    let accLen = 0;
    let prevPt: Point | null = null;

    for (const item of chain.items) {
      const isCurved =
        isNonZeroPoint(item.seg.tangentStart) ||
        isNonZeroPoint(item.seg.tangentEnd);
      const steps = isCurved ? 28 : 8;
      for (let k = 0; k <= steps; k += 1) {
        if (k === 0 && samples.length > 0) continue;
        const t = k / steps;
        const pt = evalOrientedSegmentSync(
          item.seg,
          item.forward,
          item.v0,
          item.v1,
          t
        );
        if (prevPt) {
          accLen += Math.hypot(pt.x - prevPt.x, pt.y - prevPt.y);
        }
        const dt = 1e-3;
        const pA = evalOrientedSegmentSync(
          item.seg,
          item.forward,
          item.v0,
          item.v1,
          Math.max(0, t - dt)
        );
        const pB = evalOrientedSegmentSync(
          item.seg,
          item.forward,
          item.v0,
          item.v1,
          Math.min(1, t + dt)
        );
        const dx = pB.x - pA.x;
        const dy = pB.y - pA.y;
        const l = Math.hypot(dx, dy);
        const tan =
          l > 1e-9
            ? { x: dx / l, y: dy / l }
            : (samples[samples.length - 1]?.tan ?? { x: 1, y: 0 });
        samples.push({ pt, tan, s: accLen });
        prevPt = pt;
      }
    }

    if (samples.length < 2 || accLen <= 1e-9) continue;
    drewAny = true;

    const leftPts: Point[] = [];
    const rightPts: Point[] = [];
    for (const samp of samples) {
      const u = samp.s / accLen;
      const halfW = sampleStrokeWidthAt(profile, u, stroke.weight) * 0.5;
      const nx = -samp.tan.y;
      const ny = samp.tan.x;
      leftPts.push({ x: samp.pt.x + nx * halfW, y: samp.pt.y + ny * halfW });
      rightPts.push({ x: samp.pt.x - nx * halfW, y: samp.pt.y - ny * halfW });
    }

    if (chain.closed) {
      ctx.moveTo(leftPts[0]!.x, leftPts[0]!.y);
      for (let i = 1; i < leftPts.length; i += 1) {
        ctx.lineTo(leftPts[i]!.x, leftPts[i]!.y);
      }
      ctx.closePath();

      ctx.moveTo(
        rightPts[rightPts.length - 1]!.x,
        rightPts[rightPts.length - 1]!.y
      );
      for (let i = rightPts.length - 2; i >= 0; i -= 1) {
        ctx.lineTo(rightPts[i]!.x, rightPts[i]!.y);
      }
      ctx.closePath();
    } else {
      const startHalfW = sampleStrokeWidthAt(profile, 0, stroke.weight) * 0.5;
      const endHalfW = sampleStrokeWidthAt(profile, 1, stroke.weight) * 0.5;
      const startS = samples[0]!;
      const endS = samples[samples.length - 1]!;

      ctx.moveTo(leftPts[0]!.x, leftPts[0]!.y);
      for (let i = 1; i < leftPts.length; i += 1) {
        ctx.lineTo(leftPts[i]!.x, leftPts[i]!.y);
      }

      if (stroke.cap === 'ROUND' && endHalfW > 1e-6) {
        const baseA = Math.atan2(endS.tan.y, endS.tan.x);
        for (let k = 1; k < 8; k += 1) {
          const a = baseA + Math.PI / 2 - (Math.PI * k) / 8;
          ctx.lineTo(
            endS.pt.x + Math.cos(a) * endHalfW,
            endS.pt.y + Math.sin(a) * endHalfW
          );
        }
      } else if (stroke.cap === 'SQUARE' && endHalfW > 1e-6) {
        ctx.lineTo(
          leftPts[leftPts.length - 1]!.x + endS.tan.x * endHalfW,
          leftPts[leftPts.length - 1]!.y + endS.tan.y * endHalfW
        );
        ctx.lineTo(
          rightPts[rightPts.length - 1]!.x + endS.tan.x * endHalfW,
          rightPts[rightPts.length - 1]!.y + endS.tan.y * endHalfW
        );
      }

      for (let i = rightPts.length - 1; i >= 0; i -= 1) {
        ctx.lineTo(rightPts[i]!.x, rightPts[i]!.y);
      }

      if (stroke.cap === 'ROUND' && startHalfW > 1e-6) {
        const baseA = Math.atan2(-startS.tan.y, -startS.tan.x);
        for (let k = 1; k < 8; k += 1) {
          const a = baseA + Math.PI / 2 - (Math.PI * k) / 8;
          ctx.lineTo(
            startS.pt.x + Math.cos(a) * startHalfW,
            startS.pt.y + Math.sin(a) * startHalfW
          );
        }
      } else if (stroke.cap === 'SQUARE' && startHalfW > 1e-6) {
        ctx.lineTo(
          rightPts[0]!.x - startS.tan.x * startHalfW,
          rightPts[0]!.y - startS.tan.y * startHalfW
        );
        ctx.lineTo(
          leftPts[0]!.x - startS.tan.x * startHalfW,
          leftPts[0]!.y - startS.tan.y * startHalfW
        );
      }

      ctx.closePath();
    }
  }

  return drewAny;
}

function strokePathWithStrokes(
  ctx: CanvasRenderContext,
  strokes: Stroke[],
  bounds: { x: number; y: number; width: number; height: number },
  fillRule: 'nonzero' | 'evenodd',
  hasClosedRegions: boolean,
  imageLoader: ImageLoader | undefined,
  retraceAll: () => void,
  retraceClosed?: () => void,
  variableStrokeContext?: {
    node?: VectorPathNode;
    network: VectorNetwork;
    helpers: PaintRenderHelpers;
  }
): void {
  for (const stroke of strokes) {
    if (!stroke.visible || stroke.weight <= 0) continue;
    const visiblePaints = stroke.paints.filter(
      (p) => p.visible && p.opacity > 0
    );
    if (visiblePaints.length === 0) continue;

    if (
      stroke.widthProfile &&
      stroke.widthProfile.length > 0 &&
      variableStrokeContext
    ) {
      const { node, network, helpers } = variableStrokeContext;
      const strokeHash = node
        ? computeStrokeOutlineHash(node, stroke, node.warpModifier)
        : '';
      const cachedOutline =
        node && strokeHash
          ? (helpers.cache.get(node.id, strokeHash) as
              | VectorNetwork
              | undefined)
          : undefined;

      const traceOutline = () => {
        if (cachedOutline && Array.isArray(cachedOutline.vertices)) {
          traceVectorNetwork(ctx, cachedOutline, { appendToCurrentPath: false });
          return cachedOutline.regions.length > 0;
        }
        return traceVariableWidthEnvelopeSync(ctx, network, stroke);
      };

      ctx.save();
      if (stroke.align === 'INSIDE' && hasClosedRegions) {
        retraceAll();
        ctx.clip(fillRule);
      }
      if (traceOutline()) {
        const outlineFillRule: 'nonzero' | 'evenodd' =
          cachedOutline?.regions[0]?.fillRule ?? 'evenodd';
        fillCurrentPathWithPaints(
          ctx,
          visiblePaints,
          bounds,
          outlineFillRule,
          imageLoader,
          traceOutline,
          helpers
        );
      }
      ctx.restore();
      continue;
    }

    for (const paint of visiblePaints) {
      const style = paintToCanvasStyle(ctx, paint, bounds, imageLoader);
      if (style === null) continue;

      ctx.save();
      if (paint.blendMode !== 'NORMAL' && paint.blendMode !== 'PASS_THROUGH') {
        ctx.globalCompositeOperation = mapBlendMode(paint.blendMode);
      }
      ctx.strokeStyle = style;
      ctx.lineCap = mapLineCap(stroke.cap);
      ctx.lineJoin = mapLineJoin(stroke.join);
      ctx.miterLimit = Math.max(1, stroke.miterLimit || 4);
      ctx.setLineDash(stroke.dashPattern);
      ctx.lineDashOffset = stroke.dashOffset || 0;

      if (stroke.align === 'INSIDE' && hasClosedRegions) {
        retraceAll();
        ctx.clip(fillRule);
        retraceAll();
        ctx.lineWidth = stroke.weight * 2;
        ctx.stroke();
      } else if (stroke.align === 'OUTSIDE' && hasClosedRegions) {
        const pad = stroke.weight + 4;
        ctx.beginPath();
        ctx.rect(
          bounds.x - pad,
          bounds.y - pad,
          bounds.width + pad * 2,
          bounds.height + pad * 2
        );
        if (retraceClosed) {
          retraceClosed();
        } else {
          retraceAll();
        }
        ctx.clip('evenodd');
        retraceAll();
        ctx.lineWidth = stroke.weight * 2;
        ctx.stroke();
      } else {
        retraceAll();
        ctx.lineWidth = stroke.weight;
        ctx.stroke();
      }

      ctx.restore();
    }
  }
}

function applyNodeEffectsPre(
  ctx: CanvasRenderContext,
  effects: Effect[]
): void {
  const filters: string[] = [];
  for (const eff of effects) {
    if (!eff.visible) continue;
    if (eff.type === 'DROP_SHADOW') {
      ctx.shadowColor = rgbaToCssRgb(eff.color);
      ctx.shadowBlur = Math.max(0, eff.radius);
      ctx.shadowOffsetX = eff.offset.x;
      ctx.shadowOffsetY = eff.offset.y;
    } else if (eff.type === 'LAYER_BLUR' && eff.radius > 0) {
      filters.push(`blur(${eff.radius}px)`);
    } else if (eff.type === 'GLOW' && !eff.inner) {
      ctx.shadowColor = rgbaToCssRgb(
        applyOpacityToColor(eff.color, clamp01(eff.intensity))
      );
      ctx.shadowBlur = Math.max(0, eff.radius);
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;
    }
  }
  if (filters.length > 0 && 'filter' in ctx) {
    ctx.filter = filters.join(' ');
  }
}

function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MAX_NOISE_FIELD_CACHE_ENTRIES = 8;
const MAX_NOISE_FIELD_CACHE_BYTES = 12 * 1024 * 1024;
const noiseDeltaFieldCache = new Map<string, Int16Array>();
let noiseDeltaFieldCacheBytes = 0;

function getOrComputeNoiseDeltaField(
  w: number,
  h: number,
  monochrome: boolean,
  seed: number
): Int16Array {
  const key = `${w}:${h}:${monochrome ? 1 : 0}:${seed}`;
  const existing = noiseDeltaFieldCache.get(key);
  const len = w * h * (monochrome ? 1 : 3);
  if (existing && existing.length === len) {
    noiseDeltaFieldCache.delete(key);
    noiseDeltaFieldCache.set(key, existing);
    return existing;
  }

  const arr = new Int16Array(len);
  const rng = mulberry32(seed);
  for (let i = 0; i < len; i += 1) {
    arr[i] = Math.round((rng() - 0.5) * 65534);
  }

  const bytes = arr.byteLength;
  if (bytes <= MAX_NOISE_FIELD_CACHE_BYTES) {
    while (
      noiseDeltaFieldCache.size >= MAX_NOISE_FIELD_CACHE_ENTRIES ||
      noiseDeltaFieldCacheBytes + bytes > MAX_NOISE_FIELD_CACHE_BYTES
    ) {
      const oldestKey = noiseDeltaFieldCache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = noiseDeltaFieldCache.get(oldestKey);
      noiseDeltaFieldCache.delete(oldestKey);
      if (oldest) noiseDeltaFieldCacheBytes -= oldest.byteLength;
    }
    noiseDeltaFieldCache.set(key, arr);
    noiseDeltaFieldCacheBytes += bytes;
  }
  return arr;
}

function applyNoiseEffectToLayer(
  layer: OffscreenCanvasLike,
  amount: number,
  monochrome: boolean,
  seed: number
): void {
  if (
    amount <= 0 ||
    typeof layer.ctx.getImageData !== 'function' ||
    typeof layer.ctx.putImageData !== 'function'
  ) {
    return;
  }
  const imgData = layer.ctx.getImageData(0, 0, layer.width, layer.height);
  const data = imgData.data;
  const field = getOrComputeNoiseDeltaField(
    layer.width,
    layer.height,
    monochrome,
    seed
  );
  const scale = (clamp01(amount) * 255) / 32767;

  if (monochrome) {
    for (let p = 0, i = 0; i < data.length; p += 1, i += 4) {
      if ((data[i + 3] ?? 0) === 0) continue;
      const delta = Math.round(field[p]! * scale);
      const r = data[i]! + delta;
      const g = data[i + 1]! + delta;
      const b = data[i + 2]! + delta;
      data[i] = r < 0 ? 0 : r > 255 ? 255 : r;
      data[i + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
      data[i + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
    }
  } else {
    for (let p = 0, i = 0; i < data.length; p += 3, i += 4) {
      if ((data[i + 3] ?? 0) === 0) continue;
      const r = data[i]! + Math.round(field[p]! * scale);
      const g = data[i + 1]! + Math.round(field[p + 1]! * scale);
      const b = data[i + 2]! + Math.round(field[p + 2]! * scale);
      data[i] = r < 0 ? 0 : r > 255 ? 255 : r;
      data[i + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
      data[i + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
    }
  }
  layer.ctx.putImageData(imgData, 0, 0);
}

function createTintedSilhouette(
  source: OffscreenCanvasLike,
  color: ColorRGBA,
  spreadPx: number,
  offscreenFactory: (w: number, h: number) => OffscreenCanvasLike | null
): OffscreenCanvasLike | null {
  const sil = offscreenFactory(source.width, source.height);
  if (!sil) return null;

  const sctx = sil.ctx;
  if (spreadPx > 0.5) {
    const steps = 8;
    const r = Math.min(24, spreadPx);
    for (let k = 0; k < steps; k += 1) {
      const a = (k / steps) * Math.PI * 2;
      sctx.drawImage(source.canvas, Math.cos(a) * r, Math.sin(a) * r);
    }
  }
  sctx.drawImage(source.canvas, 0, 0);
  sctx.globalCompositeOperation = 'source-in';
  sctx.fillStyle = rgbaToCssRgb(color);
  sctx.fillRect(0, 0, sil.width, sil.height);
  sctx.globalCompositeOperation = 'source-over';
  return sil;
}

function applyInnerShadowOrGlowToLayer(
  layer: OffscreenCanvasLike,
  color: ColorRGBA,
  offset: Point,
  radiusPx: number,
  blendMode: BlendMode,
  offscreenFactory: (w: number, h: number) => OffscreenCanvasLike | null
): void {
  const invMask = offscreenFactory(layer.width, layer.height);
  const innerBuf = offscreenFactory(layer.width, layer.height);
  if (!invMask || !innerBuf) return;

  // Build inverted mask: opaque outside node, transparent inside node
  invMask.ctx.fillStyle = '#000000';
  invMask.ctx.fillRect(0, 0, invMask.width, invMask.height);
  invMask.ctx.globalCompositeOperation = 'destination-out';
  invMask.ctx.drawImage(layer.canvas, 0, 0);
  invMask.ctx.globalCompositeOperation = 'source-over';

  // Blur inverted mask shifted by offset, then tint to color
  innerBuf.ctx.save();
  if (radiusPx > 0 && 'filter' in innerBuf.ctx) {
    innerBuf.ctx.filter = `blur(${radiusPx}px)`;
  }
  innerBuf.ctx.drawImage(invMask.canvas, offset.x, offset.y);
  innerBuf.ctx.restore();

  innerBuf.ctx.globalCompositeOperation = 'source-in';
  innerBuf.ctx.fillStyle = rgbaToCssRgb(color);
  innerBuf.ctx.fillRect(0, 0, innerBuf.width, innerBuf.height);

  // Clip inner shadow to original layer alpha
  innerBuf.ctx.globalCompositeOperation = 'destination-in';
  innerBuf.ctx.drawImage(layer.canvas, 0, 0);

  // Composite onto layer
  layer.ctx.save();
  layer.ctx.setTransform(1, 0, 0, 1, 0, 0);
  layer.ctx.globalCompositeOperation = mapBlendMode(blendMode);
  layer.ctx.drawImage(innerBuf.canvas, 0, 0);
  layer.ctx.restore();
}

function applyEdgeFeatherToLayer(
  layer: OffscreenCanvasLike,
  radiusPx: number,
  offscreenFactory: (w: number, h: number) => OffscreenCanvasLike | null
): void {
  if (radiusPx <= 0) return;
  const maskBuf = offscreenFactory(layer.width, layer.height);
  if (!maskBuf) return;

  maskBuf.ctx.save();
  if ('filter' in maskBuf.ctx) {
    maskBuf.ctx.filter = `blur(${radiusPx}px)`;
  }
  maskBuf.ctx.drawImage(layer.canvas, 0, 0);
  maskBuf.ctx.restore();

  layer.ctx.save();
  layer.ctx.setTransform(1, 0, 0, 1, 0, 0);
  layer.ctx.globalCompositeOperation = 'destination-in';
  layer.ctx.drawImage(maskBuf.canvas, 0, 0);
  layer.ctx.restore();
}

function applyLayerBlurToLayer(
  layer: OffscreenCanvasLike,
  radiusPx: number,
  offscreenFactory: (w: number, h: number) => OffscreenCanvasLike | null
): void {
  if (radiusPx <= 0) return;
  const blurBuf = offscreenFactory(layer.width, layer.height);
  if (!blurBuf) return;

  blurBuf.ctx.save();
  if ('filter' in blurBuf.ctx) {
    blurBuf.ctx.filter = `blur(${radiusPx}px)`;
  }
  blurBuf.ctx.drawImage(layer.canvas, 0, 0);
  blurBuf.ctx.restore();

  layer.ctx.save();
  layer.ctx.setTransform(1, 0, 0, 1, 0, 0);
  layer.ctx.clearRect(0, 0, layer.width, layer.height);
  layer.ctx.drawImage(blurBuf.canvas, 0, 0);
  layer.ctx.restore();
}

function traceNodeGeometryForClip(
  ctx: CanvasRenderContext,
  doc: DocumentState,
  node: SceneNode,
  cache: TransientRenderCache<unknown>
): boolean {
  if (node.type === 'SHAPE') {
    traceShapeNode(ctx, node, false);
    return true;
  }
  if (node.type === 'VECTOR_PATH') {
    const net = resolveVectorPathNetwork(node, cache);
    traceVectorNetwork(ctx, net, { appendToCurrentPath: false });
    return true;
  }
  if (
    node.type === 'FRAME' ||
    node.type === 'COMPONENT' ||
    node.type === 'COMPONENT_SET' ||
    node.type === 'IMAGE' ||
    node.type === 'SECTION'
  ) {
    ctx.beginPath();
    ctx.rect(
      0,
      0,
      Math.max(0, node.size.width),
      Math.max(0, node.size.height)
    );
    return true;
  }
  if (node.type === 'ARTBOARD_REF') {
    traceArtboardRefClipPath(
      ctx,
      Math.max(0, node.size.width),
      Math.max(0, node.size.height),
      node.cornerRadii
    );
    return true;
  }
  if (node.type === 'BOOLEAN_OP') {
    const cached = lookupTransientCache(cache, doc, node);
    if (cached && cached.length > 0 && cached[0]!.type === 'VECTOR_PATH') {
      traceVectorNetwork(ctx, cached[0]!.network, { appendToCurrentPath: false });
      return true;
    }
  }
  return false;
}

function lookupTransientCache(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  cache: TransientRenderCache<any> | undefined,
  doc: DocumentState,
  node: BooleanOpNode | ProceduralNode | NodeGraphNode
): SceneNode[] | undefined {
  if (!cache) return undefined;
  const computedHash = computeNodeSourceHash(doc, node);
  let res = cache.get(node.id, computedHash);
  if (res === undefined && node.type === 'PROCEDURAL') {
    res = cache.get(node.id, computeProceduralCompatHash(node));
  }
  if (res === undefined) {
    res = cache.get(node.id, 'latest') ?? cache.get(node.id, '');
  }
  return Array.isArray(res) ? (res as SceneNode[]) : undefined;
}

function resolveVectorPathNetwork(
  node: VectorPathNode,
  cache: TransientRenderCache<unknown>
): VectorNetwork {
  if (!node.warpModifier) {
    return node.network;
  }
  const warpHash = computeWarpHash(node);
  const cached = cache.get(node.id, warpHash) as VectorNetwork | undefined;
  if (cached && Array.isArray(cached.vertices)) {
    return cached;
  }
  const warped = applyWarpModifier(node.network, node.warpModifier);
  cache.set(
    node.id,
    warpHash,
    warped,
    Math.max(512, warped.vertices.length * 64 + warped.segments.length * 96)
  );
  return warped;
}

function renderRectFillsAndStrokes(
  ctx: CanvasRenderContext,
  node: SceneNode,
  imageLoader: ImageLoader | undefined,
  helpers: PaintRenderHelpers
): void {
  const w = Math.max(0, node.size.width);
  const h = Math.max(0, node.size.height);
  if (w <= 0 || h <= 0) return;

  const hasFills = node.fills.some((f) => f.visible && f.opacity > 0);
  const hasStrokes = node.strokes.some((s) => s.visible && s.weight > 0);
  if (!hasFills && !hasStrokes) return;

  const traceRect = () => {
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
  };
  const appendRect = () => {
    ctx.rect(0, 0, w, h);
  };

  if (hasFills) {
    traceRect();
    fillCurrentPathWithPaints(
      ctx,
      node.fills,
      { x: 0, y: 0, width: w, height: h },
      'nonzero',
      imageLoader,
      traceRect,
      helpers
    );
  }

  if (hasStrokes) {
    strokePathWithStrokes(
      ctx,
      node.strokes,
      { x: 0, y: 0, width: w, height: h },
      'nonzero',
      true,
      imageLoader,
      traceRect,
      appendRect
    );
  }
}

function resolvePathNodeForText(
  doc: DocumentState,
  pathNodeId: NodeId,
  textWorld: Matrix2D,
  cache: TransientRenderCache<unknown>
): VectorNetwork | null {
  const target = doc.nodes[pathNodeId];
  if (!target || !target.visible) return null;

  let localNet: VectorNetwork | null = null;
  if (target.type === 'VECTOR_PATH') {
    localNet = resolveVectorPathNetwork(target, cache);
  } else if (target.type === 'SHAPE') {
    localNet = shapeNodeToVectorNetwork(target);
  } else if (target.type === 'BOOLEAN_OP') {
    const cached = lookupTransientCache(cache, doc, target);
    if (cached && cached.length > 0 && cached[0]!.type === 'VECTOR_PATH') {
      localNet = cached[0]!.network;
    }
  }
  if (!localNet) return null;

  const invTextWorld = invertMatrix(textWorld);
  if (!invTextWorld) return localNet;

  const pathWorld = getNodeWorldMatrix(doc, pathNodeId);
  const relMatrix = multiplyMatrices(invTextWorld, pathWorld);
  return transformVectorNetwork(localNet, relMatrix);
}

function estimateTextLayoutBytes(layout: TextLayoutResult): number {
  let total = 256 + layout.lines.length * 96;
  for (let i = 0; i < layout.glyphs.length; i += 1) {
    total += 160 + (layout.glyphs[i]!.pathD?.length ?? 0) * 2;
  }
  return total;
}

function renderTextNode(
  ctx: CanvasRenderContext,
  doc: DocumentState,
  node: TextNode,
  nodeWorld: Matrix2D,
  fontRegistry: FontRegistry,
  imageLoader: ImageLoader | undefined,
  helpers: PaintRenderHelpers
): void {
  const layoutCacheNodeId = computeTextLayoutCacheNodeId(node.id);
  const layoutHash = computeTextLayoutHash(node, doc, fontRegistry, nodeWorld);
  let layout = helpers.cache.get(layoutCacheNodeId, layoutHash) as
    | TextLayoutResult
    | undefined;
  if (!layout || !Array.isArray(layout.glyphs)) {
    layout = layoutText(node, fontRegistry, {
      resolvePath: (pathNodeId) =>
        resolvePathNodeForText(doc, pathNodeId, nodeWorld, helpers.cache),
    });
    helpers.cache.set(
      layoutCacheNodeId,
      layoutHash,
      layout,
      estimateTextLayoutBytes(layout)
    );
  }

  if (layout.glyphs.length === 0) {
    return;
  }

  const textBounds = {
    x: layout.bounds.x,
    y: layout.bounds.y,
    width: Math.max(1, layout.bounds.width || node.size.width),
    height: Math.max(1, layout.bounds.height || node.size.height),
  };

  const parsedGlyphPaths = getParsedGlyphPathsForLayout(layout);
  const nodeVisibleFills = node.fills.filter((f) => f.visible && f.opacity > 0);
  const visibleStrokes =
    node.strokes.length > 0
      ? node.strokes.filter(
          (s) => s.visible && s.weight > 0 && s.paints.some((p) => p.visible)
        )
      : [];

  for (let gIdx = 0; gIdx < layout.glyphs.length; gIdx += 1) {
    const glyph = layout.glyphs[gIdx]!;
    const glyphOps = parsedGlyphPaths[gIdx] ?? null;
    if (!glyphOps && glyph.unicode.trim().length === 0) {
      continue;
    }

    let visibleFills: Paint[];
    if (glyph.fills && glyph.fills.length > 0) {
      visibleFills =
        glyph.fills === node.fills
          ? nodeVisibleFills
          : glyph.fills.filter((f) => f.visible && f.opacity > 0);
    } else if (glyph.fill) {
      visibleFills =
        glyph.fill.visible && glyph.fill.opacity > 0 ? [glyph.fill] : [];
    } else {
      visibleFills = nodeVisibleFills;
    }

    if (visibleFills.length === 0 && visibleStrokes.length === 0) {
      continue;
    }

    ctx.save();
    ctx.translate(glyph.x, glyph.y);
    if (glyph.rotationRad !== 0) {
      ctx.rotate(glyph.rotationRad);
    }

    const glyphPaintBounds: PaintBoundsBox = {
      x: 0,
      y: -glyph.fontSize,
      width: Math.max(1, glyph.advanceWidth || glyph.fontSize),
      height: Math.max(1, glyph.fontSize * 1.2),
    };

    if (glyphOps) {
      ctx.beginPath();
      replayPathOps(ctx, glyphOps);
      for (let fIdx = 0; fIdx < visibleFills.length; fIdx += 1) {
        const fill = visibleFills[fIdx]!;
        if (
          fill.type === 'GRADIENT_FREEFORM' ||
          fill.type === 'GRADIENT_DIAMOND'
        ) {
          ctx.save();
          if (fill.blendMode !== 'NORMAL' && fill.blendMode !== 'PASS_THROUGH') {
            ctx.globalCompositeOperation = mapBlendMode(fill.blendMode);
          }
          ctx.clip('nonzero');
          drawBufferedGradientPaint(ctx, fill, textBounds, helpers);
          ctx.restore();
          ctx.beginPath();
          replayPathOps(ctx, glyphOps);
          continue;
        }
        const style = paintToCanvasStyle(
          ctx,
          fill,
          glyphPaintBounds,
          imageLoader
        );
        if (style !== null) {
          const customBlend =
            fill.blendMode !== 'NORMAL' && fill.blendMode !== 'PASS_THROUGH';
          if (customBlend) {
            ctx.save();
            ctx.globalCompositeOperation = mapBlendMode(fill.blendMode);
            ctx.fillStyle = style;
            ctx.fill('nonzero');
            ctx.restore();
          } else {
            ctx.fillStyle = style;
            ctx.fill('nonzero');
          }
        }
      }
      for (const stroke of visibleStrokes) {
        for (const paint of stroke.paints) {
          if (!paint.visible || paint.opacity <= 0) continue;
          const style = paintToCanvasStyle(
            ctx,
            paint,
            glyphPaintBounds,
            imageLoader
          );
          if (style === null) continue;
          ctx.save();
          ctx.strokeStyle = style;
          ctx.lineWidth = stroke.weight;
          ctx.lineCap = mapLineCap(stroke.cap);
          ctx.lineJoin = mapLineJoin(stroke.join);
          ctx.miterLimit = Math.max(1, stroke.miterLimit || 4);
          ctx.setLineDash(stroke.dashPattern);
          ctx.lineDashOffset = stroke.dashOffset || 0;
          ctx.stroke();
          ctx.restore();
        }
      }
    } else {
      const run = node.runs[glyph.runIndex];
      const fontStyle = run?.fontStyle === 'italic' ? 'italic' : 'normal';
      ctx.font = `${fontStyle} ${glyph.fontWeight} ${glyph.fontSize}px "${glyph.fontFamily}", sans-serif`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';

      for (let fIdx = 0; fIdx < visibleFills.length; fIdx += 1) {
        const fill = visibleFills[fIdx]!;
        const style = paintToCanvasStyle(
          ctx,
          fill,
          glyphPaintBounds,
          imageLoader
        );
        if (style !== null) {
          const customBlend =
            fill.blendMode !== 'NORMAL' && fill.blendMode !== 'PASS_THROUGH';
          if (customBlend) {
            ctx.save();
            ctx.globalCompositeOperation = mapBlendMode(fill.blendMode);
            ctx.fillStyle = style;
            ctx.fillText(glyph.unicode, 0, 0);
            ctx.restore();
          } else {
            ctx.fillStyle = style;
            ctx.fillText(glyph.unicode, 0, 0);
          }
        }
      }
      for (const stroke of visibleStrokes) {
        for (const paint of stroke.paints) {
          if (!paint.visible || paint.opacity <= 0) continue;
          const style = paintToCanvasStyle(
            ctx,
            paint,
            glyphPaintBounds,
            imageLoader
          );
          if (style === null) continue;
          ctx.save();
          ctx.strokeStyle = style;
          ctx.lineWidth = stroke.weight;
          ctx.lineCap = mapLineCap(stroke.cap);
          ctx.lineJoin = mapLineJoin(stroke.join);
          ctx.miterLimit = Math.max(1, stroke.miterLimit || 4);
          ctx.setLineDash(stroke.dashPattern);
          ctx.lineDashOffset = stroke.dashOffset || 0;
          ctx.strokeText(glyph.unicode, 0, 0);
          ctx.restore();
        }
      }
    }

    ctx.restore();
  }
}

interface CachedProcessedImage {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
}

function isCachedProcessedImage(val: unknown): val is CachedProcessedImage {
  return (
    Boolean(val) &&
    typeof val === 'object' &&
    (val as CachedProcessedImage).rgba instanceof Uint8ClampedArray &&
    typeof (val as CachedProcessedImage).width === 'number' &&
    typeof (val as CachedProcessedImage).height === 'number'
  );
}

function extractNodePrintTextures(node: SceneNode): PrintTextureLayer[] {
  if (node.type === 'IMAGE') return [];
  const raw =
    node.pluginData?.__printTextures ?? node.pluginData?.printTextures;
  if (!raw) return [];
  let list: unknown[] | null = null;
  if (Array.isArray(raw)) {
    list = raw;
  } else if (
    typeof raw === 'object' &&
    Array.isArray((raw as { layers?: unknown }).layers)
  ) {
    list = (raw as { layers: unknown[] }).layers;
  }
  if (!list) return [];
  const valid = list.filter(
    (item): item is PrintTextureLayer =>
      Boolean(item) &&
      typeof item === 'object' &&
      typeof (item as PrintTextureLayer).kind === 'string'
  );
  return hasActivePrintTextures(valid) ? valid : [];
}

function renderImageNode(
  ctx: CanvasRenderContext,
  node: ImageNode,
  imageLoader: ImageLoader | undefined,
  helpers?: PaintRenderHelpers
): void {
  const w = Math.max(0, node.size.width);
  const h = Math.max(0, node.size.height);
  if (w <= 0 || h <= 0) return;

  const entry = resolveImageEntry(imageLoader, node.assetId);
  if (entry) {
    const needsProcessing =
      hasActiveImageAdjustments(node.adjustments) ||
      hasActivePrintTextures(node.printTextures);

    if (needsProcessing && helpers) {
      const fullMaxDim = 4096;
      const fullScaleDown =
        Math.max(entry.width, entry.height) > fullMaxDim
          ? fullMaxDim / Math.max(entry.width, entry.height)
          : 1;
      const fullProcW = Math.max(1, Math.round(entry.width * fullScaleDown));
      const fullProcH = Math.max(1, Math.round(entry.height * fullScaleDown));
      const fullImgHash = computeImageProcessHash(node, fullProcW, fullProcH);

      let scaleDown = fullScaleDown;
      let cachedImg = helpers.cache.get(node.id, fullImgHash);
      if (!isCachedProcessedImage(cachedImg)) {
        const usePreview = Boolean(helpers.interactivePreview);
        const maxDim = usePreview ? 320 : fullMaxDim;
        scaleDown =
          Math.max(entry.width, entry.height) > maxDim
            ? maxDim / Math.max(entry.width, entry.height)
            : 1;
        const procW = Math.max(1, Math.round(entry.width * scaleDown));
        const procH = Math.max(1, Math.round(entry.height * scaleDown));
        const cacheId = usePreview
          ? (`imgproc-preview:${node.id}` as NodeId)
          : node.id;
        const imgHash = computeImageProcessHash(node, procW, procH);
        cachedImg = helpers.cache.get(cacheId, imgHash);
        if (!isCachedProcessedImage(cachedImg)) {
          const srcOff = helpers.offscreenFactory(procW, procH);
          if (srcOff && typeof srcOff.ctx.getImageData === 'function') {
            srcOff.ctx.drawImage(entry.image, 0, 0, procW, procH);
            const rawData = srcOff.ctx.getImageData(0, 0, procW, procH);
            const processed = processImagePixels(
              rawData.data,
              procW,
              procH,
              node.adjustments,
              node.printTextures
            );
            cachedImg = { rgba: processed, width: procW, height: procH };
            helpers.cache.set(cacheId, imgHash, cachedImg, processed.byteLength);
          }
        }
      }

      if (isCachedProcessedImage(cachedImg)) {
        const uploadedCanvas = getOrUploadRgbaCanvas(
          ctx,
          cachedImg.rgba,
          cachedImg.width,
          cachedImg.height,
          helpers.offscreenFactory
        );
        if (uploadedCanvas) {
          const scaledCrop =
            node.cropRect && scaleDown !== 1
              ? {
                  x: node.cropRect.x * scaleDown,
                  y: node.cropRect.y * scaleDown,
                  width: node.cropRect.width * scaleDown,
                  height: node.cropRect.height * scaleDown,
                }
              : node.cropRect;

          drawImageScaled(
            ctx,
            {
              image: uploadedCanvas as CanvasImageLike,
              width: cachedImg.width,
              height: cachedImg.height,
            },
            w,
            h,
            node.scaleMode,
            scaledCrop
          );
          if (node.strokes.length > 0) {
            const traceRect = () => {
              ctx.beginPath();
              ctx.rect(0, 0, w, h);
            };
            const appendRect = () => {
              ctx.rect(0, 0, w, h);
            };
            strokePathWithStrokes(
              ctx,
              node.strokes,
              { x: 0, y: 0, width: w, height: h },
              'nonzero',
              true,
              imageLoader,
              traceRect,
              appendRect
            );
          }
          return;
        }
      }
    }

    drawImageScaled(ctx, entry, w, h, node.scaleMode, node.cropRect);
  } else {
    ctx.save();
    ctx.fillStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.55)';
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, Math.max(0, w - 1), Math.max(0, h - 1));
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(w, h);
    ctx.moveTo(w, 0);
    ctx.lineTo(0, h);
    ctx.stroke();
    ctx.restore();
  }

  if (node.strokes.length > 0) {
    const traceRect = () => {
      ctx.beginPath();
      ctx.rect(0, 0, w, h);
    };
    const appendRect = () => {
      ctx.rect(0, 0, w, h);
    };
    strokePathWithStrokes(
      ctx,
      node.strokes,
      { x: 0, y: 0, width: w, height: h },
      'nonzero',
      true,
      imageLoader,
      traceRect,
      appendRect
    );
  }
}

function renderProceduralFallback(
  ctx: CanvasRenderContext,
  node: ProceduralNode | NodeGraphNode
): void {
  const w = Math.max(1, node.size.width);
  const h = Math.max(1, node.size.height);
  ctx.save();
  ctx.strokeStyle = 'rgba(59, 130, 246, 0.45)';
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.strokeRect(0.5, 0.5, Math.max(0, w - 1), Math.max(0, h - 1));
  ctx.restore();
}

function computeLayoutGridTracksLocal(
  totalLength: number,
  crossLength: number,
  grid: LayoutGrid,
  isColumns: boolean
): Rect[] {
  const alignment = grid.alignment ?? 'STRETCH';
  const gutter = Math.max(0, grid.gutterSize ?? 0);
  const offset = grid.offset ?? 0;
  const sectionSize = grid.sectionSize;
  const rawCount = grid.count ?? -1;

  if (totalLength <= 0 || crossLength <= 0) return [];

  let count = 0;
  let trackSize = sectionSize;
  let startPos = offset;

  if (alignment === 'STRETCH') {
    const available = totalLength - 2 * offset;
    if (available <= 0) return [];
    if (rawCount < 0) {
      if (sectionSize <= 0) return [];
      count = Math.max(
        1,
        Math.floor((available + gutter) / (sectionSize + gutter))
      );
    } else {
      count = Math.max(0, rawCount);
    }
    if (count === 0) return [];
    const totalGutter = Math.max(0, count - 1) * gutter;
    trackSize = Math.max(0, (available - totalGutter) / count);
    startPos = offset;
  } else {
    if (sectionSize <= 0) return [];
    if (rawCount < 0) {
      const available =
        alignment === 'CENTER' ? totalLength : totalLength - offset;
      if (available <= 0) return [];
      count = Math.max(
        1,
        Math.floor((available + gutter) / (sectionSize + gutter))
      );
    } else {
      count = Math.max(0, rawCount);
    }
    if (count === 0) return [];

    const totalSpan = count * sectionSize + Math.max(0, count - 1) * gutter;
    if (alignment === 'MIN') {
      startPos = offset;
    } else if (alignment === 'MAX') {
      startPos = totalLength - offset - totalSpan;
    } else {
      startPos = (totalLength - totalSpan) * 0.5;
    }
  }

  const rects: Rect[] = [];
  for (let i = 0; i < count; i += 1) {
    const pos = startPos + i * (trackSize + gutter);
    if (isColumns) {
      rects.push({ x: pos, y: 0, width: trackSize, height: crossLength });
    } else {
      rects.push({ x: 0, y: pos, width: crossLength, height: trackSize });
    }
  }
  return rects;
}

function renderFrameLayoutGrids(
  ctx: CanvasRenderContext,
  frame: FrameNode,
  zoom: number
): void {
  if (!frame.layoutGrids || frame.layoutGrids.length === 0) return;
  const w = Math.max(0, frame.size.width);
  const h = Math.max(0, frame.size.height);
  if (w <= 0 || h <= 0) return;

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, w, h);
  ctx.clip('nonzero');

  for (const grid of frame.layoutGrids) {
    if (!grid.visible) continue;
    const cssColor = rgbaToCssRgb(grid.color);

    if (grid.pattern === 'GRID') {
      const step = grid.sectionSize;
      if (step <= 0 || !Number.isFinite(step)) continue;
      const offset = grid.offset ?? 0;
      const cols = Math.min(400, Math.ceil(Math.max(0, w - offset) / step));
      const rows = Math.min(400, Math.ceil(Math.max(0, h - offset) / step));
      ctx.strokeStyle = cssColor;
      ctx.lineWidth = 1 / Math.max(0.02, zoom);
      ctx.beginPath();
      for (let c = 0; c <= cols; c += 1) {
        const x = offset + c * step;
        if (x >= 0 && x <= w) {
          ctx.moveTo(x, 0);
          ctx.lineTo(x, h);
        }
      }
      for (let r = 0; r <= rows; r += 1) {
        const y = offset + r * step;
        if (y >= 0 && y <= h) {
          ctx.moveTo(0, y);
          ctx.lineTo(w, y);
        }
      }
      ctx.stroke();
      continue;
    }

    const rects = computeLayoutGridTracksLocal(
      grid.pattern === 'COLUMNS' ? w : h,
      grid.pattern === 'COLUMNS' ? h : w,
      grid,
      grid.pattern === 'COLUMNS'
    );
    ctx.fillStyle = cssColor;
    for (const r of rects) {
      ctx.fillRect(r.x, r.y, r.width, r.height);
    }
  }

  ctx.restore();
}

function isLightCanvasBackground(
  bg: string | ColorRGBA | undefined,
  fallback: ColorRGBA
): boolean {
  if (bg === 'transparent') return false;
  let r = fallback.r;
  let g = fallback.g;
  let b = fallback.b;
  if (typeof bg === 'string') {
    const trimmed = bg.trim();
    const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(trimmed);
    if (hexMatch) {
      const h = hexMatch[1]!;
      if (h.length === 3) {
        r = parseInt(h[0]! + h[0]!, 16) / 255;
        g = parseInt(h[1]! + h[1]!, 16) / 255;
        b = parseInt(h[2]! + h[2]!, 16) / 255;
      } else {
        r = parseInt(h.slice(0, 2), 16) / 255;
        g = parseInt(h.slice(2, 4), 16) / 255;
        b = parseInt(h.slice(4, 6), 16) / 255;
      }
    } else {
      const rgbMatch = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(
        trimmed
      );
      if (rgbMatch) {
        r = Number(rgbMatch[1]) / 255;
        g = Number(rgbMatch[2]) / 255;
        b = Number(rgbMatch[3]) / 255;
      }
    }
  } else if (bg) {
    r = bg.r;
    g = bg.g;
    b = bg.b;
  }
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.55;
}

function renderGridOverlay(
  ctx: CanvasRenderContext,
  worldBounds: Rect,
  zoom: number,
  isLightCanvas = false
): void {
  let step = 16;
  if (zoom < 0.25) step = 128;
  else if (zoom < 0.6) step = 64;
  else if (zoom < 1.2) step = 32;
  else if (zoom > 8) step = 4;
  else if (zoom > 3) step = 8;

  const startX = Math.floor(worldBounds.x / step) * step;
  const endX = worldBounds.x + worldBounds.width;
  const startY = Math.floor(worldBounds.y / step) * step;
  const endY = worldBounds.y + worldBounds.height;

  const maxLines = 400;
  const cols = Math.ceil((endX - startX) / step);
  const rows = Math.ceil((endY - startY) / step);
  if (cols > maxLines || rows > maxLines) return;

  ctx.save();
  ctx.strokeStyle = isLightCanvas
    ? 'rgba(15, 23, 42, 0.055)'
    : 'rgba(148, 163, 184, 0.11)';
  ctx.lineWidth = 1 / zoom;
  ctx.beginPath();
  for (let x = startX; x <= endX; x += step) {
    ctx.moveTo(x, worldBounds.y);
    ctx.lineTo(x, worldBounds.y + worldBounds.height);
  }
  for (let y = startY; y <= endY; y += step) {
    ctx.moveTo(worldBounds.x, y);
    ctx.lineTo(worldBounds.x + worldBounds.width, y);
  }
  ctx.stroke();
  ctx.restore();
}

function renderGuidesOverlay(
  ctx: CanvasRenderContext,
  page: PageNode,
  worldBounds: Rect,
  zoom: number
): void {
  if (page.guides.length === 0) return;
  ctx.save();
  ctx.strokeStyle = 'rgba(14, 165, 233, 0.75)';
  ctx.lineWidth = 1 / zoom;
  ctx.setLineDash([4 / zoom, 3 / zoom]);
  ctx.beginPath();
  for (const guide of page.guides) {
    if (guide.axis === 'X') {
      ctx.moveTo(guide.offset, worldBounds.y);
      ctx.lineTo(guide.offset, worldBounds.y + worldBounds.height);
    } else {
      ctx.moveTo(worldBounds.x, guide.offset);
      ctx.lineTo(worldBounds.x + worldBounds.width, guide.offset);
    }
  }
  ctx.stroke();
  ctx.restore();
}

function renderArtboardTitlesOverlay(
  ctx: CanvasRenderContext,
  doc: DocumentState,
  page: PageNode,
  zoom: number,
  isLightCanvas = false
): void {
  ctx.save();
  const fontSize = 11.5 / zoom;
  ctx.font = `500 ${fontSize}px Inter, "Segoe UI", system-ui, sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.fillStyle = isLightCanvas ? '#475467' : 'rgba(156, 167, 184, 0.92)';

  for (const childId of page.childIds) {
    const child = doc.nodes[childId];
    if (!child || !child.visible) continue;
    if (child.type === 'FRAME' && child.isArtboard) {
      const bounds = computeNodeWorldBounds(doc, childId);
      if (isLightCanvas) {
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.10)';
        ctx.lineWidth = 1 / zoom;
        ctx.strokeRect(bounds.x, bounds.y, bounds.width, bounds.height);
      }
      ctx.fillText(child.name, bounds.x, bounds.y - 7 / zoom);
    }
  }
  ctx.restore();
}

function renderSelectionOverlay(
  ctx: CanvasRenderContext,
  doc: DocumentState,
  selectionIds: NodeId[],
  zoom: number
): void {
  if (selectionIds.length === 0) return;
  ctx.save();
  const strokeW = 1.5 / zoom;
  const handleSize = 7 / zoom;
  const halfHandle = handleSize * 0.5;

  for (const id of selectionIds) {
    const node = doc.nodes[id];
    if (
      !node ||
      !node.visible ||
      node.type === 'DOCUMENT' ||
      node.type === 'PAGE'
    ) {
      continue;
    }
    const bounds = computeNodeWorldBounds(doc, id);
    ctx.strokeStyle = '#0d99ff';
    ctx.lineWidth = strokeW;
    ctx.strokeRect(bounds.x, bounds.y, bounds.width, bounds.height);

    const handles: Point[] = [
      { x: bounds.x, y: bounds.y },
      { x: bounds.x + bounds.width * 0.5, y: bounds.y },
      { x: bounds.x + bounds.width, y: bounds.y },
      { x: bounds.x + bounds.width, y: bounds.y + bounds.height * 0.5 },
      { x: bounds.x + bounds.width, y: bounds.y + bounds.height },
      { x: bounds.x + bounds.width * 0.5, y: bounds.y + bounds.height },
      { x: bounds.x, y: bounds.y + bounds.height },
      { x: bounds.x, y: bounds.y + bounds.height * 0.5 },
    ];

    for (const h of handles) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(h.x - halfHandle, h.y - halfHandle, handleSize, handleSize);
      ctx.strokeRect(
        h.x - halfHandle,
        h.y - halfHandle,
        handleSize,
        handleSize
      );
    }
  }
  ctx.restore();
}

function getNodeLocalStrokeBounds(
  node: SceneNode,
  cache?: TransientRenderCache<unknown>
): Rect {
  let base: Rect;
  if (node.type === 'VECTOR_PATH') {
    const net =
      node.warpModifier && cache
        ? resolveVectorPathNetwork(node, cache)
        : node.network;
    base = getCachedVectorNetworkBounds(net);
  } else {
    base = computeNodeLocalBounds(node);
  }
  let maxOutset = 0;
  for (const stroke of node.strokes) {
    if (!stroke.visible || stroke.weight <= 0) continue;
    const outset =
      stroke.align === 'OUTSIDE'
        ? stroke.weight
        : stroke.align === 'CENTER'
          ? stroke.weight * 0.5
          : 0;
    if (outset > maxOutset) maxOutset = outset;
  }
  return {
    x: base.x - maxOutset,
    y: base.y - maxOutset,
    width: base.width + maxOutset * 2,
    height: base.height + maxOutset * 2,
  };
}

function getNodeLocalRectBounds(
  node: SceneNode,
  cache?: TransientRenderCache<unknown>
): Rect {
  let base: Rect;
  if (node.type === 'VECTOR_PATH') {
    const net =
      node.warpModifier && cache
        ? resolveVectorPathNetwork(node, cache)
        : node.network;
    base = getCachedVectorNetworkBounds(net);
  } else {
    base = computeNodeLocalBounds(node);
  }
  let maxOutset = 0;
  for (const stroke of node.strokes) {
    if (!stroke.visible || stroke.weight <= 0) continue;
    const outset =
      stroke.align === 'OUTSIDE'
        ? stroke.weight
        : stroke.align === 'CENTER'
          ? stroke.weight * 0.5
          : 0;
    if (outset > maxOutset) maxOutset = outset;
  }
  if (node.effects.length > 0) {
    try {
      const normalized = normalizeEffects(node.effects as UnnormalizedEffect[]);
      const pad = getEffectBoundsPadding(normalized);
      return {
        x: base.x - maxOutset - pad.left,
        y: base.y - maxOutset - pad.top,
        width: base.width + maxOutset * 2 + pad.left + pad.right,
        height: base.height + maxOutset * 2 + pad.top + pad.bottom,
      };
    } catch {
      // Ignore malformed effects for bounds expansion
    }
  }
  if (maxOutset <= 0) return base;
  return {
    x: base.x - maxOutset,
    y: base.y - maxOutset,
    width: base.width + maxOutset * 2,
    height: base.height + maxOutset * 2,
  };
}

function clampDeviceSubRect(
  devRect: Rect,
  pixelW: number,
  pixelH: number,
  margin = 4
): { subX: number; subY: number; subW: number; subH: number } {
  const x0 = Math.max(0, Math.floor(devRect.x - margin));
  const y0 = Math.max(0, Math.floor(devRect.y - margin));
  const x1 = Math.min(Math.ceil(pixelW), Math.ceil(devRect.x + devRect.width + margin));
  const y1 = Math.min(Math.ceil(pixelH), Math.ceil(devRect.y + devRect.height + margin));
  return {
    subX: x0,
    subY: y0,
    subW: Math.max(0, x1 - x0),
    subH: Math.max(0, y1 - y0),
  };
}

function countPageNodesUpTo(
  doc: DocumentState,
  rootNode: SceneNode,
  limit: number
): number {
  let count = 0;
  const stack: NodeId[] = [...rootNode.childIds];
  const seen = new Set<NodeId>([rootNode.id]);
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = doc.nodes[id];
    if (!node || !node.visible) continue;
    count += 1;
    if (count >= limit) return count;
    for (let i = 0; i < node.childIds.length; i += 1) {
      stack.push(node.childIds[i]!);
    }
  }
  return count;
}

export function renderDocumentToContext(
  ctx: CanvasRenderContext,
  doc: DocumentState,
  options: RenderDocumentOptions
): RenderDocumentStats {
  const pageNode = doc.nodes[options.pageId];
  if (!pageNode || pageNode.type !== 'PAGE') {
    throw new Error(`Page not found: ${options.pageId}`);
  }

  const width = Math.max(1, options.width);
  const height = Math.max(1, options.height);
  const dpr = Math.max(0.1, options.devicePixelRatio ?? 1);

  const camera: ViewportCamera = options.camera
    ? {
        panX: options.camera.panX,
        panY: options.camera.panY,
        zoom: clampZoom(options.camera.zoom),
      }
    : options.targetRect
      ? fitRectInViewport(options.targetRect, width, height, 0)
      : { panX: 0, panY: 0, zoom: 1 };

  const worldBounds = getViewportWorldBounds(camera, width, height);
  const pixelW = width * dpr;
  const pixelH = height * dpr;

  const cameraDeviceMatrix: Matrix2D = [
    dpr * camera.zoom,
    0,
    0,
    dpr * camera.zoom,
    dpr * camera.panX,
    dpr * camera.panY,
  ];
  const deviceScale = dpr * camera.zoom;

  // Clear and paint background in device pixels
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, pixelW, pixelH);

  if (options.background !== 'transparent') {
    const bgCss =
      typeof options.background === 'string'
        ? options.background
        : rgbaToCssRgb(options.background ?? pageNode.background);
    ctx.fillStyle = bgCss;
    ctx.fillRect(0, 0, pixelW, pixelH);
  }

  // Apply DPR + viewport camera
  ctx.setTransform(
    cameraDeviceMatrix[0],
    cameraDeviceMatrix[1],
    cameraDeviceMatrix[2],
    cameraDeviceMatrix[3],
    cameraDeviceMatrix[4],
    cameraDeviceMatrix[5]
  );

  const isLightCanvas = isLightCanvasBackground(
    options.background,
    pageNode.background
  );

  if (options.showGrid) {
    renderGridOverlay(ctx, worldBounds, camera.zoom, isLightCanvas);
  }

  const fontRegistry = options.fontRegistry ?? defaultFontRegistry;
  const sharedCache = (options.cache ??
    fallbackGradientBitmapCache) as TransientRenderCache<unknown>;

  const offscreenFactory = (w: number, h: number) =>
    createOffscreenSurface(ctx, options.createOffscreenCanvas, w, h);

  let activeSpatialIndex =
    options.spatialIndex && options.spatialIndex.size > 0
      ? options.spatialIndex
      : undefined;

  if (!activeSpatialIndex && countPageNodesUpTo(doc, pageNode, 201) > 200) {
    const spNodeId = computeSpatialIndexCacheNodeId(options.pageId);
    const spHash = computeSpatialIndexCacheHash(
      doc.version,
      pageNode.childIds.length
    );
    const cachedSp = sharedCache.get(spNodeId, spHash);
    if (cachedSp instanceof SpatialIndex && cachedSp.size > 0) {
      activeSpatialIndex = cachedSp;
    } else {
      const rebuilt = new SpatialIndex();
      rebuilt.rebuild(doc, options.pageId);
      sharedCache.set(
        spNodeId,
        spHash,
        rebuilt,
        Math.max(4096, rebuilt.size * 128)
      );
      activeSpatialIndex = rebuilt;
    }
  }

  const useSpatialCull = Boolean(
    activeSpatialIndex && activeSpatialIndex.size > 0
  );
  const visibleIdsList = useSpatialCull
    ? activeSpatialIndex!.searchRect(worldBounds)
    : null;
  const ancestorVisibleSet = visibleIdsList
    ? buildAncestorInclusiveVisibleSet(
        doc,
        options.pageId,
        visibleIdsList,
        options.alwaysIncludeNodeIds
      )
    : null;
  const lodMinScreenPx = options.lodMinScreenPx ?? 0.75;

  let activeDoc: DocumentState = doc;
  let activeCameraDeviceMatrix: Matrix2D = cameraDeviceMatrix;
  let activePixelW = pixelW;
  let activePixelH = pixelH;
  let activeDeviceScale = deviceScale;
  let activeRefStack = new Set<NodeId>();
  let activeRefDepth = 0;

  let renderedNodes = 0;
  let culledNodes = 0;
  const visitedIds = new Set<NodeId>();
  const syntheticNodeLookup = new Map<NodeId, SceneNode>();

  const getSceneNode = (id: NodeId): SceneNode | undefined =>
    syntheticNodeLookup.get(id) ?? activeDoc.nodes[id];

  const computeEffectiveWorldBounds = (
    node: SceneNode,
    nodeWorld?: Matrix2D
  ): Rect => {
    if (!syntheticNodeLookup.has(node.id) && activeDoc.nodes[node.id]) {
      return computeNodeWorldBounds(activeDoc, node.id);
    }
    const world = nodeWorld ?? getNodeWorldMatrix(activeDoc, node.id);
    if (
      (node.type === 'GROUP' || node.type === 'BOOLEAN_OP') &&
      node.childIds.length > 0
    ) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const cid of node.childIds) {
        const c = getSceneNode(cid);
        if (!c || !c.visible) continue;
        const cw = multiplyMatrices(world, c.transform);
        const cb = computeEffectiveWorldBounds(c, cw);
        if (cb.x < minX) minX = cb.x;
        if (cb.y < minY) minY = cb.y;
        if (cb.x + cb.width > maxX) maxX = cb.x + cb.width;
        if (cb.y + cb.height > maxY) maxY = cb.y + cb.height;
      }
      if (Number.isFinite(minX)) {
        return {
          x: minX,
          y: minY,
          width: Math.max(0, maxX - minX),
          height: Math.max(0, maxY - minY),
        };
      }
    }
    return transformRect(world, getNodeLocalRectBounds(node, sharedCache));
  };

  const renderBooleanSyncFallback = (
    activeCtx: CanvasRenderContext,
    targetOrigin: Point,
    node: BooleanOpNode,
    nodeWorld: Matrix2D
  ): boolean => {
    const visibleChildren = node.childIds
      .map((cid) => activeDoc.nodes[cid])
      .filter((c): c is SceneNode => Boolean(c && c.visible));
    if (visibleChildren.length === 0) return true;
    if (node.booleanOperation === 'DIVIDE') return false;

    const worldB = computeNodeWorldBounds(activeDoc, node.id);
    const devRect = transformRect(activeCameraDeviceMatrix, worldB);
    const { subX, subY, subW, subH } = clampDeviceSubRect(
      devRect,
      activePixelW,
      activePixelH,
      4
    );
    if (subW <= 0 || subH <= 0) return true;

    const accumSurf = offscreenFactory(subW, subH);
    const operandSurf = offscreenFactory(subW, subH);
    if (!accumSurf || !operandSurf) return false;

    const devFromNode = multiplyMatrices(activeCameraDeviceMatrix, nodeWorld);

    const drawOperandAlpha = (
      targetCtx: CanvasRenderContext,
      child: SceneNode,
      parentM: Matrix2D
    ): void => {
      const cm = multiplyMatrices(parentM, child.transform);
      targetCtx.save();
      targetCtx.transform(
        child.transform[0],
        child.transform[1],
        child.transform[2],
        child.transform[3],
        child.transform[4],
        child.transform[5]
      );
      targetCtx.fillStyle = '#000000';
      if (child.type === 'SHAPE') {
        traceShapeNode(targetCtx, child, false);
        targetCtx.fill('nonzero');
      } else if (child.type === 'VECTOR_PATH') {
        const net = resolveVectorPathNetwork(child, sharedCache);
        traceVectorNetwork(targetCtx, net, { appendToCurrentPath: false });
        targetCtx.fill(child.fillRule);
      } else if (child.type === 'GROUP') {
        for (const gid of child.childIds) {
          const gc = activeDoc.nodes[gid];
          if (gc && gc.visible) drawOperandAlpha(targetCtx, gc, cm);
        }
      } else if (
        child.type === 'FRAME' ||
        child.type === 'COMPONENT' ||
        child.type === 'COMPONENT_SET'
      ) {
        targetCtx.fillRect(
          0,
          0,
          Math.max(0, child.size.width),
          Math.max(0, child.size.height)
        );
      }
      targetCtx.restore();
    };

    const setOffscreenTransform = (c: CanvasRenderContext) => {
      c.setTransform(1, 0, 0, 1, -subX, -subY);
      c.transform(
        devFromNode[0],
        devFromNode[1],
        devFromNode[2],
        devFromNode[3],
        devFromNode[4],
        devFromNode[5]
      );
    };

    setOffscreenTransform(accumSurf.ctx);
    drawOperandAlpha(accumSurf.ctx, visibleChildren[0]!, nodeWorld);

    const compositeOp: CanvasCompositeOp =
      node.booleanOperation === 'SUBTRACT'
        ? 'destination-out'
        : node.booleanOperation === 'INTERSECT'
          ? 'source-in'
          : node.booleanOperation === 'EXCLUDE'
            ? 'xor'
            : 'source-over';

    for (let i = 1; i < visibleChildren.length; i += 1) {
      operandSurf.ctx.setTransform(1, 0, 0, 1, 0, 0);
      operandSurf.ctx.clearRect(0, 0, subW, subH);
      setOffscreenTransform(operandSurf.ctx);
      drawOperandAlpha(operandSurf.ctx, visibleChildren[i]!, nodeWorld);

      accumSurf.ctx.save();
      accumSurf.ctx.setTransform(1, 0, 0, 1, 0, 0);
      accumSurf.ctx.globalCompositeOperation = compositeOp;
      accumSurf.ctx.drawImage(operandSurf.canvas, 0, 0);
      accumSurf.ctx.restore();
    }

    // Colorize combined boolean silhouette with effective fills
    const { fills } = resolveBooleanEffectivePaints(activeDoc, node);
    const visibleFills = fills.filter((f) => f.visible && f.opacity > 0);
    if (visibleFills.length > 0) {
      const fillSurf = offscreenFactory(subW, subH);
      if (fillSurf) {
        setOffscreenTransform(fillSurf.ctx);
        const localB = getNodeLocalRectBounds(node, sharedCache);
        const fw = Math.max(1, localB.width || worldB.width);
        const fh = Math.max(1, localB.height || worldB.height);
        fillSurf.ctx.beginPath();
        fillSurf.ctx.rect(localB.x, localB.y, fw, fh);
        fillCurrentPathWithPaints(
          fillSurf.ctx,
          visibleFills,
          { x: localB.x, y: localB.y, width: fw, height: fh },
          'evenodd',
          options.imageLoader,
          undefined,
          {
            nodeId: node.id,
            cache: sharedCache,
            offscreenFactory,
          }
        );

        accumSurf.ctx.save();
        accumSurf.ctx.setTransform(1, 0, 0, 1, 0, 0);
        accumSurf.ctx.globalCompositeOperation = 'source-in';
        accumSurf.ctx.drawImage(fillSurf.canvas, 0, 0);
        accumSurf.ctx.restore();
      }
    }

    activeCtx.save();
    activeCtx.setTransform(1, 0, 0, 1, 0, 0);
    activeCtx.drawImage(
      accumSurf.canvas,
      subX - targetOrigin.x,
      subY - targetOrigin.y
    );
    activeCtx.restore();
    return true;
  };

  const renderMaskNodeAsAlpha = (
    maskCtx: CanvasRenderContext,
    maskOrigin: Point,
    maskNode: SceneNode,
    containerWorld: Matrix2D,
    maskType: 'ALPHA' | 'OUTLINE' | 'LUMINANCE'
  ): void => {
    if (maskType === 'OUTLINE') {
      const m = maskNode.transform;
      maskCtx.save();
      maskCtx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
      maskCtx.globalAlpha = 1;
      maskCtx.globalCompositeOperation = 'source-over';
      maskCtx.fillStyle = '#000000';

      if (maskNode.type === 'SHAPE') {
        traceShapeNode(maskCtx, maskNode, false);
        maskCtx.fill('nonzero');
      } else if (maskNode.type === 'VECTOR_PATH') {
        const net = resolveVectorPathNetwork(maskNode, sharedCache);
        traceVectorNetwork(maskCtx, net, { appendToCurrentPath: false });
        maskCtx.fill(maskNode.fillRule);
      } else if (
        maskNode.type === 'FRAME' ||
        maskNode.type === 'COMPONENT' ||
        maskNode.type === 'COMPONENT_SET' ||
        maskNode.type === 'IMAGE' ||
        maskNode.type === 'SECTION'
      ) {
        maskCtx.fillRect(
          0,
          0,
          Math.max(0, maskNode.size.width),
          Math.max(0, maskNode.size.height)
        );
      } else {
        maskCtx.restore();
        renderNodeTree(maskCtx, maskOrigin, maskNode, containerWorld, true, true);
        if (
          typeof maskCtx.getImageData === 'function' &&
          typeof maskCtx.putImageData === 'function' &&
          maskCtx.canvas
        ) {
          const w = maskCtx.canvas.width;
          const h = maskCtx.canvas.height;
          const img = maskCtx.getImageData(0, 0, w, h);
          const d = img.data;
          for (let i = 0; i < d.length; i += 4) {
            if ((d[i + 3] ?? 0) > 0) {
              d[i] = 0;
              d[i + 1] = 0;
              d[i + 2] = 0;
              d[i + 3] = 255;
            }
          }
          maskCtx.putImageData(img, 0, 0);
        }
        return;
      }
      maskCtx.restore();
      return;
    }

    // ALPHA or LUMINANCE: render maskNode with its full visual appearance (isSynthetic=true so visitedIds isn't poisoned)
    renderNodeTree(maskCtx, maskOrigin, maskNode, containerWorld, true, true);

    if (
      maskType === 'LUMINANCE' &&
      typeof maskCtx.getImageData === 'function' &&
      typeof maskCtx.putImageData === 'function' &&
      maskCtx.canvas
    ) {
      const w = maskCtx.canvas.width;
      const h = maskCtx.canvas.height;
      const img = maskCtx.getImageData(0, 0, w, h);
      const data = img.data;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i] ?? 0;
        const g = data[i + 1] ?? 0;
        const b = data[i + 2] ?? 0;
        const a = data[i + 3] ?? 0;
        if (a === 0) continue;
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        data[i + 3] = Math.max(0, Math.min(255, Math.round((lum * a) / 255)));
      }
      maskCtx.putImageData(img, 0, 0);
    }
  };

  const renderChildList = (
    activeCtx: CanvasRenderContext,
    targetOrigin: Point,
    childIds: NodeId[],
    containerWorld: Matrix2D,
    isSynthetic: boolean,
    parentId?: NodeId
  ): void => {
    let children: SceneNode[];
    if (
      !isSynthetic &&
      ancestorVisibleSet &&
      parentId &&
      childIds.length > 64
    ) {
      children = getOrderedVisibleChildren(
        activeDoc,
        parentId,
        childIds,
        ancestorVisibleSet,
        getSceneNode
      );
      culledNodes += Math.max(0, childIds.length - children.length);
      if (children.length === 0) return;
    } else {
      children = [];
      for (const cid of childIds) {
        const c = getSceneNode(cid);
        if (c) children.push(c);
      }
      if (children.length === 0) return;
    }

    const hasAnyMask = children.some((c) => c.isMask === true);
    if (!hasAnyMask) {
      for (const child of children) {
        renderNodeTree(
          activeCtx,
          targetOrigin,
          child,
          containerWorld,
          isSynthetic,
          false
        );
      }
      return;
    }

    const maskGroups = partitionMaskGroups(children);
    for (const group of maskGroups) {
      if (!group.maskNode || !group.maskType) {
        for (const child of group.nodes) {
          renderNodeTree(
            activeCtx,
            targetOrigin,
            child,
            containerWorld,
            isSynthetic,
            false
          );
        }
        continue;
      }

      const maskNode = group.maskNode;
      if (!maskNode.visible) continue;
      if (!isSynthetic) {
        visitedIds.add(maskNode.id);
      }
      if (group.nodes.length === 0) continue;

      const maskWorld = multiplyMatrices(containerWorld, maskNode.transform);
      const maskWorldBounds = computeEffectiveWorldBounds(maskNode, maskWorld);
      const maskDevRect = transformRect(activeCameraDeviceMatrix, maskWorldBounds);
      const { subX, subY, subW, subH } = clampDeviceSubRect(
        maskDevRect,
        activePixelW,
        activePixelH,
        6
      );
      if (subW <= 0 || subH <= 0) {
        continue;
      }

      const contentOff = offscreenFactory(subW, subH);
      const maskOff = offscreenFactory(subW, subH);

      if (contentOff && maskOff) {
        const offOrigin: Point = { x: subX, y: subY };
        const devFromContainer = multiplyMatrices(
          activeCameraDeviceMatrix,
          containerWorld
        );

        contentOff.ctx.setTransform(1, 0, 0, 1, -subX, -subY);
        contentOff.ctx.transform(
          devFromContainer[0],
          devFromContainer[1],
          devFromContainer[2],
          devFromContainer[3],
          devFromContainer[4],
          devFromContainer[5]
        );
        for (const maskedChild of group.nodes) {
          renderNodeTree(
            contentOff.ctx,
            offOrigin,
            maskedChild,
            containerWorld,
            isSynthetic,
            false
          );
        }

        maskOff.ctx.setTransform(1, 0, 0, 1, -subX, -subY);
        maskOff.ctx.transform(
          devFromContainer[0],
          devFromContainer[1],
          devFromContainer[2],
          devFromContainer[3],
          devFromContainer[4],
          devFromContainer[5]
        );
        renderMaskNodeAsAlpha(
          maskOff.ctx,
          offOrigin,
          maskNode,
          containerWorld,
          group.maskType
        );

        contentOff.ctx.save();
        contentOff.ctx.setTransform(1, 0, 0, 1, 0, 0);
        contentOff.ctx.globalAlpha = 1;
        contentOff.ctx.globalCompositeOperation = 'destination-in';
        contentOff.ctx.drawImage(maskOff.canvas, 0, 0);
        contentOff.ctx.restore();

        activeCtx.save();
        activeCtx.setTransform(1, 0, 0, 1, 0, 0);
        activeCtx.drawImage(
          contentOff.canvas,
          subX - targetOrigin.x,
          subY - targetOrigin.y
        );
        activeCtx.restore();
      } else {
        // Safe fallback if offscreen canvas is unavailable
        activeCtx.save();
        activeCtx.save();
        activeCtx.transform(
          maskNode.transform[0],
          maskNode.transform[1],
          maskNode.transform[2],
          maskNode.transform[3],
          maskNode.transform[4],
          maskNode.transform[5]
        );
        const clipped = traceNodeGeometryForClip(
          activeCtx,
          activeDoc,
          maskNode,
          sharedCache
        );
        activeCtx.restore();
        if (clipped) {
          activeCtx.clip('nonzero');
        }
        for (const maskedChild of group.nodes) {
          renderNodeTree(
            activeCtx,
            targetOrigin,
            maskedChild,
            containerWorld,
            isSynthetic,
            false
          );
        }
        activeCtx.restore();
      }
    }
  };

  const renderNodeCore = (
    activeCtx: CanvasRenderContext,
    targetOrigin: Point,
    node: SceneNode,
    nodeWorld: Matrix2D,
    isSynthetic: boolean
  ): void => {
    const paintHelpers: PaintRenderHelpers = {
      nodeId: node.id,
      cache: sharedCache,
      offscreenFactory,
      interactivePreview: Boolean(options.interactivePreview),
    };

    switch (node.type) {
      case 'FRAME':
      case 'COMPONENT':
      case 'COMPONENT_SET': {
        renderRectFillsAndStrokes(
          activeCtx,
          node,
          options.imageLoader,
          paintHelpers
        );
        if ((node as FrameNode).clipContent) {
          activeCtx.beginPath();
          activeCtx.rect(
            0,
            0,
            Math.max(0, node.size.width),
            Math.max(0, node.size.height)
          );
          activeCtx.clip('nonzero');
        }
        renderChildList(
          activeCtx,
          targetOrigin,
          node.childIds,
          nodeWorld,
          isSynthetic,
          node.id
        );
        if (options.showLayoutGrids && node.type === 'FRAME') {
          renderFrameLayoutGrids(activeCtx, node, camera.zoom);
        }
        break;
      }
      case 'SECTION': {
        const w = Math.max(0, node.size.width);
        const h = Math.max(0, node.size.height);
        if (w > 0 && h > 0) {
          if (node.fills.length > 0) {
            renderRectFillsAndStrokes(
              activeCtx,
              node,
              options.imageLoader,
              paintHelpers
            );
          } else {
            activeCtx.fillStyle = rgbaToCssRgb(node.background);
            activeCtx.fillRect(0, 0, w, h);
          }
        }
        if (!node.collapsed) {
          renderChildList(
            activeCtx,
            targetOrigin,
            node.childIds,
            nodeWorld,
            isSynthetic,
            node.id
          );
        }
        break;
      }
      case 'GROUP':
      case 'INSTANCE': {
        if (node.type === 'INSTANCE') {
          renderRectFillsAndStrokes(
            activeCtx,
            node,
            options.imageLoader,
            paintHelpers
          );
        }
        renderChildList(
          activeCtx,
          targetOrigin,
          node.childIds,
          nodeWorld,
          isSynthetic,
          node.id
        );
        break;
      }
      case 'SHAPE': {
        if (node.fills.length === 0 && node.strokes.length === 0) {
          break;
        }
        const { hasClosedRegions } = traceShapeNode(activeCtx, node, false);
        const w = Math.max(1, node.size.width);
        const h = Math.max(1, node.size.height);
        const shapeBounds = { x: 0, y: 0, width: w, height: h };
        if (node.fills.length > 0) {
          fillCurrentPathWithPaints(
            activeCtx,
            node.fills,
            shapeBounds,
            'nonzero',
            options.imageLoader,
            () => traceShapeNode(activeCtx, node, false),
            paintHelpers
          );
        }
        if (node.strokes.length > 0) {
          strokePathWithStrokes(
            activeCtx,
            node.strokes,
            shapeBounds,
            'nonzero',
            hasClosedRegions,
            options.imageLoader,
            () => traceShapeNode(activeCtx, node, false),
            () => traceShapeNode(activeCtx, node, true)
          );
        }
        break;
      }
      case 'VECTOR_PATH': {
        const vpNode = node as VectorPathNode;
        if (vpNode.fills.length === 0 && vpNode.strokes.length === 0) {
          break;
        }
        const effectiveNetwork = resolveVectorPathNetwork(vpNode, sharedCache);
        const { hasClosedRegions } = traceVectorNetwork(
          activeCtx,
          effectiveNetwork,
          { appendToCurrentPath: false }
        );
        const localBounds = getCachedVectorNetworkBounds(effectiveNetwork);
        const gradW = Math.max(1, localBounds.width || vpNode.size.width);
        const gradH = Math.max(1, localBounds.height || vpNode.size.height);
        const pathBounds = {
          x: localBounds.x,
          y: localBounds.y,
          width: gradW,
          height: gradH,
        };
        if (vpNode.fills.length > 0) {
          fillCurrentPathWithPaints(
            activeCtx,
            vpNode.fills,
            pathBounds,
            vpNode.fillRule,
            options.imageLoader,
            () =>
              traceVectorNetwork(activeCtx, effectiveNetwork, {
                appendToCurrentPath: false,
              }),
            paintHelpers
          );
        }
        if (vpNode.strokes.length > 0) {
          strokePathWithStrokes(
            activeCtx,
            vpNode.strokes,
            pathBounds,
            vpNode.fillRule,
            hasClosedRegions,
            options.imageLoader,
            () =>
              traceVectorNetwork(activeCtx, effectiveNetwork, {
                appendToCurrentPath: false,
              }),
            () =>
              traceVectorNetwork(activeCtx, effectiveNetwork, {
                appendToCurrentPath: true,
                closedOnly: true,
              }),
            {
              node: vpNode,
              network: effectiveNetwork,
              helpers: paintHelpers,
            }
          );
        }
        break;
      }
      case 'TEXT': {
        renderTextNode(
          activeCtx,
          activeDoc,
          node,
          nodeWorld,
          fontRegistry,
          options.imageLoader,
          paintHelpers
        );
        break;
      }
      case 'IMAGE': {
        renderImageNode(activeCtx, node, options.imageLoader, paintHelpers);
        break;
      }
      case 'BOOLEAN_OP': {
        const cached = lookupTransientCache(sharedCache, activeDoc, node);
        if (cached !== undefined) {
          for (const item of cached) {
            renderNodeTree(
              activeCtx,
              targetOrigin,
              item,
              nodeWorld,
              true,
              false
            );
          }
        } else if (
          !renderBooleanSyncFallback(activeCtx, targetOrigin, node, nodeWorld)
        ) {
          renderChildList(
            activeCtx,
            targetOrigin,
            node.childIds,
            nodeWorld,
            isSynthetic,
            node.id
          );
        }
        break;
      }
      case 'PROCEDURAL':
      case 'NODE_GRAPH': {
        const cached = lookupTransientCache(sharedCache, activeDoc, node);
        if (cached && cached.length > 0) {
          const prevSynthetic = new Map<NodeId, SceneNode>();
          const childRefIds = new Set<NodeId>();
          for (const item of cached) {
            if (syntheticNodeLookup.has(item.id)) {
              prevSynthetic.set(item.id, syntheticNodeLookup.get(item.id)!);
            }
            syntheticNodeLookup.set(item.id, item);
            for (const cid of item.childIds) {
              childRefIds.add(cid);
            }
          }
          try {
            const rootItems = cached.filter(
              (item) =>
                item.parentId === node.id ||
                (!childRefIds.has(item.id) &&
                  (item.parentId === null ||
                    !syntheticNodeLookup.has(item.parentId)))
            );
            const toRender = rootItems.length > 0 ? rootItems : cached;
            for (const item of toRender) {
              renderNodeTree(
                activeCtx,
                targetOrigin,
                item,
                nodeWorld,
                true,
                false
              );
            }
          } finally {
            for (const item of cached) {
              if (prevSynthetic.has(item.id)) {
                syntheticNodeLookup.set(item.id, prevSynthetic.get(item.id)!);
              } else {
                syntheticNodeLookup.delete(item.id);
              }
            }
          }
        } else if (cached === undefined) {
          renderProceduralFallback(activeCtx, node);
        }
        break;
      }
      case 'ARTBOARD_REF': {
        const refNode = node as ArtboardRefNode;
        renderArtboardRefPass({
          ctx: activeCtx,
          targetOrigin,
          doc: activeDoc,
          refNode,
          refNodeWorld: nodeWorld,
          deviceScale: activeDeviceScale,
          isExport: Boolean(options.isExport),
          sharedCache,
          activeRefStack,
          refDepth: activeRefDepth,
          offscreenFactory,
          renderRectFills: (targetCtx, rw, rh, cornerRadii) => {
            const hasFills = refNode.fills.some((f) => f.visible && f.opacity > 0);
            if (!hasFills) return;
            const trace = () =>
              traceArtboardRefClipPath(targetCtx, rw, rh, cornerRadii);
            trace();
            fillCurrentPathWithPaints(
              targetCtx,
              refNode.fills,
              { x: 0, y: 0, width: rw, height: rh },
              'nonzero',
              options.imageLoader,
              trace,
              paintHelpers
            );
          },
          renderRectStrokes: (targetCtx, rw, rh, cornerRadii) => {
            const hasStrokes = refNode.strokes.some(
              (s) => s.visible && s.weight > 0
            );
            if (!hasStrokes) return;
            const trace = () =>
              traceArtboardRefClipPath(targetCtx, rw, rh, cornerRadii);
            strokePathWithStrokes(
              targetCtx,
              refNode.strokes,
              { x: 0, y: 0, width: rw, height: rh },
              'nonzero',
              true,
              options.imageLoader,
              trace,
              trace
            );
          },
          renderSourceDirect: ({
            targetCtx,
            targetOrigin: srcOrigin,
            effectiveDoc,
            sourceNode,
            sourceFitMatrix,
            nextRefStack,
            nextRefDepth,
            offscreenMode,
          }) => {
            const sourceWorld = getNodeWorldMatrix(effectiveDoc, sourceNode.id);
            const invSourceWorld = invertMatrix(sourceWorld);
            if (!invSourceWorld) return;

            const prevDoc = activeDoc;
            const prevCam = activeCameraDeviceMatrix;
            const prevPixW = activePixelW;
            const prevPixH = activePixelH;
            const prevDevScale = activeDeviceScale;
            const prevRefStack = activeRefStack;
            const prevRefDepth = activeRefDepth;

            activeDoc = effectiveDoc;
            activeRefStack = nextRefStack;
            activeRefDepth = nextRefDepth;

            if (offscreenMode) {
              activeCameraDeviceMatrix = multiplyMatrices(
                offscreenMode.offTransform,
                invSourceWorld
              );
              activePixelW = offscreenMode.pixelW;
              activePixelH = offscreenMode.pixelH;
              activeDeviceScale = offscreenMode.deviceScale;
            } else {
              const fitWorld = multiplyMatrices(nodeWorld, sourceFitMatrix);
              activeCameraDeviceMatrix = multiplyMatrices(
                multiplyMatrices(prevCam, fitWorld),
                invSourceWorld
              );
            }

            try {
              targetCtx.save();
              targetCtx.globalAlpha *= clamp01(sourceNode.opacity);
              if (
                sourceNode.blendMode !== 'NORMAL' &&
                sourceNode.blendMode !== 'PASS_THROUGH'
              ) {
                targetCtx.globalCompositeOperation = mapBlendMode(
                  sourceNode.blendMode
                );
              }
              const srcParentWorld = sourceNode.parentId
                ? getNodeWorldMatrix(effectiveDoc, sourceNode.parentId)
                : ([1, 0, 0, 1, 0, 0] as Matrix2D);
              if (sourceNode.effects.length > 0) {
                renderNodeWithEffects(
                  targetCtx,
                  srcOrigin,
                  sourceNode,
                  srcParentWorld,
                  sourceWorld,
                  true
                );
              } else {
                renderNodeBaseContent(
                  targetCtx,
                  srcOrigin,
                  sourceNode,
                  sourceWorld,
                  true
                );
              }
              targetCtx.restore();
            } finally {
              activeDoc = prevDoc;
              activeCameraDeviceMatrix = prevCam;
              activePixelW = prevPixW;
              activePixelH = prevPixH;
              activeDeviceScale = prevDevScale;
              activeRefStack = prevRefStack;
              activeRefDepth = prevRefDepth;
            }
          },
        });
        break;
      }
      case 'DOCUMENT':
      case 'PAGE':
        break;
    }
  };

  const renderNodeWithEffects = (
    activeCtx: CanvasRenderContext,
    targetOrigin: Point,
    node: SceneNode,
    parentWorld: Matrix2D,
    nodeWorld: Matrix2D,
    isSynthetic: boolean
  ): void => {
    let normalizedEffects: Effect[];
    try {
      normalizedEffects = normalizeEffects(
        node.effects as UnnormalizedEffect[]
      );
    } catch {
      renderNodeCore(activeCtx, targetOrigin, node, nodeWorld, isSynthetic);
      return;
    }

    const visibleEffects = normalizedEffects.filter((e) => e.visible);
    if (visibleEffects.length === 0) {
      renderNodeCore(activeCtx, targetOrigin, node, nodeWorld, isSynthetic);
      return;
    }

    // 1. Background blur (blurs pixels already drawn behind node, clipped to node bounds/shape)
    const bgBlurs = visibleEffects.filter(
      (e): e is Extract<Effect, { type: 'LAYER_BLUR' | 'BACKGROUND_BLUR' }> =>
        e.type === 'BACKGROUND_BLUR' && e.radius > 0
    );
    if (bgBlurs.length > 0 && activeCtx.canvas) {
      const localB = computeNodeLocalBounds(node);
      const worldB = transformRect(nodeWorld, localB);
      const devRect = transformRect(activeCameraDeviceMatrix, worldB);
      const { subX, subY, subW, subH } = clampDeviceSubRect(
        devRect,
        activePixelW,
        activePixelH,
        0
      );
      if (subW > 0 && subH > 0) {
        const bgBlurSurf = offscreenFactory(subW, subH);
        if (bgBlurSurf) {
          const maxR =
            Math.max(...bgBlurs.map((b) => b.radius)) * activeDeviceScale;
          bgBlurSurf.ctx.save();
          if (maxR > 0 && 'filter' in bgBlurSurf.ctx) {
            bgBlurSurf.ctx.filter = `blur(${maxR}px)`;
          }
          bgBlurSurf.ctx.drawImage(
            activeCtx.canvas,
            subX - targetOrigin.x,
            subY - targetOrigin.y,
            subW,
            subH,
            0,
            0,
            subW,
            subH
          );
          bgBlurSurf.ctx.restore();

          activeCtx.save();
          const clipped = traceNodeGeometryForClip(
            activeCtx,
            activeDoc,
            node,
            sharedCache
          );
          if (clipped) {
            activeCtx.clip('nonzero');
          }
          activeCtx.setTransform(1, 0, 0, 1, 0, 0);
          activeCtx.drawImage(
            bgBlurSurf.canvas,
            subX - targetOrigin.x,
            subY - targetOrigin.y
          );
          activeCtx.restore();
        }
      }
    }

    const layerEffects = visibleEffects.filter(
      (e) => e.type !== 'BACKGROUND_BLUR'
    );
    if (layerEffects.length === 0) {
      renderNodeBaseContent(activeCtx, targetOrigin, node, nodeWorld, isSynthetic);
      return;
    }

    // Check if we can composite via offscreen layer buffer for full parity across all effects
    const localPadded = getNodeLocalRectBounds(node, sharedCache);
    const worldPadded = transformRect(nodeWorld, localPadded);
    const devRect = transformRect(activeCameraDeviceMatrix, worldPadded);
    const padMargin = Math.max(8, Math.ceil(16 * activeDeviceScale));

    // Early cull if effect padded rect lies completely outside the canvas
    if (
      devRect.x + devRect.width + padMargin < 0 ||
      devRect.y + devRect.height + padMargin < 0 ||
      devRect.x - padMargin > activePixelW ||
      devRect.y - padMargin > activePixelH
    ) {
      return;
    }

    const devFromNode = multiplyMatrices(activeCameraDeviceMatrix, nodeWorld);
    const rawW = Math.ceil(devRect.width + padMargin * 2) + 2;
    const rawH = Math.ceil(devRect.height + padMargin * 2) + 2;
    const canBakeAllOuter = layerEffects.every(
      (eff) =>
        eff.type !== 'DROP_SHADOW' ||
        eff.blendMode === 'NORMAL' ||
        eff.blendMode === 'PASS_THROUGH'
    );
    const canUseTranslationInvariantCache =
      !options.isExport &&
      !isSynthetic &&
      canBakeAllOuter &&
      rawW > 0 &&
      rawH > 0 &&
      rawW <=
        Math.min(MAX_OFFSCREEN_DIM, Math.max(1024, Math.ceil(activePixelW * 2))) &&
      rawH <=
        Math.min(MAX_OFFSCREEN_DIM, Math.max(1024, Math.ceil(activePixelH * 2)));

    if (canUseTranslationInvariantCache) {
      const nodePrintTextures =
        node.type !== 'IMAGE' && node.pluginData
          ? extractNodePrintTextures(node)
          : null;
      const baseX = devRect.x - padMargin;
      const baseY = devRect.y - padMargin;
      const visualHash = computeNodeVisualAppearanceHash(activeDoc, node);
      const ptSig =
        nodePrintTextures && nodePrintTextures.length > 0
          ? JSON.stringify(nodePrintTextures)
          : '';
      const fxSig = JSON.stringify(layerEffects);
      const ctxCtor = (activeCtx as { constructor?: unknown }).constructor;
      const linSig = `${devFromNode[0].toFixed(3)},${devFromNode[1].toFixed(3)},${devFromNode[2].toFixed(3)},${devFromNode[3].toFixed(3)}`;
      const effHashCore = `${visualHash}|pt:${ptSig}|fx:${fxSig}|m:${linSig}|ds:${activeDeviceScale.toFixed(2)}|wh:${rawW}x${rawH}`;
      const fullCacheId = `effect:${node.id}` as NodeId;
      const fullHash = `${effHashCore}|s:1`;
      const fullEntry = sharedCache.get(fullCacheId, fullHash) as
        | { canvas: unknown; ctxCtor: unknown }
        | undefined;

      if (fullEntry && fullEntry.canvas && fullEntry.ctxCtor === ctxCtor) {
        activeCtx.save();
        activeCtx.setTransform(1, 0, 0, 1, 0, 0);
        activeCtx.drawImage(
          fullEntry.canvas,
          baseX - targetOrigin.x,
          baseY - targetOrigin.y,
          rawW,
          rawH
        );
        activeCtx.restore();
        return;
      }

      const usePreviewRes =
        Boolean(options.interactivePreview) &&
        node.childIds.length === 0 &&
        rawW * rawH > 160 * 160;
      const resScale = usePreviewRes ? 0.5 : 1;
      const effW = Math.max(1, Math.round(rawW * resScale));
      const effH = Math.max(1, Math.round(rawH * resScale));
      const effScale = activeDeviceScale * resScale;
      const targetCacheId = usePreviewRes
        ? (`effect-preview:${node.id}` as NodeId)
        : fullCacheId;
      const targetHash = `${effHashCore}|s:${resScale}`;
      const cachedPreview = usePreviewRes
        ? (sharedCache.get(targetCacheId, targetHash) as
            | { canvas: unknown; ctxCtor: unknown }
            | undefined)
        : undefined;

      if (cachedPreview && cachedPreview.canvas && cachedPreview.ctxCtor === ctxCtor) {
        activeCtx.save();
        activeCtx.setTransform(1, 0, 0, 1, 0, 0);
        activeCtx.drawImage(
          cachedPreview.canvas,
          baseX - targetOrigin.x,
          baseY - targetOrigin.y,
          rawW,
          rawH
        );
        activeCtx.restore();
        return;
      }

      const layerSurf = offscreenFactory(effW, effH);
      const compositeSurf = layerSurf ? offscreenFactory(effW, effH) : null;
      if (layerSurf && compositeSurf) {
        const localTx = (devFromNode[4] - baseX) * resScale;
        const localTy = (devFromNode[5] - baseY) * resScale;
        layerSurf.ctx.setTransform(
          devFromNode[0] * resScale,
          devFromNode[1] * resScale,
          devFromNode[2] * resScale,
          devFromNode[3] * resScale,
          localTx,
          localTy
        );
        renderNodeBaseContent(
          layerSurf.ctx,
          { x: baseX, y: baseY },
          node,
          nodeWorld,
          isSynthetic
        );

        for (const eff of layerEffects) {
          if (eff.type === 'NOISE') {
            applyNoiseEffectToLayer(
              layerSurf,
              eff.amount,
              eff.monochrome,
              eff.seed
            );
          } else if (eff.type === 'INNER_SHADOW') {
            applyInnerShadowOrGlowToLayer(
              layerSurf,
              eff.color,
              { x: eff.offset.x * effScale, y: eff.offset.y * effScale },
              Math.max(0, eff.radius * effScale),
              eff.blendMode,
              offscreenFactory
            );
          } else if (eff.type === 'GLOW' && eff.inner) {
            applyInnerShadowOrGlowToLayer(
              layerSurf,
              applyOpacityToColor(eff.color, clamp01(eff.intensity)),
              { x: 0, y: 0 },
              Math.max(0, eff.radius * effScale),
              'SCREEN',
              offscreenFactory
            );
          } else if (eff.type === 'EDGE_FEATHER') {
            applyEdgeFeatherToLayer(
              layerSurf,
              Math.max(0, eff.radius * effScale),
              offscreenFactory
            );
          } else if (eff.type === 'LAYER_BLUR') {
            applyLayerBlurToLayer(
              layerSurf,
              Math.max(0, eff.radius * effScale),
              offscreenFactory
            );
          }
        }

        const cctx = compositeSurf.ctx;
        cctx.setTransform(1, 0, 0, 1, 0, 0);
        for (const eff of layerEffects) {
          if (eff.type === 'DROP_SHADOW') {
            const sil = createTintedSilhouette(
              layerSurf,
              eff.color,
              Math.max(0, eff.spread * effScale),
              offscreenFactory
            );
            if (sil) {
              cctx.save();
              const blurPx = Math.max(0, eff.radius * effScale);
              if (blurPx > 0 && 'filter' in cctx) {
                cctx.filter = `blur(${blurPx}px)`;
              }
              cctx.drawImage(
                sil.canvas,
                eff.offset.x * effScale,
                eff.offset.y * effScale
              );
              cctx.restore();
            }
          } else if (eff.type === 'GLOW' && !eff.inner) {
            const glowColor = applyOpacityToColor(
              eff.color,
              clamp01(eff.intensity)
            );
            const sil = createTintedSilhouette(
              layerSurf,
              glowColor,
              0,
              offscreenFactory
            );
            if (sil) {
              const passes = Math.max(1, Math.min(3, Math.ceil(eff.intensity)));
              const blurPx = Math.max(0, eff.radius * effScale);
              for (let p = 0; p < passes; p += 1) {
                cctx.save();
                if (blurPx > 0 && 'filter' in cctx) {
                  cctx.filter = `blur(${blurPx}px)`;
                }
                cctx.drawImage(sil.canvas, 0, 0);
                cctx.restore();
              }
            }
          }
        }
        cctx.drawImage(layerSurf.canvas, 0, 0);

        sharedCache.set(
          targetCacheId,
          targetHash,
          { canvas: compositeSurf.canvas, ctxCtor },
          effW * effH * 4
        );

        activeCtx.save();
        activeCtx.setTransform(1, 0, 0, 1, 0, 0);
        activeCtx.drawImage(
          compositeSurf.canvas,
          baseX - targetOrigin.x,
          baseY - targetOrigin.y,
          rawW,
          rawH
        );
        activeCtx.restore();
        return;
      }
    }

    const { subX, subY, subW, subH } = clampDeviceSubRect(
      devRect,
      activePixelW,
      activePixelH,
      padMargin
    );

    if (subW <= 0 || subH <= 0) {
      return;
    }

    const layerSurf = offscreenFactory(subW, subH);
    if (!layerSurf) {
      activeCtx.save();
      applyNodeEffectsPre(activeCtx, layerEffects);
      renderNodeBaseContent(activeCtx, targetOrigin, node, nodeWorld, isSynthetic);
      activeCtx.restore();
      return;
    }

    const layerOrigin: Point = { x: subX, y: subY };
    layerSurf.ctx.setTransform(1, 0, 0, 1, -subX, -subY);
    layerSurf.ctx.transform(
      devFromNode[0],
      devFromNode[1],
      devFromNode[2],
      devFromNode[3],
      devFromNode[4],
      devFromNode[5]
    );
    renderNodeBaseContent(layerSurf.ctx, layerOrigin, node, nodeWorld, isSynthetic);

    // Apply in-layer effects
    for (const eff of layerEffects) {
      if (eff.type === 'NOISE') {
        applyNoiseEffectToLayer(layerSurf, eff.amount, eff.monochrome, eff.seed);
      } else if (eff.type === 'INNER_SHADOW') {
        applyInnerShadowOrGlowToLayer(
          layerSurf,
          eff.color,
          { x: eff.offset.x * activeDeviceScale, y: eff.offset.y * activeDeviceScale },
          Math.max(0, eff.radius * activeDeviceScale),
          eff.blendMode,
          offscreenFactory
        );
      } else if (eff.type === 'GLOW' && eff.inner) {
        applyInnerShadowOrGlowToLayer(
          layerSurf,
          applyOpacityToColor(eff.color, clamp01(eff.intensity)),
          { x: 0, y: 0 },
          Math.max(0, eff.radius * activeDeviceScale),
          'SCREEN',
          offscreenFactory
        );
      } else if (eff.type === 'EDGE_FEATHER') {
        applyEdgeFeatherToLayer(
          layerSurf,
          Math.max(0, eff.radius * activeDeviceScale),
          offscreenFactory
        );
      } else if (eff.type === 'LAYER_BLUR') {
        applyLayerBlurToLayer(
          layerSurf,
          Math.max(0, eff.radius * activeDeviceScale),
          offscreenFactory
        );
      }
    }

    // Draw outer shadows and outer glows behind layerSurf onto activeCtx
    for (const eff of layerEffects) {
      if (eff.type === 'DROP_SHADOW') {
        const sil = createTintedSilhouette(
          layerSurf,
          eff.color,
          Math.max(0, eff.spread * activeDeviceScale),
          offscreenFactory
        );
        if (sil) {
          activeCtx.save();
          activeCtx.setTransform(1, 0, 0, 1, 0, 0);
          if (eff.blendMode !== 'NORMAL' && eff.blendMode !== 'PASS_THROUGH') {
            activeCtx.globalCompositeOperation = mapBlendMode(eff.blendMode);
          }
          const blurPx = Math.max(0, eff.radius * activeDeviceScale);
          if (blurPx > 0 && 'filter' in activeCtx) {
            activeCtx.filter = `blur(${blurPx}px)`;
          }
          activeCtx.drawImage(
            sil.canvas,
            subX - targetOrigin.x + eff.offset.x * activeDeviceScale,
            subY - targetOrigin.y + eff.offset.y * activeDeviceScale
          );
          activeCtx.restore();
        }
      } else if (eff.type === 'GLOW' && !eff.inner) {
        const glowColor = applyOpacityToColor(
          eff.color,
          clamp01(eff.intensity)
        );
        const sil = createTintedSilhouette(
          layerSurf,
          glowColor,
          0,
          offscreenFactory
        );
        if (sil) {
          const passes = Math.max(1, Math.min(3, Math.ceil(eff.intensity)));
          const blurPx = Math.max(0, eff.radius * activeDeviceScale);
          for (let p = 0; p < passes; p += 1) {
            activeCtx.save();
            activeCtx.setTransform(1, 0, 0, 1, 0, 0);
            if (blurPx > 0 && 'filter' in activeCtx) {
              activeCtx.filter = `blur(${blurPx}px)`;
            }
            activeCtx.drawImage(
              sil.canvas,
              subX - targetOrigin.x,
              subY - targetOrigin.y
            );
            activeCtx.restore();
          }
        }
      }
    }

    // Composite layerSurf onto activeCtx (preserving node's opacity & blendMode on activeCtx)
    activeCtx.save();
    activeCtx.setTransform(1, 0, 0, 1, 0, 0);
    activeCtx.drawImage(
      layerSurf.canvas,
      subX - targetOrigin.x,
      subY - targetOrigin.y
    );
    activeCtx.restore();
  };

  const renderNodeBaseContent = (
    activeCtx: CanvasRenderContext,
    targetOrigin: Point,
    node: SceneNode,
    nodeWorld: Matrix2D,
    isSynthetic: boolean
  ): void => {
    const nodePrintTextures =
      node.type !== 'IMAGE' && node.pluginData
        ? extractNodePrintTextures(node)
        : null;
    if (nodePrintTextures && nodePrintTextures.length > 0) {
      const localB = getNodeLocalStrokeBounds(node, sharedCache);
      const localW = Math.max(1, localB.width);
      const localH = Math.max(1, localB.height);
      const visualHash = computeNodeVisualAppearanceHash(activeDoc, node);
      const texListJson = JSON.stringify(nodePrintTextures);

      const fullMaxTexDim = 4096;
      const fullTexScale = Math.min(
        Math.max(1, activeDeviceScale),
        fullMaxTexDim / Math.max(localW, localH)
      );
      const fullBufW = Math.max(
        1,
        Math.min(fullMaxTexDim, Math.ceil(localW * fullTexScale))
      );
      const fullBufH = Math.max(
        1,
        Math.min(fullMaxTexDim, Math.ceil(localH * fullTexScale))
      );
      const printTexCacheId = `printtex:${node.id}` as NodeId;
      const fullPrintTexHash = `${visualHash}:${fullBufW}x${fullBufH}:${texListJson}`;
      let cachedTex = sharedCache.get(printTexCacheId, fullPrintTexHash);

      if (!isCachedProcessedImage(cachedTex)) {
        const usePreview = Boolean(options.interactivePreview);
        const maxTexDim = usePreview ? 384 : fullMaxTexDim;
        const texScale = Math.min(
          Math.max(1, activeDeviceScale),
          maxTexDim / Math.max(localW, localH)
        );
        const bufW = Math.max(
          1,
          Math.min(maxTexDim, Math.ceil(localW * texScale))
        );
        const bufH = Math.max(
          1,
          Math.min(maxTexDim, Math.ceil(localH * texScale))
        );
        const targetCacheId = usePreview
          ? (`printtex-preview:${node.id}` as NodeId)
          : printTexCacheId;
        const printTexHash = `${visualHash}:${bufW}x${bufH}:${texListJson}`;
        cachedTex = sharedCache.get(targetCacheId, printTexHash);

        if (!isCachedProcessedImage(cachedTex)) {
          const texSurf = offscreenFactory(bufW, bufH);
          if (
            texSurf &&
            typeof texSurf.ctx.getImageData === 'function' &&
            typeof texSurf.ctx.putImageData === 'function'
          ) {
            texSurf.ctx.setTransform(
              bufW / localW,
              0,
              0,
              bufH / localH,
              -(localB.x * bufW) / localW,
              -(localB.y * bufH) / localH
            );
            renderNodeCore(
              texSurf.ctx,
              { x: 0, y: 0 },
              node,
              [1, 0, 0, 1, 0, 0],
              isSynthetic
            );
            const imgData = texSurf.ctx.getImageData(0, 0, bufW, bufH);
            const textured = applyPrintTexturesToRgba(
              imgData.data,
              bufW,
              bufH,
              nodePrintTextures
            );
            cachedTex = { rgba: textured, width: bufW, height: bufH };
            sharedCache.set(
              targetCacheId,
              printTexHash,
              cachedTex,
              textured.byteLength
            );
          }
        }
      }

      if (isCachedProcessedImage(cachedTex)) {
        drawRgbaBufferToContext(
          activeCtx,
          cachedTex.rgba,
          cachedTex.width,
          cachedTex.height,
          { x: localB.x, y: localB.y, width: localW, height: localH },
          offscreenFactory
        );
        return;
      }
    }

    renderNodeCore(activeCtx, targetOrigin, node, nodeWorld, isSynthetic);
  };

  const renderNodeTree = (
    activeCtx: CanvasRenderContext,
    targetOrigin: Point,
    node: SceneNode,
    parentWorld: Matrix2D,
    isSynthetic = false,
    ignoreMaskFlag = false
  ): void => {
    if (!node.visible || node.opacity <= 0) return;
    if (node.isMask && !ignoreMaskFlag) return;
    if (!isSynthetic) {
      if (visitedIds.has(node.id)) return;
      visitedIds.add(node.id);
    }

    if (
      !isSynthetic &&
      ancestorVisibleSet &&
      !ancestorVisibleSet.has(node.id)
    ) {
      culledNodes += 1;
      return;
    }

    const m = node.transform;
    const nodeWorld = multiplyMatrices(parentWorld, m);

    const hasDynamicTextLayout =
      node.type === 'TEXT' && Boolean(node.pathBind || node.experimental);
    if (
      !useSpatialCull &&
      !hasDynamicTextLayout &&
      node.type !== 'GROUP' &&
      node.type !== 'BOOLEAN_OP' &&
      node.type !== 'INSTANCE' &&
      node.childIds.length === 0
    ) {
      const wb = transformRect(
        nodeWorld,
        getNodeLocalRectBounds(node, sharedCache)
      );
      if (
        wb.x > worldBounds.x + worldBounds.width ||
        wb.x + wb.width < worldBounds.x ||
        wb.y > worldBounds.y + worldBounds.height ||
        wb.y + wb.height < worldBounds.y
      ) {
        culledNodes += 1;
        return;
      }
    }

    if (
      lodMinScreenPx > 0 &&
      node.childIds.length === 0 &&
      node.type !== 'GROUP' &&
      node.type !== 'BOOLEAN_OP' &&
      node.type !== 'PROCEDURAL' &&
      node.type !== 'NODE_GRAPH' &&
      node.type !== 'ARTBOARD_REF'
    ) {
      let lbX = 0;
      let lbY = 0;
      let lbW: number;
      let lbH: number;
      if (node.type === 'VECTOR_PATH') {
        const vb = getCachedVectorNetworkBounds(node.network);
        lbX = vb.x;
        lbY = vb.y;
        lbW = vb.width;
        lbH = vb.height;
      } else {
        lbW = node.size.width;
        lbH = node.size.height;
      }
      const sw =
        Math.hypot(nodeWorld[0] * lbW, nodeWorld[1] * lbW) * camera.zoom;
      const sh =
        Math.hypot(nodeWorld[2] * lbH, nodeWorld[3] * lbH) * camera.zoom;
      const maxScreenDim = Math.max(sw, sh);
      if (maxScreenDim < lodMinScreenPx) {
        if (maxScreenDim < 0.2) {
          culledNodes += 1;
          return;
        }
        renderedNodes += 1;
        const primaryFill = node.fills.find((f) => f.visible && f.opacity > 0);
        if (primaryFill && lbW > 0 && lbH > 0) {
          activeCtx.save();
          activeCtx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
          activeCtx.globalAlpha *= clamp01(node.opacity);
          const style = paintToCanvasStyle(
            activeCtx,
            primaryFill,
            { x: lbX, y: lbY, width: lbW, height: lbH },
            options.imageLoader
          );
          if (style !== null) {
            activeCtx.fillStyle = style;
            activeCtx.fillRect(lbX, lbY, lbW, lbH);
          }
          activeCtx.restore();
        }
        return;
      }
    }

    renderedNodes += 1;

    activeCtx.save();
    activeCtx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
    activeCtx.globalAlpha *= clamp01(node.opacity);
    if (node.blendMode !== 'NORMAL' && node.blendMode !== 'PASS_THROUGH') {
      activeCtx.globalCompositeOperation = mapBlendMode(node.blendMode);
    }

    if (node.effects.length > 0) {
      renderNodeWithEffects(
        activeCtx,
        targetOrigin,
        node,
        parentWorld,
        nodeWorld,
        isSynthetic
      );
    } else {
      renderNodeBaseContent(activeCtx, targetOrigin, node, nodeWorld, isSynthetic);
    }

    activeCtx.restore();
  };

  const pageWorld = pageNode.transform;
  renderChildList(
    ctx,
    { x: 0, y: 0 },
    pageNode.childIds,
    pageWorld,
    false,
    pageNode.id
  );

  if (options.showGuides && pageNode.layoutGridVisible) {
    renderGuidesOverlay(ctx, pageNode, worldBounds, camera.zoom);
  }
  if (options.showArtboardTitles) {
    renderArtboardTitlesOverlay(ctx, doc, pageNode, camera.zoom, isLightCanvas);
  }
  if (options.selectionIds && options.selectionIds.length > 0) {
    renderSelectionOverlay(ctx, doc, options.selectionIds, camera.zoom);
  }

  ctx.restore();

  if (
    options.softProof?.enabled &&
    typeof ctx.getImageData === 'function' &&
    typeof ctx.putImageData === 'function'
  ) {
    const spW = Math.max(1, Math.round(pixelW));
    const spH = Math.max(1, Math.round(pixelH));
    const frameData = ctx.getImageData(0, 0, spW, spH);
    const proofed = softProofRgba(frameData.data, spW, spH, options.softProof);
    frameData.data.set(proofed);
    ctx.putImageData(frameData, 0, 0);
  }

  return {
    renderedNodes,
    culledNodes,
    camera,
    worldBounds,
  };
}
