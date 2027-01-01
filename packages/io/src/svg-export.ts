import {
  createBaseNodeFields,
  createEmptyDocument,
  type ArtboardRefNode,
  type BlendMode,
  type BooleanOpNode,
  type ColorRGBA,
  type DocumentNode,
  type DocumentState,
  type FrameNode,
  type InstanceNode,
  type Matrix2D,
  type NodeId,
  type Paint,
  type Point,
  type Rect,
  type SceneNode,
  type ShapeNode,
  type Stroke,
  type TextNode,
  type TransientRenderCache,
  type VectorNetwork,
  type VectorPathNode,
} from '@vector/core-doc';
import {
  clamp01,
  getExportCompatibilityWarnings,
  partitionMaskGroups,
  rgbaToHex,
  sampleStrokeWidthAt,
} from '@vector/effects';
import {
  applyWarpModifier,
  computeNodeLocalBounds,
  computeNodeWorldBounds,
  evaluateBooleanNode,
  getNodeWorldMatrix,
  invertMatrix,
  multiplyMatrices,
  outlineStrokeToVectorNetwork,
  reverseVectorNetwork,
  shapeNodeToVectorNetwork,
  svgPathToVectorNetwork,
  transformRect,
  transformVectorNetwork,
  vectorNetworkToSvgPath,
} from '@vector/geometry';
import {
  defaultFontRegistry,
  layoutText,
  vectorNetworkToCubicSegments,
  type ExtendedTextPathBind,
  type FontRegistry,
} from '@vector/typography';
import { evaluateProceduralNode } from '@vector/procedural';
import {
  computeArtboardRefScaleTransform,
  computeNodeSourceHash,
  computeSourceLocalBounds,
  createModeOverriddenDocView,
  MAX_ARTBOARD_REF_DEPTH,
  resolveArtboardRefModeOverrides,
} from '@vector/renderer';
import { prepareExportCache } from './render-cache.js';
import { optimize as svgoOptimize } from 'svgo/browser';

export type DocumentLike =
  | DocumentState
  | (DocumentNode & Partial<Pick<DocumentState, 'nodes'>>);

export interface SvgExportOptions {
  optimize?: boolean;
  includeBackground?: boolean;
  fontRegistry?: FontRegistry;
  outlineText?: boolean;
  pageId?: NodeId;
  assets?: Record<string, Uint8Array>;
  cache?: TransientRenderCache<unknown>;
  warningsOut?: string[];
  onWarnings?: (warnings: string[]) => void;
}

export interface SvgExportResult {
  svg: string;
  warnings: string[];
}

function fmt(n: number): string {
  if (!Number.isFinite(n) || Math.abs(n) < 1e-7) return '0';
  return String(Number(n.toFixed(4)));
}

function escAttr(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escText(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function isIdentityMatrix(m: Matrix2D): boolean {
  return (
    Math.abs(m[0] - 1) < 1e-6 &&
    Math.abs(m[1]) < 1e-6 &&
    Math.abs(m[2]) < 1e-6 &&
    Math.abs(m[3] - 1) < 1e-6 &&
    Math.abs(m[4]) < 1e-6 &&
    Math.abs(m[5]) < 1e-6
  );
}

function matrixToSvgTransform(m: Matrix2D): string | null {
  if (isIdentityMatrix(m)) return null;
  if (
    Math.abs(m[0] - 1) < 1e-6 &&
    Math.abs(m[1]) < 1e-6 &&
    Math.abs(m[2]) < 1e-6 &&
    Math.abs(m[3] - 1) < 1e-6
  ) {
    return `translate(${fmt(m[4])}, ${fmt(m[5])})`;
  }
  return `matrix(${fmt(m[0])}, ${fmt(m[1])}, ${fmt(m[2])}, ${fmt(m[3])}, ${fmt(m[4])}, ${fmt(m[5])})`;
}

function blendModeToCss(mode: BlendMode): string | null {
  switch (mode) {
    case 'NORMAL':
    case 'PASS_THROUGH':
      return null;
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

function lineCapToSvg(cap: Stroke['cap']): string {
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

function lineJoinToSvg(join: Stroke['join']): string {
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

function unionRects(rects: Rect[]): Rect | null {
  if (rects.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    if (r.x < minX) minX = r.x;
    if (r.y < minY) minY = r.y;
    if (r.x + r.width > maxX) maxX = r.x + r.width;
    if (r.y + r.height > maxY) maxY = r.y + r.height;
  }
  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

interface SvgExportContext {
  doc: DocumentLike;
  cache?: TransientRenderCache<unknown>;
  nodes: Record<NodeId, SceneNode>;
  defs: string[];
  defCounter: number;
  defPrefix?: string;
  usedElementIds: Set<string>;
  geoScope?: string;
  activeRefStack: Set<NodeId>;
  refDepth: number;
  fontRegistry: FontRegistry;
  outlineText: boolean;
  assets?: Record<string, Uint8Array>;
  resolvedBooleans: Map<NodeId, VectorNetwork | null>;
  resolvedStrokeOutlines: Map<string, VectorNetwork>;
}

function scopedBooleanKey(geoScope: string | undefined, nodeId: NodeId): string {
  return geoScope ? `${geoScope}${nodeId}` : nodeId;
}

function strokeOutlineKey(
  nodeId: NodeId,
  strokeId: string,
  geoScope?: string
): string {
  const base = `${nodeId}::${strokeId}`;
  return geoScope ? `${geoScope}${base}` : base;
}

function nextDefId(ctx: SvgExportContext, prefix: string): string {
  while (true) {
    ctx.defCounter += 1;
    const candidate = `${ctx.defPrefix ?? ''}${prefix}_${ctx.defCounter}`;
    if (!ctx.usedElementIds.has(candidate)) {
      ctx.usedElementIds.add(candidate);
      return candidate;
    }
  }
}

function allocateUniqueElementId(ctx: SvgExportContext, rawId: string): string {
  const base = ctx.defPrefix ? `${ctx.defPrefix}${rawId}` : rawId;
  if (!ctx.usedElementIds.has(base)) {
    ctx.usedElementIds.add(base);
    return base;
  }
  let suffix = 2;
  while (ctx.usedElementIds.has(`${base}_${suffix}`)) {
    suffix += 1;
  }
  const unique = `${base}_${suffix}`;
  ctx.usedElementIds.add(unique);
  return unique;
}

function toDocumentState(
  doc: DocumentLike,
  nodes: Record<NodeId, SceneNode>
): DocumentState {
  if ('variables' in doc && 'variableCollections' in doc) {
    return doc.nodes === nodes ? doc : { ...doc, nodes };
  }
  const empty = createEmptyDocument(doc.name || 'Untitled');
  return {
    ...empty,
    id: doc.id,
    activePageId: doc.activePageId ?? empty.activePageId,
    pageIds: doc.pageIds ?? empty.pageIds,
    nodes,
  };
}

const BASE64_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const b1 = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_CHARS[(triple >> 18) & 0x3f]!;
    out += BASE64_CHARS[(triple >> 12) & 0x3f]!;
    out += i + 1 < bytes.length ? BASE64_CHARS[(triple >> 6) & 0x3f]! : '=';
    out += i + 2 < bytes.length ? BASE64_CHARS[triple & 0x3f]! : '=';
  }
  return out;
}

function emitPaintToSvgValue(
  ctx: SvgExportContext,
  paint: Paint
): { value: string; opacity: number } {
  const opacity = clamp01(paint.opacity);

  if (paint.type === 'SOLID') {
    const hex = rgbaToHex(paint.color, false);
    const alpha = clamp01(paint.color.a * opacity);
    return { value: hex, opacity: alpha };
  }

  if (paint.type === 'GRADIENT_LINEAR') {
    const gradId = nextDefId(ctx, 'linGrad');
    const p0 = paint.handlePositions[0] ?? { x: 0, y: 0.5 };
    const p1 = paint.handlePositions[1] ?? { x: 1, y: 0.5 };
    const stopsXml = paint.stops
      .map((s) => {
        const stopColor = rgbaToHex(s.color, false);
        const stopOp = clamp01(s.color.a * opacity);
        const opAttr = stopOp < 0.9999 ? ` stop-opacity="${fmt(stopOp)}"` : '';
        return `<stop offset="${fmt(clamp01(s.position) * 100)}%" stop-color="${stopColor}"${opAttr}/>`;
      })
      .join('');
    ctx.defs.push(
      `<linearGradient id="${gradId}" x1="${fmt(p0.x * 100)}%" y1="${fmt(p0.y * 100)}%" x2="${fmt(p1.x * 100)}%" y2="${fmt(p1.y * 100)}%" gradientUnits="objectBoundingBox">${stopsXml}</linearGradient>`
    );
    return { value: `url(#${gradId})`, opacity: 1 };
  }

  if (
    paint.type === 'GRADIENT_RADIAL' ||
    paint.type === 'GRADIENT_DIAMOND' ||
    paint.type === 'GRADIENT_ANGULAR'
  ) {
    const gradId = nextDefId(ctx, 'radGrad');
    const c = paint.handlePositions[0] ?? { x: 0.5, y: 0.5 };
    const e = paint.handlePositions[1] ?? { x: 1, y: 0.5 };
    const r = Math.max(0.001, Math.hypot(e.x - c.x, e.y - c.y));
    const stopsXml = paint.stops
      .map((s) => {
        const stopColor = rgbaToHex(s.color, false);
        const stopOp = clamp01(s.color.a * opacity);
        const opAttr = stopOp < 0.9999 ? ` stop-opacity="${fmt(stopOp)}"` : '';
        return `<stop offset="${fmt(clamp01(s.position) * 100)}%" stop-color="${stopColor}"${opAttr}/>`;
      })
      .join('');
    ctx.defs.push(
      `<radialGradient id="${gradId}" cx="${fmt(c.x * 100)}%" cy="${fmt(c.y * 100)}%" r="${fmt(r * 100)}%" gradientUnits="objectBoundingBox">${stopsXml}</radialGradient>`
    );
    return { value: `url(#${gradId})`, opacity: 1 };
  }

  if (paint.type === 'GRADIENT_FREEFORM') {
    const first = paint.points[0]?.color ?? paint.meshGrid?.vertices[0]?.color ?? {
      r: 0.5,
      g: 0.5,
      b: 0.5,
      a: 1,
    };
    return { value: rgbaToHex(first, false), opacity: clamp01(first.a * opacity) };
  }

  // IMAGE paint fallback
  return { value: '#94a3b8', opacity };
}

function buildFillAttrs(
  ctx: SvgExportContext,
  paint: Paint | undefined,
  fillRule?: 'nonzero' | 'evenodd'
): string[] {
  if (!paint || !paint.visible || paint.opacity <= 0) {
    return ['fill="none"'];
  }
  const { value, opacity } = emitPaintToSvgValue(ctx, paint);
  const attrs = [`fill="${escAttr(value)}"`];
  if (opacity < 0.9999) {
    attrs.push(`fill-opacity="${fmt(opacity)}"`);
  }
  if (fillRule && fillRule !== 'nonzero') {
    attrs.push(`fill-rule="${fillRule}"`);
  }
  return attrs;
}

function buildStrokeAttrs(ctx: SvgExportContext, stroke: Stroke | undefined): string[] {
  if (!stroke || !stroke.visible || stroke.weight <= 0) {
    return [];
  }
  const paint = stroke.paints.find((p) => p.visible && p.opacity > 0);
  if (!paint) return [];
  const { value, opacity } = emitPaintToSvgValue(ctx, paint);
  const attrs = [
    `stroke="${escAttr(value)}"`,
    `stroke-width="${fmt(stroke.weight)}"`,
  ];
  if (opacity < 0.9999) {
    attrs.push(`stroke-opacity="${fmt(opacity)}"`);
  }
  if (stroke.cap !== 'NONE') {
    attrs.push(`stroke-linecap="${lineCapToSvg(stroke.cap)}"`);
  }
  if (stroke.join !== 'MITER') {
    attrs.push(`stroke-linejoin="${lineJoinToSvg(stroke.join)}"`);
  }
  if (stroke.miterLimit !== 4) {
    attrs.push(`stroke-miterlimit="${fmt(stroke.miterLimit)}"`);
  }
  if (stroke.dashPattern.length > 0) {
    attrs.push(`stroke-dasharray="${stroke.dashPattern.map(fmt).join(' ')}"`);
  }
  if (stroke.dashOffset !== 0) {
    attrs.push(`stroke-dashoffset="${fmt(stroke.dashOffset)}"`);
  }
  return attrs;
}

function buildFilter(ctx: SvgExportContext, node: SceneNode): string | undefined {
  const steps: string[] = [];
  let source = 'SourceGraphic';
  let padding = 0;
  for (const effect of node.effects) {
    if (!effect.visible || (effect.type !== 'LAYER_BLUR' && effect.type !== 'DROP_SHADOW' && effect.type !== 'GLOW')) continue;
    const result = 'effect' + steps.length;
    const radius = fmt(Math.max(0, effect.radius));
    padding += effect.radius * 3;
    if (effect.type === 'LAYER_BLUR') {
      steps.push(`<feGaussianBlur in="${source}" stdDeviation="${radius}" result="${result}"/>`);
    } else {
      if (!('color' in effect)) continue;
      const shadow = effect.type === 'DROP_SHADOW';
      const dx = shadow ? effect.offset.x : 0;
      const dy = shadow ? effect.offset.y : 0;
      padding += Math.max(Math.abs(dx), Math.abs(dy)) + (shadow ? Math.max(0, effect.spread) : 0);
      const color = rgbaToHex(effect.color, false);
      const alpha = fmt(clamp01(effect.color.a * (effect.type === 'GLOW' ? effect.intensity : 1)));
      const inner = effect.type === 'GLOW' && effect.inner;
      steps.push(
        ...(effect.type === 'DROP_SHADOW' && effect.spread !== 0 ? [
          `<feMorphology in="${source}" operator="${effect.spread > 0 ? 'dilate' : 'erode'}" radius="${fmt(Math.abs(effect.spread))}" result="spread"/>`,
        ] : []),
        `<feGaussianBlur in="${effect.type === 'DROP_SHADOW' && effect.spread !== 0 ? 'spread' : source}" stdDeviation="${radius}" result="blur"/>`,
        `<feOffset in="blur" dx="${fmt(dx)}" dy="${fmt(dy)}" result="offset"/>`,
        `<feFlood flood-color="${color}" flood-opacity="${alpha}" result="color"/>`,
        `<feComposite in="color" in2="offset" operator="in" result="tint"/>`
      );
      if (inner) {
        steps.push(`<feComposite in="tint" in2="${source}" operator="in" result="inside"/>`);
      }
      steps.push(`<feMerge result="${result}"><feMergeNode in="${inner ? source : 'tint'}"/><feMergeNode in="${inner ? 'inside' : source}"/></feMerge>`);
    }
    source = result;
  }
  if (!steps.length) return;
  const id = nextDefId(ctx, 'filter');
  const extent = fmt(100 * padding / Math.max(1, Math.min(node.size.width, node.size.height)));
  ctx.defs.push(`<filter id="${id}" x="-${extent}%" y="-${extent}%" width="${fmt(100 + 2 * Number(extent))}%" height="${fmt(100 + 2 * Number(extent))}%" color-interpolation-filters="sRGB">${steps.join('')}</filter>`);
  return id;
}

function buildCommonNodeAttrs(
  ctx: SvgExportContext,
  node: SceneNode,
  overrideTransform?: Matrix2D
): string[] {
  const attrs: string[] = [];
  if (node.name) {
    attrs.push(`id="${escAttr(allocateUniqueElementId(ctx, node.name))}"`);
  }
  const t = matrixToSvgTransform(overrideTransform ?? node.transform);
  if (t) {
    attrs.push(`transform="${t}"`);
  }
  if (node.opacity < 0.9999) {
    attrs.push(`opacity="${fmt(clamp01(node.opacity))}"`);
  }
  const filter = buildFilter(ctx, node);
  if (filter) attrs.push(`filter="url(#${filter})"`);
  const blend = blendModeToCss(node.blendMode);
  if (blend) {
    attrs.push(`style="mix-blend-mode: ${blend}"`);
  }
  return attrs;
}

function getEffectiveVectorNetwork(
  node: ShapeNode | VectorPathNode
): VectorNetwork {
  if (node.type === 'VECTOR_PATH') {
    return node.warpModifier
      ? applyWarpModifier(node.network, node.warpModifier)
      : node.network;
  }
  return shapeNodeToVectorNetwork(node);
}

function buildVariableStrokeEnvelopeSync(
  network: VectorNetwork,
  stroke: Stroke
): string | null {
  const profile = stroke.widthProfile;
  if (!profile || profile.length === 0 || stroke.weight <= 0) return null;
  const { segments, isClosed } = vectorNetworkToCubicSegments(network);
  if (segments.length === 0) return null;

  const evalCubic = (
    seg: (typeof segments)[number],
    t: number
  ): Point => {
    const u = 1 - t;
    const uu = u * u;
    const tt = t * t;
    const uuu = uu * u;
    const ttt = tt * t;
    return {
      x:
        uuu * seg.p0.x +
        3 * uu * t * seg.p1.x +
        3 * u * tt * seg.p2.x +
        ttt * seg.p3.x,
      y:
        uuu * seg.p0.y +
        3 * uu * t * seg.p1.y +
        3 * u * tt * seg.p2.y +
        ttt * seg.p3.y,
    };
  };

  const evalTan = (seg: (typeof segments)[number], t: number): Point => {
    const u = 1 - t;
    const dx =
      3 * u * u * (seg.p1.x - seg.p0.x) +
      6 * u * t * (seg.p2.x - seg.p1.x) +
      3 * t * t * (seg.p3.x - seg.p2.x);
    const dy =
      3 * u * u * (seg.p1.y - seg.p0.y) +
      6 * u * t * (seg.p2.y - seg.p1.y) +
      3 * t * t * (seg.p3.y - seg.p2.y);
    const len = Math.hypot(dx, dy);
    if (len > 1e-9) return { x: dx / len, y: dy / len };
    const cdx = seg.p3.x - seg.p0.x;
    const cdy = seg.p3.y - seg.p0.y;
    const clen = Math.hypot(cdx, cdy);
    return clen > 1e-9 ? { x: cdx / clen, y: cdy / clen } : { x: 1, y: 0 };
  };

  const rawSamples: Array<{ pt: Point; tan: Point; s: number }> = [];
  let accLen = 0;
  let prevPt: Point | null = null;
  const stepsPerSeg = 24;

  for (const seg of segments) {
    for (let k = 0; k <= stepsPerSeg; k += 1) {
      if (k === 0 && rawSamples.length > 0) continue;
      const t = k / stepsPerSeg;
      const pt = evalCubic(seg, t);
      if (prevPt) {
        accLen += Math.hypot(pt.x - prevPt.x, pt.y - prevPt.y);
      }
      const tan = evalTan(seg, t);
      rawSamples.push({ pt, tan, s: accLen });
      prevPt = pt;
    }
  }

  if (rawSamples.length < 2 || accLen <= 1e-9) return null;

  const leftPts: Point[] = [];
  const rightPts: Point[] = [];
  for (const samp of rawSamples) {
    const u = samp.s / accLen;
    const halfW = sampleStrokeWidthAt(profile, u, stroke.weight) * 0.5;
    const nx = -samp.tan.y;
    const ny = samp.tan.x;
    leftPts.push({ x: samp.pt.x + nx * halfW, y: samp.pt.y + ny * halfW });
    rightPts.push({ x: samp.pt.x - nx * halfW, y: samp.pt.y - ny * halfW });
  }

  if (isClosed) {
    const outer = leftPts
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${fmt(p.x)} ${fmt(p.y)}`)
      .join(' ');
    const inner = [...rightPts]
      .reverse()
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${fmt(p.x)} ${fmt(p.y)}`)
      .join(' ');
    return `${outer} Z ${inner} Z`;
  }

  const forward = leftPts
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${fmt(p.x)} ${fmt(p.y)}`)
    .join(' ');
  const backward = [...rightPts]
    .reverse()
    .map((p) => `L ${fmt(p.x)} ${fmt(p.y)}`)
    .join(' ');
  return `${forward} ${backward} Z`;
}

function emitVariableStrokeElements(
  ctx: SvgExportContext,
  nodeId: NodeId,
  baseNetwork: VectorNetwork,
  stroke: Stroke,
  extraAttrs: string[] = []
): string[] {
  const visiblePaints = stroke.paints.filter((p) => p.visible && p.opacity > 0);
  if (visiblePaints.length === 0) return [];

  const key = strokeOutlineKey(nodeId, stroke.id, ctx.geoScope);
  const resolved = ctx.resolvedStrokeOutlines.get(key);
  let d: string | null = null;
  let outlineFillRule: 'nonzero' | 'evenodd' = 'evenodd';

  if (resolved && resolved.segments.length > 0) {
    d = vectorNetworkToSvgPath(resolved);
    outlineFillRule = resolved.regions[0]?.fillRule ?? 'evenodd';
  } else {
    d = buildVariableStrokeEnvelopeSync(baseNetwork, stroke);
    outlineFillRule = baseNetwork.regions.length > 0 ? 'evenodd' : 'nonzero';
  }

  if (!d || !d.trim()) return [];

  return visiblePaints.map((paint) => {
    const fillAttrs = buildFillAttrs(ctx, paint, outlineFillRule);
    const allAttrs = [...extraAttrs, ...fillAttrs];
    return `<path d="${escAttr(d)}" ${allAttrs.join(' ')}/>`;
  });
}

function emitGeometryTag(
  _ctx: SvgExportContext,
  node: ShapeNode | VectorPathNode,
  extraAttrs: string[],
  networkOverride?: VectorNetwork
): string {
  const attrStr = extraAttrs.length > 0 ? ` ${extraAttrs.join(' ')}` : '';
  if (node.type === 'VECTOR_PATH' || networkOverride) {
    const net =
      networkOverride ??
      (node.type === 'VECTOR_PATH'
        ? getEffectiveVectorNetwork(node)
        : shapeNodeToVectorNetwork(node));
    const d = vectorNetworkToSvgPath(net);
    return `<path d="${escAttr(d)}"${attrStr}/>`;
  }

  const w = Math.max(0, node.size.width);
  const h = Math.max(0, node.size.height);

  switch (node.shapeKind) {
    case 'RECTANGLE': {
      const radii = node.cornerRadii;
      if (radii && radii.some((r) => r > 0)) {
        const allSame =
          Math.abs(radii[0] - radii[1]) < 1e-4 &&
          Math.abs(radii[1] - radii[2]) < 1e-4 &&
          Math.abs(radii[2] - radii[3]) < 1e-4;
        if (allSame) {
          return `<rect width="${fmt(w)}" height="${fmt(h)}" rx="${fmt(radii[0])}" ry="${fmt(radii[0])}"${attrStr}/>`;
        }
        const d = vectorNetworkToSvgPath(shapeNodeToVectorNetwork(node));
        return `<path d="${escAttr(d)}"${attrStr}/>`;
      }
      return `<rect width="${fmt(w)}" height="${fmt(h)}"${attrStr}/>`;
    }
    case 'ELLIPSE': {
      if (Math.abs(w - h) < 1e-4) {
        const r = w * 0.5;
        return `<circle cx="${fmt(r)}" cy="${fmt(r)}" r="${fmt(r)}"${attrStr}/>`;
      }
      return `<ellipse cx="${fmt(w * 0.5)}" cy="${fmt(h * 0.5)}" rx="${fmt(w * 0.5)}" ry="${fmt(h * 0.5)}"${attrStr}/>`;
    }
    case 'LINE': {
      return `<line x1="0" y1="0" x2="${fmt(w)}" y2="${fmt(h)}"${attrStr}/>`;
    }
    default: {
      const d = vectorNetworkToSvgPath(shapeNodeToVectorNetwork(node));
      return `<path d="${escAttr(d)}"${attrStr}/>`;
    }
  }
}

function renderShapeOrPathElement(
  ctx: SvgExportContext,
  node: ShapeNode | VectorPathNode,
  overrideTransform?: Matrix2D
): string {
  const commonAttrs = buildCommonNodeAttrs(ctx, node, overrideTransform);
  const visibleFills = node.fills.filter((f) => f.visible && f.opacity > 0);
  const visibleStrokes = node.strokes.filter(
    (s) => s.visible && s.weight > 0 && s.paints.some((p) => p.visible && p.opacity > 0)
  );
  const fillRule = node.type === 'VECTOR_PATH' ? node.fillRule : undefined;
  const hasVariableStroke = visibleStrokes.some(
    (s) => s.widthProfile && s.widthProfile.length > 0
  );
  const warpedNet =
    node.type === 'VECTOR_PATH' && node.warpModifier
      ? applyWarpModifier(node.network, node.warpModifier)
      : undefined;

  if (
    !hasVariableStroke &&
    visibleFills.length <= 1 &&
    visibleStrokes.length <= 1
  ) {
    const attrs = [
      ...commonAttrs,
      ...buildFillAttrs(ctx, visibleFills[0], fillRule),
      ...buildStrokeAttrs(ctx, visibleStrokes[0]),
    ];
    return emitGeometryTag(ctx, node, attrs, warpedNet);
  }

  const baseNet = warpedNet ?? getEffectiveVectorNetwork(node);

  // Single variable-width stroke with no fills: emit single outlined <path>
  if (
    visibleFills.length === 0 &&
    visibleStrokes.length === 1 &&
    hasVariableStroke
  ) {
    const single = emitVariableStrokeElements(
      ctx,
      node.id,
      baseNet,
      visibleStrokes[0]!,
      commonAttrs
    );
    if (single.length === 1) return single[0]!;
    if (single.length > 1) {
      const groupAttrStr = commonAttrs.length > 0 ? ` ${commonAttrs.join(' ')}` : '';
      return `<g${groupAttrStr}>${single.join('')}</g>`;
    }
  }

  // Multi-fill / multi-stroke / variable-width stroke layered group
  const groupAttrStr = commonAttrs.length > 0 ? ` ${commonAttrs.join(' ')}` : '';
  const layers: string[] = [];
  for (const fill of visibleFills) {
    layers.push(
      emitGeometryTag(ctx, node, buildFillAttrs(ctx, fill, fillRule), warpedNet)
    );
  }
  for (const stroke of visibleStrokes) {
    if (stroke.widthProfile && stroke.widthProfile.length > 0) {
      layers.push(...emitVariableStrokeElements(ctx, node.id, baseNet, stroke));
    } else {
      layers.push(
        emitGeometryTag(
          ctx,
          node,
          ['fill="none"', ...buildStrokeAttrs(ctx, stroke)],
          warpedNet
        )
      );
    }
  }
  return `<g${groupAttrStr}>${layers.join('')}</g>`;
}

function resolveTextPathNetwork(
  ctx: SvgExportContext,
  node: TextNode,
  overrideTransform?: Matrix2D
): { pathD: string; network: VectorNetwork } | null {
  const bind = node.pathBind as ExtendedTextPathBind | undefined;
  if (!bind) return null;

  let baseNet: VectorNetwork | null = null;
  let pathWorld: Matrix2D | null = null;

  if (bind.pathData) {
    baseNet = svgPathToVectorNetwork(bind.pathData);
  } else if (bind.pathNodeId) {
    const pathNode = ctx.nodes[bind.pathNodeId];
    if (!pathNode) return null;
    if (pathNode.type === 'VECTOR_PATH') {
      baseNet = getEffectiveVectorNetwork(pathNode);
    } else if (pathNode.type === 'SHAPE') {
      baseNet = shapeNodeToVectorNetwork(pathNode);
    } else if (pathNode.type === 'BOOLEAN_OP') {
      baseNet =
        ctx.resolvedBooleans.get(scopedBooleanKey(ctx.geoScope, pathNode.id)) ??
        null;
    }
    if (baseNet) {
      pathWorld = getNodeWorldMatrix({ nodes: ctx.nodes }, pathNode.id);
    }
  }

  if (!baseNet || baseNet.segments.length === 0) return null;

  let netInTextSpace = baseNet;
  if (pathWorld) {
    const textWorld =
      overrideTransform ?? getNodeWorldMatrix({ nodes: ctx.nodes }, node.id);
    const invText = invertMatrix(textWorld);
    const relMat = invText ? multiplyMatrices(invText, pathWorld) : pathWorld;
    netInTextSpace = transformVectorNetwork(baseNet, relMat);
  }

  if (bind.reverse || bind.flipSide) {
    netInTextSpace = reverseVectorNetwork(netInTextSpace);
  }

  const pathD = vectorNetworkToSvgPath(netInTextSpace);
  if (!pathD.trim()) return null;
  return { pathD, network: netInTextSpace };
}

function buildTextSpanXml(
  ctx: SvgExportContext,
  node: TextNode,
  fontFamily: string,
  fontSize: number,
  fontWeight: number,
  fontStyle: string
): string {
  if (node.runs.length <= 1) {
    return escText(node.rawText);
  }
  const parts: string[] = [];
  let pos = 0;
  for (const run of node.runs) {
    const s = Math.max(pos, run.start);
    const e = Math.min(node.rawText.length, run.end);
    if (e <= s) continue;
    const sliceText = node.rawText.slice(s, e);
    const spanAttrs: string[] = [];
    if (run.fontFamily !== fontFamily) {
      spanAttrs.push(`font-family="${escAttr(run.fontFamily)}"`);
    }
    if (run.fontSize !== fontSize) {
      spanAttrs.push(`font-size="${fmt(run.fontSize)}"`);
    }
    if (run.fontWeight !== fontWeight) {
      spanAttrs.push(`font-weight="${fmt(run.fontWeight)}"`);
    }
    if (run.fontStyle !== fontStyle) {
      spanAttrs.push(`font-style="${run.fontStyle}"`);
    }
    if (run.fills && run.fills.length > 0) {
      spanAttrs.push(...buildFillAttrs(ctx, run.fills[0]));
    }
    if (spanAttrs.length > 0) {
      parts.push(`<tspan ${spanAttrs.join(' ')}>${escText(sliceText)}</tspan>`);
    } else {
      parts.push(escText(sliceText));
    }
    pos = e;
  }
  if (pos < node.rawText.length) {
    parts.push(escText(node.rawText.slice(pos)));
  }
  return parts.join('');
}

function renderTextElement(
  ctx: SvgExportContext,
  node: TextNode,
  overrideTransform?: Matrix2D
): string {
  const resolvedPath = node.pathBind
    ? resolveTextPathNetwork(ctx, node, overrideTransform)
    : null;
  const layout = layoutText(
    node,
    ctx.fontRegistry,
    resolvedPath ? { resolvePath: () => resolvedPath.network } : undefined
  );
  const commonAttrs = buildCommonNodeAttrs(ctx, node, overrideTransform);
  const visibleFills = node.fills.filter((f) => f.visible && f.opacity > 0);
  const visibleStrokes = node.strokes.filter(
    (s) => s.visible && s.weight > 0 && s.paints.some((p) => p.visible && p.opacity > 0)
  );

  if (ctx.outlineText && layout.glyphs.some((g) => g.pathD.length > 0)) {
    const groupAttrStr = commonAttrs.length > 0 ? ` ${commonAttrs.join(' ')}` : '';
    const glyphParts: string[] = [];
    for (const g of layout.glyphs) {
      if (!g.pathD) continue;
      const gFills = g.fills && g.fills.length > 0 ? g.fills : visibleFills;
      const fillAttrs = buildFillAttrs(ctx, gFills[0]);
      const strokeAttrs = buildStrokeAttrs(ctx, visibleStrokes[0]);
      const t =
        g.rotationRad !== 0
          ? `translate(${fmt(g.x)}, ${fmt(g.y)}) rotate(${fmt((g.rotationRad * 180) / Math.PI)})`
          : `translate(${fmt(g.x)}, ${fmt(g.y)})`;
      glyphParts.push(
        `<path d="${escAttr(g.pathD)}" transform="${t}" ${[...fillAttrs, ...strokeAttrs].join(' ')}/>`
      );
    }
    return `<g${groupAttrStr}>${glyphParts.join('')}</g>`;
  }

  const firstRun = node.runs[0];
  const fontFamily = firstRun?.fontFamily ?? 'Inter';
  const fontSize = firstRun?.fontSize ?? 16;
  const fontWeight = firstRun?.fontWeight ?? 400;
  const fontStyle = firstRun?.fontStyle ?? 'normal';

  if (node.pathBind && resolvedPath) {
    const defPathId = nextDefId(ctx, 'textPath');
    ctx.defs.push(`<path id="${defPathId}" d="${escAttr(resolvedPath.pathD)}"/>`);

    const bind = node.pathBind;
    const tpAnchor =
      bind.align === 'CENTER'
        ? 'middle'
        : bind.align === 'RIGHT'
          ? 'end'
          : 'start';

    const tpAttrs: string[] = [`href="#${defPathId}"`];
    if (bind.startOffset !== 0) {
      tpAttrs.push(`startOffset="${fmt(bind.startOffset)}"`);
    } else if (bind.align === 'CENTER') {
      tpAttrs.push('startOffset="50%"');
    } else if (bind.align === 'RIGHT') {
      tpAttrs.push('startOffset="100%"');
    }
    if (tpAnchor !== 'start') {
      tpAttrs.push(`text-anchor="${tpAnchor}"`);
    }

    const textAttrs: string[] = [
      ...commonAttrs,
      `font-family="${escAttr(fontFamily)}"`,
      `font-size="${fmt(fontSize)}"`,
      ...(fontWeight !== 400 ? [`font-weight="${fmt(fontWeight)}"`] : []),
      ...(fontStyle !== 'normal' ? [`font-style="${fontStyle}"`] : []),
      ...(node.writingMode === 'VERTICAL_RL' ? ['writing-mode="vertical-rl"'] : []),
      ...buildFillAttrs(ctx, visibleFills[0]),
      ...buildStrokeAttrs(ctx, visibleStrokes[0]),
    ];

    const innerXml = buildTextSpanXml(
      ctx,
      node,
      fontFamily,
      fontSize,
      fontWeight,
      fontStyle
    );
    return `<text ${textAttrs.join(' ')}><textPath ${tpAttrs.join(' ')}>${innerXml}</textPath></text>`;
  }

  const textAnchor =
    node.textAlign === 'CENTER'
      ? 'middle'
      : node.textAlign === 'RIGHT'
        ? 'end'
        : 'start';

  const isVertical = node.writingMode === 'VERTICAL_RL';
  const textX = isVertical
    ? (layout.lines[0]?.x ?? 0) + (layout.lines[0]?.width ?? fontSize) * 0.5
    : node.textAlign === 'CENTER'
      ? node.size.width * 0.5
      : node.textAlign === 'RIGHT'
        ? node.size.width
        : 0;
  const textY = isVertical
    ? node.textAlign === 'CENTER'
      ? node.size.height * 0.5
      : node.textAlign === 'RIGHT'
        ? node.size.height
        : 0
    : layout.lines[0]?.baselineY ?? fontSize;

  const attrs: string[] = [
    ...commonAttrs,
    `x="${fmt(textX)}"`,
    `y="${fmt(textY)}"`,
    `font-family="${escAttr(fontFamily)}"`,
    `font-size="${fmt(fontSize)}"`,
    ...(fontWeight !== 400 ? [`font-weight="${fmt(fontWeight)}"`] : []),
    ...(fontStyle !== 'normal' ? [`font-style="${fontStyle}"`] : []),
    ...(textAnchor !== 'start' ? [`text-anchor="${textAnchor}"`] : []),
    ...(isVertical ? ['writing-mode="vertical-rl"'] : []),
    ...buildFillAttrs(ctx, visibleFills[0]),
    ...buildStrokeAttrs(ctx, visibleStrokes[0]),
  ];

  // Single run without newlines -> emit plain <text>content</text>
  if (node.runs.length <= 1 && !node.rawText.includes('\n')) {
    return `<text ${attrs.join(' ')}>${escText(node.rawText)}</text>`;
  }

  // Multi-run or multi-line -> emit <tspan> segments
  const lines = node.rawText.split('\n');
  const tspans: string[] = [];
  let charOffset = 0;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const lineStr = lines[lineIdx]!;
    const lineStart = charOffset;
    const lineEnd = charOffset + lineStr.length;
    const lineX = isVertical
      ? (layout.lines[lineIdx]?.x ?? textX) +
        (layout.lines[lineIdx]?.width ?? fontSize) * 0.5
      : textX;
    const lineY = isVertical
      ? textY
      : layout.lines[lineIdx]?.baselineY ?? textY + lineIdx * fontSize * 1.2;

    if (node.runs.length <= 1) {
      tspans.push(
        `<tspan x="${fmt(lineX)}" y="${fmt(lineY)}">${escText(lineStr)}</tspan>`
      );
    } else {
      let pos = lineStart;
      let firstOnLine = true;
      for (const run of node.runs) {
        const s = Math.max(pos, run.start);
        const e = Math.min(lineEnd, run.end);
        if (e <= s) continue;
        const sliceText = node.rawText.slice(s, e);
        const spanAttrs: string[] = [];
        if (firstOnLine) {
          spanAttrs.push(`x="${fmt(lineX)}"`, `y="${fmt(lineY)}"`);
          firstOnLine = false;
        }
        if (run.fontFamily !== fontFamily) {
          spanAttrs.push(`font-family="${escAttr(run.fontFamily)}"`);
        }
        if (run.fontSize !== fontSize) {
          spanAttrs.push(`font-size="${fmt(run.fontSize)}"`);
        }
        if (run.fontWeight !== fontWeight) {
          spanAttrs.push(`font-weight="${fmt(run.fontWeight)}"`);
        }
        if (run.fontStyle !== fontStyle) {
          spanAttrs.push(`font-style="${run.fontStyle}"`);
        }
        if (run.fills && run.fills.length > 0) {
          spanAttrs.push(...buildFillAttrs(ctx, run.fills[0]));
        }
        const sa = spanAttrs.length > 0 ? ` ${spanAttrs.join(' ')}` : '';
        tspans.push(`<tspan${sa}>${escText(sliceText)}</tspan>`);
        pos = e;
      }
      if (pos < lineEnd) {
        const rem = node.rawText.slice(pos, lineEnd);
        const sa = firstOnLine ? ` x="${fmt(lineX)}" y="${fmt(lineY)}"` : '';
        tspans.push(`<tspan${sa}>${escText(rem)}</tspan>`);
      }
    }
    charOffset = lineEnd + 1;
  }

  return `<text ${attrs.join(' ')}>${tspans.join('')}</text>`;
}

function getMaskBoundsInParent(
  ctx: SvgExportContext,
  maskNode: SceneNode
): Rect {
  const local = computeNodeLocalBounds(maskNode);
  let maxOutset = 0;
  for (const s of maskNode.strokes) {
    if (!s.visible || s.weight <= 0) continue;
    maxOutset = Math.max(maxOutset, s.weight);
  }
  const padded: Rect =
    maxOutset > 0
      ? {
          x: local.x - maxOutset,
          y: local.y - maxOutset,
          width: local.width + maxOutset * 2,
          height: local.height + maxOutset * 2,
        }
      : local;
  return transformRect(maskNode.transform, padded);
}

function renderChildrenWithMasks(
  ctx: SvgExportContext,
  childIds: NodeId[]
): string[] {
  const siblings = childIds
    .map((cid) => ctx.nodes[cid])
    .filter((n): n is SceneNode => Boolean(n));
  if (siblings.length === 0) return [];

  const groups = partitionMaskGroups(siblings);
  const parts: string[] = [];

  for (const group of groups) {
    if (!group.maskNode) {
      for (const child of group.nodes) {
        const childSvg = renderNodeToSvg(ctx, child);
        if (childSvg) parts.push(childSvg);
      }
      continue;
    }

    const maskSvgInner = renderNodeToSvg(ctx, group.maskNode);
    if (!maskSvgInner || group.nodes.length === 0) {
      continue;
    }

    const maskedChildrenSvg = group.nodes
      .map((child) => renderNodeToSvg(ctx, child))
      .filter((s) => s.length > 0)
      .join('');
    if (!maskedChildrenSvg) {
      continue;
    }

    if (group.maskType === 'OUTLINE') {
      const clipId = nextDefId(ctx, 'clip');
      ctx.defs.push(`<clipPath id="${clipId}">${maskSvgInner}</clipPath>`);
      parts.push(`<g clip-path="url(#${clipId})">${maskedChildrenSvg}</g>`);
    } else {
      const maskId = nextDefId(ctx, 'mask');
      const svgMaskType = group.maskType === 'LUMINANCE' ? 'luminance' : 'alpha';
      const mb = getMaskBoundsInParent(ctx, group.maskNode);
      const boundsAttrs =
        mb.width > 0 && mb.height > 0
          ? ` maskUnits="userSpaceOnUse" x="${fmt(mb.x)}" y="${fmt(mb.y)}" width="${fmt(mb.width)}" height="${fmt(mb.height)}"`
          : '';
      ctx.defs.push(
        `<mask id="${maskId}" mask-type="${svgMaskType}" style="mask-type:${svgMaskType}"${boundsAttrs}>${maskSvgInner}</mask>`
      );
      parts.push(`<g mask="url(#${maskId})">${maskedChildrenSvg}</g>`);
    }
  }

  return parts;
}

function findFirstStyledOperand(
  nodes: Record<NodeId, SceneNode>,
  node: SceneNode,
  visited = new Set<NodeId>()
): { fills: Paint[]; strokes: Stroke[] } | null {
  for (const cid of node.childIds) {
    if (visited.has(cid)) continue;
    visited.add(cid);
    const child = nodes[cid];
    if (!child || !child.visible) continue;
    const hasFill = child.fills.some((f) => f.visible && f.opacity > 0);
    const hasStroke = child.strokes.some(
      (s) => s.visible && s.weight > 0 && s.paints.some((p) => p.visible && p.opacity > 0)
    );
    if (hasFill || hasStroke) {
      return { fills: child.fills, strokes: child.strokes };
    }
    if (child.childIds.length > 0) {
      const nested = findFirstStyledOperand(nodes, child, visited);
      if (nested) return nested;
    }
  }
  return null;
}

function renderResolvedBooleanOp(
  ctx: SvgExportContext,
  node: BooleanOpNode,
  resolvedNet: VectorNetwork,
  overrideTransform?: Matrix2D
): string {
  const hasOwnFill = node.fills.some((f) => f.visible && f.opacity > 0);
  const hasOwnStroke = node.strokes.some(
    (s) => s.visible && s.weight > 0 && s.paints.some((p) => p.visible && p.opacity > 0)
  );
  const inherited =
    !hasOwnFill && !hasOwnStroke
      ? findFirstStyledOperand(ctx.nodes, node)
      : null;

  const fills = hasOwnFill || hasOwnStroke ? node.fills : inherited?.fills ?? [];
  const strokes = hasOwnFill || hasOwnStroke ? node.strokes : inherited?.strokes ?? [];

  const syntheticPathNode: VectorPathNode = {
    id: node.id,
    type: 'VECTOR_PATH',
    name: node.name,
    parentId: node.parentId,
    childIds: [],
    visible: node.visible,
    locked: node.locked,
    opacity: node.opacity,
    blendMode: node.blendMode,
    transform: overrideTransform ?? node.transform,
    transformOrigin: node.transformOrigin,
    size: node.size,
    constraints: node.constraints,
    layoutSizingHorizontal: node.layoutSizingHorizontal,
    layoutSizingVertical: node.layoutSizingVertical,
    fills,
    strokes,
    effects: node.effects,
    network: resolvedNet,
    fillRule: resolvedNet.regions[0]?.fillRule ?? 'evenodd',
    isCompoundPath: resolvedNet.regions.some((r) => r.loops.length > 1),
  };

  return renderShapeOrPathElement(ctx, syntheticPathNode, overrideTransform);
}

function buildRoundedRectSvgElement(
  w: number,
  h: number,
  cornerRadii: [number, number, number, number] | undefined,
  extraAttrs: string[]
): string {
  const attrStr = extraAttrs.length > 0 ? ` ${extraAttrs.join(' ')}` : '';
  if (
    !cornerRadii ||
    (cornerRadii[0] <= 0 &&
      cornerRadii[1] <= 0 &&
      cornerRadii[2] <= 0 &&
      cornerRadii[3] <= 0)
  ) {
    return `<rect width="${fmt(w)}" height="${fmt(h)}"${attrStr}/>`;
  }

  let tl = Math.max(0, cornerRadii[0]);
  let tr = Math.max(0, cornerRadii[1]);
  let br = Math.max(0, cornerRadii[2]);
  let bl = Math.max(0, cornerRadii[3]);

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

  if (
    Math.abs(tl - tr) < 1e-4 &&
    Math.abs(tr - br) < 1e-4 &&
    Math.abs(br - bl) < 1e-4
  ) {
    return `<rect width="${fmt(w)}" height="${fmt(h)}" rx="${fmt(tl)}" ry="${fmt(tl)}"${attrStr}/>`;
  }

  const syntheticShape: ShapeNode = {
    ...createBaseNodeFields('SHAPE', {
      id: '_ref_clip',
      size: { width: w, height: h },
    }),
    shapeKind: 'RECTANGLE',
    cornerRadii: [tl, tr, br, bl],
  };
  const d = vectorNetworkToSvgPath(shapeNodeToVectorNetwork(syntheticShape));
  return `<path d="${escAttr(d)}"${attrStr}/>`;
}

function renderArtboardRefElement(
  ctx: SvgExportContext,
  node: ArtboardRefNode,
  overrideTransform?: Matrix2D
): string {
  const w = Math.max(0, node.size.width);
  const h = Math.max(0, node.size.height);
  if (w <= 0 || h <= 0) return '';

  const commonAttrs = buildCommonNodeAttrs(ctx, node, overrideTransform);
  const rawSource = ctx.nodes[node.sourceNodeId];
  const isInvalidSource =
    !rawSource || rawSource.type === 'DOCUMENT' || rawSource.type === 'PAGE';
  const isCycleOrDepthLimit =
    ctx.refDepth >= MAX_ARTBOARD_REF_DEPTH ||
    ctx.activeRefStack.has(node.id) ||
    ctx.activeRefStack.has(node.sourceNodeId);

  if (isInvalidSource) {
    const attrs = [...commonAttrs, 'data-artboard-ref-error="missing"'];
    return `<g ${attrs.join(' ')}/>`;
  }

  if (isCycleOrDepthLimit) {
    const attrs = [...commonAttrs, 'data-artboard-ref-error="cycle"'];
    return `<g ${attrs.join(' ')}/>`;
  }

  const fullDoc = toDocumentState(ctx.doc, ctx.nodes);
  const effectiveModeOverrides = resolveArtboardRefModeOverrides(fullDoc, node);
  const effectiveDoc = createModeOverriddenDocView(
    fullDoc,
    node.sourceNodeId,
    effectiveModeOverrides
  );
  const effectiveSource = effectiveDoc.nodes[node.sourceNodeId];
  if (!effectiveSource) {
    const attrs = [...commonAttrs, 'data-artboard-ref-error="missing"'];
    return `<g ${attrs.join(' ')}/>`;
  }

  const parts: string[] = [];

  // Background fills of the ARTBOARD_REF container
  const visibleFills = node.fills.filter((f) => f.visible && f.opacity > 0);
  for (const fill of visibleFills) {
    parts.push(
      buildRoundedRectSvgElement(w, h, node.cornerRadii, buildFillAttrs(ctx, fill))
    );
  }

  const hasRoundedClip = Boolean(
    node.cornerRadii && node.cornerRadii.some((r) => r > 0)
  );
  const shouldClip = node.clipContent !== false || hasRoundedClip;
  let clipId: string | null = null;
  if (shouldClip) {
    clipId = nextDefId(ctx, 'clip');
    ctx.defs.push(
      `<clipPath id="${clipId}">${buildRoundedRectSvgElement(w, h, node.cornerRadii, [])}</clipPath>`
    );
  }

  const sourceLocalBounds = computeSourceLocalBounds(
    effectiveDoc,
    effectiveSource
  );
  const fit = computeArtboardRefScaleTransform(
    w,
    h,
    sourceLocalBounds,
    node.scaleMode
  );

  // Isolate SVG <defs> IDs per ARTBOARD_REF instance via a unique namespace prefix
  const refPrefix = `${nextDefId(ctx, 'ref')}_`;
  const nextRefStack = new Set(ctx.activeRefStack);
  nextRefStack.add(node.id);
  nextRefStack.add(node.sourceNodeId);

  const nestedCtx: SvgExportContext = {
    ...ctx,
    doc: effectiveDoc,
    nodes: effectiveDoc.nodes,
    defPrefix: refPrefix,
    geoScope: `${ctx.geoScope ?? ''}${node.id}::`,
    activeRefStack: nextRefStack,
    refDepth: ctx.refDepth + 1,
  };

  const sourceSvg = renderNodeToSvg(
    nestedCtx,
    effectiveSource,
    [1, 0, 0, 1, 0, 0]
  );
  ctx.defCounter = nestedCtx.defCounter;

  if (sourceSvg) {
    const fitTransform = `translate(${fmt(fit.offsetX)}, ${fmt(fit.offsetY)}) scale(${fmt(fit.scaleX)}, ${fmt(fit.scaleY)})`;
    const innerGroup = `<g transform="${fitTransform}">${sourceSvg}</g>`;
    if (clipId) {
      parts.push(`<g clip-path="url(#${clipId})">${innerGroup}</g>`);
    } else {
      parts.push(innerGroup);
    }
  }

  // Strokes of the ARTBOARD_REF container on top
  const visibleStrokes = node.strokes.filter(
    (s) =>
      s.visible &&
      s.weight > 0 &&
      s.paints.some((p) => p.visible && p.opacity > 0)
  );
  for (const stroke of visibleStrokes) {
    parts.push(
      buildRoundedRectSvgElement(w, h, node.cornerRadii, [
        'fill="none"',
        ...buildStrokeAttrs(ctx, stroke),
      ])
    );
  }

  const attrStr = commonAttrs.length > 0 ? ` ${commonAttrs.join(' ')}` : '';
  return `<g${attrStr}>${parts.join('')}</g>`;
}

function renderNodeToSvg(
  ctx: SvgExportContext,
  node: SceneNode,
  overrideTransform?: Matrix2D
): string {
  if (!node.visible || node.opacity <= 0) return '';

  switch (node.type) {
    case 'SHAPE':
    case 'VECTOR_PATH':
      return renderShapeOrPathElement(ctx, node, overrideTransform);

    case 'TEXT':
      return renderTextElement(ctx, node, overrideTransform);

    case 'PROCEDURAL':
    case 'NODE_GRAPH': {
      const cached = ctx.cache && 'assets' in ctx.doc
        ? ctx.cache.get(node.id, computeNodeSourceHash(ctx.doc, node))
        : undefined;
      const generated: SceneNode[] = Array.isArray(cached) ? cached
        : node.type === 'PROCEDURAL' ? evaluateProceduralNode(node) : [];
      const children = new Set(generated.flatMap((item) => item.childIds));
      const roots = generated.filter((item) => !children.has(item.id));
      const nodes = { ...ctx.nodes };
      for (const item of generated) nodes[item.id] = item;
      const attrs = buildCommonNodeAttrs(ctx, node, overrideTransform);
      const nested = { ...ctx, nodes };
      const content = renderChildrenWithMasks(nested, roots.map((item) => item.id));
      ctx.defCounter = nested.defCounter;
      return `<g ${attrs.join(' ')}>${content.join('')}</g>`;
    }

    case 'IMAGE': {
      const commonAttrs = buildCommonNodeAttrs(ctx, node, overrideTransform);
      const w = Math.max(0, node.size.width);
      const h = Math.max(0, node.size.height);
      let href = '';
      const bytes = ctx.assets?.[node.assetId];
      if (bytes && bytes.byteLength > 0) {
        const mime = 'assets' in ctx.doc ? ctx.doc.assets[node.assetId]?.mimeType : undefined;
        href = `data:${mime ?? 'image/png'};base64,${uint8ArrayToBase64(bytes)}`;
      } else {
        const storedHref = node.pluginData?.['@vector/io']?.sourceHref;
        if (typeof storedHref === 'string') {
          href = storedHref;
        }
      }
      const hrefAttr = href ? ` href="${escAttr(href)}"` : '';
      return `<image ${commonAttrs.join(' ')} width="${fmt(w)}" height="${fmt(h)}"${hrefAttr}/>`;
    }

    case 'ARTBOARD_REF':
      return renderArtboardRefElement(ctx, node, overrideTransform);

    case 'BOOLEAN_OP': {
      const boolKey = scopedBooleanKey(ctx.geoScope, node.id);
      if (ctx.resolvedBooleans.has(boolKey)) {
        const resolved = ctx.resolvedBooleans.get(boolKey);
        if (!resolved || resolved.segments.length === 0) {
          return '';
        }
        return renderResolvedBooleanOp(ctx, node, resolved, overrideTransform);
      }
      const commonAttrs = buildCommonNodeAttrs(ctx, node, overrideTransform);
      commonAttrs.push(
        `data-vector-type="boolean-op"`,
        `data-boolean-op="${escAttr(node.booleanOperation)}"`
      );
      const parts = renderChildrenWithMasks(ctx, node.childIds);
      const attrStr = commonAttrs.length > 0 ? ` ${commonAttrs.join(' ')}` : '';
      return `<g${attrStr}>${parts.join('')}</g>`;
    }

    case 'FRAME':
    case 'COMPONENT':
    case 'COMPONENT_SET':
    case 'GROUP':
    case 'INSTANCE':
    case 'SECTION': {
      const commonAttrs = buildCommonNodeAttrs(ctx, node, overrideTransform);

      if (node.type === 'COMPONENT') {
        commonAttrs.push('data-vector-type="component"');
        if (node.componentKey) {
          commonAttrs.push(`data-component-key="${escAttr(node.componentKey)}"`);
        }
      } else if (node.type === 'COMPONENT_SET') {
        commonAttrs.push('data-vector-type="component-set"');
        if (node.componentKey) {
          commonAttrs.push(`data-component-key="${escAttr(node.componentKey)}"`);
        }
      } else if (node.type === 'INSTANCE') {
        commonAttrs.push('data-vector-type="instance"');
        if (node.componentId) {
          commonAttrs.push(`data-component-id="${escAttr(node.componentId)}"`);
        }
      }

      const hasFrameClip =
        (node.type === 'FRAME' ||
          node.type === 'COMPONENT' ||
          node.type === 'COMPONENT_SET') &&
        Boolean((node as FrameNode).clipContent);

      if (hasFrameClip) {
        const clipId = nextDefId(ctx, 'clip');
        ctx.defs.push(
          `<clipPath id="${clipId}"><rect x="0" y="0" width="${fmt(Math.max(0, node.size.width))}" height="${fmt(Math.max(0, node.size.height))}"/></clipPath>`
        );
        commonAttrs.push(`clip-path="url(#${clipId})"`);
      }

      const parts: string[] = [];
      let hasBackgroundRect = false;

      // Frame/Component/Instance background fill/stroke if visible
      if (
        (node.type === 'FRAME' ||
          node.type === 'COMPONENT' ||
          node.type === 'COMPONENT_SET' ||
          node.type === 'INSTANCE') &&
        (node.fills.some((f) => f.visible && f.opacity > 0) ||
          node.strokes.some((s) => s.visible && s.weight > 0))
      ) {
        hasBackgroundRect = true;
        const w = Math.max(0, node.size.width);
        const h = Math.max(0, node.size.height);
        const bgAttrs = [
          ...buildFillAttrs(ctx, node.fills.find((f) => f.visible)),
          ...buildStrokeAttrs(ctx, node.strokes.find((s) => s.visible)),
        ];
        parts.push(`<rect width="${fmt(w)}" height="${fmt(h)}" ${bgAttrs.join(' ')}/>`);
      }

      let effectiveChildIds = node.childIds;
      if (
        node.type === 'INSTANCE' &&
        effectiveChildIds.length === 0 &&
        (node as InstanceNode).componentId
      ) {
        const comp = ctx.nodes[(node as InstanceNode).componentId];
        if (comp && comp.childIds.length > 0) {
          effectiveChildIds = comp.childIds;
        }
      }

      const siblings = effectiveChildIds
        .map((cid) => ctx.nodes[cid])
        .filter((n): n is SceneNode => Boolean(n));
      const maskGroups = partitionMaskGroups(siblings);

      if (
        !hasFrameClip &&
        !hasBackgroundRect &&
        maskGroups.length === 1 &&
        maskGroups[0]!.maskNode !== null
      ) {
        const singleGroup = maskGroups[0]!;
        const maskSvgInner = renderNodeToSvg(ctx, singleGroup.maskNode!);
        const maskedChildrenSvg = singleGroup.nodes
          .map((child) => renderNodeToSvg(ctx, child))
          .filter((s) => s.length > 0);

        if (maskSvgInner && maskedChildrenSvg.length > 0) {
          if (singleGroup.maskType === 'OUTLINE') {
            const clipId = nextDefId(ctx, 'clip');
            ctx.defs.push(`<clipPath id="${clipId}">${maskSvgInner}</clipPath>`);
            commonAttrs.push(`clip-path="url(#${clipId})"`);
          } else {
            const maskId = nextDefId(ctx, 'mask');
            const svgMaskType =
              singleGroup.maskType === 'LUMINANCE' ? 'luminance' : 'alpha';
            const mb = getMaskBoundsInParent(ctx, singleGroup.maskNode!);
            const boundsAttrs =
              mb.width > 0 && mb.height > 0
                ? ` maskUnits="userSpaceOnUse" x="${fmt(mb.x)}" y="${fmt(mb.y)}" width="${fmt(mb.width)}" height="${fmt(mb.height)}"`
                : '';
            ctx.defs.push(
              `<mask id="${maskId}" mask-type="${svgMaskType}" style="mask-type:${svgMaskType}"${boundsAttrs}>${maskSvgInner}</mask>`
            );
            commonAttrs.push(`mask="url(#${maskId})"`);
          }
          parts.push(...maskedChildrenSvg);
        }
      } else {
        parts.push(...renderChildrenWithMasks(ctx, effectiveChildIds));
      }

      const attrStr = commonAttrs.length > 0 ? ` ${commonAttrs.join(' ')}` : '';
      return `<g${attrStr}>${parts.join('')}</g>`;
    }

    default:
      return '';
  }
}

function buildBackgroundRect(
  ctx: SvgExportContext,
  viewBox: Rect,
  fills: Paint[],
  fallbackColor?: ColorRGBA
): string {
  const visibleFill = fills.find((f) => f.visible && f.opacity > 0);
  if (visibleFill) {
    const attrs = buildFillAttrs(ctx, visibleFill);
    return `<rect x="${fmt(viewBox.x)}" y="${fmt(viewBox.y)}" width="${fmt(viewBox.width)}" height="${fmt(viewBox.height)}" ${attrs.join(' ')}/>`;
  }
  if (fallbackColor && fallbackColor.a > 0) {
    const hex = rgbaToHex(fallbackColor, false);
    const opAttr =
      fallbackColor.a < 0.9999 ? ` fill-opacity="${fmt(fallbackColor.a)}"` : '';
    return `<rect x="${fmt(viewBox.x)}" y="${fmt(viewBox.y)}" width="${fmt(viewBox.width)}" height="${fmt(viewBox.height)}" fill="${hex}"${opAttr}/>`;
  }
  return '';
}

function collectExportTargetRootIds(
  doc: DocumentLike,
  nodeIds?: NodeId[],
  pageId?: NodeId
): NodeId[] {
  const nodes = doc.nodes ?? {};
  if (nodeIds && nodeIds.length > 0) {
    return nodeIds.filter((id) => Boolean(nodes[id]));
  }
  const pid = pageId ?? doc.activePageId;
  const page = nodes[pid];
  if (page && page.type === 'PAGE') {
    return [...page.childIds];
  }
  return [];
}

function collectCompatibilityWarningsForRoots(
  nodes: Record<NodeId, SceneNode>,
  rootIds: NodeId[]
): string[] {
  const warnings = new Set<string>();
  const visited = new Set<NodeId>();

  const visit = (
    id: NodeId,
    activeRefStack: Set<NodeId>,
    refDepth: number
  ): void => {
    if (refDepth === 0 && visited.has(id)) return;

    const node = nodes[id];
    if (!node || !node.visible || node.opacity <= 0) return;
    if (refDepth === 0) visited.add(id);

    for (const w of getExportCompatibilityWarnings(node, 'SVG')) {
      warnings.add(w);
    }

    if (node.type === 'ARTBOARD_REF') {
      const sourceNode = nodes[node.sourceNodeId];
      if (
        sourceNode &&
        sourceNode.type !== 'DOCUMENT' &&
        sourceNode.type !== 'PAGE' &&
        refDepth < MAX_ARTBOARD_REF_DEPTH &&
        !activeRefStack.has(node.id) &&
        !activeRefStack.has(node.sourceNodeId)
      ) {
        const nextStack = new Set(activeRefStack);
        nextStack.add(node.id);
        nextStack.add(node.sourceNodeId);
        visit(node.sourceNodeId, nextStack, refDepth + 1);
      }
      return;
    }

    for (const cid of node.childIds) {
      visit(cid, activeRefStack, refDepth);
    }
    if (
      node.type === 'INSTANCE' &&
      node.childIds.length === 0 &&
      node.componentId &&
      nodes[node.componentId]
    ) {
      visit(node.componentId, activeRefStack, refDepth);
    }
  };

  const emptyStack = new Set<NodeId>();
  for (const rid of rootIds) {
    visit(rid, emptyStack, 0);
  }

  return Array.from(warnings);
}

async function preResolveAsyncGeometry(
  doc: DocumentLike,
  nodes: Record<NodeId, SceneNode>,
  rootIds: NodeId[],
  cache?: TransientRenderCache<unknown>
): Promise<{
  resolvedBooleans: Map<NodeId, VectorNetwork | null>;
  resolvedStrokeOutlines: Map<string, VectorNetwork>;
}> {
  const resolvedBooleans = new Map<NodeId, VectorNetwork | null>();
  const resolvedStrokeOutlines = new Map<string, VectorNetwork>();

  const visitScope = async (
    scopeDoc: DocumentState,
    scopeIds: NodeId[],
    scopePrefix: string,
    activeRefStack: Set<NodeId>,
    refDepth: number
  ): Promise<void> => {
    const scopeNodes = scopeDoc.nodes;
    const docLike = { nodes: scopeNodes };
    const visitedInScope = new Set<NodeId>();
    const queue: NodeId[] = [...scopeIds];

    while (queue.length > 0) {
      const id = queue.shift()!;
      if (visitedInScope.has(id)) continue;
      visitedInScope.add(id);

      const node = scopeNodes[id];
      if (!node || !node.visible || node.opacity <= 0) continue;

      if (node.type === 'ARTBOARD_REF') {
        const sourceNode = scopeNodes[node.sourceNodeId];
        if (
          !sourceNode ||
          sourceNode.type === 'DOCUMENT' ||
          sourceNode.type === 'PAGE' ||
          refDepth >= MAX_ARTBOARD_REF_DEPTH ||
          activeRefStack.has(node.id) ||
          activeRefStack.has(node.sourceNodeId)
        ) {
          continue;
        }

        const effectiveModeOverrides = resolveArtboardRefModeOverrides(
          scopeDoc,
          node
        );
        const effectiveDoc = createModeOverriddenDocView(
          scopeDoc,
          node.sourceNodeId,
          effectiveModeOverrides
        );
        const nextRefStack = new Set(activeRefStack);
        nextRefStack.add(node.id);
        nextRefStack.add(node.sourceNodeId);

        await visitScope(
          effectiveDoc,
          [node.sourceNodeId],
          `${scopePrefix}${node.id}::`,
          nextRefStack,
          refDepth + 1
        );
        continue;
      }

      if (node.type === 'BOOLEAN_OP') {
        const boolNet = await evaluateBooleanNode(docLike, node.id, cache);
        resolvedBooleans.set(scopedBooleanKey(scopePrefix, node.id), boolNet);
        if (boolNet && boolNet.segments.length > 0) {
          const hasOwnFill = node.fills.some((f) => f.visible && f.opacity > 0);
          const hasOwnStroke = node.strokes.some(
            (s) =>
              s.visible &&
              s.weight > 0 &&
              s.paints.some((p) => p.visible && p.opacity > 0)
          );
          const inherited =
            !hasOwnFill && !hasOwnStroke
              ? findFirstStyledOperand(scopeNodes, node)
              : null;
          const effectiveStrokes =
            hasOwnFill || hasOwnStroke ? node.strokes : inherited?.strokes ?? [];
          for (const stroke of effectiveStrokes) {
            if (
              stroke.visible &&
              stroke.weight > 0 &&
              stroke.widthProfile &&
              stroke.widthProfile.length > 0
            ) {
              const outlined = await outlineStrokeToVectorNetwork(
                boolNet,
                stroke.weight,
                stroke.cap,
                stroke.join,
                stroke.miterLimit,
                stroke.widthProfile
              );
              resolvedStrokeOutlines.set(
                strokeOutlineKey(node.id, stroke.id, scopePrefix),
                outlined
              );
            }
          }
        }
        continue;
      }

      if (node.type === 'SHAPE' || node.type === 'VECTOR_PATH') {
        const varStrokes = node.strokes.filter(
          (s) =>
            s.visible &&
            s.weight > 0 &&
            s.widthProfile &&
            s.widthProfile.length > 0 &&
            s.paints.some((p) => p.visible && p.opacity > 0)
        );
        if (varStrokes.length > 0) {
          const baseNet = getEffectiveVectorNetwork(node);
          for (const stroke of varStrokes) {
            const outlined = await outlineStrokeToVectorNetwork(
              baseNet,
              stroke.weight,
              stroke.cap,
              stroke.join,
              stroke.miterLimit,
              stroke.widthProfile
            );
            resolvedStrokeOutlines.set(
              strokeOutlineKey(node.id, stroke.id, scopePrefix),
              outlined
            );
          }
        }
      }

      if (node.type === 'TEXT' && node.pathBind?.pathNodeId) {
        const pathTarget = scopeNodes[node.pathBind.pathNodeId];
        if (pathTarget && !visitedInScope.has(pathTarget.id)) {
          queue.push(pathTarget.id);
        }
      }

      for (const cid of node.childIds) {
        queue.push(cid);
      }
      if (
        node.type === 'INSTANCE' &&
        node.childIds.length === 0 &&
        node.componentId &&
        scopeNodes[node.componentId]
      ) {
        queue.push(node.componentId);
      }
    }
  };

  await visitScope(
    toDocumentState(doc, nodes),
    rootIds,
    '',
    new Set<NodeId>(),
    0
  );

  return { resolvedBooleans, resolvedStrokeOutlines };
}

function renderDocumentToSvgInternal(
  doc: DocumentLike,
  nodeIds: NodeId[] | undefined,
  options: SvgExportOptions,
  resolvedBooleans: Map<NodeId, VectorNetwork | null>,
  resolvedStrokeOutlines: Map<string, VectorNetwork>
): SvgExportResult {
  const nodes = doc.nodes ?? {};
  const ctx: SvgExportContext = {
    nodes,
    doc,
    cache: options.cache,
    defs: [],
    defCounter: 0,
    usedElementIds: new Set<string>(),
    activeRefStack: new Set<NodeId>(),
    refDepth: 0,
    fontRegistry: options.fontRegistry ?? defaultFontRegistry,
    outlineText: options.outlineText ?? false,
    assets: options.assets,
    resolvedBooleans,
    resolvedStrokeOutlines,
  };

  const docLike = { nodes };
  let viewBox: Rect = { x: 0, y: 0, width: 800, height: 600 };
  const bodyParts: string[] = [];

  if (nodeIds && nodeIds.length === 1) {
    const target = nodes[nodeIds[0]!];
    if (target && target.type === 'FRAME' && target.isArtboard) {
      viewBox = {
        x: 0,
        y: 0,
        width: Math.max(1, target.size.width),
        height: Math.max(1, target.size.height),
      };
      if (options.includeBackground || target.fills.some((f) => f.visible)) {
        const bg = buildBackgroundRect(ctx, viewBox, target.fills);
        if (bg) bodyParts.push(bg);
      }
      bodyParts.push(...renderChildrenWithMasks(ctx, target.childIds));
    } else if (target && target.type === 'PAGE') {
      const childRects = target.childIds
        .map((cid) => computeNodeWorldBounds(docLike, cid))
        .filter((r) => r.width > 0 || r.height > 0);
      viewBox = unionRects(childRects) ?? { x: 0, y: 0, width: 800, height: 600 };
      if (options.includeBackground) {
        const bg = buildBackgroundRect(ctx, viewBox, [], target.background);
        if (bg) bodyParts.push(bg);
      }
      bodyParts.push(...renderChildrenWithMasks(ctx, target.childIds));
    } else if (target) {
      const wb = computeNodeWorldBounds(docLike, target.id);
      viewBox = {
        x: wb.x,
        y: wb.y,
        width: Math.max(1, wb.width),
        height: Math.max(1, wb.height),
      };
      const worldMat = getNodeWorldMatrix(docLike, target.id);
      const svg = renderNodeToSvg(ctx, target, worldMat);
      if (svg) bodyParts.push(svg);
    }
  } else if (nodeIds && nodeIds.length > 1) {
    const rects = nodeIds
      .filter((id) => Boolean(nodes[id]))
      .map((id) => computeNodeWorldBounds(docLike, id));
    viewBox = unionRects(rects) ?? { x: 0, y: 0, width: 800, height: 600 };
    for (const id of nodeIds) {
      const n = nodes[id];
      if (!n) continue;
      const worldMat = getNodeWorldMatrix(docLike, id);
      const svg = renderNodeToSvg(ctx, n, worldMat);
      if (svg) bodyParts.push(svg);
    }
  } else {
    const pageId = options.pageId ?? doc.activePageId;
    const page = nodes[pageId];
    if (page && page.type === 'PAGE') {
      const visibleTopChildren = page.childIds
        .map((cid) => nodes[cid])
        .filter((n): n is SceneNode => Boolean(n && n.visible));

      if (
        visibleTopChildren.length === 1 &&
        visibleTopChildren[0]!.type === 'FRAME' &&
        visibleTopChildren[0]!.isArtboard
      ) {
        const artboard = visibleTopChildren[0]!;
        viewBox = {
          x: 0,
          y: 0,
          width: Math.max(1, artboard.size.width),
          height: Math.max(1, artboard.size.height),
        };
        if (options.includeBackground || artboard.fills.some((f) => f.visible)) {
          const bg = buildBackgroundRect(
            ctx,
            viewBox,
            artboard.fills,
            options.includeBackground ? page.background : undefined
          );
          if (bg) bodyParts.push(bg);
        }
        bodyParts.push(...renderChildrenWithMasks(ctx, artboard.childIds));
      } else {
        const childRects = visibleTopChildren.map((n) =>
          computeNodeWorldBounds(docLike, n.id)
        );
        viewBox = unionRects(childRects) ?? {
          x: 0,
          y: 0,
          width: 800,
          height: 600,
        };
        if (options.includeBackground) {
          const bg = buildBackgroundRect(ctx, viewBox, [], page.background);
          if (bg) bodyParts.push(bg);
        }
        bodyParts.push(...renderChildrenWithMasks(ctx, page.childIds));
      }
    }
  }

  const defsXml = ctx.defs.length > 0 ? `<defs>${ctx.defs.join('')}</defs>` : '';
  const rawSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${fmt(viewBox.width)}" height="${fmt(viewBox.height)}" viewBox="${fmt(viewBox.x)} ${fmt(viewBox.y)} ${fmt(viewBox.width)} ${fmt(viewBox.height)}">${defsXml}${bodyParts.join('')}</svg>`;

  const rootIds = collectExportTargetRootIds(doc, nodeIds, options.pageId);
  const warnings = collectCompatibilityWarningsForRoots(nodes, rootIds);
  if (options.warningsOut && warnings.length > 0) {
    options.warningsOut.push(...warnings);
  }
  if (options.onWarnings && warnings.length > 0) {
    options.onWarnings(warnings);
  }

  if (options.optimize) {
    const result = svgoOptimize(rawSvg, {
      multipass: false,
      plugins: [
        {
          name: 'preset-default',
          params: {
            overrides: {
              cleanupIds: false,
              removeUselessDefs: false,
              removeHiddenElems: false,
            },
          },
        },
      ],
    });
    return { svg: result.data, warnings };
  }

  return { svg: rawSvg, warnings };
}

export function exportNodesToSvgWithReport(
  doc: DocumentLike,
  nodeIds?: NodeId[],
  options: SvgExportOptions = {}
): SvgExportResult {
  return renderDocumentToSvgInternal(
    doc,
    nodeIds,
    options,
    new Map(),
    new Map()
  );
}

export function exportNodesToSvg(
  doc: DocumentLike,
  nodeIds?: NodeId[],
  options: SvgExportOptions = {}
): string {
  return exportNodesToSvgWithReport(doc, nodeIds, options).svg;
}

export async function exportNodesToSvgWithReportAsync(
  doc: DocumentLike,
  nodeIds?: NodeId[],
  options: SvgExportOptions = {}
): Promise<SvgExportResult> {
  if ('assets' in doc) {
    const cache = await prepareExportCache(doc, options.pageId ?? doc.activePageId, options.cache);
    options = { ...options, cache };
  }
  const nodes = doc.nodes ?? {};
  const rootIds = collectExportTargetRootIds(doc, nodeIds, options.pageId);
  const { resolvedBooleans, resolvedStrokeOutlines } =
    await preResolveAsyncGeometry(doc, nodes, rootIds, options.cache);

  return renderDocumentToSvgInternal(
    doc,
    nodeIds,
    options,
    resolvedBooleans,
    resolvedStrokeOutlines
  );
}

export async function exportNodesToSvgAsync(
  doc: DocumentLike,
  nodeIds?: NodeId[],
  options: SvgExportOptions = {}
): Promise<string> {
  const res = await exportNodesToSvgWithReportAsync(doc, nodeIds, options);
  return res.svg;
}
