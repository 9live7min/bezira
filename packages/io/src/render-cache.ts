import { TransientRenderCache, type DocumentState, type NodeId, type SceneNode } from '@vector/core-doc';
import { evaluateVisualNodeGraph } from '@vector/node-graph';
import { evaluateProceduralNode } from '@vector/procedural';
import { prewarmDocumentRenderCache } from '@vector/renderer';

export async function prepareExportCache<T = SceneNode[]>(
  doc: DocumentState,
  pageId: NodeId,
  cache = new TransientRenderCache<T>()
): Promise<TransientRenderCache<T>> {
  await prewarmDocumentRenderCache(doc, cache, {
    pageId,
    evaluateProcedural: evaluateProceduralNode,
    evaluateNodeGraph: async (node) => {
      const result = await evaluateVisualNodeGraph(node.graph, {
        doc,
        nodeId: node.id,
        exposedParams: node.exposedParams,
        seed: node.seed,
        width: Math.max(1, node.size.width),
        height: Math.max(1, node.size.height),
      });
      return result.nodes;
    },
  });
  return cache;
}
