import { Bezier } from 'bezier-js';
import type {
  BooleanOperationKind,
  BooleanOpNode,
  DocumentState,
  Matrix2D,
  NodeId,
  Point,
  SceneNode,
  TransientRenderCache,
  VectorNetwork,
  VectorRegion,
  VectorSegment,
  VectorVertex,
} from '@vector/core-doc';
import {
  applyMatrixToPoint,
  identityMatrix,
  multiplyMatrices,
  type MatrixDocument,
} from './matrix.js';
import { initPathKit, type PathCommand, type PathKit, type SkPath } from './pathkit.js';
import {
  getVectorNetworkBounds,
  isPointInVectorNetwork,
  shapeNodeToVectorNetwork,
} from './vector-network.js';

const DEGENERATE_EPS = 1e-6;
const AREA_EPS = 1e-6;

function isNonZeroPoint(pt: Point | undefined, eps = 1e-9): boolean {
  if (!pt) return false;
  return Math.abs(pt.x) > eps || Math.abs(pt.y) > eps;
}

function pointsClose(a: Point, b: Point, eps = DEGENERATE_EPS): boolean {
  return Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps;
}

function cloneVectorNetwork(network: VectorNetwork): VectorNetwork {
  return {
    vertices: network.vertices.map((v) => ({ ...v })),
    segments: network.segments.map((s) => ({
      ...s,
      ...(s.tangentStart ? { tangentStart: { ...s.tangentStart } } : {}),
      ...(s.tangentEnd ? { tangentEnd: { ...s.tangentEnd } } : {}),
    })),
    regions: network.regions.map((r) => ({
      fillRule: r.fillRule,
      loops: r.loops.map((loop) => [...loop]),
    })),
  };
}

function segmentChordLength(
  seg: VectorSegment,
  v0: VectorVertex,
  v1: VectorVertex
): number {
  const chord = Math.hypot(v1.x - v0.x, v1.y - v0.y);
  const t0 = seg.tangentStart ? Math.hypot(seg.tangentStart.x, seg.tangentStart.y) : 0;
  const t1 = seg.tangentEnd ? Math.hypot(seg.tangentEnd.x, seg.tangentEnd.y) : 0;
  return Math.max(chord, t0, t1);
}

function computeOrientedSegmentSignedArea(
  seg: VectorSegment,
  forward: boolean,
  v0: VectorVertex,
  v1: VectorVertex
): number {
  const p0 = forward ? v0 : v1;
  const p3 = forward ? v1 : v0;
  const tStart = forward ? seg.tangentStart : seg.tangentEnd;
  const tEnd = forward ? seg.tangentEnd : seg.tangentStart;

  if (!isNonZeroPoint(tStart) && !isNonZeroPoint(tEnd)) {
    return 0.5 * (p0.x * p3.y - p3.x * p0.y);
  }

  const p1 = { x: p0.x + (tStart?.x ?? 0), y: p0.y + (tStart?.y ?? 0) };
  const p2 = { x: p3.x + (tEnd?.x ?? 0), y: p3.y + (tEnd?.y ?? 0) };

  const cross = (a: Point, b: Point): number => a.x * b.y - b.x * a.y;
  return (
    (6 * cross(p0, p1) +
      3 * cross(p0, p2) +
      cross(p0, p3) +
      3 * cross(p1, p2) +
      3 * cross(p1, p3) +
      6 * cross(p2, p3)) /
    20
  );
}

export function computeLoopSignedArea(
  network: VectorNetwork,
  loopSegIds: string[]
): number {
  if (loopSegIds.length === 0) return 0;
  const vertexMap = new Map(network.vertices.map((v) => [v.id, v]));
  const segmentMap = new Map(network.segments.map((s) => [s.id, s]));

  const firstSeg = segmentMap.get(loopSegIds[0]);
  if (!firstSeg) return 0;

  let currId = firstSeg.start;
  if (loopSegIds.length > 1) {
    const secondSeg = segmentMap.get(loopSegIds[1]);
    if (
      secondSeg &&
      firstSeg.end !== secondSeg.start &&
      firstSeg.end !== secondSeg.end &&
      (firstSeg.start === secondSeg.start || firstSeg.start === secondSeg.end)
    ) {
      currId = firstSeg.end;
    }
  }

  let area = 0;
  for (const segId of loopSegIds) {
    const seg = segmentMap.get(segId);
    if (!seg) continue;
    const v0 = vertexMap.get(seg.start);
    const v1 = vertexMap.get(seg.end);
    if (!v0 || !v1) continue;
    const forward = seg.start === currId;
    area += computeOrientedSegmentSignedArea(seg, forward, v0, v1);
    currId = forward ? seg.end : seg.start;
  }
  return area;
}

function isLoopCollinearLine(
  network: VectorNetwork,
  loopSegIds: string[],
  eps = DEGENERATE_EPS
): boolean {
  const vertexMap = new Map(network.vertices.map((v) => [v.id, v]));
  const segmentMap = new Map(network.segments.map((s) => [s.id, s]));
  const pts: Point[] = [];
  for (const sId of loopSegIds) {
    const seg = segmentMap.get(sId);
    if (!seg) continue;
    if (isNonZeroPoint(seg.tangentStart, eps) || isNonZeroPoint(seg.tangentEnd, eps)) {
      return false;
    }
    const v0 = vertexMap.get(seg.start);
    const v1 = vertexMap.get(seg.end);
    if (v0) pts.push(v0);
    if (v1) pts.push(v1);
  }
  if (pts.length < 3) return true;
  const p0 = pts[0];
  let pFar = pts[1];
  let maxD = 0;
  for (let i = 1; i < pts.length; i += 1) {
    const d = Math.hypot(pts[i].x - p0.x, pts[i].y - p0.y);
    if (d > maxD) {
      maxD = d;
      pFar = pts[i];
    }
  }
  if (maxD <= eps) return true;
  const ux = (pFar.x - p0.x) / maxD;
  const uy = (pFar.y - p0.y) / maxD;
  for (const pt of pts) {
    const perp = Math.abs((pt.x - p0.x) * uy - (pt.y - p0.y) * ux);
    if (perp > eps) return false;
  }
  return true;
}

/**
 * Cleans sub-epsilon degenerate segments, snaps nearly-coincident vertices within a loop,
 * and drops zero-area / degenerate loops so PathKit receives clean topology.
 */
export function cleanVectorNetwork(
  network: VectorNetwork,
  eps = DEGENERATE_EPS,
  allowSelfIntersectingZeroNetArea = false
): VectorNetwork {
  if (network.vertices.length === 0 || network.segments.length === 0) {
    return { vertices: [], segments: [], regions: [] };
  }

  const cloned = cloneVectorNetwork(network);
  const vertexMap = new Map<string, VectorVertex>();
  for (const v of cloned.vertices) {
    if (!Number.isFinite(v.x) || !Number.isFinite(v.y)) continue;
    vertexMap.set(v.id, v);
  }

  // Filter out strictly degenerate self-segments of sub-epsilon length
  const validSegmentIds = new Set<string>();
  const keptSegments: VectorSegment[] = [];
  const collapsedTo = new Map<string, string>();

  const resolveVertexId = (id: string): string => {
    let curr = id;
    const seen = new Set<string>();
    while (collapsedTo.has(curr) && !seen.has(curr)) {
      seen.add(curr);
      curr = collapsedTo.get(curr)!;
    }
    return curr;
  };

  for (const seg of cloned.segments) {
    const sId = resolveVertexId(seg.start);
    const eId = resolveVertexId(seg.end);
    const v0 = vertexMap.get(sId);
    const v1 = vertexMap.get(eId);
    if (!v0 || !v1) continue;

    const len = segmentChordLength({ ...seg, start: sId, end: eId }, v0, v1);
    if (len <= eps) {
      if (sId !== eId) {
        collapsedTo.set(eId, sId);
      }
      continue;
    }
    if (
      sId === eId &&
      !isNonZeroPoint(seg.tangentStart, eps) &&
      !isNonZeroPoint(seg.tangentEnd, eps)
    ) {
      continue;
    }

    const cleanedSeg: VectorSegment = {
      id: seg.id,
      start: sId,
      end: eId,
      ...(isNonZeroPoint(seg.tangentStart, eps)
        ? { tangentStart: seg.tangentStart }
        : {}),
      ...(isNonZeroPoint(seg.tangentEnd, eps)
        ? { tangentEnd: seg.tangentEnd }
        : {}),
    };
    keptSegments.push(cleanedSeg);
    validSegmentIds.add(cleanedSeg.id);
  }

  // Clean loops & drop zero-area loops (while preserving 2D self-intersecting bowties prior to PathKit simplify)
  const tempNet: VectorNetwork = {
    vertices: cloned.vertices,
    segments: keptSegments,
    regions: [],
  };

  const cleanedRegions: VectorRegion[] = [];
  const referencedVertices = new Set<string>();

  for (const region of cloned.regions) {
    const keptLoops: string[][] = [];
    for (const loop of region.loops) {
      const filteredLoop = loop.filter((id) => validSegmentIds.has(id));
      if (filteredLoop.length === 0) continue;
      const area = Math.abs(computeLoopSignedArea(tempNet, filteredLoop));
      if (area <= AREA_EPS) {
        if (!allowSelfIntersectingZeroNetArea || isLoopCollinearLine(tempNet, filteredLoop, eps)) {
          continue;
        }
      }
      keptLoops.push(filteredLoop);
    }
    if (keptLoops.length > 0) {
      cleanedRegions.push({
        fillRule: region.fillRule,
        loops: keptLoops,
      });
    }
  }

  // Keep segments used by kept regions or open segments (not part of any original region)
  const originalRegionSegs = new Set<string>();
  for (const r of cloned.regions) {
    for (const l of r.loops) {
      for (const sId of l) originalRegionSegs.add(sId);
    }
  }
  const keptRegionSegs = new Set<string>();
  for (const r of cleanedRegions) {
    for (const l of r.loops) {
      for (const sId of l) keptRegionSegs.add(sId);
    }
  }

  const finalSegments = keptSegments.filter(
    (s) => keptRegionSegs.has(s.id) || !originalRegionSegs.has(s.id)
  );
  for (const s of finalSegments) {
    referencedVertices.add(s.start);
    referencedVertices.add(s.end);
  }

  const finalVertices = cloned.vertices.filter((v) =>
    referencedVertices.has(v.id)
  );

  return {
    vertices: finalVertices,
    segments: finalSegments,
    regions: cleanedRegions,
  };
}

function addSegmentToSkPath(
  skPath: SkPath,
  seg: VectorSegment,
  forward: boolean,
  v0: VectorVertex,
  v1: VectorVertex
): string {
  const startV = forward ? v0 : v1;
  const endV = forward ? v1 : v0;
  const t0 = forward ? seg.tangentStart : seg.tangentEnd;
  const t1 = forward ? seg.tangentEnd : seg.tangentStart;

  if (isNonZeroPoint(t0, 1e-9) || isNonZeroPoint(t1, 1e-9)) {
    skPath.cubicTo(
      startV.x + (t0?.x ?? 0),
      startV.y + (t0?.y ?? 0),
      endV.x + (t1?.x ?? 0),
      endV.y + (t1?.y ?? 0),
      endV.x,
      endV.y
    );
  } else {
    skPath.lineTo(endV.x, endV.y);
  }
  return endV.id;
}

export function vectorNetworkToSkPath(
  pk: PathKit,
  network: VectorNetwork,
  fillRuleOverride?: 'nonzero' | 'evenodd'
): SkPath {
  const skPath = pk.NewPath();
  const fillRule =
    fillRuleOverride ?? network.regions[0]?.fillRule ?? 'nonzero';
  skPath.setFillType(
    fillRule === 'evenodd' ? pk.FillType.EVENODD : pk.FillType.WINDING
  );

  const vertexMap = new Map(network.vertices.map((v) => [v.id, v]));
  const segmentMap = new Map(network.segments.map((s) => [s.id, s]));
  const emitted = new Set<string>();

  for (const region of network.regions) {
    for (const loop of region.loops) {
      if (loop.length === 0) continue;
      const firstSeg = segmentMap.get(loop[0]);
      if (!firstSeg) continue;

      let startVertexId = firstSeg.start;
      if (loop.length > 1) {
        const secondSeg = segmentMap.get(loop[1]);
        if (
          secondSeg &&
          firstSeg.end !== secondSeg.start &&
          firstSeg.end !== secondSeg.end &&
          (firstSeg.start === secondSeg.start ||
            firstSeg.start === secondSeg.end)
        ) {
          startVertexId = firstSeg.end;
        }
      }

      const startV = vertexMap.get(startVertexId);
      if (!startV) continue;

      skPath.moveTo(startV.x, startV.y);
      let currId = startVertexId;

      for (let i = 0; i < loop.length; i += 1) {
        const segId = loop[i];
        const seg = segmentMap.get(segId);
        if (!seg) continue;
        emitted.add(segId);

        const v0 = vertexMap.get(seg.start);
        const v1 = vertexMap.get(seg.end);
        if (!v0 || !v1) continue;

        const forward = seg.start === currId;
        const isLast = i === loop.length - 1;
        const endId = forward ? seg.end : seg.start;
        const isStraight =
          !isNonZeroPoint(seg.tangentStart, 1e-9) &&
          !isNonZeroPoint(seg.tangentEnd, 1e-9);

        if (isLast && isStraight && endId === startVertexId) {
          continue;
        }

        currId = addSegmentToSkPath(skPath, seg, forward, v0, v1);
      }
      skPath.close();
    }
  }

  // Emit remaining open segments
  let openEndId: string | null = null;
  for (const seg of network.segments) {
    if (emitted.has(seg.id)) continue;
    emitted.add(seg.id);

    const v0 = vertexMap.get(seg.start);
    const v1 = vertexMap.get(seg.end);
    if (!v0 || !v1) continue;

    if (openEndId === seg.start) {
      openEndId = addSegmentToSkPath(skPath, seg, true, v0, v1);
    } else if (openEndId === seg.end) {
      openEndId = addSegmentToSkPath(skPath, seg, false, v0, v1);
    } else {
      skPath.moveTo(v0.x, v0.y);
      openEndId = addSegmentToSkPath(skPath, seg, true, v0, v1);
    }
  }

  return skPath;
}

function appendConicAsCubics(
  p0: Point,
  p1: Point,
  p2: Point,
  w: number,
  emitCubic: (c1: Point, c2: Point, end: Point) => void
): void {
  if (!Number.isFinite(w) || w <= 0) {
    emitCubic(p0, p2, p2);
    return;
  }

  if (w < 0.7) {
    // Subdivide conic once at t = 0.5 using rational De Casteljau
    const denom = 1 + w;
    const mid: Point = {
      x: (p0.x + 2 * w * p1.x + p2.x) / (2 * denom),
      y: (p0.y + 2 * w * p1.y + p2.y) / (2 * denom),
    };
    const q0: Point = {
      x: (p0.x + w * p1.x) / denom,
      y: (p0.y + w * p1.y) / denom,
    };
    const q1: Point = {
      x: (w * p1.x + p2.x) / denom,
      y: (w * p1.y + p2.y) / denom,
    };
    const wHalf = Math.sqrt((1 + w) * 0.5);
    appendConicAsCubics(p0, q0, mid, wHalf, emitCubic);
    appendConicAsCubics(mid, q1, p2, wHalf, emitCubic);
    return;
  }

  const k = (4 * w) / (3 * (1 + w));
  const c1: Point = {
    x: p0.x + k * (p1.x - p0.x),
    y: p0.y + k * (p1.y - p0.y),
  };
  const c2: Point = {
    x: p2.x + k * (p1.x - p2.x),
    y: p2.y + k * (p1.y - p2.y),
  };
  emitCubic(c1, c2, p2);
}

export function skPathToVectorNetwork(
  pk: PathKit,
  skPath: SkPath,
  eps = DEGENERATE_EPS
): VectorNetwork {
  const cmds: PathCommand[] = skPath.toCmds();
  if (cmds.length === 0) {
    return { vertices: [], segments: [], regions: [] };
  }

  const fillTypeStr = skPath.getFillTypeString();
  const fillRule: 'nonzero' | 'evenodd' =
    fillTypeStr === 'evenodd' || fillTypeStr === 'inverse_evenodd'
      ? 'evenodd'
      : 'nonzero';

  const vertices: VectorVertex[] = [];
  const segments: VectorSegment[] = [];
  const closedLoops: string[][] = [];

  let vCounter = 0;
  let sCounter = 0;
  const nextVId = (): string => `v_${vCounter++}`;
  const nextSId = (): string => `s_${sCounter++}`;

  const addVertex = (x: number, y: number): VectorVertex => {
    const v: VectorVertex = {
      id: nextVId(),
      x,
      y,
      handleMirroring: 'NONE',
    };
    vertices.push(v);
    return v;
  };

  let curV: VectorVertex | null = null;
  let subStartV: VectorVertex | null = null;
  let subSegIds: string[] = [];

  const pushCubic = (c1: Point, c2: Point, endPt: Point): void => {
    if (!curV) {
      curV = addVertex(0, 0);
      subStartV = curV;
    }
    const tStart = { x: c1.x - curV.x, y: c1.y - curV.y };
    const tEnd = { x: c2.x - endPt.x, y: c2.y - endPt.y };
    const chord = Math.hypot(endPt.x - curV.x, endPt.y - curV.y);
    const maxLen = Math.max(
      chord,
      Math.hypot(tStart.x, tStart.y),
      Math.hypot(tEnd.x, tEnd.y)
    );
    if (maxLen <= eps) {
      return;
    }
    const nextV = addVertex(endPt.x, endPt.y);
    const seg: VectorSegment = {
      id: nextSId(),
      start: curV.id,
      end: nextV.id,
      ...(isNonZeroPoint(tStart, 1e-9) ? { tangentStart: tStart } : {}),
      ...(isNonZeroPoint(tEnd, 1e-9) ? { tangentEnd: tEnd } : {}),
    };
    segments.push(seg);
    subSegIds.push(seg.id);
    curV = nextV;
  };

  for (const cmd of cmds) {
    const verb = cmd[0];
    if (verb === pk.MOVE_VERB) {
      curV = addVertex(cmd[1], cmd[2]);
      subStartV = curV;
      subSegIds = [];
    } else if (verb === pk.LINE_VERB) {
      if (!curV) {
        curV = addVertex(0, 0);
        subStartV = curV;
      }
      const x = cmd[1];
      const y = cmd[2];
      if (pointsClose(curV, { x, y }, eps)) {
        continue;
      }
      const nextV = addVertex(x, y);
      const seg: VectorSegment = {
        id: nextSId(),
        start: curV.id,
        end: nextV.id,
      };
      segments.push(seg);
      subSegIds.push(seg.id);
      curV = nextV;
    } else if (verb === pk.QUAD_VERB) {
      if (!curV) {
        curV = addVertex(0, 0);
        subStartV = curV;
      }
      const qx = cmd[1];
      const qy = cmd[2];
      const x = cmd[3];
      const y = cmd[4];
      const c1 = {
        x: curV.x + (2 / 3) * (qx - curV.x),
        y: curV.y + (2 / 3) * (qy - curV.y),
      };
      const c2 = {
        x: x + (2 / 3) * (qx - x),
        y: y + (2 / 3) * (qy - y),
      };
      pushCubic(c1, c2, { x, y });
    } else if (verb === pk.CONIC_VERB) {
      if (!curV) {
        curV = addVertex(0, 0);
        subStartV = curV;
      }
      const cx = cmd[1];
      const cy = cmd[2];
      const x = cmd[3];
      const y = cmd[4];
      const w = cmd[5];
      appendConicAsCubics(
        { x: curV.x, y: curV.y },
        { x: cx, y: cy },
        { x, y },
        w,
        pushCubic
      );
    } else if (verb === pk.CUBIC_VERB) {
      pushCubic(
        { x: cmd[1], y: cmd[2] },
        { x: cmd[3], y: cmd[4] },
        { x: cmd[5], y: cmd[6] }
      );
    } else if (verb === pk.CLOSE_VERB) {
      if (curV && subStartV && subSegIds.length > 0) {
        if (curV.id !== subStartV.id) {
          if (pointsClose(curV, subStartV, eps)) {
            const lastSegId = subSegIds[subSegIds.length - 1];
            const lastSeg = segments.find((s) => s.id === lastSegId);
            if (lastSeg) {
              if (lastSeg.tangentEnd) {
                const absC2x = curV.x + lastSeg.tangentEnd.x;
                const absC2y = curV.y + lastSeg.tangentEnd.y;
                lastSeg.tangentEnd = {
                  x: absC2x - subStartV.x,
                  y: absC2y - subStartV.y,
                };
              }
              lastSeg.end = subStartV.id;
            }
            const idx = vertices.findIndex((v) => v.id === curV!.id);
            if (idx !== -1) vertices.splice(idx, 1);
          } else {
            const closeSeg: VectorSegment = {
              id: nextSId(),
              start: curV.id,
              end: subStartV.id,
            };
            segments.push(closeSeg);
            subSegIds.push(closeSeg.id);
          }
        }
        closedLoops.push(subSegIds);
      }
      curV = subStartV;
      subSegIds = [];
    }
  }

  const rawNetwork: VectorNetwork = {
    vertices,
    segments,
    regions:
      closedLoops.length > 0 ? [{ fillRule, loops: closedLoops }] : [],
  };

  return cleanVectorNetwork(rawNetwork, eps);
}

function isSkPathValidNonEmpty(pk: PathKit, skPath: SkPath | null): boolean {
  if (!skPath || skPath.isDeleted()) return false;
  const cmds = skPath.toCmds();
  if (cmds.length === 0) return false;
  const b = skPath.getBounds();
  if (
    !Number.isFinite(b.fLeft) ||
    !Number.isFinite(b.fRight) ||
    !Number.isFinite(b.fTop) ||
    !Number.isFinite(b.fBottom)
  ) {
    return false;
  }
  const w = b.fRight - b.fLeft;
  const h = b.fBottom - b.fTop;
  if (w <= DEGENERATE_EPS || h <= DEGENERATE_EPS) {
    return false;
  }
  // Check actual cleaned network area to discard collinear zero-area slivers
  const net = skPathToVectorNetwork(pk, skPath);
  return net.regions.some((r) => r.loops.length > 0);
}

function simplifyAndCleanSkPath(pk: PathKit, raw: SkPath): SkPath | null {
  const work = raw.copy();
  const simplified = work.simplify();
  if (!simplified) {
    if (!work.isDeleted()) work.delete();
    return null;
  }
  // Re-build through cleanVectorNetwork to strip sub-1e-6 slivers or zero-area loops
  const cleanedNet = skPathToVectorNetwork(pk, simplified);
  if (!work.isDeleted()) work.delete();
  if (cleanedNet.regions.length === 0) {
    return null;
  }
  const cleanSk = vectorNetworkToSkPath(pk, cleanedNet);
  if (!isSkPathValidNonEmpty(pk, cleanSk)) {
    cleanSk.delete();
    return null;
  }
  return cleanSk;
}

function prepareInputSkPath(
  pk: PathKit,
  network: VectorNetwork
): SkPath | null {
  const cleaned = cleanVectorNetwork(network, DEGENERATE_EPS, true);
  if (cleaned.regions.length === 0 || cleaned.segments.length === 0) {
    return null;
  }
  const raw = vectorNetworkToSkPath(pk, cleaned);
  const result = simplifyAndCleanSkPath(pk, raw);
  raw.delete();
  return result;
}

function findStrictInteriorPoint(loopNet: VectorNetwork): Point | null {
  const bounds = getVectorNetworkBounds(loopNet);
  if (bounds.width <= DEGENERATE_EPS || bounds.height <= DEGENERATE_EPS) {
    return null;
  }

  const vertexMap = new Map(loopNet.vertices.map((v) => [v.id, v]));
  const vertexYs = loopNet.vertices.map((v) => v.y);

  const fractions = [0.5, 0.37, 0.63, 0.23, 0.77, 0.13, 0.87, 0.05, 0.95];
  for (const frac of fractions) {
    let y = bounds.y + bounds.height * frac;
    // Nudge slightly if scanline hits any vertex Y exactly
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (vertexYs.every((vy) => Math.abs(vy - y) > 1e-5)) break;
      y += bounds.height * 0.00137 * (attempt + 1);
    }

    const xs: number[] = [];
    for (const seg of loopNet.segments) {
      const v0 = vertexMap.get(seg.start);
      const v1 = vertexMap.get(seg.end);
      if (!v0 || !v1) continue;

      if (!isNonZeroPoint(seg.tangentStart) && !isNonZeroPoint(seg.tangentEnd)) {
        const y0 = v0.y;
        const y1 = v1.y;
        if ((y0 <= y && y1 > y) || (y1 <= y && y0 > y)) {
          const xCross = v0.x + ((y - y0) * (v1.x - v0.x)) / (y1 - y0);
          xs.push(xCross);
        }
      } else {
        const c1 = {
          x: v0.x + (seg.tangentStart?.x ?? 0),
          y: v0.y + (seg.tangentStart?.y ?? 0),
        };
        const c2 = {
          x: v1.x + (seg.tangentEnd?.x ?? 0),
          y: v1.y + (seg.tangentEnd?.y ?? 0),
        };
        const curve = new Bezier(v0, c1, c2, v1);
        const box = curve.bbox();
        if (y < box.y.min || y > box.y.max) continue;

        const yExtrema = curve.extrema().y.filter((t) => t > 1e-9 && t < 1 - 1e-9);
        const cuts = [0, ...yExtrema, 1].sort((a, b) => a - b);
        for (let i = 0; i < cuts.length - 1; i += 1) {
          const t0 = cuts[i];
          const t1 = cuts[i + 1];
          if (t1 - t0 <= 1e-12) continue;
          const sub =
            t0 === 0 && t1 === 1
              ? curve
              : t0 === 0
                ? curve.split(t1).left
                : t1 === 1
                  ? curve.split(t0).right
                  : curve.split(t0, t1);
          const sy0 = sub.points[0].y;
          const sy1 = sub.points[sub.order].y;
          const minSy = Math.min(sy0, sy1);
          const maxSy = Math.max(sy0, sy1);
          if (y < minSy || y >= maxSy || sy0 === sy1) continue;

          const inc = sy1 > sy0;
          let lo = 0;
          let hi = 1;
          for (let iter = 0; iter < 36; iter += 1) {
            const mid = (lo + hi) * 0.5;
            const ym = sub.compute(mid).y;
            if (inc ? ym < y : ym > y) lo = mid;
            else hi = mid;
          }
          xs.push(sub.compute((lo + hi) * 0.5).x);
        }
      }
    }

    if (xs.length >= 2) {
      xs.sort((a, b) => a - b);
      let bestMid: number | null = null;
      let bestSpan = 0;
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const span = xs[i + 1] - xs[i];
        if (span > bestSpan) {
          bestSpan = span;
          bestMid = (xs[i] + xs[i + 1]) * 0.5;
        }
      }
      if (bestMid !== null && bestSpan > DEGENERATE_EPS) {
        const pt = { x: bestMid, y };
        if (isPointInVectorNetwork(loopNet, pt, 'evenodd')) {
          return pt;
        }
      }
    }
  }

  return null;
}

function extractSingleLoopNetwork(
  source: VectorNetwork,
  loopSegIds: string[]
): VectorNetwork {
  const vertexMap = new Map(source.vertices.map((v) => [v.id, v]));
  const segmentMap = new Map(source.segments.map((s) => [s.id, s]));

  const usedVertices = new Map<string, VectorVertex>();
  const newSegments: VectorSegment[] = [];
  const newLoop: string[] = [];

  for (const sId of loopSegIds) {
    const seg = segmentMap.get(sId);
    if (!seg) continue;
    const v0 = vertexMap.get(seg.start);
    const v1 = vertexMap.get(seg.end);
    if (!v0 || !v1) continue;
    if (!usedVertices.has(v0.id)) usedVertices.set(v0.id, { ...v0 });
    if (!usedVertices.has(v1.id)) usedVertices.set(v1.id, { ...v1 });

    newSegments.push({
      ...seg,
      ...(seg.tangentStart ? { tangentStart: { ...seg.tangentStart } } : {}),
      ...(seg.tangentEnd ? { tangentEnd: { ...seg.tangentEnd } } : {}),
    });
    newLoop.push(seg.id);
  }

  return {
    vertices: Array.from(usedVertices.values()),
    segments: newSegments,
    regions:
      newLoop.length > 0 ? [{ fillRule: 'evenodd', loops: [newLoop] }] : [],
  };
}

function mergeVectorNetworksIntoOne(
  pieces: VectorNetwork[],
  fillRule: 'nonzero' | 'evenodd' = 'evenodd'
): VectorNetwork {
  const vertices: VectorVertex[] = [];
  const segments: VectorSegment[] = [];
  const loops: string[][] = [];

  let vIdx = 0;
  let sIdx = 0;

  for (const piece of pieces) {
    const vRemap = new Map<string, string>();
    for (const v of piece.vertices) {
      const newId = `v_${vIdx++}`;
      vRemap.set(v.id, newId);
      vertices.push({ ...v, id: newId });
    }
    const sRemap = new Map<string, string>();
    for (const s of piece.segments) {
      const newId = `s_${sIdx++}`;
      sRemap.set(s.id, newId);
      segments.push({
        id: newId,
        start: vRemap.get(s.start) ?? s.start,
        end: vRemap.get(s.end) ?? s.end,
        ...(s.tangentStart ? { tangentStart: { ...s.tangentStart } } : {}),
        ...(s.tangentEnd ? { tangentEnd: { ...s.tangentEnd } } : {}),
      });
    }
    for (const region of piece.regions) {
      for (const loop of region.loops) {
        const mapped = loop
          .map((id) => sRemap.get(id))
          .filter((id): id is string => id !== undefined);
        if (mapped.length > 0) {
          loops.push(mapped);
        }
      }
    }
  }

  return {
    vertices,
    segments,
    regions: loops.length > 0 ? [{ fillRule, loops }] : [],
  };
}

/**
 * Splits a simplified SkPath into topologically connected closed face components
 * (each outer boundary + its immediately enclosed holes).
 */
function splitSkPathIntoConnectedFaces(
  pk: PathKit,
  skPath: SkPath
): VectorNetwork[] {
  const net = skPathToVectorNetwork(pk, skPath);
  if (net.regions.length === 0) return [];

  const allLoops: string[][] = [];
  for (const r of net.regions) {
    for (const l of r.loops) {
      if (l.length > 0) allLoops.push(l);
    }
  }
  if (allLoops.length === 0) return [];

  if (allLoops.length === 1) {
    const area = Math.abs(computeLoopSignedArea(net, allLoops[0]));
    return area > AREA_EPS ? [net] : [];
  }

  interface LoopInfo {
    index: number;
    loopNet: VectorNetwork;
    area: number;
    bounds: { x: number; y: number; width: number; height: number };
    interiorPt: Point;
    parentIdx: number | null;
    depth: number;
  }

  const infos: LoopInfo[] = [];
  for (let i = 0; i < allLoops.length; i += 1) {
    const loopNet = extractSingleLoopNetwork(net, allLoops[i]);
    const area = Math.abs(computeLoopSignedArea(loopNet, allLoops[i]));
    if (area <= AREA_EPS) continue;
    const interiorPt = findStrictInteriorPoint(loopNet);
    if (!interiorPt) continue;
    infos.push({
      index: infos.length,
      loopNet,
      area,
      bounds: getVectorNetworkBounds(loopNet),
      interiorPt,
      parentIdx: null,
      depth: 0,
    });
  }

  if (infos.length === 0) return [];
  if (infos.length === 1) {
    return [infos[0].loopNet];
  }

  // Sort descending by area so any enclosing parent precedes its children
  infos.sort((a, b) => b.area - a.area);
  for (let i = 0; i < infos.length; i += 1) {
    infos[i].index = i;
  }

  for (let i = 0; i < infos.length; i += 1) {
    const child = infos[i];
    // Search upward from smallest enclosing candidate to largest
    for (let j = i - 1; j >= 0; j -= 1) {
      const cand = infos[j];
      if (cand.area <= child.area + AREA_EPS) continue;
      if (
        child.interiorPt.x < cand.bounds.x ||
        child.interiorPt.x > cand.bounds.x + cand.bounds.width ||
        child.interiorPt.y < cand.bounds.y ||
        child.interiorPt.y > cand.bounds.y + cand.bounds.height
      ) {
        continue;
      }
      if (isPointInVectorNetwork(cand.loopNet, child.interiorPt, 'evenodd')) {
        child.parentIdx = cand.index;
        child.depth = cand.depth + 1;
        break;
      }
    }
  }

  // Even-depth contours are outer faces; odd-depth contours are holes belonging to parentIdx
  const faceGroups = new Map<number, VectorNetwork[]>();
  for (const info of infos) {
    if (info.depth % 2 === 0) {
      faceGroups.set(info.index, [info.loopNet]);
    } else if (info.parentIdx !== null) {
      const group = faceGroups.get(info.parentIdx);
      if (group) {
        group.push(info.loopNet);
      }
    }
  }

  const faces: VectorNetwork[] = [];
  for (const group of faceGroups.values()) {
    faces.push(
      group.length === 1
        ? group[0]
        : mergeVectorNetworksIntoOne(group, 'evenodd')
    );
  }
  return faces;
}

function rectsOverlap(
  a: { fLeft: number; fTop: number; fRight: number; fBottom: number },
  b: { fLeft: number; fTop: number; fRight: number; fBottom: number }
): boolean {
  return (
    a.fLeft <= b.fRight + DEGENERATE_EPS &&
    a.fRight >= b.fLeft - DEGENERATE_EPS &&
    a.fTop <= b.fBottom + DEGENERATE_EPS &&
    a.fBottom >= b.fTop - DEGENERATE_EPS
  );
}

async function performDivide(
  pk: PathKit,
  inputs: SkPath[]
): Promise<VectorNetwork[]> {
  if (inputs.length === 0) return [];

  interface ActivePiece {
    skPath: SkPath;
    network: VectorNetwork;
    bounds: { fLeft: number; fTop: number; fRight: number; fBottom: number };
  }

  let pieces: ActivePiece[] = [];

  const pushFacesFromSkPath = (
    target: ActivePiece[],
    rawPath: SkPath | null
  ): void => {
    if (!rawPath) return;
    const cleaned = simplifyAndCleanSkPath(pk, rawPath);
    if (!cleaned) return;
    const faces = splitSkPathIntoConnectedFaces(pk, cleaned);
    cleaned.delete();
    for (const faceNet of faces) {
      const faceSk = vectorNetworkToSkPath(pk, faceNet, 'evenodd');
      if (isSkPathValidNonEmpty(pk, faceSk)) {
        target.push({
          skPath: faceSk,
          network: faceNet,
          bounds: faceSk.getBounds(),
        });
      } else {
        faceSk.delete();
      }
    }
  };

  for (const input of inputs) {
    const inputBounds = input.getBounds();
    const nextPieces: ActivePiece[] = [];
    const overlappingPieces: SkPath[] = [];

    for (const piece of pieces) {
      if (!rectsOverlap(piece.bounds, inputBounds)) {
        nextPieces.push(piece);
        continue;
      }

      overlappingPieces.push(piece.skPath);

      const inter = pk.MakeFromOp(piece.skPath, input, pk.PathOp.INTERSECT);
      pushFacesFromSkPath(nextPieces, inter);
      if (inter && !inter.isDeleted()) inter.delete();

      const diff = pk.MakeFromOp(piece.skPath, input, pk.PathOp.DIFFERENCE);
      pushFacesFromSkPath(nextPieces, diff);
      if (diff && !diff.isDeleted()) diff.delete();
    }

    if (overlappingPieces.length === 0) {
      pushFacesFromSkPath(nextPieces, input);
    } else {
      // Subtract union of overlapping existing pieces from input to get remainder of input
      let overlapUnion = overlappingPieces[0].copy();
      for (let i = 1; i < overlappingPieces.length; i += 1) {
        const nextUnion = pk.MakeFromOp(
          overlapUnion,
          overlappingPieces[i],
          pk.PathOp.UNION
        );
        overlapUnion.delete();
        if (!nextUnion) {
          overlapUnion = pk.NewPath();
          break;
        }
        overlapUnion = nextUnion;
      }

      const rem = pk.MakeFromOp(input, overlapUnion, pk.PathOp.DIFFERENCE);
      overlapUnion.delete();
      pushFacesFromSkPath(nextPieces, rem);
      if (rem && !rem.isDeleted()) rem.delete();

      // Dispose replaced overlapping pieces
      for (const piece of pieces) {
        if (rectsOverlap(piece.bounds, inputBounds) && !piece.skPath.isDeleted()) {
          piece.skPath.delete();
        }
      }
    }

    pieces = nextPieces;
  }

  const results: VectorNetwork[] = [];
  for (const piece of pieces) {
    results.push(piece.network);
    if (!piece.skPath.isDeleted()) piece.skPath.delete();
  }
  return results;
}

export async function booleanOperateNetworks(
  networks: VectorNetwork[],
  op: BooleanOperationKind
): Promise<VectorNetwork[]> {
  if (networks.length === 0) return [];
  const pk = await initPathKit();

  if (op === 'DIVIDE') {
    const prepared: SkPath[] = [];
    try {
      for (const net of networks) {
        const sk = prepareInputSkPath(pk, net);
        if (sk) prepared.push(sk);
      }
      return await performDivide(pk, prepared);
    } finally {
      for (const sk of prepared) {
        if (!sk.isDeleted()) sk.delete();
      }
    }
  }

  if (op === 'INTERSECT') {
    const prepared: SkPath[] = [];
    try {
      for (const net of networks) {
        const sk = prepareInputSkPath(pk, net);
        if (!sk) {
          // Intersecting with empty/zero-area geometry yields empty
          return [];
        }
        prepared.push(sk);
      }
      let acc = prepared[0].copy();
      for (let i = 1; i < prepared.length; i += 1) {
        const next = pk.MakeFromOp(acc, prepared[i], pk.PathOp.INTERSECT);
        acc.delete();
        if (!next || !isSkPathValidNonEmpty(pk, next)) {
          if (next && !next.isDeleted()) next.delete();
          return [];
        }
        const cleaned = simplifyAndCleanSkPath(pk, next);
        next.delete();
        if (!cleaned) return [];
        acc = cleaned;
      }
      const resNet = skPathToVectorNetwork(pk, acc);
      acc.delete();
      return resNet.regions.length > 0 ? [resNet] : [];
    } finally {
      for (const sk of prepared) {
        if (!sk.isDeleted()) sk.delete();
      }
    }
  }

  if (op === 'SUBTRACT') {
    const first = prepareInputSkPath(pk, networks[0]);
    if (!first) return [];

    let acc = first;
    try {
      for (let i = 1; i < networks.length; i += 1) {
        const sub = prepareInputSkPath(pk, networks[i]);
        if (!sub) continue;
        const next = pk.MakeFromOp(acc, sub, pk.PathOp.DIFFERENCE);
        sub.delete();
        acc.delete();
        if (!next || !isSkPathValidNonEmpty(pk, next)) {
          if (next && !next.isDeleted()) next.delete();
          return [];
        }
        const cleaned = simplifyAndCleanSkPath(pk, next);
        next.delete();
        if (!cleaned) return [];
        acc = cleaned;
      }
      const resNet = skPathToVectorNetwork(pk, acc);
      return resNet.regions.length > 0 ? [resNet] : [];
    } finally {
      if (!acc.isDeleted()) acc.delete();
    }
  }

  // UNION or EXCLUDE
  const pathOp = op === 'UNION' ? pk.PathOp.UNION : pk.PathOp.XOR;
  const prepared: SkPath[] = [];
  try {
    for (const net of networks) {
      const sk = prepareInputSkPath(pk, net);
      if (sk) prepared.push(sk);
    }
    if (prepared.length === 0) return [];
    let acc = prepared[0].copy();
    for (let i = 1; i < prepared.length; i += 1) {
      const next = pk.MakeFromOp(acc, prepared[i], pathOp);
      acc.delete();
      if (!next) return [];
      const cleaned = simplifyAndCleanSkPath(pk, next);
      next.delete();
      if (!cleaned) {
        // XOR of identical shapes produces empty; continue with next remaining shape if any
        if (op === 'EXCLUDE' && i + 1 < prepared.length) {
          acc = pk.NewPath();
          continue;
        }
        return [];
      }
      acc = cleaned;
    }
    if (!isSkPathValidNonEmpty(pk, acc)) {
      acc.delete();
      return [];
    }
    const resNet = skPathToVectorNetwork(pk, acc);
    acc.delete();
    return resNet.regions.length > 0 ? [resNet] : [];
  } finally {
    for (const sk of prepared) {
      if (!sk.isDeleted()) sk.delete();
    }
  }
}

export function transformVectorNetwork(
  network: VectorNetwork,
  matrix: Matrix2D
): VectorNetwork {
  const linearA = matrix[0];
  const linearB = matrix[1];
  const linearC = matrix[2];
  const linearD = matrix[3];

  const transformDelta = (pt: Point): Point => ({
    x: linearA * pt.x + linearC * pt.y,
    y: linearB * pt.x + linearD * pt.y,
  });

  return {
    vertices: network.vertices.map((v) => {
      const tp = applyMatrixToPoint(matrix, v);
      return {
        ...v,
        x: tp.x,
        y: tp.y,
      };
    }),
    segments: network.segments.map((s) => ({
      ...s,
      ...(s.tangentStart
        ? { tangentStart: transformDelta(s.tangentStart) }
        : {}),
      ...(s.tangentEnd ? { tangentEnd: transformDelta(s.tangentEnd) } : {}),
    })),
    regions: network.regions.map((r) => ({
      fillRule: r.fillRule,
      loops: r.loops.map((l) => [...l]),
    })),
  };
}

function hashBooleanSubtree(
  doc: MatrixDocument,
  nodeId: NodeId,
  visited: Set<NodeId>
): string {
  if (visited.has(nodeId)) return `${nodeId}:cycle`;
  visited.add(nodeId);
  const node = doc.nodes[nodeId];
  if (!node) return `${nodeId}:missing`;

  const base = `${node.id}:${node.type}:${node.visible}:${node.transform.join(',')}:${node.size.width}x${node.size.height}`;
  if (node.type === 'SHAPE') {
    return `${base}:${node.shapeKind}:${JSON.stringify(node.cornerRadii ?? null)}:${node.pointCount ?? ''}:${node.innerRadius ?? ''}:${JSON.stringify(node.arcData ?? null)}`;
  }
  if (node.type === 'VECTOR_PATH') {
    return `${base}:${node.fillRule}:${JSON.stringify(node.network)}`;
  }
  if (node.type === 'BOOLEAN_OP') {
    const childHashes = node.childIds.map((cid) =>
      hashBooleanSubtree(doc, cid, visited)
    );
    return `${base}:${node.booleanOperation}:[${childHashes.join('|')}]`;
  }
  if (node.type === 'GROUP') {
    const childHashes = node.childIds.map((cid) =>
      hashBooleanSubtree(doc, cid, visited)
    );
    return `${base}:[${childHashes.join('|')}]`;
  }
  return base;
}

async function resolveNodeNetworkInParentSpace(
  doc: MatrixDocument,
  nodeId: NodeId,
  parentTransform: Matrix2D,
  visited: Set<NodeId>
): Promise<VectorNetwork[]> {
  if (visited.has(nodeId)) return [];
  visited.add(nodeId);

  const node = doc.nodes[nodeId];
  if (!node || !node.visible) return [];

  const localMatrix = multiplyMatrices(parentTransform, node.transform);

  if (node.type === 'SHAPE') {
    const net = shapeNodeToVectorNetwork(node);
    return [transformVectorNetwork(net, localMatrix)];
  }

  if (node.type === 'VECTOR_PATH') {
    return [transformVectorNetwork(node.network, localMatrix)];
  }

  if (node.type === 'GROUP') {
    const out: VectorNetwork[] = [];
    for (const childId of node.childIds) {
      const childNets = await resolveNodeNetworkInParentSpace(
        doc,
        childId,
        localMatrix,
        visited
      );
      out.push(...childNets);
    }
    return out;
  }

  if (node.type === 'BOOLEAN_OP') {
    const evaluated = await evaluateBooleanNodeUncached(doc, node, visited);
    if (!evaluated) return [];
    return [transformVectorNetwork(evaluated, localMatrix)];
  }

  return [];
}

async function evaluateBooleanNodeUncached(
  doc: MatrixDocument,
  node: BooleanOpNode,
  visited: Set<NodeId>
): Promise<VectorNetwork | null> {
  const childNetworks: VectorNetwork[] = [];
  for (const childId of node.childIds) {
    const resolved = await resolveNodeNetworkInParentSpace(
      doc,
      childId,
      identityMatrix(),
      visited
    );
    childNetworks.push(...resolved);
  }

  if (childNetworks.length === 0) {
    return null;
  }

  const results = await booleanOperateNetworks(
    childNetworks,
    node.booleanOperation
  );
  if (results.length === 0) {
    return null;
  }
  if (results.length === 1) {
    return results[0];
  }
  return mergeVectorNetworksIntoOne(results, 'evenodd');
}

function isVectorNetworkValue(val: unknown): val is VectorNetwork {
  if (!val || typeof val !== 'object') return false;
  const candidate = val as Partial<VectorNetwork>;
  return (
    Array.isArray(candidate.vertices) &&
    Array.isArray(candidate.segments) &&
    Array.isArray(candidate.regions)
  );
}

/**
 * Evaluates a BOOLEAN_OP node into a VectorNetwork in the node's local space.
 * Caches into TransientRenderCache keyed by (nodeId, sourceHash) without mutating doc.
 */
export async function evaluateBooleanNode(
  doc: MatrixDocument | DocumentState,
  nodeId: NodeId,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  cache?: TransientRenderCache<any>
): Promise<VectorNetwork | null> {
  const node: SceneNode | undefined = doc.nodes[nodeId];
  if (!node || node.type !== 'BOOLEAN_OP') {
    return null;
  }

  const sourceHash = hashBooleanSubtree(doc, nodeId, new Set<NodeId>());

  if (cache) {
    const cached = cache.get(nodeId, sourceHash);
    if (isVectorNetworkValue(cached)) {
      return cloneVectorNetwork(cached);
    }
  }

  const result = await evaluateBooleanNodeUncached(
    doc,
    node,
    new Set<NodeId>([nodeId])
  );

  if (result && cache) {
    const estimatedBytes = Math.max(
      512,
      result.vertices.length * 64 + result.segments.length * 96
    );
    cache.set(nodeId, sourceHash, cloneVectorNetwork(result), estimatedBytes);
  }

  return result;
}
