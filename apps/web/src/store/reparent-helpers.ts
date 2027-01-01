import type {
  DocumentState,
  Matrix2D,
  NodeId,
  Point,
  Rect,
  SceneNode,
} from '@vector/core-doc';
import {
  computeNodeWorldBounds,
  getNodeWorldMatrix,
  identityMatrix,
  invertMatrix,
  multiplyMatrices,
} from '@vector/geometry';

const VALID_CONTAINER_TYPES = new Set<SceneNode['type']>([
  'PAGE',
  'FRAME',
  'SECTION',
  'GROUP',
  'COMPONENT',
  'COMPONENT_SET',
]);

function isRectInput(val: Rect | Point): val is Rect {
  return (
    typeof (val as Rect).width === 'number' &&
    typeof (val as Rect).height === 'number'
  );
}

function pointInRect(pt: Point, rect: Rect): boolean {
  return (
    pt.x >= rect.x &&
    pt.y >= rect.y &&
    pt.x <= rect.x + rect.width &&
    pt.y <= rect.y + rect.height
  );
}

function getProbePoint(worldBoundsOrPoint: Rect | Point): Point {
  if (!isRectInput(worldBoundsOrPoint)) {
    return worldBoundsOrPoint;
  }
  return {
    x: worldBoundsOrPoint.x + worldBoundsOrPoint.width * 0.5,
    y: worldBoundsOrPoint.y + worldBoundsOrPoint.height * 0.5,
  };
}

/**
 * Converts a world-space transform matrix into local coordinates relative to `parentId`.
 */
export function convertWorldTransformToParentLocal(
  doc: DocumentState,
  parentId: NodeId,
  worldTransform: Matrix2D
): Matrix2D {
  const parentNode = doc.nodes[parentId];
  const parentWorld =
    !parentNode || parentNode.type === 'PAGE' || parentNode.type === 'DOCUMENT'
      ? identityMatrix()
      : getNodeWorldMatrix(doc, parentId);
  const invParent = invertMatrix(parentWorld);
  return invParent ? multiplyMatrices(invParent, worldTransform) : worldTransform;
}

/**
 * Computes the local `transform` for `nodeId` if it were reparented under `newParentId`,
 * strictly preserving its current world-space position, rotation, and scale.
 */
export function computeReparentedLocalTransform(
  doc: DocumentState,
  nodeId: NodeId,
  newParentId: NodeId
): Matrix2D {
  const oldNodeWorld = getNodeWorldMatrix(doc, nodeId);
  return convertWorldTransformToParentLocal(doc, newParentId, oldNodeWorld);
}

/**
 * Returns true if `draggedId` can legally be reparented under `targetParentId`
 * (rejecting leaves, self-drops, and descendant cycles).
 */
export function canReparentNode(
  doc: DocumentState,
  draggedId: NodeId,
  targetParentId: NodeId
): boolean {
  if (!draggedId || !targetParentId || draggedId === targetParentId) {
    return false;
  }
  const dragged = doc.nodes[draggedId];
  const targetParent = doc.nodes[targetParentId];
  if (!dragged || !targetParent) {
    return false;
  }
  if (dragged.type === 'DOCUMENT' || dragged.type === 'PAGE') {
    return false;
  }
  if (!VALID_CONTAINER_TYPES.has(targetParent.type)) {
    return false;
  }

  // Reject if targetParentId is a descendant of draggedId (cycle guard)
  const visited = new Set<NodeId>();
  let curr: NodeId | null = targetParentId;
  while (curr !== null) {
    if (curr === draggedId) {
      return false;
    }
    if (visited.has(curr)) {
      return false;
    }
    visited.add(curr);
    curr = doc.nodes[curr]?.parentId ?? null;
  }

  return true;
}

/**
 * Finds the innermost visible, unlocked artboard (`FRAME` with `isArtboard === true`
 * or nested `FRAME` inside an artboard) whose world bounds enclose the given point or
 * rect center, searching in reverse paint order (topmost Z-order first).
 * Returns `null` if no artboard encloses the target.
 */
export function findEnclosingArtboardId(
  doc: DocumentState,
  pageId: NodeId,
  worldBoundsOrPoint: Rect | Point,
  excludeNodeIds?: ReadonlySet<NodeId>
): NodeId | null {
  const page = doc.nodes[pageId];
  if (!page || page.type !== 'PAGE') {
    return null;
  }

  const probe = getProbePoint(worldBoundsOrPoint);
  const visited = new Set<NodeId>();

  const searchChildrenReverse = (
    childIds: readonly NodeId[],
    insideArtboard: boolean
  ): NodeId | null => {
    for (let i = childIds.length - 1; i >= 0; i -= 1) {
      const cid = childIds[i]!;
      if (visited.has(cid)) continue;
      if (excludeNodeIds?.has(cid)) continue;
      const node = doc.nodes[cid];
      if (!node || !node.visible || node.locked) continue;
      visited.add(cid);

      if (node.type === 'FRAME') {
        const bounds = computeNodeWorldBounds(doc, cid);
        const encloses = pointInRect(probe, bounds);
        const isEligible = node.isArtboard || insideArtboard;
        if (encloses || !node.clipContent) {
          const deeper = searchChildrenReverse(
            node.childIds,
            insideArtboard || node.isArtboard
          );
          if (deeper) return deeper;
        }
        if (encloses && isEligible) {
          return cid;
        }
        continue;
      }

      if (
        node.type === 'SECTION' ||
        node.type === 'GROUP' ||
        node.type === 'COMPONENT' ||
        node.type === 'COMPONENT_SET'
      ) {
        const deeper = searchChildrenReverse(node.childIds, insideArtboard);
        if (deeper) return deeper;
      }
    }
    return null;
  };

  return searchChildrenReverse(page.childIds, false);
}

function isTopLevelBoard(node: SceneNode | undefined, pageId: NodeId): boolean {
  if (!node || node.parentId !== pageId) return false;
  return node.type === 'FRAME' || node.type === 'SECTION';
}

function getAncestorChainFromPage(
  doc: DocumentState,
  pageId: NodeId,
  nodeId: NodeId
): NodeId[] {
  const chain: NodeId[] = [];
  const seen = new Set<NodeId>();
  let curr: NodeId | null = nodeId;
  while (curr !== null && curr !== pageId && !seen.has(curr)) {
    const node: SceneNode | undefined = doc.nodes[curr];
    if (!node) break;
    seen.add(curr);
    chain.push(curr);
    curr = node.parentId;
  }
  chain.reverse();
  return chain;
}

function estimateTitlePixelWidth(title: string): number {
  let width = 16;
  for (let i = 0; i < title.length; i += 1) {
    const code = title.charCodeAt(i);
    // CJK / full-width characters are roughly 11.5px at 11px font; ASCII ~7px
    width += code > 0x2e80 ? 11.5 : 7.2;
  }
  return Math.max(48, width);
}

/**
 * Hit-tests the floating title labels drawn above top-level Artboards (`FRAME` with `isArtboard`).
 * Clicking an artboard title always targets the artboard itself even when covered by children.
 */
export function hitTestArtboardTitleLabel(
  doc: DocumentState,
  pageId: NodeId,
  worldPt: Point,
  zoom: number
): NodeId | null {
  const page = doc.nodes[pageId];
  if (!page || page.type !== 'PAGE') return null;
  const safeZoom = Math.max(0.05, zoom);

  for (let i = page.childIds.length - 1; i >= 0; i -= 1) {
    const cid = page.childIds[i]!;
    const node = doc.nodes[cid];
    if (!node || !node.visible || node.locked) continue;
    if (node.type !== 'FRAME' || !node.isArtboard) continue;

    const bounds = computeNodeWorldBounds(doc, cid);
    const labelW = Math.min(
      Math.max(bounds.width, 64 / safeZoom),
      estimateTitlePixelWidth(node.name) / safeZoom
    );
    const labelRect: Rect = {
      x: bounds.x - 2 / safeZoom,
      y: bounds.y - 22 / safeZoom,
      width: labelW + 6 / safeZoom,
      height: 20 / safeZoom,
    };
    if (pointInRect(worldPt, labelRect)) {
      return cid;
    }
  }
  return null;
}

/**
 * Resolves the Figma-style selection/drag target from a `deep: true` hit list.
 *
 * Rules:
 * 1. `deepSelect` (Ctrl/Cmd+Click): always targets the deepest topmost hit node.
 * 2. Top-level Artboards/Frames/Sections act as boards: clicking their empty background
 *    selects the board, while clicking any child inside targets from depth 1 onward so
 *    layers inside an Artboard can always be selected and dragged directly.
 * 3. Preserves an already-selected nested layer (e.g., selected from the Layer Tree or
 *    via double-click) when clicking on it, and supports Figma sibling continuity inside
 *    the active drilled-in container.
 */
export function resolveCanvasHitTarget(
  doc: DocumentState,
  pageId: NodeId,
  deepHits: readonly NodeId[],
  currentSelection: readonly NodeId[],
  options: { deepSelect?: boolean; shiftKey?: boolean } = {}
): NodeId | null {
  if (deepHits.length === 0) return null;
  const deepestId = deepHits[deepHits.length - 1]!;
  if (options.deepSelect) return deepestId;

  const chain = getAncestorChainFromPage(doc, pageId, deepestId);
  if (chain.length === 0) return deepestId;

  const topNode = doc.nodes[chain[0]!];
  const startIdx =
    chain.length > 1 && isTopLevelBoard(topNode, pageId) ? 1 : 0;

  if (currentSelection.length > 0) {
    const selSet = new Set(currentSelection);

    // 1. Preserve deepest already-selected node along this chain (at or below board child level)
    for (let i = chain.length - 1; i >= startIdx; i -= 1) {
      if (selSet.has(chain[i]!)) {
        return chain[i]!;
      }
    }

    // 2. Sibling continuity inside an already-entered nested container (Group / nested Frame)
    const selectedAncestors = new Set<NodeId>();
    for (const sid of currentSelection) {
      let curr = doc.nodes[sid]?.parentId ?? null;
      const seen = new Set<NodeId>();
      while (curr && curr !== pageId && !seen.has(curr)) {
        seen.add(curr);
        selectedAncestors.add(curr);
        curr = doc.nodes[curr]?.parentId ?? null;
      }
    }
    for (let i = chain.length - 2; i >= startIdx; i -= 1) {
      if (selectedAncestors.has(chain[i]!)) {
        return chain[i + 1]!;
      }
    }
  }

  return chain[startIdx]!;
}

/**
 * Removes any node ID whose ancestor is also present in `nodeIds`, preventing
 * double-translation when dragging a selection that includes nested nodes.
 */
export function pruneDescendantNodeIds(
  doc: DocumentState,
  nodeIds: readonly NodeId[]
): NodeId[] {
  if (nodeIds.length <= 1) return [...nodeIds];
  const idSet = new Set(nodeIds);
  return nodeIds.filter((id) => {
    let curr = doc.nodes[id]?.parentId ?? null;
    const seen = new Set<NodeId>();
    while (curr && !seen.has(curr)) {
      seen.add(curr);
      if (idSet.has(curr)) return false;
      curr = doc.nodes[curr]?.parentId ?? null;
    }
    return true;
  });
}

function rectFullyContains(outer: Rect, inner: Rect): boolean {
  return (
    outer.x <= inner.x &&
    outer.y <= inner.y &&
    outer.x + outer.width >= inner.x + inner.width &&
    outer.y + outer.height >= inner.y + inner.height
  );
}

/**
 * Filters raw marquee hits so dragging a marquee box across layers inside an Artboard
 * selects those layers rather than hijacking the partially-intersected parent Artboard,
 * and prunes ancestor/descendant duplicates to avoid 2x movement.
 */
export function filterCanvasMarqueeHits(
  doc: DocumentState,
  pageId: NodeId,
  marqueeRect: Rect,
  rawHits: readonly NodeId[]
): NodeId[] {
  if (rawHits.length <= 1) return [...rawHits];

  const hitAncestorsOfAnyHit = new Set<NodeId>();
  for (const id of rawHits) {
    let curr = doc.nodes[id]?.parentId ?? null;
    const seen = new Set<NodeId>();
    while (curr && curr !== pageId && !seen.has(curr)) {
      seen.add(curr);
      hitAncestorsOfAnyHit.add(curr);
      curr = doc.nodes[curr]?.parentId ?? null;
    }
  }

  const filtered = rawHits.filter((id) => {
    const node = doc.nodes[id];
    if (isTopLevelBoard(node, pageId) && hitAncestorsOfAnyHit.has(id)) {
      const boardBounds = computeNodeWorldBounds(doc, id);
      return rectFullyContains(marqueeRect, boardBounds);
    }
    return true;
  });

  return pruneDescendantNodeIds(doc, filtered);
}
