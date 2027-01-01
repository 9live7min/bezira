import {
  cloneDocument,
  createNodeId,
  DocumentStore,
  type DocOp,
  type DocumentState,
  type NodeId,
  type SceneNode,
} from '@vector/core-doc';
import {
  getQuickJS,
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSRuntime,
} from 'quickjs-emscripten';
import type { PluginManifest, PluginPermission } from './manifest.js';
import {
  buildPluginFrameNode,
  buildPluginNodePatch,
  buildPluginPathNode,
  buildPluginShapeNode,
  buildPluginTextNode,
  projectPluginNode,
  queryPluginNodes,
} from './node-builders.js';
import type {
  PluginBatchOp,
  PluginCreateFrameInput,
  PluginCreatePathInput,
  PluginCreateShapeInput,
  PluginCreateTextInput,
  PluginErrorCode,
  PluginExecutionErrorInfo,
  PluginExecutionResult,
  PluginExportHandler,
  PluginExportRequest,
  PluginExportResult,
  PluginQueryFilter,
  PluginUiMessage,
} from './sdk-types.js';

export const DEFAULT_PLUGIN_TIMEOUT_MS = 5000;
export const DEFAULT_PLUGIN_MEMORY_BYTES = 32 * 1024 * 1024;
export const DEFAULT_PLUGIN_STACK_BYTES = 256 * 1024;
export const DEFAULT_PLUGIN_MAX_OPS = 5000;

export interface PluginSandboxHostOptions {
  manifest: PluginManifest;
  store: DocumentStore;
  getStore?: () => DocumentStore;
  storage?: Map<string, unknown>;
  getSelection?: () => NodeId[];
  setSelection?: (ids: NodeId[]) => void;
  onExport?: PluginExportHandler;
  onUiPostMessage?: (message: PluginUiMessage) => void;
  timeoutMs?: number;
  memoryLimitBytes?: number;
  maxStackSizeBytes?: number;
  maxOps?: number;
}

export interface PluginSandboxExecuteOptions {
  command?: string;
  payload?: unknown;
  uiMessage?: PluginUiMessage;
  label?: string;
}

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

function readStringProp(
  ctx: QuickJSContext,
  obj: QuickJSHandle,
  key: string
): string | undefined {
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

function readNumberProp(
  ctx: QuickJSContext,
  obj: QuickJSHandle,
  key: string
): number | undefined {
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

function parseLocation(
  stack: string | undefined,
  message: string | undefined
): { line?: number; column?: number } {
  for (const src of [stack ?? '', message ?? '']) {
    const m1 = /:(\d+):(\d+)\)?/.exec(src);
    if (m1) {
      return {
        line: Number.parseInt(m1[1]!, 10),
        column: Number.parseInt(m1[2]!, 10),
      };
    }
    const m2 = /line\s+(\d+)/i.exec(src);
    if (m2) {
      return {
        line: Number.parseInt(m2[1]!, 10),
      };
    }
  }
  return {};
}

function extractQuickJsError(
  ctx: QuickJSContext,
  errHandle: QuickJSHandle
): PluginExecutionErrorInfo {
  let handleType = 'unknown';
  try {
    handleType = ctx.typeof(errHandle);
  } catch {
    return {
      code: 'SANDBOX_RUNTIME_ERROR',
      message: 'Sandbox execution failed.',
    };
  }

  let name: string | undefined;
  let message: string | undefined;
  let stack: string | undefined;
  let lineNumber: number | undefined;
  let columnNumber: number | undefined;

  try {
    if (handleType === 'string') {
      message = ctx.getString(errHandle);
    } else if (handleType === 'object') {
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
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    if (!message) {
      message = errMsg || 'Out of memory';
    }
  }

  const parsedLoc = parseLocation(stack, message);
  const line = lineNumber ?? parsedLoc.line;
  const column = columnNumber ?? parsedLoc.column;

  let code: PluginErrorCode = 'SANDBOX_RUNTIME_ERROR';
  if (message.includes('PERMISSION_DENIED')) {
    code = 'PERMISSION_DENIED';
  } else if (name === 'SyntaxError') {
    code = 'SANDBOX_SYNTAX_ERROR';
  } else if (
    name === 'InternalError' &&
    message.toLowerCase().includes('interrupted')
  ) {
    code = 'SANDBOX_TIMEOUT';
  } else if (
    message.toLowerCase().includes('out of memory') ||
    message.toLowerCase().includes('memory limit')
  ) {
    code = 'SANDBOX_OOM';
  }

  const fullMessage =
    name && !message.startsWith(name) && !message.startsWith('PERMISSION_DENIED')
      ? `${name}: ${message}`
      : message;

  return {
    code,
    message: fullMessage,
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

function rgbaToCss(color: { r: number; g: number; b: number; a: number }): string {
  const r = Math.round(Math.max(0, Math.min(1, color.r)) * 255);
  const g = Math.round(Math.max(0, Math.min(1, color.g)) * 255);
  const b = Math.round(Math.max(0, Math.min(1, color.b)) * 255);
  const a = Number(Math.max(0, Math.min(1, color.a)).toFixed(3));
  return a < 1 ? `rgba(${r},${g},${b},${a})` : `rgb(${r},${g},${b})`;
}

function escapeXml(str: string): string {
  return str
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function defaultExportHandler(
  req: PluginExportRequest,
  context: {
    pluginId: string;
    nodes: Record<NodeId, SceneNode>;
    activePageId: NodeId;
  }
): PluginExportResult {
  const targetIds =
    req.nodeIds && req.nodeIds.length > 0
      ? req.nodeIds.filter((id) => Boolean(context.nodes[id]))
      : context.nodes[context.activePageId]?.childIds ?? [];

  if (req.format === 'JSON') {
    const exportedNodes = targetIds.map((id) => context.nodes[id]!);
    return {
      ok: true,
      format: 'JSON',
      mimeType: 'application/json',
      content: JSON.stringify(
        {
          exportedBy: context.pluginId,
          nodes: exportedNodes,
        },
        null,
        req.pretty ? 2 : undefined
      ),
      nodeCount: exportedNodes.length,
    };
  }

  // Default structured SVG serialization for SVG (and PNG fallback metadata if no renderer attached)
  let maxW = 800;
  let maxH = 600;
  const elements: string[] = [];

  const renderNodeSvg = (nodeId: NodeId): string => {
    const node = context.nodes[nodeId];
    if (!node || !node.visible) return '';
    const [a, b, c, d, tx, ty] = node.transform;
    const tf = `matrix(${a} ${b} ${c} ${d} ${tx} ${ty})`;
    maxW = Math.max(maxW, tx + node.size.width);
    maxH = Math.max(maxH, ty + node.size.height);

    const solidFill = node.fills.find((f) => f.visible && f.type === 'SOLID');
    const fillAttr =
      solidFill && solidFill.type === 'SOLID'
        ? rgbaToCss(solidFill.color)
        : 'none';

    const firstStroke = node.strokes.find((s) => s.visible && s.paints.length > 0);
    const strokePaint = firstStroke?.paints[0];
    const strokeAttr =
      strokePaint && strokePaint.type === 'SOLID'
        ? rgbaToCss(strokePaint.color)
        : 'none';
    const strokeWidth = firstStroke ? firstStroke.weight : 0;

    if (node.type === 'FRAME' || node.type === 'GROUP' || node.type === 'SECTION') {
      const childrenSvg = node.childIds.map(renderNodeSvg).filter(Boolean).join('\n  ');
      const bgRect =
        node.type === 'FRAME' && fillAttr !== 'none'
          ? `<rect width="${node.size.width}" height="${node.size.height}" fill="${fillAttr}" />`
          : '';
      return `<g id="${escapeXml(node.id)}" data-name="${escapeXml(node.name)}" transform="${tf}">${bgRect}${childrenSvg}</g>`;
    }

    if (node.type === 'SHAPE') {
      if (node.shapeKind === 'ELLIPSE') {
        const rx = node.size.width / 2;
        const ry = node.size.height / 2;
        return `<ellipse id="${escapeXml(node.id)}" cx="${rx}" cy="${ry}" rx="${rx}" ry="${ry}" transform="${tf}" fill="${fillAttr}" stroke="${strokeAttr}" stroke-width="${strokeWidth}" />`;
      }
      const rx = node.cornerRadii?.[0] ?? 0;
      return `<rect id="${escapeXml(node.id)}" width="${node.size.width}" height="${node.size.height}" rx="${rx}" transform="${tf}" fill="${fillAttr}" stroke="${strokeAttr}" stroke-width="${strokeWidth}" />`;
    }

    if (node.type === 'TEXT') {
      const fs = node.runs[0]?.fontSize ?? 16;
      const ff = node.runs[0]?.fontFamily ?? 'sans-serif';
      return `<text id="${escapeXml(node.id)}" x="0" y="${fs}" font-family="${escapeXml(ff)}" font-size="${fs}" transform="${tf}" fill="${fillAttr === 'none' ? '#111111' : fillAttr}">${escapeXml(node.rawText)}</text>`;
    }

    if (node.type === 'VECTOR_PATH') {
      const vMap = new Map(node.network.vertices.map((v) => [v.id, v]));
      const dParts: string[] = [];
      let lastEndId: string | null = null;
      for (const seg of node.network.segments) {
        const sv = vMap.get(seg.start);
        const ev = vMap.get(seg.end);
        if (!sv || !ev) continue;
        if (lastEndId !== sv.id) {
          dParts.push(`M ${sv.x} ${sv.y}`);
        }
        if (seg.tangentStart || seg.tangentEnd) {
          const c1x = sv.x + (seg.tangentStart?.x ?? 0);
          const c1y = sv.y + (seg.tangentStart?.y ?? 0);
          const c2x = ev.x + (seg.tangentEnd?.x ?? 0);
          const c2y = ev.y + (seg.tangentEnd?.y ?? 0);
          dParts.push(`C ${c1x} ${c1y} ${c2x} ${c2y} ${ev.x} ${ev.y}`);
        } else {
          dParts.push(`L ${ev.x} ${ev.y}`);
        }
        lastEndId = ev.id;
      }
      if (node.network.regions.length > 0 && dParts.length > 0) {
        dParts.push('Z');
      }
      return `<path id="${escapeXml(node.id)}" d="${dParts.join(' ')}" transform="${tf}" fill="${fillAttr}" stroke="${strokeAttr}" stroke-width="${strokeWidth}" fill-rule="${node.fillRule}" />`;
    }

    return '';
  };

  for (const id of targetIds) {
    const svg = renderNodeSvg(id);
    if (svg) elements.push(svg);
  }

  const content = `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(maxW)}" height="${Math.ceil(maxH)}" viewBox="0 0 ${Math.ceil(maxW)} ${Math.ceil(maxH)}">\n${elements.join('\n')}\n</svg>`;
  return {
    ok: true,
    format: req.format,
    mimeType: req.format === 'SVG' ? 'image/svg+xml' : 'image/png',
    content,
    nodeCount: targetIds.length,
    ...(req.format === 'PNG'
      ? {
          warnings: [
            'No raster export adapter attached; returned SVG representation.',
          ],
        }
      : {}),
  };
}

export class PluginSandboxHost {
  private readonly manifest: PluginManifest;
  private readonly getStore: () => DocumentStore;
  private readonly storage: Map<string, unknown>;
  private readonly getSelectionFn: () => NodeId[];
  private readonly setSelectionFn: (ids: NodeId[]) => void;
  private readonly onExportFn: PluginExportHandler;
  private readonly onUiPostMessageFn?: (message: PluginUiMessage) => void;
  private readonly timeoutMs: number;
  private readonly memoryLimitBytes: number;
  private readonly maxStackSizeBytes: number;
  private readonly maxOps: number;

  private activeRuntimes = 0;
  private totalDisposed = 0;

  constructor(options: PluginSandboxHostOptions) {
    this.manifest = options.manifest;
    this.getStore = options.getStore ?? (() => options.store);
    this.storage = options.storage ?? new Map<string, unknown>();
    this.getSelectionFn = options.getSelection ?? (() => []);
    this.setSelectionFn = options.setSelection ?? (() => {});
    this.onExportFn = options.onExport ?? defaultExportHandler;
    this.onUiPostMessageFn = options.onUiPostMessage;
    this.timeoutMs = Math.max(
      50,
      Math.min(30_000, options.timeoutMs ?? DEFAULT_PLUGIN_TIMEOUT_MS)
    );
    this.memoryLimitBytes = Math.max(
      1024 * 1024,
      options.memoryLimitBytes ?? DEFAULT_PLUGIN_MEMORY_BYTES
    );
    this.maxStackSizeBytes = Math.min(
      DEFAULT_PLUGIN_STACK_BYTES,
      Math.max(64 * 1024, options.maxStackSizeBytes ?? DEFAULT_PLUGIN_STACK_BYTES)
    );
    this.maxOps = Math.max(1, Math.min(20_000, options.maxOps ?? DEFAULT_PLUGIN_MAX_OPS));
  }

  getStats(): { activeRuntimes: number; totalDisposed: number } {
    return {
      activeRuntimes: this.activeRuntimes,
      totalDisposed: this.totalDisposed,
    };
  }

  private hasPermission(permission: PluginPermission): boolean {
    return this.manifest.permissions.includes(permission);
  }

  private requirePermission(permission: PluginPermission, action: string): void {
    if (!this.hasPermission(permission)) {
      throw new Error(
        `PERMISSION_DENIED: Plugin "${this.manifest.id}" lacks required permission "${permission}" to call ${action}.`
      );
    }
  }

  async execute(
    code: string,
    options: PluginSandboxExecuteOptions = {}
  ): Promise<PluginExecutionResult> {
    const startMs = Date.now();
    const store = this.getStore();
    const initialDoc = store.getState();
    const workingDoc: DocumentState = cloneDocument(initialDoc);
    let workingSelection: NodeId[] = [...this.getSelectionFn()];
    let selectionModified = false;

    // Stage storage mutations so failed/timed-out runs do not leave dirty state
    const workingStorage = new Map<string, unknown>();
    for (const [k, v] of this.storage.entries()) {
      workingStorage.set(k, cloneDocument(v));
    }
    let storageDirty = false;

    const ops: DocOp[] = [];
    const logs: string[] = [];
    const outboundUiMessages: PluginUiMessage[] = [];
    const exportResults: PluginExportResult[] = [];
    let batchLabelOverride: string | undefined;

    const ensureOpQuota = (needed = 1): void => {
      if (ops.length + needed > this.maxOps) {
        throw new Error(`Operation limit exceeded (maxOps=${this.maxOps}).`);
      }
    };

    const applyCreateToWorkingDoc = (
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
      ops.push({
        op: 'create_node',
        parentId,
        ...(index !== undefined ? { index } : {}),
        node: cloneDocument(stored),
      });
      return stored.id;
    };

    const applyUpdateToWorkingDoc = (
      nodeId: NodeId,
      rawPatch: Record<string, unknown>
    ): boolean => {
      const existing = workingDoc.nodes[nodeId];
      if (!existing) {
        throw new Error(`Node "${nodeId}" not found.`);
      }
      ensureOpQuota(1);
      const patch = buildPluginNodePatch(existing, rawPatch);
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
        nodeId,
        patch,
      });
      return true;
    };

    const applyDeleteToWorkingDoc = (nodeId: NodeId): boolean => {
      const target = workingDoc.nodes[nodeId];
      if (!target) {
        throw new Error(`Node "${nodeId}" not found.`);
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
      for (const sid of collectSubtreeIds(workingDoc.nodes, target.id)) {
        delete workingDoc.nodes[sid];
      }
      ops.push({ op: 'delete_node', nodeId });
      return true;
    };

    const applyMoveToWorkingDoc = (
      nodeId: NodeId,
      newParentId: NodeId,
      index?: number
    ): boolean => {
      const node = workingDoc.nodes[nodeId];
      if (!node) throw new Error(`Node "${nodeId}" not found.`);
      const newParent = workingDoc.nodes[newParentId];
      if (!newParent) throw new Error(`Parent "${newParentId}" not found.`);
      if (newParent.type === 'DOCUMENT' && node.type !== 'PAGE') {
        throw new Error('Only PAGE nodes may be placed directly under DOCUMENT.');
      }
      if (isDescendant(workingDoc.nodes, newParentId, nodeId)) {
        throw new Error('Cannot move a node into itself or its descendant.');
      }
      ensureOpQuota(1);
      const oldParent = node.parentId ? workingDoc.nodes[node.parentId] : undefined;
      if (oldParent) {
        const idx = oldParent.childIds.indexOf(node.id);
        if (idx >= 0) oldParent.childIds.splice(idx, 1);
      }
      const targetIndex =
        typeof index === 'number'
          ? Math.max(0, Math.min(Math.floor(index), newParent.childIds.length))
          : newParent.childIds.length;
      newParent.childIds.splice(targetIndex, 0, node.id);
      node.parentId = newParentId;
      ops.push({
        op: 'move_node',
        nodeId,
        newParentId,
        index: targetIndex,
      });
      return true;
    };

    const quickjs = await getQuickJS();
    let runtime: QuickJSRuntime | null = null;
    let ctx: QuickJSContext | null = null;
    let runtimeCreated = false;
    const setupHandles: QuickJSHandle[] = [];
    const uiCallbackHandles: QuickJSHandle[] = [];
    const track = <T extends QuickJSHandle>(h: T): T => {
      setupHandles.push(h);
      return h;
    };

    let returnValue: unknown = undefined;

    try {
      const deadline = Date.now() + this.timeoutMs;
      runtime = quickjs.newRuntime();
      runtimeCreated = true;
      this.activeRuntimes += 1;
      runtime.setMemoryLimit(this.memoryLimitBytes);
      runtime.setMaxStackSize(this.maxStackSizeBytes);
      runtime.setInterruptHandler(() => Date.now() > deadline);

      ctx = runtime.newContext();

      // Inject isolated console
      const consoleObj = track(ctx.newObject());
      const makeConsoleFn = (level: string) =>
        track(
          ctx!.newFunction(level, (...vmArgs) => {
            const msg = vmArgs.map((h) => formatLogArg(ctx!.dump(h))).join(' ');
            logs.push(level === 'log' ? msg : `[${level}] ${msg}`);
          })
        );
      ctx.setProp(consoleObj, 'log', makeConsoleFn('log'));
      ctx.setProp(consoleObj, 'warn', makeConsoleFn('warn'));
      ctx.setProp(consoleObj, 'error', makeConsoleFn('error'));
      ctx.setProp(ctx.global, 'console', consoleObj);

      // Build `globalThis.vector` API surface
      const vectorObj = track(ctx.newObject());
      ctx.setProp(vectorObj, 'manifest', track(toVmValue(ctx, this.manifest)));

      const registerFn = (
        targetObj: QuickJSHandle,
        name: string,
        fn: (...args: unknown[]) => unknown
      ): void => {
        const handle = track(
          ctx!.newFunction(name, (...vmArgs) => {
            const hostArgs = vmArgs.map((h) => ctx!.dump(h));
            const res = fn(...hostArgs);
            return toVmValue(ctx!, res);
          })
        );
        ctx!.setProp(targetObj, name, handle);
      };

      // doc:read
      registerFn(vectorObj, 'getDocInfo', () => {
        this.requirePermission('doc:read', 'vector.getDocInfo()');
        return {
          id: workingDoc.id,
          title: workingDoc.metadata.title,
          version: workingDoc.version,
          activePageId: workingDoc.activePageId,
          pageIds: [...workingDoc.pageIds],
          units: workingDoc.metadata.units,
        };
      });

      registerFn(vectorObj, 'getSelection', () => {
        this.requirePermission('doc:read', 'vector.getSelection()');
        return [...workingSelection];
      });

      registerFn(vectorObj, 'queryNodes', (filterArg) => {
        this.requirePermission('doc:read', 'vector.queryNodes()');
        const filter =
          filterArg && typeof filterArg === 'object' && !Array.isArray(filterArg)
            ? (filterArg as PluginQueryFilter)
            : {};
        return queryPluginNodes(workingDoc, filter);
      });

      registerFn(vectorObj, 'getNode', (idArg) => {
        this.requirePermission('doc:read', 'vector.getNode()');
        if (typeof idArg !== 'string') {
          throw new Error('vector.getNode(id) requires a string nodeId.');
        }
        const node = workingDoc.nodes[idArg];
        return node ? cloneDocument(node) : null;
      });

      // doc:write
      registerFn(vectorObj, 'createShape', (inputArg) => {
        this.requirePermission('doc:write', 'vector.createShape()');
        const input = (inputArg && typeof inputArg === 'object'
          ? inputArg
          : {}) as PluginCreateShapeInput;
        const parentId = input.parentId ?? workingDoc.activePageId;
        const node = buildPluginShapeNode({ ...input, parentId });
        return applyCreateToWorkingDoc(node, parentId, input.index);
      });

      registerFn(vectorObj, 'createFrame', (inputArg) => {
        this.requirePermission('doc:write', 'vector.createFrame()');
        const input = (inputArg && typeof inputArg === 'object'
          ? inputArg
          : {}) as PluginCreateFrameInput;
        const parentId = input.parentId ?? workingDoc.activePageId;
        const node = buildPluginFrameNode({ ...input, parentId });
        return applyCreateToWorkingDoc(node, parentId, input.index);
      });

      registerFn(vectorObj, 'createText', (inputArg) => {
        this.requirePermission('doc:write', 'vector.createText()');
        const input = (inputArg && typeof inputArg === 'object'
          ? inputArg
          : { text: '' }) as PluginCreateTextInput;
        const parentId = input.parentId ?? workingDoc.activePageId;
        const node = buildPluginTextNode({ ...input, parentId });
        return applyCreateToWorkingDoc(node, parentId, input.index);
      });

      registerFn(vectorObj, 'createPath', (inputArg) => {
        this.requirePermission('doc:write', 'vector.createPath()');
        const input = (inputArg && typeof inputArg === 'object'
          ? inputArg
          : {}) as PluginCreatePathInput;
        const parentId = input.parentId ?? workingDoc.activePageId;
        const node = buildPluginPathNode({ ...input, parentId });
        return applyCreateToWorkingDoc(node, parentId, input.index);
      });

      registerFn(vectorObj, 'updateNode', (idArg, patchArg) => {
        this.requirePermission('doc:write', 'vector.updateNode()');
        if (typeof idArg !== 'string') {
          throw new Error('vector.updateNode(id, patch) requires a string nodeId.');
        }
        if (!patchArg || typeof patchArg !== 'object' || Array.isArray(patchArg)) {
          throw new Error('vector.updateNode(id, patch) requires a patch object.');
        }
        return applyUpdateToWorkingDoc(idArg, patchArg as Record<string, unknown>);
      });

      registerFn(vectorObj, 'deleteNode', (idArg) => {
        this.requirePermission('doc:write', 'vector.deleteNode()');
        if (typeof idArg !== 'string') {
          throw new Error('vector.deleteNode(id) requires a string nodeId.');
        }
        return applyDeleteToWorkingDoc(idArg);
      });

      registerFn(vectorObj, 'setSelection', (idsArg) => {
        this.requirePermission('doc:write', 'vector.setSelection()');
        if (!Array.isArray(idsArg)) {
          throw new Error('vector.setSelection(ids) requires an array of IDs.');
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

      registerFn(vectorObj, 'commitBatch', (labelArg, opsArg) => {
        this.requirePermission('doc:write', 'vector.commitBatch()');
        if (typeof labelArg !== 'string' || !labelArg.trim()) {
          throw new Error('vector.commitBatch(label, ops) requires a non-empty label.');
        }
        if (!Array.isArray(opsArg)) {
          throw new Error('vector.commitBatch(label, ops) requires an ops array.');
        }
        batchLabelOverride = labelArg.trim();

        const createdIds: NodeId[] = [];
        const modifiedIds: NodeId[] = [];
        const deletedIds: NodeId[] = [];

        for (const rawOp of opsArg as PluginBatchOp[]) {
          if (!rawOp || typeof rawOp !== 'object') {
            throw new Error('Invalid batch op entry.');
          }
          if ('type' in rawOp) {
            switch (rawOp.type) {
              case 'create_shape': {
                const parentId = rawOp.input.parentId ?? workingDoc.activePageId;
                const node = buildPluginShapeNode({ ...rawOp.input, parentId });
                createdIds.push(
                  applyCreateToWorkingDoc(node, parentId, rawOp.input.index)
                );
                break;
              }
              case 'create_frame': {
                const parentId = rawOp.input.parentId ?? workingDoc.activePageId;
                const node = buildPluginFrameNode({ ...rawOp.input, parentId });
                createdIds.push(
                  applyCreateToWorkingDoc(node, parentId, rawOp.input.index)
                );
                break;
              }
              case 'create_text': {
                const parentId = rawOp.input.parentId ?? workingDoc.activePageId;
                const node = buildPluginTextNode({ ...rawOp.input, parentId });
                createdIds.push(
                  applyCreateToWorkingDoc(node, parentId, rawOp.input.index)
                );
                break;
              }
              case 'create_path': {
                const parentId = rawOp.input.parentId ?? workingDoc.activePageId;
                const node = buildPluginPathNode({ ...rawOp.input, parentId });
                createdIds.push(
                  applyCreateToWorkingDoc(node, parentId, rawOp.input.index)
                );
                break;
              }
              case 'update_node': {
                applyUpdateToWorkingDoc(rawOp.nodeId, rawOp.patch);
                modifiedIds.push(rawOp.nodeId);
                break;
              }
              case 'delete_node': {
                applyDeleteToWorkingDoc(rawOp.nodeId);
                deletedIds.push(rawOp.nodeId);
                break;
              }
              case 'move_node': {
                applyMoveToWorkingDoc(rawOp.nodeId, rawOp.newParentId, rawOp.index);
                modifiedIds.push(rawOp.nodeId);
                break;
              }
            }
          } else if ('op' in rawOp) {
            switch (rawOp.op) {
              case 'create_node':
                createdIds.push(
                  applyCreateToWorkingDoc(rawOp.node, rawOp.parentId, rawOp.index)
                );
                break;
              case 'update_node':
                applyUpdateToWorkingDoc(rawOp.nodeId, rawOp.patch);
                modifiedIds.push(rawOp.nodeId);
                break;
              case 'delete_node':
                applyDeleteToWorkingDoc(rawOp.nodeId);
                deletedIds.push(rawOp.nodeId);
                break;
              case 'move_node':
                applyMoveToWorkingDoc(rawOp.nodeId, rawOp.newParentId, rawOp.index);
                modifiedIds.push(rawOp.nodeId);
                break;
              default:
                throw new Error(`Unsupported DocOp "${rawOp.op}" in commitBatch.`);
            }
          }
        }

        return {
          opCount: opsArg.length,
          createdNodeIds: createdIds,
          modifiedNodeIds: modifiedIds,
          deletedNodeIds: deletedIds,
        };
      });

      // storage:local
      const storageObj = track(ctx.newObject());
      registerFn(storageObj, 'get', (keyArg) => {
        this.requirePermission('storage:local', 'vector.storage.get()');
        if (typeof keyArg !== 'string') {
          throw new Error('vector.storage.get(key) requires a string key.');
        }
        const val = workingStorage.get(keyArg);
        return val === undefined ? undefined : cloneDocument(val);
      });
      registerFn(storageObj, 'set', (keyArg, valArg) => {
        this.requirePermission('storage:local', 'vector.storage.set()');
        if (typeof keyArg !== 'string' || !keyArg) {
          throw new Error('vector.storage.set(key, val) requires a non-empty string key.');
        }
        workingStorage.set(keyArg, cloneDocument(valArg));
        storageDirty = true;
      });
      registerFn(storageObj, 'delete', (keyArg) => {
        this.requirePermission('storage:local', 'vector.storage.delete()');
        if (typeof keyArg !== 'string') return;
        workingStorage.delete(keyArg);
        storageDirty = true;
      });
      registerFn(storageObj, 'keys', () => {
        this.requirePermission('storage:local', 'vector.storage.keys()');
        return Array.from(workingStorage.keys());
      });
      ctx.setProp(vectorObj, 'storage', storageObj);

      // export
      registerFn(vectorObj, 'requestExport', (reqArg) => {
        this.requirePermission('export', 'vector.requestExport()');
        const rawReq =
          reqArg && typeof reqArg === 'object' && !Array.isArray(reqArg)
            ? (reqArg as Record<string, unknown>)
            : {};
        const format =
          rawReq.format === 'JSON' || rawReq.format === 'PNG'
            ? rawReq.format
            : 'SVG';
        const exportReq: PluginExportRequest = {
          format,
          ...(Array.isArray(rawReq.nodeIds)
            ? {
                nodeIds: rawReq.nodeIds.filter(
                  (id): id is string => typeof id === 'string'
                ),
              }
            : {}),
          ...(typeof rawReq.scale === 'number' ? { scale: rawReq.scale } : {}),
          ...(typeof rawReq.includeBackground === 'boolean'
            ? { includeBackground: rawReq.includeBackground }
            : {}),
          ...(typeof rawReq.pretty === 'boolean' ? { pretty: rawReq.pretty } : {}),
        };
        const result = this.onExportFn(exportReq, {
          pluginId: this.manifest.id,
          nodes: workingDoc.nodes,
          activePageId: workingDoc.activePageId,
        });
        exportResults.push(result);
        return result;
      });

      // ui:panel
      const uiObj = track(ctx.newObject());
      registerFn(uiObj, 'postMessage', (typeArg, payloadArg, reqIdArg) => {
        this.requirePermission('ui:panel', 'vector.ui.postMessage()');
        if (typeof typeArg !== 'string' || !typeArg) {
          throw new Error('vector.ui.postMessage(type, payload?) requires a string type.');
        }
        const msg: PluginUiMessage = {
          channel: 'plugin-ui',
          pluginId: this.manifest.id,
          type: typeArg,
          ...(payloadArg !== undefined ? { payload: payloadArg } : {}),
          ...(typeof reqIdArg === 'string' ? { requestId: reqIdArg } : {}),
          timestamp: Date.now(),
        };
        outboundUiMessages.push(msg);
        return true;
      });

      const onUiMsgFn = track(
        ctx.newFunction('onUiMessage', (cbHandle) => {
          this.requirePermission('ui:panel', 'vector.ui.onUiMessage()');
          if (ctx!.typeof(cbHandle) !== 'function') {
            throw new Error('vector.ui.onUiMessage(handler) requires a function.');
          }
          const dup = cbHandle.dup();
          uiCallbackHandles.push(dup);
          return ctx!.newFunction('unsubscribe', () => {
            const idx = uiCallbackHandles.indexOf(dup);
            if (idx >= 0) {
              uiCallbackHandles.splice(idx, 1);
              if (dup.alive) dup.dispose();
            }
          });
        })
      );
      ctx.setProp(uiObj, 'onUiMessage', onUiMsgFn);
      ctx.setProp(vectorObj, 'ui', uiObj);

      registerFn(vectorObj, 'log', (...args) => {
        logs.push(args.map(formatLogArg).join(' '));
      });

      ctx.setProp(ctx.global, 'vector', vectorObj);

      // Evaluate plugin script
      const evalRes = ctx.evalCode(code, `plugin:${this.manifest.id}.js`, {
        type: 'global',
      });
      if (evalRes.error) {
        let errInfo: PluginExecutionErrorInfo;
        try {
          errInfo = extractQuickJsError(ctx, evalRes.error);
        } finally {
          if (evalRes.error.alive) evalRes.error.dispose();
        }
        return {
          ok: false,
          pluginId: this.manifest.id,
          rolledBack: true,
          durationMs: Date.now() - startMs,
          logs,
          error: errInfo,
        };
      }
      let topVal: unknown;
      try {
        topVal = ctx.dump(evalRes.value);
      } finally {
        if (evalRes.value.alive) evalRes.value.dispose();
      }
      if (topVal !== undefined) {
        returnValue = topVal;
      }

      // Dispatch either UI message or command entry point if exported
      if (options.uiMessage) {
        const msgHandle = toVmValue(ctx, options.uiMessage);
        try {
          for (const cb of uiCallbackHandles) {
            if (!cb.alive) continue;
            const callRes = ctx.callFunction(cb, ctx.undefined, [msgHandle]);
            if (callRes.error) {
              let errInfo: PluginExecutionErrorInfo;
              try {
                errInfo = extractQuickJsError(ctx, callRes.error);
              } finally {
                if (callRes.error.alive) callRes.error.dispose();
              }
              return {
                ok: false,
                pluginId: this.manifest.id,
                rolledBack: true,
                durationMs: Date.now() - startMs,
                logs,
                error: errInfo,
              };
            }
            if (callRes.value.alive) callRes.value.dispose();
          }
          // Also check module.onUiMessage / module.default.onUiMessage
          const invokeModuleUiCode = `
            (function(msg) {
              var m = globalThis.__VectorPluginModule;
              if (!m) return undefined;
              var fn = typeof m.onUiMessage === 'function'
                ? m.onUiMessage
                : (m.default && typeof m.default.onUiMessage === 'function'
                    ? m.default.onUiMessage.bind(m.default)
                    : null);
              return fn ? fn(msg) : undefined;
            })(${JSON.stringify(options.uiMessage)})
          `;
          const modUiRes = ctx.evalCode(invokeModuleUiCode, `plugin:${this.manifest.id}:ui.js`);
          if (modUiRes.error) {
            let errInfo: PluginExecutionErrorInfo;
            try {
              errInfo = extractQuickJsError(ctx, modUiRes.error);
            } finally {
              if (modUiRes.error.alive) modUiRes.error.dispose();
            }
            return {
              ok: false,
              pluginId: this.manifest.id,
              rolledBack: true,
              durationMs: Date.now() - startMs,
              logs,
              error: errInfo,
            };
          }
          let uiRet: unknown;
          try {
            uiRet = ctx.dump(modUiRes.value);
          } finally {
            if (modUiRes.value.alive) modUiRes.value.dispose();
          }
          if (uiRet !== undefined) returnValue = uiRet;
        } finally {
          if (msgHandle.alive) msgHandle.dispose();
        }
      } else {
        const invokeRunCode = `
          (function(__cmd, __payload) {
            var __m = globalThis.__VectorPluginModule;
            if (!__m) return undefined;
            var __fn = typeof __m.run === 'function'
              ? __m.run
              : (__m.default && typeof __m.default.run === 'function'
                  ? __m.default.run.bind(__m.default)
                  : (typeof __m.default === 'function' ? __m.default : null));
            if (!__fn) return undefined;
            var __res = __fn(__cmd, __payload);
            if (__res && typeof __res.then === 'function') {
              globalThis.__vectorPluginAsyncDone = false;
              __res.then(
                function(v) { globalThis.__vectorPluginAsyncVal = v; globalThis.__vectorPluginAsyncDone = true; },
                function(e) { globalThis.__vectorPluginAsyncErr = e; globalThis.__vectorPluginAsyncDone = true; }
              );
              return { __vectorAsyncPending: true };
            }
            return __res;
          })(${JSON.stringify(options.command ?? 'default')}, ${JSON.stringify(options.payload ?? {})})
        `;
        const runRes = ctx.evalCode(invokeRunCode, `plugin:${this.manifest.id}:run.js`);
        if (runRes.error) {
          let errInfo: PluginExecutionErrorInfo;
          try {
            errInfo = extractQuickJsError(ctx, runRes.error);
          } finally {
            if (runRes.error.alive) runRes.error.dispose();
          }
          return {
            ok: false,
            pluginId: this.manifest.id,
            rolledBack: true,
            durationMs: Date.now() - startMs,
            logs,
            error: errInfo,
          };
        }
        let runVal: unknown;
        try {
          runVal = ctx.dump(runRes.value);
        } finally {
          if (runRes.value.alive) runRes.value.dispose();
        }
        if (runVal !== undefined) {
          returnValue = runVal;
        }
      }

      // Flush pending promise microtasks
      let guard = 0;
      while (runtime.hasPendingJob()) {
        if (Date.now() > deadline) {
          return {
            ok: false,
            pluginId: this.manifest.id,
            rolledBack: true,
            durationMs: Date.now() - startMs,
            logs,
            error: {
              code: 'SANDBOX_TIMEOUT',
              message: `Plugin "${this.manifest.id}" timed out after ${this.timeoutMs}ms while flushing pending jobs.`,
            },
          };
        }
        if (++guard > 10_000) {
          return {
            ok: false,
            pluginId: this.manifest.id,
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
          let errInfo: PluginExecutionErrorInfo;
          try {
            errInfo = extractQuickJsError(jobRes.error.context, jobRes.error);
          } finally {
            if (jobRes.error.alive) jobRes.error.dispose();
          }
          return {
            ok: false,
            pluginId: this.manifest.id,
            rolledBack: true,
            durationMs: Date.now() - startMs,
            logs,
            error: errInfo,
          };
        }
      }

      // Check async run() outcome if promise was returned
      if (
        returnValue &&
        typeof returnValue === 'object' &&
        (returnValue as Record<string, unknown>).__vectorAsyncPending === true
      ) {
        const asyncErrHandle = ctx.getProp(ctx.global, '__vectorPluginAsyncErr');
        try {
          if (ctx.typeof(asyncErrHandle) !== 'undefined') {
            const errInfo = extractQuickJsError(ctx, asyncErrHandle);
            return {
              ok: false,
              pluginId: this.manifest.id,
              rolledBack: true,
              durationMs: Date.now() - startMs,
              logs,
              error: errInfo,
            };
          }
        } finally {
          asyncErrHandle.dispose();
        }
        const asyncValHandle = ctx.getProp(ctx.global, '__vectorPluginAsyncVal');
        try {
          returnValue = ctx.dump(asyncValHandle);
        } finally {
          asyncValHandle.dispose();
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const code: PluginErrorCode = message.includes('PERMISSION_DENIED')
        ? 'PERMISSION_DENIED'
        : 'SANDBOX_RUNTIME_ERROR';
      return {
        ok: false,
        pluginId: this.manifest.id,
        rolledBack: true,
        durationMs: Date.now() - startMs,
        logs,
        error: { code, message },
      };
    } finally {
      try {
        for (let i = uiCallbackHandles.length - 1; i >= 0; i -= 1) {
          const h = uiCallbackHandles[i]!;
          try {
            if (h.alive) h.dispose();
          } catch {
            // Best-effort handle cleanup after OOM/stack overflow
          }
        }
        for (let i = setupHandles.length - 1; i >= 0; i -= 1) {
          const h = setupHandles[i]!;
          try {
            if (h.alive) h.dispose();
          } catch {
            // Best-effort handle cleanup after OOM/stack overflow
          }
        }
        if (ctx && ctx.alive) {
          try {
            ctx.dispose();
          } catch {
            // Best-effort context disposal
          }
        }
        if (runtime && runtime.alive) {
          try {
            runtime.dispose();
            this.totalDisposed += 1;
          } catch {
            // Best-effort runtime disposal
          }
        }
      } finally {
        if (runtimeCreated) {
          this.activeRuntimes = Math.max(0, this.activeRuntimes - 1);
        }
      }
    }

    // Commit staged document mutations through DocumentStore.dispatch
    let txId: string | undefined;
    let version = initialDoc.version;
    let createdNodeIds: NodeId[] = [];
    let modifiedNodeIds: NodeId[] = [];
    let deletedNodeIds: NodeId[] = [];

    if (ops.length > 0) {
      const txResult = store.dispatch({
        txId: `plugin_${this.manifest.id}_${createNodeId()}`,
        actor: 'plugin',
        actorDetail: this.manifest.id,
        label:
          batchLabelOverride ??
          options.label ??
          `Plugin ${this.manifest.name}: ${options.command ?? 'run'}`,
        conflictPolicy: 'NODE_LEVEL',
        baseVersion: initialDoc.version,
        ops,
      });

      if (!txResult.ok) {
        return {
          ok: false,
          pluginId: this.manifest.id,
          rolledBack: true,
          durationMs: Date.now() - startMs,
          logs,
          error: {
            code: 'INVALID_OPERATION',
            message: txResult.error.message,
          },
        };
      }

      txId = txResult.txId;
      version = txResult.version;
      createdNodeIds = txResult.createdNodeIds;
      modifiedNodeIds = txResult.modifiedNodeIds;
      deletedNodeIds = txResult.deletedNodeIds;
    }

    if (selectionModified) {
      this.setSelectionFn(workingSelection);
    }

    if (storageDirty) {
      this.storage.clear();
      for (const [k, v] of workingStorage.entries()) {
        this.storage.set(k, v);
      }
    }

    if (this.onUiPostMessageFn) {
      for (const msg of outboundUiMessages) {
        this.onUiPostMessageFn(msg);
      }
    }

    return {
      ok: true,
      pluginId: this.manifest.id,
      ...(txId !== undefined ? { txId } : {}),
      version,
      createdNodeIds,
      modifiedNodeIds,
      deletedNodeIds,
      opCount: ops.length,
      durationMs: Date.now() - startMs,
      logs,
      uiMessages: outboundUiMessages,
      exports: exportResults,
      ...(returnValue !== undefined ? { result: returnValue } : {}),
    };
  }
}
