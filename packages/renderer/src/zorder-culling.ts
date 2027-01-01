import type { DocumentState, NodeId, SceneNode } from '@vector/core-doc';

/**
 * Builds an ancestor-inclusive Set<NodeId> from spatial-index visible IDs and
 * optional always-included subtrees. Every ancestor up to `pageId` is included
 * so containers are never culled while any descendant is visible, and O(1)
 * membership checks in `renderNodeTree` remain exact.
 */
export function buildAncestorInclusiveVisibleSet(
  doc: DocumentState,
  pageId: NodeId,
  visibleIds: Iterable<NodeId>,
  alwaysIncludeNodeIds?: Iterable<NodeId>
): Set<NodeId> {
  const result = new Set<NodeId>();

  const addAncestorsUpToPage = (startParentId: NodeId | null): void => {
    let currId = startParentId;
    while (currId !== null) {
      if (result.has(currId)) break;
      result.add(currId);
      if (currId === pageId) break;
      const parentNode = doc.nodes[currId];
      if (!parentNode) break;
      currId = parentNode.parentId;
    }
  };

  for (const id of visibleIds) {
    if (!result.has(id)) {
      result.add(id);
    }
    const node = doc.nodes[id];
    if (node) {
      addAncestorsUpToPage(node.parentId);
    }
  }

  if (alwaysIncludeNodeIds) {
    const visitedSubtree = new Set<NodeId>();
    for (const rootId of alwaysIncludeNodeIds) {
      const stack: NodeId[] = [rootId];
      while (stack.length > 0) {
        const curId = stack.pop()!;
        if (visitedSubtree.has(curId)) continue;
        visitedSubtree.add(curId);
        const node = doc.nodes[curId];
        if (!node) continue;
        result.add(curId);
        for (let i = 0; i < node.childIds.length; i += 1) {
          stack.push(node.childIds[i]!);
        }
      }
      const rootNode = doc.nodes[rootId];
      if (rootNode) {
        addAncestorsUpToPage(rootNode.parentId);
      }
    }
  }

  return result;
}

/**
 * Filters `childIds` against `visibleSet` while strictly preserving exact
 * `parent.childIds` Z-order (0 .. childIds.length - 1).
 *
 * Mask-group safety:
 * - If a sibling has `isMask === true` (and is visible), it is retained whenever
 *   at least one masked sibling following it (before the next `isMask` boundary)
 *   is in `visibleSet`, even if the mask node itself was omitted from `visibleSet`.
 * - If a hidden `isMask === true` sibling terminates a previously emitted active
 *   mask group before subsequent visible unmasked siblings, the hidden mask
 *   boundary is also retained so `partitionMaskGroups` never leaks the earlier
 *   mask onto unmasked siblings.
 */
export function getOrderedVisibleChildren(
  doc: DocumentState,
  _parentId: NodeId,
  childIds: readonly NodeId[],
  visibleSet: ReadonlySet<NodeId>,
  nodeLookup?: (id: NodeId) => SceneNode | undefined
): SceneNode[] {
  const resolveNode = (id: NodeId): SceneNode | undefined =>
    nodeLookup ? nodeLookup(id) : doc.nodes[id];

  const resolved: SceneNode[] = [];
  let hasAnyMask = false;
  for (let i = 0; i < childIds.length; i += 1) {
    const child = resolveNode(childIds[i]!);
    if (!child) continue;
    resolved.push(child);
    if (child.isMask === true) {
      hasAnyMask = true;
    }
  }

  if (resolved.length === 0) {
    return [];
  }

  if (!hasAnyMask) {
    const out: SceneNode[] = [];
    for (let i = 0; i < resolved.length; i += 1) {
      const child = resolved[i]!;
      if (visibleSet.has(child.id)) {
        out.push(child);
      }
    }
    return out;
  }

  const out: SceneNode[] = [];
  let hasActiveMaskOpen = false;
  let i = 0;

  while (i < resolved.length) {
    const child = resolved[i]!;
    if (child.isMask !== true) {
      if (visibleSet.has(child.id)) {
        out.push(child);
      }
      i += 1;
      continue;
    }

    // Gather all non-mask members in this mask partition up to the next isMask boundary.
    const visibleMembers: SceneNode[] = [];
    let j = i + 1;
    while (j < resolved.length && resolved[j]!.isMask !== true) {
      const member = resolved[j]!;
      if (visibleSet.has(member.id)) {
        visibleMembers.push(member);
      }
      j += 1;
    }

    if (visibleMembers.length > 0) {
      if (child.visible === false) {
        if (hasActiveMaskOpen) {
          // Retain hidden mask terminator so partitionMaskGroups closes the prior mask.
          out.push(child);
          hasActiveMaskOpen = false;
        }
      } else {
        out.push(child);
        hasActiveMaskOpen = true;
      }
      for (let k = 0; k < visibleMembers.length; k += 1) {
        out.push(visibleMembers[k]!);
      }
    }

    i = j;
  }

  return out;
}
