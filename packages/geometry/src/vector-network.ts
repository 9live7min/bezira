import { Bezier } from 'bezier-js';
import { SVGPathData } from 'svg-pathdata';
import type {
  Point,
  Rect,
  ShapeNode,
  VectorNetwork,
  VectorRegion,
  VectorSegment,
  VectorVertex,
} from '@vector/core-doc';

const KAPPA = (4 * (Math.SQRT2 - 1)) / 3;
const EPSILON = 1e-6;

function fmt(n: number): string {
  if (!Number.isFinite(n) || Math.abs(n) < 1e-9) return '0';
  return String(Number(n.toFixed(6)));
}

function isFinitePoint(pt: Point | undefined): boolean {
  if (!pt) return false;
  return Number.isFinite(pt.x) && Number.isFinite(pt.y);
}

function isNonZeroPoint(pt: Point | undefined): boolean {
  if (!pt) return false;
  return (
    Number.isFinite(pt.x) &&
    Number.isFinite(pt.y) &&
    (Math.abs(pt.x) > 1e-9 || Math.abs(pt.y) > 1e-9)
  );
}

function pointsClose(a: Point, b: Point, eps = EPSILON): boolean {
  if (!isFinitePoint(a) || !isFinitePoint(b)) return false;
  return Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps;
}

const NUMERIC_CMD_KEYS = [
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'rX',
  'rY',
  'xRot',
] as const;

function hasAllFiniteCoords(cmd: unknown): boolean {
  if (!cmd || typeof cmd !== 'object') return false;
  const rec = cmd as Record<string, unknown>;
  for (const key of NUMERIC_CMD_KEYS) {
    if (key in rec && rec[key] !== undefined) {
      const v = rec[key];
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        return false;
      }
    }
  }
  return true;
}

interface IndexedSvgCommand {
  type: number;
  x?: number;
  y?: number;
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  rX?: number;
  rY?: number;
}

export function svgPathToVectorNetwork(d: string): VectorNetwork {
  if (!d || !d.trim()) {
    return { vertices: [], segments: [], regions: [] };
  }

  let parsedRaw: SVGPathData;
  try {
    parsedRaw = new SVGPathData(d);
  } catch {
    return { vertices: [], segments: [], regions: [] };
  }

  if (!parsedRaw.commands.every(hasAllFiniteCoords)) {
    return { vertices: [], segments: [], regions: [] };
  }

  // First normalize to absolute, H/V -> L (preserve Z), S/T -> C/Q, Q -> C.
  // Before calling aToC(), sanitize degenerate zero-length arcs which throw RangeError in svg-pathdata.
  let preArc: SVGPathData;
  try {
    preArc = parsedRaw
      .toAbs()
      .normalizeHVZ(false, true, true)
      .normalizeST()
      .qtToC();
  } catch {
    return { vertices: [], segments: [], regions: [] };
  }

  if (!preArc.commands.every(hasAllFiniteCoords)) {
    return { vertices: [], segments: [], regions: [] };
  }

  const sanitizedCmds: typeof preArc.commands = [];
  let curX = 0;
  let curY = 0;
  let subStartX = 0;
  let subStartY = 0;

  for (const cmd of preArc.commands) {
    if (!hasAllFiniteCoords(cmd)) {
      return { vertices: [], segments: [], regions: [] };
    }
    if (cmd.type === SVGPathData.MOVE_TO) {
      curX = cmd.x;
      curY = cmd.y;
      subStartX = curX;
      subStartY = curY;
      sanitizedCmds.push(cmd);
    } else if (cmd.type === SVGPathData.CLOSE_PATH) {
      curX = subStartX;
      curY = subStartY;
      sanitizedCmds.push(cmd);
    } else if (cmd.type === SVGPathData.ARC) {
      const dx = cmd.x - curX;
      const dy = cmd.y - curY;
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
        return { vertices: [], segments: [], regions: [] };
      }
      if (Math.hypot(dx, dy) <= 1e-9) {
        // Per SVG 1.1 F.6.2, zero-length arcs are omitted.
        continue;
      }
      if (cmd.rX === 0 || cmd.rY === 0) {
        sanitizedCmds.push({
          type: SVGPathData.LINE_TO,
          relative: false,
          x: cmd.x,
          y: cmd.y,
        });
      } else {
        sanitizedCmds.push(cmd);
      }
      curX = cmd.x;
      curY = cmd.y;
    } else {
      if ('x' in cmd && typeof cmd.x === 'number') curX = cmd.x;
      if ('y' in cmd && typeof cmd.y === 'number') curY = cmd.y;
      sanitizedCmds.push(cmd);
    }
  }

  let normalized: SVGPathData;
  try {
    normalized = new SVGPathData(sanitizedCmds).aToC();
  } catch {
    return { vertices: [], segments: [], regions: [] };
  }

  if (!normalized.commands.every(hasAllFiniteCoords)) {
    return { vertices: [], segments: [], regions: [] };
  }

  const vertices: VectorVertex[] = [];
  const segments: VectorSegment[] = [];
  const closedLoops: string[][] = [];

  let vCounter = 0;
  let sCounter = 0;
  const nextVertexId = (): string => `v_${vCounter++}`;
  const nextSegmentId = (): string => `s_${sCounter++}`;

  const addVertex = (x: number, y: number): VectorVertex => {
    const v: VectorVertex = {
      id: nextVertexId(),
      x,
      y,
      handleMirroring: 'NONE',
    };
    vertices.push(v);
    return v;
  };

  let currentVertex: VectorVertex | null = null;
  let subpathStartVertex: VectorVertex | null = null;
  let subpathSegmentIds: string[] = [];

  for (const rawCmd of normalized.commands) {
    const cmd = rawCmd as IndexedSvgCommand;
    if (!hasAllFiniteCoords(cmd)) {
      return { vertices: [], segments: [], regions: [] };
    }
    if (cmd.type === SVGPathData.MOVE_TO) {
      const x = cmd.x ?? 0;
      const y = cmd.y ?? 0;
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        return { vertices: [], segments: [], regions: [] };
      }
      currentVertex = addVertex(x, y);
      subpathStartVertex = currentVertex;
      subpathSegmentIds = [];
    } else if (cmd.type === SVGPathData.LINE_TO) {
      if (!currentVertex) {
        currentVertex = addVertex(0, 0);
        subpathStartVertex = currentVertex;
      }
      const x = cmd.x ?? currentVertex.x;
      const y = cmd.y ?? currentVertex.y;
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        return { vertices: [], segments: [], regions: [] };
      }
      if (pointsClose(currentVertex, { x, y }, 1e-9)) {
        continue;
      }
      const nextV = addVertex(x, y);
      const seg: VectorSegment = {
        id: nextSegmentId(),
        start: currentVertex.id,
        end: nextV.id,
      };
      segments.push(seg);
      subpathSegmentIds.push(seg.id);
      currentVertex = nextV;
    } else if (cmd.type === SVGPathData.CURVE_TO) {
      if (!currentVertex) {
        currentVertex = addVertex(0, 0);
        subpathStartVertex = currentVertex;
      }
      const x = cmd.x ?? currentVertex.x;
      const y = cmd.y ?? currentVertex.y;
      const x1 = cmd.x1 ?? currentVertex.x;
      const y1 = cmd.y1 ?? currentVertex.y;
      const x2 = cmd.x2 ?? x;
      const y2 = cmd.y2 ?? y;

      const tStart = { x: x1 - currentVertex.x, y: y1 - currentVertex.y };
      const tEnd = { x: x2 - x, y: y2 - y };
      if (
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        !isFinitePoint(tStart) ||
        !isFinitePoint(tEnd)
      ) {
        return { vertices: [], segments: [], regions: [] };
      }

      const nextV = addVertex(x, y);
      const seg: VectorSegment = {
        id: nextSegmentId(),
        start: currentVertex.id,
        end: nextV.id,
        ...(isNonZeroPoint(tStart) ? { tangentStart: tStart } : {}),
        ...(isNonZeroPoint(tEnd) ? { tangentEnd: tEnd } : {}),
      };
      segments.push(seg);
      subpathSegmentIds.push(seg.id);
      currentVertex = nextV;
    } else if (cmd.type === SVGPathData.CLOSE_PATH) {
      if (currentVertex && subpathStartVertex && subpathSegmentIds.length > 0) {
        if (currentVertex.id !== subpathStartVertex.id) {
          if (pointsClose(currentVertex, subpathStartVertex)) {
            // Merge the closing vertex back into subpathStartVertex cleanly
            const lastSegId = subpathSegmentIds[subpathSegmentIds.length - 1];
            const lastSeg = segments.find((s) => s.id === lastSegId);
            if (lastSeg) {
              if (lastSeg.tangentEnd) {
                const absC2x = currentVertex.x + lastSeg.tangentEnd.x;
                const absC2y = currentVertex.y + lastSeg.tangentEnd.y;
                const adjX = absC2x - subpathStartVertex.x;
                const adjY = absC2y - subpathStartVertex.y;
                if (!Number.isFinite(adjX) || !Number.isFinite(adjY)) {
                  return { vertices: [], segments: [], regions: [] };
                }
                lastSeg.tangentEnd = { x: adjX, y: adjY };
              }
              lastSeg.end = subpathStartVertex.id;
            }
            const idx = vertices.findIndex((v) => v.id === currentVertex!.id);
            if (idx !== -1) {
              vertices.splice(idx, 1);
            }
          } else {
            const closeSeg: VectorSegment = {
              id: nextSegmentId(),
              start: currentVertex.id,
              end: subpathStartVertex.id,
            };
            segments.push(closeSeg);
            subpathSegmentIds.push(closeSeg.id);
          }
        }
        closedLoops.push(subpathSegmentIds);
      }
      currentVertex = subpathStartVertex;
      subpathSegmentIds = [];
    }
  }

  const regions: VectorRegion[] =
    closedLoops.length > 0 ? [{ fillRule: 'nonzero', loops: closedLoops }] : [];

  return { vertices, segments, regions };
}

export function vectorNetworkToSvgPath(network: VectorNetwork): string {
  const vertexMap = new Map<string, VectorVertex>();
  for (const v of network.vertices) {
    vertexMap.set(v.id, v);
  }

  const segmentMap = new Map<string, VectorSegment>();
  for (const s of network.segments) {
    segmentMap.set(s.id, s);
  }

  const parts: string[] = [];
  const emittedSegments = new Set<string>();

  const emitSegmentCmd = (
    seg: VectorSegment,
    forward: boolean
  ): { cmd: string; endVertexId: string } | null => {
    const startId = forward ? seg.start : seg.end;
    const endId = forward ? seg.end : seg.start;
    const v0 = vertexMap.get(startId);
    const v1 = vertexMap.get(endId);
    if (!v0 || !v1) return null;

    const t0 = forward ? seg.tangentStart : seg.tangentEnd;
    const t1 = forward ? seg.tangentEnd : seg.tangentStart;

    if (isNonZeroPoint(t0) || isNonZeroPoint(t1)) {
      const c1x = v0.x + (t0?.x ?? 0);
      const c1y = v0.y + (t0?.y ?? 0);
      const c2x = v1.x + (t1?.x ?? 0);
      const c2y = v1.y + (t1?.y ?? 0);
      return {
        cmd: `C ${fmt(c1x)} ${fmt(c1y)} ${fmt(c2x)} ${fmt(c2y)} ${fmt(v1.x)} ${fmt(v1.y)}`,
        endVertexId: endId,
      };
    }

    return {
      cmd: `L ${fmt(v1.x)} ${fmt(v1.y)}`,
      endVertexId: endId,
    };
  };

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
          (firstSeg.start === secondSeg.start || firstSeg.start === secondSeg.end)
        ) {
          startVertexId = firstSeg.end;
        }
      }

      const startVertex = vertexMap.get(startVertexId);
      if (!startVertex) continue;

      const loopParts: string[] = [`M ${fmt(startVertex.x)} ${fmt(startVertex.y)}`];
      let currId = startVertexId;

      for (let i = 0; i < loop.length; i += 1) {
        const segId = loop[i];
        const seg = segmentMap.get(segId);
        if (!seg) continue;
        emittedSegments.add(segId);

        const forward = seg.start === currId;
        const isLast = i === loop.length - 1;
        const isStraight =
          !isNonZeroPoint(seg.tangentStart) && !isNonZeroPoint(seg.tangentEnd);
        const endId = forward ? seg.end : seg.start;

        if (isLast && isStraight && endId === startVertexId) {
          // Z closes directly back to startVertex
          continue;
        }

        const res = emitSegmentCmd(seg, forward);
        if (res) {
          loopParts.push(res.cmd);
          currId = res.endVertexId;
        }
      }

      loopParts.push('Z');
      parts.push(loopParts.join(' '));
    }
  }

  // Emit remaining open segments in order, chaining contiguous paths
  let openEndVertexId: string | null = null;
  for (const seg of network.segments) {
    if (emittedSegments.has(seg.id)) continue;
    emittedSegments.add(seg.id);

    const vStart = vertexMap.get(seg.start);
    const vEnd = vertexMap.get(seg.end);
    if (!vStart || !vEnd) continue;

    if (openEndVertexId === seg.start) {
      const res = emitSegmentCmd(seg, true);
      if (res) {
        parts.push(res.cmd);
        openEndVertexId = res.endVertexId;
      }
    } else if (openEndVertexId === seg.end) {
      const res = emitSegmentCmd(seg, false);
      if (res) {
        parts.push(res.cmd);
        openEndVertexId = res.endVertexId;
      }
    } else {
      parts.push(`M ${fmt(vStart.x)} ${fmt(vStart.y)}`);
      const res = emitSegmentCmd(seg, true);
      if (res) {
        parts.push(res.cmd);
        openEndVertexId = res.endVertexId;
      }
    }
  }

  return parts.join(' ');
}

function buildClosedPolygonNetwork(points: Point[]): VectorNetwork {
  if (points.length === 0) {
    return { vertices: [], segments: [], regions: [] };
  }
  const vertices: VectorVertex[] = points.map((pt, idx) => ({
    id: `v_${idx}`,
    x: pt.x,
    y: pt.y,
    handleMirroring: 'NONE',
  }));
  const segments: VectorSegment[] = points.map((_, idx) => ({
    id: `s_${idx}`,
    start: `v_${idx}`,
    end: `v_${(idx + 1) % points.length}`,
  }));
  return {
    vertices,
    segments,
    regions: [{ fillRule: 'nonzero', loops: [segments.map((s) => s.id)] }],
  };
}

function appendEllipticalArcSegments(
  vertices: VectorVertex[],
  segments: VectorSegment[],
  loopIds: string[],
  startVertexId: string,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  startAngle: number,
  endAngle: number,
  closeToVertexId?: string
): string {
  const totalSweep = endAngle - startAngle;
  const steps = Math.max(1, Math.ceil(Math.abs(totalSweep) / (Math.PI / 2)));
  const stepAngle = totalSweep / steps;
  let prevId = startVertexId;

  for (let i = 0; i < steps; i += 1) {
    const a0 = startAngle + i * stepAngle;
    const a1 = i === steps - 1 ? endAngle : startAngle + (i + 1) * stepAngle;
    const delta = a1 - a0;
    const alpha = (4 / 3) * Math.tan(delta / 4);

    const cos0 = Math.cos(a0);
    const sin0 = Math.sin(a0);
    const cos1 = Math.cos(a1);
    const sin1 = Math.sin(a1);

    let endId: string;
    if (i === steps - 1 && closeToVertexId) {
      endId = closeToVertexId;
    } else {
      endId = `v_${vertices.length}`;
      vertices.push({
        id: endId,
        x: cx + rx * cos1,
        y: cy + ry * sin1,
        handleMirroring: 'ANGLE_AND_LENGTH',
      });
    }

    const segId = `s_${segments.length}`;
    segments.push({
      id: segId,
      start: prevId,
      end: endId,
      tangentStart: { x: -alpha * rx * sin0, y: alpha * ry * cos0 },
      tangentEnd: { x: alpha * rx * sin1, y: -alpha * ry * cos1 },
    });
    loopIds.push(segId);
    prevId = endId;
  }

  return prevId;
}

export function shapeNodeToVectorNetwork(node: ShapeNode): VectorNetwork {
  const w = node.size.width;
  const h = node.size.height;

  switch (node.shapeKind) {
    case 'RECTANGLE': {
      const rawRadii = node.cornerRadii ?? [0, 0, 0, 0];
      let [tl, tr, br, bl] = rawRadii.map((r) => Math.max(0, r)) as [
        number,
        number,
        number,
        number,
      ];

      if (tl === 0 && tr === 0 && br === 0 && bl === 0) {
        return buildClosedPolygonNetwork([
          { x: 0, y: 0 },
          { x: w, y: 0 },
          { x: w, y: h },
          { x: 0, y: h },
        ]);
      }

      const scale = Math.min(
        1,
        tl + tr > 0 ? w / (tl + tr) : 1,
        bl + br > 0 ? w / (bl + br) : 1,
        tl + bl > 0 ? h / (tl + bl) : 1,
        tr + br > 0 ? h / (tr + br) : 1
      );
      tl *= scale;
      tr *= scale;
      br *= scale;
      bl *= scale;

      const vertices: VectorVertex[] = [];
      const segments: VectorSegment[] = [];

      interface CornerStep {
        pt: Point;
        tangentStart?: Point;
        tangentEnd?: Point;
      }

      const addVertex = (pt: Point): VectorVertex => {
        const v: VectorVertex = {
          id: `v_${vertices.length}`,
          x: pt.x,
          y: pt.y,
          handleMirroring: 'NONE',
        };
        vertices.push(v);
        return v;
      };

      // Build ordered boundary edges/arcs clockwise
      const anchorPoints: Array<{
        pt: Point;
        inT?: Point;
        outT?: Point;
      }> = [];

      const pushCorner = (
        pIn: Point,
        pOut: Point,
        r: number,
        inTangent: Point,
        outTangent: Point
      ): void => {
        if (r > EPSILON) {
          anchorPoints.push({ pt: pIn, outT: inTangent });
          anchorPoints.push({ pt: pOut, inT: outTangent });
        } else {
          anchorPoints.push({ pt: pIn });
        }
      };

      // Top-left -> Top-right
      pushCorner(
        { x: tl, y: 0 },
        { x: tl, y: 0 },
        0,
        { x: 0, y: 0 },
        { x: 0, y: 0 }
      );
      // Actually construct cleanly by segments around the 4 corners:
      const steps: Array<{
        start: Point;
        end: Point;
        tangentStart?: Point;
        tangentEnd?: Point;
      }> = [];

      const addStep = (
        start: Point,
        end: Point,
        tangentStart?: Point,
        tangentEnd?: Point
      ): void => {
        if (
          pointsClose(start, end, 1e-9) &&
          !isNonZeroPoint(tangentStart) &&
          !isNonZeroPoint(tangentEnd)
        ) {
          return;
        }
        steps.push({ start, end, tangentStart, tangentEnd });
      };

      // Top edge
      addStep({ x: tl, y: 0 }, { x: w - tr, y: 0 });
      // TR arc
      if (tr > EPSILON) {
        addStep(
          { x: w - tr, y: 0 },
          { x: w, y: tr },
          { x: KAPPA * tr, y: 0 },
          { x: 0, y: -KAPPA * tr }
        );
      }
      // Right edge
      addStep({ x: w, y: tr }, { x: w, y: h - br });
      // BR arc
      if (br > EPSILON) {
        addStep(
          { x: w, y: h - br },
          { x: w - br, y: h },
          { x: 0, y: KAPPA * br },
          { x: KAPPA * br, y: 0 }
        );
      }
      // Bottom edge
      addStep({ x: w - br, y: h }, { x: bl, y: h });
      // BL arc
      if (bl > EPSILON) {
        addStep(
          { x: bl, y: h },
          { x: 0, y: h - bl },
          { x: -KAPPA * bl, y: 0 },
          { x: 0, y: KAPPA * bl }
        );
      }
      // Left edge
      addStep({ x: 0, y: h - bl }, { x: 0, y: tl });
      // TL arc
      if (tl > EPSILON) {
        addStep(
          { x: 0, y: tl },
          { x: tl, y: 0 },
          { x: 0, y: -KAPPA * tl },
          { x: -KAPPA * tl, y: 0 }
        );
      }

      if (steps.length === 0) {
        return { vertices: [], segments: [], regions: [] };
      }

      const startV = addVertex(steps[0].start);
      let currV = startV;
      const loopIds: string[] = [];

      for (let i = 0; i < steps.length; i += 1) {
        const st = steps[i];
        const isLast = i === steps.length - 1;
        const endV = isLast ? startV : addVertex(st.end);
        const seg: VectorSegment = {
          id: `s_${segments.length}`,
          start: currV.id,
          end: endV.id,
          ...(st.tangentStart ? { tangentStart: st.tangentStart } : {}),
          ...(st.tangentEnd ? { tangentEnd: st.tangentEnd } : {}),
        };
        segments.push(seg);
        loopIds.push(seg.id);
        currV = endV;
      }

      return {
        vertices,
        segments,
        regions: [{ fillRule: 'nonzero', loops: [loopIds] }],
      };
    }

    case 'ELLIPSE': {
      const cx = w / 2;
      const cy = h / 2;
      const rx = w / 2;
      const ry = h / 2;

      const vertices: VectorVertex[] = [
        { id: 'v_0', x: cx, y: 0, handleMirroring: 'ANGLE_AND_LENGTH' },
        { id: 'v_1', x: w, y: cy, handleMirroring: 'ANGLE_AND_LENGTH' },
        { id: 'v_2', x: cx, y: h, handleMirroring: 'ANGLE_AND_LENGTH' },
        { id: 'v_3', x: 0, y: cy, handleMirroring: 'ANGLE_AND_LENGTH' },
      ];
      const segments: VectorSegment[] = [
        {
          id: 's_0',
          start: 'v_0',
          end: 'v_1',
          tangentStart: { x: KAPPA * rx, y: 0 },
          tangentEnd: { x: 0, y: -KAPPA * ry },
        },
        {
          id: 's_1',
          start: 'v_1',
          end: 'v_2',
          tangentStart: { x: 0, y: KAPPA * ry },
          tangentEnd: { x: KAPPA * rx, y: 0 },
        },
        {
          id: 's_2',
          start: 'v_2',
          end: 'v_3',
          tangentStart: { x: -KAPPA * rx, y: 0 },
          tangentEnd: { x: 0, y: KAPPA * ry },
        },
        {
          id: 's_3',
          start: 'v_3',
          end: 'v_0',
          tangentStart: { x: 0, y: -KAPPA * ry },
          tangentEnd: { x: -KAPPA * rx, y: 0 },
        },
      ];
      return {
        vertices,
        segments,
        regions: [{ fillRule: 'nonzero', loops: [['s_0', 's_1', 's_2', 's_3']] }],
      };
    }

    case 'POLYGON': {
      const count = Math.max(3, Math.round(node.pointCount ?? 3));
      const cx = w / 2;
      const cy = h / 2;
      const rx = w / 2;
      const ry = h / 2;
      const pts: Point[] = [];
      for (let i = 0; i < count; i += 1) {
        const angle = -Math.PI / 2 + (2 * Math.PI * i) / count;
        pts.push({
          x: cx + rx * Math.cos(angle),
          y: cy + ry * Math.sin(angle),
        });
      }
      return buildClosedPolygonNetwork(pts);
    }

    case 'STAR': {
      const spikes = Math.max(3, Math.round(node.pointCount ?? 5));
      const innerRatio = Math.max(0.01, Math.min(0.99, node.innerRadius ?? 0.381966));
      const cx = w / 2;
      const cy = h / 2;
      const rx = w / 2;
      const ry = h / 2;
      const pts: Point[] = [];
      for (let i = 0; i < spikes * 2; i += 1) {
        const isOuter = i % 2 === 0;
        const rScale = isOuter ? 1 : innerRatio;
        const angle = -Math.PI / 2 + (Math.PI * i) / spikes;
        pts.push({
          x: cx + rx * rScale * Math.cos(angle),
          y: cy + ry * rScale * Math.sin(angle),
        });
      }
      return buildClosedPolygonNetwork(pts);
    }

    case 'LINE': {
      return {
        vertices: [
          { id: 'v_0', x: 0, y: 0, handleMirroring: 'NONE' },
          { id: 'v_1', x: w, y: h, handleMirroring: 'NONE' },
        ],
        segments: [{ id: 's_0', start: 'v_0', end: 'v_1' }],
        regions: [],
      };
    }

    case 'ARROW': {
      const vertices: VectorVertex[] = [
        { id: 'v_0', x: 0, y: 0, handleMirroring: 'NONE' },
        { id: 'v_1', x: w, y: h, handleMirroring: 'NONE' },
      ];
      const segments: VectorSegment[] = [
        { id: 's_0', start: 'v_0', end: 'v_1' },
      ];
      const len = Math.hypot(w, h);
      if (len > EPSILON) {
        const angle = Math.atan2(h, w);
        const headLen = Math.min(14, len * 0.28);
        const wingAngle = Math.PI / 6;

        const addArrowHead = (
          tipId: string,
          tipX: number,
          tipY: number,
          dirAngle: number
        ): void => {
          const leftId = `v_${vertices.length}`;
          vertices.push({
            id: leftId,
            x: tipX - headLen * Math.cos(dirAngle - wingAngle),
            y: tipY - headLen * Math.sin(dirAngle - wingAngle),
            handleMirroring: 'NONE',
          });
          const rightId = `v_${vertices.length}`;
          vertices.push({
            id: rightId,
            x: tipX - headLen * Math.cos(dirAngle + wingAngle),
            y: tipY - headLen * Math.sin(dirAngle + wingAngle),
            handleMirroring: 'NONE',
          });
          segments.push({
            id: `s_${segments.length}`,
            start: tipId,
            end: leftId,
          });
          segments.push({
            id: `s_${segments.length}`,
            start: tipId,
            end: rightId,
          });
        };

        if ((node.arrowEnd ?? 'ARROW') === 'ARROW') {
          addArrowHead('v_1', w, h, angle);
        }
        if (node.arrowStart === 'ARROW') {
          addArrowHead('v_0', 0, 0, angle + Math.PI);
        }
      }
      return { vertices, segments, regions: [] };
    }

    case 'ARC': {
      const arc = node.arcData ?? {
        startAngle: 0,
        endAngle: Math.PI * 1.5,
        innerRadius: 0,
      };
      const cx = w / 2;
      const cy = h / 2;
      const rx = w / 2;
      const ry = h / 2;
      const innerRatio = Math.max(0, Math.min(0.999, arc.innerRadius));
      const sweep = arc.endAngle - arc.startAngle;

      if (Math.abs(sweep) < EPSILON) {
        return { vertices: [], segments: [], regions: [] };
      }

      const vertices: VectorVertex[] = [];
      const segments: VectorSegment[] = [];
      const loops: string[][] = [];

      const isFullCircle = Math.abs(sweep) >= Math.PI * 2 - 1e-4;

      if (isFullCircle) {
        const endA = arc.startAngle + (sweep >= 0 ? Math.PI * 2 : -Math.PI * 2);
        const outerLoop: string[] = [];
        const vOuterStart: VectorVertex = {
          id: `v_${vertices.length}`,
          x: cx + rx * Math.cos(arc.startAngle),
          y: cy + ry * Math.sin(arc.startAngle),
          handleMirroring: 'ANGLE_AND_LENGTH',
        };
        vertices.push(vOuterStart);
        appendEllipticalArcSegments(
          vertices,
          segments,
          outerLoop,
          vOuterStart.id,
          cx,
          cy,
          rx,
          ry,
          arc.startAngle,
          endA,
          vOuterStart.id
        );
        loops.push(outerLoop);

        if (innerRatio > EPSILON) {
          const innerLoop: string[] = [];
          const irx = rx * innerRatio;
          const iry = ry * innerRatio;
          const vInnerStart: VectorVertex = {
            id: `v_${vertices.length}`,
            x: cx + irx * Math.cos(endA),
            y: cy + iry * Math.sin(endA),
            handleMirroring: 'ANGLE_AND_LENGTH',
          };
          vertices.push(vInnerStart);
          appendEllipticalArcSegments(
            vertices,
            segments,
            innerLoop,
            vInnerStart.id,
            cx,
            cy,
            irx,
            iry,
            endA,
            arc.startAngle,
            vInnerStart.id
          );
          loops.push(innerLoop);
        }

        return {
          vertices,
          segments,
          regions: [{ fillRule: 'evenodd', loops }],
        };
      }

      const loop: string[] = [];
      const vOuterStart: VectorVertex = {
        id: `v_${vertices.length}`,
        x: cx + rx * Math.cos(arc.startAngle),
        y: cy + ry * Math.sin(arc.startAngle),
        handleMirroring: 'ANGLE_AND_LENGTH',
      };
      vertices.push(vOuterStart);

      const vOuterEndId = appendEllipticalArcSegments(
        vertices,
        segments,
        loop,
        vOuterStart.id,
        cx,
        cy,
        rx,
        ry,
        arc.startAngle,
        arc.endAngle
      );

      if (innerRatio > EPSILON) {
        const irx = rx * innerRatio;
        const iry = ry * innerRatio;
        const vInnerEnd: VectorVertex = {
          id: `v_${vertices.length}`,
          x: cx + irx * Math.cos(arc.endAngle),
          y: cy + iry * Math.sin(arc.endAngle),
          handleMirroring: 'ANGLE_AND_LENGTH',
        };
        vertices.push(vInnerEnd);

        const radial1: VectorSegment = {
          id: `s_${segments.length}`,
          start: vOuterEndId,
          end: vInnerEnd.id,
        };
        segments.push(radial1);
        loop.push(radial1.id);

        const vInnerStartId = appendEllipticalArcSegments(
          vertices,
          segments,
          loop,
          vInnerEnd.id,
          cx,
          cy,
          irx,
          iry,
          arc.endAngle,
          arc.startAngle
        );

        const radial2: VectorSegment = {
          id: `s_${segments.length}`,
          start: vInnerStartId,
          end: vOuterStart.id,
        };
        segments.push(radial2);
        loop.push(radial2.id);
      } else {
        const vCenter: VectorVertex = {
          id: `v_${vertices.length}`,
          x: cx,
          y: cy,
          handleMirroring: 'NONE',
        };
        vertices.push(vCenter);
        const s1: VectorSegment = {
          id: `s_${segments.length}`,
          start: vOuterEndId,
          end: vCenter.id,
        };
        const s2: VectorSegment = {
          id: `s_${segments.length + 1}`,
          start: vCenter.id,
          end: vOuterStart.id,
        };
        segments.push(s1, s2);
        loop.push(s1.id, s2.id);
      }

      return {
        vertices,
        segments,
        regions: [{ fillRule: 'nonzero', loops: [loop] }],
      };
    }
  }
}

function segmentToBezier(
  seg: VectorSegment,
  v0: VectorVertex,
  v1: VectorVertex
): Bezier | null {
  if (!isNonZeroPoint(seg.tangentStart) && !isNonZeroPoint(seg.tangentEnd)) {
    return null;
  }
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

export function getVectorNetworkBounds(network: VectorNetwork): Rect {
  if (network.vertices.length === 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }

  const vertexMap = new Map<string, VectorVertex>();
  for (const v of network.vertices) {
    vertexMap.set(v.id, v);
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const expandPoint = (x: number, y: number): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };

  if (network.segments.length === 0) {
    for (const v of network.vertices) {
      expandPoint(v.x, v.y);
    }
  } else {
    for (const seg of network.segments) {
      const v0 = vertexMap.get(seg.start);
      const v1 = vertexMap.get(seg.end);
      if (!v0 || !v1 || !isFinitePoint(v0) || !isFinitePoint(v1)) continue;

      const bezier = segmentToBezier(seg, v0, v1);
      if (bezier) {
        const box = bezier.bbox();
        if (Number.isFinite(box.x.min) && box.x.min < minX) minX = box.x.min;
        if (Number.isFinite(box.x.max) && box.x.max > maxX) maxX = box.x.max;
        if (Number.isFinite(box.y.min) && box.y.min < minY) minY = box.y.min;
        if (Number.isFinite(box.y.max) && box.y.max > maxY) maxY = box.y.max;
      } else {
        expandPoint(v0.x, v0.y);
        expandPoint(v1.x, v1.y);
      }
    }
  }

  if (!Number.isFinite(minX) || !Number.isFinite(maxX) || !Number.isFinite(minY) || !Number.isFinite(maxY)) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }

  const width = maxX - minX;
  const height = maxY - minY;
  return {
    x: minX,
    y: minY,
    width: Number.isFinite(width) ? Math.max(0, width) : 0,
    height: Number.isFinite(height) ? Math.max(0, height) : 0,
  };
}

function pointToLineSegmentDistance(pt: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-18) {
    return Math.hypot(pt.x - a.x, pt.y - a.y);
  }
  const t = Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lenSq));
  const px = a.x + t * dx;
  const py = a.y + t * dy;
  return Math.hypot(pt.x - px, pt.y - py);
}

export function pointToVectorNetworkDistance(
  network: VectorNetwork,
  pt: Point
): number {
  if (network.vertices.length === 0) return Infinity;

  const vertexMap = new Map<string, VectorVertex>();
  for (const v of network.vertices) {
    vertexMap.set(v.id, v);
  }

  let minDist = Infinity;

  if (network.segments.length === 0) {
    for (const v of network.vertices) {
      const d = Math.hypot(pt.x - v.x, pt.y - v.y);
      if (d < minDist) minDist = d;
    }
    return minDist;
  }

  for (const seg of network.segments) {
    const v0 = vertexMap.get(seg.start);
    const v1 = vertexMap.get(seg.end);
    if (!v0 || !v1) continue;

    const bezier = segmentToBezier(seg, v0, v1);
    let d: number;
    if (bezier) {
      const proj = bezier.project(pt);
      d = proj.d;
    } else {
      d = pointToLineSegmentDistance(pt, v0, v1);
    }
    if (d < minDist) {
      minDist = d;
    }
  }

  return minDist;
}

function solveMonotonicBezierXAtY(curve: Bezier, targetY: number): number | null {
  const p0 = curve.points[0];
  const pN = curve.points[curve.order];
  const y0 = p0.y;
  const y1 = pN.y;
  if (y0 === y1) return null;

  const minY = Math.min(y0, y1);
  const maxY = Math.max(y0, y1);
  if (targetY < minY || targetY >= maxY) {
    return null;
  }

  const increasing = y1 > y0;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 40; i += 1) {
    const mid = (lo + hi) * 0.5;
    const yMid = curve.compute(mid).y;
    if (increasing ? yMid < targetY : yMid > targetY) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return curve.compute((lo + hi) * 0.5).x;
}

function computeSegmentRayCrossings(
  seg: VectorSegment,
  forward: boolean,
  v0: VectorVertex,
  v1: VectorVertex,
  pt: Point
): number {
  const startV = forward ? v0 : v1;
  const endV = forward ? v1 : v0;
  const tStart = forward ? seg.tangentStart : seg.tangentEnd;
  const tEnd = forward ? seg.tangentEnd : seg.tangentStart;

  if (!isNonZeroPoint(tStart) && !isNonZeroPoint(tEnd)) {
    const y0 = startV.y;
    const y1 = endV.y;
    if (y0 <= pt.y && y1 > pt.y) {
      const xCross = startV.x + ((pt.y - y0) * (endV.x - startV.x)) / (y1 - y0);
      return xCross > pt.x ? 1 : 0;
    }
    if (y1 <= pt.y && y0 > pt.y) {
      const xCross = startV.x + ((pt.y - y0) * (endV.x - startV.x)) / (y1 - y0);
      return xCross > pt.x ? -1 : 0;
    }
    return 0;
  }

  const c1 = {
    x: startV.x + (tStart?.x ?? 0),
    y: startV.y + (tStart?.y ?? 0),
  };
  const c2 = {
    x: endV.x + (tEnd?.x ?? 0),
    y: endV.y + (tEnd?.y ?? 0),
  };
  const curve = new Bezier(startV, c1, c2, endV);
  const box = curve.bbox();
  if (pt.y < box.y.min || pt.y >= box.y.max || pt.x >= box.x.max) {
    return 0;
  }

  const yExtrema = curve.extrema().y.filter((t) => t > 1e-9 && t < 1 - 1e-9);
  const cuts = [0, ...yExtrema, 1].sort((a, b) => a - b);
  let winding = 0;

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

    const subY0 = sub.points[0].y;
    const subY1 = sub.points[sub.order].y;
    if (subY0 === subY1) continue;

    const xCross = solveMonotonicBezierXAtY(sub, pt.y);
    if (xCross !== null && xCross > pt.x) {
      winding += subY1 > subY0 ? 1 : -1;
    }
  }

  return winding;
}

export function isPointInVectorNetwork(
  network: VectorNetwork,
  pt: Point,
  fillRule: 'nonzero' | 'evenodd' = 'nonzero'
): boolean {
  if (network.segments.length === 0) return false;

  const vertexMap = new Map<string, VectorVertex>();
  for (const v of network.vertices) {
    vertexMap.set(v.id, v);
  }

  const segmentMap = new Map<string, VectorSegment>();
  for (const s of network.segments) {
    segmentMap.set(s.id, s);
  }

  let totalWinding = 0;

  if (network.regions.length > 0) {
    for (const region of network.regions) {
      for (const loop of region.loops) {
        if (loop.length === 0) continue;
        const firstSeg = segmentMap.get(loop[0]);
        if (!firstSeg) continue;

        let currId = firstSeg.start;
        if (loop.length > 1) {
          const secondSeg = segmentMap.get(loop[1]);
          if (
            secondSeg &&
            firstSeg.end !== secondSeg.start &&
            firstSeg.end !== secondSeg.end &&
            (firstSeg.start === secondSeg.start || firstSeg.start === secondSeg.end)
          ) {
            currId = firstSeg.end;
          }
        }

        for (const segId of loop) {
          const seg = segmentMap.get(segId);
          if (!seg) continue;
          const v0 = vertexMap.get(seg.start);
          const v1 = vertexMap.get(seg.end);
          if (!v0 || !v1) continue;
          const forward = seg.start === currId;
          totalWinding += computeSegmentRayCrossings(seg, forward, v0, v1, pt);
          currId = forward ? seg.end : seg.start;
        }
      }
    }
  } else {
    // Fallback: treat all segments as directed edges if regions are omitted
    for (const seg of network.segments) {
      const v0 = vertexMap.get(seg.start);
      const v1 = vertexMap.get(seg.end);
      if (!v0 || !v1) continue;
      totalWinding += computeSegmentRayCrossings(seg, true, v0, v1, pt);
    }
  }

  if (fillRule === 'evenodd') {
    return (Math.abs(totalWinding) & 1) === 1;
  }
  return totalWinding !== 0;
}
