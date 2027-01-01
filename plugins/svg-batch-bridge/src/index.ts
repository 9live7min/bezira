import type { PluginBatchOp, PluginUiMessage, VectorPluginApi } from '@vector/plugin-sdk';

declare const vector: VectorPluginApi;

interface SvgSnippetInput {
  name?: string;
  d: string;
  fill?: string | null;
  stroke?: string | { color: string; weight?: number } | null;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

interface SvgBridgePayload {
  nodeIds?: string[];
  snippets?: SvgSnippetInput[];
  frameName?: string;
  x?: number;
  y?: number;
}

const DEFAULT_SNIPPETS: SvgSnippetInput[] = [
  {
    name: 'Diamond Badge',
    d: 'M 40 0 L 80 40 L 40 80 L 0 40 Z',
    fill: '#38BDF8',
    stroke: { color: '#0284C7', weight: 2 },
    x: 24,
    y: 24,
  },
  {
    name: 'Ribbon Wave',
    d: 'M 0 40 C 30 0, 70 80, 100 40',
    fill: null,
    stroke: { color: '#F472B6', weight: 4 },
    x: 136,
    y: 24,
  },
];

function importSnippets(payload: SvgBridgePayload = {}) {
  const doc = vector.getDocInfo();
  const snippets =
    Array.isArray(payload.snippets) && payload.snippets.length > 0
      ? payload.snippets
      : DEFAULT_SNIPPETS;

  const frameId = vector.createFrame({
    parentId: doc.activePageId,
    name: payload.frameName ?? 'SVG Snippet Sheet',
    x: payload.x ?? 80,
    y: payload.y ?? 80,
    width: Math.max(280, snippets.length * 140),
    height: 160,
    fill: '#0F172A',
    clipContent: true,
    pluginData: {
      'vector.svg-batch-bridge': { importedCount: snippets.length, svgReady: true },
    },
  });

  const ops: PluginBatchOp[] = snippets.map((snip, idx) => ({
    type: 'create_path',
    input: {
      parentId: frameId,
      name: snip.name ?? `SVG Path ${idx + 1}`,
      svgPath: snip.d,
      x: snip.x ?? 24 + idx * 120,
      y: snip.y ?? 24,
      ...(snip.width !== undefined ? { width: snip.width } : {}),
      ...(snip.height !== undefined ? { height: snip.height } : {}),
      fill: snip.fill === undefined ? '#38BDF8' : snip.fill,
      ...(snip.stroke !== undefined && snip.stroke !== null
        ? { stroke: snip.stroke }
        : {}),
    },
  }));

  const batch = vector.commitBatch('SVG Batch Bridge: Import Snippets', ops);
  vector.setSelection([frameId]);

  return {
    frameId,
    importedCount: batch.createdNodeIds.length,
    createdNodeIds: batch.createdNodeIds,
  };
}

function prepareAndExport(payload: SvgBridgePayload = {}) {
  const doc = vector.getDocInfo();
  const selection = vector.getSelection();
  let targetIds =
    Array.isArray(payload.nodeIds) && payload.nodeIds.length > 0
      ? payload.nodeIds
      : selection;

  if (targetIds.length === 0) {
    targetIds = vector.queryNodes({ maxDepth: 1, limit: 200 }).map((n) => n.id);
  }

  let createdFrameId: string | undefined;
  if (targetIds.length === 0) {
    const imported = importSnippets(payload);
    createdFrameId = imported.frameId;
    targetIds = [imported.frameId];
  } else {
    const ops: PluginBatchOp[] = [];
    for (const id of targetIds) {
      const node = vector.getNode(id);
      if (!node) continue;
      const existingPluginData = node.pluginData ?? {};
      ops.push({
        type: 'update_node',
        nodeId: id,
        patch: {
          pluginData: {
            ...existingPluginData,
            'vector.svg-batch-bridge': {
              svgReady: true,
              normalizedForExport: true,
            },
          },
        },
      });
    }
    if (ops.length > 0) {
      vector.commitBatch('SVG Batch Bridge: Normalize Export Targets', ops);
    }
  }

  const exportResult = vector.requestExport({
    format: 'SVG',
    nodeIds: targetIds,
  });

  return {
    ...(createdFrameId ? { frameId: createdFrameId } : {}),
    targetIds,
    exportResult,
  };
}

export function run(command = 'prepare-export', payload: SvgBridgePayload = {}) {
  if (command === 'import-snippets') {
    return importSnippets(payload);
  }
  return prepareAndExport(payload);
}

export function onUiMessage(msg: PluginUiMessage<SvgBridgePayload>) {
  if (msg.type === 'import-snippets') {
    const res = importSnippets(msg.payload ?? {});
    vector.ui.postMessage('snippets-imported', res, msg.requestId);
    return res;
  }
  if (msg.type === 'prepare-export') {
    const res = prepareAndExport(msg.payload ?? {});
    vector.ui.postMessage('svg-exported', res, msg.requestId);
    return res;
  }
  return undefined;
}
