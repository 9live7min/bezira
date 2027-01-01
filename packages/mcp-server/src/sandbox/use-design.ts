import {
  cloneDocument,
  DocumentStore,
  createBaseNodeFields,
  createNodeId,
  ExperimentalTypeSpecSchema,
  type AutoLayoutConfig,
  type ConflictPolicy,
  type ConstraintsSpec,
  type DocOp,
  type DocumentState,
  type GroupNode,
  type Matrix2D,
  type NodeGraphNode,
  type NodeId,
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
import {
  alignNodes,
  computeNodeWorldBounds,
  distributeNodes,
  getNodeWorldMatrix,
  invertMatrix,
  multiplyMatrices,
  tidyUpSelection,
  type AlignmentKind,
  type AlignToMode,
  type DistributeAxis,
  type TidyUpOptions,
} from '@vector/geometry';
import { computeAutoLayoutForFrame, getActiveAutoLayout } from '@vector/layout';
import { evaluateVisualNodeGraph } from '@vector/node-graph';
import { convertProceduralToEditableLayersOps } from '@vector/procedural';
import {
  getQuickJS,
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSRuntime,
} from 'quickjs-emscripten';
import {
  applyOpsToDocDraft,
  buildFrameNode,
  buildImageNodeAndAsset,
  buildNodeGraphNode,
  buildNodePatch,
  buildPathNode,
  buildProceduralNode,
  buildShapeNode,
  buildTextNode,
  normalizeAutoLayoutInput,
  normalizeConstraintsInput,
  normalizeFillsInput,
  normalizePrintTextureLayersInput,
  normalizeStrokesInput,
  projectNodeFields,
  queryDocumentNodes,
  resolveCollectionAndMode,
  upsertVariableWithCollectionOps,
  type CreateFrameInput,
  type CreateImageInput,
  type CreateNodeGraphInput,
  type CreatePathInput,
  type CreateProceduralInput,
  type CreateShapeInput,
  type CreateTextInput,
  type PrintTextureLayerInputLike,
  type QueryNodesOptions,
  type UpsertVariableInput,
} from '../node-helpers.js';
import { createPage, gridOp, listAssets, maskOp } from '../capabilities.js';
import {
  buildCreateArtboardRefOps,
  buildCreateStitchedArtboardOps,
  type CreateArtboardRefInput,
  type CreateStitchedArtboardInput,
} from '../artboard-ref-tools.js';
import { LocalDocumentBackend } from '../local-backend.js';
import type { McpBackend } from '../types.js';

export const DEFAULT_USE_DESIGN_TIMEOUT_MS = 5000;
export const DEFAULT_USE_DESIGN_MEMORY_BYTES = 64 * 1024 * 1024;
export const DEFAULT_USE_DESIGN_STACK_BYTES = 256 * 1024;
export const DEFAULT_USE_DESIGN_MAX_OPS = 5000;

export interface UseDesignOptions {
  code: string;
  docId?: string;
  scopeNodeId?: string;
  timeoutMs?: number;
  memoryLimitBytes?: number;
  memoryMb?: number;
  maxStackSizeBytes?: number;
  maxOps?: number;
  opLimit?: number;
  baseVersion?: number;
  conflictPolicy?: ConflictPolicy;
  dryRun?: boolean;
  label?: string;
}

export interface UseDesignErrorInfo {
  code: string;
  message: string;
  line?: number;
  column?: number;
  stack?: string;
  conflictingNodeIds?: NodeId[];
  scopeNodeId?: string;
  violatingNodeIds?: NodeId[];
}

export type UseDesignResult =
  | {
      ok: true;
      dryRun: boolean;
      version: number;
      txId: string;
      createdNodeIds: NodeId[];
      modifiedNodeIds: NodeId[];
      deletedNodeIds: NodeId[];
      opCount: number;
      plannedOps?: DocOp[];
      durationMs: number;
      logs: string[];
      result?: unknown;
    }
  | {
      ok: false;
      opCount?: number;
      rolledBack: true;
      durationMs: number;
      logs: string[];
      error: UseDesignErrorInfo;
    };

function toVmValue(ctx: QuickJSContext, value: unknown): QuickJSHandle {
  if (value === undefined) return ctx.undefined;
  if (value === null) return ctx.null;
  if (typeof value === 'boolean') return value ? ctx.true : ctx.false;
  if (typeof value === 'number') return ctx.newNumber(value);
  if (typeof value === 'string') return ctx.newString(value);

  const jsonStr = JSON.stringify(value);
  if (jsonStr === undefined) return ctx.undefined;

  const strHandle = ctx.newString(jsonStr);
  try {
    const jsonGlobal = ctx.getProp(ctx.global, 'JSON');
    try {
      const parsed = ctx.callMethod(jsonGlobal, 'parse', [strHandle]);
      return ctx.unwrapResult(parsed);
    } finally {
      jsonGlobal.dispose();
    }
  } finally {
    strHandle.dispose();
  }
}

function readStringProp(ctx: QuickJSContext, obj: QuickJSHandle, key: string): string | undefined {
  const prop = ctx.getProp(obj, key);
  try {
    if (ctx.typeof(prop) === 'string') {
      return ctx.getString(prop);
    }
    return undefined;
  } finally {
    prop.dispose();
  }
}

function readNumberProp(ctx: QuickJSContext, obj: QuickJSHandle, key: string): number | undefined {
  const prop = ctx.getProp(obj, key);
  try {
    if (ctx.typeof(prop) === 'number') {
      const n = ctx.getNumber(prop);
      return Number.isFinite(n) ? n : undefined;
    }
    return undefined;
  } finally {
    prop.dispose();
  }
}

function parseLineColumnFromStack(
  stack: string | undefined,
  message: string | undefined
): { line?: number; column?: number } {
  const sources = [stack ?? '', message ?? ''];
  for (const src of sources) {
    // Match use_design.js:line:col or use_design.js:line
    const m1 = /use_design\.js:(\d+):(\d+)/.exec(src);
    if (m1) {
      return {
        line: Number.parseInt(m1[1]!, 10),
        column: Number.parseInt(m1[2]!, 10),
      };
    }
    const m2 = /use_design\.js:(\d+)/.exec(src);
    if (m2) {
      return {
        line: Number.parseInt(m2[1]!, 10),
      };
    }
    const m3 = /:(\d+):(\d+)\)?/.exec(src);
    if (m3) {
      return {
        line: Number.parseInt(m3[1]!, 10),
        column: Number.parseInt(m3[2]!, 10),
      };
    }
    const m4 = /line\s+(\d+)/i.exec(src);
    if (m4) {
      return {
        line: Number.parseInt(m4[1]!, 10),
      };
    }
  }
  return {};
}

function extractQuickJsErrorInfo(
  ctx: QuickJSContext,
  errHandle: QuickJSHandle
): UseDesignErrorInfo {
  const handleType = ctx.typeof(errHandle);
  if (handleType === 'string') {
    const message = ctx.getString(errHandle);
    return {
      code: 'SANDBOX_RUNTIME_ERROR',
      message,
      ...parseLineColumnFromStack(undefined, message),
    };
  }

  let name: string | undefined;
  let message: string | undefined;
  let stack: string | undefined;
  let lineNumber: number | undefined;
  let columnNumber: number | undefined;

  if (handleType === 'object') {
    name = readStringProp(ctx, errHandle, 'name');
    message = readStringProp(ctx, errHandle, 'message');
    stack = readStringProp(ctx, errHandle, 'stack');
    lineNumber = readNumberProp(ctx, errHandle, 'lineNumber');
    columnNumber = readNumberProp(ctx, errHandle, 'columnNumber');
  }

  if (!message) {
    const dumped: unknown = ctx.dump(errHandle);
    if (typeof dumped === 'string') {
      message = dumped;
    } else if (dumped && typeof dumped === 'object') {
      const obj = dumped as Record<string, unknown>;
      name = name ?? (typeof obj.name === 'string' ? obj.name : undefined);
      message =
        typeof obj.message === 'string' ? obj.message : JSON.stringify(dumped);
      stack = stack ?? (typeof obj.stack === 'string' ? obj.stack : undefined);
    } else {
      message = String(dumped);
    }
  }

  const parsedLoc = parseLineColumnFromStack(stack, message);
  const line = lineNumber ?? parsedLoc.line;
  const column = columnNumber ?? parsedLoc.column;

  let code = 'SANDBOX_RUNTIME_ERROR';
  if (name === 'SyntaxError') {
    code = 'SANDBOX_SYNTAX_ERROR';
  } else if (
    name === 'InternalError' &&
    message &&
    message.toLowerCase().includes('interrupted')
  ) {
    code = 'SANDBOX_TIMEOUT';
  } else if (
    message &&
    (message.toLowerCase().includes('out of memory') ||
      message.toLowerCase().includes('memory'))
  ) {
    code = 'SANDBOX_OOM';
  }

  return {
    code,
    message: name && !message.startsWith(name) ? `${name}: ${message}` : message,
    ...(line !== undefined ? { line } : {}),
    ...(column !== undefined ? { column } : {}),
    ...(stack !== undefined ? { stack } : {}),
  };
}

function collectSubtreeIds(
  nodes: Record<NodeId, SceneNode>,
  rootId: NodeId
): NodeId[] {
  const result: NodeId[] = [];
  const stack: NodeId[] = [rootId];
  const seen = new Set<NodeId>();
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = nodes[id];
    if (!node) continue;
    result.push(id);
    for (let i = node.childIds.length - 1; i >= 0; i -= 1) {
      stack.push(node.childIds[i]!);
    }
  }
  return result;
}

function isDescendant(
  nodes: Record<NodeId, SceneNode>,
  candidateId: NodeId,
  ancestorId: NodeId
): boolean {
  let curr: NodeId | null = candidateId;
  const visited = new Set<NodeId>();
  while (curr !== null) {
    if (curr === ancestorId) return true;
    if (visited.has(curr)) return false;
    visited.add(curr);
    curr = nodes[curr]?.parentId ?? null;
  }
  return false;
}

function formatLogArg(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  if (arg === undefined) return 'undefined';
  try {
    return JSON.stringify(arg);
  } catch {
    return String(arg);
  }
}

export async function executeUseDesign(
  backend: McpBackend,
  options: UseDesignOptions
): Promise<UseDesignResult> {
  const startMs = Date.now();
  const timeoutMs = Math.max(
    100,
    Math.min(30_000, options.timeoutMs ?? DEFAULT_USE_DESIGN_TIMEOUT_MS)
  );
  const requestedMemoryBytes =
    options.memoryMb !== undefined
      ? Math.round(options.memoryMb * 1024 * 1024)
      : (options.memoryLimitBytes ?? DEFAULT_USE_DESIGN_MEMORY_BYTES);
  const memoryLimitBytes = Math.max(
    4 * 1024 * 1024,
    Math.min(256 * 1024 * 1024, requestedMemoryBytes)
  );
  const maxStackSizeBytes = Math.max(
    64 * 1024,
    Math.min(256 * 1024, options.maxStackSizeBytes ?? DEFAULT_USE_DESIGN_STACK_BYTES)
  );
  const maxOps = Math.max(
    1,
    Math.min(
      20_000,
      options.opLimit ?? options.maxOps ?? DEFAULT_USE_DESIGN_MAX_OPS
    )
  );

  const docId = options.docId ?? backend.getActiveDocId();
  const initialDoc = backend.getDocumentState(docId);

  let sandboxAllowedIds: Set<NodeId> | null = null;
  if (options.scopeNodeId !== undefined) {
    const scopeNode = initialDoc.nodes[options.scopeNodeId];
    if (!scopeNode || scopeNode.type === 'DOCUMENT') {
      return {
        ok: false,
        rolledBack: true,
        durationMs: Date.now() - startMs,
        logs: [],
        error: {
          code: 'SCOPE_NODE_NOT_FOUND',
          message: `Scope node "${options.scopeNodeId}" not found or is DOCUMENT.`,
          scopeNodeId: options.scopeNodeId,
        },
      };
    }
    sandboxAllowedIds = new Set<NodeId>(
      collectSubtreeIds(initialDoc.nodes, options.scopeNodeId)
    );
  }

  const workingDoc: DocumentState = cloneDocument(initialDoc);
  let workingSelection: NodeId[] = [...backend.getSelection(docId)];
  let selectionModified = false;

  const ops: DocOp[] = [];
  const logs: string[] = [];
  const pendingAssets = new Map<string, Uint8Array>();
  const deferredNodeGraphConversions: Array<{
    groupId: NodeId;
    graphNode: NodeGraphNode;
  }> = [];

  const ensureOpQuota = (needed = 1): void => {
    if (ops.length + needed > maxOps) {
      throw new Error(`Operation limit exceeded (maxOps=${maxOps}).`);
    }
  };

  const pushAndApplyOps = (newOps: DocOp[]): void => {
    if (newOps.length === 0) return;
    ensureOpQuota(newOps.length);
    applyOpsToDocDraft(workingDoc, newOps);
    if (sandboxAllowedIds) {
      for (const op of newOps) {
        if (op.op === 'create_node' && sandboxAllowedIds.has(op.parentId)) {
          sandboxAllowedIds.add(op.node.id);
        }
      }
    }
    ops.push(...newOps);
  };

  const syncAutoLayoutInWorkingDoc = (frameId: NodeId): void => {
    if (sandboxAllowedIds && !sandboxAllowedIds.has(frameId)) {
      return;
    }
    const frame = workingDoc.nodes[frameId];
    if (!getActiveAutoLayout(frame)) return;
    const placements = computeAutoLayoutForFrame(workingDoc, frameId);
    const layoutOps: DocOp[] = placements.map((p) => ({
      op: 'update_node',
      nodeId: p.nodeId,
      patch: { transform: p.transform, size: p.size },
    }));
    pushAndApplyOps(layoutOps);
  };

  const pushCreateNode = (
    node: SceneNode,
    parentId: NodeId,
    index?: number
  ): NodeId => {
    ensureOpQuota(1);
    const parent = workingDoc.nodes[parentId];
    if (!parent) {
      throw new Error(`Parent node "${parentId}" does not exist.`);
    }
    if (workingDoc.nodes[node.id]) {
      throw new Error(`Duplicate node ID "${node.id}".`);
    }
    if (parent.type === 'DOCUMENT' && node.type !== 'PAGE') {
      throw new Error('Only PAGE nodes may be direct children of DOCUMENT.');
    }
    const stored = cloneDocument(node);
    stored.parentId = parentId;
    const insertIdx =
      index === undefined
        ? parent.childIds.length
        : Math.max(0, Math.min(index, parent.childIds.length));
    parent.childIds.splice(insertIdx, 0, stored.id);
    workingDoc.nodes[stored.id] = stored;
    if (sandboxAllowedIds && sandboxAllowedIds.has(parentId)) {
      sandboxAllowedIds.add(stored.id);
    }

    ops.push({
      op: 'create_node',
      parentId,
      ...(index !== undefined ? { index } : {}),
      node: cloneDocument(stored),
    });
    return stored.id;
  };

  const quickjs = await getQuickJS();
  let runtime: QuickJSRuntime | null = null;
  let ctx: QuickJSContext | null = null;
  const setupHandles: QuickJSHandle[] = [];
  const track = <T extends QuickJSHandle>(h: T): T => {
    setupHandles.push(h);
    return h;
  };

  let evalReturnValue: unknown = undefined;

  try {
    const deadline = Date.now() + timeoutMs;
    runtime = quickjs.newRuntime();
    runtime.setMemoryLimit(memoryLimitBytes);
    runtime.setMaxStackSize(maxStackSizeBytes);
    runtime.setInterruptHandler(() => Date.now() > deadline);

    ctx = runtime.newContext();

    const vecObj = track(ctx.newObject());

    const registerVecFn = (
      name: string,
      fn: (...args: unknown[]) => unknown
    ): void => {
      if (!ctx) return;
      const fnHandle = track(
        ctx.newFunction(name, (...vmArgs) => {
          const hostArgs = vmArgs.map((h) => ctx!.dump(h));
          const ret = fn(...hostArgs);
          return toVmValue(ctx!, ret);
        })
      );
      ctx.setProp(vecObj, name, fnHandle);
    };

    registerVecFn('getDocInfo', () => ({
      id: workingDoc.id,
      title: workingDoc.metadata.title,
      version: workingDoc.version,
      activePageId: workingDoc.activePageId,
      pageIds: [...workingDoc.pageIds],
      units: workingDoc.metadata.units,
    }));

    registerVecFn('listVariables', () => Object.values(workingDoc.variables));
    registerVecFn('listStyles', () => Object.values(workingDoc.styles));
    registerVecFn('listAssets', () => listAssets(workingDoc, {
      ...backend.getAssets(docId), ...Object.fromEntries(pendingAssets),
    }));
    registerVecFn('createPage', (name) => {
      if (name !== undefined && typeof name !== 'string') throw new Error('Expected a page name.');
      const node = createPage(workingDoc, name);
      pushAndApplyOps([{ op: 'create_node', parentId: docId, node }]);
      return node.id;
    });
    registerVecFn('setMask', (id, enabled, type) => {
      if (typeof id !== 'string' || typeof enabled !== 'boolean') throw new Error('Expected a node ID and boolean.');
      pushAndApplyOps([maskOp(workingDoc, id, enabled, type as SceneNode['maskType'])]);
      return id;
    });
    registerVecFn('setLayoutGrids', (id, grids) => {
      if (typeof id !== 'string') throw new Error('Expected a frame ID.');
      pushAndApplyOps([gridOp(workingDoc, id, grids)]);
      return id;
    });

    registerVecFn('getPageId', () => workingDoc.activePageId);

    registerVecFn('getNode', (idArg) => {
      if (typeof idArg !== 'string') {
        throw new Error('vec.getNode(id) requires a string nodeId.');
      }
      const node = workingDoc.nodes[idArg];
      return node ? cloneDocument(node) : null;
    });

    registerVecFn('queryNodes', (filterArg) => {
      const filter =
        filterArg && typeof filterArg === 'object'
          ? (filterArg as QueryNodesOptions)
          : {};
      const res = queryDocumentNodes(workingDoc, {
        parentId: filter.parentId,
        type: filter.type,
        nameRegex: filter.nameRegex,
        cursor: filter.cursor,
        limit: filter.limit ?? 200,
        maxDepth: filter.maxDepth,
        fields: filter.fields,
      });
      return res.items.map((item) =>
        filter.fields
          ? item
          : projectNodeFields(workingDoc.nodes[String(item.id)]!)
      );
    });

    registerVecFn('getSelection', () => [...workingSelection]);

    registerVecFn('setSelection', (idsArg) => {
      if (!Array.isArray(idsArg)) {
        throw new Error('vec.setSelection(ids) requires an array of node IDs.');
      }
      const next: NodeId[] = [];
      for (const id of idsArg) {
        if (typeof id === 'string' && workingDoc.nodes[id] && !next.includes(id)) {
          next.push(id);
        }
      }
      workingSelection = next;
      selectionModified = true;
      return [...workingSelection];
    });

    registerVecFn('createFrame', (optsArg) => {
      const opts = (optsArg && typeof optsArg === 'object'
        ? optsArg
        : {}) as CreateFrameInput;
      const parentId = opts.parentId ?? workingDoc.activePageId;
      const node = buildFrameNode({ ...opts, parentId });
      return pushCreateNode(node, parentId, opts.index);
    });

    registerVecFn('createArtboard', (optsArg) => {
      const opts = (optsArg && typeof optsArg === 'object'
        ? optsArg
        : {}) as CreateFrameInput;
      const parentId = opts.parentId ?? workingDoc.activePageId;
      const node = buildFrameNode({ isArtboard: true, ...opts, parentId });
      return pushCreateNode(node, parentId, opts.index);
    });

    registerVecFn('createArtboardRef', (optsArg) => {
      if (!optsArg || typeof optsArg !== 'object' || Array.isArray(optsArg)) {
        throw new Error('vec.createArtboardRef(opts) requires an options object.');
      }
      const opts = optsArg as CreateArtboardRefInput;
      const built = buildCreateArtboardRefOps(workingDoc, opts);
      pushAndApplyOps(built.ops);
      return built.nodeId;
    });

    registerVecFn('createStitchedArtboard', (optsArg) => {
      if (!optsArg || typeof optsArg !== 'object' || Array.isArray(optsArg)) {
        throw new Error('vec.createStitchedArtboard(opts) requires an options object.');
      }
      const opts = optsArg as CreateStitchedArtboardInput;
      const built = buildCreateStitchedArtboardOps(workingDoc, opts);
      pushAndApplyOps(built.ops);
      return {
        artboardId: built.artboardId,
        refNodeIds: built.refNodeIds,
        width: built.width,
        height: built.height,
      };
    });

    registerVecFn('createShape', (optsArg) => {
      const opts = (optsArg && typeof optsArg === 'object'
        ? optsArg
        : {}) as CreateShapeInput;
      const parentId = opts.parentId ?? workingDoc.activePageId;
      const node = buildShapeNode({ ...opts, parentId });
      return pushCreateNode(node, parentId, opts.index);
    });

    for (const [aliasName, kind] of [
      ['createRect', 'RECTANGLE'],
      ['createRectangle', 'RECTANGLE'],
      ['createEllipse', 'ELLIPSE'],
      ['createCircle', 'ELLIPSE'],
      ['createLine', 'LINE'],
      ['createPolygon', 'POLYGON'],
      ['createStar', 'STAR'],
    ] as const) {
      registerVecFn(aliasName, (optsArg) => {
        const opts = (optsArg && typeof optsArg === 'object'
          ? optsArg
          : {}) as CreateShapeInput;
        const parentId = opts.parentId ?? workingDoc.activePageId;
        const node = buildShapeNode({ ...opts, shapeKind: kind, parentId });
        return pushCreateNode(node, parentId, opts.index);
      });
    }

    registerVecFn('createPath', (optsArg) => {
      const opts = (optsArg && typeof optsArg === 'object'
        ? optsArg
        : {}) as CreatePathInput;
      const parentId = opts.parentId ?? workingDoc.activePageId;
      const node = buildPathNode({ ...opts, parentId });
      return pushCreateNode(node, parentId, opts.index);
    });

    registerVecFn('createText', (optsArg) => {
      const opts = (optsArg && typeof optsArg === 'object'
        ? optsArg
        : { text: '' }) as CreateTextInput;
      const parentId = opts.parentId ?? workingDoc.activePageId;
      const node = buildTextNode({ ...opts, parentId });
      return pushCreateNode(node, parentId, opts.index);
    });

    const applyUpdatePatch = (idArg: unknown, patchArg: unknown): boolean => {
      if (typeof idArg !== 'string') {
        throw new Error('vec.updateNode(id, patch) requires a string nodeId.');
      }
      if (!patchArg || typeof patchArg !== 'object' || Array.isArray(patchArg)) {
        throw new Error('vec.updateNode(id, patch) requires a patch object.');
      }
      const existing = workingDoc.nodes[idArg];
      if (!existing) {
        throw new Error(`Node "${idArg}" not found.`);
      }
      ensureOpQuota(1);
      const patch = buildNodePatch(existing, patchArg as Record<string, unknown>);
      const record = existing as unknown as Record<string, unknown>;
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) {
          delete record[k];
        } else {
          record[k] = cloneDocument(v);
        }
      }
      ops.push({
        op: 'update_node',
        nodeId: idArg,
        patch,
      });
      return true;
    };

    registerVecFn('updateNode', (idArg, patchArg) =>
      applyUpdatePatch(idArg, patchArg)
    );
    registerVecFn('setEffects', (idArg, effectsArg) =>
      applyUpdatePatch(idArg, { effects: effectsArg })
    );
    registerVecFn('setFills', (idArg, fillsArg) =>
      applyUpdatePatch(idArg, { fills: fillsArg })
    );
    registerVecFn('setStrokes', (idArg, strokesArg) =>
      applyUpdatePatch(idArg, { strokes: strokesArg })
    );

    registerVecFn('deleteNode', (idArg) => {
      if (typeof idArg !== 'string') {
        throw new Error('vec.deleteNode(id) requires a string nodeId.');
      }
      const target = workingDoc.nodes[idArg];
      if (!target) {
        throw new Error(`Node "${idArg}" not found.`);
      }
      if (target.id === workingDoc.id || target.type === 'DOCUMENT') {
        throw new Error('Cannot delete root DOCUMENT node.');
      }
      if (target.type === 'PAGE' && workingDoc.pageIds.length <= 1) {
        throw new Error('Cannot delete the only remaining PAGE.');
      }
      ensureOpQuota(1);
      const parent = target.parentId ? workingDoc.nodes[target.parentId] : undefined;
      if (parent) {
        const idx = parent.childIds.indexOf(target.id);
        if (idx >= 0) parent.childIds.splice(idx, 1);
      }
      const subtree = collectSubtreeIds(workingDoc.nodes, target.id);
      for (const sid of subtree) {
        delete workingDoc.nodes[sid];
      }
      ops.push({ op: 'delete_node', nodeId: idArg });
      return true;
    });

    registerVecFn('moveNode', (idArg, parentIdArg, indexArg) => {
      if (typeof idArg !== 'string' || typeof parentIdArg !== 'string') {
        throw new Error('vec.moveNode(id, parentId, index?) requires string IDs.');
      }
      const node = workingDoc.nodes[idArg];
      if (!node) throw new Error(`Node "${idArg}" not found.`);
      const newParent = workingDoc.nodes[parentIdArg];
      if (!newParent) throw new Error(`Parent "${parentIdArg}" not found.`);
      if (newParent.type === 'DOCUMENT' && node.type !== 'PAGE') {
        throw new Error('Only PAGE nodes may be placed directly under DOCUMENT.');
      }
      if (isDescendant(workingDoc.nodes, parentIdArg, idArg)) {
        throw new Error('Cannot move a node into itself or its descendant.');
      }
      ensureOpQuota(1);
      const oldParent = node.parentId ? workingDoc.nodes[node.parentId] : undefined;
      if (oldParent) {
        const idx = oldParent.childIds.indexOf(node.id);
        if (idx >= 0) oldParent.childIds.splice(idx, 1);
      }
      const targetIndex =
        typeof indexArg === 'number'
          ? Math.max(0, Math.min(Math.floor(indexArg), newParent.childIds.length))
          : newParent.childIds.length;
      newParent.childIds.splice(targetIndex, 0, node.id);
      node.parentId = parentIdArg;

      ops.push({
        op: 'move_node',
        nodeId: idArg,
        newParentId: parentIdArg,
        index: targetIndex,
      });
      return true;
    });

    registerVecFn('groupNodes', (idsArg, nameArg) => {
      if (!Array.isArray(idsArg) || idsArg.length === 0) {
        throw new Error('vec.groupNodes(ids, name?) requires a non-empty array of node IDs.');
      }
      const nodeIds = Array.from(
        new Set(idsArg.filter((id): id is string => typeof id === 'string'))
      );
      if (nodeIds.length === 0) {
        throw new Error('vec.groupNodes(ids, name?) received no valid node IDs.');
      }
      const first = workingDoc.nodes[nodeIds[0]!];
      if (!first || !first.parentId) {
        throw new Error(`Node "${nodeIds[0]}" cannot be grouped.`);
      }
      const commonParentId = first.parentId;
      const commonParent = workingDoc.nodes[commonParentId];
      if (!commonParent) {
        throw new Error(`Parent "${commonParentId}" not found.`);
      }

      const docLike = { nodes: workingDoc.nodes };
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let minIdx = Infinity;

      for (const nid of nodeIds) {
        const n = workingDoc.nodes[nid];
        if (!n) throw new Error(`Node "${nid}" not found.`);
        if (n.type === 'DOCUMENT' || n.type === 'PAGE') {
          throw new Error('Cannot group DOCUMENT or PAGE nodes.');
        }
        const idx = commonParent.childIds.indexOf(nid);
        if (idx >= 0 && idx < minIdx) minIdx = idx;
        const wb = computeNodeWorldBounds(docLike, nid);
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

      ensureOpQuota(1 + nodeIds.length * 2);

      const parentWorld = getNodeWorldMatrix(docLike, commonParentId);
      const invParent = invertMatrix(parentWorld) ?? ([1, 0, 0, 1, 0, 0] as Matrix2D);
      const groupWorld: Matrix2D = [1, 0, 0, 1, minX, minY];
      const groupLocal = multiplyMatrices(invParent, groupWorld);
      const invGroupWorld = invertMatrix(groupWorld) ?? ([1, 0, 0, 1, -minX, -minY] as Matrix2D);

      const groupId = createNodeId();
      const groupNode: GroupNode = {
        ...createBaseNodeFields('GROUP', {
          id: groupId,
          name: typeof nameArg === 'string' && nameArg ? nameArg : 'Group',
          parentId: commonParentId,
          transform: groupLocal,
          size: {
            width: Math.max(1, maxX - minX),
            height: Math.max(1, maxY - minY),
          },
        }),
      };

      const insertIdx = Number.isFinite(minIdx) ? minIdx : commonParent.childIds.length;
      pushCreateNode(groupNode, commonParentId, insertIdx);

      for (let i = 0; i < nodeIds.length; i += 1) {
        const nid = nodeIds[i]!;
        const child = workingDoc.nodes[nid]!;
        const childWorld = getNodeWorldMatrix(docLike, nid);
        const newLocal = multiplyMatrices(invGroupWorld, childWorld);

        // Move node into group
        const prevParent = child.parentId ? workingDoc.nodes[child.parentId] : undefined;
        if (prevParent) {
          const pIdx = prevParent.childIds.indexOf(nid);
          if (pIdx >= 0) prevParent.childIds.splice(pIdx, 1);
        }
        groupNode.childIds.push(nid);
        child.parentId = groupId;
        child.transform = newLocal;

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

      return groupId;
    });

    registerVecFn('setAutoLayout', (frameIdArg, configArg) => {
      if (typeof frameIdArg !== 'string') {
        throw new Error('vec.setAutoLayout(frameId, config) requires a string nodeId.');
      }
      if (!configArg || typeof configArg !== 'object' || Array.isArray(configArg)) {
        throw new Error('vec.setAutoLayout(frameId, config) requires a config object.');
      }
      const target = workingDoc.nodes[frameIdArg];
      if (!target) {
        throw new Error(`Node "${frameIdArg}" not found.`);
      }
      const cfg = configArg as Record<string, unknown>;
      const nestedAutoLayout =
        cfg.autoLayout && typeof cfg.autoLayout === 'object' && !Array.isArray(cfg.autoLayout)
          ? (cfg.autoLayout as Partial<AutoLayoutConfig> & { padding?: number })
          : undefined;

      const hasDirectAutoLayoutProps =
        nestedAutoLayout !== undefined ||
        cfg.mode !== undefined ||
        cfg.primaryAxisSizingMode !== undefined ||
        cfg.counterAxisSizingMode !== undefined ||
        cfg.primaryAxisAlignItems !== undefined ||
        cfg.counterAxisAlignItems !== undefined ||
        cfg.padding !== undefined ||
        cfg.paddingTop !== undefined ||
        cfg.paddingRight !== undefined ||
        cfg.paddingBottom !== undefined ||
        cfg.paddingLeft !== undefined ||
        cfg.itemSpacing !== undefined ||
        cfg.counterAxisSpacing !== undefined ||
        cfg.strokesIncludedInLayout !== undefined;

      const patch: Record<string, unknown> = {};
      if (hasDirectAutoLayoutProps) {
        if (
          target.type !== 'FRAME' &&
          target.type !== 'COMPONENT' &&
          target.type !== 'COMPONENT_SET'
        ) {
          throw new Error(
            `Node "${frameIdArg}" is type "${target.type}"; autoLayout requires FRAME, COMPONENT, or COMPONENT_SET.`
          );
        }
        patch.autoLayout = normalizeAutoLayoutInput(
          nestedAutoLayout ?? (cfg as Partial<AutoLayoutConfig> & { padding?: number }),
          target.autoLayout
        );
      }

      if (cfg.layoutAlign !== undefined) patch.layoutAlign = cfg.layoutAlign;
      if (cfg.layoutSizingHorizontal !== undefined) {
        patch.layoutSizingHorizontal = cfg.layoutSizingHorizontal;
      }
      if (cfg.layoutSizingVertical !== undefined) {
        patch.layoutSizingVertical = cfg.layoutSizingVertical;
      }
      if (cfg.layoutPositioning !== undefined) {
        patch.layoutPositioning = cfg.layoutPositioning;
      }
      if (typeof cfg.minWidth === 'number') patch.minWidth = cfg.minWidth;
      if (typeof cfg.maxWidth === 'number') patch.maxWidth = cfg.maxWidth;
      if (typeof cfg.minHeight === 'number') patch.minHeight = cfg.minHeight;
      if (typeof cfg.maxHeight === 'number') patch.maxHeight = cfg.maxHeight;

      const pending: DocOp[] = [];
      if (Object.keys(patch).length > 0) {
        pending.push({ op: 'update_node', nodeId: frameIdArg, patch });
      }
      if (Array.isArray(cfg.childrenSizing)) {
        for (const item of cfg.childrenSizing) {
          if (!item || typeof item !== 'object') continue;
          const cs = item as Record<string, unknown>;
          if (typeof cs.nodeId !== 'string') continue;
          const cPatch: Record<string, unknown> = {};
          if (cs.layoutAlign !== undefined) cPatch.layoutAlign = cs.layoutAlign;
          if (cs.layoutSizingHorizontal !== undefined) {
            cPatch.layoutSizingHorizontal = cs.layoutSizingHorizontal;
          }
          if (cs.layoutSizingVertical !== undefined) {
            cPatch.layoutSizingVertical = cs.layoutSizingVertical;
          }
          if (cs.layoutPositioning !== undefined) {
            cPatch.layoutPositioning = cs.layoutPositioning;
          }
          if (Object.keys(cPatch).length > 0) {
            pending.push({ op: 'update_node', nodeId: cs.nodeId, patch: cPatch });
          }
        }
      }

      pushAndApplyOps(pending);
      const updated = workingDoc.nodes[frameIdArg];
      if (getActiveAutoLayout(updated)) {
        syncAutoLayoutInWorkingDoc(frameIdArg);
      } else if (updated?.parentId && getActiveAutoLayout(workingDoc.nodes[updated.parentId])) {
        syncAutoLayoutInWorkingDoc(updated.parentId);
      }
      return true;
    });

    registerVecFn('setConstraints', (nodeIdArg, constraintsArg) => {
      if (typeof nodeIdArg !== 'string') {
        throw new Error('vec.setConstraints(nodeId, constraints) requires a string nodeId.');
      }
      if (
        !constraintsArg ||
        typeof constraintsArg !== 'object' ||
        Array.isArray(constraintsArg)
      ) {
        throw new Error('vec.setConstraints(nodeId, constraints) requires a constraints object.');
      }
      const target = workingDoc.nodes[nodeIdArg];
      if (!target) {
        throw new Error(`Node "${nodeIdArg}" not found.`);
      }
      const nextConstraints = normalizeConstraintsInput(
        constraintsArg as Partial<ConstraintsSpec>,
        target.constraints
      );
      pushAndApplyOps([
        {
          op: 'update_node',
          nodeId: nodeIdArg,
          patch: { constraints: nextConstraints },
        },
      ]);
      return true;
    });

    registerVecFn('createComponent', (nodeIdArg, optsArg) => {
      if (typeof nodeIdArg !== 'string') {
        throw new Error('vec.createComponent(nodeId, opts?) requires a string nodeId.');
      }
      const opts =
        optsArg && typeof optsArg === 'object' && !Array.isArray(optsArg)
          ? (optsArg as Parameters<typeof createComponentOps>[2])
          : {};
      const { ops: compOps, componentId } = createComponentOps(
        workingDoc,
        nodeIdArg,
        opts
      );
      pushAndApplyOps(compOps);
      syncAutoLayoutInWorkingDoc(componentId);
      return componentId;
    });

    registerVecFn('createComponentSet', (componentIdsArg, optsArg) => {
      if (!Array.isArray(componentIdsArg) || componentIdsArg.length === 0) {
        throw new Error(
          'vec.createComponentSet(componentIds, opts) requires a non-empty array of component IDs.'
        );
      }
      if (!optsArg || typeof optsArg !== 'object' || Array.isArray(optsArg)) {
        throw new Error('vec.createComponentSet(componentIds, opts) requires an opts object.');
      }
      const ids = componentIdsArg.filter((id): id is string => typeof id === 'string');
      const { ops: setOps, componentSetId } = createComponentSetOps(
        workingDoc,
        ids,
        optsArg as Parameters<typeof createComponentSetOps>[2]
      );
      pushAndApplyOps(setOps);
      return componentSetId;
    });

    registerVecFn('instantiateComponent', (compIdArg, parentIdOrOptsArg, maybeOptsArg) => {
      if (typeof compIdArg !== 'string') {
        throw new Error('vec.instantiateComponent(compId, parentId?, opts?) requires a string compId.');
      }
      let parentId: string = workingDoc.activePageId;
      let opts: Record<string, unknown> = {};
      if (typeof parentIdOrOptsArg === 'string') {
        parentId = parentIdOrOptsArg;
        if (maybeOptsArg && typeof maybeOptsArg === 'object' && !Array.isArray(maybeOptsArg)) {
          opts = maybeOptsArg as Record<string, unknown>;
        }
      } else if (
        parentIdOrOptsArg &&
        typeof parentIdOrOptsArg === 'object' &&
        !Array.isArray(parentIdOrOptsArg)
      ) {
        opts = parentIdOrOptsArg as Record<string, unknown>;
        if (typeof opts.parentId === 'string') {
          parentId = opts.parentId;
        }
      }

      const position =
        typeof opts.x === 'number' || typeof opts.y === 'number'
          ? {
              x: typeof opts.x === 'number' ? opts.x : 0,
              y: typeof opts.y === 'number' ? opts.y : 0,
            }
          : undefined;
      const variantValues =
        opts.variantValues && typeof opts.variantValues === 'object' && !Array.isArray(opts.variantValues)
          ? (opts.variantValues as Record<string, string>)
          : undefined;

      const { ops: instOps, instanceId } = instantiateComponentOps(
        workingDoc,
        compIdArg,
        parentId,
        position,
        variantValues
      );
      if (typeof opts.name === 'string' && opts.name.length > 0) {
        instOps.push({
          op: 'update_node',
          nodeId: instanceId,
          patch: { name: opts.name },
        });
      }
      pushAndApplyOps(instOps);
      return instanceId;
    });

    registerVecFn('setInstanceOverride', (instanceIdArg, subPathArg, patchArg) => {
      if (typeof instanceIdArg !== 'string') {
        throw new Error('vec.setInstanceOverride(instanceId, subPath, patch) requires string instanceId.');
      }
      if (!patchArg || typeof patchArg !== 'object' || Array.isArray(patchArg)) {
        throw new Error('vec.setInstanceOverride(instanceId, subPath, patch) requires a patch object.');
      }
      const subPath = typeof subPathArg === 'string' ? subPathArg : null;
      const rawPatch = cloneDocument(patchArg as Record<string, unknown>);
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
      const ovOps = setInstanceOverrideOps(workingDoc, instanceIdArg, subPath, rawPatch);
      pushAndApplyOps(ovOps);
      return true;
    });

    registerVecFn('detachInstance', (instanceIdArg) => {
      if (typeof instanceIdArg !== 'string') {
        throw new Error('vec.detachInstance(instanceId) requires a string instanceId.');
      }
      const detachOps = detachInstanceOps(workingDoc, instanceIdArg);
      pushAndApplyOps(detachOps);
      return instanceIdArg;
    });

    registerVecFn('upsertVariable', (collectionNameOrDefArg, maybeVarDefArg) => {
      let input: UpsertVariableInput;
      if (typeof collectionNameOrDefArg === 'string') {
        if (
          !maybeVarDefArg ||
          typeof maybeVarDefArg !== 'object' ||
          Array.isArray(maybeVarDefArg)
        ) {
          throw new Error('vec.upsertVariable(collectionName, varDef) requires a varDef object.');
        }
        input = {
          collectionName: collectionNameOrDefArg,
          ...(maybeVarDefArg as Omit<UpsertVariableInput, 'collectionName'> & {
            collectionName?: string;
          }),
        };
      } else if (
        collectionNameOrDefArg &&
        typeof collectionNameOrDefArg === 'object' &&
        !Array.isArray(collectionNameOrDefArg)
      ) {
        input = collectionNameOrDefArg as UpsertVariableInput;
      } else {
        throw new Error('vec.upsertVariable(collectionName, varDef) received invalid arguments.');
      }

      const { ops: varOps, variable, collection } = upsertVariableWithCollectionOps(
        workingDoc,
        input
      );
      pushAndApplyOps(varOps);
      return {
        id: variable.id,
        variableId: variable.id,
        collectionId: collection.id,
        modes: collection.modes,
        defaultModeId: collection.defaultModeId,
      };
    });

    registerVecFn('setVariableMode', (nodeIdArg, collectionIdArg, modeIdArg) => {
      if (
        typeof nodeIdArg !== 'string' ||
        typeof collectionIdArg !== 'string' ||
        typeof modeIdArg !== 'string'
      ) {
        throw new Error(
          'vec.setVariableMode(nodeId, collectionId, modeId) requires string arguments.'
        );
      }
      const resolved = resolveCollectionAndMode(
        workingDoc,
        collectionIdArg,
        modeIdArg
      );
      const modeOps = setNodeActiveModeOps(
        workingDoc,
        nodeIdArg,
        resolved.collectionId,
        resolved.modeId
      );
      pushAndApplyOps(modeOps);
      return true;
    });

    registerVecFn('alignNodes', (nodeIdsArg, alignmentArg, alignToArg, keyNodeIdArg) => {
      if (!Array.isArray(nodeIdsArg) || typeof alignmentArg !== 'string') {
        throw new Error(
          'vec.alignNodes(nodeIds, alignment, alignTo?, keyNodeId?) requires nodeIds array and alignment.'
        );
      }
      const ids = nodeIdsArg.filter((id): id is string => typeof id === 'string');
      const alignTo =
        typeof alignToArg === 'string' ? (alignToArg as AlignToMode) : 'SELECTION';
      const keyNodeId = typeof keyNodeIdArg === 'string' ? keyNodeIdArg : undefined;
      const alignOps = alignNodes(
        workingDoc,
        ids,
        alignmentArg as AlignmentKind,
        alignTo,
        keyNodeId
      );
      pushAndApplyOps(alignOps);
      return alignOps.length;
    });

    registerVecFn('distributeNodes', (nodeIdsArg, axisArg, spacingArg) => {
      if (!Array.isArray(nodeIdsArg) || typeof axisArg !== 'string') {
        throw new Error(
          'vec.distributeNodes(nodeIds, axis, spacing?) requires nodeIds array and axis.'
        );
      }
      const ids = nodeIdsArg.filter((id): id is string => typeof id === 'string');
      const spacing = typeof spacingArg === 'number' ? spacingArg : undefined;
      const distOps = distributeNodes(
        workingDoc,
        ids,
        axisArg as DistributeAxis,
        spacing
      );
      pushAndApplyOps(distOps);
      return distOps.length;
    });

    registerVecFn('tidyUpNodes', (nodeIdsArg, optsArg) => {
      if (!Array.isArray(nodeIdsArg)) {
        throw new Error('vec.tidyUpNodes(nodeIds, opts?) requires nodeIds array.');
      }
      const ids = nodeIdsArg.filter((id): id is string => typeof id === 'string');
      const opts =
        optsArg && typeof optsArg === 'object' && !Array.isArray(optsArg)
          ? (optsArg as TidyUpOptions)
          : {};
      const tidyOps = tidyUpSelection(workingDoc, ids, opts);
      pushAndApplyOps(tidyOps);
      return tidyOps.length;
    });

    registerVecFn('createImage', (optsArg) => {
      const opts = (optsArg && typeof optsArg === 'object'
        ? optsArg
        : {}) as CreateImageInput;
      const parentId = opts.parentId ?? workingDoc.activePageId;
      const { imageNode, assetRecord, assetBytes } = buildImageNodeAndAsset(
        workingDoc,
        { ...opts, parentId }
      );
      const pending: DocOp[] = [];
      if (assetRecord) {
        pending.push({ op: 'set_asset', asset: assetRecord });
      }
      pending.push({
        op: 'create_node',
        parentId,
        ...(opts.index !== undefined ? { index: opts.index } : {}),
        node: imageNode,
      });
      pushAndApplyOps(pending);
      if (assetBytes) {
        pendingAssets.set(imageNode.assetId, assetBytes);
      }
      return imageNode.id;
    });

    registerVecFn('createProcedural', (optsArg) => {
      if (!optsArg || typeof optsArg !== 'object' || Array.isArray(optsArg)) {
        throw new Error('vec.createProcedural(opts) requires an options object.');
      }
      const opts = optsArg as CreateProceduralInput;
      const parentId = opts.parentId ?? workingDoc.activePageId;
      const procNode = buildProceduralNode({ ...opts, parentId });
      return pushCreateNode(procNode, parentId, opts.index);
    });

    registerVecFn('createNodeGraph', (optsArg) => {
      if (!optsArg || typeof optsArg !== 'object' || Array.isArray(optsArg)) {
        throw new Error('vec.createNodeGraph(opts) requires an options object.');
      }
      const opts = optsArg as CreateNodeGraphInput;
      const parentId = opts.parentId ?? workingDoc.activePageId;
      const ngNode = buildNodeGraphNode({ ...opts, parentId });
      return pushCreateNode(ngNode, parentId, opts.index);
    });

    registerVecFn('convertToEditableLayers', (nodeIdArg, keepInstanceArg) => {
      if (typeof nodeIdArg !== 'string') {
        throw new Error(
          'vec.convertToEditableLayers(nodeId, keepInstance?) requires a string nodeId.'
        );
      }
      const target = workingDoc.nodes[nodeIdArg];
      if (!target) {
        throw new Error(`Node "${nodeIdArg}" not found.`);
      }
      const keepInstance = Boolean(keepInstanceArg);

      if (target.type === 'PROCEDURAL') {
        const convOps = convertProceduralToEditableLayersOps(workingDoc, nodeIdArg, {
          keepGeneratorInstance: keepInstance,
        });
        if (convOps.length === 0) {
          throw new Error(`Failed to convert procedural node "${nodeIdArg}".`);
        }
        pushAndApplyOps(convOps);
        const groupOp = convOps.find(
          (o): o is Extract<DocOp, { op: 'create_node' }> =>
            o.op === 'create_node' && o.node.type === 'GROUP'
        );
        return groupOp!.node.id;
      }

      if (target.type === 'NODE_GRAPH') {
        if (!target.parentId || !workingDoc.nodes[target.parentId]) {
          throw new Error(`NodeGraph "${nodeIdArg}" has no valid parent.`);
        }
        const parent = workingDoc.nodes[target.parentId]!;
        const snapshot = cloneDocument(target);
        const groupId = createNodeId();
        const groupNode: GroupNode = {
          ...createBaseNodeFields('GROUP', {
            id: groupId,
            name: `${target.name} (Editable)`,
            parentId: target.parentId,
            childIds: [],
            visible: target.visible,
            locked: target.locked,
            opacity: target.opacity,
            blendMode: target.blendMode,
            transform: [...target.transform] as Matrix2D,
            transformOrigin: { ...target.transformOrigin },
            size: { ...target.size },
            constraints: { ...target.constraints },
            effects: cloneDocument(target.effects),
          }),
        };

        const rawIdx = parent.childIds.indexOf(target.id);
        const baseIdx = rawIdx >= 0 ? rawIdx : parent.childIds.length;
        const insertIdx = keepInstance ? baseIdx + 1 : baseIdx;

        const immediateOps: DocOp[] = [
          {
            op: 'create_node',
            parentId: target.parentId,
            index: insertIdx,
            node: groupNode,
          },
        ];
        if (!keepInstance) {
          immediateOps.push({ op: 'delete_node', nodeId: target.id });
        }
        pushAndApplyOps(immediateOps);
        deferredNodeGraphConversions.push({ groupId, graphNode: snapshot });
        return groupId;
      }

      throw new Error(
        `Node "${nodeIdArg}" is type "${target.type}"; expected PROCEDURAL or NODE_GRAPH.`
      );
    });

    registerVecFn('setExperimentalTypography', (nodeIdArg, specArg) => {
      if (typeof nodeIdArg !== 'string') {
        throw new Error(
          'vec.setExperimentalTypography(nodeId, spec) requires a string nodeId.'
        );
      }
      const target = workingDoc.nodes[nodeIdArg];
      if (!target || target.type !== 'TEXT') {
        throw new Error(
          `Node "${nodeIdArg}" not found or is not a TEXT node.`
        );
      }
      if (specArg === null) {
        pushAndApplyOps([
          {
            op: 'update_node',
            nodeId: nodeIdArg,
            patch: { experimental: undefined },
          },
        ]);
        return true;
      }
      if (!specArg || typeof specArg !== 'object' || Array.isArray(specArg)) {
        throw new Error(
          'vec.setExperimentalTypography(nodeId, spec) requires a spec object.'
        );
      }
      const rawSpec = specArg as Record<string, unknown>;
      const parsedSpec = ExperimentalTypeSpecSchema.parse({
        mode: rawSpec.mode,
        seed: typeof rawSpec.seed === 'number' ? rawSpec.seed : 1337,
        params:
          rawSpec.params && typeof rawSpec.params === 'object' && !Array.isArray(rawSpec.params)
            ? rawSpec.params
            : {},
      });
      pushAndApplyOps([
        {
          op: 'update_node',
          nodeId: nodeIdArg,
          patch: { experimental: parsedSpec },
        },
      ]);
      return true;
    });

    registerVecFn('setPrintTextures', (nodeIdArg, layersArg) => {
      if (typeof nodeIdArg !== 'string') {
        throw new Error(
          'vec.setPrintTextures(nodeId, layers) requires a string nodeId.'
        );
      }
      if (!Array.isArray(layersArg)) {
        throw new Error(
          'vec.setPrintTextures(nodeId, layers) requires an array of texture layers.'
        );
      }
      const target = workingDoc.nodes[nodeIdArg];
      if (!target) {
        throw new Error(`Node "${nodeIdArg}" not found.`);
      }
      const normalized = normalizePrintTextureLayersInput(
        layersArg as PrintTextureLayerInputLike[]
      );
      const patch: Record<string, unknown> =
        target.type === 'IMAGE'
          ? { printTextures: normalized }
          : {
              pluginData: {
                ...(target.pluginData ?? {}),
                __printTextures: { layers: normalized },
              },
            };
      pushAndApplyOps([{ op: 'update_node', nodeId: nodeIdArg, patch }]);
      return true;
    });

    registerVecFn('log', (...args) => {
      if (logs.length < 200) {
        logs.push(args.map(formatLogArg).join(' '));
      }
    });

    ctx.setProp(ctx.global, 'vec', vecObj);

    const consoleObj = track(ctx.newObject());
    const consoleLogFn = track(
      ctx.newFunction('log', (...vmArgs) => {
        if (logs.length < 200) {
          const formatted = vmArgs.map((h) => formatLogArg(ctx!.dump(h))).join(' ');
          logs.push(formatted);
        }
      })
    );
    ctx.setProp(consoleObj, 'log', consoleLogFn);
    ctx.setProp(ctx.global, 'console', consoleObj);

    let evalRes = ctx.evalCode(options.code, 'use_design.js', { type: 'global' });
    if (evalRes.error && ops.length === 0) {
      const initialErr = extractQuickJsErrorInfo(ctx, evalRes.error);
      if (
        initialErr.code === 'SANDBOX_SYNTAX_ERROR' &&
        /\breturn\b/i.test(initialErr.message)
      ) {
        if (evalRes.error.alive) {
          evalRes.error.dispose();
        }
        evalRes = ctx.evalCode(
          `(function(){ ${options.code}\n})();`,
          'use_design.js',
          { type: 'global' }
        );
      }
    }
    if (evalRes.error) {
      let errInfo: UseDesignErrorInfo;
      try {
        errInfo = extractQuickJsErrorInfo(ctx, evalRes.error);
      } finally {
        if (evalRes.error.alive) {
          evalRes.error.dispose();
        }
      }
      if (errInfo.message.includes('not a function')) {
        errInfo.message +=
          ' | Available vec methods: getDocInfo, getPageId, getNode, queryNodes, getSelection, setSelection, createFrame, createArtboard, createArtboardRef, createStitchedArtboard, createShape, createRect, createEllipse, createLine, createPolygon, createStar, createPath, createText, createImage, createProcedural, createNodeGraph, updateNode, setFills, setStrokes, setEffects, setMask, setLayoutGrids, setAutoLayout, setConstraints, setExperimentalTypography, setPrintTextures, deleteNode, moveNode, groupNodes, alignNodes, distributeNodes, tidyUpNodes, createComponent, instantiateComponent, upsertVariable, convertToEditableLayers.';
      }
      return {
        ok: false,
        rolledBack: true,
        durationMs: Date.now() - startMs,
        logs,
        error: errInfo,
      };
    }

    try {
      evalReturnValue = ctx.dump(evalRes.value);
    } finally {
      if (evalRes.value.alive) {
        evalRes.value.dispose();
      }
    }

    // Flush pending promise microtasks
    let guard = 0;
    while (runtime.hasPendingJob()) {
      if (Date.now() > deadline) {
        return {
          ok: false,
          rolledBack: true,
          durationMs: Date.now() - startMs,
          logs,
          error: {
            code: 'SANDBOX_TIMEOUT',
            message: `Execution timed out after ${timeoutMs}ms while flushing pending jobs.`,
          },
        };
      }
      if (++guard > 10_000) {
        return {
          ok: false,
          rolledBack: true,
          durationMs: Date.now() - startMs,
          logs,
          error: {
            code: 'SANDBOX_TIMEOUT',
            message: 'Exceeded maximum pending job iterations.',
          },
        };
      }
      const jobRes = runtime.executePendingJobs(64);
      if (jobRes.error) {
        let errInfo: UseDesignErrorInfo;
        try {
          errInfo = extractQuickJsErrorInfo(jobRes.error.context, jobRes.error);
        } finally {
          if (jobRes.error.alive) {
            jobRes.error.dispose();
          }
        }
        return {
          ok: false,
          rolledBack: true,
          durationMs: Date.now() - startMs,
          logs,
          error: errInfo,
        };
      }
    }
  } catch (err) {
    return {
      ok: false,
      rolledBack: true,
      durationMs: Date.now() - startMs,
      logs,
      error: {
        code: 'SANDBOX_HOST_ERROR',
        message: err instanceof Error ? err.message : String(err),
      },
    };
  } finally {
    for (let i = setupHandles.length - 1; i >= 0; i -= 1) {
      const h = setupHandles[i]!;
      if (h.alive) {
        h.dispose();
      }
    }
    if (ctx && ctx.alive) {
      ctx.dispose();
    }
    if (runtime && runtime.alive) {
      runtime.dispose();
    }
  }

  if (deferredNodeGraphConversions.length > 0) {
    for (const item of deferredNodeGraphConversions) {
      const evalRes = await evaluateVisualNodeGraph(item.graphNode.graph, {
        exposedParams: item.graphNode.exposedParams ?? {},
        seed: item.graphNode.seed,
        width: Math.max(1, item.graphNode.size.width),
        height: Math.max(1, item.graphNode.size.height),
        doc: workingDoc,
        nodeId: item.graphNode.id,
      });
      const childOps: DocOp[] = evalRes.nodes.map((child) => {
        const clonedChild = cloneDocument(child);
        clonedChild.id = createNodeId();
        clonedChild.parentId = item.groupId;
        clonedChild.childIds = [];
        return {
          op: 'create_node',
          parentId: item.groupId,
          node: clonedChild,
        };
      });
      if (childOps.length > 0) {
        ensureOpQuota(childOps.length);
        const groupIdx = ops.findIndex(
          (o) => o.op === 'create_node' && o.node.id === item.groupId
        );
        if (groupIdx >= 0) {
          ops.splice(groupIdx + 1, 0, ...childOps);
        } else {
          ops.push(...childOps);
        }
      }
    }
  }

  if (options.scopeNodeId !== undefined) {
    const allowedIds = new Set<NodeId>(
      collectSubtreeIds(initialDoc.nodes, options.scopeNodeId)
    );
    const violatingNodeIds = new Set<NodeId>();
    const globalViolations: string[] = [];
    const setAssetIds: string[] = [];
    const allowedImageAssetIds = new Set<string>();

    for (const op of ops) {
      switch (op.op) {
        case 'create_node': {
          if (!allowedIds.has(op.parentId)) {
            violatingNodeIds.add(op.parentId);
          } else {
            allowedIds.add(op.node.id);
            if (op.node.type === 'IMAGE') {
              allowedImageAssetIds.add(op.node.assetId);
            }
          }
          break;
        }
        case 'update_node': {
          if (!allowedIds.has(op.nodeId)) {
            violatingNodeIds.add(op.nodeId);
          }
          break;
        }
        case 'delete_node': {
          if (!allowedIds.has(op.nodeId) || op.nodeId === options.scopeNodeId) {
            violatingNodeIds.add(op.nodeId);
          }
          break;
        }
        case 'move_node': {
          if (!allowedIds.has(op.nodeId) || op.nodeId === options.scopeNodeId) {
            violatingNodeIds.add(op.nodeId);
          }
          if (!allowedIds.has(op.newParentId)) {
            violatingNodeIds.add(op.newParentId);
          }
          break;
        }
        case 'set_asset': {
          setAssetIds.push(op.asset.id);
          break;
        }
        default: {
          globalViolations.push(op.op);
          break;
        }
      }
    }

    for (const assetId of setAssetIds) {
      if (!allowedImageAssetIds.has(assetId)) {
        globalViolations.push(`set_asset:${assetId}`);
      }
    }

    if (violatingNodeIds.size > 0 || globalViolations.length > 0) {
      return {
        ok: false,
        rolledBack: true,
        opCount: ops.length,
        durationMs: Date.now() - startMs,
        logs,
        error: {
          code: 'SCOPE_VIOLATION',
          message: `Operation violates scopeNodeId "${options.scopeNodeId}" boundary.${
            violatingNodeIds.size > 0
              ? ` Out-of-scope nodes: ${Array.from(violatingNodeIds).join(', ')}.`
              : ''
          }${
            globalViolations.length > 0
              ? ` Disallowed global operations: ${globalViolations.join(', ')}.`
              : ''
          }`,
          scopeNodeId: options.scopeNodeId,
          violatingNodeIds: Array.from(violatingNodeIds),
        },
      };
    }
  }

  if (ops.length === 0) {
    if (selectionModified && !options.dryRun) {
      await backend.setSelection(workingSelection, docId);
    }
    return {
      ok: true,
      dryRun: !!options.dryRun,
      ...(options.dryRun ? { plannedOps: [] } : {}),
      version: initialDoc.version,
      txId: `noop_${createNodeId()}`,
      createdNodeIds: [],
      modifiedNodeIds: [],
      deletedNodeIds: [],
      opCount: 0,
      durationMs: Date.now() - startMs,
      logs,
      ...(evalReturnValue !== undefined ? { result: evalReturnValue } : {}),
    };
  }

  const txId = `use_design_${createNodeId()}`;
  const tx = {
    txId,
    actor: 'script' as const,
    actorDetail: 'use_design',
    label: options.label ?? 'use_design script',
    ...(options.baseVersion !== undefined ? { baseVersion: options.baseVersion } : {}),
    conflictPolicy: options.conflictPolicy ?? 'NODE_LEVEL' as const,
    ops,
  };
  const temporary = options.dryRun
    ? new LocalDocumentBackend({ initialStore: new DocumentStore(initialDoc) })
    : undefined;
  const txResult = await (temporary ?? backend).dispatch(tx, docId).finally(() => temporary?.close());

  if (!txResult.ok) {
    return {
      ok: false,
      rolledBack: true,
      opCount: ops.length,
      durationMs: Date.now() - startMs,
      logs,
      error: {
        code: txResult.error.code,
        message: txResult.error.message,
        ...(txResult.error.conflictingNodeIds
          ? { conflictingNodeIds: txResult.error.conflictingNodeIds }
          : {}),
      },
    };
  }

  if (!options.dryRun && selectionModified) {
    await backend.setSelection(workingSelection, docId);
  }

  if (!options.dryRun) {
    for (const [assetId, bytes] of pendingAssets) {
      await backend.setAssetBytes(assetId, bytes, docId);
    }
  }

  return {
    ok: true,
    dryRun: !!options.dryRun,
    ...(options.dryRun ? { plannedOps: ops } : {}),
    version: options.dryRun ? initialDoc.version : txResult.version,
    txId: txResult.txId,
    createdNodeIds: txResult.createdNodeIds,
    modifiedNodeIds: txResult.modifiedNodeIds,
    deletedNodeIds: txResult.deletedNodeIds,
    opCount: ops.length,
    durationMs: Date.now() - startMs,
    logs,
    ...(evalReturnValue !== undefined ? { result: evalReturnValue } : {}),
  };
}
