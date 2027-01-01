import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  SubscribeRequestSchema,
  UnsubscribeRequestSchema,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';
import {
  AutoLayoutConfigSchema,
  BlendModeSchema,
  cloneDocument,
  createEmptyDocument,
  ExperimentalTypeSpecSchema,
  VectorPathNodeSchema,
  ComponentPropertyDefSchema,
  ConstraintsSpecSchema,
  createBaseNodeFields,
  createNodeId,
  DocOpSchema,
  GeneratorTypeSchema,
  PointSchema,
  PrintTextureKindSchema,
  VariableAliasSchema,
  VariableScopeSchema,
  VisualNodeGraphSchema,
  type AiAnnotationItem,
  type ConflictPolicy,
  type DocOp,
  type DocumentState,
  type GroupNode,
  type Matrix2D,
  type NodeId,
  type NodeType,
  type PageNode,
  type Rect,
  type SceneNode,
} from '@vector/core-doc';
import {
  createComponentOps,
  createComponentSetOps,
  detachInstanceOps,
  instantiateComponentOps,
  setInstanceOverrideOps,
  setNodeActiveModeOps,
} from '@vector/design-system';
import { PRINT_TEXTURE_CATALOG } from '@vector/effects';
import {
  alignNodes,
  getVectorNetworkBounds,
  shapeNodeToVectorNetwork,
  transformVectorNetwork,
  simplifyVectorNetwork,
  smoothVectorNetwork,
  offsetVectorNetwork,
  outlineStrokeToVectorNetwork,
  reverseVectorNetwork,
  computeNodeWorldBounds,
  distributeNodes,
  getNodeWorldMatrix,
  invertMatrix,
  multiplyMatrices,
  tidyUpSelection,
} from '@vector/geometry';
import {
  createSvgImportOps,
  exportCssVariables,
  importSvgToNodes,
} from '@vector/io';
import { exportNodesToFormat, type ExportFormat } from '@vector/io/node';
import {
  convertNodeGraphToEditableLayersOps,
  createVariationInsertionOps,
  evaluateVisualNodeGraph,
  listNodeGraphTemplates,
  runLocalExplorationBatch,
  type ExplorationTarget,
} from '@vector/node-graph';
import {
  convertProceduralToEditableLayersOps,
  evaluateProceduralNode,
  getGeneratorCatalog,
  listGeneratorsByCategory,
} from '@vector/procedural';
import { loadGfxProjFile, saveGfxProjFile } from '@vector/storage/node';
import {
  defaultFontRegistry,
  EXPERIMENTAL_TYPE_MODES,
} from '@vector/typography';
import { z } from 'zod';
import {
  AuditLogger,
  sanitizeAuditObject,
  sanitizeAuditString,
} from './audit-log.js';
import {
  buildCreateArtboardRefOps,
  buildCreateStitchedArtboardOps,
} from './artboard-ref-tools.js';
import { LocalDocumentBackend } from './local-backend.js';
import {
  applyOpsToDocDraft,
  buildBooleanOperationOps,
  buildFrameNode,
  buildImageNodeAndAsset,
  buildNodeGraphNode,
  buildNodePatch,
  buildPathNode,
  buildProceduralNode,
  buildShapeNode,
  buildTextNode,
  collectSubtreeNodeIds,
  computeOutputSummaryFromNodes,
  mergeImageAdjustmentsInput,
  normalizeAutoLayoutInput,
  normalizeConstraintsInput,
  normalizeFillsInput,
  normalizePrintTextureLayersInput,
  normalizeStrokesInput,
  projectNodeFields,
  queryDocumentNodes,
  resolveCollectionAndMode,
  resolveNodeGraphTemplateByNameOrId,
  upsertVariableWithCollectionOps,
} from './node-helpers.js';
import { createPage, experimentalTypeSchemas, gridInput, gridOp, listAssets, maskOp, nodeGraphCatalog } from './capabilities.js';
import { registerVectorPrompts } from './prompts.js';
import {
  isToolEnabledForProfile,
  parseMcpProfile,
  type McpProfile,
} from './profile.js';
import { registerVectorResources } from './resources.js';
import { executeUseDesign } from './sandbox/use-design.js';
import { assertAllowedOutputPath } from './security.js';
import type { McpBackend, StagedTransaction } from './types.js';

export interface CreateVectorMcpServerOptions {
  backend?: McpBackend;
  auditLogger?: AuditLogger;
  allowedOutputDirs?: string[];
  serverName?: string;
  serverVersion?: string;
  profile?: McpProfile;
}

const NodeTypeZod = z.enum([
  'DOCUMENT',
  'PAGE',
  'FRAME',
  'SECTION',
  'GROUP',
  'BOOLEAN_OP',
  'SHAPE',
  'VECTOR_PATH',
  'TEXT',
  'IMAGE',
  'COMPONENT',
  'COMPONENT_SET',
  'INSTANCE',
  'PROCEDURAL',
  'NODE_GRAPH',
  'ARTBOARD_REF',
]);

const ConflictPolicyZod = z.enum(['STRICT', 'NODE_LEVEL', 'FORCE']);
const LayoutSizingZod = z.enum(['FIXED', 'HUG', 'FILL']);
const LayoutAlignZod = z.enum(['MIN', 'CENTER', 'MAX', 'STRETCH', 'INHERIT']);
const LayoutPositioningZod = z.enum(['AUTO', 'ABSOLUTE']);
const PartialAutoLayoutZod = AutoLayoutConfigSchema.partial().extend({
  padding: z.number().optional(),
});

function jsonTextResult(data: unknown, isError = false): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(data, null, 2),
      },
    ],
    ...(isError ? { isError: true } : {}),
  };
}

function errorTextResult(message: string, details?: unknown): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: details ? JSON.stringify({ error: message, details }, null, 2) : message,
      },
    ],
    isError: true,
  };
}

function cloneSubtreeWithFreshIds(
  doc: DocumentState,
  rootId: NodeId,
  newParentId: NodeId,
  offsetX: number,
  offsetY: number
): { rootNewId: NodeId; ops: DocOp[] } {
  const ops: DocOp[] = [];
  const idMap = new Map<NodeId, NodeId>();

  const collectAndMap = (id: NodeId): void => {
    const node = doc.nodes[id];
    if (!node) return;
    idMap.set(id, createNodeId());
    for (const cid of node.childIds) {
      collectAndMap(cid);
    }
  };
  collectAndMap(rootId);

  const emitPreOrder = (oldId: NodeId, parentId: NodeId, isRoot: boolean): void => {
    const orig = doc.nodes[oldId];
    if (!orig) return;
    const newId = idMap.get(oldId)!;
    const cloned = cloneDocument(orig);
    cloned.id = newId;
    cloned.parentId = parentId;
    cloned.childIds = [];
    if (isRoot) {
      cloned.name = `${orig.name} Copy`;
      cloned.transform = [
        orig.transform[0],
        orig.transform[1],
        orig.transform[2],
        orig.transform[3],
        orig.transform[4] + offsetX,
        orig.transform[5] + offsetY,
      ];
    }
    ops.push({
      op: 'create_node',
      parentId,
      node: cloned,
    });
    for (const cid of orig.childIds) {
      emitPreOrder(cid, newId, false);
    }
  };

  emitPreOrder(rootId, newParentId, true);
  return { rootNewId: idMap.get(rootId)!, ops };
}

export function createVectorMcpServer(
  options: CreateVectorMcpServerOptions = {}
): McpServer {
  const backend: McpBackend = options.backend ?? new LocalDocumentBackend();
  const auditLogger = options.auditLogger ?? new AuditLogger();
  const allowedOutputDirs = options.allowedOutputDirs;
  const profile: McpProfile =
    options.profile !== undefined
      ? parseMcpProfile(options.profile, 'profile')
      : 'full';
  const stagedTransactions = new Map<string, StagedTransaction>();
  function workingDocument(txId?: string, docId?: string): DocumentState {
    if (!txId) return backend.getDocumentState(docId);
    const staged = stagedTransactions.get(txId);
    if (!staged) throw new Error(`Staged transaction "${txId}" not found.`);
    if (docId && docId !== staged.docId) throw new Error('Transaction belongs to a different document.');
    return staged.workingDoc;
  }

  const server = new McpServer(
    {
      name: options.serverName ?? 'vector-mcp-server',
      version: options.serverVersion ?? '0.1.0',
    },
    {
      capabilities: {
        tools: { listChanged: true },
        resources: { listChanged: true, subscribe: true },
        prompts: { listChanged: true },
        logging: {},
      },
    }
  );

  const origRegisterTool = server.registerTool.bind(server);
  server.registerTool = ((
    name: string,
    config: unknown,
    cb: unknown
  ) => {
    if (!isToolEnabledForProfile(name, profile)) {
      return undefined as never;
    }
    return (origRegisterTool as (...args: unknown[]) => unknown)(name, config, cb);
  }) as typeof server.registerTool;

  const subscribedResourceUris = new Set<string>();
  let changeSubscriptionActive = false;

  server.server.setRequestHandler(SubscribeRequestSchema, async (req) => {
    subscribedResourceUris.add(req.params.uri);
    return {};
  });

  server.server.setRequestHandler(UnsubscribeRequestSchema, async (req) => {
    subscribedResourceUris.delete(req.params.uri);
    return {};
  });

  const unsubBackendChanges = backend.subscribeChanges((delta) => {
    if (!server.isConnected()) return;
    if (!changeSubscriptionActive && subscribedResourceUris.size === 0) return;

    const urisToNotify = new Set<string>(subscribedResourceUris);
    if (changeSubscriptionActive && urisToNotify.size === 0) {
      urisToNotify.add('vector://document/summary');
      urisToNotify.add('vector://document/history');
      urisToNotify.add('vector://document/variables');
    }

    for (const uri of urisToNotify) {
      void server.server.sendResourceUpdated({ uri }).catch(() => {
        // Ignore transport close races
      });
    }
    void delta;
  });

  const origServerClose = server.close.bind(server);
  server.close = async () => {
    unsubBackendChanges();
    await origServerClose();
  };

  const wrapTool = <TArgs>(
    toolName: string,
    handler: (args: TArgs) => Promise<CallToolResult> | CallToolResult
  ) => {
    return async (args: TArgs): Promise<CallToolResult> => {
      const start = Date.now();
      const sanitizedSummary = sanitizeAuditString(
        JSON.stringify(sanitizeAuditObject(args ?? {}))
      ).slice(0, 240);
      try {
        await backend.ensureLiveConnection?.();
        const res = await handler(args);
        auditLogger.record({
          actor: 'mcp',
          tool: toolName,
          docId: backend.getActiveDocId(),
          durationMs: Date.now() - start,
          ok: !res.isError,
          summary: sanitizedSummary,
          ...(res.isError
            ? {
                error:
                  res.content[0]?.type === 'text'
                    ? res.content[0].text.slice(0, 300)
                    : 'Tool error',
              }
            : {}),
        });
        return res;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        auditLogger.record({
          actor: 'mcp',
          tool: toolName,
          docId: backend.getActiveDocId(),
          durationMs: Date.now() - start,
          ok: false,
          summary: sanitizedSummary,
          error: message,
        });
        return errorTextResult(message);
      }
    };
  };

  // Helper: either stage ops into an active begin_transaction buffer or dispatch immediately
  const commitOrStageOps = async (params: {
    txId?: string;
    label: string;
    ops: DocOp[];
    baseVersion?: number;
    conflictPolicy?: ConflictPolicy;
    docId?: string;
  }) => {
    if (params.txId) {
      const staged = stagedTransactions.get(params.txId);
      if (!staged) {
        return {
          ok: false as const,
          error: {
            code: 'TRANSACTION_NOT_FOUND',
            message: `Staged transaction "${params.txId}" not found.`,
          },
        };
      }
      if (staged.committing) throw new Error('Transaction commit is in progress.');
      const draft = cloneDocument(workingDocument(params.txId, params.docId));
      applyOpsToDocDraft(draft, params.ops);
      staged.workingDoc = draft;
      staged.ops.push(...params.ops);
      return {
        ok: true as const,
        staged: true as const,
        txId: staged.txId,
        bufferedOps: staged.ops.length,
        version: staged.workingDoc.version,
      };
    }

    return backend.dispatch(
      {
        txId: `mcp_${createNodeId()}`,
        actor: 'mcp',
        label: params.label,
        ...(params.baseVersion !== undefined ? { baseVersion: params.baseVersion } : {}),
        conflictPolicy: params.conflictPolicy ?? 'NODE_LEVEL',
        ops: params.ops,
      },
      params.docId ?? backend.getActiveDocId()
    );
  };

  // =========================================================================
  // 17.1 Inspection & Navigation
  // =========================================================================

  const docTarget = { docId: z.string().optional(), txId: z.string().optional() };
  const editTarget = {
    ...docTarget,
    baseVersion: z.number().int().nonnegative().optional(),
    conflictPolicy: ConflictPolicyZod.optional(),
  };
  const readOnly = { readOnlyHint: true };

  server.registerTool('list_documents', {
    description: 'List open documents, their file paths and the active session.',
    inputSchema: {}, annotations: readOnly,
  }, wrapTool('list_documents', () => {
    const activeDocId = backend.getActiveDocId();
    const documents = backend.listOpenDocs().map((doc) => ({
      ...doc, isActive: doc.docId === activeDocId,
    }));
    return jsonTextResult({ activeDocId, documents, count: documents.length });
  }));

  server.registerTool('create_document', {
    description: 'Create an empty document. Set makeActive to false to keep the current document active.',
    inputSchema: { title: z.string().min(1).optional(), makeActive: z.boolean().optional() },
  }, wrapTool('create_document', async ({ title, makeActive }) => {
    const doc = createEmptyDocument(title);
    if (!backend.addDocument) return errorTextResult('Backend does not support document registration.');
    await backend.addDocument(doc, { makeActive });
    return jsonTextResult({ ok: true, docId: doc.id, activePageId: doc.activePageId, isActive: doc.id === backend.getActiveDocId() });
  }));

  server.registerTool('set_active_document', {
    description: 'Switch the active document by ID.',
    inputSchema: { docId: z.string().min(1) },
  }, wrapTool('set_active_document', async ({ docId }) => {
    await backend.setActiveDocId(docId);
    return jsonTextResult({ ok: true, docId, activeDocId: backend.getActiveDocId() });
  }));

  server.registerTool('open_document', {
    description: 'Load an allowlisted .gfxproj with its embedded assets and activate it.',
    inputSchema: { filePath: z.string().min(1) },
  }, wrapTool('open_document', async ({ filePath }) => {
    const policy = { allowedDirs: allowedOutputDirs, allowedExtensions: ['.gfxproj'] };
    const resolved = await assertAllowedOutputPath(filePath, policy);
    const realPath = await assertAllowedOutputPath(await fs.realpath(resolved), policy);
    const { document, assets } = await loadGfxProjFile(realPath);
    if (!backend.addDocument) return errorTextResult('Backend does not support document registration.');
    await backend.addDocument(document, { filePath: realPath, assets });
    return jsonTextResult({ ok: true, docId: document.id, filePath: realPath, assetCount: Object.keys(document.assets).length });
  }));

  server.registerTool('list_node_graph_catalog', {
    description: 'List every 2D graph operator with typed input and output sockets, labels and default inputs.',
    inputSchema: {}, annotations: readOnly,
  }, wrapTool('list_node_graph_catalog', () =>
    jsonTextResult({ count: nodeGraphCatalog.length, nodeGraphCatalog })
  ));

  server.registerTool('list_styles', {
    description: 'Read document shared styles including all paint, text, effect and grid values.',
    inputSchema: docTarget, annotations: readOnly,
  }, wrapTool('list_styles', ({ docId, txId }) => {
    const doc = workingDocument(txId, docId);
    const styles = Object.values(doc.styles);
    return jsonTextResult({ docId: doc.id, styles, count: styles.length });
  }));

  server.registerTool('list_assets', {
    description: 'Read asset metadata and byte availability.',
    inputSchema: docTarget, annotations: readOnly,
  }, wrapTool('list_assets', ({ docId, txId }) => {
    const doc = workingDocument(txId, docId);
    const bytes = { ...backend.getAssets(doc.id) };
    const pendingAssets = txId ? stagedTransactions.get(txId)?.pendingAssets : undefined;
    for (const asset of pendingAssets ?? []) {
      bytes[asset.assetId] = asset.bytes;
    }
    const assets = listAssets(doc, bytes);
    return jsonTextResult({ docId: doc.id, assets, count: assets.length });
  }));

  async function writeEdit(
    args: { docId?: string; txId?: string; baseVersion?: number; conflictPolicy?: ConflictPolicy },
    label: string, ops: DocOp[], fields: Record<string, unknown>
  ) {
    const res = await commitOrStageOps({ ...args, label, ops });
    if (!res.ok) return errorTextResult(res.error.message, res.error);
    return jsonTextResult({ ...res, ...fields });
  }

  server.registerTool('create_page', {
    description: 'Create a page and optionally activate it.',
    inputSchema: { ...editTarget, name: z.string().min(1).optional(), makeActive: z.boolean().optional() },
  }, wrapTool('create_page', async (args) => {
    const doc = workingDocument(args.txId, args.docId);
    const node = createPage(doc, args.name);
    const ops: DocOp[] = [{ op: 'create_node', parentId: doc.id, node }];
    if (args.makeActive) ops.push({ op: 'update_node', nodeId: doc.id, patch: { activePageId: node.id } });
    return writeEdit(args, 'Create page', ops, { pageId: node.id });
  }));

  server.registerTool('delete_page', {
    description: 'Delete a page and its contents. At least one page must remain.',
    inputSchema: { ...editTarget, pageId: z.string().min(1) },
  }, wrapTool('delete_page', async (args) => {
    const doc = workingDocument(args.txId, args.docId);
    if (!doc.pageIds.includes(args.pageId)) return errorTextResult('Page not found.');
    if (doc.pageIds.length <= 1) return errorTextResult('Cannot delete the last page.');
    return writeEdit(args, 'Delete page', [{ op: 'delete_node', nodeId: args.pageId }], { pageId: args.pageId });
  }));

  server.registerTool('set_mask', {
    description: 'Set or clear a node mask.',
    inputSchema: {
      ...editTarget, nodeId: z.string().min(1), isMask: z.boolean(),
      maskType: z.enum(['ALPHA', 'OUTLINE', 'LUMINANCE']).optional(),
    },
  }, wrapTool('set_mask', async (args) => {
    const doc = workingDocument(args.txId, args.docId);
    return writeEdit(args, 'Set mask', [maskOp(doc, args.nodeId, args.isMask, args.maskType)], { nodeId: args.nodeId });
  }));

  server.registerTool('set_layout_grids', {
    description: 'Replace layout grids on a frame, component or component set. Use an empty array to clear.',
    inputSchema: { ...editTarget, frameId: z.string().optional(), nodeId: z.string().optional(), grids: z.array(gridInput) },
  }, wrapTool('set_layout_grids', async (args) => {
    const doc = workingDocument(args.txId, args.docId);
    const nodeId = args.frameId ?? args.nodeId;
    if (!nodeId) return errorTextResult('Expected frameId or nodeId.');
    return writeEdit(args, 'Set layout grids', [gridOp(doc, nodeId, args.grids)], { nodeId });
  }));

  server.registerTool('set_experimental_typography', {
    description: 'Set a TEXT node typography mode, or pass null to clear. Defaults and parameters are in vector://catalog/capabilities and list_generators.',
    inputSchema: {
      ...editTarget, nodeId: z.string().min(1),
      mode: ExperimentalTypeSpecSchema.shape.mode.nullable().optional().describe('Use null to clear the mode.'),
      seed: z.number().optional().describe('Default seed is 0.'),
      params: ExperimentalTypeSpecSchema.shape.params.optional().describe(JSON.stringify(experimentalTypeSchemas)),
      experimental: ExperimentalTypeSpecSchema.partial({ seed: true, params: true }).nullable().optional(),
    },
  }, wrapTool('set_experimental_typography', async (args) => {
    const doc = workingDocument(args.txId, args.docId);
    if (doc.nodes[args.nodeId]?.type !== 'TEXT') return errorTextResult('Expected a TEXT node.');
    const spec = args.experimental === undefined ? args : args.experimental;
    const experimental = spec === null || spec.mode === null ? undefined
      : ExperimentalTypeSpecSchema.parse({ mode: spec.mode, seed: spec.seed ?? 0, params: spec.params ?? {} });
    return writeEdit(args, 'Set experimental typography', [
      { op: 'update_node', nodeId: args.nodeId, patch: { experimental } },
    ], { nodeId: args.nodeId, experimental: experimental ?? null });
  }));

  server.registerTool('edit_path', {
    description: 'Edit a vector path or convert a shape to a path. OFFSET uses distance, OUTLINE_STROKE uses the first visible stroke or strokeWidth.',
    inputSchema: {
      ...editTarget, nodeId: z.string().min(1),
      operation: z.enum(['SIMPLIFY', 'SMOOTH', 'OFFSET', 'OUTLINE_STROKE', 'REVERSE']),
      tolerance: z.number().positive().optional(), iterations: z.number().int().min(1).max(100).optional(),
      strength: z.number().min(0).max(1).optional(), distance: z.number().optional(),
      delta: z.number().optional(), offset: z.number().optional(), strokeWidth: z.number().positive().optional(),
      join: z.enum(['miter', 'round', 'bevel']).optional(),
    },
  }, wrapTool('edit_path', async (args) => {
    const doc = workingDocument(args.txId, args.docId);
    const node = doc.nodes[args.nodeId];
    if (!node || (node.type !== 'SHAPE' && node.type !== 'VECTOR_PATH') || !node.parentId) {
      return errorTextResult('Expected a SHAPE or VECTOR_PATH.');
    }
    let network = node.type === 'SHAPE' ? shapeNodeToVectorNetwork(node) : node.network;
    const stroke = node.strokes.find((s) => s.visible);
    switch (args.operation) {
      case 'SIMPLIFY': network = simplifyVectorNetwork(network, args.tolerance ?? 1); break;
      case 'SMOOTH': network = smoothVectorNetwork(network, args.iterations, args.strength); break;
      case 'OFFSET': network = await offsetVectorNetwork(network, args.distance ?? args.delta ?? args.offset ?? 1, args.join); break;
      case 'REVERSE': network = reverseVectorNetwork(network); break;
      case 'OUTLINE_STROKE':
        network = await outlineStrokeToVectorNetwork(network, args.strokeWidth ?? stroke?.weight ?? 1,
          stroke?.cap, stroke?.join, stroke?.miterLimit, stroke?.widthProfile);
        break;
    }
    if (!network.segments.length) return errorTextResult('Path edit produced empty geometry.');
    const bounds = getVectorNetworkBounds(network);
    const patch = {
      network: transformVectorNetwork(network, [1, 0, 0, 1, -bounds.x, -bounds.y]),
      transform: multiplyMatrices(node.transform, [1, 0, 0, 1, bounds.x, bounds.y]),
      size: { width: bounds.width, height: bounds.height },
      ...(args.operation === 'OUTLINE_STROKE' ? { strokes: [], fills: stroke?.paints ?? node.fills } : {}),
    };
    const ops: DocOp[] = [];
    if (node.type === 'SHAPE') {
      if (node.childIds.length) return errorTextResult('Cannot convert a shape containing children.');
      const parent = doc.nodes[node.parentId]!;
      const pathNode = VectorPathNodeSchema.parse({ ...node, ...patch, type: 'VECTOR_PATH', fillRule: 'nonzero' });
      ops.push({ op: 'delete_node', nodeId: node.id },
        { op: 'create_node', node: pathNode, parentId: parent.id, index: parent.childIds.indexOf(node.id) });
    } else {
      ops.push({ op: 'update_node', nodeId: node.id, patch });
    }
    return writeEdit(args, 'Edit path', ops, { nodeId: node.id, operation: args.operation });
  }));

  server.registerTool(
    'get_document_info',
    {
      title: 'Get Document Info',
      description: 'Return document metadata, version, active page, pages, and counts.',
      inputSchema: {
        txId: z.string().optional(),
        docId: z.string().optional().describe('Optional document ID (defaults to active doc)'),
      },
      annotations: { readOnlyHint: true },
    },
    wrapTool('get_document_info', ({ txId, docId }) => {
      const doc = workingDocument(txId, docId);
      const pages = doc.pageIds
        .map((pid) => doc.nodes[pid])
        .filter((p): p is PageNode => Boolean(p && p.type === 'PAGE'))
        .map((p) => ({
          id: p.id,
          name: p.name,
          childCount: p.childIds.length,
        }));

      return jsonTextResult({
        id: doc.id,
        title: doc.metadata.title,
        version: doc.version,
        activePageId: doc.activePageId,
        pages,
        nodeCount: Object.keys(doc.nodes).length,
        componentCount: doc.componentIds.length,
        styleCount: Object.keys(doc.styles).length,
        assetCount: Object.keys(doc.assets).length,
        openDocs: backend.listOpenDocs(),
        guiConnected: backend.hasConnectedGui?.() ?? false,
        variableCount: Object.keys(doc.variables).length,
        units: doc.metadata.units,
        liveDaemonConnected: backend.isLiveDaemonConnected(),
        metadata: doc.metadata,
      });
    })
  );

  server.registerTool(
    'list_pages',
    {
      title: 'List Pages',
      description: 'List all pages in the document and the active page ID.',
      inputSchema: {
        txId: z.string().optional(),
        docId: z.string().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    wrapTool('list_pages', ({ txId, docId }) => {
      const doc = workingDocument(txId, docId);
      const pages = doc.pageIds
        .map((pid) => doc.nodes[pid])
        .filter((p): p is PageNode => Boolean(p && p.type === 'PAGE'))
        .map((p) => ({
          id: p.id,
          name: p.name,
          childCount: p.childIds.length,
          background: p.background,
          isActive: p.id === doc.activePageId,
        }));
      return jsonTextResult({ activePageId: doc.activePageId, pages });
    })
  );

  server.registerTool(
    'set_active_page',
    {
      title: 'Set Active Page',
      description: 'Switch the active page of the document.',
      inputSchema: {
        pageId: z.string().min(1),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('set_active_page', async ({ pageId, baseVersion, conflictPolicy }) => {
      const doc = backend.getDocumentState();
      const page = doc.nodes[pageId];
      if (!page || page.type !== 'PAGE') {
        return errorTextResult(`Page "${pageId}" not found.`);
      }
      const res = await backend.dispatch({
        txId: `mcp_${createNodeId()}`,
        actor: 'mcp',
        label: `Set active page ${page.name}`,
        ...(baseVersion !== undefined ? { baseVersion } : {}),
        conflictPolicy: conflictPolicy ?? 'NODE_LEVEL',
        ops: [
          {
            op: 'update_node',
            nodeId: doc.id,
            patch: { activePageId: pageId },
          },
        ],
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      return jsonTextResult({ ok: true, activePageId: pageId, version: res.version });
    })
  );

  const buildPreviewAttachment = async (params: {
    docId?: string;
    nodeIds: NodeId[];
    scopeNodeId?: string;
    previewFormat: 'webp' | 'png' | 'jpeg';
    previewScale: number;
    previewMaxSize: number;
    padding?: number;
  }): Promise<{
    imageBlock: {
      type: 'image';
      data: string;
      mimeType: 'image/webp' | 'image/png' | 'image/jpeg';
    };
    preview: {
      width: number;
      height: number;
      mimeType: 'image/webp' | 'image/png' | 'image/jpeg';
      bounds: Rect;
    };
  } | null> => {
    const docAfter = backend.getDocumentState(params.docId);
    const rects: Rect[] = [];

    if (params.scopeNodeId) {
      const scopeNode = docAfter.nodes[params.scopeNodeId];
      if (scopeNode && scopeNode.type !== 'DOCUMENT' && scopeNode.type !== 'PAGE') {
        rects.push(computeNodeWorldBounds(docAfter, scopeNode.id));
      }
    }

    if (rects.length === 0 && !params.scopeNodeId) {
      for (const nid of params.nodeIds) {
        const node = docAfter.nodes[nid];
        if (node && node.type !== 'DOCUMENT' && node.type !== 'PAGE') {
          rects.push(computeNodeWorldBounds(docAfter, nid));
        }
      }
    }

    if (rects.length === 0) {
      return null;
    }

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
    if (!Number.isFinite(minX)) return null;

    const pad = Math.max(0, params.padding ?? 12);
    const bounds: Rect = {
      x: minX - pad,
      y: minY - pad,
      width: Math.max(1, maxX - minX + pad * 2),
      height: Math.max(1, maxY - minY + pad * 2),
    };

    const shot = await backend.captureScreenshot({
      docId: docAfter.id,
      target: 'VIEWPORT',
      bounds,
      format: params.previewFormat,
      scale: params.previewScale,
      previewMaxSize: params.previewMaxSize,
    });

    return {
      imageBlock: {
        type: 'image',
        data: Buffer.from(shot.buffer).toString('base64'),
        mimeType: shot.mimeType,
      },
      preview: {
        width: shot.width,
        height: shot.height,
        mimeType: shot.mimeType,
        bounds,
      },
    };
  };

  server.registerTool(
    'get_selection_context',
    {
      title: 'Get Selection Context',
      description:
        'Return active document summary, full selected nodes with worldBounds, deduplicated direct parents, capped sibling summaries, related AI annotations, and optional cropped preview image.',
      inputSchema: {
        docId: z.string().optional(),
        nodeIds: z.array(z.string().min(1)).optional(),
        includePreview: z.boolean().default(true),
        previewFormat: z.enum(['webp', 'png', 'jpeg']).default('webp'),
        previewScale: z.number().min(0.1).max(4).default(1),
        previewMaxSize: z.number().int().min(64).max(2048).default(1024),
        padding: z.number().min(0).max(256).default(16),
      },
      annotations: { readOnlyHint: true },
    },
    wrapTool('get_selection_context', async (args) => {
      const doc = backend.getDocumentState(args.docId);
      const selectionSource =
        args.nodeIds !== undefined ? ('explicit' as const) : ('active_selection' as const);
      const rawIds = args.nodeIds ?? backend.getSelection(doc.id);

      const seenIds = new Set<NodeId>();
      const missingNodeIds: NodeId[] = [];
      const selectedNodes: Array<SceneNode & { worldBounds: Rect }> = [];
      const selectedIdSet = new Set<NodeId>();

      for (const id of rawIds) {
        if (seenIds.has(id)) continue;
        seenIds.add(id);
        const node = doc.nodes[id];
        if (!node) {
          missingNodeIds.push(id);
          continue;
        }
        if (node.type === 'DOCUMENT' || node.type === 'PAGE') {
          continue;
        }
        selectedIdSet.add(node.id);
        selectedNodes.push({
          ...cloneDocument(node),
          worldBounds: computeNodeWorldBounds(doc, node.id),
        });
      }

      let selectionBounds: Rect | null = null;
      if (selectedNodes.length > 0) {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const sn of selectedNodes) {
          const b = sn.worldBounds;
          if (b.x < minX) minX = b.x;
          if (b.y < minY) minY = b.y;
          if (b.x + b.width > maxX) maxX = b.x + b.width;
          if (b.y + b.height > maxY) maxY = b.y + b.height;
        }
        if (Number.isFinite(minX)) {
          selectionBounds = {
            x: minX,
            y: minY,
            width: Math.max(0, maxX - minX),
            height: Math.max(0, maxY - minY),
          };
        }
      }

      const parentIdSet = new Set<NodeId>();
      const orderedParentIds: NodeId[] = [];
      for (const sn of selectedNodes) {
        if (sn.parentId && doc.nodes[sn.parentId] && !parentIdSet.has(sn.parentId)) {
          parentIdSet.add(sn.parentId);
          orderedParentIds.push(sn.parentId);
        }
      }

      const parents = orderedParentIds.map((pid) => {
        const p = doc.nodes[pid]!;
        return {
          id: p.id,
          type: p.type,
          name: p.name,
          size: { ...p.size },
          worldBounds: computeNodeWorldBounds(doc, p.id),
          ...(p.type === 'FRAME' || p.type === 'COMPONENT' || p.type === 'COMPONENT_SET'
            ? {
                ...(p.autoLayout !== undefined
                  ? { autoLayout: cloneDocument(p.autoLayout) }
                  : {}),
                ...(p.clipContent !== undefined ? { clipContent: p.clipContent } : {}),
              }
            : {}),
          ...(p.constraints ? { constraints: cloneDocument(p.constraints) } : {}),
          childCount: p.childIds.length,
        };
      });

      const MAX_SIBLINGS_SUMMARY = 60;
      interface SiblingCandidate {
        parentOrder: number;
        indexInParent: number;
        minDist: number;
        summary: {
          id: NodeId;
          type: NodeType;
          name: string;
          parentId: NodeId;
          indexInParent: number;
          size: { width: number; height: number };
          worldBounds: Rect;
          visible: boolean;
          locked: boolean;
        };
      }
      const siblingCandidates: SiblingCandidate[] = [];

      for (let pOrder = 0; pOrder < orderedParentIds.length; pOrder += 1) {
        const pid = orderedParentIds[pOrder]!;
        const parent = doc.nodes[pid]!;
        const selectedIndices: number[] = [];
        for (let idx = 0; idx < parent.childIds.length; idx += 1) {
          if (selectedIdSet.has(parent.childIds[idx]!)) {
            selectedIndices.push(idx);
          }
        }
        for (let idx = 0; idx < parent.childIds.length; idx += 1) {
          const cid = parent.childIds[idx]!;
          if (selectedIdSet.has(cid)) continue;
          const child = doc.nodes[cid];
          if (!child) continue;
          const minDist =
            selectedIndices.length > 0
              ? Math.min(...selectedIndices.map((si) => Math.abs(idx - si)))
              : idx;
          siblingCandidates.push({
            parentOrder: pOrder,
            indexInParent: idx,
            minDist,
            summary: {
              id: child.id,
              type: child.type,
              name: child.name,
              parentId: pid,
              indexInParent: idx,
              size: { ...child.size },
              worldBounds: computeNodeWorldBounds(doc, child.id),
              visible: child.visible,
              locked: child.locked,
            },
          });
        }
      }

      const totalSiblingsCount = siblingCandidates.length;
      const prioritizedSiblings = [...siblingCandidates]
        .sort(
          (a, b) =>
            a.minDist - b.minDist ||
            a.parentOrder - b.parentOrder ||
            a.indexInParent - b.indexInParent
        )
        .slice(0, MAX_SIBLINGS_SUMMARY)
        .sort(
          (a, b) =>
            a.parentOrder - b.parentOrder || a.indexInParent - b.indexInParent
        )
        .map((c) => c.summary);

      const relatedNodeIds = new Set<NodeId>();
      for (const sn of selectedNodes) {
        for (const subId of collectSubtreeNodeIds(doc.nodes, sn.id)) {
          relatedNodeIds.add(subId);
        }
      }
      for (const pid of parentIdSet) {
        relatedNodeIds.add(pid);
      }
      const aiAnnotations: AiAnnotationItem[] = (doc.metadata.aiAnnotations ?? [])
        .filter((ann) => relatedNodeIds.has(ann.nodeId))
        .map((ann) => cloneDocument(ann));

      let previewAttachment: Awaited<ReturnType<typeof buildPreviewAttachment>> = null;
      if (args.includePreview && selectedNodes.length > 0 && selectionBounds !== null) {
        const bounds: Rect = {
          x: selectionBounds.x - args.padding,
          y: selectionBounds.y - args.padding,
          width: Math.max(1, selectionBounds.width + args.padding * 2),
          height: Math.max(1, selectionBounds.height + args.padding * 2),
        };
        const shot = await backend.captureScreenshot({
          docId: doc.id,
          target: 'VIEWPORT',
          bounds,
          format: args.previewFormat,
          scale: args.previewScale,
          previewMaxSize: args.previewMaxSize,
        });
        previewAttachment = {
          imageBlock: {
            type: 'image',
            data: Buffer.from(shot.buffer).toString('base64'),
            mimeType: shot.mimeType,
          },
          preview: {
            width: shot.width,
            height: shot.height,
            mimeType: shot.mimeType,
            bounds,
          },
        };
      }

      const payload = {
        docId: doc.id,
        title: doc.metadata.title,
        version: doc.version,
        activePageId: doc.activePageId,
        selectionSource,
        missingNodeIds,
        selectionBounds,
        selectedNodes,
        parents,
        siblingsSummary: prioritizedSiblings,
        totalSiblingsCount,
        aiAnnotations,
        ...(previewAttachment ? { preview: previewAttachment.preview } : {}),
      };

      if (previewAttachment) {
        return {
          content: [
            previewAttachment.imageBlock,
            {
              type: 'text',
              text: JSON.stringify(payload, null, 2),
            },
          ],
        };
      }

      return jsonTextResult(payload);
    })
  );

  server.registerTool(
    'get_selection',
    {
      title: 'Get Selection',
      description: 'Get currently selected node IDs and basic summaries.',
      inputSchema: {
        docId: z.string().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    wrapTool('get_selection', ({ docId }) => {
      const doc = backend.getDocumentState(docId);
      const nodeIds = backend.getSelection(docId);
      const nodes = nodeIds
        .map((id) => doc.nodes[id])
        .filter((n): n is SceneNode => Boolean(n))
        .map((n) => ({
          id: n.id,
          type: n.type,
          name: n.name,
          parentId: n.parentId,
          size: n.size,
        }));
      return jsonTextResult({ nodeIds, nodes });
    })
  );

  server.registerTool(
    'set_selection',
    {
      title: 'Set Selection',
      description: 'Replace the current node selection.',
      inputSchema: {
        nodeIds: z.array(z.string()),
        docId: z.string().optional(),
      },
    },
    wrapTool('set_selection', async ({ nodeIds, docId }) => {
      const doc = backend.getDocumentState(docId);
      const missing = nodeIds.filter((id) => !doc.nodes[id]);
      if (missing.length > 0) {
        return errorTextResult(`Nodes not found: ${missing.join(', ')}`);
      }
      const selected = await backend.setSelection(nodeIds, docId);
      return jsonTextResult({ ok: true, nodeIds: selected });
    })
  );

  server.registerTool(
    'get_node',
    {
      title: 'Get Node',
      description: 'Retrieve a node by ID with optional field projection.',
      inputSchema: {
        ...docTarget,
        nodeId: z.string().min(1),
        fields: z.array(z.string()).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    wrapTool('get_node', ({ txId, docId, nodeId, fields }) => {
      const doc = workingDocument(txId, docId);
      const node = doc.nodes[nodeId];
      if (!node) {
        return errorTextResult(`Node "${nodeId}" not found.`);
      }
      return jsonTextResult(projectNodeFields(node, fields));
    })
  );

  server.registerTool(
    'query_nodes',
    {
      title: 'Query Nodes',
      description:
        'Incrementally query the scene tree with filtering, maxDepth, sinceVersion incremental deltas, cursor pagination, and field projection.',
      inputSchema: {
        ...docTarget,
        parentId: z.string().optional().describe('Root container ID to traverse (defaults to active page)'),
        type: NodeTypeZod.optional().describe('Filter by SceneNode type'),
        nameRegex: z.string().optional().describe('Regular expression to match node names'),
        cursor: z.string().optional().describe('Pagination cursor returned by a previous call'),
        limit: z.number().int().min(1).max(500).optional().describe('Maximum items per page (1..500)'),
        maxDepth: z.number().int().min(0).optional().describe('Maximum subtree traversal depth'),
        fields: z.array(z.string()).optional().describe('Optional list of node fields to project'),
        sinceVersion: z
          .number()
          .int()
          .nonnegative()
          .optional()
          .describe('Return only nodes created or modified after this document version'),
      },
      annotations: { readOnlyHint: true },
    },
    wrapTool('query_nodes', (args) => {
      const doc = workingDocument(args.txId, args.docId);
      let includeNodeIds: Set<NodeId> | undefined;
      let deletedNodeIds: NodeId[] | undefined;

      if (args.sinceVersion !== undefined) {
        const changes = backend.getChangesSince(args.sinceVersion, doc.id);
        includeNodeIds = new Set<NodeId>();
        const deleted = new Set<NodeId>();
        for (const c of changes) {
          for (const id of c.createdNodeIds) includeNodeIds.add(id);
          for (const id of c.modifiedNodeIds) includeNodeIds.add(id);
          for (const id of c.deletedNodeIds) deleted.add(id);
        }
        deletedNodeIds = Array.from(deleted);
      }

      const result = queryDocumentNodes(doc, {
        parentId: args.parentId,
        type: args.type as NodeType | undefined,
        nameRegex: args.nameRegex,
        cursor: args.cursor,
        limit: args.limit,
        maxDepth: args.maxDepth,
        fields: args.fields,
        includeNodeIds,
      });

      return jsonTextResult({
        ...result,
        ...(args.sinceVersion !== undefined
          ? {
              sinceVersion: args.sinceVersion,
              currentVersion: doc.version,
              deletedNodeIds,
            }
          : {}),
      });
    })
  );

  server.registerTool(
    'get_bounds',
    {
      title: 'Get World Bounds',
      description: 'Compute world-space bounding boxes for one or more nodes plus their union rect.',
      inputSchema: {
        ...docTarget,
        nodeIds: z.array(z.string().min(1)).min(1),
      },
      annotations: { readOnlyHint: true },
    },
    wrapTool('get_bounds', ({ txId, docId, nodeIds }) => {
      const doc = workingDocument(txId, docId);
      const boundsById: Record<string, { x: number; y: number; width: number; height: number }> = {};
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;

      for (const id of nodeIds) {
        if (!doc.nodes[id]) {
          return errorTextResult(`Node "${id}" not found.`);
        }
        const b = computeNodeWorldBounds(doc, id);
        boundsById[id] = b;
        if (b.x < minX) minX = b.x;
        if (b.y < minY) minY = b.y;
        if (b.x + b.width > maxX) maxX = b.x + b.width;
        if (b.y + b.height > maxY) maxY = b.y + b.height;
      }

      const union = Number.isFinite(minX)
        ? {
            x: minX,
            y: minY,
            width: Math.max(0, maxX - minX),
            height: Math.max(0, maxY - minY),
          }
        : { x: 0, y: 0, width: 0, height: 0 };

      return jsonTextResult({ boundsById, union });
    })
  );

  let systemFontsAutoScanned = false;
  const FONT_ALIAS_MAP: Record<string, string[]> = {
    微软雅黑: ['microsoft yahei', 'yahei'],
    雅黑: ['microsoft yahei', 'yahei'],
    宋体: ['simsun', 'nsimsun', 'song'],
    新宋体: ['nsimsun', 'simsun'],
    黑体: ['simhei', 'hei', 'yahei', 'dengxian'],
    楷体: ['kaiti', 'kai'],
    仿宋: ['fangsong'],
    等线: ['dengxian'],
    思源: ['source han', 'noto sans sc', 'noto serif sc', 'noto'],
    苹方: ['pingfang', 'microsoft yahei', 'dengxian'],
    明体: ['mingliu', 'pmingliu', 'simsun'],
    serif: ['simsun', 'georgia', 'times', 'garamond', 'palatino', 'cambria', 'noto serif'],
    sans: ['microsoft yahei', 'dengxian', 'segoe ui', 'inter', 'arial', 'calibri', 'noto sans'],
    mono: ['consolas', 'cascadia', 'courier', 'jetbrains', 'fira'],
  };

  server.registerTool(
    'list_fonts',
    {
      title: 'List Fonts',
      description:
        'List loaded and discovered Windows system fonts (auto-scans system fonts on first call). Supports English and Chinese aliases (e.g. "宋体", "黑体", "微软雅黑", "serif", "sans"). Call once without overly narrow filters.',
      inputSchema: {
        scanSystem: z.boolean().optional(),
        filter: z.string().optional(),
        limit: z.number().int().min(1).max(500).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    wrapTool('list_fonts', async ({ scanSystem, filter, limit = 100 }) => {
      const currentFonts = defaultFontRegistry.listAvailableFonts();
      const shouldScan =
        scanSystem === true ||
        (scanSystem !== false && !systemFontsAutoScanned && currentFonts.length < 10);
      if (shouldScan) {
        await defaultFontRegistry.scanWindowsSystemFonts({ load: false, maxFiles: 500 });
        systemFontsAutoScanned = true;
      }
      const allFonts = defaultFontRegistry.listAvailableFonts();
      const uniqueFamilies = Array.from(new Set(allFonts.map((f) => f.family)));
      let fonts = allFonts;
      if (filter && filter.trim()) {
        const lower = filter.trim().toLowerCase();
        const terms = [lower, ...(FONT_ALIAS_MAP[lower] ?? [])];
        fonts = allFonts.filter((f) => {
          const fam = f.family.toLowerCase();
          return terms.some((term) => fam.includes(term));
        });
      }
      const cjkHints = [
        'microsoft yahei',
        'simsun',
        'simhei',
        'kaiti',
        'fangsong',
        'dengxian',
        'source han',
        'noto sans sc',
        'noto serif sc',
        'mingliu',
        'yu gothic',
        'meiryo',
      ];
      const recommendedCjk = uniqueFamilies
        .filter((fam) => cjkHints.some((h) => fam.toLowerCase().includes(h)))
        .slice(0, 12);
      const recommendedLatin = uniqueFamilies
        .filter((fam) =>
          ['inter', 'segoe ui', 'georgia', 'garamond', 'arial', 'helvetica', 'consolas', 'bahnschrift', 'calibri', 'times new roman'].some(
            (h) => fam.toLowerCase().includes(h)
          )
        )
        .slice(0, 12);
      return jsonTextResult({
        total: fonts.length,
        totalInstalledFamilies: uniqueFamilies.length,
        recommendedCjk,
        recommendedLatin,
        fonts: fonts.slice(0, limit),
      });
    })
  );

  // =========================================================================
  // 17.2 Creation, Editing & Styling
  // =========================================================================

  server.registerTool(
    'create_frame',
    {
      title: 'Create Frame',
      description: 'Create a frame or artboard node in the document.',
      inputSchema: {
        parentId: z.string().optional(),
        name: z.string().optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        width: z.number().positive().optional(),
        height: z.number().positive().optional(),
        isArtboard: z.boolean().optional(),
        clipContent: z.boolean().optional(),
        fill: z.unknown().optional(),
        fills: z.array(z.unknown()).optional(),
        stroke: z.unknown().optional(),
        strokes: z.array(z.unknown()).optional(),
        autoLayout: PartialAutoLayoutZod.optional(),
        constraints: ConstraintsSpecSchema.partial().optional(),
        layoutAlign: LayoutAlignZod.optional(),
        layoutSizingHorizontal: LayoutSizingZod.optional(),
        layoutSizingVertical: LayoutSizingZod.optional(),
        layoutPositioning: LayoutPositioningZod.optional(),
        minWidth: z.number().nonnegative().optional(),
        maxWidth: z.number().nonnegative().optional(),
        minHeight: z.number().nonnegative().optional(),
        maxHeight: z.number().nonnegative().optional(),
        boundVariables: z.record(z.string(), VariableAliasSchema).optional(),
        index: z.number().int().min(0).optional(),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('create_frame', async (args) => {
      const doc = workingDocument(args.txId);
      const parentId = args.parentId ?? doc.activePageId;
      const frame = buildFrameNode({ ...args, parentId });
      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Create frame ${frame.name}`,
        ops: [
          {
            op: 'create_node',
            parentId,
            ...(args.index !== undefined ? { index: args.index } : {}),
            node: frame,
          },
        ],
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      return jsonTextResult({
        ok: true,
        nodeId: frame.id,
        parentId,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  server.registerTool(
    'create_shape',
    {
      title: 'Create Shape',
      description: 'Create a vector shape node (RECTANGLE, ELLIPSE, POLYGON, STAR, LINE, ARROW, ARC).',
      inputSchema: {
        parentId: z.string().optional(),
        shapeKind: z
          .enum(['RECTANGLE', 'ELLIPSE', 'POLYGON', 'STAR', 'LINE', 'ARROW', 'ARC'])
          .default('RECTANGLE'),
        name: z.string().optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        width: z.number().nonnegative().optional(),
        height: z.number().nonnegative().optional(),
        rotationDeg: z.number().optional(),
        fill: z.unknown().optional(),
        fills: z.array(z.unknown()).optional(),
        stroke: z.unknown().optional(),
        strokes: z.array(z.unknown()).optional(),
        cornerRadius: z.number().nonnegative().optional(),
        cornerRadii: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
        pointCount: z.number().int().min(3).optional(),
        innerRadius: z.number().min(0).max(1).optional(),
        constraints: ConstraintsSpecSchema.partial().optional(),
        layoutAlign: LayoutAlignZod.optional(),
        layoutSizingHorizontal: LayoutSizingZod.optional(),
        layoutSizingVertical: LayoutSizingZod.optional(),
        layoutPositioning: LayoutPositioningZod.optional(),
        boundVariables: z.record(z.string(), VariableAliasSchema).optional(),
        index: z.number().int().min(0).optional(),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('create_shape', async (args) => {
      const doc = workingDocument(args.txId);
      const parentId = args.parentId ?? doc.activePageId;
      const shape = buildShapeNode({ ...args, parentId });
      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Create ${shape.shapeKind} ${shape.name}`,
        ops: [
          {
            op: 'create_node',
            parentId,
            ...(args.index !== undefined ? { index: args.index } : {}),
            node: shape,
          },
        ],
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      return jsonTextResult({
        ok: true,
        nodeId: shape.id,
        parentId,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  server.registerTool(
    'create_path',
    {
      title: 'Create Vector Path',
      description: 'Create a VectorPath node from an SVG path "d" string or VectorNetwork.',
      inputSchema: {
        parentId: z.string().optional(),
        svgPath: z.string().optional(),
        network: z
          .object({
            vertices: z.array(z.any()),
            segments: z.array(z.any()),
            regions: z.array(z.any()),
          })
          .optional(),
        name: z.string().optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        width: z.number().nonnegative().optional(),
        height: z.number().nonnegative().optional(),
        fill: z.unknown().optional(),
        fills: z.array(z.unknown()).optional(),
        stroke: z.unknown().optional(),
        strokes: z.array(z.unknown()).optional(),
        fillRule: z.enum(['nonzero', 'evenodd']).optional(),
        index: z.number().int().min(0).optional(),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('create_path', async (args) => {
      const doc = workingDocument(args.txId);
      const parentId = args.parentId ?? doc.activePageId;
      const pathNode = buildPathNode({
        ...args,
        network: args.network as Parameters<typeof buildPathNode>[0]['network'],
        parentId,
      });
      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Create path ${pathNode.name}`,
        ops: [
          {
            op: 'create_node',
            parentId,
            ...(args.index !== undefined ? { index: args.index } : {}),
            node: pathNode,
          },
        ],
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      return jsonTextResult({
        ok: true,
        nodeId: pathNode.id,
        parentId,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  server.registerTool(
    'create_text',
    {
      title: 'Create Text',
      description: 'Create an editable vector Text node.',
      inputSchema: {
        parentId: z.string().optional(),
        text: z.string(),
        name: z.string().optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        width: z.number().positive().optional(),
        height: z.number().positive().optional(),
        fontFamily: z.string().optional(),
        fontSize: z.number().positive().optional(),
        fontWeight: z.number().positive().optional(),
        fontStyle: z.enum(['normal', 'italic']).optional(),
        color: z.unknown().optional(),
        fills: z.array(z.unknown()).optional(),
        textAlign: z.enum(['LEFT', 'CENTER', 'RIGHT', 'JUSTIFY']).optional(),
        verticalAlign: z.enum(['TOP', 'MIDDLE', 'BOTTOM']).optional(),
        boxMode: z.enum(['POINT', 'AREA_AUTO_HEIGHT', 'AREA_FIXED']).optional(),
        writingMode: z.enum(['HORIZONTAL_TB', 'VERTICAL_RL']).optional(),
        constraints: ConstraintsSpecSchema.partial().optional(),
        layoutAlign: LayoutAlignZod.optional(),
        layoutSizingHorizontal: LayoutSizingZod.optional(),
        layoutSizingVertical: LayoutSizingZod.optional(),
        layoutPositioning: LayoutPositioningZod.optional(),
        boundVariables: z.record(z.string(), VariableAliasSchema).optional(),
        index: z.number().int().min(0).optional(),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('create_text', async (args) => {
      const doc = workingDocument(args.txId);
      const parentId = args.parentId ?? doc.activePageId;
      const textNode = buildTextNode({ ...args, parentId });
      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Create text ${textNode.name}`,
        ops: [
          {
            op: 'create_node',
            parentId,
            ...(args.index !== undefined ? { index: args.index } : {}),
            node: textNode,
          },
        ],
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      return jsonTextResult({
        ok: true,
        nodeId: textNode.id,
        parentId,
        size: textNode.size,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  server.registerTool(
    'create_artboard_ref',
    {
      title: 'Create Artboard Reference',
      description:
        'Create a live ARTBOARD_REF projection node pointing to a source artboard/container, with scaleMode, cornerRadii, clipContent, and optional variable modeOverrides.',
      inputSchema: {
        ...editTarget,
        sourceNodeId: z.string().min(1),
        parentId: z.string().min(1).optional(),
        name: z.string().optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        width: z.number().positive().optional(),
        height: z.number().positive().optional(),
        scaleMode: z.enum(['CONTAIN', 'COVER', 'STRETCH']).default('CONTAIN'),
        clipContent: z.boolean().default(true),
        cornerRadius: z.number().nonnegative().optional(),
        cornerRadii: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
        modeOverrides: z.record(z.string(), z.string()).optional(),
        opacity: z.number().min(0).max(1).optional(),
        index: z.number().int().nonnegative().optional(),
      },
    },
    wrapTool('create_artboard_ref', async (args) => {
      const doc = workingDocument(args.txId, args.docId);
      const built = buildCreateArtboardRefOps(doc, args);
      const res = await commitOrStageOps({
        docId: args.docId,
        txId: args.txId,
        label: `Create artboard ref ${built.node.name}`,
        ops: built.ops,
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      return jsonTextResult({
        ok: true,
        nodeId: built.nodeId,
        sourceNodeId: built.sourceNodeId,
        parentId: built.parentId,
        width: built.node.size.width,
        height: built.node.size.height,
        scaleMode: built.node.scaleMode,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  server.registerTool(
    'create_stitched_artboard',
    {
      title: 'Create Stitched Artboard',
      description:
        'Create a stitched showcase artboard containing live ARTBOARD_REF nodes arranged in VERTICAL, HORIZONTAL, or GRID layout.',
      inputSchema: {
        ...editTarget,
        sourceNodeIds: z.array(z.string().min(1)).min(1),
        parentId: z.string().min(1).optional(),
        name: z.string().default('Stitched Showcase'),
        layout: z.enum(['VERTICAL', 'HORIZONTAL', 'GRID']).default('VERTICAL'),
        columns: z.number().int().min(1).max(24).default(2),
        gap: z.number().nonnegative().default(40),
        padding: z
          .union([
            z.number().nonnegative(),
            z.object({
              top: z.number().nonnegative().optional(),
              right: z.number().nonnegative().optional(),
              bottom: z.number().nonnegative().optional(),
              left: z.number().nonnegative().optional(),
            }),
          ])
          .default(48),
        x: z.number().optional(),
        y: z.number().optional(),
        background: z.unknown().optional(),
        fitWidth: z.number().positive().optional(),
        fitHeight: z.number().positive().optional(),
        align: z.enum(['START', 'CENTER', 'END']).default('CENTER'),
        scaleMode: z.enum(['CONTAIN', 'COVER', 'STRETCH']).default('CONTAIN'),
        showTitleBar: z.boolean().default(false),
        titleText: z.string().optional(),
        titleFontSize: z.number().positive().default(24),
        titleColor: z.unknown().optional(),
        itemCornerRadius: z.number().nonnegative().default(0),
        index: z.number().int().nonnegative().optional(),
      },
    },
    wrapTool('create_stitched_artboard', async (args) => {
      const doc = workingDocument(args.txId, args.docId);
      const built = buildCreateStitchedArtboardOps(doc, args);
      const res = await commitOrStageOps({
        docId: args.docId,
        txId: args.txId,
        label: `Create stitched artboard ${built.artboard.name}`,
        ops: built.ops,
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      return jsonTextResult({
        ok: true,
        artboardId: built.artboardId,
        refNodeIds: built.refNodeIds,
        ...(built.titleNodeId ? { titleNodeId: built.titleNodeId } : {}),
        width: built.width,
        height: built.height,
        parentId: built.parentId,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  server.registerTool(
    'import_svg',
    {
      title: 'Import SVG',
      description: 'Safely sanitize and import SVG XML as editable vector nodes.',
      inputSchema: {
        svg: z.string().min(1),
        parentId: z.string().optional(),
        name: z.string().optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('import_svg', async (args) => {
      const doc = workingDocument(args.txId);
      const parentId = args.parentId ?? doc.activePageId;
      if (!doc.nodes[parentId]) {
        return errorTextResult(`Parent node "${parentId}" not found.`);
      }
      const imported = importSvgToNodes(args.svg, {
        name: args.name,
        allowExternalUrls: false,
      });
      if (args.x !== undefined || args.y !== undefined) {
        imported.rootFrame.transform = [
          1,
          0,
          0,
          1,
          args.x ?? 0,
          args.y ?? 0,
        ];
      }
      const ops = createSvgImportOps(parentId, imported);
      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Import SVG (${imported.rootFrame.name})`,
        ops,
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      return jsonTextResult({
        ok: true,
        rootFrameId: imported.rootFrame.id,
        importedCount: imported.nodes.length,
        warnings: imported.warnings,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  server.registerTool(
    'update_nodes',
    {
      title: 'Update Nodes',
      description: 'Patch properties of one or more existing nodes atomically.',
      inputSchema: {
        updates: z
          .array(
            z.object({
              nodeId: z.string().min(1),
              patch: z.record(z.string(), z.unknown()),
            })
          )
          .min(1),
        label: z.string().optional(),
        docId: z.string().optional(),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
        scopeNodeId: z.string().optional(),
        returnPreview: z.boolean().default(false),
        previewScale: z.number().min(0.1).max(4).default(1),
        previewFormat: z.enum(['webp', 'png', 'jpeg']).default('webp'),
        previewMaxSize: z.number().int().min(64).max(2048).default(1024),
      },
    },
    wrapTool('update_nodes', async (args) => {
      const doc = workingDocument(args.txId, args.docId);

      if (args.scopeNodeId !== undefined) {
        const scopeNode = doc.nodes[args.scopeNodeId];
        if (!scopeNode || scopeNode.type === 'DOCUMENT') {
          return jsonTextResult(
            {
              ok: false,
              rolledBack: true,
              error: {
                code: 'SCOPE_NODE_NOT_FOUND',
                message: `Scope node "${args.scopeNodeId}" not found or is DOCUMENT.`,
                scopeNodeId: args.scopeNodeId,
              },
            },
            true
          );
        }
        const allowedIds = new Set(
          collectSubtreeNodeIds(doc.nodes, args.scopeNodeId)
        );
        const violatingNodeIds = Array.from(
          new Set(
            args.updates
              .map((u) => u.nodeId)
              .filter((id) => !allowedIds.has(id))
          )
        );
        if (violatingNodeIds.length > 0) {
          return jsonTextResult(
            {
              ok: false,
              rolledBack: true,
              error: {
                code: 'SCOPE_VIOLATION',
                message: `Nodes outside scopeNodeId "${args.scopeNodeId}": ${violatingNodeIds.join(', ')}`,
                scopeNodeId: args.scopeNodeId,
                violatingNodeIds,
              },
            },
            true
          );
        }
      }

      const ops: DocOp[] = [];
      const updated = new Map<NodeId, SceneNode>();
      for (const item of args.updates) {
        const existing = updated.get(item.nodeId) ?? doc.nodes[item.nodeId];
        if (!existing) {
          return errorTextResult(`Node "${item.nodeId}" not found.`);
        }
        const patch = buildNodePatch(existing, item.patch);
        updated.set(item.nodeId, { ...existing, ...patch } as SceneNode);
        ops.push({ op: 'update_node', nodeId: item.nodeId, patch });
      }
      const res = await commitOrStageOps({
        docId: args.docId,
        txId: args.txId,
        label: args.label ?? `Update ${ops.length} node(s)`,
        ops,
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);

      const updatedNodeIds = args.updates.map((u) => u.nodeId);
      const basePayload = {
        ok: true,
        updatedNodeIds,
        version: res.version,
        txId: res.txId,
      };

      if (args.returnPreview && !args.txId) {
        const previewAttachment = await buildPreviewAttachment({
          docId: args.docId,
          nodeIds: updatedNodeIds,
          scopeNodeId: args.scopeNodeId,
          previewFormat: args.previewFormat,
          previewScale: args.previewScale,
          previewMaxSize: args.previewMaxSize,
          padding: 12,
        });
        if (previewAttachment) {
          return {
            content: [
              previewAttachment.imageBlock,
              {
                type: 'text',
                text: JSON.stringify(
                  { ...basePayload, preview: previewAttachment.preview },
                  null,
                  2
                ),
              },
            ],
          };
        }
      }

      return jsonTextResult(basePayload);
    })
  );

  server.registerTool(
    'move_nodes',
    {
      title: 'Move Nodes',
      description: 'Reparent nodes to a new container parent at an optional child index.',
      inputSchema: {
        nodeIds: z.array(z.string().min(1)).min(1),
        newParentId: z.string().min(1),
        index: z.number().int().min(0).optional(),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('move_nodes', async (args) => {
      const doc = workingDocument(args.txId);
      const newParent = doc.nodes[args.newParentId];
      if (!newParent) {
        return errorTextResult(`Parent node "${args.newParentId}" not found.`);
      }
      let insertIndex = args.index ?? newParent.childIds.length;
      const ops: DocOp[] = args.nodeIds.map((nodeId) => {
        const op: DocOp = {
          op: 'move_node',
          nodeId,
          newParentId: args.newParentId,
          index: insertIndex,
        };
        insertIndex += 1;
        return op;
      });
      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Move ${args.nodeIds.length} node(s)`,
        ops,
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      return jsonTextResult({ ok: true, version: res.version, txId: res.txId });
    })
  );

  server.registerTool(
    'reorder_nodes',
    {
      title: 'Reorder Nodes (Z-Order)',
      description: 'Change z-order of sibling nodes within their parent.',
      inputSchema: {
        nodeIds: z.array(z.string().min(1)).min(1),
        action: z.enum([
          'BRING_TO_FRONT',
          'SEND_TO_BACK',
          'BRING_FORWARD',
          'SEND_BACKWARD',
          'MOVE_TO_INDEX',
        ]),
        index: z.number().int().min(0).optional(),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('reorder_nodes', async (args) => {
      const doc = workingDocument(args.txId);
      const byParent = new Map<NodeId, NodeId[]>();
      for (const nid of args.nodeIds) {
        const node = doc.nodes[nid];
        if (!node || !node.parentId) {
          return errorTextResult(`Node "${nid}" not found or has no parent.`);
        }
        const list = byParent.get(node.parentId) ?? [];
        if (!list.includes(nid)) list.push(nid);
        byParent.set(node.parentId, list);
      }

      const ops: DocOp[] = [];
      for (const [parentId, targetIds] of byParent.entries()) {
        const parent = doc.nodes[parentId]!;
        const current = [...parent.childIds];
        const targetSet = new Set(targetIds);
        const orderedTargets = current.filter((id) => targetSet.has(id));
        const remaining = current.filter((id) => !targetSet.has(id));
        let desiredOrder: NodeId[];

        switch (args.action) {
          case 'BRING_TO_FRONT':
            desiredOrder = [...remaining, ...orderedTargets];
            break;
          case 'SEND_TO_BACK':
            desiredOrder = [...orderedTargets, ...remaining];
            break;
          case 'BRING_FORWARD': {
            const next = [...current];
            for (let i = next.length - 2; i >= 0; i -= 1) {
              if (targetSet.has(next[i]!) && !targetSet.has(next[i + 1]!)) {
                [next[i], next[i + 1]] = [next[i + 1]!, next[i]!];
              }
            }
            desiredOrder = next;
            break;
          }
          case 'SEND_BACKWARD': {
            const next = [...current];
            for (let i = 1; i < next.length; i += 1) {
              if (targetSet.has(next[i]!) && !targetSet.has(next[i - 1]!)) {
                [next[i], next[i - 1]] = [next[i - 1]!, next[i]!];
              }
            }
            desiredOrder = next;
            break;
          }
          case 'MOVE_TO_INDEX': {
            const idx = Math.max(
              0,
              Math.min(args.index ?? remaining.length, remaining.length)
            );
            desiredOrder = [
              ...remaining.slice(0, idx),
              ...orderedTargets,
              ...remaining.slice(idx),
            ];
            break;
          }
        }

        for (let idx = 0; idx < desiredOrder.length; idx += 1) {
          ops.push({
            op: 'move_node',
            nodeId: desiredOrder[idx]!,
            newParentId: parentId,
            index: idx,
          });
        }
      }

      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Reorder ${args.nodeIds.length} node(s) (${args.action})`,
        ops,
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      return jsonTextResult({ ok: true, version: res.version, txId: res.txId });
    })
  );

  server.registerTool(
    'duplicate_nodes',
    {
      title: 'Duplicate Nodes',
      description: 'Deep-clone one or more nodes (and their subtrees) with new IDs.',
      inputSchema: {
        nodeIds: z.array(z.string().min(1)).min(1),
        offsetX: z.number().optional(),
        offsetY: z.number().optional(),
        targetParentId: z.string().optional(),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('duplicate_nodes', async (args) => {
      const doc = workingDocument(args.txId);
      const offsetX = args.offsetX ?? 20;
      const offsetY = args.offsetY ?? 20;
      const allOps: DocOp[] = [];
      const duplicatedIds: NodeId[] = [];

      for (const nid of args.nodeIds) {
        const orig = doc.nodes[nid];
        if (!orig || !orig.parentId || orig.type === 'DOCUMENT' || orig.type === 'PAGE') {
          return errorTextResult(`Node "${nid}" cannot be duplicated.`);
        }
        const targetParentId = args.targetParentId ?? orig.parentId;
        if (!doc.nodes[targetParentId]) {
          return errorTextResult(`Target parent "${targetParentId}" not found.`);
        }
        const { rootNewId, ops } = cloneSubtreeWithFreshIds(
          doc,
          nid,
          targetParentId,
          offsetX,
          offsetY
        );
        duplicatedIds.push(rootNewId);
        allOps.push(...ops);
      }

      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Duplicate ${args.nodeIds.length} node(s)`,
        ops: allOps,
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      return jsonTextResult({
        ok: true,
        duplicatedNodeIds: duplicatedIds,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  server.registerTool(
    'delete_nodes',
    {
      title: 'Delete Nodes',
      description: 'Delete one or more nodes and their subtrees.',
      inputSchema: {
        nodeIds: z.array(z.string().min(1)).min(1),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('delete_nodes', async (args) => {
      const ops: DocOp[] = args.nodeIds.map((nodeId) => ({
        op: 'delete_node',
        nodeId,
      }));
      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Delete ${args.nodeIds.length} node(s)`,
        ops,
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      return jsonTextResult({
        ok: true,
        deletedNodeIds: args.nodeIds,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  server.registerTool(
    'group_nodes',
    {
      title: 'Group Nodes',
      description: 'Group multiple sibling/scene nodes into a new GROUP container.',
      inputSchema: {
        nodeIds: z.array(z.string().min(1)).min(1),
        name: z.string().optional(),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('group_nodes', async (args) => {
      const doc = workingDocument(args.txId);
      const uniqueIds = Array.from(new Set(args.nodeIds));
      const first = doc.nodes[uniqueIds[0]!];
      if (!first || !first.parentId) {
        return errorTextResult(`Node "${uniqueIds[0]}" not found or cannot be grouped.`);
      }
      const parentId = first.parentId;
      const parent = doc.nodes[parentId];
      if (!parent) {
        return errorTextResult(`Parent "${parentId}" not found.`);
      }

      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let minIdx = Infinity;

      for (const nid of uniqueIds) {
        const n = doc.nodes[nid];
        if (!n || n.type === 'DOCUMENT' || n.type === 'PAGE') {
          return errorTextResult(`Node "${nid}" cannot be grouped.`);
        }
        const idx = parent.childIds.indexOf(nid);
        if (idx >= 0 && idx < minIdx) minIdx = idx;
        const wb = computeNodeWorldBounds(doc, nid);
        if (wb.x < minX) minX = wb.x;
        if (wb.y < minY) minY = wb.y;
        if (wb.x + wb.width > maxX) maxX = wb.x + wb.width;
        if (wb.y + wb.height > maxY) maxY = wb.y + wb.height;
      }

      if (!Number.isFinite(minX)) {
        minX = 0;
        minY = 0;
        maxX = 100;
        maxY = 100;
      }

      const parentWorld = getNodeWorldMatrix(doc, parentId);
      const invParent = invertMatrix(parentWorld) ?? ([1, 0, 0, 1, 0, 0] as Matrix2D);
      const groupWorld: Matrix2D = [1, 0, 0, 1, minX, minY];
      const groupLocal = multiplyMatrices(invParent, groupWorld);
      const invGroupWorld = invertMatrix(groupWorld) ?? ([1, 0, 0, 1, -minX, -minY] as Matrix2D);

      const groupId = createNodeId();
      const groupNode: GroupNode = {
        ...createBaseNodeFields('GROUP', {
          id: groupId,
          name: args.name ?? 'Group',
          parentId,
          transform: groupLocal,
          size: {
            width: Math.max(1, maxX - minX),
            height: Math.max(1, maxY - minY),
          },
        }),
      };

      const ops: DocOp[] = [
        {
          op: 'create_node',
          parentId,
          index: Number.isFinite(minIdx) ? minIdx : parent.childIds.length,
          node: groupNode,
        },
      ];

      for (let i = 0; i < uniqueIds.length; i += 1) {
        const nid = uniqueIds[i]!;
        const childWorld = getNodeWorldMatrix(doc, nid);
        const newLocal = multiplyMatrices(invGroupWorld, childWorld);
        ops.push({
          op: 'move_node',
          nodeId: nid,
          newParentId: groupId,
          index: i,
        });
        ops.push({
          op: 'update_node',
          nodeId: nid,
          patch: { transform: newLocal },
        });
      }

      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Group ${uniqueIds.length} node(s)`,
        ops,
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      return jsonTextResult({
        ok: true,
        groupId,
        childIds: uniqueIds,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  server.registerTool(
    'ungroup_nodes',
    {
      title: 'Ungroup Nodes',
      description: 'Promote children of a GROUP node to its parent and remove the group.',
      inputSchema: {
        groupId: z.string().min(1),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('ungroup_nodes', async (args) => {
      const doc = workingDocument(args.txId);
      const groupNode = doc.nodes[args.groupId];
      if (!groupNode || groupNode.type !== 'GROUP' || !groupNode.parentId) {
        return errorTextResult(`Group node "${args.groupId}" not found or is not a GROUP.`);
      }
      const parentId = groupNode.parentId;
      const parent = doc.nodes[parentId];
      if (!parent) {
        return errorTextResult(`Parent "${parentId}" not found.`);
      }
      const groupIndex = Math.max(0, parent.childIds.indexOf(args.groupId));
      const parentWorld = getNodeWorldMatrix(doc, parentId);
      const invParent = invertMatrix(parentWorld) ?? ([1, 0, 0, 1, 0, 0] as Matrix2D);

      const ops: DocOp[] = [];
      const promotedIds = [...groupNode.childIds];
      for (let i = 0; i < promotedIds.length; i += 1) {
        const cid = promotedIds[i]!;
        const childWorld = getNodeWorldMatrix(doc, cid);
        const newLocal = multiplyMatrices(invParent, childWorld);
        ops.push({
          op: 'move_node',
          nodeId: cid,
          newParentId: parentId,
          index: groupIndex + i,
        });
        ops.push({
          op: 'update_node',
          nodeId: cid,
          patch: { transform: newLocal },
        });
      }
      ops.push({ op: 'delete_node', nodeId: args.groupId });

      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Ungroup ${groupNode.name}`,
        ops,
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      return jsonTextResult({
        ok: true,
        promotedNodeIds: promotedIds,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  server.registerTool(
    'apply_style',
    {
      title: 'Apply Style',
      description: 'Apply fills, strokes, effects, opacity, blendMode, or shared style IDs to nodes.',
      inputSchema: {
        nodeIds: z.array(z.string().min(1)).min(1),
        fills: z.array(z.unknown()).optional(),
        fill: z.unknown().optional(),
        strokes: z.array(z.unknown()).optional(),
        stroke: z.unknown().optional(),
        effects: z.array(z.unknown()).optional(),
        opacity: z.number().min(0).max(1).optional(),
        blendMode: z.string().optional(),
        fillStyleId: z.string().optional(),
        strokeStyleId: z.string().optional(),
        effectStyleId: z.string().optional(),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('apply_style', async (args) => {
      const doc = workingDocument(args.txId);
      const patch: Record<string, unknown> = {};
      if (args.fills !== undefined || args.fill !== undefined) {
        patch.fills = normalizeFillsInput(args.fills, args.fill, []);
      }
      if (args.strokes !== undefined || args.stroke !== undefined) {
        patch.strokes = normalizeStrokesInput(args.strokes, args.stroke);
      }
      if (args.effects !== undefined) {
        patch.effects = args.effects;
      }
      if (args.opacity !== undefined) patch.opacity = args.opacity;
      if (args.blendMode !== undefined) patch.blendMode = args.blendMode;
      if (args.fillStyleId !== undefined) patch.fillStyleId = args.fillStyleId;
      if (args.strokeStyleId !== undefined) patch.strokeStyleId = args.strokeStyleId;
      if (args.effectStyleId !== undefined) patch.effectStyleId = args.effectStyleId;

      const ops: DocOp[] = [];
      for (const nodeId of args.nodeIds) {
        if (!doc.nodes[nodeId]) {
          return errorTextResult(`Node "${nodeId}" not found.`);
        }
        ops.push({
          op: 'update_node',
          nodeId,
          patch: cloneDocument(patch),
        });
      }

      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Apply style to ${args.nodeIds.length} node(s)`,
        ops,
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      return jsonTextResult({ ok: true, version: res.version, txId: res.txId });
    })
  );

  // =========================================================================
  // P1 Creation, Layout, Booleans, Alignment & Design System Tools
  // =========================================================================

  server.registerTool(
    'create_image',
    {
      title: 'Create Image',
      description:
        'Create an IMAGE node with optional base64 image payload (registered as an embedded AssetRecord) or existing assetId.',
      inputSchema: {
        parentId: z.string().optional(),
        name: z.string().optional(),
        assetId: z.string().optional(),
        dataBase64: z.string().optional(),
        mimeType: z.string().optional(),
        width: z.number().positive(),
        height: z.number().positive(),
        x: z.number().optional(),
        y: z.number().optional(),
        scaleMode: z.enum(['FILL', 'FIT', 'CROP', 'TILE']).optional(),
        opacity: z.number().min(0).max(1).optional(),
        constraints: ConstraintsSpecSchema.partial().optional(),
        layoutAlign: LayoutAlignZod.optional(),
        layoutSizingHorizontal: LayoutSizingZod.optional(),
        layoutSizingVertical: LayoutSizingZod.optional(),
        layoutPositioning: LayoutPositioningZod.optional(),
        index: z.number().int().min(0).optional(),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('create_image', async (args) => {
      const doc = workingDocument(args.txId);
      const parentId = args.parentId ?? doc.activePageId;
      if (!doc.nodes[parentId]) {
        return errorTextResult(`Parent node "${parentId}" not found.`);
      }

      const { imageNode, assetRecord, assetBytes } = buildImageNodeAndAsset(doc, {
        ...args,
        parentId,
      });

      const ops: DocOp[] = [];
      if (assetRecord) {
        ops.push({ op: 'set_asset', asset: assetRecord });
      }
      ops.push({
        op: 'create_node',
        parentId,
        ...(args.index !== undefined ? { index: args.index } : {}),
        node: imageNode,
      });

      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Create image ${imageNode.name}`,
        ops,
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);

      if (assetBytes) {
        if ('staged' in res && res.staged && args.txId) {
          const staged = stagedTransactions.get(args.txId);
          if (staged) {
            staged.pendingAssets = staged.pendingAssets ?? [];
            staged.pendingAssets.push({
              assetId: imageNode.assetId,
              bytes: assetBytes,
            });
          }
        } else {
          await backend.setAssetBytes(imageNode.assetId, assetBytes, doc.id);
        }
      }

      return jsonTextResult({
        ok: true,
        nodeId: imageNode.id,
        assetId: imageNode.assetId,
        parentId,
        size: imageNode.size,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  server.registerTool(
    'boolean_operation',
    {
      title: 'Boolean Operation',
      description:
        'Perform UNION, SUBTRACT, INTERSECT, EXCLUDE, or DIVIDE on vector/shape nodes, either non-destructively (BOOLEAN_OP) or destructively (editable VECTOR_PATH nodes).',
      inputSchema: {
        nodeIds: z.array(z.string().min(1)).min(1),
        operation: z.enum(['UNION', 'SUBTRACT', 'INTERSECT', 'EXCLUDE', 'DIVIDE']),
        nonDestructive: z.boolean().optional(),
        name: z.string().optional(),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('boolean_operation', async (args) => {
      const doc = workingDocument(args.txId);
      const built = await buildBooleanOperationOps(doc, {
        nodeIds: args.nodeIds,
        operation: args.operation,
        nonDestructive: args.nonDestructive,
        name: args.name,
      });

      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Boolean ${args.operation}`,
        ops: built.ops,
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);

      return jsonTextResult({
        ok: true,
        operation: args.operation,
        nonDestructive: built.nonDestructive,
        ...(built.nonDestructive
          ? { nodeId: built.createdNodeIds[0] }
          : { nodeIds: built.createdNodeIds }),
        version: res.version,
        txId: res.txId,
      });
    })
  );

  server.registerTool(
    'set_auto_layout',
    {
      title: 'Set Auto Layout',
      description:
        'Configure Auto Layout on a FRAME/COMPONENT/COMPONENT_SET and/or child layoutSizingHorizontal, layoutSizingVertical, and layoutPositioning.',
      inputSchema: {
        nodeId: z.string().min(1),
        autoLayout: PartialAutoLayoutZod.optional(),
        layoutAlign: LayoutAlignZod.optional(),
        layoutSizingHorizontal: LayoutSizingZod.optional(),
        layoutSizingVertical: LayoutSizingZod.optional(),
        layoutPositioning: LayoutPositioningZod.optional(),
        minWidth: z.number().nonnegative().optional(),
        maxWidth: z.number().nonnegative().optional(),
        minHeight: z.number().nonnegative().optional(),
        maxHeight: z.number().nonnegative().optional(),
        childrenSizing: z
          .array(
            z.object({
              nodeId: z.string().min(1),
              layoutAlign: LayoutAlignZod.optional(),
              layoutSizingHorizontal: LayoutSizingZod.optional(),
              layoutSizingVertical: LayoutSizingZod.optional(),
              layoutPositioning: LayoutPositioningZod.optional(),
              minWidth: z.number().nonnegative().optional(),
              maxWidth: z.number().nonnegative().optional(),
              minHeight: z.number().nonnegative().optional(),
              maxHeight: z.number().nonnegative().optional(),
            })
          )
          .optional(),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('set_auto_layout', async (args) => {
      const doc = workingDocument(args.txId);
      const target = doc.nodes[args.nodeId];
      if (!target) {
        return errorTextResult(`Node "${args.nodeId}" not found.`);
      }

      const patch: Record<string, unknown> = {};
      if (args.autoLayout !== undefined) {
        if (
          target.type !== 'FRAME' &&
          target.type !== 'COMPONENT' &&
          target.type !== 'COMPONENT_SET'
        ) {
          return errorTextResult(
            `Node "${args.nodeId}" is type "${target.type}"; autoLayout can only be set on FRAME, COMPONENT, or COMPONENT_SET.`
          );
        }
        patch.autoLayout = normalizeAutoLayoutInput(
          args.autoLayout,
          target.autoLayout
        );
      }
      if (args.layoutAlign !== undefined) patch.layoutAlign = args.layoutAlign;
      if (args.layoutSizingHorizontal !== undefined) {
        patch.layoutSizingHorizontal = args.layoutSizingHorizontal;
      }
      if (args.layoutSizingVertical !== undefined) {
        patch.layoutSizingVertical = args.layoutSizingVertical;
      }
      if (args.layoutPositioning !== undefined) {
        patch.layoutPositioning = args.layoutPositioning;
      }
      if (args.minWidth !== undefined) patch.minWidth = args.minWidth;
      if (args.maxWidth !== undefined) patch.maxWidth = args.maxWidth;
      if (args.minHeight !== undefined) patch.minHeight = args.minHeight;
      if (args.maxHeight !== undefined) patch.maxHeight = args.maxHeight;

      const ops: DocOp[] = [];
      if (Object.keys(patch).length > 0) {
        ops.push({ op: 'update_node', nodeId: args.nodeId, patch });
      }

      if (args.childrenSizing) {
        for (const cs of args.childrenSizing) {
          if (!doc.nodes[cs.nodeId]) {
            return errorTextResult(`Child node "${cs.nodeId}" not found.`);
          }
          const childPatch: Record<string, unknown> = {};
          if (cs.layoutAlign !== undefined) childPatch.layoutAlign = cs.layoutAlign;
          if (cs.layoutSizingHorizontal !== undefined) {
            childPatch.layoutSizingHorizontal = cs.layoutSizingHorizontal;
          }
          if (cs.layoutSizingVertical !== undefined) {
            childPatch.layoutSizingVertical = cs.layoutSizingVertical;
          }
          if (cs.layoutPositioning !== undefined) {
            childPatch.layoutPositioning = cs.layoutPositioning;
          }
          if (cs.minWidth !== undefined) childPatch.minWidth = cs.minWidth;
          if (cs.maxWidth !== undefined) childPatch.maxWidth = cs.maxWidth;
          if (cs.minHeight !== undefined) childPatch.minHeight = cs.minHeight;
          if (cs.maxHeight !== undefined) childPatch.maxHeight = cs.maxHeight;
          if (Object.keys(childPatch).length > 0) {
            ops.push({ op: 'update_node', nodeId: cs.nodeId, patch: childPatch });
          }
        }
      }

      if (ops.length === 0) {
        return errorTextResult('No autoLayout or sizing properties provided.');
      }

      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Set Auto Layout on ${target.name}`,
        ops,
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);

      const updated = workingDocument(args.txId, doc.id).nodes[args.nodeId];
      return jsonTextResult({
        ok: true,
        nodeId: args.nodeId,
        size: updated?.size,
        transform: updated?.transform,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  server.registerTool(
    'set_constraints',
    {
      title: 'Set Constraints',
      description: 'Set horizontal and vertical resize constraints on a node.',
      inputSchema: {
        nodeId: z.string().min(1),
        constraints: ConstraintsSpecSchema.partial(),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('set_constraints', async (args) => {
      const doc = workingDocument(args.txId);
      const target = doc.nodes[args.nodeId];
      if (!target) {
        return errorTextResult(`Node "${args.nodeId}" not found.`);
      }
      const nextConstraints = normalizeConstraintsInput(
        args.constraints,
        target.constraints
      );
      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Set constraints on ${target.name}`,
        ops: [
          {
            op: 'update_node',
            nodeId: args.nodeId,
            patch: { constraints: nextConstraints },
          },
        ],
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      return jsonTextResult({
        ok: true,
        nodeId: args.nodeId,
        constraints: nextConstraints,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  server.registerTool(
    'align_distribute',
    {
      title: 'Align, Distribute & Tidy Up Nodes',
      description:
        'Align nodes (relative to SELECTION, ARTBOARD, or KEY_OBJECT), distribute spacing along an axis, or smart tidy up a selection grid.',
      inputSchema: {
        nodeIds: z.array(z.string().min(1)).min(1),
        mode: z.enum(['ALIGN', 'DISTRIBUTE', 'TIDY_UP']),
        alignment: z
          .enum(['LEFT', 'CENTER_H', 'RIGHT', 'TOP', 'CENTER_V', 'BOTTOM'])
          .optional(),
        alignTo: z.enum(['SELECTION', 'ARTBOARD', 'KEY_OBJECT']).optional(),
        keyNodeId: z.string().optional(),
        axis: z.enum(['HORIZONTAL', 'VERTICAL']).optional(),
        spacing: z.number().optional(),
        gapX: z.number().optional(),
        gapY: z.number().optional(),
        columns: z.number().int().positive().optional(),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('align_distribute', async (args) => {
      const doc = workingDocument(args.txId);
      for (const nid of args.nodeIds) {
        if (!doc.nodes[nid]) {
          return errorTextResult(`Node "${nid}" not found.`);
        }
      }

      let ops: DocOp[];
      if (args.mode === 'ALIGN') {
        if (!args.alignment) {
          return errorTextResult('alignment is required when mode is "ALIGN".');
        }
        ops = alignNodes(
          doc,
          args.nodeIds,
          args.alignment,
          args.alignTo ?? 'SELECTION',
          args.keyNodeId
        );
      } else if (args.mode === 'DISTRIBUTE') {
        ops = distributeNodes(
          doc,
          args.nodeIds,
          args.axis ?? 'HORIZONTAL',
          args.spacing
        );
      } else {
        ops = tidyUpSelection(doc, args.nodeIds, {
          gapX: args.gapX ?? args.spacing,
          gapY: args.gapY ?? args.spacing,
          columns: args.columns,
        });
      }

      if (ops.length === 0) {
        return jsonTextResult({
          ok: true,
          mode: args.mode,
          movedCount: 0,
          version: doc.version,
        });
      }

      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Align/Distribute (${args.mode})`,
        ops,
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      return jsonTextResult({
        ok: true,
        mode: args.mode,
        movedCount: ops.length,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  // =========================================================================
  // 17.3 Components, Variants & Variables
  // =========================================================================

  server.registerTool(
    'list_components',
    {
      title: 'List Components',
      description: 'List all COMPONENT and COMPONENT_SET definitions in the document.',
      inputSchema: {
        txId: z.string().optional(),
        includeSets: z.boolean().default(true),
        docId: z.string().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    wrapTool('list_components', ({ txId, includeSets, docId }) => {
      const doc = workingDocument(txId, docId);
      const seen = new Set<string>();
      const components: Array<Record<string, unknown>> = [];
      const componentSets: Array<Record<string, unknown>> = [];

      const collectNode = (node: SceneNode | undefined) => {
        if (!node || seen.has(node.id)) return;
        if (node.type === 'COMPONENT') {
          seen.add(node.id);
          components.push({
            id: node.id,
            name: node.name,
            componentKey: node.componentKey,
            description: node.description,
            parentId: node.parentId,
            size: node.size,
            propertyDefs: node.propertyDefs,
            variantAxes: node.variantAxes,
          });
        } else if (includeSets && node.type === 'COMPONENT_SET') {
          seen.add(node.id);
          componentSets.push({
            id: node.id,
            name: node.name,
            componentKey: node.componentKey,
            description: node.description,
            variantAxes: node.variantAxes,
            propertyDefs: node.propertyDefs,
            childIds: node.childIds,
          });
        }
      };

      for (const cid of doc.componentIds) {
        collectNode(doc.nodes[cid]);
      }
      for (const node of Object.values(doc.nodes)) {
        if (node.type === 'COMPONENT' || node.type === 'COMPONENT_SET') {
          collectNode(node);
        }
      }

      return jsonTextResult({ components, componentSets });
    })
  );

  server.registerTool(
    'create_component',
    {
      title: 'Create Component',
      description: 'Convert an existing node/frame into a reusable COMPONENT master.',
      inputSchema: {
        nodeId: z.string().min(1),
        name: z.string().optional(),
        description: z.string().optional(),
        propertyDefs: z.record(z.string(), ComponentPropertyDefSchema).optional(),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('create_component', async (args) => {
      const doc = workingDocument(args.txId);
      const { ops, componentId } = createComponentOps(doc, args.nodeId, {
        name: args.name,
        description: args.description,
        propertyDefs: args.propertyDefs,
      });

      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Create component ${args.name ?? componentId}`,
        ops,
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      return jsonTextResult({
        ok: true,
        componentId,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  server.registerTool(
    'create_component_set',
    {
      title: 'Create Component Set (Variants)',
      description: 'Group multiple COMPONENT variants into a COMPONENT_SET with variant axes.',
      inputSchema: {
        componentIds: z.array(z.string().min(1)).min(1),
        name: z.string().min(1),
        axes: z.record(z.string(), z.array(z.string().min(1)).min(1)),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('create_component_set', async (args) => {
      const doc = workingDocument(args.txId);
      const { ops, componentSetId } = createComponentSetOps(doc, args.componentIds, {
        name: args.name,
        axes: args.axes,
      });

      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Create component set ${args.name}`,
        ops,
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      return jsonTextResult({
        ok: true,
        componentSetId,
        componentIds: args.componentIds,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  server.registerTool(
    'set_component_properties',
    {
      title: 'Set Component Properties',
      description:
        'Update propertyDefs, variantAxes, name, or description on a COMPONENT or COMPONENT_SET.',
      inputSchema: {
        componentId: z.string().min(1),
        name: z.string().optional(),
        description: z.string().optional(),
        propertyDefs: z.record(z.string(), ComponentPropertyDefSchema).optional(),
        variantAxes: z.record(z.string(), z.array(z.string())).optional(),
        mergePropertyDefs: z.boolean().default(true),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('set_component_properties', async (args) => {
      const doc = workingDocument(args.txId);
      const comp = doc.nodes[args.componentId];
      if (!comp || (comp.type !== 'COMPONENT' && comp.type !== 'COMPONENT_SET')) {
        return errorTextResult(
          `Node "${args.componentId}" is not a COMPONENT or COMPONENT_SET.`
        );
      }
      const patch: Record<string, unknown> = {};
      if (args.name !== undefined) patch.name = args.name;
      if (args.description !== undefined) patch.description = args.description;
      if (args.propertyDefs !== undefined) {
        patch.propertyDefs = args.mergePropertyDefs
          ? { ...comp.propertyDefs, ...cloneDocument(args.propertyDefs) }
          : cloneDocument(args.propertyDefs);
      }
      if (args.variantAxes !== undefined) {
        patch.variantAxes = cloneDocument(args.variantAxes);
      }

      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Update component properties ${comp.name}`,
        ops: [{ op: 'update_node', nodeId: args.componentId, patch }],
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      return jsonTextResult({
        ok: true,
        componentId: args.componentId,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  server.registerTool(
    'instantiate_component',
    {
      title: 'Instantiate Component',
      description:
        'Create an INSTANCE of a COMPONENT or COMPONENT_SET (optionally selecting variantValues).',
      inputSchema: {
        componentId: z.string().min(1),
        parentId: z.string().optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        variantValues: z.record(z.string(), z.string()).optional(),
        name: z.string().optional(),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('instantiate_component', async (args) => {
      const doc = workingDocument(args.txId);
      const parentId = args.parentId ?? doc.activePageId;
      const position =
        args.x !== undefined || args.y !== undefined
          ? { x: args.x ?? 0, y: args.y ?? 0 }
          : undefined;
      const { ops, instanceId } = instantiateComponentOps(
        doc,
        args.componentId,
        parentId,
        position,
        args.variantValues
      );
      if (args.name !== undefined) {
        ops.push({
          op: 'update_node',
          nodeId: instanceId,
          patch: { name: args.name },
        });
      }

      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Instantiate component ${args.componentId}`,
        ops,
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);

      const inst = workingDocument(args.txId, doc.id).nodes[instanceId];
      return jsonTextResult({
        ok: true,
        instanceId,
        componentId:
          inst && inst.type === 'INSTANCE' ? inst.componentId : args.componentId,
        parentId,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  server.registerTool(
    'set_instance_override',
    {
      title: 'Set Instance Override',
      description:
        'Apply property overrides (or variant switch via variantValues) to an INSTANCE root or one of its sub-nodes.',
      inputSchema: {
        instanceId: z.string().min(1),
        subNodePath: z.string().nullable().optional(),
        patch: z.record(z.string(), z.unknown()),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('set_instance_override', async (args) => {
      const doc = workingDocument(args.txId);
      const rawPatch = cloneDocument(args.patch);
      if (rawPatch.text !== undefined && rawPatch.rawText === undefined) {
        rawPatch.rawText = rawPatch.text;
        delete rawPatch.text;
      }
      if (rawPatch.fill !== undefined && rawPatch.fills === undefined) {
        rawPatch.fills = normalizeFillsInput(undefined, rawPatch.fill, []);
        delete rawPatch.fill;
      }
      if (rawPatch.fills !== undefined) {
        rawPatch.fills = normalizeFillsInput(rawPatch.fills, undefined, []);
      }
      if (rawPatch.stroke !== undefined && rawPatch.strokes === undefined) {
        rawPatch.strokes = normalizeStrokesInput(undefined, rawPatch.stroke);
        delete rawPatch.stroke;
      }
      if (rawPatch.strokes !== undefined) {
        rawPatch.strokes = normalizeStrokesInput(rawPatch.strokes);
      }
      if (
        typeof rawPatch.cornerRadius === 'number' &&
        rawPatch.cornerRadii === undefined
      ) {
        const r = rawPatch.cornerRadius;
        rawPatch.cornerRadii = [r, r, r, r];
        delete rawPatch.cornerRadius;
      }

      const ops = setInstanceOverrideOps(
        doc,
        args.instanceId,
        args.subNodePath ?? null,
        rawPatch
      );

      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Override instance ${args.instanceId}`,
        ops,
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      return jsonTextResult({
        ok: true,
        instanceId: args.instanceId,
        subNodePath: args.subNodePath ?? null,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  server.registerTool(
    'detach_instance',
    {
      title: 'Detach Instance',
      description: 'Detach an INSTANCE into a regular editable FRAME preserving overrides.',
      inputSchema: {
        instanceId: z.string().min(1),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('detach_instance', async (args) => {
      const doc = workingDocument(args.txId);
      const ops = detachInstanceOps(doc, args.instanceId);
      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Detach instance ${args.instanceId}`,
        ops,
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      return jsonTextResult({
        ok: true,
        frameId: args.instanceId,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  server.registerTool(
    'list_variables',
    {
      title: 'List Design Variables & Collections',
      description: 'List variable collections, modes, and design variables in the document.',
      inputSchema: {
        txId: z.string().optional(),
        collectionId: z.string().optional(),
        resolvedType: z.enum(['COLOR', 'FLOAT', 'STRING', 'BOOLEAN']).optional(),
        nameFilter: z.string().optional(),
        docId: z.string().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    wrapTool('list_variables', ({ txId, collectionId, resolvedType, nameFilter, docId }) => {
      const doc = workingDocument(txId, docId);
      const collections = Object.values(doc.variableCollections);
      let variables = Object.values(doc.variables);
      if (collectionId) {
        variables = variables.filter((v) => v.collectionId === collectionId);
      }
      if (resolvedType) {
        variables = variables.filter((v) => v.resolvedType === resolvedType);
      }
      if (nameFilter && nameFilter.trim()) {
        const lower = nameFilter.trim().toLowerCase();
        variables = variables.filter((v) => v.name.toLowerCase().includes(lower));
      }
      return jsonTextResult({ collections, variables });
    })
  );

  server.registerTool(
    'upsert_variable',
    {
      title: 'Upsert Design Variable (and Collection)',
      description:
        'Create or update a design variable and automatically create/update its VariableCollection and modes if needed.',
      inputSchema: {
        id: z.string().optional(),
        collectionId: z.string().optional(),
        collectionName: z.string().optional(),
        modes: z
          .array(
            z.union([
              z.string().min(1),
              z.object({ modeId: z.string().optional(), name: z.string().min(1) }),
            ])
          )
          .optional(),
        defaultModeName: z.string().optional(),
        name: z.string().min(1),
        resolvedType: z.enum(['COLOR', 'FLOAT', 'STRING', 'BOOLEAN']),
        scopes: z.array(VariableScopeSchema).optional(),
        valuesByMode: z.record(z.string(), z.unknown()),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('upsert_variable', async (args) => {
      const doc = workingDocument(args.txId);
      const { ops, variable, collection } = upsertVariableWithCollectionOps(
        doc,
        args
      );

      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Upsert variable ${variable.name}`,
        ops,
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      return jsonTextResult({
        ok: true,
        variableId: variable.id,
        collectionId: collection.id,
        modes: collection.modes,
        defaultModeId: collection.defaultModeId,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  server.registerTool(
    'set_variable_mode',
    {
      title: 'Set Variable Mode',
      description:
        'Switch the active variable mode for a collection on a PAGE, FRAME, or SceneNode (accepts modeId or mode name).',
      inputSchema: {
        nodeId: z.string().min(1),
        collectionId: z.string().min(1),
        modeId: z.string().min(1),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('set_variable_mode', async (args) => {
      const doc = workingDocument(args.txId);
      const resolved = resolveCollectionAndMode(
        doc,
        args.collectionId,
        args.modeId
      );
      const ops = setNodeActiveModeOps(
        doc,
        args.nodeId,
        resolved.collectionId,
        resolved.modeId
      );
      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Set variable mode ${resolved.modeId} on ${args.nodeId}`,
        ops,
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      return jsonTextResult({
        ok: true,
        nodeId: args.nodeId,
        collectionId: resolved.collectionId,
        modeId: resolved.modeId,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  // =========================================================================
  // 17.4 Procedural Art, Visual Node Graphs, Exploration & Print Textures (P2)
  // =========================================================================

  server.registerTool(
    'list_generators',
    {
      title: 'List Procedural Generators, Print Textures & Experimental Type Modes',
      description:
        'List all 25 geometry generators, 10 gradient art generators, flowField/particleSystem, 13 print textures, 12 experimental typography modes, and node graph templates.',
      inputSchema: {
        category: z
          .enum([
            'ALL',
            'GEOMETRY',
            'GRADIENT',
            'FLOW',
            'PRINT_TEXTURES',
            'EXPERIMENTAL_TYPE',
          ])
          .optional(),
      },
      annotations: { readOnlyHint: true },
    },
    wrapTool('list_generators', ({ category }) => {
      const cat = category ?? 'ALL';
      const discovery = {
        nodeGraphNodeCount: nodeGraphCatalog.length,
        nodeGraphCatalog: nodeGraphCatalog.map(({ op, name, category }) => ({ op, name, category })),
        experimentalTypeSchemas,
      };
      const geometryGenerators = listGeneratorsByCategory('GEOMETRY');
      const gradientGenerators = listGeneratorsByCategory('GRADIENT');
      const flowGenerators = listGeneratorsByCategory('FLOW');
      const allGenerators = getGeneratorCatalog();
      const templates = listNodeGraphTemplates().map((t) => ({
        id: t.id,
        name: t.name,
        labels: t.labels,
        description: t.description,
        width: t.width,
        height: t.height,
        seed: t.seed,
        exposedParams: t.exposedParams,
      }));

      if (cat === 'GEOMETRY') {
        return jsonTextResult({ ...discovery, geometryGenerators, count: geometryGenerators.length });
      }
      if (cat === 'GRADIENT') {
        return jsonTextResult({ ...discovery, gradientGenerators, count: gradientGenerators.length });
      }
      if (cat === 'FLOW') {
        return jsonTextResult({ ...discovery, flowGenerators, count: flowGenerators.length });
      }
      if (cat === 'PRINT_TEXTURES') {
        return jsonTextResult({ ...discovery,
          printTextures: PRINT_TEXTURE_CATALOG,
          count: PRINT_TEXTURE_CATALOG.length,
        });
      }
      if (cat === 'EXPERIMENTAL_TYPE') {
        return jsonTextResult({ ...discovery,
          experimentalTypeModes: EXPERIMENTAL_TYPE_MODES,
          count: EXPERIMENTAL_TYPE_MODES.length,
        });
      }

      return jsonTextResult({ ...discovery,
        geometryGenerators,
        gradientGenerators,
        flowGenerators,
        generators: allGenerators,
        printTextures: PRINT_TEXTURE_CATALOG,
        experimentalTypeModes: EXPERIMENTAL_TYPE_MODES,
        nodeGraphTemplates: templates,
      });
    })
  );

  server.registerTool(
    'create_procedural_layer',
    {
      title: 'Create Procedural Layer',
      description:
        'Create a non-destructive PROCEDURAL generator node (geometry, gradient art, or flowField).',
      inputSchema: {
        parentId: z.string().optional(),
        name: z.string().optional(),
        generatorType: GeneratorTypeSchema,
        seed: z.number().int().optional(),
        params: z.record(z.string(), z.unknown()).optional(),
        width: z.number().positive().optional(),
        height: z.number().positive().optional(),
        size: z
          .object({
            width: z.number().positive(),
            height: z.number().positive(),
          })
          .optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        lockSeed: z.boolean().optional(),
        opacity: z.number().min(0).max(1).optional(),
        blendMode: BlendModeSchema.optional(),
        index: z.number().int().min(0).optional(),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('create_procedural_layer', async (args) => {
      const doc = workingDocument(args.txId);
      const parentId = args.parentId ?? doc.activePageId;
      if (!doc.nodes[parentId]) {
        return errorTextResult(`Parent node "${parentId}" not found.`);
      }

      const procNode = buildProceduralNode({ ...args, parentId });
      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Create procedural ${procNode.generatorType}`,
        ops: [
          {
            op: 'create_node',
            parentId,
            ...(args.index !== undefined ? { index: args.index } : {}),
            node: procNode,
          },
        ],
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      return jsonTextResult({
        ok: true,
        nodeId: procNode.id,
        generatorType: procNode.generatorType,
        seed: procNode.seed,
        outputSummary: procNode.outputSummary,
        parentId,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  server.registerTool(
    'update_procedural_params',
    {
      title: 'Update Procedural Parameters',
      description:
        'Patch params, seed, lockSeed, or dimensions on an existing PROCEDURAL or NODE_GRAPH node.',
      inputSchema: {
        nodeId: z.string().min(1),
        params: z.record(z.string(), z.unknown()).optional(),
        mergeParams: z.boolean().default(true),
        seed: z.number().int().optional(),
        lockSeed: z.boolean().optional(),
        width: z.number().positive().optional(),
        height: z.number().positive().optional(),
        name: z.string().optional(),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('update_procedural_params', async (args) => {
      const doc = workingDocument(args.txId);
      const target = doc.nodes[args.nodeId];
      if (!target) {
        return errorTextResult(`Node "${args.nodeId}" not found.`);
      }

      if (target.type === 'PROCEDURAL') {
        const nextParams = args.params
          ? args.mergeParams
            ? { ...target.params, ...cloneDocument(args.params) }
            : cloneDocument(args.params)
          : cloneDocument(target.params);
        const nextSeed = args.seed ?? target.seed;
        const nextLockSeed = args.lockSeed ?? target.lockSeed;
        const nextSize =
          args.width !== undefined || args.height !== undefined
            ? {
                width: args.width ?? target.size.width,
                height: args.height ?? target.size.height,
              }
            : target.size;

        const preview = evaluateProceduralNode({
          ...target,
          params: nextParams,
          seed: nextSeed,
          size: nextSize,
          visible: true,
        });
        const outputSummary = computeOutputSummaryFromNodes(
          preview,
          nextSize.width,
          nextSize.height
        );

        const patch: Record<string, unknown> = {
          params: nextParams,
          seed: nextSeed,
          lockSeed: nextLockSeed,
          size: nextSize,
          outputSummary,
        };
        if (args.name !== undefined) patch.name = args.name;

        const res = await commitOrStageOps({
          txId: args.txId,
          label: `Update procedural ${target.name}`,
          ops: [{ op: 'update_node', nodeId: target.id, patch }],
          baseVersion: args.baseVersion,
          conflictPolicy: args.conflictPolicy,
        });
        if (!res.ok) return errorTextResult(res.error.message, res.error);
        return jsonTextResult({
          ok: true,
          nodeId: target.id,
          seed: nextSeed,
          lockSeed: nextLockSeed,
          params: nextParams,
          outputSummary,
          version: res.version,
          txId: res.txId,
        });
      }

      if (target.type === 'NODE_GRAPH') {
        const nextExposed = args.params
          ? args.mergeParams
            ? { ...target.exposedParams, ...cloneDocument(args.params) }
            : cloneDocument(args.params)
          : cloneDocument(target.exposedParams);
        const nextSeed = args.seed ?? target.seed;
        const nextSize =
          args.width !== undefined || args.height !== undefined
            ? {
                width: args.width ?? target.size.width,
                height: args.height ?? target.size.height,
              }
            : target.size;

        const evalRes = await evaluateVisualNodeGraph(target.graph, {
          exposedParams: nextExposed,
          seed: nextSeed,
          width: nextSize.width,
          height: nextSize.height,
          doc,
          nodeId: target.id,
        });
        const outputSummary = computeOutputSummaryFromNodes(
          evalRes.nodes,
          nextSize.width,
          nextSize.height
        );

        const patch: Record<string, unknown> = {
          exposedParams: nextExposed,
          seed: nextSeed,
          size: nextSize,
          outputSummary,
        };
        if (args.name !== undefined) patch.name = args.name;

        const res = await commitOrStageOps({
          txId: args.txId,
          label: `Update node graph ${target.name}`,
          ops: [{ op: 'update_node', nodeId: target.id, patch }],
          baseVersion: args.baseVersion,
          conflictPolicy: args.conflictPolicy,
        });
        if (!res.ok) return errorTextResult(res.error.message, res.error);
        return jsonTextResult({
          ok: true,
          nodeId: target.id,
          seed: nextSeed,
          exposedParams: nextExposed,
          outputSummary,
          version: res.version,
          txId: res.txId,
        });
      }

      return errorTextResult(
        `Node "${args.nodeId}" is type "${target.type}"; expected PROCEDURAL or NODE_GRAPH.`
      );
    })
  );

  server.registerTool(
    'convert_procedural_to_paths',
    {
      title: 'Convert Procedural or Node Graph to Editable Layers',
      description:
        'Materialize a PROCEDURAL or NODE_GRAPH node into an editable GROUP containing VECTOR_PATH/SHAPE child layers.',
      inputSchema: {
        nodeId: z.string().min(1),
        keepGeneratorInstance: z.boolean().optional(),
        groupName: z.string().optional(),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('convert_procedural_to_paths', async (args) => {
      const doc = workingDocument(args.txId);
      const target = doc.nodes[args.nodeId];
      if (!target) {
        return errorTextResult(`Node "${args.nodeId}" not found.`);
      }

      let ops: DocOp[];
      if (target.type === 'PROCEDURAL') {
        ops = convertProceduralToEditableLayersOps(doc, args.nodeId, {
          keepGeneratorInstance: args.keepGeneratorInstance,
          groupName: args.groupName,
        });
      } else if (target.type === 'NODE_GRAPH') {
        ops = await convertNodeGraphToEditableLayersOps(doc, args.nodeId, {
          keepGraphInstance: args.keepGeneratorInstance,
          groupName: args.groupName,
          doc,
        });
      } else {
        return errorTextResult(
          `Node "${args.nodeId}" is type "${target.type}"; expected PROCEDURAL or NODE_GRAPH.`
        );
      }

      if (ops.length === 0) {
        return errorTextResult(
          `Could not convert node "${args.nodeId}" to editable layers.`
        );
      }

      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Convert ${target.name} to editable paths`,
        ops,
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);

      const groupOp = ops.find(
        (o): o is Extract<DocOp, { op: 'create_node' }> =>
          o.op === 'create_node' && o.node.type === 'GROUP'
      );
      const createdNodeIds = ops
        .filter(
          (o): o is Extract<DocOp, { op: 'create_node' }> =>
            o.op === 'create_node' && o.node.type !== 'GROUP'
        )
        .map((o) => o.node.id);

      return jsonTextResult({
        ok: true,
        groupId: groupOp?.node.id ?? null,
        createdNodeIds,
        count: createdNodeIds.length,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  server.registerTool(
    'create_node_graph',
    {
      title: 'Create Visual Node Graph Layer',
      description:
        'Create a non-destructive NODE_GRAPH layer from a VisualNodeGraph or built-in template ("Radial Kinetic Ring", "Voronoi Mosaic", "Flow Field Streamlines", "Swiss Noise Grid").',
      inputSchema: {
        parentId: z.string().optional(),
        name: z.string().optional(),
        template: z.string().optional(),
        graph: VisualNodeGraphSchema.optional(),
        exposedParams: z.record(z.string(), z.unknown()).optional(),
        seed: z.number().int().optional(),
        width: z.number().positive().optional(),
        height: z.number().positive().optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        opacity: z.number().min(0).max(1).optional(),
        blendMode: BlendModeSchema.optional(),
        index: z.number().int().min(0).optional(),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('create_node_graph', async (args) => {
      const doc = workingDocument(args.txId);
      const parentId = args.parentId ?? doc.activePageId;
      if (!doc.nodes[parentId]) {
        return errorTextResult(`Parent node "${parentId}" not found.`);
      }

      const ngNode = buildNodeGraphNode({ ...args, parentId });
      const evalRes = await evaluateVisualNodeGraph(ngNode.graph, {
        exposedParams: ngNode.exposedParams,
        seed: ngNode.seed,
        width: ngNode.size.width,
        height: ngNode.size.height,
        doc,
        nodeId: ngNode.id,
      });
      ngNode.outputSummary = computeOutputSummaryFromNodes(
        evalRes.nodes,
        ngNode.size.width,
        ngNode.size.height
      );

      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Create node graph ${ngNode.name}`,
        ops: [
          {
            op: 'create_node',
            parentId,
            ...(args.index !== undefined ? { index: args.index } : {}),
            node: ngNode,
          },
        ],
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);

      return jsonTextResult({
        ok: true,
        nodeId: ngNode.id,
        name: ngNode.name,
        seed: ngNode.seed,
        exposedParams: ngNode.exposedParams,
        outputSummary: ngNode.outputSummary,
        parentId,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  server.registerTool(
    'run_exploration_batch',
    {
      title: 'Run Local Exploration Batch',
      description:
        'Generate deterministic parameter/seed variations for a PROCEDURAL generator or NODE_GRAPH, returning recipes and summaries, and optionally inserting a chosen variation.',
      inputSchema: {
        nodeId: z.string().optional(),
        generatorType: GeneratorTypeSchema.optional(),
        template: z.string().optional(),
        graph: VisualNodeGraphSchema.optional(),
        baseParams: z.record(z.string(), z.unknown()).optional(),
        width: z.number().positive().optional(),
        height: z.number().positive().optional(),
        target: z
          .discriminatedUnion('kind', [
            z.object({
              kind: z.literal('PROCEDURAL'),
              generatorType: GeneratorTypeSchema,
              baseParams: z.record(z.string(), z.unknown()).default({}),
              width: z.number().positive().optional(),
              height: z.number().positive().optional(),
            }),
            z.object({
              kind: z.literal('NODE_GRAPH'),
              graph: VisualNodeGraphSchema,
              baseParams: z.record(z.string(), z.unknown()).default({}),
              width: z.number().positive().optional(),
              height: z.number().positive().optional(),
            }),
          ])
          .optional(),
        ranges: z
          .array(
            z.object({
              key: z.string().min(1),
              min: z.number().optional(),
              max: z.number().optional(),
              values: z.array(z.unknown()).optional(),
            })
          )
          .default([]),
        seedStart: z.number().int().default(1),
        count: z.number().int().min(1).max(64).default(6),
        mode: z.enum(['GRID', 'RANDOM', 'LATIN_HYPERCUBE']).default('LATIN_HYPERCUBE'),
        name: z.string().optional(),
        insertIndex: z.number().int().min(0).optional(),
        parentId: z.string().optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('run_exploration_batch', async (args) => {
      const doc = workingDocument(args.txId);

      let target: ExplorationTarget;
      if (args.target) {
        target = args.target as ExplorationTarget;
      } else if (args.nodeId) {
        const node = doc.nodes[args.nodeId];
        if (!node) {
          return errorTextResult(`Node "${args.nodeId}" not found.`);
        }
        if (node.type === 'PROCEDURAL') {
          target = {
            kind: 'PROCEDURAL',
            generatorType: node.generatorType,
            baseParams: {
              ...cloneDocument(node.params),
              ...(args.baseParams ? cloneDocument(args.baseParams) : {}),
            },
            width: args.width ?? node.size.width,
            height: args.height ?? node.size.height,
          };
        } else if (node.type === 'NODE_GRAPH') {
          target = {
            kind: 'NODE_GRAPH',
            graph: cloneDocument(node.graph),
            baseParams: {
              ...cloneDocument(node.exposedParams),
              ...(args.baseParams ? cloneDocument(args.baseParams) : {}),
            },
            width: args.width ?? node.size.width,
            height: args.height ?? node.size.height,
          };
        } else {
          return errorTextResult(
            `Node "${args.nodeId}" is type "${node.type}"; expected PROCEDURAL or NODE_GRAPH.`
          );
        }
      } else if (args.generatorType) {
        target = {
          kind: 'PROCEDURAL',
          generatorType: args.generatorType,
          baseParams: args.baseParams ? cloneDocument(args.baseParams) : {},
          width: args.width ?? 480,
          height: args.height ?? 480,
        };
      } else if (args.template || args.graph) {
        const tpl = args.template
          ? resolveNodeGraphTemplateByNameOrId(args.template)
          : undefined;
        if (args.template && !tpl) {
          return errorTextResult(`Template "${args.template}" not found.`);
        }
        const graph = args.graph ?? tpl?.graph;
        if (!graph) {
          return errorTextResult('No graph or valid template provided.');
        }
        target = {
          kind: 'NODE_GRAPH',
          graph: cloneDocument(graph),
          baseParams: {
            ...(tpl?.exposedParams ? cloneDocument(tpl.exposedParams) : {}),
            ...(args.baseParams ? cloneDocument(args.baseParams) : {}),
          },
          width: args.width ?? tpl?.width ?? 480,
          height: args.height ?? tpl?.height ?? 480,
        };
      } else {
        return errorTextResult(
          'Provide one of target, nodeId, generatorType, template, or graph.'
        );
      }

      const batch = await runLocalExplorationBatch({
        target,
        ranges: args.ranges,
        seedStart: args.seedStart,
        count: args.count,
        mode: args.mode,
        name: args.name,
      });

      let insertedNodeId: string | undefined;
      let txVersion: number | undefined;
      let txIdOut: string | undefined;

      if (args.insertIndex !== undefined) {
        const chosen = batch.variations[args.insertIndex];
        if (!chosen) {
          return errorTextResult(
            `insertIndex ${args.insertIndex} is out of range (0..${batch.variations.length - 1}).`
          );
        }
        const parentId = args.parentId ?? doc.activePageId;
        const insertOps = createVariationInsertionOps(doc, parentId, chosen, {
          x: args.x ?? 0,
          y: args.y ?? 0,
        });
        if (insertOps.length === 0) {
          return errorTextResult(`Parent node "${parentId}" not found.`);
        }
        const firstCreate = insertOps[0] as Extract<DocOp, { op: 'create_node' }>;
        insertedNodeId = firstCreate.node.id;

        const res = await commitOrStageOps({
          txId: args.txId,
          label: `Insert exploration variation #${args.insertIndex + 1}`,
          ops: insertOps,
          baseVersion: args.baseVersion,
          conflictPolicy: args.conflictPolicy,
        });
        if (!res.ok) return errorTextResult(res.error.message, res.error);
        txVersion = res.version;
        txIdOut = res.txId;
      }

      return jsonTextResult({
        ok: true,
        recipe: batch.recipe,
        variations: batch.variations.map((v) => ({
          id: v.id,
          index: v.index,
          seed: v.seed,
          params: v.params,
          summary: v.summary,
        })),
        durationMs: batch.durationMs,
        ...(insertedNodeId !== undefined ? { insertedNodeId } : {}),
        ...(txVersion !== undefined ? { version: txVersion } : {}),
        ...(txIdOut !== undefined ? { txId: txIdOut } : {}),
      });
    })
  );

  server.registerTool(
    'update_image_adjustments',
    {
      title: 'Update Image Adjustments',
      description:
        'Update non-destructive ImageAdjustments (exposure, contrast, hue, saturation, temperature, tint, grayscale, levels, curves, sharpen) on an IMAGE node.',
      inputSchema: {
        nodeId: z.string().min(1),
        adjustments: z.object({
          exposure: z.number().min(-2).max(2).optional(),
          contrast: z.number().min(-1).max(1).optional(),
          hue: z.number().min(-180).max(180).optional(),
          saturation: z.number().min(-1).max(1).optional(),
          temperature: z.number().min(-1).max(1).optional(),
          tint: z.number().min(-1).max(1).optional(),
          grayscale: z.boolean().optional(),
          levels: z
            .object({
              black: z.number().optional(),
              gamma: z.number().positive().optional(),
              white: z.number().optional(),
            })
            .optional(),
          curves: z
            .object({
              master: z.array(PointSchema).optional(),
              r: z.array(PointSchema).optional(),
              g: z.array(PointSchema).optional(),
              b: z.array(PointSchema).optional(),
            })
            .optional(),
          sharpen: z.number().min(0).max(1).optional(),
        }),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('update_image_adjustments', async (args) => {
      const doc = workingDocument(args.txId);
      const target = doc.nodes[args.nodeId];
      if (!target) {
        return errorTextResult(`Node "${args.nodeId}" not found.`);
      }
      if (target.type !== 'IMAGE') {
        return errorTextResult(
          `Node "${args.nodeId}" is type "${target.type}"; expected IMAGE.`
        );
      }

      const nextAdjustments = mergeImageAdjustmentsInput(
        target.adjustments,
        args.adjustments
      );
      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Update image adjustments on ${target.name}`,
        ops: [
          {
            op: 'update_node',
            nodeId: args.nodeId,
            patch: { adjustments: nextAdjustments },
          },
        ],
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      return jsonTextResult({
        ok: true,
        nodeId: args.nodeId,
        adjustments: nextAdjustments,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  server.registerTool(
    'set_print_textures',
    {
      title: 'Set Print Textures',
      description:
        'Set non-destructive PrintTextureLayer stack on an IMAGE node (printTextures) or any SceneNode (pluginData.__printTextures).',
      inputSchema: {
        nodeId: z.string().min(1),
        printTextures: z.array(
          z.object({
            id: z.string().optional(),
            kind: PrintTextureKindSchema,
            visible: z.boolean().optional(),
            scale: z.number().positive().optional(),
            density: z.number().min(0).optional(),
            intensity: z.number().min(0).optional(),
            angle: z.number().optional(),
            angleDeg: z.number().optional(),
            seed: z.number().optional(),
            inkColors: z.array(z.unknown()).optional(),
            blendMode: BlendModeSchema.optional(),
          })
        ),
        txId: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
      },
    },
    wrapTool('set_print_textures', async (args) => {
      const doc = workingDocument(args.txId);
      const target = doc.nodes[args.nodeId];
      if (!target) {
        return errorTextResult(`Node "${args.nodeId}" not found.`);
      }

      const normalized = normalizePrintTextureLayersInput(args.printTextures);
      const patch: Record<string, unknown> =
        target.type === 'IMAGE'
          ? { printTextures: normalized }
          : {
              pluginData: {
                ...(target.pluginData ?? {}),
                __printTextures: { layers: normalized },
              },
            };

      const res = await commitOrStageOps({
        txId: args.txId,
        label: `Set print textures on ${target.name}`,
        ops: [{ op: 'update_node', nodeId: args.nodeId, patch }],
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      return jsonTextResult({
        ok: true,
        nodeId: args.nodeId,
        printTextures: normalized,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  // =========================================================================
  // 17.5 Visual Feedback & Objective Metrics
  // =========================================================================

  server.registerTool(
    'capture_screenshot',
    {
      title: 'Capture Screenshot',
      description:
        'Render and capture a real PNG/JPEG/WebP screenshot of the live canvas, page, artboard, or node with objective visual metrics.',
      inputSchema: {
        docId: z.string().optional(),
        target: z.enum(['VIEWPORT', 'PAGE', 'ARTBOARD', 'NODE']).default('PAGE'),
        nodeId: z.string().optional(),
        pageId: z.string().optional(),
        width: z.number().int().positive().max(4096).optional(),
        height: z.number().int().positive().max(4096).optional(),
        scale: z.number().min(0.1).max(4).optional(),
        format: z.enum(['png', 'jpeg', 'webp']).default('png'),
        quality: z.number().int().min(1).max(100).optional(),
        background: z.string().optional(),
        includeMetrics: z.boolean().default(true),
      },
      annotations: { readOnlyHint: true },
    },
    wrapTool('capture_screenshot', async (args) => {
      const result = await backend.captureScreenshot({
        docId: args.docId,
        target: args.target,
        nodeId: args.nodeId,
        pageId: args.pageId,
        width: args.width,
        height: args.height,
        scale: args.scale,
        format: args.format,
        quality: args.quality,
        background: args.background,
      });

      const base64 = Buffer.from(result.buffer).toString('base64');
      const summary = {
        width: result.width,
        height: result.height,
        mimeType: result.mimeType,
        bounds: result.bounds,
        ...(args.includeMetrics ? { metrics: result.metrics } : {}),
      };

      return {
        content: [
          {
            type: 'image',
            data: base64,
            mimeType: result.mimeType,
          },
          {
            type: 'text',
            text: JSON.stringify(summary, null, 2),
          },
        ],
      };
    })
  );

  server.registerTool(
    'inspect_visual_metrics',
    {
      title: 'Inspect Visual Metrics',
      description:
        'Render the target region and compute objective pixel coverage, dominant colors, sibling overlaps, clipped children, and WCAG text contrast.',
      inputSchema: {
        docId: z.string().optional(),
        target: z.enum(['VIEWPORT', 'PAGE', 'ARTBOARD', 'NODE']).default('PAGE'),
        nodeId: z.string().optional(),
        pageId: z.string().optional(),
        width: z.number().int().positive().max(4096).optional(),
        height: z.number().int().positive().max(4096).optional(),
        scale: z.number().min(0.1).max(4).optional(),
        background: z.string().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    wrapTool('inspect_visual_metrics', async (args) => {
      const result = await backend.captureScreenshot({
        docId: args.docId,
        target: args.target,
        nodeId: args.nodeId,
        pageId: args.pageId,
        width: args.width,
        height: args.height,
        scale: args.scale,
        format: 'png',
        background: args.background,
      });
      return jsonTextResult({
        width: result.width,
        height: result.height,
        bounds: result.bounds,
        metrics: result.metrics,
      });
    })
  );

  // =========================================================================
  // 17.6 Export & Save
  // =========================================================================

  server.registerTool(
    'export_nodes',
    {
      title: 'Export Nodes',
      description:
        'Export document or specific nodes to SVG, PNG, JPEG, WEBP, PDF, JSON, DESIGN_TOKENS, CSS, HTML, or FIGMA_BRIDGE into an allowlisted local path.',
      inputSchema: {
        docId: z.string().optional(),
        outputPath: z.string().min(1).describe('Allowlisted local output file path'),
        format: z
          .enum([
            'SVG',
            'PNG',
            'JPEG',
            'WEBP',
            'PDF',
            'JSON',
            'DESIGN_TOKENS',
            'CSS',
            'HTML',
            'FIGMA_BRIDGE',
          ])
          .describe('Target export format'),
        nodeIds: z.array(z.string().min(1)).optional().describe('Optional subset of node IDs to export'),
        pageId: z.string().optional().describe('Optional page ID (defaults to active page)'),
        scale: z.number().min(0.1).max(8).optional().describe('Raster export scale factor (0.1..8)'),
        dpi: z.number().min(36).max(600).optional().describe('Export DPI (36..600)'),
        quality: z.number().int().min(1).max(100).optional().describe('JPEG/WebP quality (1..100)'),
        transparent: z.boolean().optional().describe('Transparent background for PNG/WebP/SVG'),
        optimizeSvg: z.boolean().optional().describe('Optimize exported SVG via SVGO'),
        includeBackground: z.boolean().optional().describe('Include page background fill'),
      },
    },
    wrapTool('export_nodes', async (args) => {
      type ToolExportFormat =
        | ExportFormat
        | 'HTML'
        | 'FIGMA_BRIDGE';
      const extMap: Record<ToolExportFormat, string[]> = {
        SVG: ['.svg'],
        PNG: ['.png'],
        JPEG: ['.jpg', '.jpeg'],
        WEBP: ['.webp'],
        PDF: ['.pdf'],
        JSON: ['.json'],
        DESIGN_TOKENS: ['.json'],
        CSS: ['.css'],
        HTML: ['.html', '.htm'],
        FIGMA_BRIDGE: ['.json'],
      };
      const resolvedPath = await assertAllowedOutputPath(args.outputPath, {
        allowedDirs: allowedOutputDirs,
        allowedExtensions: extMap[args.format],
      });

      const doc = backend.getDocumentState(args.docId);
      const assets = backend.getAssets(doc.id);

      let exported: { bytes: Uint8Array; mimeType: string; warnings: string[] };
      if (args.format === 'HTML') {
        const svgExport = await exportNodesToFormat(doc, {
          format: 'SVG',
          transparent: args.transparent,
          nodeIds: args.nodeIds,
          pageId: args.pageId,
          optimizeSvg: args.optimizeSvg,
          includeBackground: args.includeBackground,
          assets,
        });
        const svgMarkup = Buffer.from(svgExport.bytes).toString('utf8');
        const cssVars = exportCssVariables(doc);
        const escapedTitle = doc.metadata.title
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;');
        const html = [
          '<!DOCTYPE html>',
          '<html lang="en">',
          '<head>',
          '  <meta charset="utf-8" />',
          '  <meta name="viewport" content="width=device-width, initial-scale=1" />',
          `  <title>${escapedTitle}</title>`,
          '  <style>',
          cssVars,
          '    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0f172a; }',
          '    svg { max-width: 100%; height: auto; display: block; }',
          '  </style>',
          '</head>',
          '<body>',
          svgMarkup,
          '</body>',
          '</html>',
          '',
        ].join('\n');
        exported = {
          bytes: new Uint8Array(Buffer.from(html, 'utf8')),
          mimeType: 'text/html',
          warnings: svgExport.warnings,
        };
      } else {
        exported = await exportNodesToFormat(doc, {
          format: args.format,
          nodeIds: args.nodeIds,
          pageId: args.pageId,
          scale: args.scale,
          dpi: args.dpi,
          quality: args.quality,
          transparent: args.transparent,
          optimizeSvg: args.optimizeSvg,
          includeBackground: args.includeBackground,
          assets,
        });
      }

      await fs.mkdir(path.dirname(resolvedPath), { recursive: true });
      const tmpPath = `${resolvedPath}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(tmpPath, exported.bytes);
      await fs.rename(tmpPath, resolvedPath);

      return jsonTextResult({
        ok: true,
        outputPath: resolvedPath,
        format: args.format,
        mimeType: exported.mimeType,
        byteLength: exported.bytes.byteLength,
        warnings: exported.warnings,
      });
    })
  );

  server.registerTool(
    'save_project',
    {
      title: 'Save Project (.gfxproj)',
      description: 'Save the current document as a .gfxproj ZIP archive into an allowlisted local path.',
      inputSchema: {
        outputPath: z.string().min(1),
        docId: z.string().optional(),
      },
    },
    wrapTool('save_project', async ({ outputPath, docId }) => {
      const resolvedPath = await assertAllowedOutputPath(outputPath, {
        allowedDirs: allowedOutputDirs,
        allowedExtensions: ['.gfxproj'],
      });
      const doc = backend.getDocumentState(docId);
      const assets = backend.getAssets(docId);
      await saveGfxProjFile(resolvedPath, doc, { assets });
      backend.setFilePath(resolvedPath, docId);
      return jsonTextResult({
        ok: true,
        outputPath: resolvedPath,
        docId: doc.id,
        version: doc.version,
      });
    })
  );

  // =========================================================================
  // 17.7 Transactions, History & Versioning
  // =========================================================================

  server.registerTool(
    'begin_transaction',
    {
      title: 'Begin Transaction',
      description: 'Start a staged multi-call transaction buffer.',
      inputSchema: {
        label: z.string().optional(),
        baseVersion: z.number().int().nonnegative().optional(),
        conflictPolicy: ConflictPolicyZod.optional(),
        docId: z.string().optional(),
      },
    },
    wrapTool('begin_transaction', ({ label, baseVersion, conflictPolicy, docId }) => {
      const targetDocId = docId ?? backend.getActiveDocId();
      const doc = backend.getDocumentState(targetDocId);
      const txId = `tx_${createNodeId()}`;
      stagedTransactions.set(txId, {
        txId,
        docId: targetDocId,
        label: label ?? 'Staged MCP Transaction',
        baseVersion: baseVersion ?? doc.version,
        conflictPolicy: conflictPolicy ?? 'NODE_LEVEL',
        workingDoc: cloneDocument(doc),
        ops: [],
        createdAt: new Date().toISOString(),
      });
      return jsonTextResult({
        ok: true,
        txId,
        docId: targetDocId,
        baseVersion: baseVersion ?? doc.version,
        conflictPolicy: conflictPolicy ?? 'NODE_LEVEL',
      });
    })
  );

  server.registerTool(
    'commit_transaction',
    {
      title: 'Commit Transaction',
      description: 'Commit a staged transaction buffer (with optional additional DocOps).',
      inputSchema: {
        txId: z.string().min(1),
        ops: z.array(DocOpSchema).optional(),
      },
    },
    wrapTool('commit_transaction', async ({ txId, ops }) => {
      const staged = stagedTransactions.get(txId);
      if (!staged) {
        return errorTextResult(`Staged transaction "${txId}" not found.`);
      }
      if (staged.committing) return errorTextResult('Transaction commit is in progress.');
      const combinedOps = [...staged.ops, ...(ops ?? [])];
      staged.committing = true;
      const res = await backend.dispatch(
        {
          txId: staged.txId,
          actor: 'mcp',
          label: staged.label,
          ...(staged.baseVersion !== undefined ? { baseVersion: staged.baseVersion } : {}),
          conflictPolicy: staged.conflictPolicy ?? 'NODE_LEVEL',
          ops: combinedOps,
        },
        staged.docId
      ).finally(() => { staged.committing = false; });
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      stagedTransactions.delete(txId);
      if (staged.pendingAssets) {
        for (const item of staged.pendingAssets) {
          await backend.setAssetBytes(item.assetId, item.bytes, staged.docId);
        }
      }
      return jsonTextResult({
        ok: true,
        txId: res.txId,
        version: res.version,
        createdNodeIds: res.createdNodeIds,
        modifiedNodeIds: res.modifiedNodeIds,
        deletedNodeIds: res.deletedNodeIds,
      });
    })
  );

  server.registerTool(
    'rollback_transaction',
    {
      title: 'Rollback Transaction',
      description: 'Discard an uncommitted staged transaction OR selectively undo a committed transaction.',
      inputSchema: {
        txId: z.string().min(1),
        force: z.boolean().optional(),
        docId: z.string().optional(),
      },
    },
    wrapTool('rollback_transaction', async ({ txId, force, docId }) => {
      if (stagedTransactions.get(txId)?.committing) return errorTextResult('Transaction commit is in progress.');
      if (stagedTransactions.has(txId)) {
        stagedTransactions.delete(txId);
        return jsonTextResult({
          ok: true,
          rolledBack: true,
          staged: true,
          txId,
        });
      }
      const res = await backend.undoTransaction(txId, { force }, docId);
      if (!res.ok) return errorTextResult(res.error.message, res.error);
      return jsonTextResult({
        ok: true,
        rolledBack: true,
        staged: false,
        txId,
        version: res.version,
      });
    })
  );

  server.registerTool(
    'undo',
    {
      title: 'Undo',
      description: 'Undo the last N committed transactions.',
      inputSchema: {
        steps: z.number().int().min(1).max(50).optional(),
        docId: z.string().optional(),
      },
    },
    wrapTool('undo', async ({ steps = 1, docId }) => {
      const results = [];
      for (let i = 0; i < steps; i += 1) {
        const res = await backend.undo(docId);
        if (!res.ok) {
          if (i === 0) return errorTextResult(res.error.message, res.error);
          break;
        }
        results.push({ txId: res.txId, version: res.version });
      }
      return jsonTextResult({
        ok: true,
        undoneCount: results.length,
        version: backend.getDocumentState(docId).version,
        steps: results,
      });
    })
  );

  server.registerTool(
    'redo',
    {
      title: 'Redo',
      description: 'Redo the last N undone transactions.',
      inputSchema: {
        steps: z.number().int().min(1).max(50).optional(),
        docId: z.string().optional(),
      },
    },
    wrapTool('redo', async ({ steps = 1, docId }) => {
      const results = [];
      for (let i = 0; i < steps; i += 1) {
        const res = await backend.redo(docId);
        if (!res.ok) {
          if (i === 0) return errorTextResult(res.error.message, res.error);
          break;
        }
        results.push({ txId: res.txId, version: res.version });
      }
      return jsonTextResult({
        ok: true,
        redoneCount: results.length,
        version: backend.getDocumentState(docId).version,
        steps: results,
      });
    })
  );

  server.registerTool(
    'get_history',
    {
      title: 'Get History',
      description: 'Retrieve recent committed transaction history entries.',
      inputSchema: {
        limit: z.number().int().min(1).max(200).optional(),
        docId: z.string().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    wrapTool('get_history', ({ limit = 50, docId }) => {
      const history = backend.getHistory(docId);
      const entries = history.slice(-limit).map((e) => ({
        txId: e.tx.txId,
        actor: e.tx.actor,
        actorDetail: e.tx.actorDetail,
        label: e.tx.label,
        version: e.version,
        timestamp: e.timestamp,
        opCount: e.forwardOps.length,
        affectedNodeIds: e.affectedNodeIds,
        rolledBack: Boolean(e.rolledBack),
      }));
      return jsonTextResult({
        total: history.length,
        entries,
      });
    })
  );

  server.registerTool(
    'get_document_version',
    {
      title: 'Get Document Version',
      description:
        'Return the current monotonic document version for optimistic concurrency control, plus optional incremental deltas since sinceVersion.',
      inputSchema: {
        docId: z.string().optional().describe('Optional document ID (defaults to active doc)'),
        sinceVersion: z
          .number()
          .int()
          .nonnegative()
          .optional()
          .describe('Optional baseline version to compute incremental deltas'),
      },
      annotations: { readOnlyHint: true },
    },
    wrapTool('get_document_version', ({ docId, sinceVersion }) => {
      const doc = backend.getDocumentState(docId);
      const changes =
        sinceVersion !== undefined
          ? backend.getChangesSince(sinceVersion, docId)
          : undefined;
      return jsonTextResult({
        docId: doc.id,
        version: doc.version,
        activePageId: doc.activePageId,
        updatedAt: doc.metadata.updatedAt,
        ...(sinceVersion !== undefined
          ? {
              sinceVersion,
              hasChanges: doc.version > sinceVersion,
              deltaCount: changes!.length,
              changes,
            }
          : {}),
      });
    })
  );

  server.registerTool(
    'subscribe_changes',
    {
      title: 'Subscribe to Document Changes',
      description:
        'Subscribe to live SyncBus/human/AI document changes (emits notifications/resources/updated) and/or fetch incremental deltas since sinceVersion.',
      inputSchema: {
        docId: z.string().optional().describe('Optional document ID (defaults to active doc)'),
        sinceVersion: z
          .number()
          .int()
          .nonnegative()
          .optional()
          .describe('Return incremental transaction deltas after this version'),
        resourceUris: z
          .array(z.string().min(1))
          .optional()
          .describe('Resource URIs to receive notifications/resources/updated'),
        enableNotifications: z
          .boolean()
          .default(true)
          .describe('Enable MCP resource update notifications on document changes'),
      },
    },
    wrapTool(
      'subscribe_changes',
      ({ docId, sinceVersion, resourceUris, enableNotifications }) => {
        const targetDocId = docId ?? backend.getActiveDocId();
        const doc = backend.getDocumentState(targetDocId);
        changeSubscriptionActive = enableNotifications;

        if (enableNotifications) {
          const uris =
            resourceUris && resourceUris.length > 0
              ? resourceUris
              : [
                  'vector://document/summary',
                  'vector://document/history',
                  'vector://document/variables',
                ];
          for (const uri of uris) {
            subscribedResourceUris.add(uri);
          }
        } else if (!resourceUris) {
          subscribedResourceUris.clear();
        } else {
          for (const uri of resourceUris) {
            subscribedResourceUris.delete(uri);
          }
        }

        const changes =
          sinceVersion !== undefined
            ? backend.getChangesSince(sinceVersion, targetDocId)
            : [];

        return jsonTextResult({
          ok: true,
          subscribed: enableNotifications,
          docId: targetDocId,
          currentVersion: doc.version,
          resourceUris: Array.from(subscribedResourceUris),
          ...(sinceVersion !== undefined ? { sinceVersion } : {}),
          deltaCount: changes.length,
          changes,
        });
      }
    )
  );

  // =========================================================================
  // AI Pin / Annotation Queue Tools
  // =========================================================================

  server.registerTool(
    'list_ai_annotations',
    {
      title: 'List AI Annotations',
      description:
        'List canvas layer AI annotations (pins) in the document with node existence status and world bounds.',
      inputSchema: {
        ...docTarget,
        nodeId: z.string().optional(),
        pageId: z.string().optional(),
        status: z.enum(['open', 'resolved', 'all']).default('all'),
      },
      annotations: { readOnlyHint: true },
    },
    wrapTool('list_ai_annotations', ({ docId, txId, nodeId, pageId, status }) => {
      const doc = workingDocument(txId, docId);
      const all = doc.metadata.aiAnnotations ?? [];
      const scoped = all.filter((item) => {
        if (nodeId !== undefined && item.nodeId !== nodeId) return false;
        if (pageId !== undefined && item.pageId !== pageId) return false;
        return true;
      });
      const openCount = scoped.filter((a) => a.status === 'open').length;
      const resolvedCount = scoped.filter((a) => a.status === 'resolved').length;
      const filtered =
        status === 'all'
          ? scoped
          : scoped.filter((a) => a.status === status);

      const annotations = filtered.map((item) => {
        const node = doc.nodes[item.nodeId];
        const nodeExists = Boolean(node);
        return {
          ...cloneDocument(item),
          nodeExists,
          ...(node
            ? {
                nodeName: node.name,
                worldBounds: computeNodeWorldBounds(doc, node.id),
              }
            : {}),
        };
      });

      return jsonTextResult({
        docId: doc.id,
        total: annotations.length,
        openCount,
        resolvedCount,
        annotations,
      });
    })
  );

  server.registerTool(
    'create_ai_annotation',
    {
      title: 'Create AI Annotation',
      description: 'Attach an AI annotation pin to a SceneNode (stored in document metadata).',
      inputSchema: {
        ...editTarget,
        nodeId: z.string().min(1),
        prompt: z.string().min(1),
        author: z.enum(['human', 'mcp', 'ai']).default('mcp'),
        anchorOffset: PointSchema.optional(),
      },
    },
    wrapTool('create_ai_annotation', async (args) => {
      const trimmedPrompt = args.prompt.trim();
      if (!trimmedPrompt) {
        return errorTextResult('Annotation prompt must not be empty.');
      }
      const doc = workingDocument(args.txId, args.docId);
      const node = doc.nodes[args.nodeId];
      if (!node) {
        return errorTextResult(`Node "${args.nodeId}" not found.`);
      }
      if (node.type === 'DOCUMENT' || node.type === 'PAGE') {
        return errorTextResult(
          `Cannot attach AI annotation to "${node.type}" node "${args.nodeId}".`
        );
      }

      let pageId = doc.activePageId;
      let curr: SceneNode | undefined = node;
      const seen = new Set<NodeId>();
      while (curr && !seen.has(curr.id)) {
        seen.add(curr.id);
        if (curr.type === 'PAGE') {
          pageId = curr.id;
          break;
        }
        curr = curr.parentId ? doc.nodes[curr.parentId] : undefined;
      }

      const now = new Date().toISOString();
      const annotation: AiAnnotationItem = {
        id: createNodeId(),
        nodeId: args.nodeId,
        pageId,
        prompt: trimmedPrompt,
        status: 'open',
        author: args.author,
        ...(args.anchorOffset ? { anchorOffset: args.anchorOffset } : {}),
        createdAt: now,
        updatedAt: now,
      };

      const nextList = [...(doc.metadata.aiAnnotations ?? []), annotation];
      const res = await commitOrStageOps({
        docId: args.docId,
        txId: args.txId,
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
        label: `Create AI annotation on ${node.name}`,
        ops: [{ op: 'set_metadata', patch: { aiAnnotations: nextList } }],
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);

      return jsonTextResult({
        ok: true,
        annotation,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  server.registerTool(
    'resolve_ai_annotation',
    {
      title: 'Resolve AI Annotation',
      description: 'Mark an AI annotation as resolved or reopen it.',
      inputSchema: {
        ...editTarget,
        annotationId: z.string().min(1),
        status: z.enum(['resolved', 'open']).default('resolved'),
        resolutionNote: z.string().optional(),
        resolvedBy: z.string().optional(),
      },
    },
    wrapTool('resolve_ai_annotation', async (args) => {
      const doc = workingDocument(args.txId, args.docId);
      const existingList = doc.metadata.aiAnnotations ?? [];
      const idx = existingList.findIndex((a) => a.id === args.annotationId);
      if (idx === -1) {
        return errorTextResult(`AI annotation "${args.annotationId}" not found.`);
      }

      const now = new Date().toISOString();
      const prev = existingList[idx]!;
      let updated: AiAnnotationItem;
      if (args.status === 'resolved') {
        updated = {
          ...cloneDocument(prev),
          status: 'resolved',
          updatedAt: now,
          resolvedAt: now,
          resolvedBy: args.resolvedBy ?? 'mcp',
          ...(args.resolutionNote !== undefined
            ? { resolutionNote: args.resolutionNote }
            : prev.resolutionNote !== undefined
              ? { resolutionNote: prev.resolutionNote }
              : {}),
        };
      } else {
        const cloned = cloneDocument(prev);
        delete cloned.resolvedAt;
        delete cloned.resolvedBy;
        delete cloned.resolutionNote;
        updated = {
          ...cloned,
          status: 'open',
          updatedAt: now,
        };
      }

      const nextList = existingList.map((item, i) => (i === idx ? updated : item));
      const res = await commitOrStageOps({
        docId: args.docId,
        txId: args.txId,
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
        label:
          args.status === 'resolved'
            ? `Resolve AI annotation ${args.annotationId}`
            : `Reopen AI annotation ${args.annotationId}`,
        ops: [{ op: 'set_metadata', patch: { aiAnnotations: nextList } }],
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);

      return jsonTextResult({
        ok: true,
        annotation: updated,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  server.registerTool(
    'delete_ai_annotation',
    {
      title: 'Delete AI Annotation',
      description: 'Delete an AI annotation from document metadata.',
      inputSchema: {
        ...editTarget,
        annotationId: z.string().min(1),
      },
    },
    wrapTool('delete_ai_annotation', async (args) => {
      const doc = workingDocument(args.txId, args.docId);
      const existingList = doc.metadata.aiAnnotations ?? [];
      const exists = existingList.some((a) => a.id === args.annotationId);
      if (!exists) {
        return errorTextResult(`AI annotation "${args.annotationId}" not found.`);
      }
      const nextList = existingList.filter((a) => a.id !== args.annotationId);
      const res = await commitOrStageOps({
        docId: args.docId,
        txId: args.txId,
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
        label: `Delete AI annotation ${args.annotationId}`,
        ops: [{ op: 'set_metadata', patch: { aiAnnotations: nextList } }],
      });
      if (!res.ok) return errorTextResult(res.error.message, res.error);

      return jsonTextResult({
        ok: true,
        annotationId: args.annotationId,
        version: res.version,
        txId: res.txId,
      });
    })
  );

  // =========================================================================
  // Core `use_design` QuickJS Sandbox Tool
  // =========================================================================

  server.registerTool(
    'use_design',
    {
      title: 'Execute Design Script (QuickJS Sandbox)',
      description:
        'Execute synchronous ES2020 JavaScript inside QuickJS WASM with atomic commit/rollback. Key vec.* methods: getDocInfo(), getPageId(), getNode(id), queryNodes(filter?), getSelection(), setSelection(ids), createFrame/createArtboard({parentId?,name?,x?,y?,width?,height?,isArtboard?,fill?,fills?,stroke?,effects?,autoLayout?}), createShape/createRect/createEllipse/createLine/createPolygon/createStar({parentId?,shapeKind?,x?,y?,width?,height?,rotationDeg?,cornerRadius?,fill?,fills?,stroke?,effects?,opacity?,blendMode?}), createPath({parentId?,svgPath,x?,y?,fill?,stroke?,effects?}), createText({parentId?,text,x?,y?,width?,height?,fontFamily?,fontSize?,fontWeight?,color?,textAlign?,writingMode?,lineHeight?,letterSpacing?,effects?}), updateNode(id,patch), setFills(id,fills), setStrokes(id,strokes), setEffects(id,effects), setMask(id,bool), setPrintTextures(id,[{kind,intensity?}]), createProcedural({parentId?,generatorType,seed?,params?,width?,height?,x?,y?}), groupNodes(ids,name?), deleteNode(id). Fills accept hex/rgba strings or {type:"GRADIENT_LINEAR"|"GRADIENT_RADIAL"|"GRADIENT_FREEFORM",angle?,stops:[{position,color:"#hex"}]}. Effects accept [{type:"DROP_SHADOW"|"LAYER_BLUR"|"GLOW"|"NOISE",radius?,color?,offset?}]. Read vector://docs/use_design-api for full reference.',
      inputSchema: {
        code: z.string().min(1).describe('Synchronous ES2020 JavaScript script using vec.* bindings'),
        timeoutMs: z.number().int().min(100).max(30000).optional().describe('Execution timeout in ms (100..30000)'),
        maxOps: z.number().int().min(1).max(20000).optional().describe('Maximum buffered DocOps (1..20000)'),
        opLimit: z.number().int().min(1).max(20000).optional().describe('Alias for maxOps (1..20000)'),
        memoryMb: z.number().min(4).max(256).optional().describe('QuickJS WASM memory limit in MB (4..256)'),
        dryRun: z.boolean().optional().describe('Validate and return planned ops without committing'),
        baseVersion: z.number().int().nonnegative().optional().describe('Optimistic concurrency base version'),
        conflictPolicy: ConflictPolicyZod.optional().describe('Conflict resolution policy (STRICT | NODE_LEVEL | FORCE)'),
        label: z.string().optional().describe('Transaction label for undo history'),
        docId: z.string().optional().describe('Optional target document ID'),
        scopeNodeId: z.string().optional().describe('Restrict all mutations to this node and its subtree'),
        returnPreview: z.boolean().default(false).describe('Return a cropped preview screenshot of modified region'),
        previewScale: z.number().min(0.1).max(4).default(1),
        previewFormat: z.enum(['webp', 'png', 'jpeg']).default('webp'),
        previewMaxSize: z.number().int().min(64).max(2048).default(1024),
      },
    },
    wrapTool('use_design', async (args) => {
      const result = await executeUseDesign(backend, {
        code: args.code,
        timeoutMs: args.timeoutMs,
        maxOps: args.maxOps,
        opLimit: args.opLimit,
        memoryMb: args.memoryMb,
        dryRun: args.dryRun,
        baseVersion: args.baseVersion,
        conflictPolicy: args.conflictPolicy,
        label: args.label,
        docId: args.docId,
        scopeNodeId: args.scopeNodeId,
      });

      if (!result.ok) {
        return jsonTextResult(result, true);
      }

      if (args.returnPreview && !args.dryRun) {
        const previewAttachment = await buildPreviewAttachment({
          docId: args.docId,
          nodeIds: [...result.createdNodeIds, ...result.modifiedNodeIds],
          scopeNodeId: args.scopeNodeId,
          previewFormat: args.previewFormat,
          previewScale: args.previewScale,
          previewMaxSize: args.previewMaxSize,
          padding: 12,
        });
        if (previewAttachment) {
          return {
            content: [
              previewAttachment.imageBlock,
              {
                type: 'text',
                text: JSON.stringify(
                  { ...result, preview: previewAttachment.preview },
                  null,
                  2
                ),
              },
            ],
          };
        }
      }

      return jsonTextResult(result, false);
    })
  );

  // Register MCP Resources and Prompts
  registerVectorResources(server, backend);
  registerVectorPrompts(server);

  return server;
}
