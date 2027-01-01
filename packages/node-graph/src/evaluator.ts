import {
  cloneDocument,
  createBaseNodeFields,
  createNodeId,
  VisualNodeGraphSchema,
  type BlendMode,
  type ColorRGBA,
  type DocOp,
  type DocumentState,
  type GeneratorType,
  type GroupNode,
  type Matrix2D,
  type NodeId,
  type Paint,
  type Point,
  type PrintTextureKind,
  type PrintTextureLayer,
  type SceneNode,
  type ShapeKind,
  type ShapeNode,
  type Stroke,
  type VectorNetwork,
  type VectorPathNode,
  type VisualNodeGraph,
  type VisualNodeGraphNode,
  type WarpModifier,
} from '@vector/core-doc';
import {
  clamp01,
  createDefaultPrintTextureLayer,
  interpolateColors,
  parseColor,
  type InterpolationSpace,
} from '@vector/effects';
import {
  applyWarpModifier,
  booleanOperateNetworks,
  composeMatrix,
  distributeAlongPath,
  getVectorNetworkBounds,
  multiplyMatrices,
  offsetVectorNetwork,
  shapeNodeToVectorNetwork,
  transformVectorNetwork,
} from '@vector/geometry';
import {
  buildShapeNode,
  buildVectorPathNode,
  catmullRomToVectorNetwork,
  createSeededNoise2D,
  createSeededPerlin2D,
  curl2D,
  evaluateFlowField,
  evaluateGenerator,
  fbm2D,
  hashSeed,
  makeLinearGradientFill,
  makeSolidFill,
  makeStroke,
  mulberry32,
  polylineToVectorNetwork,
} from '@vector/procedural';
import { NODE_CATALOG } from './catalog.js';
import { compileNodeGraph } from './compiler.js';
import type {
  ConvertNodeGraphOptions,
  DocumentContextLike,
  EvaluateNodeGraphOptions,
  EvaluateNodeGraphResult,
  FieldValue,
  ImageValue,
  NodeMemoCache,
  NumberCurveValue,
  PathValue,
  StyleValue,
} from './types.js';

const DEFAULT_MEMO_MAX_ENTRIES = 4096;

class LruNodeMemoCache implements NodeMemoCache {
  private readonly maxEntries: number;
  private readonly entries = new Map<string, Record<string, unknown>>();

  constructor(maxEntries = DEFAULT_MEMO_MAX_ENTRIES) {
    this.maxEntries = Math.max(16, Math.floor(maxEntries));
  }

  get(key: string): Record<string, unknown> | undefined {
    const val = this.entries.get(key);
    if (!val) return undefined;
    // Refresh LRU order
    this.entries.delete(key);
    this.entries.set(key, val);
    return val;
  }

  set(key: string, outputs: Record<string, unknown>): void {
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) {
        this.entries.delete(oldest);
      }
    }
    this.entries.set(key, outputs);
  }

  clear(): void {
    this.entries.clear();
  }

  size(): number {
    return this.entries.size;
  }
}

const defaultNodeMemoCache = new LruNodeMemoCache(DEFAULT_MEMO_MAX_ENTRIES);

export function createNodeMemoCache(
  maxEntries = DEFAULT_MEMO_MAX_ENTRIES
): NodeMemoCache {
  return new LruNodeMemoCache(maxEntries);
}

export function clearDefaultNodeMemoCache(): void {
  defaultNodeMemoCache.clear();
}

function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return String(value);
  if (typeof value === 'function') return '[Function]';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (value instanceof Uint8Array || value instanceof Uint8ClampedArray) {
    return `Uint8Array(${value.byteLength})`;
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b)
  );
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
    .join(',')}}`;
}

function fnv1aHash(str: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function estimateNodesBytes(nodes: readonly SceneNode[]): number {
  let bytes = 256;
  for (const n of nodes) {
    if (n.type === 'VECTOR_PATH') {
      bytes += 256 + n.network.vertices.length * 48 + n.network.segments.length * 64;
    } else {
      bytes += 320;
    }
  }
  return bytes;
}

export function computeNodeGraphSourceHash(
  graph: VisualNodeGraph,
  exposedParams: Record<string, unknown> = {},
  seed = 1337,
  width = 480,
  height = 480,
  timeIndex = 0
): string {
  return `ng:${seed}:${width}x${height}:${timeIndex}:${fnv1aHash(
    stableStringify(graph)
  )}:${fnv1aHash(stableStringify(exposedParams))}`;
}

function asNumber(val: unknown, fallback = 0): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim().length > 0) {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  if (typeof val === 'boolean') return val ? 1 : 0;
  return fallback;
}

function asBool(val: unknown, fallback = false): boolean {
  if (typeof val === 'boolean') return val;
  if (val === 'true' || val === 1) return true;
  if (val === 'false' || val === 0) return false;
  return fallback;
}

function asString(val: unknown, fallback = ''): string {
  return typeof val === 'string' ? val : fallback;
}

function asVec2(val: unknown, fallback: Point = { x: 0, y: 0 }): Point {
  if (val && typeof val === 'object') {
    const obj = val as Partial<Point>;
    if (typeof obj.x === 'number' && typeof obj.y === 'number') {
      return {
        x: Number.isFinite(obj.x) ? obj.x : fallback.x,
        y: Number.isFinite(obj.y) ? obj.y : fallback.y,
      };
    }
  }
  if (Array.isArray(val) && val.length >= 2) {
    return {
      x: asNumber(val[0], fallback.x),
      y: asNumber(val[1], fallback.y),
    };
  }
  return fallback;
}

function asColor(
  val: unknown,
  fallback: ColorRGBA = { r: 0.2, g: 0.45, b: 0.95, a: 1 }
): ColorRGBA {
  if (typeof val === 'string') {
    const parsed = parseColor(val);
    if (parsed) return parsed;
  }
  if (val && typeof val === 'object') {
    const obj = val as Partial<ColorRGBA>;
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

function isPathValue(val: unknown): val is PathValue {
  return (
    Boolean(val) &&
    typeof val === 'object' &&
    'network' in (val as Record<string, unknown>) &&
    Array.isArray((val as PathValue).network?.vertices)
  );
}

function isSceneNode(val: unknown): val is SceneNode {
  return (
    Boolean(val) &&
    typeof val === 'object' &&
    typeof (val as SceneNode).id === 'string' &&
    typeof (val as SceneNode).type === 'string'
  );
}

function sceneNodeToPathValue(node: SceneNode): PathValue | null {
  if (node.type === 'VECTOR_PATH') {
    return {
      network: cloneDocument(node.network),
      transform: [...node.transform],
      fillRule: node.fillRule,
      fills: cloneDocument(node.fills),
      strokes: cloneDocument(node.strokes),
      opacity: node.opacity,
      blendMode: node.blendMode,
      name: node.name,
    };
  }
  if (node.type === 'SHAPE') {
    return {
      network: shapeNodeToVectorNetwork(node),
      transform: [...node.transform],
      fillRule: 'nonzero',
      fills: cloneDocument(node.fills),
      strokes: cloneDocument(node.strokes),
      opacity: node.opacity,
      blendMode: node.blendMode,
      name: node.name,
    };
  }
  return null;
}

function pathValueToSceneNode(pv: PathValue, idSuffix = 'path'): VectorPathNode {
  const normalized = buildVectorPathNode({
    id: `ng_${idSuffix}`,
    name: pv.name ?? 'Path',
    network: cloneDocument(pv.network),
    fillRule: pv.fillRule ?? 'nonzero',
    fills: pv.fills ? cloneDocument(pv.fills) : [],
    strokes: pv.strokes ? cloneDocument(pv.strokes) : [],
    opacity: pv.opacity ?? 1,
    blendMode: pv.blendMode ?? 'NORMAL',
    transform: pv.transform ? ([...pv.transform] as Matrix2D) : undefined,
    normalizeToBounds: !pv.transform,
  });
  return normalized;
}

function toShapeList(val: unknown): SceneNode[] {
  if (Array.isArray(val)) {
    const out: SceneNode[] = [];
    for (let i = 0; i < val.length; i += 1) {
      const item = val[i];
      if (isSceneNode(item)) {
        out.push(cloneDocument(item));
      } else if (isPathValue(item)) {
        out.push(pathValueToSceneNode(item, `item_${i}`));
      }
    }
    return out;
  }
  if (isPathValue(val)) {
    return [pathValueToSceneNode(val, 'single')];
  }
  if (isSceneNode(val)) {
    return [cloneDocument(val)];
  }
  return [];
}

function toPathList(val: unknown): PathValue[] {
  if (isPathValue(val)) return [val];
  if (isSceneNode(val)) {
    const pv = sceneNodeToPathValue(val);
    return pv ? [pv] : [];
  }
  if (Array.isArray(val)) {
    const out: PathValue[] = [];
    for (const item of val) {
      if (isPathValue(item)) {
        out.push(item);
      } else if (isSceneNode(item)) {
        const pv = sceneNodeToPathValue(item);
        if (pv) out.push(pv);
      }
    }
    return out;
  }
  return [];
}

function sampleCurve(curve: NumberCurveValue, t: number): number {
  const u = clamp01(t);
  const pts = [...(curve.points ?? [])].sort((a, b) => a.x - b.x);
  if (pts.length === 0) return u;
  if (pts.length === 1) return clamp01(pts[0]!.y);
  if (u <= pts[0]!.x) return clamp01(pts[0]!.y);
  if (u >= pts[pts.length - 1]!.x) return clamp01(pts[pts.length - 1]!.y);

  for (let i = 0; i < pts.length - 1; i += 1) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    if (u >= a.x && u <= b.x) {
      const span = b.x - a.x;
      const localT = span > 1e-8 ? (u - a.x) / span : 0;
      const eased =
        curve.mode === 'SMOOTH'
          ? localT * localT * (3 - 2 * localT)
          : localT;
      return clamp01(a.y + (b.y - a.y) * eased);
    }
  }
  return u;
}

function makeFieldValue(
  kind: 'SIMPLEX' | 'PERLIN' | 'CURL',
  seed: number,
  scale: number,
  octaves: number
): FieldValue {
  const safeScale = Math.max(1e-5, scale);
  const safeOctaves = Math.max(1, Math.min(8, Math.round(octaves)));
  const noiseFn =
    kind === 'PERLIN' ? createSeededPerlin2D(seed) : createSeededNoise2D(seed);

  return {
    kind,
    seed,
    scale: safeScale,
    octaves: safeOctaves,
    sample: (x: number, y: number) => {
      const sx = x * safeScale;
      const sy = y * safeScale;
      const value = fbm2D(noiseFn, sx, sy, { octaves: safeOctaves });
      if (kind === 'CURL') {
        const c = curl2D(noiseFn, sx, sy);
        return { value, vx: c.x, vy: c.y };
      }
      const angle = (value + 1) * Math.PI;
      return { value, vx: Math.cos(angle), vy: Math.sin(angle) };
    },
  };
}

function collectDocNodes(
  doc: DocumentContextLike | undefined,
  targetNodeId: string
): SceneNode[] {
  if (!doc || !('nodes' in doc) || !doc.nodes || !targetNodeId) {
    return [];
  }
  const target = doc.nodes[targetNodeId];
  if (!target) return [];

  if (target.type === 'SHAPE' || target.type === 'VECTOR_PATH') {
    return [cloneDocument(target)];
  }
  if (target.childIds.length > 0) {
    const out: SceneNode[] = [];
    const stack = [...target.childIds].reverse();
    while (stack.length > 0) {
      const id = stack.pop()!;
      const n = doc.nodes[id];
      if (!n) continue;
      if (n.type === 'SHAPE' || n.type === 'VECTOR_PATH') {
        out.push(cloneDocument(n));
      } else if (n.childIds.length > 0) {
        for (let i = n.childIds.length - 1; i >= 0; i -= 1) {
          stack.push(n.childIds[i]!);
        }
      }
    }
    return out;
  }
  return [];
}

function resolveDocRefSignature(
  doc: DocumentContextLike | undefined,
  targetNodeId: string
): string {
  if (!doc || !('nodes' in doc) || !doc.nodes || !targetNodeId) {
    return 'none';
  }
  const n = doc.nodes[targetNodeId];
  return n ? fnv1aHash(stableStringify(n)) : 'missing';
}

function resolveEffectiveInputs(
  node: VisualNodeGraphNode,
  incomingValues: Record<string, unknown>,
  exposedParams: Record<string, unknown>
): Record<string, unknown> {
  const defaults = NODE_CATALOG[node.op]?.defaultInputs ?? {};
  const merged: Record<string, unknown> = {
    ...defaults,
    ...(node.inputs ?? {}),
  };

  if (node.exposed) {
    const paramName =
      typeof node.inputs?.name === 'string' && node.inputs.name.length > 0
        ? node.inputs.name
        : node.id;
    const override =
      paramName in exposedParams
        ? exposedParams[paramName]
        : node.id in exposedParams
          ? exposedParams[node.id]
          : undefined;
    if (override !== undefined) {
      if (node.op === 'Color') {
        merged.color = override;
      } else if (node.op === 'Vec2' && typeof override === 'object' && override !== null) {
        const v = asVec2(override);
        merged.x = v.x;
        merged.y = v.y;
      } else {
        merged.value = override;
      }
    }
  }

  for (const [port, val] of Object.entries(incomingValues)) {
    if (val !== undefined) {
      merged[port] = val;
    }
  }

  return merged;
}

async function evaluateNodeOp(
  node: VisualNodeGraphNode,
  inputs: Record<string, unknown>,
  ctx: {
    graph: VisualNodeGraph;
    exposedParams: Record<string, unknown>;
    seed: number;
    width: number;
    height: number;
    timeIndex: number;
    doc?: DocumentContextLike;
    memoCache: NodeMemoCache;
    subgraphDepth: number;
  }
): Promise<{
  outputs: Record<string, unknown>;
  subEvaluated: number;
  subCacheHits: number;
}> {
  let subEvaluated = 0;
  let subCacheHits = 0;

  switch (node.op) {
    // ==================== INPUTS ====================
    case 'Number': {
      return {
        outputs: { value: asNumber(inputs.value, 0) },
        subEvaluated,
        subCacheHits,
      };
    }

    case 'Vec2': {
      return {
        outputs: {
          vec: { x: asNumber(inputs.x, 0), y: asNumber(inputs.y, 0) },
        },
        subEvaluated,
        subCacheHits,
      };
    }

    case 'Color': {
      return {
        outputs: { color: asColor(inputs.color) },
        subEvaluated,
        subCacheHits,
      };
    }

    case 'Seed': {
      const useGraphSeed = asBool(inputs.useGraphSeed, true);
      const base = useGraphSeed ? ctx.seed : asNumber(inputs.value, ctx.seed);
      const offset = asNumber(inputs.offset, 0);
      return {
        outputs: { seed: Math.round(base + offset) },
        subEvaluated,
        subCacheHits,
      };
    }

    case 'CurveRamp': {
      const rawPoints = Array.isArray(inputs.points)
        ? (inputs.points as Point[]).map((p) => asVec2(p))
        : [
            { x: 0, y: 0 },
            { x: 0.5, y: 0.65 },
            { x: 1, y: 1 },
          ];
      const mode = inputs.mode === 'LINEAR' ? 'LINEAR' : 'SMOOTH';
      const curve: NumberCurveValue = { points: rawPoints, mode };
      const value = sampleCurve(curve, asNumber(inputs.t, 0.5));
      return {
        outputs: { curve, value },
        subEvaluated,
        subCacheHits,
      };
    }

    case 'ImageInput': {
      const w = Math.max(1, Math.round(asNumber(inputs.width, 64)));
      const h = Math.max(1, Math.round(asNumber(inputs.height, 64)));
      const assetId = asString(inputs.assetId, '');
      const rawData = inputs.data;
      const buf =
        rawData instanceof Uint8ClampedArray || rawData instanceof Uint8Array
          ? rawData
          : undefined;
      const customSampler =
        typeof inputs.sampler === 'function'
          ? (inputs.sampler as (u: number, v: number) => ColorRGBA)
          : undefined;

      const image: ImageValue = {
        width: w,
        height: h,
        ...(assetId ? { assetId } : {}),
        ...(buf ? { data: buf } : {}),
        sample: (u: number, v: number): ColorRGBA => {
          const cu = clamp01(u);
          const cv = clamp01(v);
          if (customSampler) return asColor(customSampler(cu, cv));
          if (buf && buf.length >= w * h * 4) {
            const px = Math.min(w - 1, Math.floor(cu * w));
            const py = Math.min(h - 1, Math.floor(cv * h));
            const idx = (py * w + px) * 4;
            return {
              r: (buf[idx] ?? 0) / 255,
              g: (buf[idx + 1] ?? 0) / 255,
              b: (buf[idx + 2] ?? 0) / 255,
              a: (buf[idx + 3] ?? 255) / 255,
            };
          }
          return {
            r: cu,
            g: cv,
            b: 0.5 * (1 - cu * cv),
            a: 1,
          };
        },
      };
      return { outputs: { image }, subEvaluated, subCacheHits };
    }

    case 'DocLayerRef': {
      const targetId = asString(inputs.targetNodeId, '');
      const nodes = collectDocNodes(ctx.doc, targetId);
      const firstPath =
        nodes.length > 0 ? sceneNodeToPathValue(nodes[0]!) : undefined;
      return {
        outputs: {
          shapes: nodes,
          ...(firstPath ? { path: firstPath } : {}),
        },
        subEvaluated,
        subCacheHits,
      };
    }

    case 'TimeIndex': {
      const val =
        ctx.timeIndex !== 0 ? ctx.timeIndex : asNumber(inputs.value, 0);
      return {
        outputs: { time: val },
        subEvaluated,
        subCacheHits,
      };
    }

    // ==================== MATH / LOGIC ====================
    case 'MathOp': {
      const op = asString(inputs.operator, 'ADD').toUpperCase();
      const a = asNumber(inputs.a, 0);
      const b = asNumber(inputs.b, 1);
      const c = asNumber(inputs.c, 0.5);
      let result = a + b;
      switch (op) {
        case 'ADD':
          result = a + b;
          break;
        case 'SUBTRACT':
          result = a - b;
          break;
        case 'MULTIPLY':
          result = a * b;
          break;
        case 'DIVIDE':
          result = Math.abs(b) > 1e-12 ? a / b : 0;
          break;
        case 'POWER':
          result = Math.pow(a, b);
          break;
        case 'MOD':
          result = Math.abs(b) > 1e-12 ? a % b : 0;
          break;
        case 'MIN':
          result = Math.min(a, b);
          break;
        case 'MAX':
          result = Math.max(a, b);
          break;
        case 'ABS':
          result = Math.abs(a);
          break;
        case 'CLAMP':
          result = Math.max(Math.min(b, c), Math.min(Math.max(b, c), a));
          break;
        case 'LERP':
          result = a + (b - a) * c;
          break;
      }
      if (!Number.isFinite(result)) result = 0;
      return { outputs: { result }, subEvaluated, subCacheHits };
    }

    case 'Trigonometry': {
      const fn = asString(inputs.fn, 'SIN').toUpperCase();
      const degrees = asBool(inputs.degrees, false);
      const xRaw = asNumber(inputs.x, 0);
      const y = asNumber(inputs.y, 1);
      const rad = degrees ? (xRaw * Math.PI) / 180 : xRaw;
      let val = 0;
      switch (fn) {
        case 'SIN':
          val = Math.sin(rad);
          break;
        case 'COS':
          val = Math.cos(rad);
          break;
        case 'TAN':
          val = Math.tan(rad);
          break;
        case 'ASIN':
          val = Math.asin(Math.max(-1, Math.min(1, xRaw)));
          break;
        case 'ACOS':
          val = Math.acos(Math.max(-1, Math.min(1, xRaw)));
          break;
        case 'ATAN':
          val = Math.atan(xRaw);
          break;
        case 'ATAN2':
          val = Math.atan2(y, xRaw);
          break;
      }
      if (!Number.isFinite(val)) val = 0;
      return { outputs: { value: val }, subEvaluated, subCacheHits };
    }

    case 'MapRange': {
      const v = asNumber(inputs.value, 0.5);
      const fromMin = asNumber(inputs.fromMin, 0);
      const fromMax = asNumber(inputs.fromMax, 1);
      const toMin = asNumber(inputs.toMin, 0);
      const toMax = asNumber(inputs.toMax, 100);
      const clamp = asBool(inputs.clamp, true);
      const span = fromMax - fromMin;
      let t = Math.abs(span) > 1e-12 ? (v - fromMin) / span : 0;
      if (clamp) t = clamp01(t);
      return {
        outputs: { value: toMin + (toMax - toMin) * t },
        subEvaluated,
        subCacheHits,
      };
    }

    case 'Noise1D': {
      const x = asNumber(inputs.x, 0);
      const seed = Math.round(asNumber(inputs.seed, ctx.seed));
      const scale = asNumber(inputs.scale, 1);
      const normalized = asBool(inputs.normalized, true);
      const noiseFn = createSeededNoise2D(seed);
      const raw = noiseFn(x * scale, 0.137);
      const value = normalized ? clamp01(raw * 0.5 + 0.5) : raw;
      return { outputs: { value }, subEvaluated, subCacheHits };
    }

    case 'Noise2D': {
      const pos = asVec2(inputs.pos, { x: 0.5, y: 0.5 });
      const seed = Math.round(asNumber(inputs.seed, ctx.seed));
      const scale = Math.max(1e-5, asNumber(inputs.scale, 0.008));
      const octaves = Math.max(1, Math.min(8, Math.round(asNumber(inputs.octaves, 3))));
      const kindRaw = asString(inputs.kind, 'CURL').toUpperCase();
      const kind: 'SIMPLEX' | 'PERLIN' | 'CURL' =
        kindRaw === 'PERLIN'
          ? 'PERLIN'
          : kindRaw === 'SIMPLEX'
            ? 'SIMPLEX'
            : 'CURL';
      const normalized = asBool(inputs.normalized, true);
      const field = makeFieldValue(kind, seed, scale, octaves);
      const sample = field.sample(pos.x, pos.y);
      const value = normalized ? clamp01(sample.value * 0.5 + 0.5) : sample.value;
      return { outputs: { value, field }, subEvaluated, subCacheHits };
    }

    case 'RandomRange': {
      const seed = Math.round(asNumber(inputs.seed, ctx.seed));
      const salt = asString(inputs.salt, '0');
      const min = asNumber(inputs.min, 0);
      const max = asNumber(inputs.max, 1);
      const integer = asBool(inputs.integer, false);
      const rng = mulberry32(hashSeed(seed, `rr_${salt}`));
      const raw = min + (max - min) * rng();
      const value = integer ? Math.round(raw) : raw;
      return { outputs: { value }, subEvaluated, subCacheHits };
    }

    case 'Switch': {
      const cond = asBool(inputs.condition, true);
      const value = cond ? inputs.whenTrue : inputs.whenFalse;
      return { outputs: { value }, subEvaluated, subCacheHits };
    }

    case 'CombineVec2': {
      return {
        outputs: {
          vec: { x: asNumber(inputs.x, 0), y: asNumber(inputs.y, 0) },
        },
        subEvaluated,
        subCacheHits,
      };
    }

    // ==================== GEOMETRY ====================
    case 'PrimitiveShape': {
      const kindRaw = asString(inputs.shapeKind, 'RECTANGLE').toUpperCase();
      const validKinds: ShapeKind[] = [
        'RECTANGLE',
        'ELLIPSE',
        'POLYGON',
        'STAR',
        'LINE',
        'ARC',
      ];
      const shapeKind: ShapeKind = validKinds.includes(kindRaw as ShapeKind)
        ? (kindRaw as ShapeKind)
        : 'RECTANGLE';
      const w = Math.max(1, asNumber(inputs.width, 80));
      const h = Math.max(1, asNumber(inputs.height, 80));
      const center = asVec2(inputs.center, { x: 0, y: 0 });
      const pointCount = Math.max(3, Math.round(asNumber(inputs.pointCount, 5)));
      const innerRadius = clamp01(asNumber(inputs.innerRadius, 0.45));
      const cr = Math.max(0, asNumber(inputs.cornerRadius, 0));

      const fillPaint = makeSolidFill(
        { r: 0.22, g: 0.48, b: 0.96, a: 1 },
        `fill_${node.id}`
      );

      if (shapeKind === 'LINE') {
        const net = polylineToVectorNetwork(
          [
            { x: center.x - w * 0.5, y: center.y },
            { x: center.x + w * 0.5, y: center.y },
          ],
          false
        );
        const pathVal: PathValue = {
          network: net,
          fillRule: 'nonzero',
          strokes: [makeStroke({ r: 0.1, g: 0.12, b: 0.18, a: 1 }, 2)],
          name: `${node.id}_line`,
        };
        return {
          outputs: {
            path: pathVal,
            shapes: [pathValueToSceneNode(pathVal, node.id)],
          },
          subEvaluated,
          subCacheHits,
        };
      }

      const shapeNode: ShapeNode = buildShapeNode({
        id: `ng_${node.id}`,
        name: `Primitive ${shapeKind}`,
        shapeKind,
        x: center.x - w * 0.5,
        y: center.y - h * 0.5,
        width: w,
        height: h,
        fills: [fillPaint],
        cornerRadii: cr > 0 ? [cr, cr, cr, cr] : undefined,
        pointCount,
        innerRadius,
      });

      const network = shapeNodeToVectorNetwork(shapeNode);
      const pathVal: PathValue = {
        network,
        transform: [...shapeNode.transform],
        fillRule: 'nonzero',
        fills: [fillPaint],
        strokes: [],
        opacity: 1,
        blendMode: 'NORMAL',
        name: shapeNode.name,
      };
      const vecNode = buildVectorPathNode({
        id: `ng_${node.id}`,
        name: shapeNode.name,
        network,
        transform: [...shapeNode.transform],
        fills: [fillPaint],
        normalizeToBounds: false,
      });

      return {
        outputs: { path: pathVal, shapes: [vecNode] },
        subEvaluated,
        subCacheHits,
      };
    }

    case 'Transform': {
      const shapes = toShapeList(inputs.shapes);
      const translate = asVec2(inputs.translate, { x: 0, y: 0 });
      const rotateDeg = asNumber(inputs.rotateDeg, 0);
      const scale = asVec2(inputs.scale, { x: 1, y: 1 });
      const skewDeg = asNumber(inputs.skewDeg, 0);

      const delta = composeMatrix({
        tx: translate.x,
        ty: translate.y,
        rotation: (rotateDeg * Math.PI) / 180,
        scaleX: scale.x,
        scaleY: scale.y,
        skewX: (skewDeg * Math.PI) / 180,
      });

      const out = shapes.map((s, idx) => {
        const cloned = cloneDocument(s);
        cloned.id = `${s.id}_xf_${idx}`;
        cloned.transform = multiplyMatrices(delta, cloned.transform);
        return cloned;
      });
      return { outputs: { shapes: out }, subEvaluated, subCacheHits };
    }

    case 'RepeatLinear': {
      const shapes = toShapeList(inputs.shapes);
      const count = Math.max(1, Math.min(256, Math.round(asNumber(inputs.count, 8))));
      const offset = asVec2(inputs.offset, { x: 40, y: 0 });
      const stepRotateDeg = asNumber(inputs.stepRotateDeg, 0);
      const stepScale = asNumber(inputs.stepScale, 1);

      const out: SceneNode[] = [];
      for (let i = 0; i < count; i += 1) {
        const sFactor = Math.pow(stepScale, i);
        const delta = composeMatrix({
          tx: offset.x * i,
          ty: offset.y * i,
          rotation: ((stepRotateDeg * i) * Math.PI) / 180,
          scaleX: sFactor,
          scaleY: sFactor,
        });
        for (let j = 0; j < shapes.length; j += 1) {
          const cloned = cloneDocument(shapes[j]!);
          cloned.id = `ng_rl_${i}_${j}`;
          cloned.transform = multiplyMatrices(delta, cloned.transform);
          out.push(cloned);
        }
      }
      return { outputs: { shapes: out }, subEvaluated, subCacheHits };
    }

    case 'RepeatRadial': {
      const shapes = toShapeList(inputs.shapes);
      const count = Math.max(1, Math.min(360, Math.round(asNumber(inputs.count, 12))));
      const radius = asNumber(inputs.radius, 120);
      const center = asVec2(inputs.center, { x: ctx.width * 0.5, y: ctx.height * 0.5 });
      const startDeg = asNumber(inputs.startAngleDeg, 0);
      const sweepDeg = asNumber(inputs.sweepAngleDeg, 360);
      const alignToTangent = asBool(inputs.alignToTangent, true);

      const out: SceneNode[] = [];
      const fullCircle = Math.abs(sweepDeg - 360) < 1e-4;
      const denom = fullCircle ? count : Math.max(1, count - 1);

      for (let i = 0; i < count; i += 1) {
        const angleDeg = startDeg + (sweepDeg * i) / denom;
        const angleRad = (angleDeg * Math.PI) / 180;
        const px = center.x + Math.cos(angleRad) * radius;
        const py = center.y + Math.sin(angleRad) * radius;
        const rotRad = alignToTangent ? angleRad + Math.PI * 0.5 : 0;

        for (let j = 0; j < shapes.length; j += 1) {
          const src = shapes[j]!;
          const cloned = cloneDocument(src);
          cloned.id = `ng_rr_${i}_${j}`;
          const cx = src.size.width * 0.5;
          const cy = src.size.height * 0.5;
          const localCenterShift = composeMatrix({
            tx: px - cx,
            ty: py - cy,
            rotation: rotRad,
            originX: cx,
            originY: cy,
          });
          cloned.transform = localCenterShift;
          out.push(cloned);
        }
      }
      return { outputs: { shapes: out }, subEvaluated, subCacheHits };
    }

    case 'RepeatGrid': {
      const shapes = toShapeList(inputs.shapes);
      const cols = Math.max(1, Math.min(64, Math.round(asNumber(inputs.cols, 5))));
      const rows = Math.max(1, Math.min(64, Math.round(asNumber(inputs.rows, 5))));
      const spacingX = asNumber(inputs.spacingX, 64);
      const spacingY = asNumber(inputs.spacingY, 64);
      const origin = asVec2(inputs.origin, { x: 48, y: 48 });
      const jitter = Math.max(0, asNumber(inputs.jitter, 0));
      const seed = Math.round(asNumber(inputs.seed, ctx.seed));
      const rng = mulberry32(hashSeed(seed, `rg_${node.id}`));

      const out: SceneNode[] = [];
      for (let r = 0; r < rows; r += 1) {
        for (let c = 0; c < cols; c += 1) {
          const jx = jitter > 0 ? (rng() - 0.5) * 2 * jitter : 0;
          const jy = jitter > 0 ? (rng() - 0.5) * 2 * jitter : 0;
          const tx = origin.x + c * spacingX + jx;
          const ty = origin.y + r * spacingY + jy;
          for (let j = 0; j < shapes.length; j += 1) {
            const cloned = cloneDocument(shapes[j]!);
            cloned.id = `ng_rg_${r}_${c}_${j}`;
            cloned.transform = multiplyMatrices(
              [1, 0, 0, 1, tx, ty],
              cloned.transform
            );
            out.push(cloned);
          }
        }
      }
      return { outputs: { shapes: out }, subEvaluated, subCacheHits };
    }

    case 'BooleanOp': {
      const listA = toPathList(inputs.a);
      const listB = toPathList(inputs.b);
      const opRaw = asString(inputs.operation, 'UNION').toUpperCase();
      const op = (
        ['UNION', 'SUBTRACT', 'INTERSECT', 'EXCLUDE', 'DIVIDE'].includes(opRaw)
          ? opRaw
          : 'UNION'
      ) as 'UNION' | 'SUBTRACT' | 'INTERSECT' | 'EXCLUDE' | 'DIVIDE';

      const nets: VectorNetwork[] = [];
      for (const pv of [...listA, ...listB]) {
        const net = pv.transform
          ? transformVectorNetwork(pv.network, pv.transform)
          : pv.network;
        if (net.vertices.length > 0 && net.segments.length > 0) {
          nets.push(net);
        }
      }
      if (nets.length === 0) {
        return { outputs: { shapes: [] }, subEvaluated, subCacheHits };
      }
      const resultNets = await booleanOperateNetworks(nets, op);
      const templateFills = listA[0]?.fills ?? [
        makeSolidFill({ r: 0.2, g: 0.45, b: 0.95, a: 1 }),
      ];
      const templateStrokes = listA[0]?.strokes ?? [];
      const outNodes = resultNets.map((net, idx) =>
        buildVectorPathNode({
          id: `ng_bool_${idx}`,
          name: `Boolean ${op} ${idx + 1}`,
          network: net,
          fills: cloneDocument(templateFills),
          strokes: cloneDocument(templateStrokes),
        })
      );
      const primaryPath: PathValue | undefined = resultNets[0]
        ? {
            network: resultNets[0],
            fills: cloneDocument(templateFills),
            strokes: cloneDocument(templateStrokes),
          }
        : undefined;
      return {
        outputs: {
          shapes: outNodes,
          ...(primaryPath ? { path: primaryPath } : {}),
        },
        subEvaluated,
        subCacheHits,
      };
    }

    case 'PathOffset': {
      const paths = toPathList(inputs.path);
      if (paths.length === 0) {
        return { outputs: { shapes: [] }, subEvaluated, subCacheHits };
      }
      const src = paths[0]!;
      const delta = asNumber(inputs.delta, 8);
      const joinRaw = asString(inputs.join, 'round').toLowerCase();
      const join: 'miter' | 'round' | 'bevel' =
        joinRaw === 'miter' || joinRaw === 'bevel' ? joinRaw : 'round';
      const miterLimit = Math.max(1, asNumber(inputs.miterLimit, 4));
      const worldNet = src.transform
        ? transformVectorNetwork(src.network, src.transform)
        : src.network;
      const offsetNet = await offsetVectorNetwork(
        worldNet,
        delta,
        join,
        miterLimit
      );
      const pv: PathValue = {
        network: offsetNet,
        fills: src.fills ? cloneDocument(src.fills) : [],
        strokes: src.strokes ? cloneDocument(src.strokes) : [],
      };
      return {
        outputs: {
          path: pv,
          shapes:
            offsetNet.vertices.length >= 2
              ? [pathValueToSceneNode(pv, `${node.id}_off`)]
              : [],
        },
        subEvaluated,
        subCacheHits,
      };
    }

    case 'PathSample': {
      const shapes = toShapeList(inputs.shapes);
      const guides = toPathList(inputs.guide);
      if (shapes.length === 0 || guides.length === 0) {
        return { outputs: { shapes: [] }, subEvaluated, subCacheHits };
      }
      const guide = guides[0]!;
      const guideNet = guide.transform
        ? transformVectorNetwork(guide.network, guide.transform)
        : guide.network;
      const srcNode = shapes[0]!;
      const srcPv = sceneNodeToPathValue(srcNode);
      if (!srcPv) {
        return { outputs: { shapes: [] }, subEvaluated, subCacheHits };
      }
      const count = Math.max(1, Math.min(256, Math.round(asNumber(inputs.count, 12))));
      const alignRotation = asBool(inputs.alignRotation, true);
      const distributed = distributeAlongPath(srcPv.network, guideNet, {
        count,
        alignRotation,
      });
      const out = distributed.map((item, idx) =>
        buildVectorPathNode({
          id: `ng_ps_${idx}`,
          name: `Path Sample ${idx + 1}`,
          network: item.network,
          transform: item.matrix,
          fills: cloneDocument(srcNode.fills),
          strokes: cloneDocument(srcNode.strokes),
          normalizeToBounds: false,
        })
      );
      return { outputs: { shapes: out }, subEvaluated, subCacheHits };
    }

    case 'FlowStreamlines': {
      const field = inputs.field as FieldValue | undefined;
      const count = Math.max(1, Math.min(1000, Math.round(asNumber(inputs.count, 64))));
      const steps = Math.max(2, Math.min(200, Math.round(asNumber(inputs.steps, 28))));
      const stepSize = Math.max(0.5, asNumber(inputs.stepSize, 6));
      const w = Math.max(10, asNumber(inputs.width, ctx.width));
      const h = Math.max(10, asNumber(inputs.height, ctx.height));
      const seed = Math.round(asNumber(inputs.seed, ctx.seed));
      const strokeColor = asColor(
        inputs.strokeColor,
        { r: 0.1, g: 0.55, b: 0.9, a: 0.85 }
      );
      const strokeWidth = Math.max(0.2, asNumber(inputs.strokeWidth, 1.5));

      if (field && typeof field.sample === 'function') {
        const rng = mulberry32(hashSeed(seed, `flow_${node.id}`));
        const out: VectorPathNode[] = [];
        for (let i = 0; i < count; i += 1) {
          let x = rng() * w;
          let y = rng() * h;
          const pts: Point[] = [{ x, y }];
          for (let s = 0; s < steps; s += 1) {
            const sample = field.sample(x, y);
            const len = Math.hypot(sample.vx, sample.vy);
            if (len < 1e-6) break;
            x += (sample.vx / len) * stepSize;
            y += (sample.vy / len) * stepSize;
            if (x < -20 || x > w + 20 || y < -20 || y > h + 20) break;
            pts.push({ x, y });
          }
          if (pts.length >= 2) {
            const net = catmullRomToVectorNetwork(pts, false, 0.45);
            out.push(
              buildVectorPathNode({
                id: `ng_stream_${i}`,
                name: `Streamline ${i + 1}`,
                network: net,
                strokes: [makeStroke(strokeColor, strokeWidth, `s_${i}`)],
              })
            );
          }
        }
        return { outputs: { shapes: out }, subEvaluated, subCacheHits };
      }

      const nodes = evaluateFlowField({
        width: w,
        height: h,
        seed,
        fieldType: 'CURL',
        count,
        steps,
        stepSize,
      });
      return { outputs: { shapes: nodes }, subEvaluated, subCacheHits };
    }

    case 'Voronoi': {
      const w = Math.max(10, asNumber(inputs.width, ctx.width));
      const h = Math.max(10, asNumber(inputs.height, ctx.height));
      const seed = Math.round(asNumber(inputs.seed, ctx.seed));
      const sites = Math.max(3, Math.min(250, Math.round(asNumber(inputs.sites, 24))));
      const relaxations = Math.max(0, Math.min(5, Math.round(asNumber(inputs.relaxations, 1))));
      const inset = Math.max(0, Math.min(0.45, asNumber(inputs.inset, 0.06)));
      const filled = asBool(inputs.filled, true);
      const nodes = evaluateGenerator('voronoi', {
        width: w,
        height: h,
        seed,
        params: { sites, relaxations, inset, filled },
      });
      return { outputs: { shapes: nodes }, subEvaluated, subCacheHits };
    }

    case 'Lissajous': {
      const w = Math.max(10, asNumber(inputs.width, ctx.width));
      const h = Math.max(10, asNumber(inputs.height, ctx.height));
      const seed = Math.round(asNumber(inputs.seed, ctx.seed));
      const freqX = Math.max(1, asNumber(inputs.freqX, 3));
      const freqY = Math.max(1, asNumber(inputs.freqY, 4));
      const phase = asNumber(inputs.phase, Math.PI * 0.5);
      const samples = Math.max(24, Math.min(2000, Math.round(asNumber(inputs.samples, 240))));
      const nodes = evaluateGenerator('lissajous', {
        width: w,
        height: h,
        seed,
        params: { freqX, freqY, phase, samples },
      });
      const firstPath =
        nodes.length > 0 ? sceneNodeToPathValue(nodes[0]!) : undefined;
      return {
        outputs: {
          shapes: nodes,
          ...(firstPath ? { path: firstPath } : {}),
        },
        subEvaluated,
        subCacheHits,
      };
    }

    case 'Warp': {
      const shapes = toShapeList(inputs.shapes);
      const kindRaw = asString(inputs.kind, 'WAVE').toUpperCase();
      const kind: WarpModifier['kind'] =
        kindRaw === 'ARC' ||
        kindRaw === 'PERSPECTIVE' ||
        kindRaw === 'FREEFORM_LATTICE'
          ? kindRaw
          : 'WAVE';
      const intensity = asNumber(inputs.intensity, 0.35);
      const cols = Math.max(1, Math.min(8, Math.round(asNumber(inputs.cols, 3))));
      const rows = Math.max(1, Math.min(8, Math.round(asNumber(inputs.rows, 3))));

      const controlPoints: Point[] = [];
      for (let r = 0; r <= rows; r += 1) {
        for (let c = 0; c <= cols; c += 1) {
          controlPoints.push({ x: c / cols, y: r / rows });
        }
      }
      const warp: WarpModifier = { kind, cols, rows, controlPoints, intensity };

      const out = shapes.map((s, idx) => {
        const pv = sceneNodeToPathValue(s);
        if (!pv) return cloneDocument(s);
        const warped = applyWarpModifier(pv.network, warp);
        const bounds = getVectorNetworkBounds(warped);
        return buildVectorPathNode({
          id: `${s.id}_warp_${idx}`,
          name: s.name,
          network: warped,
          transform: pv.transform,
          fillRule: pv.fillRule,
          fills: pv.fills,
          strokes: pv.strokes,
          opacity: pv.opacity,
          blendMode: pv.blendMode,
          normalizeToBounds: false,
        }) as SceneNode & { size: { width: number; height: number } };
        void bounds;
      });
      return { outputs: { shapes: out }, subEvaluated, subCacheHits };
    }

    // ==================== STYLE / OUTPUT ====================
    case 'SetFill': {
      const shapes = toShapeList(inputs.shapes);
      const opacity = clamp01(asNumber(inputs.opacity, 1));
      const style = inputs.style as StyleValue | undefined;
      const color = asColor(inputs.color, { r: 0.16, g: 0.44, b: 0.96, a: 1 });

      const out = shapes.map((s, idx) => {
        const cloned = cloneDocument(s);
        cloned.id = `${s.id}_sf_${idx}`;
        if (style?.fills && style.fills.length > 0) {
          cloned.fills = cloneDocument(style.fills);
        } else {
          cloned.fills = [makeSolidFill(color, `fill_${idx}`, opacity)];
        }
        cloned.opacity = opacity;
        return cloned;
      });
      return { outputs: { shapes: out }, subEvaluated, subCacheHits };
    }

    case 'SetStroke': {
      const shapes = toShapeList(inputs.shapes);
      const style = inputs.style as StyleValue | undefined;
      const color = asColor(inputs.color, { r: 0.08, g: 0.1, b: 0.14, a: 1 });
      const weight = Math.max(0, asNumber(inputs.weight, 2));
      const dashPattern = Array.isArray(inputs.dashPattern)
        ? (inputs.dashPattern as number[]).filter((n) => Number.isFinite(n) && n >= 0)
        : [];

      const out = shapes.map((s, idx) => {
        const cloned = cloneDocument(s);
        cloned.id = `${s.id}_ss_${idx}`;
        if (style?.strokes && style.strokes.length > 0) {
          cloned.strokes = cloneDocument(style.strokes);
        } else {
          cloned.strokes = [makeStroke(color, weight, `stroke_${idx}`, 1, dashPattern)];
        }
        return cloned;
      });
      return { outputs: { shapes: out }, subEvaluated, subCacheHits };
    }

    case 'ColorRamp': {
      const rawT = clamp01(asNumber(inputs.t, 0.5));
      const curve = inputs.curve as NumberCurveValue | undefined;
      const t = curve?.points ? sampleCurve(curve, rawT) : rawT;
      const startColor = asColor(inputs.startColor, { r: 0.12, g: 0.35, b: 0.96, a: 1 });
      const endColor = asColor(inputs.endColor, { r: 0.96, g: 0.28, b: 0.45, a: 1 });
      const spaceRaw = asString(inputs.space, 'oklab').toLowerCase();
      const space: InterpolationSpace =
        spaceRaw === 'srgb' || spaceRaw === 'oklch' ? spaceRaw : 'oklab';
      const sampled = interpolateColors(startColor, endColor, t, space);
      const mid = interpolateColors(startColor, endColor, 0.5, space);
      const style: StyleValue = {
        fills: [
          makeLinearGradientFill(
            [
              { position: 0, color: startColor },
              { position: 0.5, color: mid },
              { position: 1, color: endColor },
            ],
            { x: 0, y: 0 },
            { x: 1, y: 1 }
          ),
        ],
      };
      return { outputs: { color: sampled, style }, subEvaluated, subCacheHits };
    }

    case 'GradientArt': {
      const kind = asString(inputs.kind, 'multiPointMesh') as GeneratorType;
      const w = Math.max(10, asNumber(inputs.width, ctx.width));
      const h = Math.max(10, asNumber(inputs.height, ctx.height));
      const seed = Math.round(asNumber(inputs.seed, ctx.seed));
      const primaryColor = inputs.primaryColor
        ? asColor(inputs.primaryColor)
        : undefined;
      const secondaryColor = inputs.secondaryColor
        ? asColor(inputs.secondaryColor)
        : undefined;
      const nodes = evaluateGenerator(kind, {
        width: w,
        height: h,
        seed,
        params: {
          ...(primaryColor ? { primaryColor } : {}),
          ...(secondaryColor ? { secondaryColor } : {}),
        },
      });
      return { outputs: { shapes: nodes }, subEvaluated, subCacheHits };
    }

    case 'PrintTexture': {
      const shapes = toShapeList(inputs.shapes);
      const kind = asString(inputs.kind, 'halftone') as PrintTextureKind;
      const texLayer: PrintTextureLayer = createDefaultPrintTextureLayer(kind, {
        id: `pt_${node.id}`,
        scale: Math.max(0.25, asNumber(inputs.scale, 2)),
        density: clamp01(asNumber(inputs.density, 0.6)),
        intensity: clamp01(asNumber(inputs.intensity, 0.65)),
        angle: asNumber(inputs.angle, 45),
        seed: Math.round(asNumber(inputs.seed, ctx.seed)),
      });

      const out = shapes.map((s, idx) => {
        const cloned = cloneDocument(s);
        cloned.id = `${s.id}_pt_${idx}`;
        cloned.pluginData = {
          ...(cloned.pluginData ?? {}),
          '@vector/node-graph': {
            ...((cloned.pluginData?.['@vector/node-graph'] as Record<string, unknown>) ??
              {}),
            printTextures: [texLayer],
          },
        };
        return cloned;
      });
      const style: StyleValue = { printTextures: [texLayer] };
      return { outputs: { shapes: out, style }, subEvaluated, subCacheHits };
    }

    case 'SceneOutput': {
      const shapes = toShapeList(inputs.shapes);
      return { outputs: { nodes: shapes }, subEvaluated, subCacheHits };
    }

    // ==================== ORGANIZATION ====================
    case 'Subgraph': {
      if (ctx.subgraphDepth >= 8) {
        throw new Error('Maximum Subgraph nesting depth (8) exceeded');
      }
      const subId = asString(inputs.subgraphId, '');
      const subGraph =
        (subId && ctx.graph.subgraphs?.[subId]) ||
        (inputs.graph as VisualNodeGraph | undefined);
      if (!subGraph) {
        return {
          outputs: { shapes: toShapeList(inputs.shapes) },
          subEvaluated,
          subCacheHits,
        };
      }

      const subParams: Record<string, unknown> = {
        ...(typeof inputs.params === 'object' && inputs.params !== null
          ? (inputs.params as Record<string, unknown>)
          : {}),
        ...ctx.exposedParams,
      };
      if (inputs.value !== undefined) subParams.value = inputs.value;
      if (inputs.shapes !== undefined) subParams.shapes = inputs.shapes;

      // Also propagate subgraph's parent subgraphs dictionary so nested subgraphs resolve
      const runnableSub: VisualNodeGraph = subGraph.subgraphs
        ? subGraph
        : ctx.graph.subgraphs
          ? { ...subGraph, subgraphs: ctx.graph.subgraphs }
          : subGraph;

      const subRes = await evaluateVisualNodeGraphInternal(runnableSub, {
        exposedParams: subParams,
        seed: Math.round(asNumber(inputs.seed, ctx.seed)),
        doc: ctx.doc,
        width: ctx.width,
        height: ctx.height,
        timeIndex: ctx.timeIndex,
        memoCache: ctx.memoCache,
        subgraphDepth: ctx.subgraphDepth + 1,
        injectedShapes: toShapeList(inputs.shapes),
      });
      subEvaluated += subRes.stats.evaluatedNodes;
      subCacheHits += subRes.stats.cacheHits;

      return {
        outputs: { shapes: subRes.nodes },
        subEvaluated,
        subCacheHits,
      };
    }

    case 'GroupFrame': {
      return {
        outputs: { shapes: toShapeList(inputs.shapes) },
        subEvaluated,
        subCacheHits,
      };
    }

    default: {
      return { outputs: {}, subEvaluated, subCacheHits };
    }
  }
}

async function evaluateVisualNodeGraphInternal(
  graph: VisualNodeGraph,
  options: EvaluateNodeGraphOptions & {
    subgraphDepth?: number;
    injectedShapes?: SceneNode[];
  } = {}
): Promise<EvaluateNodeGraphResult> {
  const startMs = Date.now();
  const exposedParams = options.exposedParams ?? {};
  const seed = Math.round(options.seed ?? 1337);
  const width = Math.max(1, options.width ?? 480);
  const height = Math.max(1, options.height ?? 480);
  const timeIndex = options.timeIndex ?? 0;
  const subgraphDepth = options.subgraphDepth ?? 0;
  const memoCache = options.memoCache ?? defaultNodeMemoCache;

  // Check root TransientRenderCache when evaluating top-level NODE_GRAPH node
  if (subgraphDepth === 0 && options.cache && options.nodeId) {
    const sourceHash = computeNodeGraphSourceHash(
      graph,
      exposedParams,
      seed,
      width,
      height,
      timeIndex
    );
    const cached = options.cache.get(options.nodeId, sourceHash);
    if (Array.isArray(cached)) {
      return {
        nodes: cached,
        stats: {
          evaluatedNodes: 0,
          cacheHits: graph.nodes.length,
          durationMs: Date.now() - startMs,
        },
      };
    }
  }

  const compiled = compileNodeGraph(graph, {
    requireSceneOutput: subgraphDepth === 0,
  });
  if (!compiled.validation.ok) {
    const summary = compiled.validation.errors
      .map((e) => `[${e.code}] ${e.message}`)
      .join('; ');
    throw new Error(`Invalid node graph: ${summary}`);
  }

  const nodeOutputs = new Map<string, Record<string, unknown>>();
  const nodeOutputHashes = new Map<string, string>();
  let evaluatedNodes = 0;
  let cacheHits = 0;

  for (const gNodeId of compiled.order) {
    const gNode = compiled.nodeMap.get(gNodeId);
    if (!gNode) continue;

    const incoming = compiled.incomingEdges.get(gNodeId) ?? [];
    const incomingValues: Record<string, unknown> = {};
    const edgeDeps: Array<[string, string, string, string]> = [];

    for (const edge of incoming) {
      const srcOutputs = nodeOutputs.get(edge.fromNode);
      if (srcOutputs && edge.fromPort in srcOutputs) {
        incomingValues[edge.toPort] = srcOutputs[edge.fromPort];
      }
      edgeDeps.push([
        edge.toPort,
        edge.fromNode,
        edge.fromPort,
        nodeOutputHashes.get(edge.fromNode) ?? '',
      ]);
    }

    const effectiveInputs = resolveEffectiveInputs(
      gNode,
      incomingValues,
      exposedParams
    );

    if (
      gNode.op === 'GroupFrame' &&
      options.injectedShapes &&
      options.injectedShapes.length > 0 &&
      !incomingValues.shapes
    ) {
      effectiveInputs.shapes = options.injectedShapes;
    }

    const needsCanvasDims =
      gNode.op === 'Voronoi' ||
      gNode.op === 'Lissajous' ||
      gNode.op === 'FlowStreamlines' ||
      gNode.op === 'GradientArt' ||
      gNode.op === 'RepeatRadial' ||
      gNode.op === 'Subgraph';

    const hashPayload: Record<string, unknown> = {
      op: gNode.op,
      rawInputs: gNode.inputs,
      exposedOverride: gNode.exposed
        ? exposedParams[asString(gNode.inputs?.name, gNode.id)] ??
          exposedParams[gNode.id]
        : undefined,
      edges: edgeDeps,
      ...(gNode.op === 'TimeIndex' ? { timeIndex } : {}),
      ...(gNode.op === 'DocLayerRef'
        ? {
            docSig: resolveDocRefSignature(
              options.doc,
              asString(effectiveInputs.targetNodeId, '')
            ),
          }
        : {}),
      ...(gNode.op === 'Subgraph'
        ? {
            subgraphDef:
              graph.subgraphs?.[asString(effectiveInputs.subgraphId, '')] ??
              effectiveInputs.graph,
            exposedParams,
            injectedCount: options.injectedShapes?.length ?? 0,
          }
        : {}),
      ...(needsCanvasDims ? { width, height } : {}),
    };

    const inputValuesHash = fnv1aHash(stableStringify(hashPayload));
    const nodeSeed =
      gNode.op === 'Seed' ||
      gNode.op === 'Noise1D' ||
      gNode.op === 'Noise2D' ||
      gNode.op === 'RandomRange' ||
      gNode.op === 'RepeatGrid' ||
      gNode.op === 'FlowStreamlines' ||
      gNode.op === 'Voronoi' ||
      gNode.op === 'Lissajous' ||
      gNode.op === 'GradientArt' ||
      gNode.op === 'PrintTexture' ||
      gNode.op === 'Subgraph'
        ? seed
        : 0;

    const memoKey = `${gNode.id}::${inputValuesHash}::${nodeSeed}`;
    const cachedOut = memoCache.get(memoKey);

    if (cachedOut) {
      cacheHits += 1;
      nodeOutputs.set(gNode.id, cachedOut);
      nodeOutputHashes.set(gNode.id, memoKey);
      continue;
    }

    const evalRes = await evaluateNodeOp(gNode, effectiveInputs, {
      graph,
      exposedParams,
      seed,
      width,
      height,
      timeIndex,
      doc: options.doc,
      memoCache,
      subgraphDepth,
    });

    evaluatedNodes += 1 + evalRes.subEvaluated;
    cacheHits += evalRes.subCacheHits;

    memoCache.set(memoKey, evalRes.outputs);
    nodeOutputs.set(gNode.id, evalRes.outputs);
    nodeOutputHashes.set(gNode.id, memoKey);
  }

  // Collect SceneOutput nodes (or last node's shapes inside a Subgraph without SceneOutput)
  let rawOutputNodes: SceneNode[] = [];
  const sceneOutputNodes = graph.nodes.filter((n) => n.op === 'SceneOutput');
  for (const outNode of sceneOutputNodes) {
    const out = nodeOutputs.get(outNode.id);
    if (out && Array.isArray(out.nodes)) {
      rawOutputNodes.push(...(out.nodes as SceneNode[]));
    }
  }

  if (rawOutputNodes.length === 0 && subgraphDepth > 0) {
    for (let i = compiled.order.length - 1; i >= 0; i -= 1) {
      const id = compiled.order[i]!;
      const out = nodeOutputs.get(id);
      if (out && Array.isArray(out.shapes)) {
        rawOutputNodes = out.shapes as SceneNode[];
        break;
      }
      if (out && isPathValue(out.path)) {
        rawOutputNodes = [pathValueToSceneNode(out.path, id)];
        break;
      }
    }
  }

  const scopedNodes: SceneNode[] = rawOutputNodes.map((child, idx) => {
    const cloned = cloneDocument(child);
    cloned.id = options.nodeId
      ? `${options.nodeId}__${idx}_${child.id || 'n'}`
      : `ng_out_${idx}_${child.id || 'n'}`;
    if (options.nodeId && subgraphDepth === 0) {
      cloned.parentId = options.nodeId;
    }
    return cloned;
  });

  if (subgraphDepth === 0 && options.cache && options.nodeId) {
    const sourceHash = computeNodeGraphSourceHash(
      graph,
      exposedParams,
      seed,
      width,
      height,
      timeIndex
    );
    options.cache.set(
      options.nodeId,
      sourceHash,
      scopedNodes,
      estimateNodesBytes(scopedNodes)
    );
  }

  return {
    nodes: scopedNodes,
    stats: {
      evaluatedNodes,
      cacheHits,
      durationMs: Date.now() - startMs,
    },
  };
}

/**
 * Evaluates a VisualNodeGraph into transient SceneNode[] with per-node incremental
 * memoization and optional TransientRenderCache storage.
 */
export async function evaluateVisualNodeGraph(
  graph: VisualNodeGraph,
  options: EvaluateNodeGraphOptions = {}
): Promise<EvaluateNodeGraphResult> {
  return evaluateVisualNodeGraphInternal(graph, options);
}

/**
 * Materializes a NODE_GRAPH SceneNode into editable GROUP + child vector layers via DocOp[].
 */
export async function convertNodeGraphToEditableLayersOps(
  doc: DocumentState | Pick<DocumentState, 'nodes'>,
  nodeId: NodeId,
  options: ConvertNodeGraphOptions = {}
): Promise<DocOp[]> {
  const graphNode = doc.nodes[nodeId];
  if (!graphNode || graphNode.type !== 'NODE_GRAPH' || !graphNode.parentId) {
    return [];
  }

  const parent = doc.nodes[graphNode.parentId];
  if (!parent) {
    return [];
  }

  const evalRes = await evaluateVisualNodeGraph(graphNode.graph, {
    exposedParams: graphNode.exposedParams ?? {},
    seed: graphNode.seed,
    width: Math.max(1, graphNode.size.width),
    height: Math.max(1, graphNode.size.height),
    doc: options.doc ?? doc,
    cache: options.cache,
    nodeId: graphNode.id,
  });

  const groupId = createNodeId();
  const groupNode: GroupNode = {
    ...createBaseNodeFields('GROUP', {
      id: groupId,
      name: options.groupName ?? `${graphNode.name} (Editable)`,
      parentId: graphNode.parentId,
      childIds: [],
      visible: graphNode.visible,
      locked: graphNode.locked,
      opacity: graphNode.opacity,
      blendMode: graphNode.blendMode,
      transform: [...graphNode.transform],
      transformOrigin: { ...graphNode.transformOrigin },
      size: { ...graphNode.size },
      constraints: { ...graphNode.constraints },
      effects: cloneDocument(graphNode.effects),
    }),
  };

  const rawIdx = parent.childIds.indexOf(graphNode.id);
  const baseIdx = rawIdx >= 0 ? rawIdx : parent.childIds.length;
  const insertIdx = options.keepGraphInstance ? baseIdx + 1 : baseIdx;

  const ops: DocOp[] = [
    {
      op: 'create_node',
      parentId: graphNode.parentId,
      index: insertIdx,
      node: groupNode,
    },
  ];

  for (const child of evalRes.nodes) {
    const clonedChild = cloneDocument(child);
    clonedChild.id = createNodeId();
    clonedChild.parentId = groupId;
    clonedChild.childIds = [];
    ops.push({
      op: 'create_node',
      parentId: groupId,
      node: clonedChild,
    });
  }

  if (!options.keepGraphInstance) {
    ops.push({
      op: 'delete_node',
      nodeId: graphNode.id,
    });
  }

  return ops;
}

/**
 * Serializes a VisualNodeGraph into formatted JSON.
 */
export function exportNodeGraphJson(graph: VisualNodeGraph): string {
  const parsed = VisualNodeGraphSchema.parse(graph);
  return JSON.stringify(parsed, null, 2);
}

/**
 * Parses and validates a JSON string into a VisualNodeGraph.
 */
export function importNodeGraphJson(json: string): VisualNodeGraph {
  const raw = JSON.parse(json) as unknown;
  const parsed = VisualNodeGraphSchema.parse(raw);
  const validation = validateNodeGraphSafe(parsed);
  if (!validation.ok) {
    const summary = validation.errors
      .map((e) => `[${e.code}] ${e.message}`)
      .join('; ');
    throw new Error(`Imported node graph failed validation: ${summary}`);
  }
  return parsed;
}

function validateNodeGraphSafe(graph: VisualNodeGraph) {
  return compileNodeGraph(graph, { requireSceneOutput: true }).validation;
}
