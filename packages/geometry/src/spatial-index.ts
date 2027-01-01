import RBush, { type BBox } from 'rbush';
import type { Matrix2D, NodeId, Point, Rect } from '@vector/core-doc';
import { computeNodePaddedLocalBounds } from './bounds-and-hit.js';
import {
  getNodeWorldMatrix,
  multiplyMatrices,
  transformRect,
  type MatrixDocument,
} from './matrix.js';

export interface SpatialIndexItem extends BBox {
  nodeId: NodeId;
  order: number;
}

function accumulateScaleFactor(world: Matrix2D, currentMax: number): number {
  const sx = Math.abs(world[0]) + Math.abs(world[2]);
  const sy = Math.abs(world[1]) + Math.abs(world[3]);
  let max = currentMax;
  if (Number.isFinite(sx) && sx > max) max = sx;
  if (Number.isFinite(sy) && sy > max) max = sy;
  return max;
}

export class SpatialIndex {
  private readonly tree: RBush<SpatialIndexItem>;
  private readonly itemsById = new Map<NodeId, SpatialIndexItem>();
  private orderCounter = 0;
  private maxScaleFactor = 1;

  constructor(maxEntries = 16) {
    this.tree = new RBush<SpatialIndexItem>(maxEntries);
  }

  get size(): number {
    return this.itemsById.size;
  }

  getOrder(nodeId: NodeId): number | undefined {
    return this.itemsById.get(nodeId)?.order;
  }

  getMaxScaleFactor(): number {
    return this.maxScaleFactor;
  }

  clear(): void {
    this.tree.clear();
    this.itemsById.clear();
    this.orderCounter = 0;
    this.maxScaleFactor = 1;
  }

  rebuild(doc: MatrixDocument, pageId: NodeId): void {
    this.clear();

    const page = doc.nodes[pageId];
    if (!page || !page.visible) {
      return;
    }

    const items: SpatialIndexItem[] = [];
    const pageWorld = getNodeWorldMatrix(doc, pageId);
    const visited = new Set<NodeId>([pageId]);

    const collect = (nodeId: NodeId, parentWorld: Matrix2D): Rect | null => {
      if (visited.has(nodeId)) return null;
      visited.add(nodeId);

      const node = doc.nodes[nodeId];
      if (!node || !node.visible) return null;

      const world = multiplyMatrices(parentWorld, node.transform);
      this.maxScaleFactor = accumulateScaleFactor(world, this.maxScaleFactor);
      const itemOrder = this.orderCounter++;

      if (
        (node.type === 'GROUP' || node.type === 'BOOLEAN_OP') &&
        node.childIds.length > 0
      ) {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        let hasChildBounds = false;

        for (const childId of node.childIds) {
          const childRect = collect(childId, world);
          if (!childRect) continue;
          hasChildBounds = true;
          if (childRect.x < minX) minX = childRect.x;
          if (childRect.y < minY) minY = childRect.y;
          if (childRect.x + childRect.width > maxX) {
            maxX = childRect.x + childRect.width;
          }
          if (childRect.y + childRect.height > maxY) {
            maxY = childRect.y + childRect.height;
          }
        }

        const bounds: Rect = hasChildBounds
          ? {
              x: minX,
              y: minY,
              width: Math.max(0, maxX - minX),
              height: Math.max(0, maxY - minY),
            }
          : transformRect(world, computeNodePaddedLocalBounds(node));

        const item: SpatialIndexItem = {
          nodeId: node.id,
          minX: bounds.x,
          minY: bounds.y,
          maxX: bounds.x + bounds.width,
          maxY: bounds.y + bounds.height,
          order: itemOrder,
        };
        items.push(item);
        this.itemsById.set(node.id, item);
        return bounds;
      }

      const bounds = transformRect(world, computeNodePaddedLocalBounds(node));
      const item: SpatialIndexItem = {
        nodeId: node.id,
        minX: bounds.x,
        minY: bounds.y,
        maxX: bounds.x + bounds.width,
        maxY: bounds.y + bounds.height,
        order: itemOrder,
      };
      items.push(item);
      this.itemsById.set(node.id, item);

      for (const childId of node.childIds) {
        collect(childId, world);
      }

      return bounds;
    };

    for (const childId of page.childIds) {
      collect(childId, pageWorld);
    }

    if (items.length > 0) {
      this.tree.load(items);
    }
  }

  private computePaddedWorldBounds(
    doc: MatrixDocument,
    nodeId: NodeId,
    worldMatrix: Matrix2D,
    visited: Set<NodeId>
  ): Rect {
    const node = doc.nodes[nodeId];
    if (!node) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }

    this.maxScaleFactor = accumulateScaleFactor(
      worldMatrix,
      this.maxScaleFactor
    );

    if (
      (node.type === 'GROUP' || node.type === 'BOOLEAN_OP') &&
      node.childIds.length > 0
    ) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let hasChildBounds = false;

      for (const childId of node.childIds) {
        if (visited.has(childId)) continue;
        const child = doc.nodes[childId];
        if (!child || !child.visible) continue;
        visited.add(childId);
        const childWorld = multiplyMatrices(worldMatrix, child.transform);
        const childRect = this.computePaddedWorldBounds(
          doc,
          childId,
          childWorld,
          visited
        );
        hasChildBounds = true;
        if (childRect.x < minX) minX = childRect.x;
        if (childRect.y < minY) minY = childRect.y;
        if (childRect.x + childRect.width > maxX) {
          maxX = childRect.x + childRect.width;
        }
        if (childRect.y + childRect.height > maxY) {
          maxY = childRect.y + childRect.height;
        }
      }

      if (hasChildBounds) {
        return {
          x: minX,
          y: minY,
          width: Math.max(0, maxX - minX),
          height: Math.max(0, maxY - minY),
        };
      }
    }

    return transformRect(worldMatrix, computeNodePaddedLocalBounds(node));
  }

  upsertNode(doc: MatrixDocument, nodeId: NodeId): void {
    const existing = this.itemsById.get(nodeId);
    const preservedOrder = existing?.order;
    if (existing) {
      this.tree.remove(existing);
      this.itemsById.delete(nodeId);
    }

    const node = doc.nodes[nodeId];
    if (!node || !node.visible || node.type === 'DOCUMENT' || node.type === 'PAGE') {
      return;
    }

    // Also verify no ancestor is hidden
    let currParent = node.parentId;
    const seen = new Set<NodeId>([nodeId]);
    while (currParent !== null) {
      if (seen.has(currParent)) break;
      seen.add(currParent);
      const p = doc.nodes[currParent];
      if (!p || !p.visible) return;
      currParent = p.parentId;
    }

    const worldMatrix = getNodeWorldMatrix(doc, nodeId);
    const bounds = this.computePaddedWorldBounds(
      doc,
      nodeId,
      worldMatrix,
      new Set<NodeId>([nodeId])
    );
    const item: SpatialIndexItem = {
      nodeId,
      minX: bounds.x,
      minY: bounds.y,
      maxX: bounds.x + bounds.width,
      maxY: bounds.y + bounds.height,
      order: preservedOrder ?? this.orderCounter++,
    };
    this.itemsById.set(nodeId, item);
    this.tree.insert(item);
  }

  removeNode(nodeId: NodeId): void {
    const existing = this.itemsById.get(nodeId);
    if (!existing) return;
    this.tree.remove(existing);
    this.itemsById.delete(nodeId);
  }

  searchItems(rect: Rect): SpatialIndexItem[] {
    const minX = rect.width < 0 ? rect.x + rect.width : rect.x;
    const minY = rect.height < 0 ? rect.y + rect.height : rect.y;
    const maxX = rect.width < 0 ? rect.x : rect.x + rect.width;
    const maxY = rect.height < 0 ? rect.y : rect.y + rect.height;

    return this.tree
      .search({ minX, minY, maxX, maxY })
      .sort((a, b) => a.order - b.order);
  }

  searchRect(rect: Rect): NodeId[] {
    return this.searchItems(rect).map((item) => item.nodeId);
  }

  hitPoint(pt: Point, tolerance = 0): NodeId[] {
    return this.tree
      .search({
        minX: pt.x - tolerance,
        minY: pt.y - tolerance,
        maxX: pt.x + tolerance,
        maxY: pt.y + tolerance,
      })
      .sort((a, b) => a.order - b.order)
      .map((item) => item.nodeId);
  }
}
