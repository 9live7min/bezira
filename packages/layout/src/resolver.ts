import type {
  DocChangeEvent,
  DocOp,
  DocumentState,
  DocumentStore,
  Matrix2D,
  NodeId,
  PostTransactionResolver,
  SceneNode,
} from '@vector/core-doc';
import { defaultFontRegistry, type FontRegistry } from '@vector/typography';
import {
  computeAutoLayoutForFrame,
  getActiveAutoLayout,
  type LayoutDocument,
} from './auto-layout.js';
import { applyConstraintsOnResize, type Size } from './constraints.js';

const EPSILON = 1e-6;
const MAX_TRACKED_DOCS = 32;

function matricesEqual(a: Matrix2D, b: Matrix2D): boolean {
  return (
    Math.abs(a[0] - b[0]) <= EPSILON &&
    Math.abs(a[1] - b[1]) <= EPSILON &&
    Math.abs(a[2] - b[2]) <= EPSILON &&
    Math.abs(a[3] - b[3]) <= EPSILON &&
    Math.abs(a[4] - b[4]) <= EPSILON &&
    Math.abs(a[5] - b[5]) <= EPSILON
  );
}

function sizesEqual(a: Size, b: Size): boolean {
  return (
    Math.abs(a.width - b.width) <= EPSILON &&
    Math.abs(a.height - b.height) <= EPSILON
  );
}

function isContainerNode(node: SceneNode | undefined): boolean {
  if (!node) return false;
  return (
    node.type === 'FRAME' ||
    node.type === 'COMPONENT' ||
    node.type === 'COMPONENT_SET'
  );
}

function getNodeDepth(doc: LayoutDocument, nodeId: NodeId): number {
  let depth = 0;
  let curr: NodeId | null = doc.nodes[nodeId]?.parentId ?? null;
  const visited = new Set<NodeId>();
  while (curr !== null) {
    if (visited.has(curr)) break;
    visited.add(curr);
    depth += 1;
    curr = doc.nodes[curr]?.parentId ?? null;
  }
  return depth;
}

interface DocLayoutSnapshot {
  initialized: boolean;
  lastVersion: number;
  knownSizes: Map<NodeId, Size>;
  knownParents: Map<NodeId, NodeId | null>;
}

function initSnapshotFromDoc(
  snapshot: DocLayoutSnapshot,
  doc: LayoutDocument,
  version: number
): void {
  snapshot.knownSizes.clear();
  snapshot.knownParents.clear();
  for (const node of Object.values(doc.nodes)) {
    snapshot.knownSizes.set(node.id, { ...node.size });
    snapshot.knownParents.set(node.id, node.parentId);
  }
  snapshot.lastVersion = version;
  snapshot.initialized = true;
}

export interface ComputeLayoutOpsOptions {
  fontRegistry?: FontRegistry;
  previousSizes?: ReadonlyMap<NodeId, Size>;
  previousParents?: ReadonlyMap<NodeId, NodeId | null>;
}

/**
 * Computes `DocOp[]` (`update_node` patches for `transform` and `size`) needed
 * to reconcile Auto Layout frames and Constraints after a transaction's ops.
 */
export function computeLayoutResolverOps(
  doc: LayoutDocument,
  event: DocChangeEvent,
  options: ComputeLayoutOpsOptions = {}
): DocOp[] {
  const fontRegistry = options.fontRegistry ?? defaultFontRegistry;
  const previousSizes = options.previousSizes;
  const previousParents = options.previousParents;

  const workingNodes: Record<NodeId, SceneNode> = { ...doc.nodes };
  const workingDoc: LayoutDocument = { nodes: workingNodes };

  const patchedState = new Map<NodeId, { transform: Matrix2D; size: Size }>();

  const applyWorkingPatch = (
    nodeId: NodeId,
    transform: Matrix2D,
    size: Size
  ): void => {
    const orig = doc.nodes[nodeId];
    const current = workingNodes[nodeId];
    if (!orig || !current) return;

    const cleanTransform: Matrix2D = [...transform] as Matrix2D;
    const cleanSize: Size = {
      width: Math.max(0, size.width),
      height: Math.max(0, size.height),
    };

    if (
      matricesEqual(current.transform, cleanTransform) &&
      sizesEqual(current.size, cleanSize)
    ) {
      return;
    }

    workingNodes[nodeId] = {
      ...current,
      transform: cleanTransform,
      size: cleanSize,
    };

    if (
      matricesEqual(orig.transform, cleanTransform) &&
      sizesEqual(orig.size, cleanSize)
    ) {
      patchedState.delete(nodeId);
    } else {
      patchedState.set(nodeId, {
        transform: cleanTransform,
        size: cleanSize,
      });
    }
  };

  const autoLayoutCandidates = new Set<NodeId>();
  let scanAllAutoLayout = false;

  const addAutoLayoutAncestors = (startId: NodeId | null): void => {
    let curr = startId;
    const visited = new Set<NodeId>();
    while (curr !== null) {
      if (visited.has(curr)) break;
      visited.add(curr);
      const node = workingNodes[curr];
      if (!node) break;
      if (getActiveAutoLayout(node)) {
        autoLayoutCandidates.add(node.id);
      }
      curr = node.parentId;
    }
  };

  const propagateNonAutoLayoutResize = (
    parentId: NodeId,
    oldParentSize: Size,
    newParentSize: Size
  ): void => {
    if (sizesEqual(oldParentSize, newParentSize)) return;
    const parent = workingNodes[parentId];
    if (!parent) return;

    for (const childId of parent.childIds) {
      const child = workingNodes[childId];
      if (!child || !child.visible) continue;
      const res = applyConstraintsOnResize(child, oldParentSize, newParentSize);
      const childOldSize = { ...child.size };
      applyWorkingPatch(child.id, res.transform, res.size);

      if (!sizesEqual(childOldSize, res.size)) {
        if (getActiveAutoLayout(child)) {
          autoLayoutCandidates.add(child.id);
          addAutoLayoutAncestors(child.parentId);
        } else if (isContainerNode(child)) {
          propagateNonAutoLayoutResize(child.id, childOldSize, res.size);
        }
      }
    }
  };

  // 1. Handle direct frame resize ops (Constraints on non-AL frames & ABSOLUTE children on AL frames)
  if (previousSizes) {
    for (const op of event.tx.ops) {
      if (op.op !== 'update_node') continue;
      if (!('size' in op.patch) || op.patch.size === undefined) continue;
      const node = workingNodes[op.nodeId];
      if (!node || !isContainerNode(node)) continue;

      const oldSize = previousSizes.get(node.id);
      if (!oldSize || sizesEqual(oldSize, node.size)) continue;

      if (getActiveAutoLayout(node)) {
        // Apply constraints to ABSOLUTE children for the explicit frame size change
        for (const childId of node.childIds) {
          const child = workingNodes[childId];
          if (
            !child ||
            !child.visible ||
            child.layoutPositioning !== 'ABSOLUTE'
          ) {
            continue;
          }
          const res = applyConstraintsOnResize(child, oldSize, node.size);
          const childOldSize = { ...child.size };
          applyWorkingPatch(child.id, res.transform, res.size);
          if (!sizesEqual(childOldSize, res.size)) {
            if (getActiveAutoLayout(child)) {
              autoLayoutCandidates.add(child.id);
            } else if (isContainerNode(child)) {
              propagateNonAutoLayoutResize(child.id, childOldSize, res.size);
            }
          }
        }
      } else {
        propagateNonAutoLayoutResize(node.id, oldSize, node.size);
      }
    }
  }

  // 2. Gather affected Auto Layout ancestors from created, modified, moved, and deleted nodes
  for (const id of event.createdNodeIds) {
    addAutoLayoutAncestors(id);
  }
  for (const id of event.modifiedNodeIds) {
    addAutoLayoutAncestors(id);
  }

  for (const op of event.tx.ops) {
    if (op.op === 'move_node') {
      const prevParent = previousParents?.get(op.nodeId);
      if (prevParent !== undefined) {
        addAutoLayoutAncestors(prevParent);
      } else {
        scanAllAutoLayout = true;
      }
      addAutoLayoutAncestors(op.newParentId);
    }
  }

  for (const deletedId of event.deletedNodeIds) {
    const prevParent = previousParents?.get(deletedId);
    if (prevParent !== undefined) {
      addAutoLayoutAncestors(prevParent);
    } else {
      scanAllAutoLayout = true;
    }
  }

  if (scanAllAutoLayout) {
    for (const node of Object.values(workingNodes)) {
      if (getActiveAutoLayout(node)) {
        autoLayoutCandidates.add(node.id);
      }
    }
  }

  // 3. Deduplicate contiguous Auto Layout ancestors: keep roots whose direct parent
  //    is not also an Auto Layout candidate, and evaluate deepest-first (bottom-up).
  const rootsToResolve = Array.from(autoLayoutCandidates).filter((id) => {
    const parentId = workingNodes[id]?.parentId;
    return !parentId || !autoLayoutCandidates.has(parentId);
  });

  rootsToResolve.sort(
    (a, b) => getNodeDepth(workingDoc, b) - getNodeDepth(workingDoc, a)
  );

  for (const rootId of rootsToResolve) {
    const placements = computeAutoLayoutForFrame(
      workingDoc,
      rootId,
      fontRegistry
    );
    for (const p of placements) {
      applyWorkingPatch(p.nodeId, p.transform, p.size);
    }
  }

  const ops: DocOp[] = [];
  for (const [nodeId, patch] of patchedState) {
    ops.push({
      op: 'update_node',
      nodeId,
      patch: {
        transform: patch.transform,
        size: patch.size,
      },
    });
  }

  return ops;
}

export interface LayoutResolverHandle extends PostTransactionResolver {
  syncSnapshot(doc: DocumentState): void;
}

/**
 * Creates a `PostTransactionResolver` that automatically reconciles Auto Layout
 * and Constraints inside `DocumentStore.dispatch(...)` transactions.
 */
export function createLayoutResolver(
  fontRegistry: FontRegistry = defaultFontRegistry
): LayoutResolverHandle {
  let isResolving = false;
  const docSnapshots = new Map<string, DocLayoutSnapshot>();

  const getOrCreateSnapshot = (docId: string): DocLayoutSnapshot => {
    let snap = docSnapshots.get(docId);
    if (snap) {
      // Refresh LRU order
      docSnapshots.delete(docId);
      docSnapshots.set(docId, snap);
      return snap;
    }
    if (docSnapshots.size >= MAX_TRACKED_DOCS) {
      const oldestKey = docSnapshots.keys().next().value;
      if (oldestKey !== undefined) {
        docSnapshots.delete(oldestKey);
      }
    }
    snap = {
      initialized: false,
      lastVersion: -1,
      knownSizes: new Map(),
      knownParents: new Map(),
    };
    docSnapshots.set(docId, snap);
    return snap;
  };

  const syncSnapshot = (doc: DocumentState): void => {
    const snap = getOrCreateSnapshot(doc.id);
    initSnapshotFromDoc(snap, doc, doc.version);
  };

  return {
    name: '@vector/layout',
    syncSnapshot,
    resolve(draftDoc: DocumentState, event: DocChangeEvent): void {
      if (isResolving) return;
      isResolving = true;
      try {
        const snap = getOrCreateSnapshot(draftDoc.id);
        if (
          snap.initialized &&
          draftDoc.version !== snap.lastVersion + 1
        ) {
          // An undo/redo/checkpoint occurred without syncSnapshot; refresh non-size-mutated nodes
          const sizeMutatedIds = new Set<NodeId>();
          for (const op of event.tx.ops) {
            if (op.op === 'update_node' && 'size' in op.patch) {
              sizeMutatedIds.add(op.nodeId);
            }
          }
          for (const node of Object.values(draftDoc.nodes)) {
            if (!sizeMutatedIds.has(node.id)) {
              snap.knownSizes.set(node.id, { ...node.size });
            }
            snap.knownParents.set(node.id, node.parentId);
          }
        }

        const ops = computeLayoutResolverOps(draftDoc, event, {
          fontRegistry,
          previousSizes: snap.initialized ? snap.knownSizes : undefined,
          previousParents: snap.initialized ? snap.knownParents : undefined,
        });

        const resolvedIds: NodeId[] = [];
        for (const op of ops) {
          if (op.op !== 'update_node') continue;
          const target = draftDoc.nodes[op.nodeId];
          if (!target) continue;

          if (op.patch.transform) {
            const nextT = op.patch.transform as Matrix2D;
            if (!matricesEqual(target.transform, nextT)) {
              target.transform = [...nextT] as Matrix2D;
            }
          }
          if (op.patch.size) {
            const nextS = op.patch.size as Size;
            if (!sizesEqual(target.size, nextS)) {
              target.size = {
                width: Math.max(0, nextS.width),
                height: Math.max(0, nextS.height),
              };
            }
          }
          resolvedIds.push(op.nodeId);
        }

        if (!snap.initialized) {
          initSnapshotFromDoc(snap, draftDoc, draftDoc.version);
        } else {
          for (const id of event.deletedNodeIds) {
            snap.knownSizes.delete(id);
            snap.knownParents.delete(id);
          }
          for (const id of event.createdNodeIds) {
            const n = draftDoc.nodes[id];
            if (n) {
              snap.knownSizes.set(id, { ...n.size });
              snap.knownParents.set(id, n.parentId);
            }
          }
          for (const id of event.modifiedNodeIds) {
            const n = draftDoc.nodes[id];
            if (n) {
              snap.knownSizes.set(id, { ...n.size });
              snap.knownParents.set(id, n.parentId);
            }
          }
          for (const id of resolvedIds) {
            const n = draftDoc.nodes[id];
            if (n) {
              snap.knownSizes.set(id, { ...n.size });
              snap.knownParents.set(id, n.parentId);
            }
          }
          snap.lastVersion = draftDoc.version;
        }
      } finally {
        isResolving = false;
      }
    },
  };
}

/**
 * Convenience helper that registers the layout resolver on a `DocumentStore`,
 * seeds its initial snapshot from `store.getState()`, and keeps the snapshot
 * synchronized across undo/redo/checkpoint restores.
 */
export function attachLayoutResolver(
  store: DocumentStore,
  fontRegistry: FontRegistry = defaultFontRegistry
): () => void {
  const resolver = createLayoutResolver(fontRegistry);
  resolver.syncSnapshot(store.getState());
  const unregister = store.registerResolver(resolver);
  const unsubscribe = store.subscribe((event) => {
    if (event.isUndoRedo) {
      resolver.syncSnapshot(store.getState());
    }
  });
  return () => {
    unsubscribe();
    unregister();
  };
}
