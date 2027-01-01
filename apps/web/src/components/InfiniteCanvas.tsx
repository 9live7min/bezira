import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Pin, Send, Trash2, X } from 'lucide-react';
import {
  createBaseNodeFields,
  createNodeId,
  type AiAnnotationItem,
  type ColorRGBA,
  type DocOp,
  type DocumentState,
  type FrameNode,
  type Matrix2D,
  type NodeId,
  type Paint,
  type Point,
  type Rect,
  type SceneNode,
  type TextNode,
  type VectorNetwork,
  type VectorPathNode,
  type VectorSegment,
  type VectorVertex,
} from '@vector/core-doc';
import {
  applyMatrixToPoint,
  composeMatrix,
  computeNodeLocalBounds,
  computeNodeWorldBounds,
  computeSnapGuides,
  decomposeMatrix,
  deleteVertexPreserveShape,
  getNodeWorldMatrix,
  getVectorNetworkBounds,
  hitTestDocument,
  identityMatrix,
  insertVertexOnSegment,
  invertMatrix,
  multiplyMatrices,
  precomputeSnapTargets,
  queryMarqueeNodes,
  simplifyVectorNetwork,
  transformVectorNetwork,
  translateMatrix,
  type SnapGuide,
  type SnapTarget,
} from '@vector/geometry';
import {
  getInteractiveGradientHandles,
  getLatticeWarpGridEdges,
  getLatticeWarpHandles,
  renderDocumentToContext,
  screenToWorld,
  worldToScreen,
  zoomAtPoint,
  type CanvasRenderContext,
  type InteractiveHandle,
} from '@vector/renderer';
import {
  buildCreateShapeOp,
  useEditorStore,
  type CanvasScreenshotRequest,
  type CanvasScreenshotResult,
} from '../store/editor-store.js';
import {
  canReparentNode,
  convertWorldTransformToParentLocal,
  filterCanvasMarqueeHits,
  findEnclosingArtboardId,
  hitTestArtboardTitleLabel,
  pruneDescendantNodeIds,
  resolveCanvasHitTarget,
} from '../store/reparent-helpers.js';
import { ContextMenu, type ContextMenuState } from './ContextMenu.js';

type HandleKind = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'rotate';

interface PenDraftVertex {
  x: number;
  y: number;
  handleOut?: Point;
}

type PathHandleRef = {
  segmentId: string;
  which: 'tangentStart' | 'tangentEnd';
  vertexId: string;
};

type InteractionState =
  | { kind: 'idle' }
  | { kind: 'pan'; startScreen: Point; startPanX: number; startPanY: number }
  | {
      kind: 'marquee';
      startWorld: Point;
      currentWorld: Point;
      mode: 'select' | 'zoom';
      additive: boolean;
    }
  | {
      kind: 'move';
      startWorld: Point;
      currentDelta: Point;
      nodeIds: NodeId[];
      initialBounds: Rect;
      initialTransforms: Map<NodeId, Matrix2D>;
      snapGuides: SnapGuide[];
      snapTargets: SnapTarget[] | null;
      hoverTargetArtboardId: NodeId | null;
      suspendReparent: boolean;
      excludeSet: Set<NodeId>;
    }
  | {
      kind: 'resize';
      handle: Exclude<HandleKind, 'rotate'>;
      startWorld: Point;
      initialBounds: Rect;
      currentBounds: Rect;
      nodeId: NodeId;
      initialSize: { width: number; height: number };
      initialTransform: Matrix2D;
    }
  | {
      kind: 'rotate';
      nodeId: NodeId;
      centerWorld: Point;
      startAngle: number;
      currentDeltaAngle: number;
      initialTransform: Matrix2D;
      initialSize: { width: number; height: number };
    }
  | {
      kind: 'create';
      tool:
        | 'FRAME'
        | 'RECTANGLE'
        | 'ELLIPSE'
        | 'POLYGON'
        | 'STAR'
        | 'LINE'
        | 'ARROW'
        | 'TEXT';
      startWorld: Point;
      currentWorld: Point;
    }
  | {
      kind: 'pen-drag-handle';
      vertexIndex: number;
    }
  | {
      kind: 'pencil';
      points: Point[];
    }
  | {
      kind: 'drag-overlay-handle';
      nodeId: NodeId;
      handle: InteractiveHandle;
      currentNorm: Point;
    }
  | {
      kind: 'drag-path-vertex';
      nodeId: NodeId;
      vertexId: string;
      startLocal: Point;
      initialNetwork: VectorNetwork;
      currentNetwork: VectorNetwork;
    }
  | {
      kind: 'drag-path-tangent';
      nodeId: NodeId;
      ref: PathHandleRef;
      initialNetwork: VectorNetwork;
      currentNetwork: VectorNetwork;
    };

function getCanvasPointerPos(
  canvas: HTMLCanvasElement,
  clientX: number,
  clientY: number
): Point {
  const rect = canvas.getBoundingClientRect();
  return {
    x: clientX - rect.left,
    y: clientY - rect.top,
  };
}

function getSelectionBounds(doc: DocumentState, ids: NodeId[]): Rect | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let count = 0;

  for (const id of ids) {
    if (!doc.nodes[id]) continue;
    const b = computeNodeWorldBounds(doc, id);
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.width);
    maxY = Math.max(maxY, b.y + b.height);
    count += 1;
  }
  if (count === 0 || !Number.isFinite(minX)) return null;
  return {
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

function getHandlePositions(
  bounds: Rect,
  zoom: number
): Array<{ kind: HandleKind; worldPt: Point; cursor: string }> {
  const x0 = bounds.x;
  const x1 = bounds.x + bounds.width * 0.5;
  const x2 = bounds.x + bounds.width;
  const y0 = bounds.y;
  const y1 = bounds.y + bounds.height * 0.5;
  const y2 = bounds.y + bounds.height;

  return [
    { kind: 'nw', worldPt: { x: x0, y: y0 }, cursor: 'nwse-resize' },
    { kind: 'n', worldPt: { x: x1, y: y0 }, cursor: 'ns-resize' },
    { kind: 'ne', worldPt: { x: x2, y: y0 }, cursor: 'nesw-resize' },
    { kind: 'e', worldPt: { x: x2, y: y1 }, cursor: 'ew-resize' },
    { kind: 'se', worldPt: { x: x2, y: y2 }, cursor: 'nwse-resize' },
    { kind: 's', worldPt: { x: x1, y: y2 }, cursor: 'ns-resize' },
    { kind: 'sw', worldPt: { x: x0, y: y2 }, cursor: 'nesw-resize' },
    { kind: 'w', worldPt: { x: x0, y: y1 }, cursor: 'ew-resize' },
    {
      kind: 'rotate',
      worldPt: { x: x1, y: y0 - 22 / Math.max(0.1, zoom) },
      cursor: 'grab',
    },
  ];
}

function hitTestHandle(
  bounds: Rect,
  screenPt: Point,
  camera: { panX: number; panY: number; zoom: number }
): { kind: HandleKind; cursor: string } | null {
  const handles = getHandlePositions(bounds, camera.zoom);
  const hitRadius = 7;
  for (const h of handles) {
    const hs = worldToScreen(h.worldPt, camera);
    if (Math.hypot(screenPt.x - hs.x, screenPt.y - hs.y) <= hitRadius) {
      return { kind: h.kind, cursor: h.cursor };
    }
  }
  return null;
}

function applyWorldDeltaToTransform(
  doc: DocumentState,
  nodeId: NodeId,
  baseTransform: Matrix2D,
  dx: number,
  dy: number
): Matrix2D {
  const node = doc.nodes[nodeId];
  if (!node) return baseTransform;
  const parentWorld = node.parentId
    ? getNodeWorldMatrix(doc, node.parentId)
    : identityMatrix();
  const invParent = invertMatrix(parentWorld);
  if (!invParent) {
    return multiplyMatrices(translateMatrix(dx, dy), baseTransform);
  }
  const oldWorld = multiplyMatrices(parentWorld, baseTransform);
  const newWorld = multiplyMatrices(translateMatrix(dx, dy), oldWorld);
  return multiplyMatrices(invParent, newWorld);
}

function computeResizedRect(
  initial: Rect,
  handle: Exclude<HandleKind, 'rotate'>,
  dx: number,
  dy: number,
  keepAspect: boolean
): Rect {
  let x0 = initial.x;
  let y0 = initial.y;
  let x1 = initial.x + initial.width;
  let y1 = initial.y + initial.height;

  if (handle.includes('w')) x0 = Math.min(x1 - 2, x0 + dx);
  if (handle.includes('e')) x1 = Math.max(x0 + 2, x1 + dx);
  if (handle.includes('n')) y0 = Math.min(y1 - 2, y0 + dy);
  if (handle.includes('s')) y1 = Math.max(y0 + 2, y1 + dy);

  let w = Math.max(2, x1 - x0);
  let h = Math.max(2, y1 - y0);

  if (keepAspect && initial.width > 0 && initial.height > 0) {
    const aspect = initial.width / initial.height;
    if (w / h > aspect) {
      w = h * aspect;
    } else {
      h = w / aspect;
    }
    if (handle.includes('w')) x0 = x1 - w;
    if (handle.includes('n')) y0 = y1 - h;
  }

  return { x: x0, y: y0, width: w, height: h };
}

function chooseRulerStep(zoom: number): { major: number; minor: number } {
  const targetPx = 80;
  const rawWorld = targetPx / Math.max(0.02, zoom);
  const pow10 = Math.pow(10, Math.floor(Math.log10(rawWorld)));
  const norm = rawWorld / pow10;
  let major = pow10;
  if (norm >= 5) major = 5 * pow10;
  else if (norm >= 2) major = 2 * pow10;
  return { major, minor: major / 5 };
}

function supportsInteractiveWarpHandles(
  node: SceneNode | undefined
): boolean {
  if (!node || node.type !== 'VECTOR_PATH' || !node.warpModifier) return false;
  return (
    node.warpModifier.kind === 'FREEFORM_LATTICE' ||
    node.warpModifier.kind === 'PERSPECTIVE'
  );
}

function scaleVectorNetworkToSize(
  network: VectorNetwork,
  oldSize: { width: number; height: number },
  newSize: { width: number; height: number }
): VectorNetwork {
  const sx = oldSize.width > 1e-4 ? newSize.width / oldSize.width : 1;
  const sy = oldSize.height > 1e-4 ? newSize.height / oldSize.height : 1;
  if (Math.abs(sx - 1) < 1e-6 && Math.abs(sy - 1) < 1e-6) return network;
  return {
    vertices: network.vertices.map((v) => ({
      ...v,
      x: v.x * sx,
      y: v.y * sy,
    })),
    segments: network.segments.map((s) => ({
      ...s,
      ...(s.tangentStart
        ? { tangentStart: { x: s.tangentStart.x * sx, y: s.tangentStart.y * sy } }
        : {}),
      ...(s.tangentEnd
        ? { tangentEnd: { x: s.tangentEnd.x * sx, y: s.tangentEnd.y * sy } }
        : {}),
    })),
    regions: network.regions.map((r) => ({
      fillRule: r.fillRule,
      loops: r.loops.map((l) => [...l]),
    })),
  };
}

function applyInteractiveHandleUpdateToNode(
  node: DocumentState['nodes'][string],
  handle: InteractiveHandle,
  norm: Point
): Partial<VectorPathNode> | null {
  if (handle.kind === 'WARP_POINT') {
    if (node.type !== 'VECTOR_PATH' || !node.warpModifier) return null;
    const idx = handle.handleIndex ?? 0;
    const nextPts = node.warpModifier.controlPoints.map((p, i) =>
      i === idx ? { x: norm.x, y: norm.y } : p
    );
    return {
      warpModifier: {
        ...node.warpModifier,
        controlPoints: nextPts,
      },
    };
  }

  const paintIdx = handle.paintIndex ?? 0;
  const paint = node.fills[paintIdx];
  if (!paint) return null;

  let nextPaint: Paint = paint;
  if (
    (handle.kind === 'GRADIENT_START' ||
      handle.kind === 'GRADIENT_END' ||
      handle.kind === 'GRADIENT_WIDTH') &&
    (paint.type === 'GRADIENT_LINEAR' ||
      paint.type === 'GRADIENT_RADIAL' ||
      paint.type === 'GRADIENT_ANGULAR' ||
      paint.type === 'GRADIENT_DIAMOND')
  ) {
    const hIdx = handle.handleIndex ?? 0;
    const nextHandles = [...paint.handlePositions] as [Point, Point, Point];
    nextHandles[hIdx] = { x: norm.x, y: norm.y };
    nextPaint = { ...paint, handlePositions: nextHandles };
  } else if (
    handle.kind === 'FREEFORM_POINT' &&
    paint.type === 'GRADIENT_FREEFORM'
  ) {
    const ptId = handle.pointId;
    nextPaint = {
      ...paint,
      points: paint.points.map((pt) =>
        pt.id === ptId ? { ...pt, x: norm.x, y: norm.y } : pt
      ),
    };
  } else if (
    handle.kind === 'MESH_VERTEX' &&
    paint.type === 'GRADIENT_FREEFORM' &&
    paint.meshGrid
  ) {
    const vIdx = handle.handleIndex ?? 0;
    nextPaint = {
      ...paint,
      meshGrid: {
        ...paint.meshGrid,
        vertices: paint.meshGrid.vertices.map((v, i) =>
          i === vIdx ? { ...v, x: norm.x, y: norm.y } : v
        ),
      },
    };
  }

  const nextFills = node.fills.map((f, i) => (i === paintIdx ? nextPaint : f));
  return { fills: nextFills };
}

function updateTangentWithMirroring(
  network: VectorNetwork,
  ref: PathHandleRef,
  newOffset: Point,
  breakMirror: boolean
): VectorNetwork {
  const cloned: VectorNetwork = {
    vertices: network.vertices.map((v) => ({ ...v })),
    segments: network.segments.map((s) => ({
      ...s,
      ...(s.tangentStart ? { tangentStart: { ...s.tangentStart } } : {}),
      ...(s.tangentEnd ? { tangentEnd: { ...s.tangentEnd } } : {}),
    })),
    regions: network.regions.map((r) => ({
      fillRule: r.fillRule,
      loops: r.loops.map((l) => [...l]),
    })),
  };

  const targetSeg = cloned.segments.find((s) => s.id === ref.segmentId);
  const vertex = cloned.vertices.find((v) => v.id === ref.vertexId);
  if (!targetSeg || !vertex) return cloned;

  targetSeg[ref.which] = { x: newOffset.x, y: newOffset.y };

  if (breakMirror) {
    vertex.handleMirroring = 'NONE';
    return cloned;
  }

  if (vertex.handleMirroring === 'NONE') {
    return cloned;
  }

  const len = Math.hypot(newOffset.x, newOffset.y);
  if (len <= 1e-6) return cloned;
  const ux = -newOffset.x / len;
  const uy = -newOffset.y / len;

  for (const seg of cloned.segments) {
    if (seg.id === ref.segmentId) {
      // Check if closed loop self-mirrors opposite end? Skip same slot.
      continue;
    }
    if (seg.start === vertex.id) {
      const prevLen = seg.tangentStart
        ? Math.hypot(seg.tangentStart.x, seg.tangentStart.y)
        : len;
      const targetLen =
        vertex.handleMirroring === 'ANGLE_AND_LENGTH' ? len : prevLen;
      seg.tangentStart = { x: ux * targetLen, y: uy * targetLen };
    } else if (seg.end === vertex.id) {
      const prevLen = seg.tangentEnd
        ? Math.hypot(seg.tangentEnd.x, seg.tangentEnd.y)
        : len;
      const targetLen =
        vertex.handleMirroring === 'ANGLE_AND_LENGTH' ? len : prevLen;
      seg.tangentEnd = { x: ux * targetLen, y: uy * targetLen };
    }
  }

  return cloned;
}

function colorRgbaToHex(c: ColorRGBA): string {
  const toHex = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v * 255)))
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
  return `#${toHex(c.r)}${toHex(c.g)}${toHex(c.b)}`;
}

interface RedlineSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  dist: number;
  guides?: Array<{ x1: number; y1: number; x2: number; y2: number }>;
}

function computeRedlineSegments(sel: Rect, target: Rect): RedlineSegment[] {
  const out: RedlineSegment[] = [];
  const selRight = sel.x + sel.width;
  const selBottom = sel.y + sel.height;
  const tgtRight = target.x + target.width;
  const tgtBottom = target.y + target.height;
  const selMidX = sel.x + sel.width * 0.5;
  const selMidY = sel.y + sel.height * 0.5;

  const isSelInsideTarget =
    sel.x >= target.x - 1 &&
    sel.y >= target.y - 1 &&
    selRight <= tgtRight + 1 &&
    selBottom <= tgtBottom + 1;

  if (isSelInsideTarget) {
    const leftDist = Math.max(0, sel.x - target.x);
    const rightDist = Math.max(0, tgtRight - selRight);
    const topDist = Math.max(0, sel.y - target.y);
    const bottomDist = Math.max(0, tgtBottom - selBottom);
    if (leftDist > 0.5) {
      out.push({ x1: target.x, y1: selMidY, x2: sel.x, y2: selMidY, dist: leftDist });
    }
    if (rightDist > 0.5) {
      out.push({ x1: selRight, y1: selMidY, x2: tgtRight, y2: selMidY, dist: rightDist });
    }
    if (topDist > 0.5) {
      out.push({ x1: selMidX, y1: target.y, x2: selMidX, y2: sel.y, dist: topDist });
    }
    if (bottomDist > 0.5) {
      out.push({ x1: selMidX, y1: selBottom, x2: selMidX, y2: tgtBottom, dist: bottomDist });
    }
    return out;
  }

  // Horizontal gap when disjoint on X
  const overlapY0 = Math.max(sel.y, target.y);
  const overlapY1 = Math.min(selBottom, tgtBottom);
  const lineY = overlapY1 > overlapY0 ? (overlapY0 + overlapY1) * 0.5 : selMidY;

  if (selRight < target.x - 0.5) {
    const guides =
      overlapY1 <= overlapY0
        ? [
            {
              x1: target.x,
              y1: lineY < target.y ? lineY : tgtBottom,
              x2: target.x,
              y2: lineY < target.y ? target.y : lineY,
            },
          ]
        : undefined;
    out.push({
      x1: selRight,
      y1: lineY,
      x2: target.x,
      y2: lineY,
      dist: target.x - selRight,
      ...(guides ? { guides } : {}),
    });
  } else if (tgtRight < sel.x - 0.5) {
    const guides =
      overlapY1 <= overlapY0
        ? [
            {
              x1: tgtRight,
              y1: lineY < target.y ? lineY : tgtBottom,
              x2: tgtRight,
              y2: lineY < target.y ? target.y : lineY,
            },
          ]
        : undefined;
    out.push({
      x1: tgtRight,
      y1: lineY,
      x2: sel.x,
      y2: lineY,
      dist: sel.x - tgtRight,
      ...(guides ? { guides } : {}),
    });
  }

  // Vertical gap when disjoint on Y
  const overlapX0 = Math.max(sel.x, target.x);
  const overlapX1 = Math.min(selRight, tgtRight);
  const lineX = overlapX1 > overlapX0 ? (overlapX0 + overlapX1) * 0.5 : selMidX;

  if (selBottom < target.y - 0.5) {
    const guides =
      overlapX1 <= overlapX0
        ? [
            {
              x1: lineX < target.x ? lineX : tgtRight,
              y1: target.y,
              x2: lineX < target.x ? target.x : lineX,
              y2: target.y,
            },
          ]
        : undefined;
    out.push({
      x1: lineX,
      y1: selBottom,
      x2: lineX,
      y2: target.y,
      dist: target.y - selBottom,
      ...(guides ? { guides } : {}),
    });
  } else if (tgtBottom < sel.y - 0.5) {
    const guides =
      overlapX1 <= overlapX0
        ? [
            {
              x1: lineX < target.x ? lineX : tgtRight,
              y1: tgtBottom,
              x2: lineX < target.x ? target.x : lineX,
              y2: tgtBottom,
            },
          ]
        : undefined;
    out.push({
      x1: lineX,
      y1: tgtBottom,
      x2: lineX,
      y2: sel.y,
      dist: sel.y - tgtBottom,
      ...(guides ? { guides } : {}),
    });
  }

  // Overlapping without containment: show nearest edge offsets
  if (out.length === 0) {
    const leftDiff = Math.abs(sel.x - target.x);
    const topDiff = Math.abs(sel.y - target.y);
    if (leftDiff > 0.5) {
      out.push({
        x1: Math.min(sel.x, target.x),
        y1: selMidY,
        x2: Math.max(sel.x, target.x),
        y2: selMidY,
        dist: leftDiff,
      });
    }
    if (topDiff > 0.5) {
      out.push({
        x1: selMidX,
        y1: Math.min(sel.y, target.y),
        x2: selMidX,
        y2: Math.max(sel.y, target.y),
        dist: topDiff,
      });
    }
  }

  return out;
}

export const InfiniteCanvas: React.FC = () => {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rulerHRef = useRef<HTMLCanvasElement>(null);
  const rulerVRef = useRef<HTMLCanvasElement>(null);

  const interactionRef = useRef<InteractionState>({ kind: 'idle' });
  const penDraftRef = useRef<PenDraftVertex[]>([]);
  const penCursorWorldRef = useRef<Point | null>(null);
  const spaceDownRef = useRef(false);
  const altDownRef = useRef(false);
  const hoverScreenPtRef = useRef<Point | null>(null);
  const eyedropperSampleRef = useRef<{
    screenPt: Point;
    color: ColorRGBA;
    hex: string;
    patchPixels: Uint8ClampedArray | null;
    patchSize: number;
  } | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const pendingRenderRef = useRef<{
    cursorScreen: Point | null;
    fullRender: boolean;
  } | null>(null);
  const lastCursorSyncTsRef = useRef(0);
  const wheelSyncTimerRef = useRef<number | null>(null);
  const cursorStyleRef = useRef('default');

  const [cursorStyle, setCursorStyleState] = useState('default');
  const setCursorStyle = useCallback((next: string) => {
    if (cursorStyleRef.current === next) return;
    cursorStyleRef.current = next;
    setCursorStyleState(next);
  }, []);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [activePinId, setActivePinId] = useState<string | null>(null);
  const [inlineTextEdit, setInlineTextEdit] = useState<{
    nodeId: NodeId;
    text: string;
    screenRect: Rect;
    fontSize: number;
  } | null>(null);

  const { t } = useTranslation();
  const docRevision = useEditorStore((s) => s.docRevision);
  const activeTabId = useEditorStore((s) => s.activeTabId);
  const activeTool = useEditorStore((s) => s.activeTool);
  const theme = useEditorStore((s) => s.theme);
  const showGrid = useEditorStore((s) => s.showGrid);
  const showLayoutGrids = useEditorStore((s) => s.showLayoutGrids);
  const showRulers = useEditorStore((s) => s.showRulers);
  const showGuides = useEditorStore((s) => s.showGuides);
  const snapObjects = useEditorStore((s) => s.snapObjects);
  const snapPixel = useEditorStore((s) => s.snapPixel);
  const softProofConfig = useEditorStore((s) => s.softProofConfig);
  const editingPathNodeId = useEditorStore((s) => s.editingPathNodeId);
  const selectedVertexIds = useEditorStore((s) => s.selectedVertexIds);
  const liveNodePatches = useEditorStore((s) => s.liveNodePatches);

  const getActiveTab = useEditorStore((s) => s.getActiveTab);
  const setCamera = useEditorStore((s) => s.setCamera);
  const setViewportSize = useEditorStore((s) => s.setViewportSize);
  const setSelection = useEditorStore((s) => s.setSelection);
  const toggleSelectNode = useEditorStore((s) => s.toggleSelectNode);
  const setTool = useEditorStore((s) => s.setTool);
  const dispatchTx = useEditorStore((s) => s.dispatchTx);
  const setCursorWorld = useEditorStore((s) => s.setCursorWorld);
  const registerCanvasCapture = useEditorStore((s) => s.registerCanvasCapture);
  const setEditingPathNodeId = useEditorStore((s) => s.setEditingPathNodeId);
  const setSelectedVertexIds = useEditorStore((s) => s.setSelectedVertexIds);
  const recordTransformDelta = useEditorStore((s) => s.recordTransformDelta);
  const locale = useEditorStore((s) => s.locale);
  const getImageLoaderForTab = useEditorStore((s) => s.getImageLoaderForTab);
  const importImageBytes = useEditorStore((s) => s.importImageBytes);
  const importSvgText = useEditorStore((s) => s.importSvgText);
  const openDocumentFromGfxProj = useEditorStore(
    (s) => s.openDocumentFromGfxProj
  );
  const resolveAiAnnotation = useEditorStore((s) => s.resolveAiAnnotation);
  const reopenAiAnnotation = useEditorStore((s) => s.reopenAiAnnotation);
  const deleteAiAnnotation = useEditorStore((s) => s.deleteAiAnnotation);
  const setShowAiSidebar = useEditorStore((s) => s.setShowAiSidebar);
  const setAiSidebarTab = useEditorStore((s) => s.setAiSidebarTab);
  const setAiRunDraft = useEditorStore((s) => s.setAiRunDraft);
  const showToast = useEditorStore((s) => s.showToast);
  const jumpToSourceArtboard = useEditorStore((s) => s.jumpToSourceArtboard);

  const commitPenPath = useCallback(
    (closePath: boolean) => {
      const pts = penDraftRef.current;
      penDraftRef.current = [];
      penCursorWorldRef.current = null;
      if (pts.length < 2) return;

      const tab = getActiveTab();
      const doc = tab.store.getState();
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const p of pts) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
      }

      const vertices: VectorVertex[] = pts.map((p, idx) => ({
        id: `v_${idx}`,
        x: p.x - minX,
        y: p.y - minY,
        handleMirroring: p.handleOut ? 'ANGLE_AND_LENGTH' : 'NONE',
      }));

      const segments: VectorSegment[] = [];
      const segCount = closePath ? pts.length : pts.length - 1;
      for (let i = 0; i < segCount; i += 1) {
        const nextIdx = (i + 1) % pts.length;
        const p0 = pts[i]!;
        const p1 = pts[nextIdx]!;
        const tangentStart = p0.handleOut ? { ...p0.handleOut } : undefined;
        const tangentEnd = p1.handleOut
          ? { x: -p1.handleOut.x, y: -p1.handleOut.y }
          : undefined;
        segments.push({
          id: `s_${i}`,
          start: `v_${i}`,
          end: `v_${nextIdx}`,
          ...(tangentStart ? { tangentStart } : {}),
          ...(tangentEnd ? { tangentEnd } : {}),
        });
      }

      const pathId = createNodeId();
      const worldRect: Rect = {
        x: minX,
        y: minY,
        width: Math.max(1, maxX - minX),
        height: Math.max(1, maxY - minY),
      };
      const enclosingId = findEnclosingArtboardId(
        doc,
        tab.activePageId,
        worldRect
      );
      const targetParentId = enclosingId ?? tab.activePageId;
      const localTransform = convertWorldTransformToParentLocal(
        doc,
        targetParentId,
        [1, 0, 0, 1, minX, minY]
      );
      const defaultStrokeColor =
        theme === 'light'
          ? { r: 0.09, g: 0.11, b: 0.16, a: 1 }
          : { r: 0.92, g: 0.94, b: 0.98, a: 1 };
      const node: VectorPathNode = {
        ...createBaseNodeFields('VECTOR_PATH', {
          id: pathId,
          name: locale === 'zh-CN' ? '路径' : 'Path',
          parentId: targetParentId,
          transform: localTransform,
          size: {
            width: Math.max(1, maxX - minX),
            height: Math.max(1, maxY - minY),
          },
          fills: closePath
            ? [
                {
                  id: createNodeId(),
                  type: 'SOLID',
                  visible: true,
                  opacity: 1,
                  blendMode: 'NORMAL',
                  color: { r: 0.05, g: 0.6, b: 1, a: 1 },
                },
              ]
            : [],
          strokes: [
            {
              id: createNodeId(),
              visible: true,
              weight: 2,
              align: 'CENTER',
              cap: 'ROUND',
              join: 'ROUND',
              miterLimit: 4,
              dashPattern: [],
              dashOffset: 0,
              paints: [
                {
                  id: createNodeId(),
                  type: 'SOLID',
                  visible: true,
                  opacity: 1,
                  blendMode: 'NORMAL',
                  color: defaultStrokeColor,
                },
              ],
            },
          ],
        }),
        network: {
          vertices,
          segments,
          regions: closePath
            ? [{ fillRule: 'nonzero', loops: [segments.map((s) => s.id)] }]
            : [],
        },
        fillRule: 'nonzero',
      };

      const res = dispatchTx(
        [{ op: 'create_node', parentId: targetParentId, node }],
        'Create Vector Path'
      );
      if (res.ok) {
        setSelection([pathId]);
        setTool('SELECT');
      }
    },
    [dispatchTx, getActiveTab, locale, setSelection, setTool, theme]
  );

  const drawRulers = useCallback(
    (
      camera: { panX: number; panY: number; zoom: number },
      cursorScreen: Point | null
    ) => {
      if (!showRulers) return;
      const dpr = window.devicePixelRatio || 1;
      const { major, minor } = chooseRulerStep(camera.zoom);
      const isLight = theme === 'light';
      const bg = isLight ? '#fafbfc' : '#1c1d23';
      const tickColor = isLight ? '#cbd5e1' : '#444756';
      const textColor = isLight ? '#64748b' : '#8a92a4';
      const markerColor = '#0d99ff';

      const host = hostRef.current;
      const hostW = host ? host.clientWidth : 0;
      const hostH = host ? host.clientHeight : 0;

      const hCanvas = rulerHRef.current;
      if (hCanvas) {
        const w = Math.max(0, hostW > 20 ? hostW - 20 : hCanvas.clientWidth);
        const h = 20;
        if (w > 0 && h > 0) {
          const targetW = Math.round(w * dpr);
          const targetH = Math.round(h * dpr);
          if (hCanvas.width !== targetW || hCanvas.height !== targetH) {
            hCanvas.width = targetW;
            hCanvas.height = targetH;
          }
          const ctx = hCanvas.getContext('2d');
          if (ctx) {
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.fillStyle = bg;
            ctx.fillRect(0, 0, w, h);

            const worldStart = (-camera.panX + 20) / camera.zoom;
            const worldEnd = (w + 20 - camera.panX) / camera.zoom;
            const firstTick = Math.floor(worldStart / minor) * minor;

            ctx.strokeStyle = tickColor;
            ctx.fillStyle = textColor;
            ctx.font = '500 9px Inter, "Segoe UI", system-ui, sans-serif';
            ctx.textBaseline = 'top';

            // Batch all ruler tick lines into a single GPU stroke call
            ctx.beginPath();
            const majorLabels: Array<{ x: number; text: string }> = [];
            const maxTicks = 600;
            let ticks = 0;
            for (let wx = firstTick; wx <= worldEnd && ticks < maxTicks; wx += minor, ticks += 1) {
              const sx = wx * camera.zoom + camera.panX - 20;
              const isMajor =
                Math.abs(Math.round(wx / major) * major - wx) < minor * 0.05;
              const rx = Math.round(sx) + 0.5;
              ctx.moveTo(rx, isMajor ? 2 : 12);
              ctx.lineTo(rx, h);
              if (isMajor) {
                majorLabels.push({ x: sx + 3, text: String(Math.round(wx)) });
              }
            }
            ctx.stroke();

            for (let i = 0; i < majorLabels.length; i += 1) {
              const lbl = majorLabels[i]!;
              ctx.fillText(lbl.text, lbl.x, 2);
            }

            if (cursorScreen) {
              const cx = cursorScreen.x - 20;
              ctx.strokeStyle = markerColor;
              ctx.beginPath();
              ctx.moveTo(cx, 0);
              ctx.lineTo(cx, h);
              ctx.stroke();
            }
          }
        }
      }

      const vCanvas = rulerVRef.current;
      if (vCanvas) {
        const w = 20;
        const h = Math.max(0, hostH > 20 ? hostH - 20 : vCanvas.clientHeight);
        if (w > 0 && h > 0) {
          const targetW = Math.round(w * dpr);
          const targetH = Math.round(h * dpr);
          if (vCanvas.width !== targetW || vCanvas.height !== targetH) {
            vCanvas.width = targetW;
            vCanvas.height = targetH;
          }
          const ctx = vCanvas.getContext('2d');
          if (ctx) {
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.fillStyle = bg;
            ctx.fillRect(0, 0, w, h);

            const worldStart = (-camera.panY + 20) / camera.zoom;
            const worldEnd = (h + 20 - camera.panY) / camera.zoom;
            const firstTick = Math.floor(worldStart / minor) * minor;

            ctx.strokeStyle = tickColor;
            ctx.fillStyle = textColor;
            ctx.font = '500 9px Inter, "Segoe UI", system-ui, sans-serif';

            ctx.beginPath();
            const majorLabels: Array<{ y: number; text: string }> = [];
            const maxTicks = 600;
            let ticks = 0;
            for (let wy = firstTick; wy <= worldEnd && ticks < maxTicks; wy += minor, ticks += 1) {
              const sy = wy * camera.zoom + camera.panY - 20;
              const isMajor =
                Math.abs(Math.round(wy / major) * major - wy) < minor * 0.05;
              const ry = Math.round(sy) + 0.5;
              ctx.moveTo(isMajor ? 2 : 12, ry);
              ctx.lineTo(w, ry);
              if (isMajor) {
                majorLabels.push({ y: sy + 3, text: String(Math.round(wy)) });
              }
            }
            ctx.stroke();

            ctx.textAlign = 'right';
            for (let i = 0; i < majorLabels.length; i += 1) {
              const lbl = majorLabels[i]!;
              ctx.save();
              ctx.translate(10, lbl.y);
              ctx.rotate(-Math.PI / 2);
              ctx.fillText(lbl.text, 0, 0);
              ctx.restore();
            }

            if (cursorScreen) {
              const cy = cursorScreen.y - 20;
              ctx.strokeStyle = markerColor;
              ctx.beginPath();
              ctx.moveTo(0, cy);
              ctx.lineTo(w, cy);
              ctx.stroke();
            }
          }
        }
      }
    },
    [showRulers, theme]
  );

  const renderFrame = useCallback(
    (cursorScreen: Point | null = null) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (width <= 0 || height <= 0) return;

      const dpr = window.devicePixelRatio || 1;
      const targetW = Math.round(width * dpr);
      const targetH = Math.round(height * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const tab = getActiveTab();
      const baseDoc = tab.store.getState();
      let docForRender: DocumentState = baseDoc;
      const inter = interactionRef.current;
      let alwaysIncludeNodeIds: NodeId[] | undefined;
      let interactivePreview = false;

      if (
        inter.kind === 'move' &&
        (inter.currentDelta.x !== 0 || inter.currentDelta.y !== 0)
      ) {
        interactivePreview = true;
        const previewNodes: Record<NodeId, SceneNode> = { ...baseDoc.nodes };
        for (const id of inter.nodeIds) {
          const base = inter.initialTransforms.get(id);
          const orig = baseDoc.nodes[id];
          if (orig && base) {
            previewNodes[id] = {
              ...orig,
              transform: applyWorldDeltaToTransform(
                baseDoc,
                id,
                base,
                inter.currentDelta.x,
                inter.currentDelta.y
              ),
            };
          }
        }
        docForRender = { ...baseDoc, nodes: previewNodes };
        alwaysIncludeNodeIds = inter.nodeIds;
      } else if (inter.kind === 'resize') {
        interactivePreview = true;
        const orig = baseDoc.nodes[inter.nodeId];
        if (orig) {
          const comp = decomposeMatrix(inter.initialTransform);
          const dx = inter.currentBounds.x - inter.initialBounds.x;
          const dy = inter.currentBounds.y - inter.initialBounds.y;
          const nextSize = {
            width: Math.max(2, inter.currentBounds.width),
            height: Math.max(2, inter.currentBounds.height),
          };
          const scaledNetworkPatch =
            orig.type === 'VECTOR_PATH'
              ? {
                  network: scaleVectorNetworkToSize(
                    orig.network,
                    inter.initialBounds,
                    nextSize
                  ),
                }
              : {};
          const nextNode: SceneNode = {
            ...orig,
            ...scaledNetworkPatch,
            size: nextSize,
            transform: applyWorldDeltaToTransform(
              baseDoc,
              inter.nodeId,
              composeMatrix({
                tx: comp.tx,
                ty: comp.ty,
                rotation: comp.rotation,
                scaleX: comp.scaleX,
                scaleY: comp.scaleY,
                skewX: comp.skewX,
              }),
              dx,
              dy
            ),
          } as SceneNode;
          docForRender = {
            ...baseDoc,
            nodes: { ...baseDoc.nodes, [inter.nodeId]: nextNode },
          };
          alwaysIncludeNodeIds = [inter.nodeId];
        }
      } else if (inter.kind === 'rotate') {
        interactivePreview = true;
        const orig = baseDoc.nodes[inter.nodeId];
        if (orig) {
          const comp = decomposeMatrix(inter.initialTransform);
          const ox = inter.initialSize.width * orig.transformOrigin.x;
          const oy = inter.initialSize.height * orig.transformOrigin.y;
          const pivotBefore = applyMatrixToPoint(inter.initialTransform, {
            x: ox,
            y: oy,
          });
          const linearOnly = composeMatrix({
            tx: 0,
            ty: 0,
            rotation: comp.rotation + inter.currentDeltaAngle,
            scaleX: comp.scaleX,
            scaleY: comp.scaleY,
            skewX: comp.skewX,
          });
          const pivotAfter = applyMatrixToPoint(linearOnly, { x: ox, y: oy });
          const nextNode: SceneNode = {
            ...orig,
            transform: [
              linearOnly[0],
              linearOnly[1],
              linearOnly[2],
              linearOnly[3],
              pivotBefore.x - pivotAfter.x,
              pivotBefore.y - pivotAfter.y,
            ],
          };
          docForRender = {
            ...baseDoc,
            nodes: { ...baseDoc.nodes, [inter.nodeId]: nextNode },
          };
          alwaysIncludeNodeIds = [inter.nodeId];
        }
      } else if (inter.kind === 'drag-overlay-handle') {
        interactivePreview = true;
        const orig = baseDoc.nodes[inter.nodeId];
        if (orig) {
          const patch = applyInteractiveHandleUpdateToNode(
            orig,
            inter.handle,
            inter.currentNorm
          );
          if (patch) {
            docForRender = {
              ...baseDoc,
              nodes: {
                ...baseDoc.nodes,
                [inter.nodeId]: { ...orig, ...patch } as SceneNode,
              },
            };
            alwaysIncludeNodeIds = [inter.nodeId];
          }
        }
      } else if (
        inter.kind === 'drag-path-vertex' ||
        inter.kind === 'drag-path-tangent'
      ) {
        interactivePreview = true;
        const orig = baseDoc.nodes[inter.nodeId];
        if (orig && orig.type === 'VECTOR_PATH') {
          docForRender = {
            ...baseDoc,
            nodes: {
              ...baseDoc.nodes,
              [inter.nodeId]: { ...orig, network: inter.currentNetwork },
            },
          };
          alwaysIncludeNodeIds = [inter.nodeId];
        }
      }

      const activeLivePatches = useEditorStore.getState().liveNodePatches;
      const livePatchIds = Object.keys(activeLivePatches) as NodeId[];
      if (livePatchIds.length > 0) {
        interactivePreview = true;
        const mergedNodes: Record<NodeId, SceneNode> = { ...docForRender.nodes };
        for (const id of livePatchIds) {
          const orig = mergedNodes[id];
          const patch = activeLivePatches[id];
          if (orig && patch) {
            mergedNodes[id] = { ...orig, ...patch } as SceneNode;
          }
        }
        docForRender = { ...docForRender, nodes: mergedNodes };
        alwaysIncludeNodeIds = alwaysIncludeNodeIds
          ? [...alwaysIncludeNodeIds, ...livePatchIds]
          : livePatchIds;
      }

      const pageNodeForBg = docForRender.nodes[tab.activePageId];
      const rawPageBg =
        pageNodeForBg && pageNodeForBg.type === 'PAGE'
          ? pageNodeForBg.background
          : undefined;
      const isDefaultDarkPageBg =
        !rawPageBg ||
        (rawPageBg.r <= 0.14 && rawPageBg.g <= 0.14 && rawPageBg.b <= 0.16);
      const bgColor =
        theme === 'light' && isDefaultDarkPageBg ? '#e8ebf0' : undefined;

      renderDocumentToContext(ctx as unknown as CanvasRenderContext, docForRender, {
        pageId: tab.activePageId,
        camera: tab.camera,
        width,
        height,
        devicePixelRatio: dpr,
        cache: tab.cache,
        spatialIndex: tab.spatialIndex,
        imageLoader: getImageLoaderForTab(tab),
        ...(alwaysIncludeNodeIds ? { alwaysIncludeNodeIds } : {}),
        ...(interactivePreview ? { interactivePreview: true } : {}),
        showGrid,
        showLayoutGrids,
        showGuides,
        showArtboardTitles: true,
        selectionIds: tab.selection,
        ...(softProofConfig.enabled ? { softProof: softProofConfig } : {}),
        ...(bgColor ? { background: bgColor } : {}),
      });

      // Sample pixel patch BEFORE drawing canvas overlays/loupe when Eyedropper is active
      const currentTool = useEditorStore.getState().activeTool;
      if (currentTool === 'EYEDROPPER' && hoverScreenPtRef.current) {
        const pt = hoverScreenPtRef.current;
        const px = Math.max(
          0,
          Math.min(canvas.width - 1, Math.round(pt.x * dpr))
        );
        const py = Math.max(
          0,
          Math.min(canvas.height - 1, Math.round(pt.y * dpr))
        );
        const patchSize = 11;
        const half = Math.floor(patchSize / 2);
        try {
          const sx = Math.max(0, Math.min(canvas.width - patchSize, px - half));
          const sy = Math.max(0, Math.min(canvas.height - patchSize, py - half));
          const readW = Math.min(patchSize, canvas.width);
          const readH = Math.min(patchSize, canvas.height);
          const imgData = ctx.getImageData(sx, sy, readW, readH);
          const centerData = ctx.getImageData(px, py, 1, 1).data;
          const sampled: ColorRGBA = {
            r: (centerData[0] ?? 0) / 255,
            g: (centerData[1] ?? 0) / 255,
            b: (centerData[2] ?? 0) / 255,
            a: (centerData[3] ?? 255) > 0 ? (centerData[3] ?? 255) / 255 : 1,
          };
          eyedropperSampleRef.current = {
            screenPt: pt,
            color: sampled,
            hex: colorRgbaToHex(sampled),
            patchPixels: imgData.data,
            patchSize: readW,
          };
        } catch {
          eyedropperSampleRef.current = null;
        }
      } else if (currentTool !== 'EYEDROPPER') {
        eyedropperSampleRef.current = null;
      }

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Drag-reparent target artboard highlight
      if (
        inter.kind === 'move' &&
        !inter.suspendReparent &&
        inter.hoverTargetArtboardId
      ) {
        const isChangingParent = inter.nodeIds.some(
          (id) => docForRender.nodes[id]?.parentId !== inter.hoverTargetArtboardId
        );
        if (isChangingParent && docForRender.nodes[inter.hoverTargetArtboardId]) {
          const tb = computeNodeWorldBounds(
            docForRender,
            inter.hoverTargetArtboardId
          );
          const tl = worldToScreen({ x: tb.x, y: tb.y }, tab.camera);
          const br = worldToScreen(
            { x: tb.x + tb.width, y: tb.y + tb.height },
            tab.camera
          );
          ctx.save();
          ctx.fillStyle = 'rgba(13, 153, 255, 0.06)';
          ctx.strokeStyle = '#0d99ff';
          ctx.lineWidth = 2;
          ctx.setLineDash([6, 4]);
          ctx.fillRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
          ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
          ctx.restore();
        }
      }

      // Single-selection overlays: rotation handle + gradient & warp handles
      if (tab.selection.length === 1 && !editingPathNodeId) {
        const selId = tab.selection[0]!;
        const selNode = docForRender.nodes[selId];
        const selBounds = getSelectionBounds(docForRender, tab.selection);
        if (selBounds) {
          const topCenter = worldToScreen(
            { x: selBounds.x + selBounds.width * 0.5, y: selBounds.y },
            tab.camera
          );
          const rotHandle = { x: topCenter.x, y: topCenter.y - 22 };
          ctx.strokeStyle = '#0d99ff';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(topCenter.x, topCenter.y);
          ctx.lineTo(rotHandle.x, rotHandle.y);
          ctx.stroke();

          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(rotHandle.x, rotHandle.y, 4, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }

        if (selNode) {
          // Lattice / Perspective Warp Grid & Handles (hide on ARC / WAVE where control points are unused)
          if (supportsInteractiveWarpHandles(selNode)) {
            const warpEdges = getLatticeWarpGridEdges(selNode, {
              doc: docForRender,
              camera: tab.camera,
            });
            if (warpEdges.length > 0) {
              ctx.strokeStyle = 'rgba(168, 85, 247, 0.75)';
              ctx.lineWidth = 1;
              ctx.setLineDash([3, 3]);
              ctx.beginPath();
              for (const edge of warpEdges) {
                ctx.moveTo(edge.from.screen.x, edge.from.screen.y);
                ctx.lineTo(edge.to.screen.x, edge.to.screen.y);
              }
              ctx.stroke();
              ctx.setLineDash([]);
            }

            const warpHandles = getLatticeWarpHandles(selNode, {
              doc: docForRender,
              camera: tab.camera,
            });
            for (const h of warpHandles) {
              ctx.fillStyle = '#a855f7';
              ctx.strokeStyle = '#ffffff';
              ctx.lineWidth = 1.5;
              ctx.beginPath();
              ctx.arc(h.screen.x, h.screen.y, 4.5, 0, Math.PI * 2);
              ctx.fill();
              ctx.stroke();
            }
          }

          // Interactive Gradient Handles
          const gradHandles = getInteractiveGradientHandles(selNode, {
            doc: docForRender,
            camera: tab.camera,
          });
          const byPaint = new Map<string, InteractiveHandle[]>();
          for (const gh of gradHandles) {
            const key = gh.paintId ?? 'g';
            if (!byPaint.has(key)) byPaint.set(key, []);
            byPaint.get(key)!.push(gh);
          }
          for (const group of byPaint.values()) {
            const start = group.find((h) => h.kind === 'GRADIENT_START');
            const end = group.find((h) => h.kind === 'GRADIENT_END');
            if (start && end) {
              ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
              ctx.lineWidth = 1.5;
              ctx.beginPath();
              ctx.moveTo(start.screen.x, start.screen.y);
              ctx.lineTo(end.screen.x, end.screen.y);
              ctx.stroke();
            }
            for (const h of group) {
              const c = h.color
                ? `rgba(${Math.round(h.color.r * 255)}, ${Math.round(h.color.g * 255)}, ${Math.round(h.color.b * 255)}, 1)`
                : '#38bdf8';
              ctx.fillStyle = c;
              ctx.strokeStyle = '#ffffff';
              ctx.lineWidth = 2;
              ctx.beginPath();
              ctx.arc(h.screen.x, h.screen.y, 5.5, 0, Math.PI * 2);
              ctx.fill();
              ctx.stroke();
            }
          }
        }
      }

      // Vector Path Edit Mode Overlay
      if (editingPathNodeId) {
        const vp = docForRender.nodes[editingPathNodeId];
        if (vp && vp.type === 'VECTOR_PATH') {
          const worldMat = getNodeWorldMatrix(docForRender, vp.id);
          const vMap = new Map(vp.network.vertices.map((v) => [v.id, v]));
          const selectedSet = new Set(selectedVertexIds);

          for (const seg of vp.network.segments) {
            const v0 = vMap.get(seg.start);
            const v1 = vMap.get(seg.end);
            if (!v0 || !v1) continue;
            const s0 = worldToScreen(applyMatrixToPoint(worldMat, v0), tab.camera);
            const s1 = worldToScreen(applyMatrixToPoint(worldMat, v1), tab.camera);

            if (seg.tangentStart && (seg.tangentStart.x !== 0 || seg.tangentStart.y !== 0)) {
              const hs = worldToScreen(
                applyMatrixToPoint(worldMat, {
                  x: v0.x + seg.tangentStart.x,
                  y: v0.y + seg.tangentStart.y,
                }),
                tab.camera
              );
              ctx.strokeStyle = '#94a3b8';
              ctx.lineWidth = 1;
              ctx.beginPath();
              ctx.moveTo(s0.x, s0.y);
              ctx.lineTo(hs.x, hs.y);
              ctx.stroke();
              ctx.fillStyle = '#38bdf8';
              ctx.beginPath();
              ctx.arc(hs.x, hs.y, 3.5, 0, Math.PI * 2);
              ctx.fill();
            }

            if (seg.tangentEnd && (seg.tangentEnd.x !== 0 || seg.tangentEnd.y !== 0)) {
              const he = worldToScreen(
                applyMatrixToPoint(worldMat, {
                  x: v1.x + seg.tangentEnd.x,
                  y: v1.y + seg.tangentEnd.y,
                }),
                tab.camera
              );
              ctx.strokeStyle = '#94a3b8';
              ctx.lineWidth = 1;
              ctx.beginPath();
              ctx.moveTo(s1.x, s1.y);
              ctx.lineTo(he.x, he.y);
              ctx.stroke();
              ctx.fillStyle = '#38bdf8';
              ctx.beginPath();
              ctx.arc(he.x, he.y, 3.5, 0, Math.PI * 2);
              ctx.fill();
            }
          }

          for (const v of vp.network.vertices) {
            const sv = worldToScreen(applyMatrixToPoint(worldMat, v), tab.camera);
            const isSel = selectedSet.has(v.id);
            ctx.fillStyle = isSel ? '#3b82f6' : '#ffffff';
            ctx.strokeStyle = '#1d4ed8';
            ctx.lineWidth = 1.5;
            ctx.fillRect(sv.x - 4, sv.y - 4, 8, 8);
            ctx.strokeRect(sv.x - 4, sv.y - 4, 8, 8);
          }
        }
      }

      // Smart snap guides
      if (inter.kind === 'move' && inter.snapGuides.length > 0) {
        ctx.strokeStyle = '#ec4899';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        for (const g of inter.snapGuides) {
          if (g.axis === 'X') {
            const p0 = worldToScreen({ x: g.position, y: g.from }, tab.camera);
            const p1 = worldToScreen({ x: g.position, y: g.to }, tab.camera);
            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(p1.x, p1.y);
            ctx.stroke();
          } else {
            const p0 = worldToScreen({ x: g.from, y: g.position }, tab.camera);
            const p1 = worldToScreen({ x: g.to, y: g.position }, tab.camera);
            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(p1.x, p1.y);
            ctx.stroke();
          }
        }
        ctx.setLineDash([]);
      }

      // Marquee box
      if (inter.kind === 'marquee') {
        const p0 = worldToScreen(inter.startWorld, tab.camera);
        const p1 = worldToScreen(inter.currentWorld, tab.camera);
        const rx = Math.min(p0.x, p1.x);
        const ry = Math.min(p0.y, p1.y);
        const rw = Math.abs(p1.x - p0.x);
        const rh = Math.abs(p1.y - p0.y);
        ctx.fillStyle =
          inter.mode === 'zoom'
            ? 'rgba(13, 153, 255, 0.14)'
            : 'rgba(13, 153, 255, 0.10)';
        ctx.strokeStyle = '#0d99ff';
        ctx.lineWidth = 1;
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeRect(rx + 0.5, ry + 0.5, rw, rh);
      }

      // Pencil freehand live stroke
      if (inter.kind === 'pencil' && inter.points.length > 1) {
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2;
        ctx.beginPath();
        const s0 = worldToScreen(inter.points[0]!, tab.camera);
        ctx.moveTo(s0.x, s0.y);
        for (let i = 1; i < inter.points.length; i += 1) {
          const si = worldToScreen(inter.points[i]!, tab.camera);
          ctx.lineTo(si.x, si.y);
        }
        ctx.stroke();
      }

      // Creation preview
      if (inter.kind === 'create') {
        const p0 = worldToScreen(inter.startWorld, tab.camera);
        const p1 = worldToScreen(inter.currentWorld, tab.camera);
        const rx = Math.min(p0.x, p1.x);
        const ry = Math.min(p0.y, p1.y);
        const rw = Math.abs(p1.x - p0.x);
        const rh = Math.abs(p1.y - p0.y);
        ctx.strokeStyle = '#0d99ff';
        ctx.fillStyle = 'rgba(13, 153, 255, 0.08)';
        ctx.lineWidth = 1.5;
        if (inter.tool === 'LINE' || inter.tool === 'ARROW') {
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.stroke();
        } else if (inter.tool === 'ELLIPSE') {
          ctx.beginPath();
          ctx.ellipse(
            rx + rw * 0.5,
            ry + rh * 0.5,
            rw * 0.5,
            rh * 0.5,
            0,
            0,
            Math.PI * 2
          );
          ctx.fill();
          ctx.stroke();
        } else {
          ctx.fillRect(rx, ry, rw, rh);
          ctx.strokeRect(rx, ry, rw, rh);
        }

        const ww = Math.round(Math.abs(inter.currentWorld.x - inter.startWorld.x));
        const wh = Math.round(Math.abs(inter.currentWorld.y - inter.startWorld.y));
        ctx.fillStyle = '#0d99ff';
        ctx.fillRect(rx, ry + rh + 4, 68, 16);
        ctx.fillStyle = '#ffffff';
        ctx.font = '10px monospace';
        ctx.fillText(`${ww} × ${wh}`, rx + 4, ry + rh + 15);
      }

      // Pen draft preview
      if (penDraftRef.current.length > 0) {
        const pts = penDraftRef.current;
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        const firstS = worldToScreen(pts[0]!, tab.camera);
        ctx.moveTo(firstS.x, firstS.y);
        for (let i = 1; i < pts.length; i += 1) {
          const prev = pts[i - 1]!;
          const curr = pts[i]!;
          const sCurr = worldToScreen(curr, tab.camera);
          if (prev.handleOut || curr.handleOut) {
            const c1 = worldToScreen(
              {
                x: prev.x + (prev.handleOut?.x ?? 0),
                y: prev.y + (prev.handleOut?.y ?? 0),
              },
              tab.camera
            );
            const c2 = worldToScreen(
              {
                x: curr.x - (curr.handleOut?.x ?? 0),
                y: curr.y - (curr.handleOut?.y ?? 0),
              },
              tab.camera
            );
            ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, sCurr.x, sCurr.y);
          } else {
            ctx.lineTo(sCurr.x, sCurr.y);
          }
        }
        if (penCursorWorldRef.current) {
          const cs = worldToScreen(penCursorWorldRef.current, tab.camera);
          ctx.lineTo(cs.x, cs.y);
        }
        ctx.stroke();

        for (let i = 0; i < pts.length; i += 1) {
          const p = pts[i]!;
          const ps = worldToScreen(p, tab.camera);
          if (p.handleOut) {
            const h1 = worldToScreen(
              { x: p.x + p.handleOut.x, y: p.y + p.handleOut.y },
              tab.camera
            );
            const h2 = worldToScreen(
              { x: p.x - p.handleOut.x, y: p.y - p.handleOut.y },
              tab.camera
            );
            ctx.strokeStyle = '#94a3b8';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(h2.x, h2.y);
            ctx.lineTo(h1.x, h1.y);
            ctx.stroke();
            ctx.fillStyle = '#38bdf8';
            ctx.fillRect(h1.x - 2.5, h1.y - 2.5, 5, 5);
            ctx.fillRect(h2.x - 2.5, h2.y - 2.5, 5, 5);
          }
          ctx.fillStyle = i === 0 ? '#38bdf8' : '#ffffff';
          ctx.strokeStyle = '#0f172a';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(ps.x, ps.y, i === 0 ? 4 : 3, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }

      // Alt-hover pixel distance redlines
      if (
        inter.kind === 'idle' &&
        altDownRef.current &&
        currentTool === 'SELECT' &&
        tab.selection.length >= 1 &&
        hoverScreenPtRef.current
      ) {
        const selBounds = getSelectionBounds(docForRender, tab.selection);
        if (selBounds) {
          const selSet = new Set(tab.selection);
          const hoverWorld = screenToWorld(hoverScreenPtRef.current, tab.camera);
          const hits = hitTestDocument(docForRender, tab.activePageId, hoverWorld, {
            deep: true,
            tolerance: 2 / tab.camera.zoom,
            spatialIndex: tab.spatialIndex,
          });
          let targetId: NodeId | null = null;
          for (let i = hits.length - 1; i >= 0; i -= 1) {
            const hid = hits[i]!;
            if (!selSet.has(hid)) {
              targetId = hid;
              break;
            }
          }
          if (!targetId) {
            const enclosingId = findEnclosingArtboardId(
              docForRender,
              tab.activePageId,
              hoverWorld,
              selSet
            );
            if (enclosingId && !selSet.has(enclosingId)) {
              targetId = enclosingId;
            } else {
              const firstParentId = docForRender.nodes[tab.selection[0]!]?.parentId;
              if (
                firstParentId &&
                firstParentId !== tab.activePageId &&
                docForRender.nodes[firstParentId] &&
                !selSet.has(firstParentId)
              ) {
                targetId = firstParentId;
              }
            }
          }

          if (targetId && docForRender.nodes[targetId]) {
            const targetBounds = computeNodeWorldBounds(docForRender, targetId);
            const segments = computeRedlineSegments(selBounds, targetBounds);
            if (segments.length > 0) {
              const tTl = worldToScreen(
                { x: targetBounds.x, y: targetBounds.y },
                tab.camera
              );
              const tBr = worldToScreen(
                {
                  x: targetBounds.x + targetBounds.width,
                  y: targetBounds.y + targetBounds.height,
                },
                tab.camera
              );
              ctx.save();
              ctx.strokeStyle = 'rgba(244, 63, 94, 0.55)';
              ctx.lineWidth = 1;
              ctx.strokeRect(
                tTl.x + 0.5,
                tTl.y + 0.5,
                Math.max(0, tBr.x - tTl.x),
                Math.max(0, tBr.y - tTl.y)
              );

              for (const seg of segments) {
                if (seg.guides) {
                  ctx.strokeStyle = 'rgba(244, 63, 94, 0.45)';
                  ctx.setLineDash([3, 3]);
                  for (const g of seg.guides) {
                    const gp0 = worldToScreen({ x: g.x1, y: g.y1 }, tab.camera);
                    const gp1 = worldToScreen({ x: g.x2, y: g.y2 }, tab.camera);
                    ctx.beginPath();
                    ctx.moveTo(gp0.x, gp0.y);
                    ctx.lineTo(gp1.x, gp1.y);
                    ctx.stroke();
                  }
                  ctx.setLineDash([]);
                }

                const s0 = worldToScreen({ x: seg.x1, y: seg.y1 }, tab.camera);
                const s1 = worldToScreen({ x: seg.x2, y: seg.y2 }, tab.camera);
                ctx.strokeStyle = '#f43f5e';
                ctx.lineWidth = 1.25;
                ctx.beginPath();
                ctx.moveTo(s0.x, s0.y);
                ctx.lineTo(s1.x, s1.y);
                const isHoriz = Math.abs(s1.y - s0.y) < Math.abs(s1.x - s0.x);
                if (isHoriz) {
                  ctx.moveTo(s0.x, s0.y - 3.5);
                  ctx.lineTo(s0.x, s0.y + 3.5);
                  ctx.moveTo(s1.x, s1.y - 3.5);
                  ctx.lineTo(s1.x, s1.y + 3.5);
                } else {
                  ctx.moveTo(s0.x - 3.5, s0.y);
                  ctx.lineTo(s0.x + 3.5, s0.y);
                  ctx.moveTo(s1.x - 3.5, s1.y);
                  ctx.lineTo(s1.x + 3.5, s1.y);
                }
                ctx.stroke();

                const label = `${Math.round(seg.dist)}px`;
                ctx.font = '600 10px monospace';
                const textW = ctx.measureText(label).width;
                const pillW = textW + 8;
                const pillH = 15;
                const mx = (s0.x + s1.x) * 0.5 - pillW * 0.5;
                const my = (s0.y + s1.y) * 0.5 - pillH * 0.5;
                ctx.fillStyle = '#f43f5e';
                ctx.beginPath();
                ctx.roundRect(mx, my, pillW, pillH, 4);
                ctx.fill();
                ctx.fillStyle = '#ffffff';
                ctx.textBaseline = 'middle';
                ctx.fillText(label, mx + 4, my + pillH * 0.5 + 0.5);
              }
              ctx.restore();
            }
          }
        }
      }

      // Eyedropper magnifier loupe + hex pill
      if (currentTool === 'EYEDROPPER' && eyedropperSampleRef.current) {
        const sample = eyedropperSampleRef.current;
        const loupeSize = 77;
        const cellSize = 7;
        const gridN = 11;
        const pad = 16;
        const lx =
          sample.screenPt.x + pad + loupeSize + 12 > width
            ? sample.screenPt.x - pad - loupeSize
            : sample.screenPt.x + pad;
        const ly =
          sample.screenPt.y + pad + loupeSize + 28 > height
            ? sample.screenPt.y - pad - loupeSize - 24
            : sample.screenPt.y + pad;

        ctx.save();
        ctx.fillStyle = '#18191e';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.roundRect(lx, ly, loupeSize, loupeSize, 8);
        ctx.fill();
        ctx.stroke();

        if (sample.patchPixels && sample.patchSize > 0) {
          ctx.save();
          ctx.beginPath();
          ctx.roundRect(lx + 1, ly + 1, loupeSize - 2, loupeSize - 2, 7);
          ctx.clip();
          const pSize = sample.patchSize;
          for (let gy = 0; gy < gridN; gy += 1) {
            for (let gx = 0; gx < gridN; gx += 1) {
              const sx = Math.min(pSize - 1, gx);
              const sy = Math.min(pSize - 1, gy);
              const idx = (sy * pSize + sx) * 4;
              const r = sample.patchPixels[idx] ?? 0;
              const g = sample.patchPixels[idx + 1] ?? 0;
              const b = sample.patchPixels[idx + 2] ?? 0;
              ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
              ctx.fillRect(
                lx + gx * cellSize,
                ly + gy * cellSize,
                cellSize,
                cellSize
              );
            }
          }
          ctx.restore();
        }

        // Center pixel reticle
        const cx = lx + 5 * cellSize;
        const cy = ly + 5 * cellSize;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(cx + 0.5, cy + 0.5, cellSize - 1, cellSize - 1);

        // Hex pill below loupe
        const pillW = loupeSize;
        const pillH = 20;
        const pillY = ly + loupeSize + 4;
        ctx.fillStyle = 'rgba(24, 25, 30, 0.92)';
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(lx, pillY, pillW, pillH, 5);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = sample.hex;
        ctx.fillRect(lx + 5, pillY + 5, 10, 10);
        ctx.fillStyle = '#f8fafc';
        ctx.font = '600 10px monospace';
        ctx.textBaseline = 'middle';
        ctx.fillText(sample.hex, lx + 19, pillY + pillH * 0.5 + 0.5);
        ctx.restore();
      }

      ctx.restore();
      drawRulers(tab.camera, cursorScreen);
    },
    [
      drawRulers,
      editingPathNodeId,
      getActiveTab,
      selectedVertexIds,
      showGrid,
      showGuides,
      showLayoutGrids,
      softProofConfig,
      theme,
    ]
  );

  useEffect(() => {
    renderFrame();
  }, [
    docRevision,
    activeTabId,
    theme,
    showGrid,
    showLayoutGrids,
    showRulers,
    showGuides,
    softProofConfig,
    editingPathNodeId,
    selectedVertexIds,
    renderFrame,
  ]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        setViewportSize(width, height);
        renderFrame();
      }
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, [renderFrame, setViewportSize]);

  useEffect(() => {
    const handler = async (
      req: CanvasScreenshotRequest
    ): Promise<CanvasScreenshotResult> => {
      const canvas = canvasRef.current;
      const format = req.format ?? 'png';
      const rawQuality = req.quality ?? 0.92;
      const quality =
        rawQuality > 1
          ? Math.max(0.05, Math.min(1, rawQuality / 100))
          : Math.max(0.05, Math.min(1, rawQuality));
      if (!canvas) {
        return {
          ok: false,
          format,
          width: 0,
          height: 0,
          error: 'Live canvas not mounted.',
        };
      }
      renderFrame();
      const mime =
        format === 'jpeg'
          ? 'image/jpeg'
          : format === 'webp'
            ? 'image/webp'
            : 'image/png';
      const dataUrl = canvas.toDataURL(mime, quality);
      const tab = getActiveTab();
      const vp = useEditorStore.getState().viewportSize;
      const topLeft = screenToWorld({ x: 0, y: 0 }, tab.camera);
      const bottomRight = screenToWorld({ x: vp.width, y: vp.height }, tab.camera);
      return {
        ok: true,
        format,
        mimeType: mime,
        width: canvas.width,
        height: canvas.height,
        bounds: {
          x: topLeft.x,
          y: topLeft.y,
          width: Math.max(1, bottomRight.x - topLeft.x),
          height: Math.max(1, bottomRight.y - topLeft.y),
        },
        dataBase64: dataUrl.split(',')[1] ?? '',
      };
    };
    registerCanvasCapture(handler);
    return () => registerCanvasCapture(null);
  }, [registerCanvasCapture, renderFrame]);

  const scheduleRender = useCallback(
    (cursorScreen: Point | null = null, fullRender = true) => {
      const prev = pendingRenderRef.current;
      pendingRenderRef.current = {
        cursorScreen,
        fullRender: fullRender || Boolean(prev?.fullRender),
      };
      if (rafIdRef.current !== null) return;
      rafIdRef.current = window.requestAnimationFrame(() => {
        rafIdRef.current = null;
        const req = pendingRenderRef.current;
        pendingRenderRef.current = null;
        if (!req) return;
        if (req.fullRender) {
          renderFrame(req.cursorScreen);
        } else {
          drawRulers(getActiveTab().camera, req.cursorScreen);
        }
      });
    },
    [drawRulers, getActiveTab, renderFrame]
  );

  const hadLivePatchesRef = useRef(false);
  // Coalesced rAF repaint whenever live color/slider preview patches change
  useEffect(() => {
    const hasLive = Object.keys(liveNodePatches).length > 0;
    if (hasLive || hadLivePatchesRef.current) {
      hadLivePatchesRef.current = hasLive;
      scheduleRender(null, true);
    }
  }, [liveNodePatches, scheduleRender]);

  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      if (wheelSyncTimerRef.current !== null) {
        window.clearTimeout(wheelSyncTimerRef.current);
        wheelSyncTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditing =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT';
      if (isEditing) return;

      if (e.code === 'Space' && !e.repeat) {
        if (interactionRef.current.kind === 'move') {
          interactionRef.current.suspendReparent = true;
          interactionRef.current.hoverTargetArtboardId = null;
          scheduleRender(hoverScreenPtRef.current, true);
        } else {
          spaceDownRef.current = true;
          setCursorStyle('grab');
        }
      }
      if (e.altKey !== altDownRef.current) {
        altDownRef.current = e.altKey;
        if (
          interactionRef.current.kind === 'idle' &&
          getActiveTab().selection.length >= 1
        ) {
          scheduleRender(hoverScreenPtRef.current, true);
        }
      }
      if (e.key === 'Enter' && penDraftRef.current.length >= 2) {
        e.preventDefault();
        commitPenPath(false);
      } else if (e.key === 'Escape') {
        if (useEditorStore.getState().activeTool === 'EYEDROPPER') {
          e.preventDefault();
          eyedropperSampleRef.current = null;
          setTool('SELECT');
          renderFrame();
        } else if (penDraftRef.current.length > 0) {
          e.preventDefault();
          penDraftRef.current = [];
          penCursorWorldRef.current = null;
          renderFrame();
        } else if (editingPathNodeId) {
          e.preventDefault();
          setEditingPathNodeId(null);
        }
      } else if (
        (e.key === 'Delete' || e.key === 'Backspace') &&
        editingPathNodeId &&
        selectedVertexIds.length === 1
      ) {
        e.preventDefault();
        e.stopPropagation();
        const tab = getActiveTab();
        const vp = tab.store.getNode(editingPathNodeId);
        if (vp && vp.type === 'VECTOR_PATH') {
          const nextNet = deleteVertexPreserveShape(
            vp.network,
            selectedVertexIds[0]!
          );
          setSelectedVertexIds([]);
          dispatchTx(
            [{ op: 'update_node', nodeId: vp.id, patch: { network: nextNet } }],
            'Delete Vertex'
          );
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        spaceDownRef.current = false;
        if (interactionRef.current.kind === 'move') {
          interactionRef.current.suspendReparent = false;
          const inter = interactionRef.current;
          const tab = getActiveTab();
          const doc = tab.store.getState();
          const hasTopArtboard = inter.nodeIds.some((id) => {
            const n = doc.nodes[id];
            return (
              (n?.type === 'FRAME' || n?.type === 'SECTION') &&
              n.parentId === tab.activePageId
            );
          });
          if (!hasTopArtboard) {
            const movedRect: Rect = {
              x: inter.initialBounds.x + inter.currentDelta.x,
              y: inter.initialBounds.y + inter.currentDelta.y,
              width: inter.initialBounds.width,
              height: inter.initialBounds.height,
            };
            inter.hoverTargetArtboardId = findEnclosingArtboardId(
              doc,
              tab.activePageId,
              movedRect,
              inter.excludeSet
            );
          }
          scheduleRender(hoverScreenPtRef.current, true);
        } else {
          setCursorStyle('default');
        }
      }
      if (e.altKey !== altDownRef.current) {
        altDownRef.current = e.altKey;
        if (
          interactionRef.current.kind === 'idle' &&
          getActiveTab().selection.length >= 1
        ) {
          scheduleRender(hoverScreenPtRef.current, true);
        }
      }
    };
    const onBlur = () => {
      spaceDownRef.current = false;
      if (altDownRef.current) {
        altDownRef.current = false;
        scheduleRender(hoverScreenPtRef.current, true);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [
    commitPenPath,
    dispatchTx,
    editingPathNodeId,
    getActiveTab,
    renderFrame,
    scheduleRender,
    selectedVertexIds,
    setCursorStyle,
    setEditingPathNodeId,
    setSelectedVertexIds,
    setTool,
  ]);

  const openTextEditorForNode = useCallback(
    (node: TextNode) => {
      const tab = getActiveTab();
      const doc = tab.store.getState();
      const wb = computeNodeWorldBounds(doc, node.id);
      const topLeft = worldToScreen({ x: wb.x, y: wb.y }, tab.camera);
      const botRight = worldToScreen(
        {
          x: wb.x + Math.max(120, wb.width),
          y: wb.y + Math.max(32, wb.height),
        },
        tab.camera
      );
      setInlineTextEdit({
        nodeId: node.id,
        text: node.rawText,
        screenRect: {
          x: topLeft.x,
          y: topLeft.y,
          width: Math.max(140, botRight.x - topLeft.x),
          height: Math.max(40, botRight.y - topLeft.y),
        },
        fontSize: (node.runs[0]?.fontSize ?? 20) * tab.camera.zoom,
      });
    },
    [getActiveTab]
  );

  const commitInlineTextEdit = useCallback(() => {
    if (!inlineTextEdit) return;
    const tab = getActiveTab();
    const node = tab.store.getNode(inlineTextEdit.nodeId);
    if (node && node.type === 'TEXT') {
      const nextText = inlineTextEdit.text;
      const baseRun = node.runs[0] ?? {
        start: 0,
        end: nextText.length,
        fontFamily: locale === 'zh-CN' ? 'Microsoft YaHei' : 'Inter',
        fontWeight: 400,
        fontStyle: 'normal' as const,
        fontSize: 20,
        lineHeight: { unit: 'AUTO' as const, value: 0 },
        letterSpacing: { unit: 'PIXELS' as const, value: 0 },
      };
      dispatchTx(
        [
          {
            op: 'update_node',
            nodeId: node.id,
            patch: {
              rawText: nextText,
              runs: [{ ...baseRun, start: 0, end: nextText.length }],
            },
          },
        ],
        'Edit Text'
      );
    }
    setInlineTextEdit(null);
  }, [dispatchTx, getActiveTab, inlineTextEdit]);

  const handleWheel = useCallback(
    (e: WheelEvent) => {
      e.preventDefault();
      const canvas = canvasRef.current;
      if (!canvas) return;
      const tab = getActiveTab();
      const screenPt = getCanvasPointerPos(canvas, e.clientX, e.clientY);

      if (e.ctrlKey || e.metaKey) {
        const factor = Math.exp(-e.deltaY * 0.0025);
        tab.camera = zoomAtPoint(tab.camera, screenPt, factor);
      } else {
        tab.camera = {
          panX: tab.camera.panX - e.deltaX,
          panY: tab.camera.panY - e.deltaY,
          zoom: tab.camera.zoom,
        };
      }

      scheduleRender(screenPt, true);

      if (wheelSyncTimerRef.current !== null) {
        window.clearTimeout(wheelSyncTimerRef.current);
      }
      wheelSyncTimerRef.current = window.setTimeout(() => {
        wheelSyncTimerRef.current = null;
        setCamera({ ...getActiveTab().camera });
      }, 80);
    },
    [getActiveTab, scheduleRender, setCamera]
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      canvas.removeEventListener('wheel', handleWheel);
    };
  }, [handleWheel]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    setContextMenu(null);
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);

    const screenPt = getCanvasPointerPos(canvas, e.clientX, e.clientY);
    const tab = getActiveTab();
    const doc = tab.store.getState();
    const worldPt = screenToWorld(screenPt, tab.camera);

    if (e.button === 1 || spaceDownRef.current || activeTool === 'HAND') {
      interactionRef.current = {
        kind: 'pan',
        startScreen: screenPt,
        startPanX: tab.camera.panX,
        startPanY: tab.camera.panY,
      };
      setCursorStyle('grabbing');
      return;
    }

    if (e.button !== 0) return;

    if (activeTool === 'ZOOM') {
      interactionRef.current = {
        kind: 'marquee',
        startWorld: worldPt,
        currentWorld: worldPt,
        mode: 'zoom',
        additive: e.altKey,
      };
      return;
    }

    if (activeTool === 'PENCIL') {
      interactionRef.current = {
        kind: 'pencil',
        points: [worldPt],
      };
      renderFrame(screenPt);
      return;
    }

    if (activeTool === 'PEN') {
      const pts = penDraftRef.current;
      if (pts.length >= 3) {
        const firstScreen = worldToScreen(pts[0]!, tab.camera);
        if (
          Math.hypot(screenPt.x - firstScreen.x, screenPt.y - firstScreen.y) <= 8
        ) {
          commitPenPath(true);
          renderFrame(screenPt);
          return;
        }
      }
      pts.push({ x: worldPt.x, y: worldPt.y });
      interactionRef.current = {
        kind: 'pen-drag-handle',
        vertexIndex: pts.length - 1,
      };
      renderFrame(screenPt);
      return;
    }

    if (activeTool === 'EYEDROPPER') {
      hoverScreenPtRef.current = screenPt;
      let sampledColor = eyedropperSampleRef.current?.color ?? null;
      if (!sampledColor) {
        const dpr = window.devicePixelRatio || 1;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          try {
            const px = Math.max(
              0,
              Math.min(canvas.width - 1, Math.round(screenPt.x * dpr))
            );
            const py = Math.max(
              0,
              Math.min(canvas.height - 1, Math.round(screenPt.y * dpr))
            );
            const d = ctx.getImageData(px, py, 1, 1).data;
            sampledColor = {
              r: (d[0] ?? 0) / 255,
              g: (d[1] ?? 0) / 255,
              b: (d[2] ?? 0) / 255,
              a: (d[3] ?? 255) > 0 ? (d[3] ?? 255) / 255 : 1,
            };
          } catch {
            sampledColor = null;
          }
        }
      }
      if (sampledColor) {
        const hex = colorRgbaToHex(sampledColor);
        const ops: DocOp[] = [];
        for (const id of tab.selection) {
          const n = doc.nodes[id];
          if (!n || n.locked || n.type === 'DOCUMENT' || n.type === 'PAGE') {
            continue;
          }
          const nextFills: Paint[] =
            n.fills.length > 0
              ? n.fills.map((f, idx) =>
                  idx === 0
                    ? {
                        id: f.id,
                        type: 'SOLID' as const,
                        visible: true,
                        opacity: 1,
                        blendMode: f.blendMode ?? 'NORMAL',
                        color: sampledColor!,
                      }
                    : f
                )
              : [
                  {
                    id: createNodeId(),
                    type: 'SOLID',
                    visible: true,
                    opacity: 1,
                    blendMode: 'NORMAL',
                    color: sampledColor,
                  },
                ];
          ops.push({
            op: 'update_node',
            nodeId: id,
            patch: { fills: nextFills },
          });
        }
        if (ops.length > 0) {
          dispatchTx(ops, `Eyedropper Fill (${hex})`);
        }
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(hex).catch(() => {});
        }
        showToast(hex);
      }
      eyedropperSampleRef.current = null;
      setTool('SELECT');
      setCursorStyle('default');
      renderFrame(screenPt);
      return;
    }

    if (activeTool !== 'SELECT') {
      interactionRef.current = {
        kind: 'create',
        tool: activeTool,
        startWorld: worldPt,
        currentWorld: worldPt,
      };
      return;
    }

    // Path Edit Mode hit-tests (tangent handles -> vertices -> Alt+segment insert)
    if (editingPathNodeId) {
      const vp = doc.nodes[editingPathNodeId];
      if (vp && vp.type === 'VECTOR_PATH') {
        const worldMat = getNodeWorldMatrix(doc, vp.id);
        const invMat = invertMatrix(worldMat) ?? identityMatrix();
        const localPt = applyMatrixToPoint(invMat, worldPt);
        const vMap = new Map(vp.network.vertices.map((v) => [v.id, v]));

        // 1. Tangent handles
        for (const seg of vp.network.segments) {
          const v0 = vMap.get(seg.start);
          const v1 = vMap.get(seg.end);
          if (v0 && seg.tangentStart) {
            const hs = worldToScreen(
              applyMatrixToPoint(worldMat, {
                x: v0.x + seg.tangentStart.x,
                y: v0.y + seg.tangentStart.y,
              }),
              tab.camera
            );
            if (Math.hypot(screenPt.x - hs.x, screenPt.y - hs.y) <= 7) {
              interactionRef.current = {
                kind: 'drag-path-tangent',
                nodeId: vp.id,
                ref: { segmentId: seg.id, which: 'tangentStart', vertexId: v0.id },
                initialNetwork: vp.network,
                currentNetwork: vp.network,
              };
              return;
            }
          }
          if (v1 && seg.tangentEnd) {
            const he = worldToScreen(
              applyMatrixToPoint(worldMat, {
                x: v1.x + seg.tangentEnd.x,
                y: v1.y + seg.tangentEnd.y,
              }),
              tab.camera
            );
            if (Math.hypot(screenPt.x - he.x, screenPt.y - he.y) <= 7) {
              interactionRef.current = {
                kind: 'drag-path-tangent',
                nodeId: vp.id,
                ref: { segmentId: seg.id, which: 'tangentEnd', vertexId: v1.id },
                initialNetwork: vp.network,
                currentNetwork: vp.network,
              };
              return;
            }
          }
        }

        // 2. Vertices
        for (const v of vp.network.vertices) {
          const sv = worldToScreen(applyMatrixToPoint(worldMat, v), tab.camera);
          if (Math.hypot(screenPt.x - sv.x, screenPt.y - sv.y) <= 8) {
            if (e.shiftKey) {
              const next = selectedVertexIds.includes(v.id)
                ? selectedVertexIds.filter((id) => id !== v.id)
                : [...selectedVertexIds, v.id];
              setSelectedVertexIds(next);
            } else {
              setSelectedVertexIds([v.id]);
            }
            interactionRef.current = {
              kind: 'drag-path-vertex',
              nodeId: vp.id,
              vertexId: v.id,
              startLocal: localPt,
              initialNetwork: vp.network,
              currentNetwork: vp.network,
            };
            return;
          }
        }

        // 3. Alt+Click on segment to split at midpoint/closest
        if (e.altKey && vp.network.segments.length > 0) {
          let bestSegId: string | null = null;
          let bestDist = 10 / Math.max(0.1, tab.camera.zoom);
          for (const seg of vp.network.segments) {
            const v0 = vMap.get(seg.start);
            const v1 = vMap.get(seg.end);
            if (!v0 || !v1) continue;
            const mid = { x: (v0.x + v1.x) * 0.5, y: (v0.y + v1.y) * 0.5 };
            const d = Math.hypot(localPt.x - mid.x, localPt.y - mid.y);
            if (d < bestDist) {
              bestDist = d;
              bestSegId = seg.id;
            }
          }
          if (bestSegId) {
            const nextNet = insertVertexOnSegment(vp.network, bestSegId, 0.5);
            dispatchTx(
              [
                {
                  op: 'update_node',
                  nodeId: vp.id,
                  patch: { network: nextNet },
                },
              ],
              'Insert Path Vertex'
            );
            return;
          }
        }

        // Exit path edit if clicking outside path
        const pathHits = hitTestDocument(doc, tab.activePageId, worldPt, {
          deep: true,
          tolerance: 4 / tab.camera.zoom,
          spatialIndex: tab.spatialIndex,
        });
        if (!pathHits.includes(vp.id)) {
          setEditingPathNodeId(null);
        } else {
          return;
        }
      }
    }

    // Check Interactive On-Canvas Gradient & Warp Handles before resize handles
    if (tab.selection.length === 1) {
      const selNode = doc.nodes[tab.selection[0]!];
      if (selNode && !selNode.locked) {
        const overlayHandles = [
          ...(supportsInteractiveWarpHandles(selNode)
            ? getLatticeWarpHandles(selNode, { doc, camera: tab.camera })
            : []),
          ...getInteractiveGradientHandles(selNode, { doc, camera: tab.camera }),
        ];
        for (const h of overlayHandles) {
          if (Math.hypot(screenPt.x - h.screen.x, screenPt.y - h.screen.y) <= 8) {
            interactionRef.current = {
              kind: 'drag-overlay-handle',
              nodeId: selNode.id,
              handle: h,
              currentNorm: { ...h.normalized },
            };
            return;
          }
        }
      }
    }

    // Check resize / rotate handles
    if (tab.selection.length > 0) {
      const selBounds = getSelectionBounds(doc, tab.selection);
      if (selBounds) {
        const handleHit = hitTestHandle(selBounds, screenPt, tab.camera);
        if (handleHit && tab.selection.length === 1) {
          const nodeId = tab.selection[0]!;
          const node = doc.nodes[nodeId];
          if (node && !node.locked) {
            if (handleHit.kind === 'rotate') {
              const centerWorld = {
                x: selBounds.x + selBounds.width * 0.5,
                y: selBounds.y + selBounds.height * 0.5,
              };
              interactionRef.current = {
                kind: 'rotate',
                nodeId,
                centerWorld,
                startAngle: Math.atan2(
                  worldPt.y - centerWorld.y,
                  worldPt.x - centerWorld.x
                ),
                currentDeltaAngle: 0,
                initialTransform: [...node.transform] as Matrix2D,
                initialSize: { ...node.size },
              };
              return;
            }

            interactionRef.current = {
              kind: 'resize',
              handle: handleHit.kind,
              startWorld: worldPt,
              initialBounds: selBounds,
              currentBounds: selBounds,
              nodeId,
              initialSize: { ...node.size },
              initialTransform: [...node.transform] as Matrix2D,
            };
            return;
          }
        }
      }
    }

    // Hit-test artboard title labels first, then deep-hit layers with Figma-style resolution
    // so children inside an Artboard can always be selected and dragged directly.
    const labelHitId = hitTestArtboardTitleLabel(
      doc,
      tab.activePageId,
      worldPt,
      tab.camera.zoom
    );
    let topHitId: NodeId | null = labelHitId;
    if (!topHitId) {
      const deepHits = hitTestDocument(doc, tab.activePageId, worldPt, {
        deep: true,
        tolerance: 4 / tab.camera.zoom,
        spatialIndex: tab.spatialIndex,
      });
      topHitId = resolveCanvasHitTarget(
        doc,
        tab.activePageId,
        deepHits,
        tab.selection,
        {
          deepSelect: e.ctrlKey || e.metaKey,
          shiftKey: e.shiftKey,
        }
      );
    }

    if (!topHitId) {
      if (!e.shiftKey) {
        setSelection([]);
      }
      interactionRef.current = {
        kind: 'marquee',
        startWorld: worldPt,
        currentWorld: worldPt,
        mode: 'select',
        additive: e.shiftKey,
      };
      return;
    }

    let activeIds: NodeId[];
    if (e.shiftKey) {
      toggleSelectNode(topHitId);
      activeIds = getActiveTab().selection;
    } else if (tab.selection.includes(topHitId)) {
      activeIds = tab.selection;
    } else {
      setSelection([topHitId]);
      activeIds = [topHitId];
    }

    const movableIds = pruneDescendantNodeIds(
      doc,
      activeIds.filter((id) => {
        const n = doc.nodes[id];
        return Boolean(n && !n.locked);
      })
    );
    const initialBounds = getSelectionBounds(doc, movableIds);
    if (movableIds.length > 0 && initialBounds) {
      const initialTransforms = new Map<NodeId, Matrix2D>();
      for (const id of movableIds) {
        const n = doc.nodes[id];
        if (n) initialTransforms.set(id, [...n.transform] as Matrix2D);
      }
      const snapTargets = snapObjects
        ? precomputeSnapTargets(doc, tab.activePageId, movableIds, {
            snapObjects: true,
            snapNodes: false,
          })
        : null;
      interactionRef.current = {
        kind: 'move',
        startWorld: worldPt,
        currentDelta: { x: 0, y: 0 },
        nodeIds: movableIds,
        initialBounds,
        initialTransforms,
        snapGuides: [],
        snapTargets,
        hoverTargetArtboardId: null,
        suspendReparent: spaceDownRef.current,
        excludeSet: new Set(movableIds),
      };
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const screenPt = getCanvasPointerPos(canvas, e.clientX, e.clientY);
    hoverScreenPtRef.current = screenPt;
    altDownRef.current = e.altKey;
    const tab = getActiveTab();
    const doc = tab.store.getState();
    const worldPt = screenToWorld(screenPt, tab.camera);
    const inter = interactionRef.current;

    // Throttle cursor coordinate Zustand sync so high-Hz mice never trigger 500Hz React re-renders
    const now = performance.now();
    if (inter.kind === 'idle' && now - lastCursorSyncTsRef.current >= 64) {
      lastCursorSyncTsRef.current = now;
      setCursorWorld({
        x: Math.round(worldPt.x * 10) / 10,
        y: Math.round(worldPt.y * 10) / 10,
      });
    }

    if (activeTool === 'PEN') {
      penCursorWorldRef.current = worldPt;
      if (inter.kind === 'pen-drag-handle') {
        const v = penDraftRef.current[inter.vertexIndex];
        if (v) {
          v.handleOut = { x: worldPt.x - v.x, y: worldPt.y - v.y };
        }
      }
      scheduleRender(screenPt, true);
      return;
    }

    if (inter.kind === 'pencil') {
      const last = inter.points[inter.points.length - 1];
      if (!last || Math.hypot(worldPt.x - last.x, worldPt.y - last.y) * tab.camera.zoom >= 3) {
        inter.points.push(worldPt);
      }
      scheduleRender(screenPt, true);
      return;
    }

    if (inter.kind === 'drag-overlay-handle') {
      const node = doc.nodes[inter.nodeId];
      if (node) {
        const worldMat = getNodeWorldMatrix(doc, node.id);
        const invMat = invertMatrix(worldMat) ?? identityMatrix();
        const localPt = applyMatrixToPoint(invMat, worldPt);
        const base = computeNodeLocalBounds(node);
        const w = Math.max(1e-6, base.width || node.size.width || 1);
        const h = Math.max(1e-6, base.height || node.size.height || 1);
        inter.currentNorm = {
          x: (localPt.x - base.x) / w,
          y: (localPt.y - base.y) / h,
        };
      }
      scheduleRender(screenPt, true);
      return;
    }

    if (inter.kind === 'drag-path-vertex') {
      const node = doc.nodes[inter.nodeId];
      if (node) {
        const invMat = invertMatrix(getNodeWorldMatrix(doc, node.id)) ?? identityMatrix();
        const localPt = applyMatrixToPoint(invMat, worldPt);
        const dx = localPt.x - inter.startLocal.x;
        const dy = localPt.y - inter.startLocal.y;
        inter.currentNetwork = {
          ...inter.initialNetwork,
          vertices: inter.initialNetwork.vertices.map((v) =>
            v.id === inter.vertexId
              ? { ...v, x: v.x + dx, y: v.y + dy }
              : v
          ),
        };
      }
      scheduleRender(screenPt, true);
      return;
    }

    if (inter.kind === 'drag-path-tangent') {
      const node = doc.nodes[inter.nodeId];
      if (node) {
        const invMat = invertMatrix(getNodeWorldMatrix(doc, node.id)) ?? identityMatrix();
        const localPt = applyMatrixToPoint(invMat, worldPt);
        const vertex = inter.initialNetwork.vertices.find(
          (v) => v.id === inter.ref.vertexId
        );
        if (vertex) {
          inter.currentNetwork = updateTangentWithMirroring(
            inter.initialNetwork,
            inter.ref,
            { x: localPt.x - vertex.x, y: localPt.y - vertex.y },
            e.altKey
          );
        }
      }
      scheduleRender(screenPt, true);
      return;
    }

    if (inter.kind === 'idle') {
      if (activeTool === 'EYEDROPPER') {
        setCursorStyle('crosshair');
        scheduleRender(screenPt, true);
        return;
      }
      if (spaceDownRef.current || activeTool === 'HAND') {
        setCursorStyle('grab');
      } else if (activeTool === 'ZOOM') {
        setCursorStyle('zoom-in');
      } else if (activeTool !== 'SELECT') {
        setCursorStyle('crosshair');
      } else if (tab.selection.length > 0) {
        const bounds = getSelectionBounds(doc, tab.selection);
        const handleHit = bounds
          ? hitTestHandle(bounds, screenPt, tab.camera)
          : null;
        setCursorStyle(handleHit ? handleHit.cursor : 'default');
      } else {
        setCursorStyle('default');
      }
      const needsRedlineRender =
        e.altKey && activeTool === 'SELECT' && tab.selection.length >= 1;
      scheduleRender(screenPt, needsRedlineRender);
      return;
    }

    if (inter.kind === 'pan') {
      tab.camera = {
        panX: inter.startPanX + (screenPt.x - inter.startScreen.x),
        panY: inter.startPanY + (screenPt.y - inter.startScreen.y),
        zoom: tab.camera.zoom,
      };
      scheduleRender(screenPt, true);
      return;
    }

    if (inter.kind === 'move') {
      const rawDx = worldPt.x - inter.startWorld.x;
      const rawDy = worldPt.y - inter.startWorld.y;
      const movedRect: Rect = {
        x: inter.initialBounds.x + rawDx,
        y: inter.initialBounds.y + rawDy,
        width: inter.initialBounds.width,
        height: inter.initialBounds.height,
      };
      const snap =
        snapObjects || snapPixel
          ? computeSnapGuides(doc, tab.activePageId, movedRect, inter.nodeIds, {
              snapObjects,
              snapPixel,
              threshold: 6 / tab.camera.zoom,
              ...(inter.snapTargets
                ? { precomputedTargets: inter.snapTargets }
                : {}),
            })
          : { dx: 0, dy: 0, guides: [] };

      inter.currentDelta = { x: rawDx + snap.dx, y: rawDy + snap.dy };
      inter.snapGuides = snap.guides;
      const hasTopArtboard = inter.nodeIds.some((id) => {
        const n = doc.nodes[id];
        return (
          (n?.type === 'FRAME' || n?.type === 'SECTION') &&
          n.parentId === tab.activePageId
        );
      });
      if (!inter.suspendReparent && !hasTopArtboard) {
        const finalMovedRect: Rect = {
          x: inter.initialBounds.x + inter.currentDelta.x,
          y: inter.initialBounds.y + inter.currentDelta.y,
          width: inter.initialBounds.width,
          height: inter.initialBounds.height,
        };
        inter.hoverTargetArtboardId = findEnclosingArtboardId(
          doc,
          tab.activePageId,
          finalMovedRect,
          inter.excludeSet
        );
      } else {
        inter.hoverTargetArtboardId = null;
      }
      scheduleRender(screenPt, true);
      return;
    }

    if (inter.kind === 'resize') {
      const dx = worldPt.x - inter.startWorld.x;
      const dy = worldPt.y - inter.startWorld.y;
      inter.currentBounds = computeResizedRect(
        inter.initialBounds,
        inter.handle,
        dx,
        dy,
        e.shiftKey
      );
      scheduleRender(screenPt, true);
      return;
    }

    if (inter.kind === 'rotate') {
      const angleNow = Math.atan2(
        worldPt.y - inter.centerWorld.y,
        worldPt.x - inter.centerWorld.x
      );
      let delta = angleNow - inter.startAngle;
      if (e.shiftKey) {
        const snapRad = (15 * Math.PI) / 180;
        delta = Math.round(delta / snapRad) * snapRad;
      }
      inter.currentDeltaAngle = delta;
      scheduleRender(screenPt, true);
      return;
    }

    if (inter.kind === 'marquee' || inter.kind === 'create') {
      inter.currentWorld = worldPt;
      scheduleRender(screenPt, true);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (canvas && canvas.hasPointerCapture(e.pointerId)) {
      canvas.releasePointerCapture(e.pointerId);
    }
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
      pendingRenderRef.current = null;
    }

    const screenPt = canvas
      ? getCanvasPointerPos(canvas, e.clientX, e.clientY)
      : { x: 0, y: 0 };
    const tab = getActiveTab();
    const doc = tab.store.getState();
    const inter = interactionRef.current;
    interactionRef.current = { kind: 'idle' };

    const endWorld = screenToWorld(screenPt, tab.camera);
    setCursorWorld({
      x: Math.round(endWorld.x * 10) / 10,
      y: Math.round(endWorld.y * 10) / 10,
    });

    if (inter.kind === 'pan') {
      setCamera({ ...tab.camera });
      setCursorStyle(
        spaceDownRef.current || activeTool === 'HAND' ? 'grab' : 'default'
      );
      return;
    }

    if (inter.kind === 'pencil') {
      const pts = inter.points;
      if (pts.length >= 2) {
        const rawNet: VectorNetwork = {
          vertices: pts.map((p, i) => ({
            id: `v_${i}`,
            x: p.x,
            y: p.y,
            handleMirroring: 'NONE',
          })),
          segments: pts.slice(0, -1).map((_, i) => ({
            id: `s_${i}`,
            start: `v_${i}`,
            end: `v_${i + 1}`,
          })),
          regions: [],
        };
        const simplified = simplifyVectorNetwork(rawNet, 2.0);
        const bounds = getVectorNetworkBounds(simplified);
        const normalized = transformVectorNetwork(
          simplified,
          translateMatrix(-bounds.x, -bounds.y)
        );
        const id = createNodeId();
        const enclosingId = findEnclosingArtboardId(
          doc,
          tab.activePageId,
          bounds
        );
        const targetParentId = enclosingId ?? tab.activePageId;
        const localTransform = convertWorldTransformToParentLocal(
          doc,
          targetParentId,
          [1, 0, 0, 1, bounds.x, bounds.y]
        );
        const vpNode: VectorPathNode = {
          ...createBaseNodeFields('VECTOR_PATH', {
            id,
            name: 'Pencil Stroke',
            parentId: targetParentId,
            transform: localTransform,
            size: {
              width: Math.max(1, bounds.width),
              height: Math.max(1, bounds.height),
            },
            fills: [],
            strokes: [
              {
                id: createNodeId(),
                visible: true,
                weight: 2,
                align: 'CENTER',
                cap: 'ROUND',
                join: 'ROUND',
                miterLimit: 4,
                dashPattern: [],
                dashOffset: 0,
                paints: [
                  {
                    id: createNodeId(),
                    type: 'SOLID',
                    visible: true,
                    opacity: 1,
                    blendMode: 'NORMAL',
                    color:
                      theme === 'light'
                        ? { r: 0.09, g: 0.11, b: 0.16, a: 1 }
                        : { r: 0.92, g: 0.94, b: 0.98, a: 1 },
                  },
                ],
              },
            ],
          }),
          network: normalized,
          fillRule: 'nonzero',
        };
        const res = dispatchTx(
          [{ op: 'create_node', parentId: targetParentId, node: vpNode }],
          'Draw Freehand Path'
        );
        if (res.ok) {
          setSelection([id]);
          setTool('SELECT');
        }
      }
      renderFrame(screenPt);
      return;
    }

    if (inter.kind === 'drag-overlay-handle') {
      const node = doc.nodes[inter.nodeId];
      if (node) {
        const patch = applyInteractiveHandleUpdateToNode(
          node,
          inter.handle,
          inter.currentNorm
        );
        if (patch) {
          dispatchTx(
            [{ op: 'update_node', nodeId: node.id, patch }],
            inter.handle.kind === 'WARP_POINT'
              ? 'Adjust Warp Handle'
              : 'Adjust Gradient Handle'
          );
        }
      }
      renderFrame(screenPt);
      return;
    }

    if (
      inter.kind === 'drag-path-vertex' ||
      inter.kind === 'drag-path-tangent'
    ) {
      const bounds = getVectorNetworkBounds(inter.currentNetwork);
      dispatchTx(
        [
          {
            op: 'update_node',
            nodeId: inter.nodeId,
            patch: {
              network: inter.currentNetwork,
              size: {
                width: Math.max(1, bounds.width),
                height: Math.max(1, bounds.height),
              },
            },
          },
        ],
        inter.kind === 'drag-path-vertex'
          ? 'Move Path Vertex'
          : 'Adjust Bezier Handle'
      );
      renderFrame(screenPt);
      return;
    }

    if (inter.kind === 'move') {
      const movedEnough =
        Math.abs(inter.currentDelta.x) > 1e-4 ||
        Math.abs(inter.currentDelta.y) > 1e-4;
      const hasTopArtboard = inter.nodeIds.some((id) => {
        const n = doc.nodes[id];
        return (
          (n?.type === 'FRAME' || n?.type === 'SECTION') &&
          n.parentId === tab.activePageId
        );
      });
      const finalMovedRect: Rect = {
        x: inter.initialBounds.x + inter.currentDelta.x,
        y: inter.initialBounds.y + inter.currentDelta.y,
        width: inter.initialBounds.width,
        height: inter.initialBounds.height,
      };
      const resolvedTargetParentId =
        !inter.suspendReparent && !hasTopArtboard && movedEnough
          ? (findEnclosingArtboardId(
              doc,
              tab.activePageId,
              finalMovedRect,
              inter.excludeSet
            ) ?? tab.activePageId)
          : null;

      if (movedEnough) {
        const ops: DocOp[] = [];
        let didReparent = false;
        for (const id of inter.nodeIds) {
          const base = inter.initialTransforms.get(id);
          const orig = doc.nodes[id];
          if (!base || !orig) continue;
          const movedLocalTransform = applyWorldDeltaToTransform(
            doc,
            id,
            base,
            inter.currentDelta.x,
            inter.currentDelta.y
          );
          if (
            resolvedTargetParentId &&
            orig.parentId !== resolvedTargetParentId &&
            canReparentNode(doc, id, resolvedTargetParentId)
          ) {
            const oldParentWorld = orig.parentId
              ? getNodeWorldMatrix(doc, orig.parentId)
              : identityMatrix();
            const movedWorld = multiplyMatrices(
              oldParentWorld,
              movedLocalTransform
            );
            const nextLocalTransform = convertWorldTransformToParentLocal(
              doc,
              resolvedTargetParentId,
              movedWorld
            );
            const targetParentNode = doc.nodes[resolvedTargetParentId];
            ops.push({
              op: 'update_node',
              nodeId: id,
              patch: { transform: nextLocalTransform },
            });
            ops.push({
              op: 'move_node',
              nodeId: id,
              newParentId: resolvedTargetParentId,
              index: targetParentNode ? targetParentNode.childIds.length : 0,
            });
            didReparent = true;
          } else {
            ops.push({
              op: 'update_node',
              nodeId: id,
              patch: { transform: movedLocalTransform },
            });
          }
        }
        if (ops.length > 0) {
          dispatchTx(ops, didReparent ? 'Move & Reparent Layers' : 'Move Layers');
          recordTransformDelta({
            dx: inter.currentDelta.x,
            dy: inter.currentDelta.y,
            dRotation: 0,
            dScaleX: 1,
            dScaleY: 1,
          });
        }
      }
      renderFrame(screenPt);
      return;
    }

    if (inter.kind === 'resize') {
      const dx = inter.currentBounds.x - inter.initialBounds.x;
      const dy = inter.currentBounds.y - inter.initialBounds.y;
      const changed =
        Math.abs(dx) > 1e-3 ||
        Math.abs(dy) > 1e-3 ||
        Math.abs(inter.currentBounds.width - inter.initialBounds.width) > 1e-3 ||
        Math.abs(inter.currentBounds.height - inter.initialBounds.height) > 1e-3;
      if (changed) {
        const comp = decomposeMatrix(inter.initialTransform);
        const nextTransform = applyWorldDeltaToTransform(
          doc,
          inter.nodeId,
          composeMatrix({
            tx: comp.tx,
            ty: comp.ty,
            rotation: comp.rotation,
            scaleX: comp.scaleX,
            scaleY: comp.scaleY,
            skewX: comp.skewX,
          }),
          dx,
          dy
        );
        const nextSize = {
          width: Math.max(
            2,
            Math.round(inter.currentBounds.width * 100) / 100
          ),
          height: Math.max(
            2,
            Math.round(inter.currentBounds.height * 100) / 100
          ),
        };
        const targetNode = doc.nodes[inter.nodeId];
        const scaledNetworkPatch =
          targetNode && targetNode.type === 'VECTOR_PATH'
            ? {
                network: scaleVectorNetworkToSize(
                  targetNode.network,
                  inter.initialBounds,
                  nextSize
                ),
              }
            : {};
        dispatchTx(
          [
            {
              op: 'update_node',
              nodeId: inter.nodeId,
              patch: {
                ...scaledNetworkPatch,
                size: nextSize,
                transform: nextTransform,
              },
            },
          ],
          'Resize Layer'
        );
      }
      renderFrame(screenPt);
      return;
    }

    if (inter.kind === 'rotate') {
      if (Math.abs(inter.currentDeltaAngle) > 1e-4) {
        const node = doc.nodes[inter.nodeId];
        if (node) {
          const comp = decomposeMatrix(inter.initialTransform);
          const ox = inter.initialSize.width * node.transformOrigin.x;
          const oy = inter.initialSize.height * node.transformOrigin.y;
          const pivotBefore = applyMatrixToPoint(inter.initialTransform, {
            x: ox,
            y: oy,
          });
          const linearOnly = composeMatrix({
            tx: 0,
            ty: 0,
            rotation: comp.rotation + inter.currentDeltaAngle,
            scaleX: comp.scaleX,
            scaleY: comp.scaleY,
            skewX: comp.skewX,
          });
          const pivotAfter = applyMatrixToPoint(linearOnly, { x: ox, y: oy });
          const nextTransform: Matrix2D = [
            linearOnly[0],
            linearOnly[1],
            linearOnly[2],
            linearOnly[3],
            pivotBefore.x - pivotAfter.x,
            pivotBefore.y - pivotAfter.y,
          ];
          dispatchTx(
            [
              {
                op: 'update_node',
                nodeId: inter.nodeId,
                patch: { transform: nextTransform },
              },
            ],
            'Rotate Layer'
          );
          recordTransformDelta({
            dx: 0,
            dy: 0,
            dRotation: inter.currentDeltaAngle,
            dScaleX: 1,
            dScaleY: 1,
          });
        }
      }
      renderFrame(screenPt);
      return;
    }

    if (inter.kind === 'marquee') {
      const rx = Math.min(inter.startWorld.x, inter.currentWorld.x);
      const ry = Math.min(inter.startWorld.y, inter.currentWorld.y);
      const rw = Math.abs(inter.currentWorld.x - inter.startWorld.x);
      const rh = Math.abs(inter.currentWorld.y - inter.startWorld.y);

      if (inter.mode === 'zoom') {
        if (rw < 8 && rh < 8) {
          const factor = inter.additive ? 1 / 1.5 : 1.5;
          setCamera(zoomAtPoint(tab.camera, screenPt, factor));
        } else {
          const vp = useEditorStore.getState().viewportSize;
          const zoom = Math.min(vp.width / rw, vp.height / rh);
          setCamera({
            panX: vp.width * 0.5 - (rx + rw * 0.5) * zoom,
            panY: vp.height * 0.5 - (ry + rh * 0.5) * zoom,
            zoom,
          });
        }
        renderFrame(screenPt);
        return;
      }

      if (rw > 3 || rh > 3) {
        const marqueeRect = { x: rx, y: ry, width: rw, height: rh };
        const rawHits = queryMarqueeNodes(
          doc,
          tab.activePageId,
          marqueeRect,
          'INTERSECT'
        );
        const hits = filterCanvasMarqueeHits(
          doc,
          tab.activePageId,
          marqueeRect,
          rawHits
        );
        if (inter.additive) {
          const merged = pruneDescendantNodeIds(
            doc,
            Array.from(new Set([...tab.selection, ...hits]))
          );
          setSelection(merged);
        } else {
          setSelection(hits);
        }
      }
      renderFrame(screenPt);
      return;
    }

    if (inter.kind === 'create') {
      const rawW = inter.currentWorld.x - inter.startWorld.x;
      const rawH = inter.currentWorld.y - inter.startWorld.y;
      const dragged = Math.hypot(rawW, rawH) >= 5;

      const x =
        inter.tool === 'LINE' || inter.tool === 'ARROW'
          ? inter.startWorld.x
          : dragged
            ? Math.min(inter.startWorld.x, inter.currentWorld.x)
            : inter.startWorld.x;
      const y =
        inter.tool === 'LINE' || inter.tool === 'ARROW'
          ? inter.startWorld.y
          : dragged
            ? Math.min(inter.startWorld.y, inter.currentWorld.y)
            : inter.startWorld.y;

      const defaultW =
        inter.tool === 'FRAME' ? 360 : inter.tool === 'TEXT' ? 200 : 100;
      const defaultH =
        inter.tool === 'FRAME' ? 240 : inter.tool === 'TEXT' ? 32 : 100;
      const w = dragged
        ? inter.tool === 'LINE' || inter.tool === 'ARROW'
          ? rawW
          : Math.max(4, Math.abs(rawW))
        : defaultW;
      const h = dragged
        ? inter.tool === 'LINE' || inter.tool === 'ARROW'
          ? rawH
          : Math.max(4, Math.abs(rawH))
        : defaultH;

      if (inter.tool === 'FRAME') {
        const id = createNodeId();
        const worldRect: Rect = { x, y, width: w, height: h };
        const enclosingId = findEnclosingArtboardId(
          doc,
          tab.activePageId,
          worldRect
        );
        const targetParentId = enclosingId ?? tab.activePageId;
        const localTransform = convertWorldTransformToParentLocal(
          doc,
          targetParentId,
          [1, 0, 0, 1, x, y]
        );
        const frame: FrameNode = {
          ...createBaseNodeFields('FRAME', {
            id,
            name: locale === 'zh-CN' ? '画板' : 'Frame',
            parentId: targetParentId,
            transform: localTransform,
            size: { width: w, height: h },
            fills: [
              {
                id: createNodeId(),
                type: 'SOLID',
                visible: true,
                opacity: 1,
                blendMode: 'NORMAL',
                color: { r: 1, g: 1, b: 1, a: 1 },
              },
            ],
          }),
          clipContent: true,
          layoutGrids: [],
          isArtboard: !enclosingId,
        };
        const res = dispatchTx(
          [{ op: 'create_node', parentId: targetParentId, node: frame }],
          'Create Frame'
        );
        if (res.ok) {
          setSelection([id]);
          setTool('SELECT');
        }
      } else if (inter.tool === 'TEXT') {
        const id = createNodeId();
        const worldRect: Rect = { x, y, width: w, height: h };
        const enclosingId = findEnclosingArtboardId(
          doc,
          tab.activePageId,
          worldRect
        );
        const targetParentId = enclosingId ?? tab.activePageId;
        const localTransform = convertWorldTransformToParentLocal(
          doc,
          targetParentId,
          [1, 0, 0, 1, x, y]
        );
        const initialText = locale === 'zh-CN' ? '矢量文本' : 'Vector Text';
        const textNode: TextNode = {
          ...createBaseNodeFields('TEXT', {
            id,
            name: locale === 'zh-CN' ? '文本' : 'Text',
            parentId: targetParentId,
            transform: localTransform,
            size: { width: w, height: h },
            fills: [
              {
                id: createNodeId(),
                type: 'SOLID',
                visible: true,
                opacity: 1,
                blendMode: 'NORMAL',
                color:
                  theme === 'light'
                    ? { r: 0.09, g: 0.11, b: 0.16, a: 1 }
                    : { r: 0.94, g: 0.96, b: 0.98, a: 1 },
              },
            ],
          }),
          rawText: initialText,
          runs: [
            {
              start: 0,
              end: initialText.length,
              fontFamily: locale === 'zh-CN' ? 'Microsoft YaHei' : 'Inter',
              fontWeight: 500,
              fontStyle: 'normal',
              fontSize: 24,
              lineHeight: { unit: 'AUTO', value: 0 },
              letterSpacing: { unit: 'PIXELS', value: 0 },
            },
          ],
          boxMode: 'AREA_AUTO_HEIGHT',
          writingMode: 'HORIZONTAL_TB',
          verticalAlign: 'TOP',
          textAlign: 'LEFT',
        };
        const res = dispatchTx(
          [{ op: 'create_node', parentId: targetParentId, node: textNode }],
          'Create Text'
        );
        if (res.ok) {
          setSelection([id]);
          setTool('SELECT');
          openTextEditorForNode(textNode);
        }
      } else {
        const shapeWorldRect: Rect =
          inter.tool === 'LINE' || inter.tool === 'ARROW'
            ? {
                x: Math.min(x, x + w),
                y: Math.min(y, y + h),
                width: Math.max(1, Math.abs(w)),
                height: Math.max(1, Math.abs(h)),
              }
            : { x, y, width: Math.max(1, w), height: Math.max(1, h) };
        const enclosingId = findEnclosingArtboardId(
          doc,
          tab.activePageId,
          shapeWorldRect
        );
        const targetParentId = enclosingId ?? tab.activePageId;
        const { op, nodeId } = buildCreateShapeOp(
          targetParentId,
          inter.tool,
          x,
          y,
          w,
          h,
          undefined,
          {
            strokeColor:
              theme === 'light'
                ? { r: 0.09, g: 0.11, b: 0.16, a: 1 }
                : { r: 0.9, g: 0.92, b: 0.96, a: 1 },
          }
        );
        if (op.op === 'create_node' && enclosingId) {
          op.node.transform = convertWorldTransformToParentLocal(
            doc,
            targetParentId,
            op.node.transform
          );
        }
        const res = dispatchTx([op], `Create ${inter.tool}`);
        if (res.ok) {
          setSelection([nodeId]);
          setTool('SELECT');
        }
      }

      renderFrame(screenPt);
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (activeTool === 'PEN' && penDraftRef.current.length >= 2) {
      commitPenPath(false);
      return;
    }
    if (activeTool !== 'SELECT') return;

    const screenPt = getCanvasPointerPos(canvas, e.clientX, e.clientY);
    const tab = getActiveTab();
    const doc = tab.store.getState();
    const worldPt = screenToWorld(screenPt, tab.camera);
    const hits = hitTestDocument(doc, tab.activePageId, worldPt, {
      deep: true,
      tolerance: 4 / tab.camera.zoom,
      spatialIndex: tab.spatialIndex,
    });
    if (hits.length === 0) return;

    const deepHitId = hits[hits.length - 1]!;
    setSelection([deepHitId]);
    const hitNode = doc.nodes[deepHitId];
    if (hitNode && hitNode.type === 'ARTBOARD_REF') {
      jumpToSourceArtboard(hitNode.id);
    } else if (hitNode && hitNode.type === 'TEXT') {
      openTextEditorForNode(hitNode);
    } else if (hitNode && hitNode.type === 'VECTOR_PATH') {
      setEditingPathNodeId(hitNode.id);
    }
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const canvas = canvasRef.current;
    if (canvas) {
      const screenPt = getCanvasPointerPos(canvas, e.clientX, e.clientY);
      const tab = getActiveTab();
      const doc = tab.store.getState();
      const worldPt = screenToWorld(screenPt, tab.camera);
      const labelHitId = hitTestArtboardTitleLabel(
        doc,
        tab.activePageId,
        worldPt,
        tab.camera.zoom
      );
      let hitId: NodeId | null = labelHitId;
      if (!hitId) {
        const deepHits = hitTestDocument(doc, tab.activePageId, worldPt, {
          deep: true,
          tolerance: 4 / tab.camera.zoom,
          spatialIndex: tab.spatialIndex,
        });
        hitId = resolveCanvasHitTarget(
          doc,
          tab.activePageId,
          deepHits,
          tab.selection,
          {
            deepSelect: e.ctrlKey || e.metaKey,
          }
        );
      }
      if (hitId && !tab.selection.includes(hitId)) {
        setSelection([hitId]);
      }
    }
    setContextMenu({ x: e.clientX, y: e.clientY });
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (e.dataTransfer?.types?.includes('Files')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    const files = e.dataTransfer?.files;
    if (!files || files.length === 0) return;
    e.preventDefault();
    const canvas = canvasRef.current;
    const tab = getActiveTab();
    const dropWorld = canvas
      ? screenToWorld(getCanvasPointerPos(canvas, e.clientX, e.clientY), tab.camera)
      : { x: 100, y: 100 };

    for (let i = 0; i < files.length; i += 1) {
      const file = files[i]!;
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.gfxproj')) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        openDocumentFromGfxProj(bytes, file.name);
      } else if (lower.endsWith('.svg') || file.type === 'image/svg+xml') {
        const text = await file.text();
        importSvgText(text, file.name.replace(/\.svg$/i, ''));
      } else if (
        file.type.startsWith('image/') ||
        /\.(png|jpe?g|webp|gif)$/i.test(lower)
      ) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        await importImageBytes(bytes, file.name, file.type || undefined, {
          x: Math.round(dropWorld.x + i * 24),
          y: Math.round(dropWorld.y + i * 24),
        });
      }
    }
  };

  return (
    <div
      className="vec-canvas-host"
      ref={hostRef}
      onDragOver={handleDragOver}
      onDrop={(e) => void handleDrop(e)}
    >
      {showRulers && (
        <>
          <div className="vec-ruler-corner" />
          <canvas className="vec-ruler-h" ref={rulerHRef} />
          <canvas className="vec-ruler-v" ref={rulerVRef} />
        </>
      )}

      <canvas
        ref={canvasRef}
        className="vec-canvas"
        style={{ cursor: cursorStyle }}
        data-testid="infinite-canvas"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onDoubleClick={handleDoubleClick}
        onContextMenu={handleContextMenu}
      />

      {inlineTextEdit && (
        <textarea
          className="vec-inline-text-editor"
          autoFocus
          value={inlineTextEdit.text}
          style={{
            left: inlineTextEdit.screenRect.x,
            top: inlineTextEdit.screenRect.y,
            width: inlineTextEdit.screenRect.width,
            height: inlineTextEdit.screenRect.height,
            fontSize: Math.max(11, Math.min(48, inlineTextEdit.fontSize)),
          }}
          onChange={(e) =>
            setInlineTextEdit((prev) =>
              prev ? { ...prev, text: e.target.value } : null
            )
          }
          onBlur={commitInlineTextEdit}
          onKeyDown={(e) => {
            if (
              e.key === 'Escape' ||
              (e.key === 'Enter' && (e.ctrlKey || e.metaKey))
            ) {
              e.preventDefault();
              commitInlineTextEdit();
            }
          }}
        />
      )}

      <ContextMenu
        position={contextMenu}
        onClose={() => setContextMenu(null)}
      />

      {/* AI Pin Annotation Overlay Dots */}
      {(() => {
        const curTab = getActiveTab();
        const curDoc = curTab.store.getState();
        const pins: AiAnnotationItem[] = Array.isArray(
          curDoc.metadata.aiAnnotations
        )
          ? curDoc.metadata.aiAnnotations.filter(
              (a) => a.pageId === curTab.activePageId && Boolean(curDoc.nodes[a.nodeId])
            )
          : [];
        if (pins.length === 0) return null;

        // Group pins by nodeId so multiple pins offset cleanly
        const byNode = new Map<string, AiAnnotationItem[]>();
        for (const p of pins) {
          const list = byNode.get(p.nodeId) ?? [];
          list.push(p);
          byNode.set(p.nodeId, list);
        }

        const activePin = activePinId
          ? pins.find((p) => p.id === activePinId) ?? null
          : null;

        return (
          <div className="vec-canvas-pins-layer" aria-hidden={false}>
            {Array.from(byNode.entries()).map(([nodeId, nodePins]) => {
              const bounds = computeNodeWorldBounds(curDoc, nodeId);
              const anchor = worldToScreen(
                { x: bounds.x + bounds.width, y: bounds.y },
                curTab.camera
              );
              return nodePins.map((pin, idx) => {
                const isOpen = pin.status === 'open';
                const left = anchor.x - 6 - idx * 20;
                const top = anchor.y - 10;
                return (
                  <button
                    key={pin.id}
                    type="button"
                    className={`vec-canvas-pin ${isOpen ? 'is-open' : 'is-resolved'} ${activePinId === pin.id ? 'is-selected' : ''}`}
                    style={{ left, top }}
                    title={pin.prompt}
                    data-testid={`canvas-ai-pin-${pin.id}`}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setSelection([pin.nodeId]);
                      setActivePinId((prev) =>
                        prev === pin.id ? null : pin.id
                      );
                    }}
                  >
                    {isOpen ? <Pin size={10} /> : <Check size={10} />}
                  </button>
                );
              });
            })}

            {activePin && (() => {
              const bounds = computeNodeWorldBounds(curDoc, activePin.nodeId);
              const anchor = worldToScreen(
                { x: bounds.x + bounds.width, y: bounds.y },
                curTab.camera
              );
              const hostW = hostRef.current?.clientWidth ?? 800;
              const hostH = hostRef.current?.clientHeight ?? 600;
              const popLeft = Math.max(8, Math.min(hostW - 258, anchor.x + 8));
              const popTop = Math.max(24, Math.min(hostH - 150, anchor.y + 8));
              const isOpen = activePin.status === 'open';
              return (
                <div
                  className="vec-canvas-pin-popover"
                  style={{ left: popLeft, top: popTop }}
                  data-testid="canvas-pin-popover"
                  onClick={(ev) => ev.stopPropagation()}
                >
                  <div className="vec-canvas-pin-popover-head">
                    <span className="vec-badge">
                      {isOpen
                        ? t('aiAnnotations.statusOpen')
                        : t('aiAnnotations.statusResolved')}
                    </span>
                    <button
                      type="button"
                      className="vec-btn vec-btn-icon vec-btn-sm"
                      onClick={() => setActivePinId(null)}
                    >
                      <X size={11} />
                    </button>
                  </div>
                  <div className="vec-canvas-pin-popover-body">
                    {activePin.prompt}
                  </div>
                  <div className="vec-canvas-pin-popover-actions">
                    {isOpen && (
                      <button
                        type="button"
                        className="vec-btn vec-btn-primary vec-btn-sm"
                        onClick={() => {
                          setSelection([activePin.nodeId]);
                          setShowAiSidebar(true);
                          setAiSidebarTab('chat');
                          setAiRunDraft({
                            prompt: activePin.prompt,
                            scopeNodeId: activePin.nodeId,
                            autoSend: true,
                          });
                          setActivePinId(null);
                        }}
                      >
                        <Send size={10} />
                        <span>{t('aiSidebar.pinSendToAi')}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="vec-btn vec-btn-outline vec-btn-sm"
                      onClick={() =>
                        isOpen
                          ? resolveAiAnnotation(activePin.id)
                          : reopenAiAnnotation(activePin.id)
                      }
                    >
                      <Check size={10} />
                      <span>
                        {isOpen
                          ? t('aiSidebar.pinResolve')
                          : t('aiSidebar.pinReopen')}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="vec-btn vec-btn-icon vec-btn-sm"
                      onClick={() => {
                        deleteAiAnnotation(activePin.id);
                        setActivePinId(null);
                      }}
                    >
                      <Trash2 size={10} />
                    </button>
                  </div>
                </div>
              );
            })()}
          </div>
        );
      })()}
    </div>
  );
};
