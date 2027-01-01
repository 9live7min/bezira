import {
  cloneDocument,
  type DocChangeEvent,
  type DocOp,
  type DocumentState,
  type NodeId,
  type PostTransactionResolver,
  type SceneNode,
} from '@vector/core-doc';
import { propagateComponentUpdates } from './components.js';
import { applyBoundVariablesToDoc } from './variables.js';

function collectSubtreeIds(
  nodes: Record<NodeId, SceneNode>,
  rootId: NodeId
): NodeId[] {
  const result: NodeId[] = [];
  const stack: NodeId[] = [rootId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    const node = nodes[id];
    if (!node) continue;
    result.push(id);
    for (let i = node.childIds.length - 1; i >= 0; i -= 1) {
      stack.push(node.childIds[i]);
    }
  }
  return result;
}

function applyOpsToDraft(draftDoc: DocumentState, ops: DocOp[]): void {
  for (const op of ops) {
    switch (op.op) {
      case 'create_node': {
        const parent = draftDoc.nodes[op.parentId];
        if (!parent || draftDoc.nodes[op.node.id]) break;
        const newNode = cloneDocument(op.node);
        newNode.parentId = op.parentId;
        const insertIdx =
          op.index === undefined
            ? parent.childIds.length
            : Math.max(0, Math.min(op.index, parent.childIds.length));
        parent.childIds.splice(insertIdx, 0, newNode.id);
        draftDoc.nodes[newNode.id] = newNode;
        if (
          (newNode.type === 'COMPONENT' || newNode.type === 'COMPONENT_SET') &&
          !draftDoc.componentIds.includes(newNode.id)
        ) {
          draftDoc.componentIds.push(newNode.id);
        }
        break;
      }
      case 'delete_node': {
        const target = draftDoc.nodes[op.nodeId];
        if (!target) break;
        if (target.parentId && draftDoc.nodes[target.parentId]) {
          const parent = draftDoc.nodes[target.parentId];
          const idx = parent.childIds.indexOf(target.id);
          if (idx >= 0) {
            parent.childIds.splice(idx, 1);
          }
        }
        const subtree = collectSubtreeIds(draftDoc.nodes, target.id);
        for (const id of subtree) {
          delete draftDoc.nodes[id];
          const compIdx = draftDoc.componentIds.indexOf(id);
          if (compIdx >= 0) {
            draftDoc.componentIds.splice(compIdx, 1);
          }
        }
        break;
      }
      case 'update_node': {
        const node = draftDoc.nodes[op.nodeId];
        if (!node) break;
        const rec = node as unknown as Record<string, unknown>;
        for (const [key, val] of Object.entries(op.patch)) {
          if (
            key === 'id' ||
            key === 'type' ||
            key === 'parentId' ||
            key === 'childIds'
          ) {
            continue;
          }
          if (val === undefined) {
            delete rec[key];
          } else {
            rec[key] = cloneDocument(val);
          }
        }
        break;
      }
      case 'move_node': {
        const node = draftDoc.nodes[op.nodeId];
        const newParent = draftDoc.nodes[op.newParentId];
        if (!node || !newParent) break;
        if (node.parentId && draftDoc.nodes[node.parentId]) {
          const oldParent = draftDoc.nodes[node.parentId];
          const idx = oldParent.childIds.indexOf(node.id);
          if (idx >= 0) {
            oldParent.childIds.splice(idx, 1);
          }
        }
        const insertIdx = Math.max(
          0,
          Math.min(op.index, newParent.childIds.length)
        );
        newParent.childIds.splice(insertIdx, 0, node.id);
        node.parentId = op.newParentId;
        break;
      }
      default:
        break;
    }
  }
}

function findAncestorComponentIds(
  doc: DocumentState,
  nodeIds: NodeId[],
  out: Set<NodeId>
): void {
  for (const startId of nodeIds) {
    let currId: NodeId | null = startId;
    const visited = new Set<NodeId>();
    while (currId !== null && !visited.has(currId)) {
      visited.add(currId);
      const node: SceneNode | undefined = doc.nodes[currId];
      if (!node) break;
      if (node.type === 'COMPONENT') {
        out.add(node.id);
      }
      currId = node.parentId;
    }
  }
}

export function createDesignSystemResolver(): PostTransactionResolver {
  return {
    name: '@vector/design-system',
    resolve(draftDoc: DocumentState, event: DocChangeEvent): void {
      const changedComponentIds = new Set<NodeId>();

      findAncestorComponentIds(
        draftDoc,
        [...event.createdNodeIds, ...event.modifiedNodeIds],
        changedComponentIds
      );

      // If nodes were deleted or moved, a component subtree may have changed
      if (
        event.deletedNodeIds.length > 0 ||
        event.tx.ops.some((o) => o.op === 'move_node')
      ) {
        for (const cid of draftDoc.componentIds) {
          if (draftDoc.nodes[cid]?.type === 'COMPONENT') {
            changedComponentIds.add(cid);
          }
        }
      }

      if (changedComponentIds.size > 0) {
        const compOps = propagateComponentUpdates(draftDoc, changedComponentIds);
        if (compOps.length > 0) {
          applyOpsToDraft(draftDoc, compOps);
        }
      }

      if (Object.keys(draftDoc.variables).length > 0) {
        const varOps = applyBoundVariablesToDoc(draftDoc);
        if (varOps.length > 0) {
          applyOpsToDraft(draftDoc, varOps);
        }
      }
    },
  };
}
