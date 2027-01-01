import type {
  Matrix2D,
  NodeId,
  Point,
  Rect,
  SceneNode,
  ShapeNode,
} from '@vector/core-doc';
import {
  applyMatrixToPoint,
  getNodeWorldMatrix,
  identityMatrix,
  invertMatrix,
  multiplyMatrices,
  transformRect,
  type MatrixDocument,
} from './matrix.js';
import {
  getVectorNetworkBounds,
  isPointInVectorNetwork,
  pointToVectorNetworkDistance,
  shapeNodeToVectorNetwork,
} from './vector-network.js';
import type { SpatialIndex } from './spatial-index.js';

export interface HitTestOptions {
  deep?: boolean;
  tolerance?: number;
  spatialIndex?: SpatialIndex;
}

export type MarqueeMode = 'INTERSECT' | 'CONTAIN';

function getMaxStrokeOutset(node: SceneNode): number {
  let maxOutset = 0;
  for (const stroke of node.strokes) {
    if (!stroke.visible || stroke.weight <= 0) continue;
    let outset = 0;
    if (stroke.align === 'OUTSIDE') {
      outset = stroke.weight;
    } else if (stroke.align === 'CENTER') {
      outset = stroke.weight * 0.5;
    }
    if (outset > maxOutset) {
      maxOutset = outset;
    }
  }
  return maxOutset;
}

function getMaxStrokeHalfWidth(node: SceneNode): number {
  let maxHalf = 0;
  for (const stroke of node.strokes) {
    if (!stroke.visible || stroke.weight <= 0) continue;
    const half = stroke.weight * 0.5;
    if (half > maxHalf) maxHalf = half;
  }
  return maxHalf;
}

function hasVisibleStroke(node: SceneNode): boolean {
  return node.strokes.some((s) => s.visible && s.weight > 0);
}

function rectContainsPoint(rect: Rect, pt: Point, tolerance = 0): boolean {
  return (
    pt.x >= rect.x - tolerance &&
    pt.y >= rect.y - tolerance &&
    pt.x <= rect.x + rect.width + tolerance &&
    pt.y <= rect.y + rect.height + tolerance
  );
}

function unionRects(rects: Rect[]): Rect {
  if (rects.length === 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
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

  return {
    x: minX,
    y: minY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}

function intersectRects(a: Rect, b: Rect): Rect | null {
  const minX = Math.max(a.x, b.x);
  const minY = Math.max(a.y, b.y);
  const maxX = Math.min(a.x + a.width, b.x + b.width);
  const maxY = Math.min(a.y + a.height, b.y + b.height);
  if (maxX < minX || maxY < minY) {
    return null;
  }
  return {
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

export function computeNodeLocalBounds(node: SceneNode): Rect {
  if (node.type === 'VECTOR_PATH') {
    return getVectorNetworkBounds(node.network);
  }
  return {
    x: 0,
    y: 0,
    width: node.size.width,
    height: node.size.height,
  };
}

export function computeNodePaddedLocalBounds(node: SceneNode): Rect {
  let base: Rect;
  if (node.type === 'SHAPE' && node.shapeKind === 'ARROW') {
    base = getVectorNetworkBounds(shapeNodeToVectorNetwork(node));
  } else {
    base = computeNodeLocalBounds(node);
  }

  let pad = 0;
  for (const stroke of node.strokes) {
    if (!stroke.visible || stroke.weight <= 0) continue;
    const strokePad =
      stroke.align === 'OUTSIDE' ? stroke.weight : stroke.weight * 0.5;
    if (strokePad > pad) pad = strokePad;
  }

  if (
    pad === 0 &&
    node.type === 'VECTOR_PATH' &&
    node.network.regions.length === 0
  ) {
    pad = 1e-6;
  }

  if (pad === 0 && base.width >= 0 && base.height >= 0) {
    return base;
  }

  const minX = Math.min(base.x, base.x + base.width) - pad;
  const minY = Math.min(base.y, base.y + base.height) - pad;
  const maxX = Math.max(base.x, base.x + base.width) + pad;
  const maxY = Math.max(base.y, base.y + base.height) + pad;
  return {
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

function computeNodeWorldBoundsInternal(
  doc: MatrixDocument,
  nodeId: NodeId,
  worldMatrix: Matrix2D,
  visited: Set<NodeId>
): Rect {
  const node = doc.nodes[nodeId];
  if (!node) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }

  if (
    (node.type === 'GROUP' || node.type === 'BOOLEAN_OP') &&
    node.childIds.length > 0
  ) {
    const childRects: Rect[] = [];
    for (const childId of node.childIds) {
      if (visited.has(childId)) continue;
      const child = doc.nodes[childId];
      if (!child || !child.visible) continue;
      visited.add(childId);
      const childWorld = multiplyMatrices(worldMatrix, child.transform);
      childRects.push(
        computeNodeWorldBoundsInternal(doc, childId, childWorld, visited)
      );
    }
    if (childRects.length > 0) {
      return unionRects(childRects);
    }
  }

  return transformRect(worldMatrix, computeNodeLocalBounds(node));
}

export function computeNodeWorldBounds(
  doc: MatrixDocument,
  nodeId: NodeId
): Rect {
  const node = doc.nodes[nodeId];
  if (!node) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  const worldMatrix = getNodeWorldMatrix(doc, nodeId);
  const visited = new Set<NodeId>([nodeId]);
  return computeNodeWorldBoundsInternal(doc, nodeId, worldMatrix, visited);
}

function hitTestShapeNode(
  node: ShapeNode,
  localPt: Point,
  tolerance: number
): boolean {
  const outset = getMaxStrokeOutset(node);
  const strokeHalf = getMaxStrokeHalfWidth(node);
  const totalTol = tolerance + outset;

  if (node.shapeKind === 'LINE' || node.shapeKind === 'ARROW') {
    const net = shapeNodeToVectorNetwork(node);
    const effTol = tolerance + strokeHalf;
    return pointToVectorNetworkDistance(net, localPt) <= effTol;
  }

  if (
    node.shapeKind === 'RECTANGLE' &&
    (!node.cornerRadii || node.cornerRadii.every((r) => r <= 0))
  ) {
    return rectContainsPoint(
      { x: 0, y: 0, width: node.size.width, height: node.size.height },
      localPt,
      totalTol
    );
  }

  const net = shapeNodeToVectorNetwork(node);
  if (isPointInVectorNetwork(net, localPt, 'nonzero')) {
    return true;
  }
  if (totalTol > 0 || hasVisibleStroke(node)) {
    const edgeTol = Math.max(totalTol, tolerance + strokeHalf);
    return pointToVectorNetworkDistance(net, localPt) <= edgeTol;
  }
  return false;
}

function roundedRectContainsPoint(
  width: number,
  height: number,
  cornerRadii: [number, number, number, number],
  pt: Point,
  tolerance = 0
): boolean {
  const rect: Rect = { x: 0, y: 0, width, height };
  if (!rectContainsPoint(rect, pt, tolerance)) {
    return false;
  }
  if (width <= 0 || height <= 0) {
    return true;
  }
  let [tl, tr, br, bl] = cornerRadii.map((r) => Math.max(0, r)) as [
    number,
    number,
    number,
    number,
  ];
  if (tl === 0 && tr === 0 && br === 0 && bl === 0) {
    return true;
  }
  const scale = Math.min(
    1,
    tl + tr > 0 ? width / (tl + tr) : 1,
    bl + br > 0 ? width / (bl + br) : 1,
    tl + bl > 0 ? height / (tl + bl) : 1,
    tr + br > 0 ? height / (tr + br) : 1
  );
  tl *= scale;
  tr *= scale;
  br *= scale;
  bl *= scale;

  if (tl > 0 && pt.x < tl && pt.y < tl) {
    return Math.hypot(pt.x - tl, pt.y - tl) <= tl + tolerance;
  }
  if (tr > 0 && pt.x > width - tr && pt.y < tr) {
    return Math.hypot(pt.x - (width - tr), pt.y - tr) <= tr + tolerance;
  }
  if (br > 0 && pt.x > width - br && pt.y > height - br) {
    return Math.hypot(pt.x - (width - br), pt.y - (height - br)) <= br + tolerance;
  }
  if (bl > 0 && pt.x < bl && pt.y > height - bl) {
    return Math.hypot(pt.x - bl, pt.y - (height - bl)) <= bl + tolerance;
  }
  return true;
}

function hitTestLeafNode(
  node: SceneNode,
  localPt: Point,
  tolerance: number
): boolean {
  if (node.type === 'VECTOR_PATH') {
    const net = node.network;
    if (
      net.regions.length > 0 &&
      isPointInVectorNetwork(net, localPt, node.fillRule)
    ) {
      return true;
    }
    const strokeHalf = getMaxStrokeHalfWidth(node);
    const outset = getMaxStrokeOutset(node);
    const edgeTol = Math.max(tolerance + outset, tolerance + strokeHalf);
    if (edgeTol > 0 || net.regions.length === 0) {
      return (
        pointToVectorNetworkDistance(net, localPt) <=
        (edgeTol > 0 ? edgeTol : 1e-6)
      );
    }
    return false;
  }

  if (node.type === 'SHAPE') {
    return hitTestShapeNode(node, localPt, tolerance);
  }

  if (node.type === 'ARTBOARD_REF') {
    const totalTol = tolerance + getMaxStrokeOutset(node);
    if (node.cornerRadii && node.cornerRadii.some((r) => r > 0)) {
      return roundedRectContainsPoint(
        node.size.width,
        node.size.height,
        node.cornerRadii,
        localPt,
        totalTol
      );
    }
    return rectContainsPoint(
      { x: 0, y: 0, width: node.size.width, height: node.size.height },
      localPt,
      totalTol
    );
  }

  return rectContainsPoint(
    { x: 0, y: 0, width: node.size.width, height: node.size.height },
    localPt,
    tolerance + getMaxStrokeOutset(node)
  );
}

function isClippingContainer(node: SceneNode): boolean {
  return (
    (node.type === 'FRAME' ||
      node.type === 'COMPONENT' ||
      node.type === 'COMPONENT_SET') &&
    Boolean(node.clipContent)
  );
}

function comparePreOrderByTree(
  doc: MatrixDocument,
  pageId: NodeId,
  a: NodeId,
  b: NodeId
): number {
  if (a === b) return 0;
  const getPathIndices = (targetId: NodeId): number[] => {
    const indices: number[] = [];
    let currId: NodeId | null = targetId;
    const seen = new Set<NodeId>();
    while (currId !== null && currId !== pageId) {
      if (seen.has(currId)) break;
      seen.add(currId);
      const curr: SceneNode | undefined = doc.nodes[currId];
      if (!curr || curr.parentId === null) break;
      const parent: SceneNode | undefined = doc.nodes[curr.parentId];
      if (!parent) break;
      indices.push(parent.childIds.indexOf(currId));
      currId = curr.parentId;
    }
    indices.reverse();
    return indices;
  };
  const pa = getPathIndices(a);
  const pb = getPathIndices(b);
  const len = Math.min(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    if (pa[i]! !== pb[i]!) return pa[i]! - pb[i]!;
  }
  return pa.length - pb.length;
}

function hitTestDocumentIndexed(
  doc: MatrixDocument,
  pageId: NodeId,
  worldPt: Point,
  deep: boolean,
  tolerance: number,
  spatialIndex: SpatialIndex
): NodeId[] {
  const scaleFactor =
    tolerance > 0 && typeof spatialIndex.getMaxScaleFactor === 'function'
      ? spatialIndex.getMaxScaleFactor()
      : 1;
  const queryTolerance = tolerance > 0 ? tolerance * scaleFactor : 0;
  const candidates = spatialIndex.hitPoint(worldPt, queryTolerance);
  if (candidates.length === 0) {
    return [];
  }

  const pageWorld = getNodeWorldMatrix(doc, pageId);
  const evaluatedState = new Map<
    NodeId,
    { world: Matrix2D; localPt: Point } | null
  >();
  const hitSet = new Set<NodeId>();
  const chain: SceneNode[] = [];

  for (let cIdx = 0; cIdx < candidates.length; cIdx += 1) {
    const candId = candidates[cIdx]!;
    const candNode = doc.nodes[candId];
    if (!candNode || !candNode.visible || candNode.locked) continue;

    // GROUP and BOOLEAN_OP only hit via a hit non-group descendant
    if (candNode.type === 'GROUP' || candNode.type === 'BOOLEAN_OP') {
      continue;
    }

    chain.length = 0;
    let curr: SceneNode | undefined = candNode;
    let validChain = true;
    let reachedPage = false;

    while (curr) {
      if (curr.id === pageId) {
        reachedPage = true;
        break;
      }
      if (!curr.visible || curr.locked) {
        validChain = false;
        break;
      }
      if (chain.length > 0 && chain.includes(curr)) {
        validChain = false;
        break;
      }
      chain.push(curr);
      const pid: NodeId | null = curr.parentId;
      if (pid === null) {
        validChain = false;
        break;
      }
      if (pid === pageId) {
        reachedPage = true;
        break;
      }
      curr = doc.nodes[pid];
    }

    if (!validChain || !reachedPage || chain.length === 0) {
      continue;
    }

    const topChild = chain[chain.length - 1]!;
    if (!deep) {
      if (hitSet.has(topChild.id)) {
        continue;
      }
      // For non-deep queries, descendants of non-GROUP/non-BOOLEAN_OP top-level nodes do not bubble
      if (
        chain.length > 1 &&
        topChild.type !== 'GROUP' &&
        topChild.type !== 'BOOLEAN_OP'
      ) {
        continue;
      }
    }

    let parentWorld = pageWorld;
    let candLocalPt: Point | null = null;
    let chainPassed = true;

    for (let i = chain.length - 1; i >= 0; i -= 1) {
      const stepNode = chain[i]!;
      const cached = evaluatedState.get(stepNode.id);
      if (cached === null) {
        chainPassed = false;
        break;
      }
      if (cached !== undefined) {
        parentWorld = cached.world;
        if (i === 0) candLocalPt = cached.localPt;
        continue;
      }

      const world = multiplyMatrices(parentWorld, stepNode.transform);
      const inv = invertMatrix(world);
      if (!inv) {
        evaluatedState.set(stepNode.id, null);
        chainPassed = false;
        break;
      }
      const localPt = applyMatrixToPoint(inv, worldPt);

      if (isClippingContainer(stepNode)) {
        if (
          !rectContainsPoint(
            {
              x: 0,
              y: 0,
              width: stepNode.size.width,
              height: stepNode.size.height,
            },
            localPt,
            tolerance
          )
        ) {
          evaluatedState.set(stepNode.id, null);
          chainPassed = false;
          break;
        }
      }

      evaluatedState.set(stepNode.id, { world, localPt });
      parentWorld = world;
      if (i === 0) candLocalPt = localPt;
    }

    if (!chainPassed || !candLocalPt) {
      continue;
    }

    if (!hitTestLeafNode(candNode, candLocalPt, tolerance)) {
      continue;
    }

    if (!deep) {
      hitSet.add(topChild.id);
    } else {
      hitSet.add(candNode.id);
      for (let i = 1; i < chain.length; i += 1) {
        const anc = chain[i]!;
        if (anc.type === 'GROUP' || anc.type === 'BOOLEAN_OP') {
          hitSet.add(anc.id);
        }
      }
    }
  }

  if (hitSet.size <= 1) {
    return Array.from(hitSet);
  }

  const hits = Array.from(hitSet);
  const hasGetOrder = typeof spatialIndex.getOrder === 'function';
  hits.sort((a, b) => {
    if (hasGetOrder) {
      const oa = spatialIndex.getOrder(a);
      const ob = spatialIndex.getOrder(b);
      if (oa !== undefined && ob !== undefined) {
        return oa - ob;
      }
    }
    return comparePreOrderByTree(doc, pageId, a, b);
  });
  return hits;
}

export function hitTestDocument(
  doc: MatrixDocument,
  pageId: NodeId,
  worldPt: Point,
  options: HitTestOptions = {}
): NodeId[] {
  const page = doc.nodes[pageId];
  if (!page || !page.visible) {
    return [];
  }

  const deep = options.deep ?? true;
  const tolerance = options.tolerance ?? 0;

  if (options.spatialIndex) {
    return hitTestDocumentIndexed(
      doc,
      pageId,
      worldPt,
      deep,
      tolerance,
      options.spatialIndex
    );
  }

  const hits: NodeId[] = [];
  const pageWorld = getNodeWorldMatrix(doc, pageId);

  const testSubtreeForAnyHit = (
    nodeId: NodeId,
    parentWorld: Matrix2D,
    visited: Set<NodeId>
  ): boolean => {
    if (visited.has(nodeId)) return false;
    visited.add(nodeId);

    const node = doc.nodes[nodeId];
    if (!node || !node.visible || node.locked) return false;

    const world = multiplyMatrices(parentWorld, node.transform);
    const inv = invertMatrix(world);
    if (!inv) return false;
    const localPt = applyMatrixToPoint(inv, worldPt);

    if (isClippingContainer(node)) {
      if (
        !rectContainsPoint(
          { x: 0, y: 0, width: node.size.width, height: node.size.height },
          localPt,
          tolerance
        )
      ) {
        return false;
      }
    }

    if (node.type === 'GROUP' || node.type === 'BOOLEAN_OP') {
      for (const childId of node.childIds) {
        if (testSubtreeForAnyHit(childId, world, visited)) {
          return true;
        }
      }
      return false;
    }

    if (hitTestLeafNode(node, localPt, tolerance)) {
      return true;
    }

    for (const childId of node.childIds) {
      if (testSubtreeForAnyHit(childId, world, visited)) {
        return true;
      }
    }
    return false;
  };

  const visit = (
    nodeId: NodeId,
    parentWorld: Matrix2D,
    visited: Set<NodeId>
  ): boolean => {
    if (visited.has(nodeId)) return false;
    visited.add(nodeId);

    const node = doc.nodes[nodeId];
    if (!node || !node.visible || node.locked) return false;

    const world = multiplyMatrices(parentWorld, node.transform);
    const inv = invertMatrix(world);
    if (!inv) return false;
    const localPt = applyMatrixToPoint(inv, worldPt);

    if (isClippingContainer(node)) {
      if (
        !rectContainsPoint(
          { x: 0, y: 0, width: node.size.width, height: node.size.height },
          localPt,
          tolerance
        )
      ) {
        return false;
      }
    }

    if (node.type === 'GROUP' || node.type === 'BOOLEAN_OP') {
      if (!deep) {
        const subVisited = new Set(visited);
        for (const childId of node.childIds) {
          if (testSubtreeForAnyHit(childId, world, subVisited)) {
            hits.push(node.id);
            return true;
          }
        }
        return false;
      }
      const insertIdx = hits.length;
      let anyChildHit = false;
      for (const childId of node.childIds) {
        if (visit(childId, world, visited)) {
          anyChildHit = true;
        }
      }
      if (anyChildHit) {
        hits.splice(insertIdx, 0, node.id);
      }
      return anyChildHit;
    }

    const selfHit = hitTestLeafNode(node, localPt, tolerance);
    if (selfHit) {
      hits.push(node.id);
    }

    let childHit = false;
    if (deep && node.childIds.length > 0) {
      for (const childId of node.childIds) {
        if (visit(childId, world, visited)) {
          childHit = true;
        }
      }
    }

    return selfHit || childHit;
  };

  const visited = new Set<NodeId>([pageId]);
  for (const childId of page.childIds) {
    visit(childId, pageWorld, visited);
  }

  return hits;
}

function normalizeRect(r: Rect): Rect {
  const x = r.width < 0 ? r.x + r.width : r.x;
  const y = r.height < 0 ? r.y + r.height : r.y;
  return {
    x,
    y,
    width: Math.abs(r.width),
    height: Math.abs(r.height),
  };
}

function rectsIntersect(a: Rect, b: Rect): boolean {
  return (
    a.x <= b.x + b.width &&
    a.x + a.width >= b.x &&
    a.y <= b.y + b.height &&
    a.y + a.height >= b.y
  );
}

function rectContainsRect(outer: Rect, inner: Rect): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

export function queryMarqueeNodes(
  doc: MatrixDocument,
  pageId: NodeId,
  marqueeWorldRect: Rect,
  mode: MarqueeMode = 'INTERSECT'
): NodeId[] {
  const page = doc.nodes[pageId];
  if (!page || !page.visible) {
    return [];
  }

  const marquee = normalizeRect(marqueeWorldRect);
  const results: NodeId[] = [];
  const pageWorld = getNodeWorldMatrix(doc, pageId);
  const visited = new Set<NodeId>([pageId]);

  const visit = (
    nodeId: NodeId,
    parentWorld: Matrix2D,
    clipBounds: Rect | null
  ): void => {
    if (visited.has(nodeId)) return;
    visited.add(nodeId);

    const node = doc.nodes[nodeId];
    if (!node || !node.visible || node.locked) return;

    const world = multiplyMatrices(parentWorld, node.transform);
    let nodeWorldBounds = computeNodeWorldBoundsInternal(
      doc,
      nodeId,
      world,
      new Set([nodeId])
    );

    if (clipBounds) {
      const clipped = intersectRects(nodeWorldBounds, clipBounds);
      if (!clipped) {
        return;
      }
      nodeWorldBounds = clipped;
    }

    const matches =
      mode === 'CONTAIN'
        ? rectContainsRect(marquee, nodeWorldBounds)
        : rectsIntersect(marquee, nodeWorldBounds);

    if (matches) {
      results.push(node.id);
    }

    let nextClip = clipBounds;
    if (isClippingContainer(node)) {
      const ownBounds = transformRect(world, computeNodeLocalBounds(node));
      nextClip = clipBounds ? intersectRects(ownBounds, clipBounds) : ownBounds;
      if (!nextClip) return;
    }

    for (const childId of node.childIds) {
      visit(childId, world, nextClip);
    }
  };

  for (const childId of page.childIds) {
    visit(childId, pageWorld, null);
  }

  return results;
}

export { identityMatrix };
