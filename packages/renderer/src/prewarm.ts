import {
  createBaseNodeFields,
  type BooleanOpNode,
  type DocumentState,
  type NodeGraphNode,
  type NodeId,
  type ProceduralNode,
  type SceneNode,
  type TransientRenderCache,
  type VectorNetwork,
  type VectorPathNode,
} from '@vector/core-doc';
import {
  applyWarpModifier,
  evaluateBooleanNode,
  getVectorNetworkBounds,
  outlineStrokeToVectorNetwork,
} from '@vector/geometry';
import {
  computeNodeSourceHash,
  computeStrokeOutlineHash,
  computeWarpHash,
  resolveBooleanEffectivePaints,
} from './cache-keys.js';

export { evaluateBooleanNode } from '@vector/geometry';

export interface PrewarmOptions {
  pageId?: NodeId;
  evaluateProcedural?: (
    node: ProceduralNode
  ) => Promise<SceneNode[]> | SceneNode[];
  evaluateNodeGraph?: (
    node: NodeGraphNode
  ) => Promise<SceneNode[]> | SceneNode[];
}

function estimateSceneNodesBytes(nodes: readonly SceneNode[]): number {
  let total = 256;
  for (const n of nodes) {
    if (n.type === 'VECTOR_PATH') {
      total +=
        256 + n.network.vertices.length * 48 + n.network.segments.length * 64;
    } else {
      total += 320;
    }
  }
  return total;
}

function collectReachableNodeIds(
  doc: DocumentState,
  rootId: NodeId
): NodeId[] {
  const result: NodeId[] = [];
  const visited = new Set<NodeId>();
  const stack: NodeId[] = [rootId];

  while (stack.length > 0) {
    const id = stack.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const node = doc.nodes[id];
    if (!node) continue;
    result.push(id);
    for (let i = node.childIds.length - 1; i >= 0; i -= 1) {
      stack.push(node.childIds[i]!);
    }
  }

  return result;
}

/**
 * Evaluates a BOOLEAN_OP node via PathKit and wraps the resulting VectorNetwork
 * as a synthetic VectorPathNode[] ready for TransientRenderCache.
 */
export async function evaluateBooleanNodeToSceneNodes(
  doc: DocumentState,
  nodeId: NodeId,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  cache?: TransientRenderCache<any>
): Promise<SceneNode[]> {
  const node = doc.nodes[nodeId];
  if (!node || node.type !== 'BOOLEAN_OP') {
    return [];
  }

  const sourceHash = computeNodeSourceHash(doc, node);
  if (cache) {
    const existing = cache.get(node.id, sourceHash);
    if (Array.isArray(existing)) {
      return existing as SceneNode[];
    }
  }

  const network = await evaluateBooleanNode(doc, node.id);
  if (!network || network.regions.length === 0) {
    if (cache) {
      cache.set(node.id, sourceHash, [], 128);
    }
    return [];
  }

  const bounds = getVectorNetworkBounds(network);
  const { fills, strokes } = resolveBooleanEffectivePaints(
    doc,
    node as BooleanOpNode
  );
  const fillRule = network.regions[0]?.fillRule ?? 'evenodd';

  const synth: VectorPathNode = {
    ...createBaseNodeFields('VECTOR_PATH', {
      id: `${node.id}__bool_eval`,
      name: `${node.name} (Evaluated)`,
      parentId: node.id,
      transform: [1, 0, 0, 1, 0, 0],
      size: {
        width: Math.max(1, bounds.width),
        height: Math.max(1, bounds.height),
      },
      fills,
      strokes,
    }),
    network,
    fillRule,
  };

  const out: SceneNode[] = [synth];
  if (cache) {
    const estimatedBytes = Math.max(
      512,
      network.vertices.length * 64 + network.segments.length * 96
    );
    cache.set(node.id, sourceHash, out, estimatedBytes);
  }
  return out;
}

/**
 * Pre-evaluates asynchronous PathKit-backed geometries (BOOLEAN_OP nodes,
 * WarpModifier networks, and variable-width stroke outlines) into TransientRenderCache
 * so synchronous renderDocumentToContext passes execute without async stalls.
 */
export async function prewarmDocumentRenderCache(
  doc: DocumentState,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  cache: TransientRenderCache<any>,
  options: PrewarmOptions = {}
): Promise<void> {
  const nodeIds = options.pageId
    ? collectReachableNodeIds(doc, options.pageId)
    : Object.keys(doc.nodes);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const anyCache = cache as TransientRenderCache<any>;

  for (const nodeId of nodeIds) {
    const node = doc.nodes[nodeId];
    if (!node || !node.visible) continue;

    if (node.type === 'BOOLEAN_OP') {
      await evaluateBooleanNodeToSceneNodes(doc, node.id, anyCache);
      continue;
    }

    if (node.type === 'PROCEDURAL' && options.evaluateProcedural) {
      const sourceHash = computeNodeSourceHash(doc, node);
      if (!anyCache.has(node.id, sourceHash)) {
        const generated = await options.evaluateProcedural(node);
        const items = Array.isArray(generated) ? generated : [];
        anyCache.set(node.id, sourceHash, items, estimateSceneNodesBytes(items));
      }
      continue;
    }

    if (node.type === 'NODE_GRAPH' && options.evaluateNodeGraph) {
      const sourceHash = computeNodeSourceHash(doc, node);
      if (!anyCache.has(node.id, sourceHash)) {
        const generated = await options.evaluateNodeGraph(node);
        const items = Array.isArray(generated) ? generated : [];
        anyCache.set(node.id, sourceHash, items, estimateSceneNodesBytes(items));
      }
      continue;
    }

    if (node.type === 'VECTOR_PATH') {
      let effectiveNet: VectorNetwork = node.network;
      if (node.warpModifier) {
        const warpHash = computeWarpHash(node);
        const cachedWarp = anyCache.get(node.id, warpHash) as
          | VectorNetwork
          | undefined;
        if (cachedWarp && Array.isArray(cachedWarp.vertices)) {
          effectiveNet = cachedWarp;
        } else {
          effectiveNet = applyWarpModifier(node.network, node.warpModifier);
          anyCache.set(
            node.id,
            warpHash,
            effectiveNet,
            Math.max(
              512,
              effectiveNet.vertices.length * 64 +
                effectiveNet.segments.length * 96
            )
          );
        }
      }

      for (const stroke of node.strokes) {
        if (
          !stroke.visible ||
          stroke.weight <= 0 ||
          !stroke.widthProfile ||
          stroke.widthProfile.length === 0
        ) {
          continue;
        }
        const strokeHash = computeStrokeOutlineHash(
          node,
          stroke,
          node.warpModifier
        );
        if (anyCache.has(node.id, strokeHash)) {
          continue;
        }
        const outlined = await outlineStrokeToVectorNetwork(
          effectiveNet,
          stroke.weight,
          stroke.cap,
          stroke.join,
          stroke.miterLimit,
          stroke.widthProfile
        );
        anyCache.set(
          node.id,
          strokeHash,
          outlined,
          Math.max(
            512,
            outlined.vertices.length * 64 + outlined.segments.length * 96
          )
        );
      }
    }
  }
}
