import type {
  DocOp,
  Matrix2D,
  NodeId,
  Rect,
  SceneNode,
} from '@vector/core-doc';
import {
  computeNodeLocalBounds,
  computeNodeWorldBounds,
} from './bounds-and-hit.js';
import {
  applyMatrixToPoint,
  getNodeWorldMatrix,
  identityMatrix,
  invertMatrix,
  multiplyMatrices,
  translateMatrix,
  transformRect,
  type MatrixDocument,
} from './matrix.js';
import { shapeNodeToVectorNetwork } from './vector-network.js';

export type SnapGuideKind = 'EDGE' | 'CENTER' | 'NODE' | 'PIXEL' | 'GUIDE';

export interface SnapGuide {
  axis: 'X' | 'Y';
  position: number;
  kind: SnapGuideKind;
  sourceNodeId?: NodeId;
  from: number;
  to: number;
}

export interface SnapOptions {
  snapPixel?: boolean;
  snapObjects?: boolean;
  snapNodes?: boolean;
  threshold?: number;
  precomputedTargets?: readonly SnapTarget[];
}

export interface SnapResult {
  dx: number;
  dy: number;
  guides: SnapGuide[];
}

export type AlignmentKind =
  | 'LEFT'
  | 'CENTER_H'
  | 'RIGHT'
  | 'TOP'
  | 'CENTER_V'
  | 'BOTTOM';

export type AlignToMode = 'SELECTION' | 'ARTBOARD' | 'KEY_OBJECT';

export type DistributeAxis = 'HORIZONTAL' | 'VERTICAL';

export interface SnapTarget {
  axis: 'X' | 'Y';
  position: number;
  kind: SnapGuideKind;
  sourceNodeId?: NodeId;
  spanFrom: number;
  spanTo: number;
}

export function precomputeSnapTargets(
  doc: MatrixDocument,
  pageId: NodeId,
  excludeIds: Iterable<NodeId> = [],
  options: Pick<SnapOptions, 'snapObjects' | 'snapNodes'> = {}
): SnapTarget[] {
  const excludeSet = new Set<NodeId>(excludeIds);
  return collectSnapTargets(
    doc,
    pageId,
    excludeSet,
    options.snapObjects ?? true,
    options.snapNodes ?? false
  );
}

function collectSnapTargets(
  doc: MatrixDocument,
  pageId: NodeId,
  excludeSet: Set<NodeId>,
  snapObjects: boolean,
  snapNodes: boolean
): SnapTarget[] {
  const targets: SnapTarget[] = [];
  const page = doc.nodes[pageId];
  if (!page || !page.visible) {
    return targets;
  }

  if (page.type === 'PAGE') {
    for (const guide of page.guides) {
      targets.push({
        axis: guide.axis,
        position: guide.offset,
        kind: 'GUIDE',
        spanFrom: -Infinity,
        spanTo: Infinity,
      });
    }
  }

  if (!snapObjects && !snapNodes) {
    return targets;
  }

  const pageWorld = getNodeWorldMatrix(doc, pageId);
  const visited = new Set<NodeId>([pageId]);

  const visit = (nodeId: NodeId, parentWorld: Matrix2D): void => {
    if (visited.has(nodeId)) return;
    visited.add(nodeId);

    const node = doc.nodes[nodeId];
    if (!node || !node.visible) return;

    const world = multiplyMatrices(parentWorld, node.transform);

    if (!excludeSet.has(nodeId)) {
      if (snapObjects) {
        const bounds =
          node.type === 'GROUP' || node.type === 'BOOLEAN_OP'
            ? computeNodeWorldBounds(doc, nodeId)
            : transformRect(world, computeNodeLocalBounds(node));

        const minX = bounds.x;
        const midX = bounds.x + bounds.width / 2;
        const maxX = bounds.x + bounds.width;
        const minY = bounds.y;
        const midY = bounds.y + bounds.height / 2;
        const maxY = bounds.y + bounds.height;

        targets.push(
          { axis: 'X', position: minX, kind: 'EDGE', sourceNodeId: nodeId, spanFrom: minY, spanTo: maxY },
          { axis: 'X', position: midX, kind: 'CENTER', sourceNodeId: nodeId, spanFrom: minY, spanTo: maxY },
          { axis: 'X', position: maxX, kind: 'EDGE', sourceNodeId: nodeId, spanFrom: minY, spanTo: maxY },
          { axis: 'Y', position: minY, kind: 'EDGE', sourceNodeId: nodeId, spanFrom: minX, spanTo: maxX },
          { axis: 'Y', position: midY, kind: 'CENTER', sourceNodeId: nodeId, spanFrom: minX, spanTo: maxX },
          { axis: 'Y', position: maxY, kind: 'EDGE', sourceNodeId: nodeId, spanFrom: minX, spanTo: maxX }
        );
      }

      if (snapNodes) {
        const net =
          node.type === 'VECTOR_PATH'
            ? node.network
            : node.type === 'SHAPE'
              ? shapeNodeToVectorNetwork(node)
              : null;
        if (net) {
          for (const v of net.vertices) {
            const wp = applyMatrixToPoint(world, v);
            targets.push(
              { axis: 'X', position: wp.x, kind: 'NODE', sourceNodeId: nodeId, spanFrom: wp.y, spanTo: wp.y },
              { axis: 'Y', position: wp.y, kind: 'NODE', sourceNodeId: nodeId, spanFrom: wp.x, spanTo: wp.x }
            );
          }
        }
      }
    }

    for (const childId of node.childIds) {
      visit(childId, world);
    }
  };

  for (const childId of page.childIds) {
    visit(childId, pageWorld);
  }

  return targets;
}

export function computeSnapGuides(
  doc: MatrixDocument,
  pageId: NodeId,
  movingRect: Rect,
  excludeIds: Iterable<NodeId> = [],
  options: SnapOptions = {}
): SnapResult {
  const threshold = options.threshold ?? 6;
  const snapObjects = options.snapObjects ?? true;
  const snapNodes = options.snapNodes ?? false;
  const snapPixel = options.snapPixel ?? false;

  const targets =
    options.precomputedTargets ??
    collectSnapTargets(
      doc,
      pageId,
      new Set<NodeId>(excludeIds),
      snapObjects,
      snapNodes
    );

  const movingAnchorsX = [
    movingRect.x,
    movingRect.x + movingRect.width / 2,
    movingRect.x + movingRect.width,
  ];
  const movingAnchorsY = [
    movingRect.y,
    movingRect.y + movingRect.height / 2,
    movingRect.y + movingRect.height,
  ];

  let bestDx = 0;
  let bestAbsDx = Infinity;
  let snappedX = false;

  let bestDy = 0;
  let bestAbsDy = Infinity;
  let snappedY = false;

  for (const t of targets) {
    if (t.axis === 'X') {
      for (const anchor of movingAnchorsX) {
        const delta = t.position - anchor;
        const absDelta = Math.abs(delta);
        if (absDelta <= threshold && absDelta < bestAbsDx) {
          bestAbsDx = absDelta;
          bestDx = delta;
          snappedX = true;
        }
      }
    } else {
      for (const anchor of movingAnchorsY) {
        const delta = t.position - anchor;
        const absDelta = Math.abs(delta);
        if (absDelta <= threshold && absDelta < bestAbsDy) {
          bestAbsDy = absDelta;
          bestDy = delta;
          snappedY = true;
        }
      }
    }
  }

  if (!snappedX && snapPixel) {
    const rounded = Math.round(movingRect.x);
    const delta = rounded - movingRect.x;
    if (Math.abs(delta) <= threshold) {
      bestDx = delta;
      snappedX = true;
    }
  }

  if (!snappedY && snapPixel) {
    const rounded = Math.round(movingRect.y);
    const delta = rounded - movingRect.y;
    if (Math.abs(delta) <= threshold) {
      bestDy = delta;
      snappedY = true;
    }
  }

  const shiftedRect: Rect = {
    x: movingRect.x + bestDx,
    y: movingRect.y + bestDy,
    width: movingRect.width,
    height: movingRect.height,
  };

  const shiftedAnchorsX = [
    shiftedRect.x,
    shiftedRect.x + shiftedRect.width / 2,
    shiftedRect.x + shiftedRect.width,
  ];
  const shiftedAnchorsY = [
    shiftedRect.y,
    shiftedRect.y + shiftedRect.height / 2,
    shiftedRect.y + shiftedRect.height,
  ];

  const guides: SnapGuide[] = [];
  const seenGuides = new Set<string>();

  const addGuide = (g: SnapGuide): void => {
    const key = `${g.axis}:${g.kind}:${g.position.toFixed(4)}:${g.sourceNodeId ?? ''}`;
    if (seenGuides.has(key)) return;
    seenGuides.add(key);
    guides.push(g);
  };

  let matchedObjectOrGuideX = false;
  let matchedObjectOrGuideY = false;

  for (const t of targets) {
    if (t.axis === 'X' && snappedX) {
      if (shiftedAnchorsX.some((a) => Math.abs(a - t.position) <= 1e-4)) {
        matchedObjectOrGuideX = true;
        addGuide({
          axis: 'X',
          position: t.position,
          kind: t.kind,
          ...(t.sourceNodeId ? { sourceNodeId: t.sourceNodeId } : {}),
          from: Number.isFinite(t.spanFrom)
            ? Math.min(shiftedRect.y, t.spanFrom)
            : shiftedRect.y,
          to: Number.isFinite(t.spanTo)
            ? Math.max(shiftedRect.y + shiftedRect.height, t.spanTo)
            : shiftedRect.y + shiftedRect.height,
        });
      }
    } else if (t.axis === 'Y' && snappedY) {
      if (shiftedAnchorsY.some((a) => Math.abs(a - t.position) <= 1e-4)) {
        matchedObjectOrGuideY = true;
        addGuide({
          axis: 'Y',
          position: t.position,
          kind: t.kind,
          ...(t.sourceNodeId ? { sourceNodeId: t.sourceNodeId } : {}),
          from: Number.isFinite(t.spanFrom)
            ? Math.min(shiftedRect.x, t.spanFrom)
            : shiftedRect.x,
          to: Number.isFinite(t.spanTo)
            ? Math.max(shiftedRect.x + shiftedRect.width, t.spanTo)
            : shiftedRect.x + shiftedRect.width,
        });
      }
    }
  }

  if (snapPixel && snappedX && !matchedObjectOrGuideX) {
    addGuide({
      axis: 'X',
      position: shiftedRect.x,
      kind: 'PIXEL',
      from: shiftedRect.y,
      to: shiftedRect.y + shiftedRect.height,
    });
  }

  if (snapPixel && snappedY && !matchedObjectOrGuideY) {
    addGuide({
      axis: 'Y',
      position: shiftedRect.y,
      kind: 'PIXEL',
      from: shiftedRect.x,
      to: shiftedRect.x + shiftedRect.width,
    });
  }

  return { dx: bestDx, dy: bestDy, guides };
}

function unionBounds(rects: Rect[]): Rect {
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

function findEnclosingArtboardId(
  doc: MatrixDocument,
  nodeId: NodeId
): NodeId | null {
  const visited = new Set<NodeId>();
  let fallbackFrameId: NodeId | null = null;
  let currId = doc.nodes[nodeId]?.parentId ?? null;

  while (currId !== null) {
    if (visited.has(currId)) break;
    visited.add(currId);
    const node: SceneNode | undefined = doc.nodes[currId];
    if (!node) break;
    if (node.type === 'FRAME') {
      if (node.isArtboard) return node.id;
      if (fallbackFrameId === null) fallbackFrameId = node.id;
    } else if (node.type === 'SECTION' && fallbackFrameId === null) {
      fallbackFrameId = node.id;
    }
    currId = node.parentId;
  }

  return fallbackFrameId;
}

function applyWorldDeltaToLocalTransform(
  doc: MatrixDocument,
  nodeId: NodeId,
  dx: number,
  dy: number
): Matrix2D {
  const node = doc.nodes[nodeId];
  if (!node) return identityMatrix();
  const parentWorld = node.parentId
    ? getNodeWorldMatrix(doc, node.parentId)
    : identityMatrix();
  const invParent = invertMatrix(parentWorld);
  if (!invParent) {
    return multiplyMatrices(translateMatrix(dx, dy), node.transform);
  }
  const oldWorld = multiplyMatrices(parentWorld, node.transform);
  const newWorld = multiplyMatrices(translateMatrix(dx, dy), oldWorld);
  return multiplyMatrices(invParent, newWorld);
}

export function alignNodes(
  doc: MatrixDocument,
  nodeIds: NodeId[],
  alignment: AlignmentKind,
  alignTo: AlignToMode = 'SELECTION',
  keyNodeId?: NodeId
): DocOp[] {
  const validIds: NodeId[] = [];
  const seen = new Set<NodeId>();
  for (const id of nodeIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    if (doc.nodes[id]) {
      validIds.push(id);
    }
  }

  if (validIds.length === 0) return [];
  if (alignTo === 'SELECTION' && validIds.length < 2) return [];

  const boundsById = new Map<NodeId, Rect>();
  for (const id of validIds) {
    boundsById.set(id, computeNodeWorldBounds(doc, id));
  }

  let referenceRect: Rect;
  let resolvedKeyId: NodeId | undefined;

  if (alignTo === 'KEY_OBJECT') {
    resolvedKeyId = keyNodeId && doc.nodes[keyNodeId] ? keyNodeId : validIds[0];
    referenceRect =
      boundsById.get(resolvedKeyId) ?? computeNodeWorldBounds(doc, resolvedKeyId);
  } else if (alignTo === 'ARTBOARD') {
    const artboardId = findEnclosingArtboardId(doc, validIds[0]);
    referenceRect = artboardId
      ? computeNodeWorldBounds(doc, artboardId)
      : unionBounds(Array.from(boundsById.values()));
  } else {
    referenceRect = unionBounds(Array.from(boundsById.values()));
  }

  const ops: DocOp[] = [];

  for (const id of validIds) {
    if (alignTo === 'KEY_OBJECT' && id === resolvedKeyId) continue;

    const wb = boundsById.get(id)!;
    let dx = 0;
    let dy = 0;

    switch (alignment) {
      case 'LEFT':
        dx = referenceRect.x - wb.x;
        break;
      case 'CENTER_H':
        dx =
          referenceRect.x +
          referenceRect.width / 2 -
          (wb.x + wb.width / 2);
        break;
      case 'RIGHT':
        dx = referenceRect.x + referenceRect.width - (wb.x + wb.width);
        break;
      case 'TOP':
        dy = referenceRect.y - wb.y;
        break;
      case 'CENTER_V':
        dy =
          referenceRect.y +
          referenceRect.height / 2 -
          (wb.y + wb.height / 2);
        break;
      case 'BOTTOM':
        dy = referenceRect.y + referenceRect.height - (wb.y + wb.height);
        break;
    }

    if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) {
      continue;
    }

    ops.push({
      op: 'update_node',
      nodeId: id,
      patch: {
        transform: applyWorldDeltaToLocalTransform(doc, id, dx, dy),
      },
    });
  }

  return ops;
}

export function distributeNodes(
  doc: MatrixDocument,
  nodeIds: NodeId[],
  axis: DistributeAxis,
  spacing?: number
): DocOp[] {
  const validIds: NodeId[] = [];
  const seen = new Set<NodeId>();
  for (const id of nodeIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    if (doc.nodes[id]) {
      validIds.push(id);
    }
  }

  if (spacing === undefined && validIds.length < 3) return [];
  if (spacing !== undefined && validIds.length < 2) return [];

  const items = validIds.map((id) => {
    const wb = computeNodeWorldBounds(doc, id);
    return {
      id,
      wb,
      start: axis === 'HORIZONTAL' ? wb.x : wb.y,
      size: axis === 'HORIZONTAL' ? wb.width : wb.height,
    };
  });

  items.sort((a, b) => a.start - b.start);

  let gap: number;
  if (spacing !== undefined) {
    gap = spacing;
  } else {
    const first = items[0];
    const last = items[items.length - 1];
    const totalSpan = last.start + last.size - first.start;
    const totalSize = items.reduce((acc, item) => acc + item.size, 0);
    gap = (totalSpan - totalSize) / (items.length - 1);
  }

  const ops: DocOp[] = [];
  let cursor = items[0].start + items[0].size + gap;
  const limit = spacing !== undefined ? items.length : items.length - 1;

  for (let i = 1; i < limit; i += 1) {
    const item = items[i];
    const delta = cursor - item.start;
    if (Math.abs(delta) >= 1e-9) {
      const dx = axis === 'HORIZONTAL' ? delta : 0;
      const dy = axis === 'VERTICAL' ? delta : 0;
      ops.push({
        op: 'update_node',
        nodeId: item.id,
        patch: {
          transform: applyWorldDeltaToLocalTransform(doc, item.id, dx, dy),
        },
      });
    }
    cursor += item.size + gap;
  }

  return ops;
}

export interface TidyUpOptions {
  gapX?: number;
  gapY?: number;
  columns?: number;
}

function medianValue(values: number[], fallback: number): number {
  if (values.length === 0) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return (sorted[mid - 1] + sorted[mid]) * 0.5;
}

/**
 * Recognizes row/column/grid intent and spacing from selected nodes and emits DocOps
 * to arrange them neatly with uniform horizontal and vertical gaps.
 */
export function tidyUpSelection(
  doc: MatrixDocument,
  nodeIds: NodeId[],
  options: TidyUpOptions = {}
): DocOp[] {
  const validIds: NodeId[] = [];
  const seen = new Set<NodeId>();
  for (const id of nodeIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    if (doc.nodes[id]) {
      validIds.push(id);
    }
  }

  if (validIds.length < 2) return [];

  interface TidyItem {
    id: NodeId;
    wb: Rect;
    cx: number;
    cy: number;
  }

  const items: TidyItem[] = validIds.map((id) => {
    const wb = computeNodeWorldBounds(doc, id);
    return {
      id,
      wb,
      cx: wb.x + wb.width * 0.5,
      cy: wb.y + wb.height * 0.5,
    };
  });

  // Cluster items into visual rows by vertical center proximity / Y-overlap
  const byY = [...items].sort((a, b) => a.cy - b.cy || a.wb.x - b.wb.x);
  const visualRows: TidyItem[][] = [];

  for (const item of byY) {
    const currentRow = visualRows[visualRows.length - 1];
    if (!currentRow) {
      visualRows.push([item]);
      continue;
    }

    const rowAvgCy =
      currentRow.reduce((acc, it) => acc + it.cy, 0) / currentRow.length;
    const rowAvgH =
      currentRow.reduce((acc, it) => acc + it.wb.height, 0) / currentRow.length;
    const thresholdY = Math.max(1, Math.min(rowAvgH, item.wb.height) * 0.5);

    if (Math.abs(item.cy - rowAvgCy) <= thresholdY) {
      currentRow.push(item);
    } else {
      visualRows.push([item]);
    }
  }

  for (const row of visualRows) {
    row.sort((a, b) => a.wb.x - b.wb.x || a.wb.y - b.wb.y);
  }

  const ordered = visualRows.flat();

  // Infer columns
  let columns: number;
  if (options.columns !== undefined && options.columns >= 1) {
    columns = Math.max(1, Math.min(ordered.length, Math.floor(options.columns)));
  } else if (visualRows.length === 1) {
    columns = ordered.length;
  } else if (visualRows.every((r) => r.length === 1)) {
    columns = 1;
  } else {
    columns = Math.max(...visualRows.map((r) => r.length));
  }

  // Infer gaps from existing positive spacing when not explicitly supplied
  let gapX: number;
  if (options.gapX !== undefined) {
    gapX = options.gapX;
  } else {
    const hGaps: number[] = [];
    for (const row of visualRows) {
      for (let i = 0; i < row.length - 1; i += 1) {
        const g = row[i + 1].wb.x - (row[i].wb.x + row[i].wb.width);
        if (g >= 0) hGaps.push(g);
      }
    }
    gapX = Math.round(medianValue(hGaps, 16) * 100) / 100;
  }

  let gapY: number;
  if (options.gapY !== undefined) {
    gapY = options.gapY;
  } else {
    const vGaps: number[] = [];
    for (let r = 0; r < visualRows.length - 1; r += 1) {
      const rowBottom = Math.max(
        ...visualRows[r].map((it) => it.wb.y + it.wb.height)
      );
      const nextTop = Math.min(...visualRows[r + 1].map((it) => it.wb.y));
      const g = nextTop - rowBottom;
      if (g >= 0) vGaps.push(g);
    }
    gapY = Math.round(medianValue(vGaps, 16) * 100) / 100;
  }

  // Partition into target grid rows of `columns` width
  const numRows = Math.ceil(ordered.length / columns);
  const colWidths = new Array<number>(columns).fill(0);
  const rowHeights = new Array<number>(numRows).fill(0);

  for (let idx = 0; idx < ordered.length; idx += 1) {
    const r = Math.floor(idx / columns);
    const c = idx % columns;
    const item = ordered[idx];
    if (item.wb.width > colWidths[c]) colWidths[c] = item.wb.width;
    if (item.wb.height > rowHeights[r]) rowHeights[r] = item.wb.height;
  }

  const originX = Math.min(...ordered.map((it) => it.wb.x));
  const originY = Math.min(...ordered.map((it) => it.wb.y));

  const colX = new Array<number>(columns).fill(originX);
  for (let c = 1; c < columns; c += 1) {
    colX[c] = colX[c - 1] + colWidths[c - 1] + gapX;
  }

  const rowY = new Array<number>(numRows).fill(originY);
  for (let r = 1; r < numRows; r += 1) {
    rowY[r] = rowY[r - 1] + rowHeights[r - 1] + gapY;
  }

  const ops: DocOp[] = [];
  for (let idx = 0; idx < ordered.length; idx += 1) {
    const r = Math.floor(idx / columns);
    const c = idx % columns;
    const item = ordered[idx];
    const dx = colX[c] - item.wb.x;
    const dy = rowY[r] - item.wb.y;
    if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) continue;

    ops.push({
      op: 'update_node',
      nodeId: item.id,
      patch: {
        transform: applyWorldDeltaToLocalTransform(doc, item.id, dx, dy),
      },
    });
  }

  return ops;
}
