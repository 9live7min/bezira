import {
  cloneDocument,
  createBaseNodeFields,
  createNodeId,
  type DocOp,
  type DocumentState,
  type GeneratorType,
  type GroupNode,
  type NodeId,
  type ProceduralNode,
  type SceneNode,
  type TransactionResult,
} from '@vector/core-doc';
import { generateFlowField } from './flow-field.js';
import { GEOMETRY_GENERATORS } from './geometry-generators.js';
import { GRADIENT_GENERATORS } from './gradient-art.js';
import { getGeneratorDefaultParams } from './registry.js';
import type {
  ConvertProceduralOptions,
  EvaluateProceduralOptions,
  ProceduralEvalContext,
  RgbaImageSampler,
  RgbaSampleSource,
} from './types.js';

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b)
  );
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
    .join(',')}}`;
}

function getImageSamplerTag(
  sampler: RgbaSampleSource | RgbaImageSampler | undefined
): string {
  if (!sampler) return '';
  if (typeof sampler === 'function') return ':fn';
  if ('id' in sampler && sampler.id) return `:img=${sampler.id}`;
  if ('data' in sampler) {
    return `:buf=${sampler.width}x${sampler.height}:${sampler.data.byteLength}`;
  }
  return ':sampler';
}

export function computeProceduralSourceHash(
  node: Pick<ProceduralNode, 'generatorType' | 'seed' | 'params' | 'size'>,
  imageSampler?: RgbaSampleSource | RgbaImageSampler
): string {
  const w = Math.max(1, node.size.width);
  const h = Math.max(1, node.size.height);
  return `proc:${node.generatorType}:${node.seed}:${w}x${h}:${stableStringify(
    node.params ?? {}
  )}${getImageSamplerTag(imageSampler)}`;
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

/**
 * Evaluates a generator by GeneratorType directly from context.
 */
export function evaluateGenerator(
  generatorType: GeneratorType,
  ctx: ProceduralEvalContext
): SceneNode[] {
  const defaults = getGeneratorDefaultParams(generatorType);
  const mergedCtx: ProceduralEvalContext = {
    ...ctx,
    width: Math.max(1, ctx.width),
    height: Math.max(1, ctx.height),
    params: { ...defaults, ...(ctx.params ?? {}) },
  };

  if (generatorType in GEOMETRY_GENERATORS) {
    const fn = GEOMETRY_GENERATORS[generatorType as keyof typeof GEOMETRY_GENERATORS];
    return fn(mergedCtx);
  }
  if (generatorType in GRADIENT_GENERATORS) {
    const fn = GRADIENT_GENERATORS[generatorType as keyof typeof GRADIENT_GENERATORS];
    return fn(mergedCtx);
  }
  if (generatorType === 'flowField' || generatorType === 'particleSystem') {
    return generateFlowField(mergedCtx);
  }

  return [];
}

/**
 * Evaluates a ProceduralNode into transient SceneNode[] using optional TransientRenderCache.
 * Never mutates DocumentStore or the input node.
 */
export function evaluateProceduralNode(
  node: ProceduralNode,
  options: EvaluateProceduralOptions = {}
): SceneNode[] {
  if (!node.visible) {
    return [];
  }

  const sourceHash = computeProceduralSourceHash(node, options.imageSampler);
  if (options.cache) {
    const cached = options.cache.get(node.id, sourceHash);
    if (Array.isArray(cached)) {
      return cached;
    }
  }

  const rawNodes = evaluateGenerator(node.generatorType, {
    width: Math.max(1, node.size.width),
    height: Math.max(1, node.size.height),
    seed: node.seed,
    params: node.params ?? {},
    nodeId: node.id,
    imageSampler: options.imageSampler,
  });

  const scopedNodes: SceneNode[] = rawNodes.map((child, idx) => ({
    ...child,
    id: `${node.id}__${child.id || idx}`,
    parentId: node.id,
  }));

  if (options.cache) {
    options.cache.set(
      node.id,
      sourceHash,
      scopedNodes,
      estimateNodesBytes(scopedNodes)
    );
  }

  return scopedNodes;
}

export type DocumentLike = DocumentState | Pick<DocumentState, 'nodes'>;

/**
 * Generates DocOp[] that materialize a ProceduralNode into an editable GROUP + child
 * VECTOR_PATH / SHAPE layers inside DocumentStore.
 */
export function convertProceduralToEditableLayersOps(
  doc: DocumentLike,
  nodeId: NodeId,
  options: ConvertProceduralOptions = {}
): DocOp[] {
  const procNode = doc.nodes[nodeId];
  if (!procNode || procNode.type !== 'PROCEDURAL' || !procNode.parentId) {
    return [];
  }

  const parent = doc.nodes[procNode.parentId];
  if (!parent) {
    return [];
  }

  // Evaluate even if lockSeed/cache applies; materialize visible output
  const evalNode: ProceduralNode = procNode.visible
    ? procNode
    : { ...procNode, visible: true };
  const generated = evaluateProceduralNode(evalNode, {
    cache: options.cache,
    imageSampler: options.imageSampler,
  });

  const groupId = createNodeId();
  const groupNode: GroupNode = {
    ...createBaseNodeFields('GROUP', {
      id: groupId,
      name: options.groupName ?? `${procNode.name} (Editable)`,
      parentId: procNode.parentId,
      childIds: [],
      visible: procNode.visible,
      locked: procNode.locked,
      opacity: procNode.opacity,
      blendMode: procNode.blendMode,
      transform: [...procNode.transform],
      transformOrigin: { ...procNode.transformOrigin },
      size: { ...procNode.size },
      constraints: { ...procNode.constraints },
      effects: cloneDocument(procNode.effects),
    }),
  };

  const rawIdx = parent.childIds.indexOf(procNode.id);
  const baseIdx = rawIdx >= 0 ? rawIdx : parent.childIds.length;
  const insertIdx = options.keepGeneratorInstance ? baseIdx + 1 : baseIdx;

  const ops: DocOp[] = [
    {
      op: 'create_node',
      parentId: procNode.parentId,
      index: insertIdx,
      node: groupNode,
    },
  ];

  for (const child of generated) {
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

  if (!options.keepGeneratorInstance) {
    ops.push({
      op: 'delete_node',
      nodeId: procNode.id,
    });
  }

  return ops;
}

export interface DocumentStoreLike {
  getState(): DocumentState;
  dispatch(tx: {
    txId: string;
    actor: 'human' | 'mcp' | 'script' | 'plugin' | 'system';
    label: string;
    ops: DocOp[];
  }): TransactionResult;
}

/**
 * Convenience helper to convert a PROCEDURAL node into editable layers via DocumentStore.dispatch.
 */
export function convertProceduralToEditableLayers(
  store: DocumentStoreLike,
  nodeId: NodeId,
  options: ConvertProceduralOptions = {}
): TransactionResult {
  const state = store.getState();
  const ops = convertProceduralToEditableLayersOps(state, nodeId, options);
  return store.dispatch({
    txId: `proc_convert_${createNodeId()}`,
    actor: 'system',
    label: 'Convert Procedural Layer to Editable Layers',
    ops,
  });
}
