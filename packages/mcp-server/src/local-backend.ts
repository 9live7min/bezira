import {
  cloneDocument,
  createEmptyDocument,
  DocumentStore,
  TransientRenderCache,
  type DocumentState,
  type HistoryEntry,
  type NodeId,
  type SceneNode,
  type Transaction,
  type TransactionResult,
} from '@vector/core-doc';
import { createDesignSystemResolver } from '@vector/design-system';
import { attachLayoutResolver } from '@vector/layout';
import { evaluateVisualNodeGraph } from '@vector/node-graph';
import { evaluateProceduralNode } from '@vector/procedural';
import {
  fitRectInViewport,
  prewarmDocumentRenderCache,
  type CaptureRegionResult,
} from '@vector/renderer';
import { HeadlessCanvasBackend } from '@vector/renderer/headless';
import type {
  CaptureScreenshotOptions,
  DocDeltaSummary,
  DocumentSession,
  DocumentRegistrationOptions,
  McpBackend,
  OpenDocSummary,
} from './types.js';

const MAX_DELTA_LOG_PER_DOC = 500;

export interface LocalDocumentBackendOptions {
  initialDoc?: DocumentState;
  initialStore?: DocumentStore;
  initialAssets?: Record<string, Uint8Array>;
  filePath?: string;
  headlessBackend?: HeadlessCanvasBackend;
}

export class LocalDocumentBackend implements McpBackend {
  protected readonly sessions = new Map<string, DocumentSession>();
  protected readonly resolverCleanups = new Map<string, () => void>();
  protected readonly changeLogByDoc = new Map<string, DocDeltaSummary[]>();
  protected readonly changeListeners = new Set<(delta: DocDeltaSummary) => void>();
  protected readonly renderCache = new TransientRenderCache<SceneNode[]>();
  protected activeDocId: string;
  protected readonly headless: HeadlessCanvasBackend;

  constructor(options: LocalDocumentBackendOptions = {}) {
    this.headless = options.headlessBackend ?? new HeadlessCanvasBackend();
    const store =
      options.initialStore ??
      new DocumentStore(options.initialDoc ?? createEmptyDocument());
    const state = store.getState();
    const docId = state.id;

    this.attachStoreResolvers(docId, store);

    this.sessions.set(docId, {
      docId,
      store,
      selection: [],
      assets: options.initialAssets ? { ...options.initialAssets } : {},
      ...(options.filePath !== undefined ? { filePath: options.filePath } : {}),
    });
    this.activeDocId = docId;
  }

  protected attachStoreResolvers(docId: string, store: DocumentStore): void {
    const prevCleanup = this.resolverCleanups.get(docId);
    if (prevCleanup) {
      prevCleanup();
      this.resolverCleanups.delete(docId);
    }

    // DesignSystemResolver runs before LayoutResolver so component/variable updates
    // are immediately reflected in Auto Layout & Constraints calculation.
    const unregisterDesignSystem = store.registerResolver(
      createDesignSystemResolver()
    );
    const detachLayout = attachLayoutResolver(store);
    const unsubChanges = store.subscribe((event) => {
      const session = this.sessions.get(docId);
      for (const id of [...event.modifiedNodeIds, ...event.deletedNodeIds]) {
        this.renderCache.invalidateNode(id);
      }
      if (session && event.deletedNodeIds.length) {
        const deleted = new Set(event.deletedNodeIds);
        session.selection = session.selection.filter((id) => !deleted.has(id));
      }
      const delta: DocDeltaSummary = {
        docId,
        version: event.version,
        txId: event.tx.txId,
        actor: event.tx.actor,
        ...(event.tx.actorDetail ? { actorDetail: event.tx.actorDetail } : {}),
        label: event.tx.label,
        createdNodeIds: [...event.createdNodeIds],
        modifiedNodeIds: [...event.modifiedNodeIds],
        deletedNodeIds: [...event.deletedNodeIds],
        isUndoRedo: event.isUndoRedo,
        timestamp: new Date().toISOString(),
      };
      let list = this.changeLogByDoc.get(docId);
      if (!list) {
        list = [];
        this.changeLogByDoc.set(docId, list);
      }
      list.push(delta);
      if (list.length > MAX_DELTA_LOG_PER_DOC) {
        list.shift();
      }
      for (const listener of Array.from(this.changeListeners)) {
        try {
          listener(delta);
        } catch {
          // Never break store subscription on listener failure
        }
      }
    });

    this.resolverCleanups.set(docId, () => {
      unsubChanges();
      detachLayout();
      unregisterDesignSystem();
    });
  }

  addDocument(
    storeOrDoc: DocumentStore | DocumentState,
    options: DocumentRegistrationOptions = {}
  ): DocumentSession {
    const store =
      storeOrDoc instanceof DocumentStore
        ? storeOrDoc
        : new DocumentStore(storeOrDoc);
    const state = store.getState();
    this.changeLogByDoc.delete(state.id);
    this.renderCache.clear();
    this.attachStoreResolvers(state.id, store);
    const session: DocumentSession = {
      docId: state.id,
      store,
      selection: [],
      assets: options.assets ? { ...options.assets } : {},
      ...(options.filePath !== undefined ? { filePath: options.filePath } : {}),
    };
    this.sessions.set(session.docId, session);
    session.selection = this.filterSelection(state, options.selection ?? []);
    if (options.makeActive !== false) {
      this.activeDocId = session.docId;
    }
    return session;
  }

  removeDocument(docId: string): boolean {
    if (this.sessions.size <= 1 || !this.sessions.has(docId)) return false;
    this.resolverCleanups.get(docId)?.();
    this.resolverCleanups.delete(docId);
    this.changeLogByDoc.delete(docId);
    this.sessions.delete(docId);
    this.renderCache.clear();
    if (this.activeDocId === docId) this.activeDocId = this.sessions.keys().next().value!;
    return true;
  }

  getSession(docId?: string): DocumentSession {
    const targetId = docId ?? this.activeDocId;
    const session = this.sessions.get(targetId);
    if (!session) {
      throw new Error(`Document session not found: ${targetId}`);
    }
    return session;
  }

  getStore(docId?: string): DocumentStore {
    return this.getSession(docId).store;
  }

  getActiveDocId(): string {
    return this.activeDocId;
  }

  setActiveDocId(docId: string): void {
    if (!this.sessions.has(docId)) {
      throw new Error(`Document session not found: ${docId}`);
    }
    this.activeDocId = docId;
  }

  listOpenDocs(): OpenDocSummary[] {
    return Array.from(this.sessions.values()).map((s) => ({
      docId: s.docId,
      title: s.store.getState().metadata.title,
      ...(s.filePath !== undefined ? { filePath: s.filePath } : {}),
    }));
  }

  getDocumentState(docId?: string): DocumentState {
    return this.getSession(docId).store.getState();
  }

  getSelection(docId?: string): NodeId[] {
    return [...this.getSession(docId).selection];
  }

  async setSelection(nodeIds: NodeId[], docId?: string): Promise<NodeId[]> {
    const session = this.getSession(docId);
    session.selection = this.filterSelection(session.store.getState(), nodeIds);
    return [...session.selection];
  }

  private filterSelection(doc: DocumentState, nodeIds: NodeId[]): NodeId[] {
    const filtered: NodeId[] = [];
    const seen = new Set<NodeId>();
    for (const id of nodeIds) {
      if (seen.has(id)) continue;
      const node = doc.nodes[id];
      if (node && node.type !== 'DOCUMENT' && node.type !== 'PAGE') {
        seen.add(id);
        filtered.push(id);
      }
    }
    return filtered;
  }

  async dispatch(tx: Transaction, docId?: string): Promise<TransactionResult> {
    const session = this.getSession(docId);
    return session.store.dispatch(tx);
  }

  async undo(docId?: string): Promise<TransactionResult> {
    const session = this.getSession(docId);
    return session.store.undo();
  }

  async redo(docId?: string): Promise<TransactionResult> {
    const session = this.getSession(docId);
    return session.store.redo();
  }

  async undoTransaction(
    txId: string,
    options?: { force?: boolean },
    docId?: string
  ): Promise<TransactionResult> {
    const session = this.getSession(docId);
    return session.store.undoTransaction(txId, options);
  }

  getHistory(docId?: string): readonly HistoryEntry[] {
    return this.getSession(docId).store.getHistory();
  }

  subscribeChanges(listener: (delta: DocDeltaSummary) => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  getChangesSince(sinceVersion: number, docId?: string): DocDeltaSummary[] {
    const targetDocId = docId ?? this.activeDocId;
    const list = this.changeLogByDoc.get(targetDocId) ?? [];
    const fromBuffer = list.filter((d) => d.version > sinceVersion);
    if (fromBuffer.length > 0) {
      return fromBuffer;
    }
    const history = this.getHistory(targetDocId);
    return history
      .filter((h) => h.version > sinceVersion)
      .map((h) => ({
        docId: targetDocId,
        version: h.version,
        txId: h.tx.txId,
        actor: h.tx.actor,
        ...(h.tx.actorDetail ? { actorDetail: h.tx.actorDetail } : {}),
        label: h.tx.label,
        createdNodeIds: h.forwardOps
          .filter((o) => o.op === 'create_node')
          .map((o) => (o as Extract<typeof o, { op: 'create_node' }>).node.id),
        modifiedNodeIds: h.forwardOps
          .filter((o) => o.op === 'update_node' || o.op === 'move_node')
          .map((o) => (o as Extract<typeof o, { op: 'update_node' | 'move_node' }>).nodeId),
        deletedNodeIds: h.forwardOps
          .filter((o) => o.op === 'delete_node')
          .map((o) => (o as Extract<typeof o, { op: 'delete_node' }>).nodeId),
        isUndoRedo: false,
        timestamp: h.timestamp,
      }));
  }

  getAssets(docId?: string): Record<string, Uint8Array> {
    return this.getSession(docId).assets;
  }

  setAssetBytes(assetId: string, bytes: Uint8Array, docId?: string): void {
    const session = this.getSession(docId);
    session.assets[assetId] = new Uint8Array(bytes);
    for (const node of Object.values(session.store.getState().nodes)) {
      if (node.type === 'IMAGE' && node.assetId === assetId) this.renderCache.invalidateNode(node.id);
    }
  }

  getFilePath(docId?: string): string | undefined {
    return this.getSession(docId).filePath;
  }

  setFilePath(filePath: string, docId?: string): void {
    this.getSession(docId).filePath = filePath;
  }

  replaceDocumentState(
    doc: DocumentState,
    selection: NodeId[] = [],
    assets?: Record<string, Uint8Array>
  ): void {
    this.addDocument(cloneDocument(doc), { selection, assets });
  }

  async captureScreenshot(
    options: CaptureScreenshotOptions
  ): Promise<CaptureRegionResult> {
    const session = this.getSession(options.docId);
    const doc = session.store.getState();
    const pageId = options.pageId ?? doc.activePageId;

    await prewarmDocumentRenderCache(doc, this.renderCache, {
      pageId,
      evaluateProcedural: (n) => evaluateProceduralNode(n),
      evaluateNodeGraph: async (n) => {
        const res = await evaluateVisualNodeGraph(n.graph, {
          exposedParams: n.exposedParams,
          seed: n.seed,
          width: Math.max(1, n.size.width),
          height: Math.max(1, n.size.height),
          doc,
          nodeId: n.id,
        });
        return res.nodes;
      },
    });

    if (options.bounds) {
      const pageNode = doc.nodes[pageId];
      const baseW = Math.max(1, options.width ?? Math.ceil(options.bounds.width));
      const baseH = Math.max(1, options.height ?? Math.ceil(options.bounds.height));
      const reqScale = Math.max(0.1, Math.min(4, options.scale ?? 1));
      const maxDim = Math.max(64, Math.min(4096, options.previewMaxSize ?? 1024));
      const rawPixelW = baseW * reqScale;
      const rawPixelH = baseH * reqScale;
      let logicalW = baseW;
      let logicalH = baseH;
      let effectiveScale = reqScale;
      if (Math.max(rawPixelW, rawPixelH) > maxDim) {
        const ratio = maxDim / Math.max(rawPixelW, rawPixelH);
        logicalW = Math.max(1, Math.round(rawPixelW * ratio));
        logicalH = Math.max(1, Math.round(rawPixelH * ratio));
        effectiveScale = 1;
      }
      const camera = fitRectInViewport(options.bounds, logicalW, logicalH, 0);
      const defaultBg =
        pageNode && pageNode.type === 'PAGE' ? pageNode.background : undefined;

      return this.headless.captureRegion({
        doc,
        pageId,
        target: 'VIEWPORT',
        width: logicalW,
        height: logicalH,
        scale: effectiveScale,
        format: options.format ?? 'png',
        quality: options.quality,
        background: options.background ?? defaultBg,
        camera,
        fontRegistry: options.fontRegistry,
        cache: this.renderCache,
        assets: session.assets,
        selectionIds: session.selection,
      });
    }

    return this.headless.captureRegion({
      doc,
      pageId,
      target: options.target,
      nodeId: options.nodeId,
      width: options.width,
      height: options.height,
      scale: options.scale,
      format: options.format ?? 'png',
      quality: options.quality,
      background: options.background,
      fontRegistry: options.fontRegistry,
      cache: this.renderCache,
      assets: session.assets,
      selectionIds: session.selection,
    });
  }

  hasConnectedGui(): boolean {
    return false;
  }

  isLiveDaemonConnected(): boolean {
    return false;
  }

  async close(): Promise<void> {
    for (const cleanup of this.resolverCleanups.values()) {
      cleanup();
    }
    this.resolverCleanups.clear();
    this.changeListeners.clear();
    this.changeLogByDoc.clear();
    this.renderCache.clear();
    this.headless.clearAssets();
  }
}
