import type {
  ColorRGBA,
  Matrix2D,
  Point,
  Rect,
  SceneNode,
} from '@vector/core-doc';
import {
  applyMatrixToPoint,
  computeNodeLocalBounds,
  getNodeWorldMatrix,
  type MatrixDocument,
} from '@vector/geometry';
import { worldToScreen, type ViewportCamera } from './viewport.js';

export type InteractiveHandleKind =
  | 'GRADIENT_START'
  | 'GRADIENT_END'
  | 'GRADIENT_WIDTH'
  | 'FREEFORM_POINT'
  | 'MESH_VERTEX'
  | 'WARP_POINT';

export interface InteractiveHandle {
  id: string;
  kind: InteractiveHandleKind;
  paintId?: string;
  paintIndex?: number;
  pointId?: string;
  handleIndex?: number;
  gridCol?: number;
  gridRow?: number;
  /** Normalized [0..1] coordinates inside the node's local bounds */
  normalized: Point;
  /** Node-local coordinates */
  local: Point;
  /** World coordinates */
  world: Point;
  /** Screen coordinates (equals world when camera is omitted) */
  screen: Point;
  color?: ColorRGBA;
  radius?: number;
  strength?: number;
  label?: string;
}

export interface InteractiveHandleOptions {
  doc?: MatrixDocument;
  worldMatrix?: Matrix2D;
  camera?: ViewportCamera;
  paintIndex?: number;
  includeHidden?: boolean;
}

export interface LatticeWarpGridEdge {
  fromId: string;
  toId: string;
  from: { local: Point; world: Point; screen: Point };
  to: { local: Point; world: Point; screen: Point };
}

function resolveNodeWorldMatrix(
  node: SceneNode,
  options?: InteractiveHandleOptions
): Matrix2D {
  if (options?.worldMatrix) {
    return options.worldMatrix;
  }
  if (options?.doc) {
    return getNodeWorldMatrix(options.doc, node.id);
  }
  return node.transform;
}

function resolveNodeLocalGradientBounds(node: SceneNode): Rect {
  const base = computeNodeLocalBounds(node);
  return {
    x: base.x,
    y: base.y,
    width: Math.max(1e-6, base.width || node.size.width || 1),
    height: Math.max(1e-6, base.height || node.size.height || 1),
  };
}

function makeHandleCoords(
  normalized: Point,
  bounds: Rect,
  worldMatrix: Matrix2D,
  camera?: ViewportCamera
): { local: Point; world: Point; screen: Point } {
  const local: Point = {
    x: bounds.x + normalized.x * bounds.width,
    y: bounds.y + normalized.y * bounds.height,
  };
  const world = applyMatrixToPoint(worldMatrix, local);
  const screen = camera ? worldToScreen(world, camera) : { ...world };
  return { local, world, screen };
}

/**
 * Pure descriptor helper returning local/world/screen interactive control handles
 * for linear, radial, angular, diamond, and freeform/mesh gradients on a node.
 */
export function getInteractiveGradientHandles(
  node: SceneNode,
  options?: InteractiveHandleOptions
): InteractiveHandle[] {
  const fills = node.fills;
  if (!fills || fills.length === 0) {
    return [];
  }

  const bounds = resolveNodeLocalGradientBounds(node);
  const worldMatrix = resolveNodeWorldMatrix(node, options);
  const includeHidden = options?.includeHidden ?? false;
  const handles: InteractiveHandle[] = [];

  for (let paintIndex = 0; paintIndex < fills.length; paintIndex += 1) {
    if (
      options?.paintIndex !== undefined &&
      paintIndex !== options.paintIndex
    ) {
      continue;
    }

    const paint = fills[paintIndex];
    if (!paint) continue;
    if (!includeHidden && (!paint.visible || paint.opacity <= 0)) {
      continue;
    }

    if (
      paint.type === 'GRADIENT_LINEAR' ||
      paint.type === 'GRADIENT_RADIAL' ||
      paint.type === 'GRADIENT_ANGULAR' ||
      paint.type === 'GRADIENT_DIAMOND'
    ) {
      const kinds: readonly InteractiveHandleKind[] =
        paint.type === 'GRADIENT_LINEAR'
          ? ['GRADIENT_START', 'GRADIENT_END']
          : ['GRADIENT_START', 'GRADIENT_END', 'GRADIENT_WIDTH'];
      const labels =
        paint.type === 'GRADIENT_LINEAR'
          ? ['Start', 'End']
          : ['Center', 'Radius / Angle', 'Width'];

      const firstColor = paint.stops[0]?.color;
      const lastColor = paint.stops[paint.stops.length - 1]?.color;

      for (let hIdx = 0; hIdx < kinds.length; hIdx += 1) {
        const hp = paint.handlePositions[hIdx];
        if (!hp) continue;
        const normalized: Point = { x: hp.x, y: hp.y };
        const coords = makeHandleCoords(
          normalized,
          bounds,
          worldMatrix,
          options?.camera
        );
        const color =
          hIdx === 0 ? firstColor : hIdx === 1 ? lastColor : undefined;
        handles.push({
          id: `${node.id}:grad:${paint.id}:${hIdx}`,
          kind: kinds[hIdx]!,
          paintId: paint.id,
          paintIndex,
          handleIndex: hIdx,
          normalized,
          ...coords,
          ...(color ? { color } : {}),
          label: labels[hIdx],
        });
      }
      continue;
    }

    if (paint.type === 'GRADIENT_FREEFORM') {
      for (let ptIdx = 0; ptIdx < paint.points.length; ptIdx += 1) {
        const pt = paint.points[ptIdx]!;
        const normalized: Point = { x: pt.x, y: pt.y };
        const coords = makeHandleCoords(
          normalized,
          bounds,
          worldMatrix,
          options?.camera
        );
        handles.push({
          id: `${node.id}:freeform:${paint.id}:${pt.id}`,
          kind: 'FREEFORM_POINT',
          paintId: paint.id,
          paintIndex,
          pointId: pt.id,
          handleIndex: ptIdx,
          normalized,
          ...coords,
          color: pt.color,
          radius: pt.radius,
          strength: pt.strength,
          label: `Point ${ptIdx + 1}`,
        });
      }

      if (paint.meshGrid) {
        const { cols, rows, vertices } = paint.meshGrid;
        const stride = cols + 1;
        for (let r = 0; r <= rows; r += 1) {
          for (let c = 0; c <= cols; c += 1) {
            const vIdx = r * stride + c;
            const vertex = vertices[vIdx];
            if (!vertex) continue;
            const normalized: Point = { x: vertex.x, y: vertex.y };
            const coords = makeHandleCoords(
              normalized,
              bounds,
              worldMatrix,
              options?.camera
            );
            handles.push({
              id: `${node.id}:mesh:${paint.id}:${r}:${c}`,
              kind: 'MESH_VERTEX',
              paintId: paint.id,
              paintIndex,
              handleIndex: vIdx,
              gridCol: c,
              gridRow: r,
              normalized,
              ...coords,
              color: vertex.color,
              label: `Mesh (${c}, ${r})`,
            });
          }
        }
      }
    }
  }

  return handles;
}

/**
 * Pure descriptor helper returning local/world/screen control handles
 * for a VECTOR_PATH node's WarpModifier grid.
 */
export function getLatticeWarpHandles(
  node: SceneNode,
  options?: InteractiveHandleOptions
): InteractiveHandle[] {
  if (node.type !== 'VECTOR_PATH' || !node.warpModifier) {
    return [];
  }

  const warp = node.warpModifier;
  const cols = Math.max(1, Math.round(warp.cols || 1));
  const rows = Math.max(1, Math.round(warp.rows || 1));
  const bounds = resolveNodeLocalGradientBounds(node);
  const worldMatrix = resolveNodeWorldMatrix(node, options);
  const handles: InteractiveHandle[] = [];

  for (let r = 0; r <= rows; r += 1) {
    for (let c = 0; c <= cols; c += 1) {
      const idx = r * (cols + 1) + c;
      const cp = warp.controlPoints[idx] ?? {
        x: c / cols,
        y: r / rows,
      };
      const normalized: Point = { x: cp.x, y: cp.y };
      const coords = makeHandleCoords(
        normalized,
        bounds,
        worldMatrix,
        options?.camera
      );
      handles.push({
        id: `${node.id}:warp:${r}:${c}`,
        kind: 'WARP_POINT',
        handleIndex: idx,
        gridCol: c,
        gridRow: r,
        normalized,
        ...coords,
        label: `Warp (${c}, ${r})`,
      });
    }
  }

  return handles;
}

/**
 * Pure helper returning horizontal & vertical lattice edges for rendering a warp mesh overlay.
 */
export function getLatticeWarpGridEdges(
  node: SceneNode,
  options?: InteractiveHandleOptions
): LatticeWarpGridEdge[] {
  if (node.type !== 'VECTOR_PATH' || !node.warpModifier) {
    return [];
  }
  const warp = node.warpModifier;
  const cols = Math.max(1, Math.round(warp.cols || 1));
  const rows = Math.max(1, Math.round(warp.rows || 1));
  const handles = getLatticeWarpHandles(node, options);
  if (handles.length < (cols + 1) * (rows + 1)) {
    return [];
  }

  const stride = cols + 1;
  const edges: LatticeWarpGridEdge[] = [];
  const toCoord = (h: InteractiveHandle) => ({
    local: h.local,
    world: h.world,
    screen: h.screen,
  });

  for (let r = 0; r <= rows; r += 1) {
    for (let c = 0; c <= cols; c += 1) {
      const curr = handles[r * stride + c]!;
      if (c < cols) {
        const right = handles[r * stride + (c + 1)]!;
        edges.push({
          fromId: curr.id,
          toId: right.id,
          from: toCoord(curr),
          to: toCoord(right),
        });
      }
      if (r < rows) {
        const down = handles[(r + 1) * stride + c]!;
        edges.push({
          fromId: curr.id,
          toId: down.id,
          from: toCoord(curr),
          to: toCoord(down),
        });
      }
    }
  }

  return edges;
}
