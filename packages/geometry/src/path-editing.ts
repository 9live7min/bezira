import { Bezier } from 'bezier-js';
import type {
  Matrix2D,
  Point,
  Stroke,
  StrokeWidthSample,
  VectorNetwork,
  VectorRegion,
  VectorSegment,
  VectorVertex,
  WarpModifier,
} from '@vector/core-doc';
import {
  cleanVectorNetwork,
  skPathToVectorNetwork,
  transformVectorNetwork,
  vectorNetworkToSkPath,
} from './booleans.js';
import { composeMatrix, multiplyMatrices, translateMatrix } from './matrix.js';
import { initPathKit, type PathKit, type SkPath } from './pathkit.js';
import { getVectorNetworkBounds } from './vector-network.js';

const EPS = 1e-6;

function isNonZeroPoint(pt: Point | undefined, eps = 1e-9): boolean {
  if (!pt) return false;
  return Math.abs(pt.x) > eps || Math.abs(pt.y) > eps;
}

function lerpPt(a: Point, b: Point, t: number): Point {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
  };
}

function subPt(a: Point, b: Point): Point {
  return { x: a.x - b.x, y: a.y - b.y };
}

function addPt(a: Point, b: Point): Point {
  return { x: a.x + b.x, y: a.y + b.y };
}

function scalePt(a: Point, s: number): Point {
  return { x: a.x * s, y: a.y * s };
}

function dotPt(a: Point, b: Point): number {
  return a.x * b.x + a.y * b.y;
}

function lenPt(a: Point): number {
  return Math.hypot(a.x, a.y);
}

function normPt(a: Point): Point {
  const l = Math.hypot(a.x, a.y);
  if (l <= 1e-12) return { x: 0, y: 0 };
  return { x: a.x / l, y: a.y / l };
}

function cloneNetwork(network: VectorNetwork): VectorNetwork {
  return {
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
}

function makeUniqueId(prefix: string, existing: Set<string>): string {
  let idx = existing.size;
  while (existing.has(`${prefix}_${idx}`)) {
    idx += 1;
  }
  const id = `${prefix}_${idx}`;
  existing.add(id);
  return id;
}

function segmentToBezier(
  seg: VectorSegment,
  v0: VectorVertex,
  v1: VectorVertex
): Bezier {
  const c1 = {
    x: v0.x + (seg.tangentStart?.x ?? 0),
    y: v0.y + (seg.tangentStart?.y ?? 0),
  };
  const c2 = {
    x: v1.x + (seg.tangentEnd?.x ?? 0),
    y: v1.y + (seg.tangentEnd?.y ?? 0),
  };
  return new Bezier(v0, c1, c2, v1);
}

function evalOrientedSegment(
  seg: VectorSegment,
  forward: boolean,
  v0: VectorVertex,
  v1: VectorVertex,
  t: number
): Point {
  const p0 = forward ? v0 : v1;
  const p3 = forward ? v1 : v0;
  const tStart = forward ? seg.tangentStart : seg.tangentEnd;
  const tEnd = forward ? seg.tangentEnd : seg.tangentStart;

  if (!isNonZeroPoint(tStart) && !isNonZeroPoint(tEnd)) {
    return lerpPt(p0, p3, t);
  }
  const mt = 1 - t;
  const p1 = addPt(p0, tStart ?? { x: 0, y: 0 });
  const p2 = addPt(p3, tEnd ?? { x: 0, y: 0 });
  return {
    x:
      mt * mt * mt * p0.x +
      3 * mt * mt * t * p1.x +
      3 * mt * t * t * p2.x +
      t * t * t * p3.x,
    y:
      mt * mt * mt * p0.y +
      3 * mt * mt * t * p1.y +
      3 * mt * t * t * p2.y +
      t * t * t * p3.y,
  };
}

function orientLoop(
  loop: string[],
  segmentMap: Map<string, VectorSegment>
): Array<{ seg: VectorSegment; forward: boolean; startId: string; endId: string }> {
  if (loop.length === 0) return [];
  const first = segmentMap.get(loop[0]);
  if (!first) return [];

  let currId = first.start;
  if (loop.length > 1) {
    const second = segmentMap.get(loop[1]);
    if (
      second &&
      first.end !== second.start &&
      first.end !== second.end &&
      (first.start === second.start || first.start === second.end)
    ) {
      currId = first.end;
    }
  }

  const out: Array<{
    seg: VectorSegment;
    forward: boolean;
    startId: string;
    endId: string;
  }> = [];

  for (const sId of loop) {
    const seg = segmentMap.get(sId);
    if (!seg) continue;
    const forward = seg.start === currId;
    const startId = forward ? seg.start : seg.end;
    const endId = forward ? seg.end : seg.start;
    out.push({ seg, forward, startId, endId });
    currId = endId;
  }
  return out;
}

/**
 * Splits a segment at parameter t in (0, 1) using exact De Casteljau subdivision.
 */
export function insertVertexOnSegment(
  network: VectorNetwork,
  segmentId: string,
  t: number
): VectorNetwork {
  const cloned = cloneNetwork(network);
  if (t <= 1e-9 || t >= 1 - 1e-9 || !Number.isFinite(t)) {
    return cloned;
  }

  const segIndex = cloned.segments.findIndex((s) => s.id === segmentId);
  if (segIndex === -1) return cloned;

  const seg = cloned.segments[segIndex];
  const v0 = cloned.vertices.find((v) => v.id === seg.start);
  const v1 = cloned.vertices.find((v) => v.id === seg.end);
  if (!v0 || !v1) return cloned;

  const vIds = new Set(cloned.vertices.map((v) => v.id));
  const sIds = new Set(cloned.segments.map((s) => s.id));
  const newVId = makeUniqueId('v', vIds);
  const leftSegId = makeUniqueId('s', sIds);
  const rightSegId = makeUniqueId('s', sIds);

  const isCurved =
    isNonZeroPoint(seg.tangentStart) || isNonZeroPoint(seg.tangentEnd);

  let newVertex: VectorVertex;
  let leftSeg: VectorSegment;
  let rightSeg: VectorSegment;

  if (!isCurved) {
    const mid = lerpPt(v0, v1, t);
    newVertex = {
      id: newVId,
      x: mid.x,
      y: mid.y,
      handleMirroring: 'NONE',
    };
    leftSeg = { id: leftSegId, start: v0.id, end: newVId };
    rightSeg = { id: rightSegId, start: newVId, end: v1.id };
  } else {
    const p0: Point = { x: v0.x, y: v0.y };
    const p1 = addPt(p0, seg.tangentStart ?? { x: 0, y: 0 });
    const p3: Point = { x: v1.x, y: v1.y };
    const p2 = addPt(p3, seg.tangentEnd ?? { x: 0, y: 0 });

    const q0 = lerpPt(p0, p1, t);
    const q1 = lerpPt(p1, p2, t);
    const q2 = lerpPt(p2, p3, t);
    const r0 = lerpPt(q0, q1, t);
    const r1 = lerpPt(q1, q2, t);
    const s = lerpPt(r0, r1, t);

    const ltStart = subPt(q0, p0);
    const ltEnd = subPt(r0, s);
    const rtStart = subPt(r1, s);
    const rtEnd = subPt(q2, p3);

    newVertex = {
      id: newVId,
      x: s.x,
      y: s.y,
      handleMirroring:
        Math.abs(t - 0.5) < 1e-6 ? 'ANGLE_AND_LENGTH' : 'ANGLE',
    };
    leftSeg = {
      id: leftSegId,
      start: v0.id,
      end: newVId,
      ...(isNonZeroPoint(ltStart) ? { tangentStart: ltStart } : {}),
      ...(isNonZeroPoint(ltEnd) ? { tangentEnd: ltEnd } : {}),
    };
    rightSeg = {
      id: rightSegId,
      start: newVId,
      end: v1.id,
      ...(isNonZeroPoint(rtStart) ? { tangentStart: rtStart } : {}),
      ...(isNonZeroPoint(rtEnd) ? { tangentEnd: rtEnd } : {}),
    };
  }

  // Update loops BEFORE replacing segment in map
  const segMapBefore = new Map(cloned.segments.map((s) => [s.id, s]));
  for (const region of cloned.regions) {
    for (let li = 0; li < region.loops.length; li += 1) {
      const loop = region.loops[li];
      const pos = loop.indexOf(segmentId);
      if (pos === -1) continue;
      const oriented = orientLoop(loop, segMapBefore);
      const entry = oriented[pos];
      const replacement =
        entry && !entry.forward
          ? [rightSegId, leftSegId]
          : [leftSegId, rightSegId];
      region.loops[li] = [
        ...loop.slice(0, pos),
        ...replacement,
        ...loop.slice(pos + 1),
      ];
    }
  }

  cloned.vertices.push(newVertex);
  cloned.segments.splice(segIndex, 1, leftSeg, rightSeg);

  return cloned;
}

function fitCubicThroughTwoSubsegments(
  p0: Point,
  segA: { tangentStart?: Point; tangentEnd?: Point },
  vMid: Point,
  segB: { tangentStart?: Point; tangentEnd?: Point },
  p3: Point
): { tangentStart?: Point; tangentEnd?: Point } {
  const isACurved = isNonZeroPoint(segA.tangentStart) || isNonZeroPoint(segA.tangentEnd);
  const isBCurved = isNonZeroPoint(segB.tangentStart) || isNonZeroPoint(segB.tangentEnd);
  if (!isACurved && !isBCurved) {
    // Check if collinear
    const d1 = subPt(vMid, p0);
    const d2 = subPt(p3, vMid);
    const cross = Math.abs(d1.x * d2.y - d1.y * d2.x);
    if (cross <= 1e-6 * lenPt(d1) * lenPt(d2)) {
      return {};
    }
  }

  // Sample points along A (t in [0, 1]) and B (t in [0, 1])
  const vA0: VectorVertex = { id: 'a', x: p0.x, y: p0.y, handleMirroring: 'NONE' };
  const vM: VectorVertex = { id: 'm', x: vMid.x, y: vMid.y, handleMirroring: 'NONE' };
  const vB1: VectorVertex = { id: 'b', x: p3.x, y: p3.y, handleMirroring: 'NONE' };
  const sA: VectorSegment = { id: 'sa', start: 'a', end: 'm', ...segA };
  const sB: VectorSegment = { id: 'sb', start: 'm', end: 'b', ...segB };

  const samples: Point[] = [];
  const N = 12;
  for (let i = 0; i <= N; i += 1) {
    samples.push(evalOrientedSegment(sA, true, vA0, vM, i / N));
  }
  for (let i = 1; i <= N; i += 1) {
    samples.push(evalOrientedSegment(sB, true, vM, vB1, i / N));
  }

  // Candidate 1: exact inverse De Casteljau when incoming & outgoing tangents at vMid are collinear
  let bestC1: Point | null = null;
  let bestC2: Point | null = null;
  let bestErr = Infinity;

  const evalMaxError = (c1: Point, c2: Point): number => {
    const bez = new Bezier(p0, c1, c2, p3);
    let maxD = 0;
    for (const pt of samples) {
      const proj = bez.project(pt);
      if (proj.d > maxD) maxD = proj.d;
    }
    return maxD;
  };

  if (isNonZeroPoint(segA.tangentEnd) && isNonZeroPoint(segB.tangentStart)) {
    const lenIn = lenPt(segA.tangentEnd!);
    const lenOut = lenPt(segB.tangentStart!);
    const dirIn = scalePt(segA.tangentEnd!, -1 / lenIn);
    const dirOut = scalePt(segB.tangentStart!, 1 / lenOut);
    if (dotPt(dirIn, dirOut) > 0.995) {
      const tEst = Math.max(0.05, Math.min(0.95, lenIn / (lenIn + lenOut)));
      const t0 = segA.tangentStart ?? { x: 0, y: 0 };
      const t3 = segB.tangentEnd ?? { x: 0, y: 0 };
      const c1 = addPt(p0, scalePt(t0, 1 / tEst));
      const c2 = addPt(p3, scalePt(t3, 1 / (1 - tEst)));
      bestErr = evalMaxError(c1, c2);
      bestC1 = c1;
      bestC2 = c2;
    }
  }

  // Candidate 2: least-squares cubic fit keeping endpoints p0, p3 fixed
  const chordU: number[] = [0];
  let totalArc = 0;
  for (let i = 1; i < samples.length; i += 1) {
    totalArc += lenPt(subPt(samples[i], samples[i - 1]));
    chordU.push(totalArc);
  }
  if (totalArc > 1e-9) {
    for (let i = 0; i < chordU.length; i += 1) {
      chordU[i] /= totalArc;
    }
    let a11 = 0;
    let a12 = 0;
    let a22 = 0;
    let rhs1x = 0;
    let rhs1y = 0;
    let rhs2x = 0;
    let rhs2y = 0;

    for (let i = 1; i < samples.length - 1; i += 1) {
      const u = chordU[i];
      const mu = 1 - u;
      const b0 = mu * mu * mu;
      const b1 = 3 * mu * mu * u;
      const b2 = 3 * mu * u * u;
      const b3 = u * u * u;

      a11 += b1 * b1;
      a12 += b1 * b2;
      a22 += b2 * b2;

      const rx = samples[i].x - (b0 * p0.x + b3 * p3.x);
      const ry = samples[i].y - (b0 * p0.y + b3 * p3.y);
      rhs1x += b1 * rx;
      rhs1y += b1 * ry;
      rhs2x += b2 * rx;
      rhs2y += b2 * ry;
    }

    const det = a11 * a22 - a12 * a12;
    if (Math.abs(det) > 1e-12) {
      const c1: Point = {
        x: (a22 * rhs1x - a12 * rhs2x) / det,
        y: (a22 * rhs1y - a12 * rhs2y) / det,
      };
      const c2: Point = {
        x: (-a12 * rhs1x + a11 * rhs2x) / det,
        y: (-a12 * rhs1y + a11 * rhs2y) / det,
      };
      const lsqErr = evalMaxError(c1, c2);
      if (lsqErr < bestErr) {
        bestErr = lsqErr;
        bestC1 = c1;
        bestC2 = c2;
      }
    }
  }

  if (!bestC1 || !bestC2) {
    return {};
  }

  const ts = subPt(bestC1, p0);
  const te = subPt(bestC2, p3);
  return {
    ...(isNonZeroPoint(ts) ? { tangentStart: ts } : {}),
    ...(isNonZeroPoint(te) ? { tangentEnd: te } : {}),
  };
}

/**
 * Deletes a vertex and bridges its two incident segments into a single curve that preserves shape.
 */
export function deleteVertexPreserveShape(
  network: VectorNetwork,
  vertexId: string
): VectorNetwork {
  const cloned = cloneNetwork(network);
  const vIdx = cloned.vertices.findIndex((v) => v.id === vertexId);
  if (vIdx === -1) return cloned;

  const vertex = cloned.vertices[vIdx];
  const incident = cloned.segments.filter(
    (s) => s.start === vertexId || s.end === vertexId
  );

  if (incident.length === 0) {
    cloned.vertices.splice(vIdx, 1);
    return cloned;
  }

  if (incident.length === 1) {
    const rmId = incident[0].id;
    cloned.vertices.splice(vIdx, 1);
    cloned.segments = cloned.segments.filter((s) => s.id !== rmId);
    for (const r of cloned.regions) {
      r.loops = r.loops.filter((l) => !l.includes(rmId));
    }
    cloned.regions = cloned.regions.filter((r) => r.loops.length > 0);
    return cloned;
  }

  if (incident.length !== 2) {
    // Branching vertex: remove vertex and all incident segments cleanly
    const rmIds = new Set(incident.map((s) => s.id));
    cloned.vertices.splice(vIdx, 1);
    cloned.segments = cloned.segments.filter((s) => !rmIds.has(s.id));
    for (const r of cloned.regions) {
      r.loops = r.loops.filter((l) => l.every((id) => !rmIds.has(id)));
    }
    cloned.regions = cloned.regions.filter((r) => r.loops.length > 0);
    return cloned;
  }

  // Exactly 2 incident segments: determine canonical order (u -> vertexId -> w)
  const segMap = new Map(cloned.segments.map((s) => [s.id, s]));
  let segFirst = incident[0];
  let segSecond = incident[1];

  // Prefer ordering from a loop if both belong to a loop
  let orderedInLoop = false;
  for (const r of cloned.regions) {
    for (const loop of r.loops) {
      const i0 = loop.indexOf(segFirst.id);
      const i1 = loop.indexOf(segSecond.id);
      if (i0 !== -1 && i1 !== -1) {
        if ((i0 + 1) % loop.length === i1) {
          orderedInLoop = true;
        } else if ((i1 + 1) % loop.length === i0) {
          [segFirst, segSecond] = [segSecond, segFirst];
          orderedInLoop = true;
        }
        break;
      }
    }
    if (orderedInLoop) break;
  }

  if (!orderedInLoop && segSecond.end === vertexId && segFirst.start === vertexId) {
    [segFirst, segSecond] = [segSecond, segFirst];
  }

  const firstForward = segFirst.end === vertexId;
  const secondForward = segSecond.start === vertexId;

  const uId = firstForward ? segFirst.start : segFirst.end;
  const wId = secondForward ? segSecond.end : segSecond.start;

  const vU = cloned.vertices.find((v) => v.id === uId);
  const vW = cloned.vertices.find((v) => v.id === wId);
  if (!vU || !vW) return cloned;

  const firstOriented = {
    tangentStart: firstForward ? segFirst.tangentStart : segFirst.tangentEnd,
    tangentEnd: firstForward ? segFirst.tangentEnd : segFirst.tangentStart,
  };
  const secondOriented = {
    tangentStart: secondForward ? segSecond.tangentStart : segSecond.tangentEnd,
    tangentEnd: secondForward ? segSecond.tangentEnd : segSecond.tangentStart,
  };

  if (uId === wId) {
    // 2-segment closed loop collapses if straight, or removes both if degenerate
    const rmIds = new Set([segFirst.id, segSecond.id]);
    cloned.vertices.splice(vIdx, 1);
    cloned.segments = cloned.segments.filter((s) => !rmIds.has(s.id));
    for (const r of cloned.regions) {
      r.loops = r.loops.filter((l) => l.every((id) => !rmIds.has(id)));
    }
    cloned.regions = cloned.regions.filter((r) => r.loops.length > 0);
    return cloned;
  }

  const fitted = fitCubicThroughTwoSubsegments(
    vU,
    firstOriented,
    vertex,
    secondOriented,
    vW
  );

  const sIds = new Set(cloned.segments.map((s) => s.id));
  const mergedId = makeUniqueId('s', sIds);
  const mergedSeg: VectorSegment = {
    id: mergedId,
    start: uId,
    end: wId,
    ...fitted,
  };

  for (const r of cloned.regions) {
    const updatedLoops: string[][] = [];
    for (const loop of r.loops) {
      const has1 = loop.includes(segFirst.id);
      const has2 = loop.includes(segSecond.id);
      if (!has1 && !has2) {
        updatedLoops.push(loop);
        continue;
      }
      if (loop.length <= 2) {
        continue;
      }
      const nextLoop: string[] = [];
      let inserted = false;
      for (const id of loop) {
        if (id === segFirst.id || id === segSecond.id) {
          if (!inserted) {
            nextLoop.push(mergedId);
            inserted = true;
          }
        } else {
          nextLoop.push(id);
        }
      }
      if (nextLoop.length >= 2) {
        updatedLoops.push(nextLoop);
      }
    }
    r.loops = updatedLoops;
  }
  cloned.regions = cloned.regions.filter((r) => r.loops.length > 0);

  const insertPos = Math.min(
    cloned.segments.findIndex((s) => s.id === segFirst.id),
    cloned.segments.findIndex((s) => s.id === segSecond.id)
  );
  cloned.segments = cloned.segments.filter(
    (s) => s.id !== segFirst.id && s.id !== segSecond.id
  );
  cloned.segments.splice(Math.max(0, insertPos), 0, mergedSeg);
  cloned.vertices = cloned.vertices.filter((v) => v.id !== vertexId);

  return cloned;
}

/**
 * Sets handle mirroring mode on a vertex and aligns incident tangent handles accordingly.
 */
export function setVertexHandleMirroring(
  network: VectorNetwork,
  vertexId: string,
  mode: 'NONE' | 'ANGLE' | 'ANGLE_AND_LENGTH'
): VectorNetwork {
  const cloned = cloneNetwork(network);
  const vertex = cloned.vertices.find((v) => v.id === vertexId);
  if (!vertex) return cloned;

  vertex.handleMirroring = mode;
  if (mode === 'NONE') {
    return cloned;
  }

  // Gather all handle references attached to vertexId
  interface HandleRef {
    seg: VectorSegment;
    isStart: boolean;
    get: () => Point | undefined;
    set: (pt: Point | undefined) => void;
  }

  const refs: HandleRef[] = [];
  for (const seg of cloned.segments) {
    if (seg.start === vertexId) {
      refs.push({
        seg,
        isStart: true,
        get: () => seg.tangentStart,
        set: (pt) => {
          if (pt && isNonZeroPoint(pt)) seg.tangentStart = pt;
          else delete seg.tangentStart;
        },
      });
    }
    if (seg.end === vertexId) {
      refs.push({
        seg,
        isStart: false,
        get: () => seg.tangentEnd,
        set: (pt) => {
          if (pt && isNonZeroPoint(pt)) seg.tangentEnd = pt;
          else delete seg.tangentEnd;
        },
      });
    }
  }

  if (refs.length !== 2) return cloned;

  const h0 = refs[0].get();
  const h1 = refs[1].get();
  const len0 = h0 ? lenPt(h0) : 0;
  const len1 = h1 ? lenPt(h1) : 0;

  if (len0 <= 1e-9 && len1 <= 1e-9) {
    return cloned;
  }

  let dir0: Point;
  if (len0 > 1e-9 && len1 > 1e-9) {
    const u0 = normPt(h0!);
    const u1 = normPt(h1!);
    const diff = subPt(u0, u1);
    dir0 = lenPt(diff) > 1e-6 ? normPt(diff) : u0;
  } else if (len0 > 1e-9) {
    dir0 = normPt(h0!);
  } else {
    dir0 = scalePt(normPt(h1!), -1);
  }

  const dir1 = scalePt(dir0, -1);

  if (mode === 'ANGLE') {
    if (len0 > 1e-9) refs[0].set(scalePt(dir0, len0));
    if (len1 > 1e-9) refs[1].set(scalePt(dir1, len1));
  } else {
    const targetLen =
      len0 > 1e-9 && len1 > 1e-9 ? (len0 + len1) * 0.5 : Math.max(len0, len1);
    refs[0].set(scalePt(dir0, targetLen));
    refs[1].set(scalePt(dir1, targetLen));
  }

  return cloned;
}

function detectNewClosedLoopFromSegments(
  network: VectorNetwork,
  startVertexId: string,
  endVertexId: string
): string[] | null {
  // Find shortest cycle containing the edge/path between startVertexId and endVertexId
  const adj = new Map<string, Array<{ segId: string; next: string }>>();
  for (const s of network.segments) {
    if (!adj.has(s.start)) adj.set(s.start, []);
    if (!adj.has(s.end)) adj.set(s.end, []);
    adj.get(s.start)!.push({ segId: s.id, next: s.end });
    adj.get(s.end)!.push({ segId: s.id, next: s.start });
  }

  const existingLoopSets = network.regions.flatMap((r) =>
    r.loops.map((l) => new Set(l))
  );

  // BFS from startVertexId back to startVertexId
  const queue: Array<{ v: string; segPath: string[]; vSet: Set<string> }> = [];
  const startEdges = adj.get(startVertexId) ?? [];
  for (const e of startEdges) {
    if (e.next === endVertexId || startVertexId === endVertexId) {
      queue.push({
        v: e.next,
        segPath: [e.segId],
        vSet: new Set([startVertexId, e.next]),
      });
    }
  }

  while (queue.length > 0) {
    const curr = queue.shift()!;
    for (const e of adj.get(curr.v) ?? []) {
      if (curr.segPath.includes(e.segId)) continue;
      if (e.next === startVertexId && curr.segPath.length >= 2) {
        const candidate = [...curr.segPath, e.segId];
        const candSet = new Set(candidate);
        const already = existingLoopSets.some(
          (s) => s.size === candSet.size && candidate.every((id) => s.has(id))
        );
        if (!already) return candidate;
        continue;
      }
      if (!curr.vSet.has(e.next) && curr.segPath.length < 64) {
        const nextSet = new Set(curr.vSet);
        nextSet.add(e.next);
        queue.push({
          v: e.next,
          segPath: [...curr.segPath, e.segId],
          vSet: nextSet,
        });
      }
    }
  }

  return null;
}

/**
 * Joins two vertices: welds coincident vertices (<= 1e-3) into v1,
 * or connects non-coincident vertices with a new straight segment and closes loops if formed.
 */
export function joinVertices(
  network: VectorNetwork,
  v1Id: string,
  v2Id: string
): VectorNetwork {
  const cloned = cloneNetwork(network);
  if (v1Id === v2Id) return cloned;

  const v1 = cloned.vertices.find((v) => v.id === v1Id);
  const v2 = cloned.vertices.find((v) => v.id === v2Id);
  if (!v1 || !v2) return cloned;

  const dist = Math.hypot(v2.x - v1.x, v2.y - v1.y);
  if (dist <= 1e-3) {
    // Weld v2 onto v1
    for (const seg of cloned.segments) {
      if (seg.start === v2Id) seg.start = v1Id;
      if (seg.end === v2Id) seg.end = v1Id;
    }
    // Remove zero-length self-loops created by welding
    const removedSegIds = new Set<string>();
    cloned.segments = cloned.segments.filter((s) => {
      if (
        s.start === s.end &&
        !isNonZeroPoint(s.tangentStart) &&
        !isNonZeroPoint(s.tangentEnd)
      ) {
        removedSegIds.add(s.id);
        return false;
      }
      return true;
    });
    for (const r of cloned.regions) {
      r.loops = r.loops
        .map((l) => l.filter((id) => !removedSegIds.has(id)))
        .filter((l) => l.length > 0);
    }
    cloned.vertices = cloned.vertices.filter((v) => v.id !== v2Id);

    const newLoop = detectNewClosedLoopFromSegments(cloned, v1Id, v1Id);
    if (newLoop) {
      if (cloned.regions.length > 0) {
        cloned.regions[0].loops.push(newLoop);
      } else {
        cloned.regions.push({ fillRule: 'nonzero', loops: [newLoop] });
      }
    }
    return cloned;
  }

  // Non-coincident: bridge v1 and v2 with a new straight segment
  const sIds = new Set(cloned.segments.map((s) => s.id));
  const newSegId = makeUniqueId('s', sIds);
  cloned.segments.push({
    id: newSegId,
    start: v1Id,
    end: v2Id,
  });

  const newLoop = detectNewClosedLoopFromSegments(cloned, v1Id, v2Id);
  if (newLoop) {
    if (cloned.regions.length > 0) {
      cloned.regions[0].loops.push(newLoop);
    } else {
      cloned.regions.push({ fillRule: 'nonzero', loops: [newLoop] });
    }
  }
  return cloned;
}

/**
 * Disconnects a segment from a shared vertex by creating a new vertex at the same position.
 */
export function disconnectVertex(
  network: VectorNetwork,
  vertexId: string,
  segmentId: string
): VectorNetwork {
  const cloned = cloneNetwork(network);
  const vertex = cloned.vertices.find((v) => v.id === vertexId);
  const seg = cloned.segments.find((s) => s.id === segmentId);
  if (!vertex || !seg) return cloned;
  if (seg.start !== vertexId && seg.end !== vertexId) return cloned;

  const vIds = new Set(cloned.vertices.map((v) => v.id));
  const newVId = makeUniqueId('v', vIds);
  cloned.vertices.push({
    id: newVId,
    x: vertex.x,
    y: vertex.y,
    handleMirroring: 'NONE',
  });

  if (seg.start === vertexId) {
    seg.start = newVId;
  } else {
    seg.end = newVId;
  }

  // Any loop containing segmentId is now broken open at vertexId
  for (const r of cloned.regions) {
    r.loops = r.loops.filter((l) => !l.includes(segmentId));
  }
  cloned.regions = cloned.regions.filter((r) => r.loops.length > 0);

  return cloned;
}

/**
 * Reverses segment direction and loop winding order across a VectorNetwork.
 */
export function reverseVectorNetwork(network: VectorNetwork): VectorNetwork {
  const cloned = cloneNetwork(network);
  for (const seg of cloned.segments) {
    const tmpV = seg.start;
    seg.start = seg.end;
    seg.end = tmpV;

    const tmpT = seg.tangentStart;
    if (seg.tangentEnd) seg.tangentStart = seg.tangentEnd;
    else delete seg.tangentStart;
    if (tmpT) seg.tangentEnd = tmpT;
    else delete seg.tangentEnd;
  }
  cloned.segments.reverse();
  for (const r of cloned.regions) {
    for (const loop of r.loops) {
      loop.reverse();
    }
  }
  return cloned;
}

function pointLineDistance(pt: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-18) return Math.hypot(pt.x - a.x, pt.y - a.y);
  const t = ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lenSq;
  const projX = a.x + t * dx;
  const projY = a.y + t * dy;
  return Math.hypot(pt.x - projX, pt.y - projY);
}

function rdpSimplify(points: Point[], tolerance: number): Point[] {
  if (points.length <= 2) return points;
  let maxDist = 0;
  let splitIdx = -1;
  const first = points[0];
  const last = points[points.length - 1];

  for (let i = 1; i < points.length - 1; i += 1) {
    const d = pointLineDistance(points[i], first, last);
    if (d > maxDist) {
      maxDist = d;
      splitIdx = i;
    }
  }

  if (maxDist > tolerance && splitIdx !== -1) {
    const left = rdpSimplify(points.slice(0, splitIdx + 1), tolerance);
    const right = rdpSimplify(points.slice(splitIdx), tolerance);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

interface FittedCubic {
  p0: Point;
  c1?: Point;
  c2?: Point;
  p3: Point;
}

function chordLengthParameterize(points: Point[]): number[] {
  const u = [0];
  for (let i = 1; i < points.length; i += 1) {
    u.push(u[i - 1] + lenPt(subPt(points[i], points[i - 1])));
  }
  const total = u[u.length - 1];
  if (total > 1e-12) {
    for (let i = 0; i < u.length; i += 1) u[i] /= total;
  }
  return u;
}

function evalCubicPts(
  p0: Point,
  c1: Point,
  c2: Point,
  p3: Point,
  t: number
): Point {
  const mt = 1 - t;
  return {
    x:
      mt * mt * mt * p0.x +
      3 * mt * mt * t * c1.x +
      3 * mt * t * t * c2.x +
      t * t * t * p3.x,
    y:
      mt * mt * mt * p0.y +
      3 * mt * mt * t * c1.y +
      3 * mt * t * t * c2.y +
      t * t * t * p3.y,
  };
}

function generateBezierSchneider(
  points: Point[],
  u: number[],
  tHat1: Point,
  tHat2: Point
): [Point, Point, Point, Point] {
  const first = points[0];
  const last = points[points.length - 1];

  let c00 = 0;
  let c01 = 0;
  let c11 = 0;
  let x0 = 0;
  let x1 = 0;

  for (let i = 0; i < points.length; i += 1) {
    const ui = u[i];
    const mu = 1 - ui;
    const b0 = mu * mu * mu;
    const b1 = 3 * mu * mu * ui;
    const b2 = 3 * mu * ui * ui;
    const b3 = ui * ui * ui;

    const a1 = scalePt(tHat1, b1);
    const a2 = scalePt(tHat2, b2);

    c00 += dotPt(a1, a1);
    c01 += dotPt(a1, a2);
    c11 += dotPt(a2, a2);

    const tmp = subPt(
      points[i],
      addPt(scalePt(first, b0 + b1), scalePt(last, b2 + b3))
    );
    x0 += dotPt(a1, tmp);
    x1 += dotPt(a2, tmp);
  }

  const det = c00 * c11 - c01 * c01;
  let alphaL = 0;
  let alphaR = 0;
  if (Math.abs(det) > 1e-12) {
    alphaL = (x0 * c11 - x1 * c01) / det;
    alphaR = (c00 * x1 - c01 * x0) / det;
  }

  const segLength = lenPt(subPt(last, first));
  const epsilon = 1e-6 * segLength;
  if (alphaL < epsilon || alphaR < epsilon) {
    const dist = segLength / 3;
    return [
      first,
      addPt(first, scalePt(tHat1, dist)),
      addPt(last, scalePt(tHat2, dist)),
      last,
    ];
  }

  return [
    first,
    addPt(first, scalePt(tHat1, alphaL)),
    addPt(last, scalePt(tHat2, alphaR)),
    last,
  ];
}

function computeMaxFitError(
  points: Point[],
  bez: [Point, Point, Point, Point],
  u: number[]
): { maxErr: number; splitPoint: number } {
  let maxErr = 0;
  let splitPoint = Math.floor(points.length / 2);
  for (let i = 1; i < points.length - 1; i += 1) {
    const p = evalCubicPts(bez[0], bez[1], bez[2], bez[3], u[i]);
    const err = lenPt(subPt(p, points[i]));
    if (err >= maxErr) {
      maxErr = err;
      splitPoint = i;
    }
  }
  return { maxErr, splitPoint };
}

function fitCubicChain(
  points: Point[],
  tHat1: Point,
  tHat2: Point,
  tolerance: number
): FittedCubic[] {
  if (points.length <= 1) return [];
  if (points.length === 2) {
    return [{ p0: points[0], p3: points[1] }];
  }

  // Straightness check via perpendicular distance
  let maxLineErr = 0;
  for (let i = 1; i < points.length - 1; i += 1) {
    const d = pointLineDistance(
      points[i],
      points[0],
      points[points.length - 1]
    );
    if (d > maxLineErr) maxLineErr = d;
  }
  if (maxLineErr <= tolerance) {
    return [{ p0: points[0], p3: points[points.length - 1] }];
  }

  let u = chordLengthParameterize(points);
  let bez = generateBezierSchneider(points, u, tHat1, tHat2);
  let { maxErr, splitPoint } = computeMaxFitError(points, bez, u);

  if (maxErr <= tolerance) {
    return [{ p0: bez[0], c1: bez[1], c2: bez[2], p3: bez[3] }];
  }

  // Reparameterize via Newton-Raphson when moderately close
  if (maxErr < tolerance * 4) {
    for (let iter = 0; iter < 4; iter += 1) {
      const nextU = [...u];
      for (let i = 1; i < points.length - 1; i += 1) {
        const ui = u[i];
        const q = evalCubicPts(bez[0], bez[1], bez[2], bez[3], ui);
        const q1 = {
          x:
            3 * (1 - ui) * (1 - ui) * (bez[1].x - bez[0].x) +
            6 * (1 - ui) * ui * (bez[2].x - bez[1].x) +
            3 * ui * ui * (bez[3].x - bez[2].x),
          y:
            3 * (1 - ui) * (1 - ui) * (bez[1].y - bez[0].y) +
            6 * (1 - ui) * ui * (bez[2].y - bez[1].y) +
            3 * ui * ui * (bez[3].y - bez[2].y),
        };
        const q2 = {
          x:
            6 * (1 - ui) * (bez[2].x - 2 * bez[1].x + bez[0].x) +
            6 * ui * (bez[3].x - 2 * bez[2].x + bez[1].x),
          y:
            6 * (1 - ui) * (bez[2].y - 2 * bez[1].y + bez[0].y) +
            6 * ui * (bez[3].y - 2 * bez[2].y + bez[1].y),
        };
        const diff = subPt(q, points[i]);
        const num = dotPt(diff, q1);
        const den = dotPt(q1, q1) + dotPt(diff, q2);
        if (Math.abs(den) > 1e-12) {
          nextU[i] = Math.max(0, Math.min(1, ui - num / den));
        }
      }
      u = nextU;
      bez = generateBezierSchneider(points, u, tHat1, tHat2);
      const errCheck = computeMaxFitError(points, bez, u);
      maxErr = errCheck.maxErr;
      splitPoint = errCheck.splitPoint;
      if (maxErr <= tolerance) {
        return [{ p0: bez[0], c1: bez[1], c2: bez[2], p3: bez[3] }];
      }
    }
  }

  // Split at max-error index
  if (splitPoint <= 0) splitPoint = 1;
  if (splitPoint >= points.length - 1) splitPoint = points.length - 2;

  const leftV = subPt(points[splitPoint - 1], points[splitPoint]);
  const rightV = subPt(points[splitPoint], points[splitPoint + 1]);
  let tCenter = normPt(addPt(leftV, rightV));
  if (lenPt(tCenter) <= 1e-9) {
    tCenter = normPt(subPt(points[splitPoint - 1], points[splitPoint + 1]));
  }

  return [
    ...fitCubicChain(
      points.slice(0, splitPoint + 1),
      tHat1,
      tCenter,
      tolerance
    ),
    ...fitCubicChain(
      points.slice(splitPoint),
      scalePt(tCenter, -1),
      tHat2,
      tolerance
    ),
  ];
}

function extractNetworkChains(network: VectorNetwork): Array<{
  closed: boolean;
  fillRule: 'nonzero' | 'evenodd';
  segments: Array<{ seg: VectorSegment; forward: boolean; v0: VectorVertex; v1: VectorVertex }>;
}> {
  const vertexMap = new Map(network.vertices.map((v) => [v.id, v]));
  const segmentMap = new Map(network.segments.map((s) => [s.id, s]));
  const emitted = new Set<string>();
  const chains: Array<{
    closed: boolean;
    fillRule: 'nonzero' | 'evenodd';
    segments: Array<{ seg: VectorSegment; forward: boolean; v0: VectorVertex; v1: VectorVertex }>;
  }> = [];

  for (const r of network.regions) {
    for (const loop of r.loops) {
      const oriented = orientLoop(loop, segmentMap);
      const list: Array<{
        seg: VectorSegment;
        forward: boolean;
        v0: VectorVertex;
        v1: VectorVertex;
      }> = [];
      for (const item of oriented) {
        emitted.add(item.seg.id);
        const v0 = vertexMap.get(item.startId);
        const v1 = vertexMap.get(item.endId);
        if (v0 && v1) {
          list.push({ seg: item.seg, forward: item.forward, v0, v1 });
        }
      }
      if (list.length > 0) {
        chains.push({ closed: true, fillRule: r.fillRule, segments: list });
      }
    }
  }

  // Remaining open chains
  const remaining = network.segments.filter((s) => !emitted.has(s.id));
  const usedOpen = new Set<string>();
  for (const seed of remaining) {
    if (usedOpen.has(seed.id)) continue;
    usedOpen.add(seed.id);
    const vStart = vertexMap.get(seed.start);
    const vEnd = vertexMap.get(seed.end);
    if (!vStart || !vEnd) continue;

    const list: Array<{
      seg: VectorSegment;
      forward: boolean;
      v0: VectorVertex;
      v1: VectorVertex;
    }> = [{ seg: seed, forward: true, v0: vStart, v1: vEnd }];

    let tailId = vEnd.id;
    let grew = true;
    while (grew) {
      grew = false;
      for (const cand of remaining) {
        if (usedOpen.has(cand.id)) continue;
        if (cand.start === tailId) {
          const nv = vertexMap.get(cand.end);
          const pv = vertexMap.get(cand.start);
          if (nv && pv) {
            usedOpen.add(cand.id);
            list.push({ seg: cand, forward: true, v0: pv, v1: nv });
            tailId = nv.id;
            grew = true;
            break;
          }
        } else if (cand.end === tailId) {
          const nv = vertexMap.get(cand.start);
          const pv = vertexMap.get(cand.end);
          if (nv && pv) {
            usedOpen.add(cand.id);
            list.push({ seg: cand, forward: false, v0: pv, v1: nv });
            tailId = nv.id;
            grew = true;
            break;
          }
        }
      }
    }
    chains.push({ closed: false, fillRule: 'nonzero', segments: list });
  }

  return chains;
}

/**
 * Simplifies a VectorNetwork using Ramer-Douglas-Peucker + cubic Bezier curve fitting.
 */
export function simplifyVectorNetwork(
  network: VectorNetwork,
  tolerance: number
): VectorNetwork {
  const tol = Math.max(1e-4, tolerance);
  const chains = extractNetworkChains(network);
  if (chains.length === 0) return cloneNetwork(network);

  const outVertices: VectorVertex[] = [];
  const outSegments: VectorSegment[] = [];
  const outRegions: VectorRegion[] = [];

  let vCounter = 0;
  let sCounter = 0;
  const nextV = (x: number, y: number): VectorVertex => {
    const v: VectorVertex = {
      id: `v_${vCounter++}`,
      x,
      y,
      handleMirroring: 'NONE',
    };
    outVertices.push(v);
    return v;
  };

  for (const chain of chains) {
    const hasCurves = chain.segments.some(
      ({ seg }) => isNonZeroPoint(seg.tangentStart) || isNonZeroPoint(seg.tangentEnd)
    );

    // For polylines, check if all turns are sharp or collinear (pure polygonal) vs smooth dense polyline
    let isSmoothDensePolyline = false;
    if (!hasCurves && chain.segments.length >= 6) {
      let smoothJoints = 0;
      for (let i = 0; i < chain.segments.length - 1; i += 1) {
        const d1 = normPt(subPt(chain.segments[i].v1, chain.segments[i].v0));
        const d2 = normPt(subPt(chain.segments[i + 1].v1, chain.segments[i + 1].v0));
        const dot = dotPt(d1, d2);
        // Smooth curve sample if turning angle is between 1 deg and 35 deg
        if (dot > Math.cos((35 * Math.PI) / 180) && dot < Math.cos((1 * Math.PI) / 180)) {
          smoothJoints += 1;
        }
      }
      isSmoothDensePolyline = smoothJoints >= 3;
    }

    if (!hasCurves && !isSmoothDensePolyline) {
      // Pure polyline: run RDP preserving closure
      const pts: Point[] = chain.segments.map((item) => ({
        x: item.v0.x,
        y: item.v0.y,
      }));
      if (!chain.closed) {
        const last = chain.segments[chain.segments.length - 1];
        pts.push({ x: last.v1.x, y: last.v1.y });
      } else {
        pts.push({ x: pts[0].x, y: pts[0].y });
      }

      const simplified = rdpSimplify(pts, tol);
      if (chain.closed) {
        if (simplified.length <= 3) {
          const fallback = pts.slice(0, -1);
          if (fallback.length < 3) continue;
        }
        const loopPts = simplified.slice(0, -1);
        if (loopPts.length < 3) continue;
        const loopVs = loopPts.map((p) => nextV(p.x, p.y));
        const loopSegIds: string[] = [];
        for (let i = 0; i < loopVs.length; i += 1) {
          const segId = `s_${sCounter++}`;
          outSegments.push({
            id: segId,
            start: loopVs[i].id,
            end: loopVs[(i + 1) % loopVs.length].id,
          });
          loopSegIds.push(segId);
        }
        outRegions.push({ fillRule: chain.fillRule, loops: [loopSegIds] });
      } else {
        if (simplified.length < 2) continue;
        const vs = simplified.map((p) => nextV(p.x, p.y));
        for (let i = 0; i < vs.length - 1; i += 1) {
          outSegments.push({
            id: `s_${sCounter++}`,
            start: vs[i].id,
            end: vs[i + 1].id,
          });
        }
      }
      continue;
    }

    // Curved chain (or smooth dense polyline): split at corners (> 35 deg tangent discontinuity), then RDP + Schneider cubic fit
    const subRuns: Point[][] = [];
    let currentRun: Point[] = [];

    const segTangentAt = (
      item: { seg: VectorSegment; forward: boolean; v0: VectorVertex; v1: VectorVertex },
      atStart: boolean
    ): Point => {
      const t0 = item.forward ? item.seg.tangentStart : item.seg.tangentEnd;
      const t1 = item.forward ? item.seg.tangentEnd : item.seg.tangentStart;
      if (atStart) {
        if (isNonZeroPoint(t0)) return normPt(t0!);
        return normPt(subPt(item.v1, item.v0));
      }
      if (isNonZeroPoint(t1)) return normPt(scalePt(t1!, -1));
      return normPt(subPt(item.v1, item.v0));
    };

    for (let i = 0; i < chain.segments.length; i += 1) {
      const item = chain.segments[i];
      const isCurved =
        isNonZeroPoint(item.seg.tangentStart) || isNonZeroPoint(item.seg.tangentEnd);
      const steps = isCurved ? 16 : 1;

      if (currentRun.length === 0) {
        currentRun.push({ x: item.v0.x, y: item.v0.y });
      }
      for (let k = 1; k <= steps; k += 1) {
        currentRun.push(
          evalOrientedSegment(item.seg, item.forward, item.v0, item.v1, k / steps)
        );
      }

      if (i < chain.segments.length - 1) {
        const nextItem = chain.segments[i + 1];
        const outDir = segTangentAt(item, false);
        const inDir = segTangentAt(nextItem, true);
        if (dotPt(outDir, inDir) < Math.cos((35 * Math.PI) / 180)) {
          subRuns.push(currentRun);
          currentRun = [];
        }
      }
    }
    if (currentRun.length > 0) {
      subRuns.push(currentRun);
    }

    const fittedCubics: FittedCubic[] = [];
    for (const run of subRuns) {
      // Pre-prune collinear jitter via RDP at 0.25 * tol before fitting
      const prePruned =
        run.length > 6 ? rdpSimplify(run, Math.min(tol * 0.25, 0.5)) : run;
      const pts = prePruned.length >= 2 ? prePruned : run;
      const tHat1 = normPt(subPt(pts[1], pts[0]));
      const tHat2 = normPt(subPt(pts[pts.length - 2], pts[pts.length - 1]));
      fittedCubics.push(...fitCubicChain(pts, tHat1, tHat2, tol));
    }

    if (fittedCubics.length === 0) continue;

    const firstV = nextV(fittedCubics[0].p0.x, fittedCubics[0].p0.y);
    let prevV = firstV;
    const loopSegIds: string[] = [];

    for (let i = 0; i < fittedCubics.length; i += 1) {
      const fc = fittedCubics[i];
      const isLast = i === fittedCubics.length - 1;
      const endV =
        chain.closed && isLast ? firstV : nextV(fc.p3.x, fc.p3.y);
      const tStart = fc.c1 ? subPt(fc.c1, fc.p0) : undefined;
      const tEnd = fc.c2 ? subPt(fc.c2, fc.p3) : undefined;
      const segId = `s_${sCounter++}`;
      outSegments.push({
        id: segId,
        start: prevV.id,
        end: endV.id,
        ...(isNonZeroPoint(tStart) ? { tangentStart: tStart } : {}),
        ...(isNonZeroPoint(tEnd) ? { tangentEnd: tEnd } : {}),
      });
      loopSegIds.push(segId);
      prevV = endV;
    }

    if (chain.closed && loopSegIds.length >= 1) {
      outRegions.push({ fillRule: chain.fillRule, loops: [loopSegIds] });
    }
  }

  return {
    vertices: outVertices,
    segments: outSegments,
    regions: outRegions,
  };
}

/**
 * Smooths a VectorNetwork via Laplacian position relaxation and Catmull-Rom cubic Bezier handles.
 */
export function smoothVectorNetwork(
  network: VectorNetwork,
  iterations = 1,
  strength = 0.5
): VectorNetwork {
  const cloned = cloneNetwork(network);
  const clampedStrength = Math.max(0, Math.min(1, strength));
  const iters = Math.max(0, Math.round(iterations));
  if (iters === 0 && clampedStrength === 0) return cloned;

  const vertexMap = new Map(cloned.vertices.map((v) => [v.id, v]));
  const adj = new Map<string, Set<string>>();
  for (const v of cloned.vertices) adj.set(v.id, new Set());
  for (const s of cloned.segments) {
    adj.get(s.start)?.add(s.end);
    adj.get(s.end)?.add(s.start);
  }

  // Laplacian position smoothing for interior / closed-loop vertices
  for (let it = 0; it < iters; it += 1) {
    const nextPositions = new Map<string, Point>();
    for (const v of cloned.vertices) {
      const neighbors = Array.from(adj.get(v.id) ?? []);
      if (neighbors.length !== 2) continue;
      const n0 = vertexMap.get(neighbors[0]);
      const n1 = vertexMap.get(neighbors[1]);
      if (!n0 || !n1) continue;
      const avg = { x: (n0.x + n1.x) * 0.5, y: (n0.y + n1.y) * 0.5 };
      nextPositions.set(v.id, lerpPt(v, avg, clampedStrength * 0.5));
    }
    for (const [id, pt] of nextPositions) {
      const v = vertexMap.get(id);
      if (v) {
        v.x = pt.x;
        v.y = pt.y;
      }
    }
  }

  // Synthesize smooth Catmull-Rom C1 cubic handles at degree-2 vertices
  const chains = extractNetworkChains(cloned);
  for (const chain of chains) {
    const n = chain.segments.length;
    if (n === 0) continue;

    // Collect ordered vertex chain
    const verts: VectorVertex[] = chain.segments.map((item) => item.v0);
    if (!chain.closed) {
      verts.push(chain.segments[n - 1].v1);
    }

    const tangents = new Map<string, Point>();
    const vCount = verts.length;
    for (let i = 0; i < vCount; i += 1) {
      if (!chain.closed && (i === 0 || i === vCount - 1)) continue;
      const prev = verts[(i - 1 + vCount) % vCount];
      const curr = verts[i];
      const next = verts[(i + 1) % vCount];
      const chord = subPt(next, prev);
      curr.handleMirroring = 'ANGLE';
      tangents.set(curr.id, scalePt(chord, 0.5 * clampedStrength));
    }

    for (const item of chain.segments) {
      const tOut0 = tangents.get(item.v0.id);
      const tOut1 = tangents.get(item.v1.id);
      const segLen = lenPt(subPt(item.v1, item.v0));
      const handleScale = segLen > 1e-6 ? 1 / 3 : 0;

      if (tOut0) {
        const clamped0 =
          lenPt(tOut0) > segLen * 0.45
            ? scalePt(normPt(tOut0), segLen * 0.45)
            : scalePt(tOut0, handleScale * 2);
        if (item.forward) item.seg.tangentStart = clamped0;
        else item.seg.tangentEnd = clamped0;
      }
      if (tOut1) {
        const rev = scalePt(tOut1, -1);
        const clamped1 =
          lenPt(rev) > segLen * 0.45
            ? scalePt(normPt(rev), segLen * 0.45)
            : scalePt(rev, handleScale * 2);
        if (item.forward) item.seg.tangentEnd = clamped1;
        else item.seg.tangentStart = clamped1;
      }
    }
  }

  return cloned;
}

function mapStrokeCap(
  pk: PathKit,
  cap: Stroke['cap'] | 'butt' | 'round' | 'square'
): unknown {
  switch (cap) {
    case 'ROUND':
    case 'round':
      return pk.StrokeCap.ROUND;
    case 'SQUARE':
    case 'square':
      return pk.StrokeCap.SQUARE;
    case 'NONE':
    case 'butt':
    default:
      return pk.StrokeCap.BUTT;
  }
}

function mapStrokeJoin(
  pk: PathKit,
  join: Stroke['join'] | 'miter' | 'round' | 'bevel'
): unknown {
  switch (join) {
    case 'ROUND':
    case 'round':
      return pk.StrokeJoin.ROUND;
    case 'BEVEL':
    case 'bevel':
      return pk.StrokeJoin.BEVEL;
    case 'MITER':
    case 'miter':
    default:
      return pk.StrokeJoin.MITER;
  }
}

/**
 * Offsets a VectorNetwork outward (delta > 0) or inward (delta < 0).
 * Uses PathKit stroke + boolean union/difference for closed regions,
 * and bezier-js parallel curve offset for open paths.
 */
export async function offsetVectorNetwork(
  network: VectorNetwork,
  delta: number,
  join: 'miter' | 'round' | 'bevel' = 'miter',
  miterLimit = 4
): Promise<VectorNetwork> {
  if (Math.abs(delta) <= EPS || network.segments.length === 0) {
    return cloneNetwork(network);
  }

  // Closed regions: exact morphological offset via PathKit stroke + union/difference
  if (network.regions.length > 0) {
    const pk = await initPathKit();
    const cleaned = cleanVectorNetwork(network);
    if (cleaned.regions.length === 0) return cloneNetwork(network);

    const base = vectorNetworkToSkPath(pk, cleaned);
    if (!base.simplify()) {
      if (!base.isDeleted()) base.delete();
      return { vertices: [], segments: [], regions: [] };
    }

    const strokeBand = base.copy();
    const stroked = strokeBand.stroke({
      width: Math.abs(delta) * 2,
      join: mapStrokeJoin(pk, join),
      cap: pk.StrokeCap.ROUND,
      miter_limit: miterLimit,
    });

    if (!stroked) {
      base.delete();
      if (!strokeBand.isDeleted()) strokeBand.delete();
      return { vertices: [], segments: [], regions: [] };
    }

    const op = delta > 0 ? pk.PathOp.UNION : pk.PathOp.DIFFERENCE;
    const combined = pk.MakeFromOp(base, strokeBand, op);
    base.delete();
    strokeBand.delete();

    if (!combined) {
      return { vertices: [], segments: [], regions: [] };
    }

    if (!combined.simplify()) {
      if (!combined.isDeleted()) combined.delete();
      return { vertices: [], segments: [], regions: [] };
    }

    const out = skPathToVectorNetwork(pk, combined);
    combined.delete();
    return out;
  }

  // Open chains: parallel offset via bezier-js / normal shift
  const chains = extractNetworkChains(network);
  const outVertices: VectorVertex[] = [];
  const outSegments: VectorSegment[] = [];
  let vCounter = 0;
  let sCounter = 0;

  for (const chain of chains) {
    const offsetPieces: Array<{
      start: Point;
      c1?: Point;
      c2?: Point;
      end: Point;
    }> = [];

    for (const item of chain.segments) {
      const isCurved =
        isNonZeroPoint(item.seg.tangentStart) || isNonZeroPoint(item.seg.tangentEnd);
      if (isCurved) {
        const orderedSeg: VectorSegment = item.forward
          ? item.seg
          : {
              id: item.seg.id,
              start: item.v0.id,
              end: item.v1.id,
              ...(item.seg.tangentEnd ? { tangentStart: item.seg.tangentEnd } : {}),
              ...(item.seg.tangentStart ? { tangentEnd: item.seg.tangentStart } : {}),
            };
        const bez = segmentToBezier(orderedSeg, item.v0, item.v1);
        const offsetCurves = bez.offset(delta) as Bezier[];
        for (const oc of offsetCurves) {
          offsetPieces.push({
            start: { x: oc.points[0].x, y: oc.points[0].y },
            c1: { x: oc.points[1].x, y: oc.points[1].y },
            c2: { x: oc.points[2].x, y: oc.points[2].y },
            end: { x: oc.points[3].x, y: oc.points[3].y },
          });
        }
      } else {
        const dx = item.v1.x - item.v0.x;
        const dy = item.v1.y - item.v0.y;
        const len = Math.hypot(dx, dy);
        if (len <= 1e-9) continue;
        // Normal matching bezier-js right-hand normal convention (dy, -dx)/len or (-dy, dx)/len
        const nx = (dy / len) * delta;
        const ny = (-dx / len) * delta;
        offsetPieces.push({
          start: { x: item.v0.x + nx, y: item.v0.y + ny },
          end: { x: item.v1.x + nx, y: item.v1.y + ny },
        });
      }
    }

    if (offsetPieces.length === 0) continue;

    let prevV: VectorVertex = {
      id: `v_${vCounter++}`,
      x: offsetPieces[0].start.x,
      y: offsetPieces[0].start.y,
      handleMirroring: 'NONE',
    };
    outVertices.push(prevV);

    for (let i = 0; i < offsetPieces.length; i += 1) {
      const piece = offsetPieces[i];
      if (i > 0 && Math.hypot(piece.start.x - prevV.x, piece.start.y - prevV.y) > 1e-4) {
        const bridgeV: VectorVertex = {
          id: `v_${vCounter++}`,
          x: piece.start.x,
          y: piece.start.y,
          handleMirroring: 'NONE',
        };
        outVertices.push(bridgeV);
        outSegments.push({
          id: `s_${sCounter++}`,
          start: prevV.id,
          end: bridgeV.id,
        });
        prevV = bridgeV;
      }

      const endV: VectorVertex = {
        id: `v_${vCounter++}`,
        x: piece.end.x,
        y: piece.end.y,
        handleMirroring: 'NONE',
      };
      outVertices.push(endV);
      outSegments.push({
        id: `s_${sCounter++}`,
        start: prevV.id,
        end: endV.id,
        ...(piece.c1
          ? { tangentStart: subPt(piece.c1, prevV) }
          : {}),
        ...(piece.c2
          ? { tangentEnd: subPt(piece.c2, endV) }
          : {}),
      });
      prevV = endV;
    }
  }

  return {
    vertices: outVertices,
    segments: outSegments,
    regions: [],
  };
}

function sampleWidthFactor(
  samples: StrokeWidthSample[],
  t: number
): number {
  if (samples.length === 0) return 1;
  const sorted = [...samples].sort((a, b) => a.offset - b.offset);
  if (t <= sorted[0].offset) return Math.max(0, sorted[0].widthFactor);
  const last = sorted[sorted.length - 1];
  if (t >= last.offset) return Math.max(0, last.widthFactor);

  for (let i = 0; i < sorted.length - 1; i += 1) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (t >= a.offset && t <= b.offset) {
      const span = b.offset - a.offset;
      const alpha = span > 1e-9 ? (t - a.offset) / span : 0;
      return Math.max(
        0,
        a.widthFactor + (b.widthFactor - a.widthFactor) * alpha
      );
    }
  }
  return 1;
}

/**
 * Outlines a stroke into a closed VectorNetwork.
 * Uses PathKit stroke() for uniform strokes, or variable-width envelope sampling when widthProfile is given.
 */
export async function outlineStrokeToVectorNetwork(
  network: VectorNetwork,
  strokeWidth: number,
  cap: Stroke['cap'] | 'butt' | 'round' | 'square' = 'NONE',
  join: Stroke['join'] | 'miter' | 'round' | 'bevel' = 'MITER',
  miterLimit = 4,
  widthProfile?: StrokeWidthSample[]
): Promise<VectorNetwork> {
  if (strokeWidth <= 0 || network.segments.length === 0) {
    return { vertices: [], segments: [], regions: [] };
  }

  const pk = await initPathKit();

  // Uniform stroke via PathKit
  if (!widthProfile || widthProfile.length === 0) {
    const skPath = vectorNetworkToSkPath(pk, network);
    const stroked = skPath.stroke({
      width: strokeWidth,
      cap: mapStrokeCap(pk, cap),
      join: mapStrokeJoin(pk, join),
      miter_limit: miterLimit,
    });

    if (!stroked || !stroked.simplify()) {
      if (!skPath.isDeleted()) skPath.delete();
      return { vertices: [], segments: [], regions: [] };
    }
    const out = skPathToVectorNetwork(pk, stroked);
    skPath.delete();
    return out;
  }

  // Variable-width envelope sampling
  const chains = extractNetworkChains(network);
  let combinedSk: SkPath | null = null;

  for (const chain of chains) {
    // Sample arc-length parameterized points + tangents along the chain
    const rawSamples: Array<{ pt: Point; tangent: Point; s: number }> = [];
    let accLen = 0;
    let prevPt: Point | null = null;

    for (const item of chain.segments) {
      const isCurved =
        isNonZeroPoint(item.seg.tangentStart) || isNonZeroPoint(item.seg.tangentEnd);
      const steps = isCurved ? 32 : 8;

      for (let k = 0; k <= steps; k += 1) {
        if (k === 0 && rawSamples.length > 0) continue;
        const t = k / steps;
        const pt = evalOrientedSegment(
          item.seg,
          item.forward,
          item.v0,
          item.v1,
          t
        );
        if (prevPt) {
          accLen += Math.hypot(pt.x - prevPt.x, pt.y - prevPt.y);
        }

        let tan: Point;
        if (isCurved) {
          const dt = 1e-3;
          const pA = evalOrientedSegment(
            item.seg,
            item.forward,
            item.v0,
            item.v1,
            Math.max(0, t - dt)
          );
          const pB = evalOrientedSegment(
            item.seg,
            item.forward,
            item.v0,
            item.v1,
            Math.min(1, t + dt)
          );
          tan = normPt(subPt(pB, pA));
        } else {
          tan = normPt(subPt(item.v1, item.v0));
        }
        if (lenPt(tan) <= 1e-9) {
          tan = rawSamples[rawSamples.length - 1]?.tangent ?? { x: 1, y: 0 };
        }
        rawSamples.push({ pt, tangent: tan, s: accLen });
        prevPt = pt;
      }
    }

    if (rawSamples.length < 2 || accLen <= 1e-9) continue;

    const leftPts: Point[] = [];
    const rightPts: Point[] = [];

    for (const samp of rawSamples) {
      const u = samp.s / accLen;
      const halfW = strokeWidth * sampleWidthFactor(widthProfile, u) * 0.5;
      const nx = -samp.tangent.y;
      const ny = samp.tangent.x;
      leftPts.push({ x: samp.pt.x + nx * halfW, y: samp.pt.y + ny * halfW });
      rightPts.push({ x: samp.pt.x - nx * halfW, y: samp.pt.y - ny * halfW });
    }

    const chainSk = pk.NewPath();
    chainSk.setFillType(pk.FillType.EVENODD);

    if (chain.closed) {
      // Outer + inner loops with opposite winding
      chainSk.moveTo(leftPts[0].x, leftPts[0].y);
      for (let i = 1; i < leftPts.length; i += 1) {
        chainSk.lineTo(leftPts[i].x, leftPts[i].y);
      }
      chainSk.close();

      chainSk.moveTo(rightPts[rightPts.length - 1].x, rightPts[rightPts.length - 1].y);
      for (let i = rightPts.length - 2; i >= 0; i -= 1) {
        chainSk.lineTo(rightPts[i].x, rightPts[i].y);
      }
      chainSk.close();
    } else {
      const startHalfW = strokeWidth * sampleWidthFactor(widthProfile, 0) * 0.5;
      const endHalfW = strokeWidth * sampleWidthFactor(widthProfile, 1) * 0.5;
      const startSamp = rawSamples[0];
      const endSamp = rawSamples[rawSamples.length - 1];

      const envelopePts: Point[] = [...leftPts];

      // End cap
      if ((cap === 'ROUND' || cap === 'round') && endHalfW > 1e-6) {
        const baseAngle = Math.atan2(endSamp.tangent.y, endSamp.tangent.x);
        const startA = baseAngle + Math.PI / 2;
        const endA = baseAngle - Math.PI / 2;
        const capSteps = 8;
        for (let k = 1; k < capSteps; k += 1) {
          const a = startA + ((endA - startA) * k) / capSteps;
          envelopePts.push({
            x: endSamp.pt.x + Math.cos(a) * endHalfW,
            y: endSamp.pt.y + Math.sin(a) * endHalfW,
          });
        }
      } else if ((cap === 'SQUARE' || cap === 'square') && endHalfW > 1e-6) {
        const ext = scalePt(endSamp.tangent, endHalfW);
        envelopePts.push(addPt(leftPts[leftPts.length - 1], ext));
        envelopePts.push(addPt(rightPts[rightPts.length - 1], ext));
      }

      for (let i = rightPts.length - 1; i >= 0; i -= 1) {
        envelopePts.push(rightPts[i]);
      }

      // Start cap
      if ((cap === 'ROUND' || cap === 'round') && startHalfW > 1e-6) {
        const baseAngle = Math.atan2(-startSamp.tangent.y, -startSamp.tangent.x);
        const startA = baseAngle + Math.PI / 2;
        const endA = baseAngle - Math.PI / 2;
        const capSteps = 8;
        for (let k = 1; k < capSteps; k += 1) {
          const a = startA + ((endA - startA) * k) / capSteps;
          envelopePts.push({
            x: startSamp.pt.x + Math.cos(a) * startHalfW,
            y: startSamp.pt.y + Math.sin(a) * startHalfW,
          });
        }
      } else if ((cap === 'SQUARE' || cap === 'square') && startHalfW > 1e-6) {
        const ext = scalePt(startSamp.tangent, -startHalfW);
        envelopePts.push(addPt(rightPts[0], ext));
        envelopePts.push(addPt(leftPts[0], ext));
      }

      chainSk.moveTo(envelopePts[0].x, envelopePts[0].y);
      for (let i = 1; i < envelopePts.length; i += 1) {
        chainSk.lineTo(envelopePts[i].x, envelopePts[i].y);
      }
      chainSk.close();
    }

    const simplifiedChain = chainSk.simplify();
    if (!simplifiedChain) {
      if (!chainSk.isDeleted()) chainSk.delete();
      continue;
    }

    if (!combinedSk) {
      combinedSk = simplifiedChain;
    } else {
      const merged = pk.MakeFromOp(combinedSk, simplifiedChain, pk.PathOp.UNION);
      combinedSk.delete();
      simplifiedChain.delete();
      combinedSk = merged;
    }
  }

  if (!combinedSk) {
    return { vertices: [], segments: [], regions: [] };
  }

  const out = skPathToVectorNetwork(pk, combinedSk);
  combinedSk.delete();
  return out;
}

/**
 * Combines multiple VectorNetworks into a single compound VectorNetwork.
 */
export function createCompoundPath(networks: VectorNetwork[]): VectorNetwork {
  const vertices: VectorVertex[] = [];
  const segments: VectorSegment[] = [];
  const loops: string[][] = [];
  let hasEvenOdd = false;

  let vIdx = 0;
  let sIdx = 0;

  for (const net of networks) {
    const vMap = new Map<string, string>();
    for (const v of net.vertices) {
      const newId = `v_${vIdx++}`;
      vMap.set(v.id, newId);
      vertices.push({ ...v, id: newId });
    }
    const sMap = new Map<string, string>();
    for (const s of net.segments) {
      const newId = `s_${sIdx++}`;
      sMap.set(s.id, newId);
      segments.push({
        id: newId,
        start: vMap.get(s.start) ?? s.start,
        end: vMap.get(s.end) ?? s.end,
        ...(s.tangentStart ? { tangentStart: { ...s.tangentStart } } : {}),
        ...(s.tangentEnd ? { tangentEnd: { ...s.tangentEnd } } : {}),
      });
    }
    for (const r of net.regions) {
      if (r.fillRule === 'evenodd') hasEvenOdd = true;
      for (const l of r.loops) {
        const mapped = l
          .map((id) => sMap.get(id))
          .filter((id): id is string => id !== undefined);
        if (mapped.length > 0) loops.push(mapped);
      }
    }
  }

  const fillRule: 'nonzero' | 'evenodd' =
    hasEvenOdd || loops.length > 1 ? 'evenodd' : 'nonzero';

  return {
    vertices,
    segments,
    regions: loops.length > 0 ? [{ fillRule, loops }] : [],
  };
}

/**
 * Releases a compound VectorNetwork into individual closed-loop / open-chain VectorNetworks.
 */
export function releaseCompoundPath(network: VectorNetwork): VectorNetwork[] {
  const chains = extractNetworkChains(network);
  if (chains.length === 0) return [];

  const results: VectorNetwork[] = [];
  for (const chain of chains) {
    const vRemap = new Map<string, string>();
    const vertices: VectorVertex[] = [];
    const segments: VectorSegment[] = [];
    const loopSegIds: string[] = [];

    const ensureVertex = (v: VectorVertex): string => {
      const existing = vRemap.get(v.id);
      if (existing) return existing;
      const newId = `v_${vertices.length}`;
      vRemap.set(v.id, newId);
      vertices.push({ ...v, id: newId });
      return newId;
    };

    for (const item of chain.segments) {
      const sId = `s_${segments.length}`;
      const startId = ensureVertex(item.v0);
      const endId = ensureVertex(item.v1);
      const tStart = item.forward ? item.seg.tangentStart : item.seg.tangentEnd;
      const tEnd = item.forward ? item.seg.tangentEnd : item.seg.tangentStart;

      segments.push({
        id: sId,
        start: startId,
        end: endId,
        ...(tStart ? { tangentStart: { ...tStart } } : {}),
        ...(tEnd ? { tangentEnd: { ...tEnd } } : {}),
      });
      loopSegIds.push(sId);
    }

    results.push({
      vertices,
      segments,
      regions: chain.closed
        ? [{ fillRule: chain.fillRule, loops: [loopSegIds] }]
        : [],
    });
  }

  return results;
}

export interface DistributeAlongPathOptions {
  count: number;
  alignRotation?: boolean;
  spacingMode?: 'EVEN' | 'FIXED';
  spacingPx?: number;
}

/**
 * Distributes copies of sourceNetwork along guidePath by arc length.
 */
export function distributeAlongPath(
  sourceNetwork: VectorNetwork,
  guidePath: VectorNetwork,
  options: DistributeAlongPathOptions
): Array<{ network: VectorNetwork; matrix: Matrix2D }> {
  const count = Math.max(0, Math.floor(options.count));
  if (count === 0) return [];

  const chains = extractNetworkChains(guidePath);
  if (chains.length === 0) return [];

  const primary = chains[0];
  const lut: Array<{ s: number; pt: Point; tangent: Point }> = [];
  let accLen = 0;
  let prevPt: Point | null = null;

  for (const item of primary.segments) {
    const isCurved =
      isNonZeroPoint(item.seg.tangentStart) || isNonZeroPoint(item.seg.tangentEnd);
    const steps = isCurved ? 64 : 16;

    for (let k = 0; k <= steps; k += 1) {
      if (k === 0 && lut.length > 0) continue;
      const t = k / steps;
      const pt = evalOrientedSegment(
        item.seg,
        item.forward,
        item.v0,
        item.v1,
        t
      );
      if (prevPt) {
        accLen += Math.hypot(pt.x - prevPt.x, pt.y - prevPt.y);
      }

      let tangent: Point;
      if (isCurved) {
        const dt = 1e-3;
        const pA = evalOrientedSegment(
          item.seg,
          item.forward,
          item.v0,
          item.v1,
          Math.max(0, t - dt)
        );
        const pB = evalOrientedSegment(
          item.seg,
          item.forward,
          item.v0,
          item.v1,
          Math.min(1, t + dt)
        );
        tangent = normPt(subPt(pB, pA));
      } else {
        tangent = normPt(subPt(item.v1, item.v0));
      }
      if (lenPt(tangent) <= 1e-9) {
        tangent = lut[lut.length - 1]?.tangent ?? { x: 1, y: 0 };
      }

      lut.push({ s: accLen, pt, tangent });
      prevPt = pt;
    }
  }

  if (lut.length === 0) return [];

  const sampleAtDistance = (targetS: number): { pt: Point; tangent: Point } => {
    if (accLen <= 1e-9) {
      return { pt: lut[0].pt, tangent: lut[0].tangent };
    }
    const clampedS = primary.closed
      ? ((targetS % accLen) + accLen) % accLen
      : Math.max(0, Math.min(accLen, targetS));

    // Binary search in lut
    let lo = 0;
    let hi = lut.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (lut[mid].s <= clampedS) lo = mid;
      else hi = mid;
    }
    const a = lut[lo];
    const b = lut[hi];
    const span = b.s - a.s;
    const alpha = span > 1e-9 ? (clampedS - a.s) / span : 0;
    return {
      pt: lerpPt(a.pt, b.pt, alpha),
      tangent: normPt(lerpPt(a.tangent, b.tangent, alpha)),
    };
  };

  const srcBounds = getVectorNetworkBounds(sourceNetwork);
  const srcCx = srcBounds.x + srcBounds.width * 0.5;
  const srcCy = srcBounds.y + srcBounds.height * 0.5;
  const alignRotation = options.alignRotation ?? true;
  const spacingMode = options.spacingMode ?? 'EVEN';
  const spacingPx = options.spacingPx ?? (count > 1 ? accLen / (count - 1) : 0);

  const results: Array<{ network: VectorNetwork; matrix: Matrix2D }> = [];

  for (let i = 0; i < count; i += 1) {
    let s: number;
    if (spacingMode === 'FIXED') {
      s = i * spacingPx;
    } else if (primary.closed) {
      s = (i / count) * accLen;
    } else if (count === 1) {
      s = accLen * 0.5;
    } else {
      s = (i / (count - 1)) * accLen;
    }

    const { pt, tangent } = sampleAtDistance(s);
    const angle = alignRotation ? Math.atan2(tangent.y, tangent.x) : 0;

    // Matrix maps source center (srcCx, srcCy) -> (0, 0), rotates by angle, translates to pt
    const matrix = multiplyMatrices(
      composeMatrix({ tx: pt.x, ty: pt.y, rotation: angle }),
      translateMatrix(-srcCx, -srcCy)
    );

    results.push({
      network: transformVectorNetwork(sourceNetwork, matrix),
      matrix,
    });
  }

  return results;
}

function catmullRom1D(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

function evaluateLatticeBicubic(
  cols: number,
  rows: number,
  controlPoints: Point[],
  u: number,
  v: number
): Point {
  const getGridPt = (c: number, r: number): Point => {
    if (c < 0) {
      const p0 = getGridPt(0, r);
      const p1 = getGridPt(Math.min(1, cols), r);
      return { x: 2 * p0.x - p1.x, y: 2 * p0.y - p1.y };
    }
    if (c > cols) {
      const pN = getGridPt(cols, r);
      const pPrev = getGridPt(Math.max(0, cols - 1), r);
      return { x: 2 * pN.x - pPrev.x, y: 2 * pN.y - pPrev.y };
    }
    if (r < 0) {
      const p0 = getGridPt(c, 0);
      const p1 = getGridPt(c, Math.min(1, rows));
      return { x: 2 * p0.x - p1.x, y: 2 * p0.y - p1.y };
    }
    if (r > rows) {
      const pN = getGridPt(c, rows);
      const pPrev = getGridPt(c, Math.max(0, rows - 1));
      return { x: 2 * pN.x - pPrev.x, y: 2 * pN.y - pPrev.y };
    }
    const idx = r * (cols + 1) + c;
    return controlPoints[idx] ?? { x: c / cols, y: r / rows };
  };

  const uc = u * cols;
  const vr = v * rows;
  const c0 = Math.max(0, Math.min(cols - 1, Math.floor(uc)));
  const r0 = Math.max(0, Math.min(rows - 1, Math.floor(vr)));
  const tx = uc - c0;
  const ty = vr - r0;

  // Use exact bilinear when 1x1 lattice
  if (cols === 1 && rows === 1) {
    const p00 = getGridPt(0, 0);
    const p10 = getGridPt(1, 0);
    const p01 = getGridPt(0, 1);
    const p11 = getGridPt(1, 1);
    const top = lerpPt(p00, p10, tx);
    const bot = lerpPt(p01, p11, tx);
    return lerpPt(top, bot, ty);
  }

  const rowX: number[] = [];
  const rowY: number[] = [];
  for (let dr = -1; dr <= 2; dr += 1) {
    const pts = [
      getGridPt(c0 - 1, r0 + dr),
      getGridPt(c0, r0 + dr),
      getGridPt(c0 + 1, r0 + dr),
      getGridPt(c0 + 2, r0 + dr),
    ];
    rowX.push(catmullRom1D(pts[0].x, pts[1].x, pts[2].x, pts[3].x, tx));
    rowY.push(catmullRom1D(pts[0].y, pts[1].y, pts[2].y, pts[3].y, tx));
  }

  return {
    x: catmullRom1D(rowX[0], rowX[1], rowX[2], rowX[3], ty),
    y: catmullRom1D(rowY[0], rowY[1], rowY[2], rowY[3], ty),
  };
}

function computeQuadToQuadHomography(dstCorners: [Point, Point, Point, Point]): (u: number, v: number) => Point {
  // Maps unit square (0,0)->dst[0], (1,0)->dst[1], (1,1)->dst[2], (0,1)->dst[3]
  const [p0, p1, p2, p3] = dstCorners;
  const dx1 = p1.x - p2.x;
  const dx2 = p3.x - p2.x;
  const sumX = p0.x - p1.x + p2.x - p3.x;
  const dy1 = p1.y - p2.y;
  const dy2 = p3.y - p2.y;
  const sumY = p0.y - p1.y + p2.y - p3.y;

  const det = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(det) < 1e-12) {
    return (u, v) =>
      lerpPt(lerpPt(p0, p1, u), lerpPt(p3, p2, u), v);
  }

  const g = (sumX * dy2 - sumY * dx2) / det;
  const h = (dx1 * sumY - dy1 * sumX) / det;
  const a = p1.x - p0.x + g * p1.x;
  const b = p3.x - p0.x + h * p3.x;
  const c = p0.x;
  const d = p1.y - p0.y + g * p1.y;
  const e = p3.y - p0.y + h * p3.y;
  const f = p0.y;

  return (u: number, v: number): Point => {
    const denom = g * u + h * v + 1;
    if (Math.abs(denom) < 1e-9) {
      return lerpPt(lerpPt(p0, p1, u), lerpPt(p3, p2, u), v);
    }
    return {
      x: (a * u + b * v + c) / denom,
      y: (d * u + e * v + f) / denom,
    };
  };
}

/**
 * Applies a freeform lattice, arc, wave, or perspective warp deformation to a VectorNetwork.
 * Subdivides straight and curved segments before warping so straight edges bend smoothly into cubics.
 */
export function applyWarpModifier(
  network: VectorNetwork,
  warp: WarpModifier
): VectorNetwork {
  if (network.vertices.length === 0 || network.segments.length === 0) {
    return cloneNetwork(network);
  }

  const bounds = getVectorNetworkBounds(network);
  const w = Math.max(1e-6, bounds.width);
  const h = Math.max(1e-6, bounds.height);
  const intensity = Number.isFinite(warp.intensity) ? warp.intensity : 1;

  const cols = Math.max(1, Math.round(warp.cols || 1));
  const rows = Math.max(1, Math.round(warp.rows || 1));

  let perspectiveMapper: ((u: number, v: number) => Point) | null = null;
  if (warp.kind === 'PERSPECTIVE') {
    const getPt = (c: number, r: number): Point =>
      warp.controlPoints[r * (cols + 1) + c] ?? { x: c / cols, y: r / rows };
    const tl = getPt(0, 0);
    const tr = getPt(cols, 0);
    const br = getPt(cols, rows);
    const bl = getPt(0, rows);
    perspectiveMapper = computeQuadToQuadHomography([tl, tr, br, bl]);
  }

  const warpPoint = (pt: Point): Point => {
    const u = (pt.x - bounds.x) / w;
    const v = (pt.y - bounds.y) / h;

    let warpedNorm: Point;
    switch (warp.kind) {
      case 'FREEFORM_LATTICE': {
        warpedNorm = evaluateLatticeBicubic(
          cols,
          rows,
          warp.controlPoints,
          u,
          v
        );
        break;
      }
      case 'PERSPECTIVE': {
        warpedNorm = perspectiveMapper!(u, v);
        break;
      }
      case 'ARC': {
        const sweep = Math.max(-Math.PI * 1.5, Math.min(Math.PI * 1.5, intensity * Math.PI * 0.5));
        if (Math.abs(sweep) < 1e-6) {
          warpedNorm = { x: u, y: v };
        } else {
          const theta = (u - 0.5) * sweep;
          const baseRadius = 1 / sweep;
          const r = baseRadius + (v - 0.5);
          warpedNorm = {
            x: 0.5 + r * Math.sin(theta),
            y: 0.5 + (baseRadius - r * Math.cos(theta)),
          };
        }
        break;
      }
      case 'WAVE': {
        const amp = 0.15 * intensity;
        warpedNorm = {
          x: u,
          y: v + amp * Math.sin(u * Math.PI * 2),
        };
        break;
      }
    }

    const blendedNorm =
      warp.kind === 'ARC' || warp.kind === 'WAVE'
        ? warpedNorm
        : lerpPt({ x: u, y: v }, warpedNorm, intensity);

    return {
      x: bounds.x + blendedNorm.x * w,
      y: bounds.y + blendedNorm.y * h,
    };
  };

  // Subdivide segments so lattice/curve warps bend straight edges smoothly
  const subdivisions = Math.max(4, cols * 2, rows * 2);
  const vertexMap = new Map(network.vertices.map((v) => [v.id, v]));
  const outVertices: VectorVertex[] = [];
  const outSegments: VectorSegment[] = [];
  const warpedCornerMap = new Map<string, VectorVertex>();

  let vCounter = 0;
  let sCounter = 0;

  const getOrCreateCornerVertex = (origV: VectorVertex): VectorVertex => {
    const existing = warpedCornerMap.get(origV.id);
    if (existing) return existing;
    const wp = warpPoint(origV);
    const nv: VectorVertex = {
      id: `v_${vCounter++}`,
      x: wp.x,
      y: wp.y,
      handleMirroring: origV.handleMirroring,
    };
    warpedCornerMap.set(origV.id, nv);
    outVertices.push(nv);
    return nv;
  };

  // Map old segment ID -> ordered list of new segment IDs
  const segReplacementMap = new Map<string, string[]>();

  for (const seg of network.segments) {
    const v0 = vertexMap.get(seg.start);
    const v1 = vertexMap.get(seg.end);
    if (!v0 || !v1) continue;

    const startCorner = getOrCreateCornerVertex(v0);
    const endCorner = getOrCreateCornerVertex(v1);

    const replacementIds: string[] = [];
    let prevV = startCorner;

    for (let k = 0; k < subdivisions; k += 1) {
      const t0 = k / subdivisions;
      const t1 = (k + 1) / subdivisions;
      const nextV =
        k === subdivisions - 1
          ? endCorner
          : (() => {
              const pEnd = evalOrientedSegment(seg, true, v0, v1, t1);
              const wpEnd = warpPoint(pEnd);
              const nv: VectorVertex = {
                id: `v_${vCounter++}`,
                x: wpEnd.x,
                y: wpEnd.y,
                handleMirroring: 'ANGLE',
              };
              outVertices.push(nv);
              return nv;
            })();

      // Fit exact cubic Bezier through warped points at t=0, 1/3, 2/3, 1 of sub-segment
      const p0 = { x: prevV.x, y: prevV.y };
      const p3 = { x: nextV.x, y: nextV.y };
      const q1 = warpPoint(
        evalOrientedSegment(seg, true, v0, v1, t0 + (t1 - t0) / 3)
      );
      const q2 = warpPoint(
        evalOrientedSegment(seg, true, v0, v1, t0 + (2 * (t1 - t0)) / 3)
      );

      const c1: Point = {
        x: (18 * q1.x - 9 * q2.x - 5 * p0.x + 2 * p3.x) / 6,
        y: (18 * q1.y - 9 * q2.y - 5 * p0.y + 2 * p3.y) / 6,
      };
      const c2: Point = {
        x: (18 * q2.x - 9 * q1.x + 2 * p0.x - 5 * p3.x) / 6,
        y: (18 * q2.y - 9 * q1.y + 2 * p0.y - 5 * p3.y) / 6,
      };

      const tStart = subPt(c1, p0);
      const tEnd = subPt(c2, p3);

      const newSegId = `s_${sCounter++}`;
      outSegments.push({
        id: newSegId,
        start: prevV.id,
        end: nextV.id,
        ...(isNonZeroPoint(tStart) ? { tangentStart: tStart } : {}),
        ...(isNonZeroPoint(tEnd) ? { tangentEnd: tEnd } : {}),
      });
      replacementIds.push(newSegId);
      prevV = nextV;
    }

    segReplacementMap.set(seg.id, replacementIds);
  }

  // Remap region loops preserving traversal order
  const origSegMap = new Map(network.segments.map((s) => [s.id, s]));
  const outRegions: VectorRegion[] = [];

  for (const r of network.regions) {
    const loops: string[][] = [];
    for (const loop of r.loops) {
      const oriented = orientLoop(loop, origSegMap);
      const nextLoop: string[] = [];
      for (const item of oriented) {
        const rep = segReplacementMap.get(item.seg.id);
        if (!rep) continue;
        if (item.forward) {
          nextLoop.push(...rep);
        } else {
          for (let i = rep.length - 1; i >= 0; i -= 1) {
            nextLoop.push(rep[i]);
          }
        }
      }
      if (nextLoop.length > 0) loops.push(nextLoop);
    }
    if (loops.length > 0) {
      outRegions.push({ fillRule: r.fillRule, loops });
    }
  }

  return {
    vertices: outVertices,
    segments: outSegments,
    regions: outRegions,
  };
}
