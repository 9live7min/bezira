import { produce } from 'immer';
import {
  cloneDocument,
  createEmptyDocument,
  createNodeId,
} from './document-factory.js';
import { SceneNodeSchema, TransactionSchema } from './schemas.js';
import { SyncBus, type SyncBusListener } from './sync-bus.js';
import type {
  AssetRecord,
  ConflictPolicy,
  DesignVariable,
  DocChangeEvent,
  DocOp,
  DocumentMetadata,
  DocumentNode,
  DocumentState,
  HistoryEntry,
  NodeId,
  PostTransactionResolver,
  SceneNode,
  SharedStyle,
  Transaction,
  TransactionError,
  TransactionResult,
  VariableCollection,
} from './types.js';

export interface DocumentStoreOptions {
  maxHistoryEntries?: number;
  syncBus?: SyncBus;
}

export interface UndoTransactionOptions {
  force?: boolean;
}

export interface DocumentCheckpoint {
  id: string;
  label: string;
  version: number;
  timestamp: string;
  snapshot: DocumentState;
}

const DEFAULT_MAX_HISTORY = 500;

class OpAbortError extends Error {
  readonly txError: TransactionError;

  constructor(txError: TransactionError) {
    super(txError.message);
    this.txError = txError;
  }
}

function collectSubtreePreOrder(
  nodes: Record<NodeId, SceneNode>,
  rootId: NodeId
): SceneNode[] {
  const result: SceneNode[] = [];
  const stack: NodeId[] = [rootId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    const node = nodes[id];
    if (!node) continue;
    result.push(node);
    for (let i = node.childIds.length - 1; i >= 0; i -= 1) {
      stack.push(node.childIds[i]);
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

function syncDocumentNodeAliases(draft: DocumentState): void {
  const docNode = draft.nodes[draft.id];
  if (docNode && docNode.type === 'DOCUMENT') {
    draft.pageIds = [...docNode.childIds];
    docNode.pageIds = [...docNode.childIds];
    docNode.version = draft.version;
    docNode.activePageId = draft.activePageId;
  }
}

export class DocumentStore {
  private doc: DocumentState;
  private readonly syncBus: SyncBus;
  private readonly maxHistoryEntries: number;
  private readonly resolvers: PostTransactionResolver[] = [];
  private readonly lastModifiedVersion = new Map<NodeId, number>();
  private readonly deletedAtVersion = new Map<NodeId, number>();
  private readonly lastResourceVersion = new Map<string, number>();
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  private readonly checkpoints = new Map<string, DocumentCheckpoint>();

  constructor(
    initialDoc?: DocumentState,
    options: DocumentStoreOptions = {}
  ) {
    this.doc = produce(
      initialDoc ? cloneDocument(initialDoc) : createEmptyDocument(),
      () => {}
    );
    this.maxHistoryEntries = Math.max(
      1,
      options.maxHistoryEntries ?? DEFAULT_MAX_HISTORY
    );
    this.syncBus = options.syncBus ?? new SyncBus();

    for (const nodeId of Object.keys(this.doc.nodes)) {
      this.lastModifiedVersion.set(nodeId, this.doc.version);
    }
  }

  getState(): DocumentState {
    return this.doc;
  }

  getVersion(): number {
    return this.doc.version;
  }

  getNode(nodeId: NodeId): SceneNode | undefined {
    return this.doc.nodes[nodeId];
  }

  getLastModifiedVersion(nodeId: NodeId): number | undefined {
    return this.lastModifiedVersion.get(nodeId);
  }

  getHistory(): readonly HistoryEntry[] {
    return this.undoStack;
  }

  getRedoStack(): readonly HistoryEntry[] {
    return this.redoStack;
  }

  getSyncBus(): SyncBus {
    return this.syncBus;
  }

  subscribe(listener: SyncBusListener): () => void {
    return this.syncBus.subscribe(listener);
  }

  registerResolver(resolver: PostTransactionResolver): () => void {
    const existingIdx = this.resolvers.findIndex((r) => r.name === resolver.name);
    if (existingIdx >= 0) {
      this.resolvers[existingIdx] = resolver;
    } else {
      this.resolvers.push(resolver);
    }
    return () => {
      this.unregisterResolver(resolver.name);
    };
  }

  unregisterResolver(name: string): void {
    const idx = this.resolvers.findIndex((r) => r.name === name);
    if (idx >= 0) {
      this.resolvers.splice(idx, 1);
    }
  }

  createCheckpoint(label: string): DocumentCheckpoint {
    const checkpoint: DocumentCheckpoint = {
      id: createNodeId(),
      label,
      version: this.doc.version,
      timestamp: new Date().toISOString(),
      snapshot: cloneDocument(this.doc),
    };
    this.checkpoints.set(checkpoint.id, checkpoint);
    return checkpoint;
  }

  listCheckpoints(): DocumentCheckpoint[] {
    return Array.from(this.checkpoints.values());
  }

  restoreCheckpoint(checkpointId: string): TransactionResult {
    const cp = this.checkpoints.get(checkpointId);
    if (!cp) {
      return {
        ok: false,
        txId: `restore_${checkpointId}`,
        error: {
          code: 'NODE_NOT_FOUND',
          message: `Checkpoint "${checkpointId}" not found.`,
        },
      };
    }

    const prevDoc = this.doc;
    const restored = cloneDocument(cp.snapshot);
    const nextVersion = prevDoc.version + 1;
    restored.version = nextVersion;
    const docNode = restored.nodes[restored.id];
    if (docNode && docNode.type === 'DOCUMENT') {
      docNode.version = nextVersion;
    }
    restored.metadata.updatedAt = new Date().toISOString();

    const createdNodeIds: NodeId[] = [];
    const modifiedNodeIds: NodeId[] = [];
    const deletedNodeIds: NodeId[] = [];

    for (const id of Object.keys(restored.nodes)) {
      if (!prevDoc.nodes[id]) {
        createdNodeIds.push(id);
      } else if (
        JSON.stringify(restored.nodes[id]) !== JSON.stringify(prevDoc.nodes[id])
      ) {
        modifiedNodeIds.push(id);
      }
      this.lastModifiedVersion.set(id, nextVersion);
      this.deletedAtVersion.delete(id);
    }
    for (const id of Object.keys(prevDoc.nodes)) {
      if (!restored.nodes[id]) {
        deletedNodeIds.push(id);
        this.deletedAtVersion.set(id, nextVersion);
        this.lastModifiedVersion.delete(id);
      }
    }

    this.doc = produce(restored, () => {});
    this.redoStack = [];

    const tx: Transaction = {
      txId: `restore_${checkpointId}_${nextVersion}`,
      actor: 'system',
      label: `Restore checkpoint: ${cp.label}`,
      conflictPolicy: 'FORCE',
      ops: [],
    };
    const event: DocChangeEvent = {
      version: nextVersion,
      tx,
      createdNodeIds,
      modifiedNodeIds,
      deletedNodeIds,
      isUndoRedo: true,
    };

    this.syncBus.emit(event);
    return {
      ok: true,
      version: nextVersion,
      txId: tx.txId,
      createdNodeIds,
      modifiedNodeIds,
      deletedNodeIds,
      event,
    };
  }

  dispatch(tx: Transaction): TransactionResult {
    const parsed = TransactionSchema.safeParse(tx);
    if (!parsed.success) {
      return {
        ok: false,
        txId: tx?.txId ?? 'invalid',
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues
            .map((i) => `${i.path.join('.')}: ${i.message}`)
            .join('; '),
        },
      };
    }

    const conflictErr = this.checkConflicts(tx);
    if (conflictErr) {
      return {
        ok: false,
        txId: tx.txId,
        error: conflictErr,
      };
    }

    return this.executeInternal(tx, {
      isUndoRedo: false,
      recordHistory: true,
      runResolvers: true,
    });
  }

  undo(): TransactionResult {
    while (
      this.undoStack.length > 0 &&
      this.undoStack[this.undoStack.length - 1].rolledBack
    ) {
      this.undoStack.pop();
    }

    const entry = this.undoStack.pop();
    if (!entry) {
      return {
        ok: false,
        txId: 'undo_empty',
        error: {
          code: 'INVALID_OPERATION',
          message: 'Nothing to undo.',
        },
      };
    }

    const undoTx: Transaction = {
      txId: `undo_${entry.tx.txId}_${this.doc.version + 1}`,
      actor: 'system',
      label: `Undo: ${entry.tx.label}`,
      conflictPolicy: 'FORCE',
      ops: entry.inverseOps,
    };

    const result = this.executeInternal(undoTx, {
      isUndoRedo: true,
      recordHistory: false,
      runResolvers: false,
      onBeforeEmit: () => {
        this.redoStack.push(entry);
      },
    });

    if (!result.ok) {
      // Restore entry on unexpected failure
      this.undoStack.push(entry);
    }
    return result;
  }

  redo(): TransactionResult {
    const entry = this.redoStack.pop();
    if (!entry) {
      return {
        ok: false,
        txId: 'redo_empty',
        error: {
          code: 'INVALID_OPERATION',
          message: 'Nothing to redo.',
        },
      };
    }

    const redoTx: Transaction = {
      txId: `redo_${entry.tx.txId}_${this.doc.version + 1}`,
      actor: 'system',
      label: `Redo: ${entry.tx.label}`,
      conflictPolicy: 'FORCE',
      ops: entry.forwardOps,
    };

    const result = this.executeInternal(redoTx, {
      isUndoRedo: true,
      recordHistory: false,
      runResolvers: false,
      onBeforeEmit: () => {
        entry.rolledBack = false;
        this.undoStack.push(entry);
      },
    });

    if (!result.ok) {
      this.redoStack.push(entry);
    }
    return result;
  }

  undoTransaction(
    txId: string,
    options: UndoTransactionOptions = {}
  ): TransactionResult {
    const idx = this.undoStack.findIndex(
      (e) => e.tx.txId === txId && !e.rolledBack
    );
    if (idx === -1) {
      return {
        ok: false,
        txId: `rollback_${txId}`,
        error: {
          code: 'NODE_NOT_FOUND',
          message: `Transaction "${txId}" not found in active history.`,
        },
      };
    }

    // If it is the top active entry, use standard undo
    let isTop = true;
    for (let i = idx + 1; i < this.undoStack.length; i += 1) {
      if (!this.undoStack[i].rolledBack) {
        isTop = false;
        break;
      }
    }
    if (isTop) {
      return this.undo();
    }

    const entry = this.undoStack[idx];
    if (!options.force) {
      const conflicts: NodeId[] = [];
      for (const nodeId of entry.affectedNodeIds) {
        const modVer = this.lastModifiedVersion.get(nodeId) ?? 0;
        const delVer = this.deletedAtVersion.get(nodeId) ?? 0;
        if (modVer > entry.version || delVer > entry.version) {
          conflicts.push(nodeId);
        }
      }
      if (conflicts.length > 0) {
        return {
          ok: false,
          txId: `rollback_${txId}`,
          error: {
            code: 'VERSION_CONFLICT',
            message: `Cannot selectively roll back transaction "${txId}": nodes modified or deleted by later transactions.`,
            conflictingNodeIds: conflicts,
            currentVersion: this.doc.version,
            baseVersion: entry.version,
          },
        };
      }
    }

    const rollbackTx: Transaction = {
      txId: `rollback_${txId}_${this.doc.version + 1}`,
      actor: 'system',
      label: `Rollback: ${entry.tx.label}`,
      conflictPolicy: 'FORCE',
      ops: entry.inverseOps,
    };

    const result = this.executeInternal(rollbackTx, {
      isUndoRedo: true,
      recordHistory: true,
      runResolvers: false,
      onBeforeEmit: () => {
        entry.rolledBack = true;
      },
    });

    return result;
  }

  private checkConflicts(tx: Transaction): TransactionError | null {
    const policy: ConflictPolicy = tx.conflictPolicy ?? 'NODE_LEVEL';
    if (policy === 'FORCE' || tx.baseVersion === undefined) {
      return null;
    }

    const baseVersion = tx.baseVersion;
    const currentVersion = this.doc.version;

    if (baseVersion > currentVersion) {
      return {
        code: 'VERSION_CONFLICT',
        message: `baseVersion (${baseVersion}) is ahead of current document version (${currentVersion}).`,
        currentVersion,
        baseVersion,
      };
    }

    if (policy === 'STRICT') {
      if (baseVersion !== currentVersion) {
        return {
          code: 'VERSION_CONFLICT',
          message: `STRICT version mismatch: expected ${currentVersion}, got baseVersion ${baseVersion}.`,
          currentVersion,
          baseVersion,
        };
      }
      return null;
    }

    // NODE_LEVEL policy
    const conflictingNodes = new Set<NodeId>();
    const resourceConflicts: string[] = [];

    for (const op of tx.ops) {
      switch (op.op) {
        case 'create_node': {
          const id = op.node.id;
          const modVer = this.lastModifiedVersion.get(id);
          const delVer = this.deletedAtVersion.get(id);
          if (
            (modVer !== undefined && modVer > baseVersion) ||
            (delVer !== undefined && delVer > baseVersion)
          ) {
            conflictingNodes.add(id);
          }
          const parentDelVer = this.deletedAtVersion.get(op.parentId);
          if (parentDelVer !== undefined && parentDelVer > baseVersion) {
            conflictingNodes.add(op.parentId);
          }
          break;
        }
        case 'update_node': {
          const modVer = this.lastModifiedVersion.get(op.nodeId);
          const delVer = this.deletedAtVersion.get(op.nodeId);
          if (
            (modVer !== undefined && modVer > baseVersion) ||
            (delVer !== undefined && delVer > baseVersion)
          ) {
            conflictingNodes.add(op.nodeId);
          }
          break;
        }
        case 'move_node': {
          const modVer = this.lastModifiedVersion.get(op.nodeId);
          const delVer = this.deletedAtVersion.get(op.nodeId);
          if (
            (modVer !== undefined && modVer > baseVersion) ||
            (delVer !== undefined && delVer > baseVersion)
          ) {
            conflictingNodes.add(op.nodeId);
          }
          const parentDelVer = this.deletedAtVersion.get(op.newParentId);
          if (parentDelVer !== undefined && parentDelVer > baseVersion) {
            conflictingNodes.add(op.newParentId);
          }
          break;
        }
        case 'delete_node': {
          const existing = this.doc.nodes[op.nodeId];
          if (existing) {
            const subtree = collectSubtreePreOrder(this.doc.nodes, op.nodeId);
            for (const subNode of subtree) {
              const modVer = this.lastModifiedVersion.get(subNode.id);
              if (modVer !== undefined && modVer > baseVersion) {
                conflictingNodes.add(subNode.id);
              }
            }
          } else {
            const delVer = this.deletedAtVersion.get(op.nodeId);
            if (delVer !== undefined && delVer > baseVersion) {
              conflictingNodes.add(op.nodeId);
            }
          }
          break;
        }
        case 'set_variable_collection':
          if (
            (this.lastResourceVersion.get(`collection:${op.collection.id}`) ?? 0) >
            baseVersion
          ) {
            resourceConflicts.push(`collection:${op.collection.id}`);
          }
          break;
        case 'delete_variable_collection':
          if (
            (this.lastResourceVersion.get(`collection:${op.collectionId}`) ?? 0) >
            baseVersion
          ) {
            resourceConflicts.push(`collection:${op.collectionId}`);
          }
          break;
        case 'set_variable':
          if (
            (this.lastResourceVersion.get(`variable:${op.variable.id}`) ?? 0) >
            baseVersion
          ) {
            resourceConflicts.push(`variable:${op.variable.id}`);
          }
          break;
        case 'delete_variable':
          if (
            (this.lastResourceVersion.get(`variable:${op.variableId}`) ?? 0) >
            baseVersion
          ) {
            resourceConflicts.push(`variable:${op.variableId}`);
          }
          break;
        case 'set_style':
          if (
            (this.lastResourceVersion.get(`style:${op.style.id}`) ?? 0) >
            baseVersion
          ) {
            resourceConflicts.push(`style:${op.style.id}`);
          }
          break;
        case 'delete_style':
          if (
            (this.lastResourceVersion.get(`style:${op.styleId}`) ?? 0) >
            baseVersion
          ) {
            resourceConflicts.push(`style:${op.styleId}`);
          }
          break;
        case 'set_asset':
          if (
            (this.lastResourceVersion.get(`asset:${op.asset.id}`) ?? 0) >
            baseVersion
          ) {
            resourceConflicts.push(`asset:${op.asset.id}`);
          }
          break;
        case 'delete_asset':
          if (
            (this.lastResourceVersion.get(`asset:${op.assetId}`) ?? 0) >
            baseVersion
          ) {
            resourceConflicts.push(`asset:${op.assetId}`);
          }
          break;
        case 'set_metadata':
          if ((this.lastResourceVersion.get('metadata') ?? 0) > baseVersion) {
            resourceConflicts.push('metadata');
          }
          break;
      }
    }

    if (conflictingNodes.size > 0 || resourceConflicts.length > 0) {
      const conflictingNodeIds = Array.from(conflictingNodes);
      return {
        code: 'VERSION_CONFLICT',
        message: `NODE_LEVEL conflict detected at baseVersion ${baseVersion} (current ${currentVersion}).`,
        conflictingNodeIds,
        currentVersion,
        baseVersion,
      };
    }

    return null;
  }

  private executeInternal(
    tx: Transaction,
    opts: {
      isUndoRedo: boolean;
      recordHistory: boolean;
      runResolvers: boolean;
      onBeforeEmit?: () => void;
    }
  ): TransactionResult {
    const createdSet = new Set<NodeId>();
    const modifiedSet = new Set<NodeId>();
    const deletedSet = new Set<NodeId>();
    const touchedResources = new Set<string>();
    const inverseOpGroups: DocOp[][] = [];
    const forwardOps: DocOp[] = cloneDocument(tx.ops);

    let nextDoc: DocumentState;
    const nextVersion = this.doc.version + 1;

    try {
      nextDoc = produce(this.doc, (draft) => {
        for (const op of tx.ops) {
          const invGroup = this.applyOp(
            draft,
            op,
            createdSet,
            modifiedSet,
            deletedSet,
            touchedResources
          );
          inverseOpGroups.push(invGroup);
        }

        // Clean tracking sets: if a node was created and deleted in same tx
        for (const id of Array.from(createdSet)) {
          if (deletedSet.has(id)) {
            createdSet.delete(id);
            deletedSet.delete(id);
          } else {
            modifiedSet.delete(id);
          }
        }
        for (const id of Array.from(deletedSet)) {
          modifiedSet.delete(id);
        }

        if (!opts.isUndoRedo && !tx.ops.some((o) => o.op === 'set_metadata')) {
          draft.metadata.updatedAt = new Date().toISOString();
        }

        draft.version = nextVersion;
        syncDocumentNodeAliases(draft);
      });

      if (opts.runResolvers && this.resolvers.length > 0) {
        for (const resolver of this.resolvers) {
          const prevResolverDoc = nextDoc;
          const resolverEvent: DocChangeEvent = {
            version: nextVersion,
            tx,
            createdNodeIds: Array.from(createdSet),
            modifiedNodeIds: Array.from(modifiedSet),
            deletedNodeIds: Array.from(deletedSet),
            isUndoRedo: opts.isUndoRedo,
          };

          let returnedOps: DocOp[] | void = undefined;
          const afterResolverDoc = produce(prevResolverDoc, (draft) => {
            returnedOps = resolver.resolve(draft, resolverEvent);
            if (Array.isArray(returnedOps) && returnedOps.length > 0) {
              for (const rOp of returnedOps) {
                const invGroup = this.applyOp(
                  draft,
                  rOp,
                  createdSet,
                  modifiedSet,
                  deletedSet,
                  touchedResources
                );
                forwardOps.push(cloneDocument(rOp));
                inverseOpGroups.push(invGroup);
              }
            }
            syncDocumentNodeAliases(draft);
          });

          if (!Array.isArray(returnedOps) && afterResolverDoc !== prevResolverDoc) {
            this.synthesizeInPlaceResolverOps(
              prevResolverDoc,
              afterResolverDoc,
              forwardOps,
              inverseOpGroups,
              createdSet,
              modifiedSet,
              deletedSet,
              touchedResources
            );
          }

          nextDoc = afterResolverDoc;
        }

        // Re-clean tracking sets after resolver pass
        for (const id of Array.from(createdSet)) {
          if (deletedSet.has(id)) {
            createdSet.delete(id);
            deletedSet.delete(id);
          } else {
            modifiedSet.delete(id);
          }
        }
        for (const id of Array.from(deletedSet)) {
          modifiedSet.delete(id);
        }
      }
    } catch (err) {
      if (err instanceof OpAbortError) {
        return {
          ok: false,
          txId: tx.txId,
          error: err.txError,
        };
      }
      return {
        ok: false,
        txId: tx.txId,
        error: {
          code: 'INVALID_OPERATION',
          message: err instanceof Error ? err.message : String(err),
        },
      };
    }

    const inverseOps: DocOp[] = [];
    for (let i = inverseOpGroups.length - 1; i >= 0; i -= 1) {
      inverseOps.push(...inverseOpGroups[i]);
    }

    const createdNodeIds = Array.from(createdSet);
    const modifiedNodeIds = Array.from(modifiedSet);
    const deletedNodeIds = Array.from(deletedSet);

    // Commit state & tracking maps
    this.doc = nextDoc;

    for (const id of createdNodeIds) {
      this.lastModifiedVersion.set(id, nextVersion);
      this.deletedAtVersion.delete(id);
    }
    for (const id of modifiedNodeIds) {
      this.lastModifiedVersion.set(id, nextVersion);
    }
    for (const id of deletedNodeIds) {
      this.lastModifiedVersion.delete(id);
      this.deletedAtVersion.set(id, nextVersion);
    }
    for (const resKey of touchedResources) {
      this.lastResourceVersion.set(resKey, nextVersion);
    }

    const event: DocChangeEvent = {
      version: nextVersion,
      tx,
      createdNodeIds,
      modifiedNodeIds,
      deletedNodeIds,
      isUndoRedo: opts.isUndoRedo,
    };

    if (opts.recordHistory) {
      const affectedNodeIds = Array.from(
        new Set([...createdNodeIds, ...modifiedNodeIds, ...deletedNodeIds])
      );
      this.undoStack.push({
        tx: cloneDocument(tx),
        version: nextVersion,
        timestamp: new Date().toISOString(),
        forwardOps,
        inverseOps,
        affectedNodeIds,
      });
      if (this.undoStack.length > this.maxHistoryEntries) {
        this.undoStack.shift();
      }
      if (!opts.isUndoRedo) {
        this.redoStack = [];
      }
    }

    opts.onBeforeEmit?.();
    this.syncBus.emit(event);

    return {
      ok: true,
      version: nextVersion,
      txId: tx.txId,
      createdNodeIds,
      modifiedNodeIds,
      deletedNodeIds,
      event,
    };
  }

  private applyOp(
    draft: DocumentState,
    op: DocOp,
    createdSet: Set<NodeId>,
    modifiedSet: Set<NodeId>,
    deletedSet: Set<NodeId>,
    touchedResources: Set<string>
  ): DocOp[] {
    switch (op.op) {
      case 'create_node': {
        const parent = draft.nodes[op.parentId];
        if (!parent) {
          throw new OpAbortError({
            code: 'PARENT_NOT_FOUND',
            message: `Parent node "${op.parentId}" does not exist.`,
          });
        }
        if (draft.nodes[op.node.id]) {
          throw new OpAbortError({
            code: 'DUPLICATE_NODE_ID',
            message: `Node ID "${op.node.id}" already exists.`,
          });
        }
        if (op.node.type === 'DOCUMENT') {
          throw new OpAbortError({
            code: 'INVALID_OPERATION',
            message: 'Cannot create another DOCUMENT node.',
          });
        }
        if (parent.type === 'DOCUMENT' && op.node.type !== 'PAGE') {
          throw new OpAbortError({
            code: 'INVALID_OPERATION',
            message: 'Only PAGE nodes may be direct children of DOCUMENT.',
          });
        }

        const newNode = cloneDocument(op.node);
        newNode.parentId = op.parentId;

        const insertIdx =
          op.index === undefined
            ? parent.childIds.length
            : Math.max(0, Math.min(op.index, parent.childIds.length));

        parent.childIds.splice(insertIdx, 0, newNode.id);
        draft.nodes[newNode.id] = newNode;

        if (newNode.type === 'PAGE') {
          syncDocumentNodeAliases(draft);
        }
        if (
          (newNode.type === 'COMPONENT' || newNode.type === 'COMPONENT_SET') &&
          !draft.componentIds.includes(newNode.id)
        ) {
          draft.componentIds.push(newNode.id);
        }

        createdSet.add(newNode.id);
        return [{ op: 'delete_node', nodeId: newNode.id }];
      }

      case 'delete_node': {
        const target = draft.nodes[op.nodeId];
        if (!target) {
          throw new OpAbortError({
            code: 'NODE_NOT_FOUND',
            message: `Node "${op.nodeId}" not found.`,
          });
        }
        if (target.id === draft.id || target.type === 'DOCUMENT') {
          throw new OpAbortError({
            code: 'INVALID_OPERATION',
            message: 'Cannot delete root DOCUMENT node.',
          });
        }
        if (target.type === 'PAGE' && draft.pageIds.length <= 1) {
          throw new OpAbortError({
            code: 'INVALID_OPERATION',
            message: 'Cannot delete the only remaining PAGE.',
          });
        }

        const parentId = target.parentId;
        const parent = parentId ? draft.nodes[parentId] : undefined;
        const indexInParent = parent
          ? Math.max(0, parent.childIds.indexOf(target.id))
          : 0;

        const subtree = collectSubtreePreOrder(draft.nodes, target.id);
        const inverseCreateOps: DocOp[] = [];

        for (let i = 0; i < subtree.length; i += 1) {
          const sub = subtree[i];
          const clonedLeaf = cloneDocument(sub);
          clonedLeaf.childIds = [];

          const restoreParentId = i === 0 ? parentId : sub.parentId;
          if (restoreParentId) {
            let restoreIndex = 0;
            if (i === 0) {
              restoreIndex = indexInParent;
            } else {
              const subParent = draft.nodes[restoreParentId];
              restoreIndex = subParent
                ? Math.max(0, subParent.childIds.indexOf(sub.id))
                : 0;
            }
            inverseCreateOps.push({
              op: 'create_node',
              parentId: restoreParentId,
              index: restoreIndex,
              node: clonedLeaf,
            });
          }
        }

        const prevActivePageId = draft.activePageId;

        if (parent) {
          const idx = parent.childIds.indexOf(target.id);
          if (idx >= 0) {
            parent.childIds.splice(idx, 1);
          }
        }

        for (const sub of subtree) {
          delete draft.nodes[sub.id];
          deletedSet.add(sub.id);
          const compIdx = draft.componentIds.indexOf(sub.id);
          if (compIdx >= 0) {
            draft.componentIds.splice(compIdx, 1);
          }
        }

        if (target.type === 'PAGE') {
          syncDocumentNodeAliases(draft);
          if (draft.activePageId === target.id && draft.pageIds.length > 0) {
            draft.activePageId = draft.pageIds[0];
            syncDocumentNodeAliases(draft);
            inverseCreateOps.push({
              op: 'update_node',
              nodeId: draft.id,
              patch: { activePageId: prevActivePageId },
            });
          }
        }

        return inverseCreateOps;
      }

      case 'update_node': {
        const node = draft.nodes[op.nodeId];
        if (!node) {
          throw new OpAbortError({
            code: 'NODE_NOT_FOUND',
            message: `Node "${op.nodeId}" not found.`,
          });
        }

        const patch = op.patch;
        if (
          'id' in patch &&
          patch.id !== undefined &&
          patch.id !== node.id
        ) {
          throw new OpAbortError({
            code: 'INVALID_OPERATION',
            message: 'Cannot mutate node id via update_node.',
          });
        }
        if (
          'type' in patch &&
          patch.type !== undefined &&
          patch.type !== node.type
        ) {
          throw new OpAbortError({
            code: 'INVALID_OPERATION',
            message: 'Cannot mutate node type via update_node.',
          });
        }
        if ('parentId' in patch || 'childIds' in patch) {
          throw new OpAbortError({
            code: 'INVALID_OPERATION',
            message:
              'Use move_node/create_node/delete_node instead of patching parentId/childIds directly.',
          });
        }

        const nodeRecord = node as unknown as Record<string, unknown>;
        const prevPatch: Record<string, unknown> = {};

        for (const [key, val] of Object.entries(patch)) {
          prevPatch[key] =
            nodeRecord[key] === undefined
              ? undefined
              : cloneDocument(nodeRecord[key]);
          if (val === undefined) {
            delete nodeRecord[key];
          } else {
            nodeRecord[key] = cloneDocument(val);
          }
        }

        if (node.type === 'DOCUMENT') {
          const docNode = node as DocumentNode;
          if ('activePageId' in patch && typeof docNode.activePageId === 'string') {
            if (!draft.nodes[docNode.activePageId]) {
              throw new OpAbortError({
                code: 'NODE_NOT_FOUND',
                message: `activePageId "${docNode.activePageId}" not found.`,
              });
            }
            draft.activePageId = docNode.activePageId;
          }
          syncDocumentNodeAliases(draft);
        }

        const validation = SceneNodeSchema.safeParse(node);
        if (!validation.success) {
          throw new OpAbortError({
            code: 'VALIDATION_ERROR',
            message: `Invalid node after update_node on "${op.nodeId}": ${validation.error.issues
              .map((i) => `${i.path.join('.')}: ${i.message}`)
              .join('; ')}`,
          });
        }

        modifiedSet.add(op.nodeId);
        return [{ op: 'update_node', nodeId: op.nodeId, patch: prevPatch }];
      }

      case 'move_node': {
        const node = draft.nodes[op.nodeId];
        if (!node) {
          throw new OpAbortError({
            code: 'NODE_NOT_FOUND',
            message: `Node "${op.nodeId}" not found.`,
          });
        }
        if (node.type === 'DOCUMENT') {
          throw new OpAbortError({
            code: 'INVALID_OPERATION',
            message: 'Cannot move DOCUMENT root node.',
          });
        }
        const newParent = draft.nodes[op.newParentId];
        if (!newParent) {
          throw new OpAbortError({
            code: 'PARENT_NOT_FOUND',
            message: `Target parent "${op.newParentId}" not found.`,
          });
        }
        if (newParent.type === 'DOCUMENT' && node.type !== 'PAGE') {
          throw new OpAbortError({
            code: 'INVALID_OPERATION',
            message: 'Only PAGE nodes may be placed directly under DOCUMENT.',
          });
        }
        if (isDescendant(draft.nodes, op.newParentId, op.nodeId)) {
          throw new OpAbortError({
            code: 'INVALID_OPERATION',
            message: 'Cannot move a node into itself or its descendant.',
          });
        }

        const oldParentId = node.parentId;
        if (!oldParentId || !draft.nodes[oldParentId]) {
          throw new OpAbortError({
            code: 'PARENT_NOT_FOUND',
            message: `Current parent of "${op.nodeId}" not found.`,
          });
        }
        const oldParent = draft.nodes[oldParentId];
        const oldIndex = Math.max(0, oldParent.childIds.indexOf(node.id));

        const removeIdx = oldParent.childIds.indexOf(node.id);
        if (removeIdx >= 0) {
          oldParent.childIds.splice(removeIdx, 1);
        }

        const insertIdx = Math.max(
          0,
          Math.min(op.index, newParent.childIds.length)
        );
        newParent.childIds.splice(insertIdx, 0, node.id);
        node.parentId = op.newParentId;

        if (node.type === 'PAGE') {
          syncDocumentNodeAliases(draft);
        }

        modifiedSet.add(op.nodeId);
        return [
          {
            op: 'move_node',
            nodeId: op.nodeId,
            newParentId: oldParentId,
            index: oldIndex,
          },
        ];
      }

      case 'set_variable_collection': {
        const prev: VariableCollection | undefined =
          draft.variableCollections[op.collection.id];
        draft.variableCollections[op.collection.id] = cloneDocument(
          op.collection
        );
        touchedResources.add(`collection:${op.collection.id}`);
        if (prev) {
          return [
            {
              op: 'set_variable_collection',
              collection: cloneDocument(prev),
            },
          ];
        }
        return [
          {
            op: 'delete_variable_collection',
            collectionId: op.collection.id,
          },
        ];
      }

      case 'delete_variable_collection': {
        const prev = draft.variableCollections[op.collectionId];
        if (!prev) {
          throw new OpAbortError({
            code: 'NODE_NOT_FOUND',
            message: `Variable collection "${op.collectionId}" not found.`,
          });
        }
        delete draft.variableCollections[op.collectionId];
        touchedResources.add(`collection:${op.collectionId}`);
        return [
          {
            op: 'set_variable_collection',
            collection: cloneDocument(prev),
          },
        ];
      }

      case 'set_variable': {
        const prev: DesignVariable | undefined = draft.variables[op.variable.id];
        draft.variables[op.variable.id] = cloneDocument(op.variable);
        touchedResources.add(`variable:${op.variable.id}`);
        if (prev) {
          return [{ op: 'set_variable', variable: cloneDocument(prev) }];
        }
        return [{ op: 'delete_variable', variableId: op.variable.id }];
      }

      case 'delete_variable': {
        const prev = draft.variables[op.variableId];
        if (!prev) {
          throw new OpAbortError({
            code: 'NODE_NOT_FOUND',
            message: `Variable "${op.variableId}" not found.`,
          });
        }
        delete draft.variables[op.variableId];
        touchedResources.add(`variable:${op.variableId}`);
        return [{ op: 'set_variable', variable: cloneDocument(prev) }];
      }

      case 'set_style': {
        const prev: SharedStyle | undefined = draft.styles[op.style.id];
        draft.styles[op.style.id] = cloneDocument(op.style);
        touchedResources.add(`style:${op.style.id}`);
        if (prev) {
          return [{ op: 'set_style', style: cloneDocument(prev) }];
        }
        return [{ op: 'delete_style', styleId: op.style.id }];
      }

      case 'delete_style': {
        const prev = draft.styles[op.styleId];
        if (!prev) {
          throw new OpAbortError({
            code: 'NODE_NOT_FOUND',
            message: `Style "${op.styleId}" not found.`,
          });
        }
        delete draft.styles[op.styleId];
        touchedResources.add(`style:${op.styleId}`);
        return [{ op: 'set_style', style: cloneDocument(prev) }];
      }

      case 'set_asset': {
        const prev: AssetRecord | undefined = draft.assets[op.asset.id];
        draft.assets[op.asset.id] = cloneDocument(op.asset);
        touchedResources.add(`asset:${op.asset.id}`);
        if (prev) {
          return [{ op: 'set_asset', asset: cloneDocument(prev) }];
        }
        return [{ op: 'delete_asset', assetId: op.asset.id }];
      }

      case 'delete_asset': {
        const prev = draft.assets[op.assetId];
        if (!prev) {
          throw new OpAbortError({
            code: 'NODE_NOT_FOUND',
            message: `Asset "${op.assetId}" not found.`,
          });
        }
        delete draft.assets[op.assetId];
        touchedResources.add(`asset:${op.assetId}`);
        return [{ op: 'set_asset', asset: cloneDocument(prev) }];
      }

      case 'set_metadata': {
        const prevMeta = draft.metadata as unknown as Record<string, unknown>;
        const metaRecord = draft.metadata as unknown as Record<string, unknown>;
        const prevPatch: Partial<DocumentMetadata> = {};

        for (const [key, val] of Object.entries(op.patch)) {
          (prevPatch as Record<string, unknown>)[key] =
            prevMeta[key] === undefined ? undefined : cloneDocument(prevMeta[key]);
          if (
            Object.prototype.hasOwnProperty.call(op.patch, key) &&
            val === undefined
          ) {
            delete metaRecord[key];
          } else if (val !== undefined) {
            metaRecord[key] = cloneDocument(val);
          }
        }
        if (op.patch.title !== undefined) {
          const docNode = draft.nodes[draft.id];
          if (docNode) {
            docNode.name = op.patch.title;
          }
        }
        touchedResources.add('metadata');
        return [{ op: 'set_metadata', patch: prevPatch }];
      }
    }
  }

  private synthesizeInPlaceResolverOps(
    prevDoc: DocumentState,
    nextDoc: DocumentState,
    forwardOps: DocOp[],
    inverseOpGroups: DocOp[][],
    createdSet: Set<NodeId>,
    modifiedSet: Set<NodeId>,
    deletedSet: Set<NodeId>,
    touchedResources: Set<string>
  ): void {
    // 1. Deleted nodes
    const deletedIds = new Set<NodeId>();
    for (const id of Object.keys(prevDoc.nodes)) {
      if (!(id in nextDoc.nodes)) {
        deletedIds.add(id);
      }
    }

    const deletedRoots: NodeId[] = [];
    for (const id of deletedIds) {
      const prevNode = prevDoc.nodes[id];
      const pId = prevNode?.parentId;
      if (!pId || !deletedIds.has(pId)) {
        deletedRoots.push(id);
      }
    }

    for (const rootId of deletedRoots) {
      const target = prevDoc.nodes[rootId];
      if (!target) continue;
      const parentId = target.parentId;
      const parent = parentId ? prevDoc.nodes[parentId] : undefined;
      const indexInParent = parent
        ? Math.max(0, parent.childIds.indexOf(rootId))
        : 0;
      const subtree = collectSubtreePreOrder(prevDoc.nodes, rootId);
      const invCreateOps: DocOp[] = [];

      for (let i = 0; i < subtree.length; i += 1) {
        const sub = subtree[i];
        const clonedLeaf = cloneDocument(sub);
        clonedLeaf.childIds = [];
        const restoreParentId = i === 0 ? parentId : sub.parentId;
        if (restoreParentId) {
          let restoreIndex = 0;
          if (i === 0) {
            restoreIndex = indexInParent;
          } else {
            const subParent = prevDoc.nodes[restoreParentId];
            restoreIndex = subParent
              ? Math.max(0, subParent.childIds.indexOf(sub.id))
              : 0;
          }
          invCreateOps.push({
            op: 'create_node',
            parentId: restoreParentId,
            index: restoreIndex,
            node: clonedLeaf,
          });
        }
        deletedSet.add(sub.id);
      }

      forwardOps.push({ op: 'delete_node', nodeId: rootId });
      inverseOpGroups.push(invCreateOps);
    }

    // 2. Created nodes (top-down parent before child, preserving sibling order)
    const createdIds = new Set<NodeId>();
    for (const id of Object.keys(nextDoc.nodes)) {
      if (!(id in prevDoc.nodes)) {
        createdIds.add(id);
      }
    }

    if (createdIds.size > 0) {
      const orderedCreated: NodeId[] = [];
      const visitedCreated = new Set<NodeId>();

      const visitCreatedSubtree = (id: NodeId) => {
        if (visitedCreated.has(id) || !createdIds.has(id)) return;
        visitedCreated.add(id);
        orderedCreated.push(id);
        const n = nextDoc.nodes[id];
        if (!n) return;
        for (const childId of n.childIds) {
          visitCreatedSubtree(childId);
        }
      };

      // Start from created nodes whose parent already existed in prevDoc
      for (const id of createdIds) {
        const n = nextDoc.nodes[id];
        const pId = n?.parentId;
        if (pId && pId in prevDoc.nodes) {
          const nextParent = nextDoc.nodes[pId];
          if (nextParent) {
            for (const siblingId of nextParent.childIds) {
              if (createdIds.has(siblingId)) {
                visitCreatedSubtree(siblingId);
              }
            }
          }
        }
      }
      // Fallback for any remaining created nodes
      for (const id of createdIds) {
        visitCreatedSubtree(id);
      }

      for (const id of orderedCreated) {
        const node = nextDoc.nodes[id];
        if (!node || !node.parentId) continue;
        const parent = nextDoc.nodes[node.parentId];
        const index = parent ? Math.max(0, parent.childIds.indexOf(id)) : 0;
        const leafNode = cloneDocument(node);
        leafNode.childIds = [];

        forwardOps.push({
          op: 'create_node',
          parentId: node.parentId,
          index,
          node: leafNode,
        });
        inverseOpGroups.push([{ op: 'delete_node', nodeId: id }]);
        createdSet.add(id);
      }
    }

    // 3. Moved nodes (parentId changed or child order changed)
    for (const id of Object.keys(nextDoc.nodes)) {
      if (createdIds.has(id)) continue;
      const prevNode = prevDoc.nodes[id];
      const nextNode = nextDoc.nodes[id];
      if (!prevNode || !nextNode) continue;

      if (prevNode.parentId !== nextNode.parentId && nextNode.parentId) {
        const oldParentId = prevNode.parentId;
        const oldParent = oldParentId ? prevDoc.nodes[oldParentId] : undefined;
        const oldIndex = oldParent
          ? Math.max(0, oldParent.childIds.indexOf(id))
          : 0;
        const newParent = nextDoc.nodes[nextNode.parentId];
        const newIndex = newParent
          ? Math.max(0, newParent.childIds.indexOf(id))
          : 0;

        if (oldParentId) {
          forwardOps.push({
            op: 'move_node',
            nodeId: id,
            newParentId: nextNode.parentId,
            index: newIndex,
          });
          inverseOpGroups.push([
            {
              op: 'move_node',
              nodeId: id,
              newParentId: oldParentId,
              index: oldIndex,
            },
          ]);
          modifiedSet.add(id);
        }
      }
    }

    // 4. Updated fields on surviving nodes (never emit parentId/childIds in update_node)
    const SKIP_KEYS = new Set(['id', 'type', 'parentId', 'childIds']);
    for (const id of Object.keys(nextDoc.nodes)) {
      if (createdIds.has(id)) continue;
      const prevNode = prevDoc.nodes[id];
      const nextNode = nextDoc.nodes[id];
      if (!prevNode || !nextNode || prevNode === nextNode) continue;

      const prevObj = prevNode as unknown as Record<string, unknown>;
      const nextObj = nextNode as unknown as Record<string, unknown>;
      const forwardPatch: Record<string, unknown> = {};
      const revertPatch: Record<string, unknown> = {};
      let changed = false;

      for (const key of Object.keys(nextObj)) {
        if (SKIP_KEYS.has(key)) continue;
        if (
          prevNode.type === 'DOCUMENT' &&
          (key === 'version' || key === 'pageIds')
        ) {
          continue;
        }
        if (JSON.stringify(nextObj[key]) !== JSON.stringify(prevObj[key])) {
          forwardPatch[key] =
            nextObj[key] === undefined
              ? undefined
              : cloneDocument(nextObj[key]);
          revertPatch[key] =
            prevObj[key] === undefined
              ? undefined
              : cloneDocument(prevObj[key]);
          changed = true;
        }
      }

      for (const key of Object.keys(prevObj)) {
        if (SKIP_KEYS.has(key)) continue;
        if (
          prevNode.type === 'DOCUMENT' &&
          (key === 'version' || key === 'pageIds')
        ) {
          continue;
        }
        if (!(key in nextObj)) {
          forwardPatch[key] = undefined;
          revertPatch[key] = cloneDocument(prevObj[key]);
          changed = true;
        }
      }

      if (changed) {
        forwardOps.push({
          op: 'update_node',
          nodeId: id,
          patch: forwardPatch,
        });
        inverseOpGroups.push([
          {
            op: 'update_node',
            nodeId: id,
            patch: revertPatch,
          },
        ]);
        if (!createdSet.has(id)) {
          modifiedSet.add(id);
        }
      }
    }

    // 5. Resource maps (styles, variables, collections, assets, metadata)
    if (nextDoc.variableCollections !== prevDoc.variableCollections) {
      for (const id of Object.keys(nextDoc.variableCollections)) {
        const prev = prevDoc.variableCollections[id];
        const next = nextDoc.variableCollections[id];
        if (!prev || JSON.stringify(prev) !== JSON.stringify(next)) {
          forwardOps.push({
            op: 'set_variable_collection',
            collection: cloneDocument(next),
          });
          inverseOpGroups.push([
            prev
              ? { op: 'set_variable_collection', collection: cloneDocument(prev) }
              : { op: 'delete_variable_collection', collectionId: id },
          ]);
          touchedResources.add(`collection:${id}`);
        }
      }
      for (const id of Object.keys(prevDoc.variableCollections)) {
        if (!(id in nextDoc.variableCollections)) {
          forwardOps.push({
            op: 'delete_variable_collection',
            collectionId: id,
          });
          inverseOpGroups.push([
            {
              op: 'set_variable_collection',
              collection: cloneDocument(prevDoc.variableCollections[id]),
            },
          ]);
          touchedResources.add(`collection:${id}`);
        }
      }
    }

    if (nextDoc.variables !== prevDoc.variables) {
      for (const id of Object.keys(nextDoc.variables)) {
        const prev = prevDoc.variables[id];
        const next = nextDoc.variables[id];
        if (!prev || JSON.stringify(prev) !== JSON.stringify(next)) {
          forwardOps.push({ op: 'set_variable', variable: cloneDocument(next) });
          inverseOpGroups.push([
            prev
              ? { op: 'set_variable', variable: cloneDocument(prev) }
              : { op: 'delete_variable', variableId: id },
          ]);
          touchedResources.add(`variable:${id}`);
        }
      }
      for (const id of Object.keys(prevDoc.variables)) {
        if (!(id in nextDoc.variables)) {
          forwardOps.push({ op: 'delete_variable', variableId: id });
          inverseOpGroups.push([
            {
              op: 'set_variable',
              variable: cloneDocument(prevDoc.variables[id]),
            },
          ]);
          touchedResources.add(`variable:${id}`);
        }
      }
    }

    if (nextDoc.styles !== prevDoc.styles) {
      for (const id of Object.keys(nextDoc.styles)) {
        const prev = prevDoc.styles[id];
        const next = nextDoc.styles[id];
        if (!prev || JSON.stringify(prev) !== JSON.stringify(next)) {
          forwardOps.push({ op: 'set_style', style: cloneDocument(next) });
          inverseOpGroups.push([
            prev
              ? { op: 'set_style', style: cloneDocument(prev) }
              : { op: 'delete_style', styleId: id },
          ]);
          touchedResources.add(`style:${id}`);
        }
      }
      for (const id of Object.keys(prevDoc.styles)) {
        if (!(id in nextDoc.styles)) {
          forwardOps.push({ op: 'delete_style', styleId: id });
          inverseOpGroups.push([
            { op: 'set_style', style: cloneDocument(prevDoc.styles[id]) },
          ]);
          touchedResources.add(`style:${id}`);
        }
      }
    }

    if (nextDoc.assets !== prevDoc.assets) {
      for (const id of Object.keys(nextDoc.assets)) {
        const prev = prevDoc.assets[id];
        const next = nextDoc.assets[id];
        if (!prev || JSON.stringify(prev) !== JSON.stringify(next)) {
          forwardOps.push({ op: 'set_asset', asset: cloneDocument(next) });
          inverseOpGroups.push([
            prev
              ? { op: 'set_asset', asset: cloneDocument(prev) }
              : { op: 'delete_asset', assetId: id },
          ]);
          touchedResources.add(`asset:${id}`);
        }
      }
      for (const id of Object.keys(prevDoc.assets)) {
        if (!(id in nextDoc.assets)) {
          forwardOps.push({ op: 'delete_asset', assetId: id });
          inverseOpGroups.push([
            { op: 'set_asset', asset: cloneDocument(prevDoc.assets[id]) },
          ]);
          touchedResources.add(`asset:${id}`);
        }
      }
    }
  }
}
