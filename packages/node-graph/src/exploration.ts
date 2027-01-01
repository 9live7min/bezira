import {
  cloneDocument,
  createBaseNodeFields,
  createNodeId,
  type ColorRGBA,
  type DocOp,
  type DocumentState,
  type NodeGraphNode,
  type NodeId,
  type Point,
  type ProceduralNode,
  type Rect,
  type SceneNode,
} from '@vector/core-doc';
import { clamp01, interpolateColors } from '@vector/effects';
import { computeNodeLocalBounds, transformRect } from '@vector/geometry';
import { evaluateGenerator, hashSeed, mulberry32 } from '@vector/procedural';
import { evaluateVisualNodeGraph } from './evaluator.js';
import type {
  ExplorationBatchOptions,
  ExplorationBatchResult,
  ExplorationMode,
  ExplorationRange,
  ExplorationRecipe,
  ExplorationTarget,
  ExplorationVariation,
} from './types.js';

function isColorRgba(val: unknown): val is ColorRGBA {
  return (
    Boolean(val) &&
    typeof val === 'object' &&
    typeof (val as ColorRGBA).r === 'number' &&
    typeof (val as ColorRGBA).g === 'number' &&
    typeof (val as ColorRGBA).b === 'number'
  );
}

function computeCombinedBounds(
  nodes: readonly SceneNode[],
  fallbackW: number,
  fallbackH: number
): Rect {
  if (nodes.length === 0) {
    return { x: 0, y: 0, width: fallbackW, height: fallbackH };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const node of nodes) {
    const local = computeNodeLocalBounds(node);
    const world = transformRect(node.transform, local);
    if (world.x < minX) minX = world.x;
    if (world.y < minY) minY = world.y;
    if (world.x + world.width > maxX) maxX = world.x + world.width;
    if (world.y + world.height > maxY) maxY = world.y + world.height;
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    return { x: 0, y: 0, width: fallbackW, height: fallbackH };
  }
  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

function extractDominantColors(nodes: readonly SceneNode[], maxColors = 5): ColorRGBA[] {
  const colors: ColorRGBA[] = [];
  const pushUnique = (c: ColorRGBA): void => {
    const exists = colors.some(
      (e) =>
        Math.abs(e.r - c.r) < 0.04 &&
        Math.abs(e.g - c.g) < 0.04 &&
        Math.abs(e.b - c.b) < 0.04
    );
    if (!exists && colors.length < maxColors) {
      colors.push({ r: c.r, g: c.g, b: c.b, a: c.a });
    }
  };

  for (const node of nodes) {
    for (const fill of node.fills) {
      if (!fill.visible) continue;
      if (fill.type === 'SOLID') {
        pushUnique(fill.color);
      } else if ('stops' in fill && fill.stops.length > 0) {
        pushUnique(fill.stops[0]!.color);
        if (fill.stops.length > 1) {
          pushUnique(fill.stops[fill.stops.length - 1]!.color);
        }
      }
      if (colors.length >= maxColors) return colors;
    }
    for (const stroke of node.strokes) {
      if (!stroke.visible) continue;
      for (const p of stroke.paints) {
        if (p.visible && p.type === 'SOLID') {
          pushUnique(p.color);
        }
      }
      if (colors.length >= maxColors) return colors;
    }
  }
  return colors;
}

function shouldRoundToInteger(
  range: ExplorationRange,
  baseValue: unknown
): boolean {
  const min = range.min ?? 0;
  const max = range.max ?? 1;
  return (
    typeof baseValue === 'number' &&
    Number.isInteger(baseValue) &&
    Number.isInteger(min) &&
    Number.isInteger(max) &&
    Math.abs(max - min) >= 2
  );
}

function sampleRangeAtNormalized(
  range: ExplorationRange,
  u: number,
  baseValue: unknown
): unknown {
  const t = clamp01(u);
  if (Array.isArray(range.values) && range.values.length > 0) {
    const idx = Math.min(
      range.values.length - 1,
      Math.floor(t * range.values.length)
    );
    return cloneDocument(range.values[idx]);
  }
  const min = range.min ?? 0;
  const max = range.max ?? 1;
  const raw = min + (max - min) * t;
  return shouldRoundToInteger(range, baseValue) ? Math.round(raw) : raw;
}

function buildSampledParamVectors(
  ranges: readonly ExplorationRange[],
  baseParams: Record<string, unknown>,
  seedStart: number,
  count: number,
  mode: ExplorationMode
): Array<Record<string, unknown>> {
  const results: Array<Record<string, unknown>> = [];
  if (ranges.length === 0) {
    for (let i = 0; i < count; i += 1) {
      results.push(cloneDocument(baseParams));
    }
    return results;
  }

  if (mode === 'GRID') {
    const dimSizes = ranges.map((r) => {
      if (Array.isArray(r.values) && r.values.length > 0) return r.values.length;
      return Math.max(2, Math.ceil(Math.pow(count, 1 / ranges.length)));
    });
    const totalGrid = dimSizes.reduce((acc, s) => acc * s, 1);

    for (let i = 0; i < count; i += 1) {
      const params = cloneDocument(baseParams);
      const gridIndex =
        count === 1
          ? 0
          : Math.min(
              totalGrid - 1,
              Math.floor((i * totalGrid) / Math.max(1, count))
            );
      let rem = gridIndex;
      for (let d = 0; d < ranges.length; d += 1) {
        const range = ranges[d]!;
        const size = dimSizes[d]!;
        const coord = rem % size;
        rem = Math.floor(rem / size);
        const u = size <= 1 ? 0.5 : coord / (size - 1);
        params[range.key] = sampleRangeAtNormalized(
          range,
          u,
          baseParams[range.key]
        );
      }
      results.push(params);
    }
    return results;
  }

  if (mode === 'RANDOM') {
    const rng = mulberry32(hashSeed(seedStart, 'explore_random'));
    for (let i = 0; i < count; i += 1) {
      const params = cloneDocument(baseParams);
      for (const range of ranges) {
        params[range.key] = sampleRangeAtNormalized(
          range,
          rng(),
          baseParams[range.key]
        );
      }
      results.push(params);
    }
    return results;
  }

  // LATIN_HYPERCUBE
  const perms: number[][] = [];
  const jitters: number[][] = [];
  for (let d = 0; d < ranges.length; d += 1) {
    const rng = mulberry32(hashSeed(seedStart, `lhs_dim_${d}`));
    const indices = Array.from({ length: count }, (_, idx) => idx);
    for (let i = count - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = indices[i]!;
      indices[i] = indices[j]!;
      indices[j] = tmp;
    }
    perms.push(indices);
    jitters.push(Array.from({ length: count }, () => rng()));
  }

  for (let i = 0; i < count; i += 1) {
    const params = cloneDocument(baseParams);
    for (let d = 0; d < ranges.length; d += 1) {
      const range = ranges[d]!;
      const stratum = perms[d]![i]!;
      const jitter = jitters[d]![i]!;
      const u = (stratum + jitter) / count;
      params[range.key] = sampleRangeAtNormalized(
        range,
        u,
        baseParams[range.key]
      );
    }
    results.push(params);
  }
  return results;
}

async function evaluateExplorationTarget(
  target: ExplorationTarget,
  params: Record<string, unknown>,
  seed: number
): Promise<{
  nodes: SceneNode[];
  bounds: Rect;
  dominantColors: ColorRGBA[];
}> {
  const width = Math.max(1, target.width ?? 480);
  const height = Math.max(1, target.height ?? 480);

  let nodes: SceneNode[];
  if (target.kind === 'PROCEDURAL') {
    nodes = evaluateGenerator(target.generatorType, {
      width,
      height,
      seed,
      params,
    });
  } else {
    const res = await evaluateVisualNodeGraph(target.graph, {
      exposedParams: params,
      seed,
      width,
      height,
    });
    nodes = res.nodes;
  }

  return {
    nodes,
    bounds: computeCombinedBounds(nodes, width, height),
    dominantColors: extractDominantColors(nodes),
  };
}

/**
 * Generates a deterministic batch of generative design variations over a
 * procedural generator or visual node graph.
 */
export async function runLocalExplorationBatch(
  options: ExplorationBatchOptions
): Promise<ExplorationBatchResult> {
  const startMs = Date.now();
  const count = Math.max(1, Math.min(256, Math.round(options.count)));
  const seedStart = Math.round(options.seedStart);
  const mode: ExplorationMode = options.mode ?? 'LATIN_HYPERCUBE';

  const paramVectors = buildSampledParamVectors(
    options.ranges,
    options.target.baseParams,
    seedStart,
    count,
    mode
  );

  const variations: ExplorationVariation[] = [];
  for (let i = 0; i < count; i += 1) {
    const seed = seedStart + i;
    const params = paramVectors[i]!;
    const evalRes = await evaluateExplorationTarget(options.target, params, seed);
    variations.push({
      id: `var_${seed}_${i}`,
      index: i,
      seed,
      params,
      target: cloneDocument(options.target),
      nodes: evalRes.nodes,
      summary: {
        count: evalRes.nodes.length,
        bounds: evalRes.bounds,
        dominantColors: evalRes.dominantColors,
      },
    });
  }

  const recipe: ExplorationRecipe = {
    id: `recipe_${seedStart}_${count}`,
    name:
      options.name ??
      (options.target.kind === 'PROCEDURAL'
        ? `Explore ${options.target.generatorType}`
        : 'Explore Node Graph'),
    target: cloneDocument(options.target),
    ranges: cloneDocument(options.ranges),
    seedStart,
    count,
    mode,
    createdAt: new Date(0).toISOString(),
  };

  return {
    recipe,
    variations,
    durationMs: Date.now() - startMs,
  };
}

/**
 * Deterministically mutates an existing ExplorationVariation's parameters and seed.
 */
export async function mutateExplorationVariation(
  variation: ExplorationVariation,
  mutationStrength = 0.25,
  newSeed?: number
): Promise<ExplorationVariation> {
  const strength = Math.max(0, Math.min(2, mutationStrength));
  const seed = Math.round(newSeed ?? variation.seed + 101);
  const rng = mulberry32(hashSeed(seed, 'mutate'));
  const mutatedParams = cloneDocument(variation.params);

  for (const [key, val] of Object.entries(mutatedParams)) {
    if (typeof val === 'number' && Number.isFinite(val)) {
      const deltaScale = Math.max(1, Math.abs(val)) * strength;
      const offset = (rng() * 2 - 1) * deltaScale;
      const next = val + offset;
      mutatedParams[key] = Number.isInteger(val) && Math.abs(val) >= 2
        ? Math.max(1, Math.round(next))
        : next;
    } else if (isColorRgba(val)) {
      const jitter = (c: number) => clamp01(c + (rng() * 2 - 1) * 0.25 * strength);
      mutatedParams[key] = {
        r: jitter(val.r),
        g: jitter(val.g),
        b: jitter(val.b),
        a: val.a,
      };
    }
  }

  const evalRes = await evaluateExplorationTarget(
    variation.target,
    mutatedParams,
    seed
  );

  return {
    id: `var_${seed}_mut`,
    index: variation.index,
    seed,
    params: mutatedParams,
    target: cloneDocument(variation.target),
    nodes: evalRes.nodes,
    summary: {
      count: evalRes.nodes.length,
      bounds: evalRes.bounds,
      dominantColors: evalRes.dominantColors,
    },
  };
}

/**
 * Smoothly interpolates parameters and colors between two ExplorationVariations at t in [0, 1].
 */
export async function interpolateExplorationVariations(
  a: ExplorationVariation,
  b: ExplorationVariation,
  t: number
): Promise<ExplorationVariation> {
  const alpha = clamp01(t);
  const blendedParams: Record<string, unknown> = {};
  const keys = new Set([...Object.keys(a.params), ...Object.keys(b.params)]);

  for (const key of keys) {
    const va = a.params[key];
    const vb = b.params[key];
    if (typeof va === 'number' && typeof vb === 'number') {
      const lerpVal = va + (vb - va) * alpha;
      blendedParams[key] =
        Number.isInteger(va) &&
        Number.isInteger(vb) &&
        Math.abs(vb - va) >= 2
          ? Math.round(lerpVal)
          : lerpVal;
    } else if (isColorRgba(va) && isColorRgba(vb)) {
      blendedParams[key] = interpolateColors(va, vb, alpha, 'oklab');
    } else {
      blendedParams[key] = cloneDocument(alpha < 0.5 ? (va ?? vb) : (vb ?? va));
    }
  }

  const seed = Math.round(a.seed + (b.seed - a.seed) * alpha);
  const target = alpha < 0.5 ? a.target : b.target;
  const evalRes = await evaluateExplorationTarget(target, blendedParams, seed);

  return {
    id: `var_${seed}_lerp_${Math.round(alpha * 100)}`,
    index: alpha < 0.5 ? a.index : b.index,
    seed,
    params: blendedParams,
    target: cloneDocument(target),
    nodes: evalRes.nodes,
    summary: {
      count: evalRes.nodes.length,
      bounds: evalRes.bounds,
      dominantColors: evalRes.dominantColors,
    },
  };
}

/**
 * Builds DocOp[] to insert an ExplorationVariation into a document parent container.
 */
export function createVariationInsertionOps(
  doc: DocumentState | Pick<DocumentState, 'nodes'>,
  parentId: NodeId,
  variation: ExplorationVariation,
  position: Point = { x: 0, y: 0 }
): DocOp[] {
  const parent = doc.nodes[parentId];
  if (!parent) return [];

  const width = Math.max(1, variation.target.width ?? variation.summary.bounds.width ?? 480);
  const height = Math.max(1, variation.target.height ?? variation.summary.bounds.height ?? 480);

  if (variation.target.kind === 'PROCEDURAL') {
    const node: ProceduralNode = {
      ...createBaseNodeFields('PROCEDURAL', {
        id: createNodeId(),
        name: `Variation ${variation.index + 1} (${variation.target.generatorType})`,
        parentId,
        transform: [1, 0, 0, 1, position.x, position.y],
        size: { width, height },
      }),
      generatorType: variation.target.generatorType,
      seed: variation.seed,
      params: cloneDocument(variation.params),
      lockSeed: true,
      outputSummary: {
        count: variation.summary.count,
        bounds: cloneDocument(variation.summary.bounds),
      },
    };
    return [{ op: 'create_node', parentId, node }];
  }

  const node: NodeGraphNode = {
    ...createBaseNodeFields('NODE_GRAPH', {
      id: createNodeId(),
      name: `Variation ${variation.index + 1} (Node Graph)`,
      parentId,
      transform: [1, 0, 0, 1, position.x, position.y],
      size: { width, height },
    }),
    graph: cloneDocument(variation.target.graph),
    exposedParams: cloneDocument(variation.params),
    seed: variation.seed,
    outputSummary: {
      count: variation.summary.count,
      bounds: cloneDocument(variation.summary.bounds),
    },
  };
  return [{ op: 'create_node', parentId, node }];
}
