import type {
  Point,
  Rect,
  VectorNetwork,
  VectorSegment,
  VectorVertex,
} from '@vector/core-doc';
import type {
  ExtendedTextPathBind,
  PositionedGlyph,
  TextLayoutResult,
  TextLineInfo,
} from './types.js';

export interface CubicBezierSegment {
  p0: Point;
  p1: Point;
  p2: Point;
  p3: Point;
}

export interface PathSample {
  x: number;
  y: number;
  tangentX: number;
  tangentY: number;
  rotationRad: number;
  distance: number;
}

interface LutEntry {
  segIndex: number;
  t: number;
  cumLength: number;
  x: number;
  y: number;
}

export interface PathArcLengthLut {
  segments: CubicBezierSegment[];
  entries: LutEntry[];
  totalLength: number;
  isClosed: boolean;
}

function evalCubic(seg: CubicBezierSegment, t: number): Point {
  const u = 1 - t;
  const uu = u * u;
  const tt = t * t;
  const uuu = uu * u;
  const ttt = tt * t;
  const uut3 = 3 * uu * t;
  const utt3 = 3 * u * tt;
  return {
    x: uuu * seg.p0.x + uut3 * seg.p1.x + utt3 * seg.p2.x + ttt * seg.p3.x,
    y: uuu * seg.p0.y + uut3 * seg.p1.y + utt3 * seg.p2.y + ttt * seg.p3.y,
  };
}

function evalCubicDerivative(seg: CubicBezierSegment, t: number): Point {
  const u = 1 - t;
  const uu3 = 3 * u * u;
  const ut6 = 6 * u * t;
  const tt3 = 3 * t * t;
  return {
    x:
      uu3 * (seg.p1.x - seg.p0.x) +
      ut6 * (seg.p2.x - seg.p1.x) +
      tt3 * (seg.p3.x - seg.p2.x),
    y:
      uu3 * (seg.p1.y - seg.p0.y) +
      ut6 * (seg.p2.y - seg.p1.y) +
      tt3 * (seg.p3.y - seg.p2.y),
  };
}

function getSafeUnitTangent(seg: CubicBezierSegment, t: number): Point {
  let d = evalCubicDerivative(seg, t);
  let len = Math.hypot(d.x, d.y);
  if (len < 1e-6) {
    const probeT = t < 0.5 ? Math.min(1, t + 1e-3) : Math.max(0, t - 1e-3);
    d = evalCubicDerivative(seg, probeT);
    len = Math.hypot(d.x, d.y);
  }
  if (len < 1e-6) {
    d = { x: seg.p3.x - seg.p0.x, y: seg.p3.y - seg.p0.y };
    len = Math.hypot(d.x, d.y);
  }
  if (len < 1e-9) {
    return { x: 1, y: 0 };
  }
  return { x: d.x / len, y: d.y / len };
}

function makeLineCubic(p0: Point, p3: Point): CubicBezierSegment {
  return {
    p0,
    p1: {
      x: p0.x + (p3.x - p0.x) / 3,
      y: p0.y + (p3.y - p0.y) / 3,
    },
    p2: {
      x: p0.x + ((p3.x - p0.x) * 2) / 3,
      y: p0.y + ((p3.y - p0.y) * 2) / 3,
    },
    p3,
  };
}

function isNonZero(p: Point | undefined): boolean {
  if (!p) return false;
  return Math.abs(p.x) > 1e-9 || Math.abs(p.y) > 1e-9;
}

export function vectorNetworkToCubicSegments(
  network: VectorNetwork
): { segments: CubicBezierSegment[]; isClosed: boolean } {
  const vertexMap = new Map<string, VectorVertex>();
  for (const v of network.vertices) {
    vertexMap.set(v.id, v);
  }
  const segmentMap = new Map<string, VectorSegment>();
  for (const s of network.segments) {
    segmentMap.set(s.id, s);
  }

  const emitted = new Set<string>();
  const cubics: CubicBezierSegment[] = [];
  let isClosed = false;

  const pushSeg = (seg: VectorSegment, forward: boolean) => {
    const vStart = vertexMap.get(forward ? seg.start : seg.end);
    const vEnd = vertexMap.get(forward ? seg.end : seg.start);
    if (!vStart || !vEnd) return;
    const tStart = forward ? seg.tangentStart : seg.tangentEnd;
    const tEnd = forward ? seg.tangentEnd : seg.tangentStart;

    const p0: Point = { x: vStart.x, y: vStart.y };
    const p3: Point = { x: vEnd.x, y: vEnd.y };

    if (isNonZero(tStart) || isNonZero(tEnd)) {
      cubics.push({
        p0,
        p1: { x: p0.x + (tStart?.x ?? 0), y: p0.y + (tStart?.y ?? 0) },
        p2: { x: p3.x + (tEnd?.x ?? 0), y: p3.y + (tEnd?.y ?? 0) },
        p3,
      });
    } else {
      cubics.push(makeLineCubic(p0, p3));
    }
  };

  for (const region of network.regions) {
    for (const loop of region.loops) {
      if (loop.length === 0) continue;
      const firstSeg = segmentMap.get(loop[0]!);
      if (!firstSeg) continue;
      let currId = firstSeg.start;
      if (loop.length > 1) {
        const secondSeg = segmentMap.get(loop[1]!);
        if (
          secondSeg &&
          firstSeg.end !== secondSeg.start &&
          firstSeg.end !== secondSeg.end &&
          (firstSeg.start === secondSeg.start ||
            firstSeg.start === secondSeg.end)
        ) {
          currId = firstSeg.end;
        }
      }
      for (const segId of loop) {
        const seg = segmentMap.get(segId);
        if (!seg) continue;
        emitted.add(segId);
        const forward = seg.start === currId;
        pushSeg(seg, forward);
        currId = forward ? seg.end : seg.start;
      }
      isClosed = true;
    }
  }

  let openEndId: string | null = null;
  for (const seg of network.segments) {
    if (emitted.has(seg.id)) continue;
    emitted.add(seg.id);
    if (openEndId === seg.start) {
      pushSeg(seg, true);
      openEndId = seg.end;
    } else if (openEndId === seg.end) {
      pushSeg(seg, false);
      openEndId = seg.start;
    } else {
      pushSeg(seg, true);
      openEndId = seg.end;
    }
  }

  if (!isClosed && cubics.length > 0) {
    const first = cubics[0]!.p0;
    const last = cubics[cubics.length - 1]!.p3;
    if (Math.hypot(last.x - first.x, last.y - first.y) <= 1e-3) {
      isClosed = true;
    }
  }

  return { segments: cubics, isClosed };
}

function arcToCubicSegments(
  x1: number,
  y1: number,
  rxIn: number,
  ryIn: number,
  phiDeg: number,
  largeArc: boolean,
  sweep: boolean,
  x2: number,
  y2: number
): CubicBezierSegment[] {
  if (Math.hypot(x2 - x1, y2 - y1) < 1e-9) {
    return [];
  }
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx < 1e-9 || ry < 1e-9) {
    return [makeLineCubic({ x: x1, y: y1 }, { x: x2, y: y2 })];
  }

  const phi = (phiDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);

  const dx2 = (x1 - x2) * 0.5;
  const dy2 = (y1 - y2) * 0.5;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;

  const rxSq = rx * rx;
  const rySq = ry * ry;
  const x1pSq = x1p * x1p;
  const y1pSq = y1p * y1p;

  const lambda = x1pSq / rxSq + y1pSq / rySq;
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    rx *= s;
    ry *= s;
  }

  const rx2 = rx * rx;
  const ry2 = ry * ry;
  const num = Math.max(0, rx2 * ry2 - rx2 * y1pSq - ry2 * x1pSq);
  const den = rx2 * y1pSq + ry2 * x1pSq;
  const coef = (largeArc === sweep ? -1 : 1) * Math.sqrt(den > 1e-12 ? num / den : 0);

  const cxp = coef * ((rx * y1p) / ry);
  const cyp = coef * (-(ry * x1p) / rx);

  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) * 0.5;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) * 0.5;

  const angleVec = (ux: number, uy: number, vx: number, vy: number) => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    const ratio = len > 1e-12 ? Math.max(-1, Math.min(1, dot / len)) : 1;
    const sign = ux * vy - uy * vx < 0 ? -1 : 1;
    return sign * Math.acos(ratio);
  };

  const theta1 = angleVec(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dTheta = angleVec(
    (x1p - cxp) / rx,
    (y1p - cyp) / ry,
    (-x1p - cxp) / rx,
    (-y1p - cyp) / ry
  );
  if (!sweep && dTheta > 0) dTheta -= Math.PI * 2;
  if (sweep && dTheta < 0) dTheta += Math.PI * 2;

  const segCount = Math.max(1, Math.ceil(Math.abs(dTheta) / (Math.PI * 0.5)));
  const delta = dTheta / segCount;
  const alpha = (4 / 3) * Math.tan(delta * 0.25);

  const out: CubicBezierSegment[] = [];
  let prevAngle = theta1;

  for (let i = 0; i < segCount; i += 1) {
    const nextAngle = prevAngle + delta;
    const cos1 = Math.cos(prevAngle);
    const sin1 = Math.sin(prevAngle);
    const cos2 = Math.cos(nextAngle);
    const sin2 = Math.sin(nextAngle);

    const p0x = cos1;
    const p0y = sin1;
    const p1x = cos1 - alpha * sin1;
    const p1y = sin1 + alpha * cos1;
    const p2x = cos2 + alpha * sin2;
    const p2y = sin2 - alpha * cos2;
    const p3x = cos2;
    const p3y = sin2;

    const mapPt = (px: number, py: number): Point => ({
      x: cx + cosPhi * (rx * px) - sinPhi * (ry * py),
      y: cy + sinPhi * (rx * px) + cosPhi * (ry * py),
    });

    out.push({
      p0: mapPt(p0x, p0y),
      p1: mapPt(p1x, p1y),
      p2: mapPt(p2x, p2y),
      p3: mapPt(p3x, p3y),
    });
    prevAngle = nextAngle;
  }

  return out;
}

export function svgPathDataToCubicSegments(pathD: string): {
  segments: CubicBezierSegment[];
  isClosed: boolean;
} {
  const tokens = pathD.match(
    /[MLHVCSQTZAmlhvcsqtza]|[-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?/g
  );
  if (!tokens) return { segments: [], isClosed: false };

  const segments: CubicBezierSegment[] = [];
  let isClosed = false;
  let i = 0;
  let cmd = '';
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let lastCpX = 0;
  let lastCpY = 0;
  let lastCmd = '';

  const nextNum = (): number => {
    const raw = tokens[i++];
    const n = raw !== undefined ? Number.parseFloat(raw) : 0;
    return Number.isFinite(n) ? n : 0;
  };

  while (i < tokens.length) {
    if (/^[A-Za-z]$/.test(tokens[i]!)) {
      cmd = tokens[i++]!;
      if (cmd === 'Z' || cmd === 'z') {
        if (Math.hypot(sx - cx, sy - cy) > 1e-4) {
          segments.push(makeLineCubic({ x: cx, y: cy }, { x: sx, y: sy }));
        }
        cx = sx;
        cy = sy;
        isClosed = true;
        lastCmd = cmd;
        continue;
      }
    }

    switch (cmd) {
      case 'M':
      case 'm': {
        const rel = cmd === 'm';
        const nx = (rel ? cx : 0) + nextNum();
        const ny = (rel ? cy : 0) + nextNum();
        cx = nx;
        cy = ny;
        sx = nx;
        sy = ny;
        lastCmd = cmd;
        cmd = rel ? 'l' : 'L';
        break;
      }
      case 'L':
      case 'l': {
        const rel = cmd === 'l';
        const nx = (rel ? cx : 0) + nextNum();
        const ny = (rel ? cy : 0) + nextNum();
        segments.push(makeLineCubic({ x: cx, y: cy }, { x: nx, y: ny }));
        cx = nx;
        cy = ny;
        lastCmd = cmd;
        break;
      }
      case 'H':
      case 'h': {
        const rel = cmd === 'h';
        const nx = (rel ? cx : 0) + nextNum();
        segments.push(makeLineCubic({ x: cx, y: cy }, { x: nx, y: cy }));
        cx = nx;
        lastCmd = cmd;
        break;
      }
      case 'V':
      case 'v': {
        const rel = cmd === 'v';
        const ny = (rel ? cy : 0) + nextNum();
        segments.push(makeLineCubic({ x: cx, y: cy }, { x: cx, y: ny }));
        cy = ny;
        lastCmd = cmd;
        break;
      }
      case 'C':
      case 'c': {
        const rel = cmd === 'c';
        const x1 = (rel ? cx : 0) + nextNum();
        const y1 = (rel ? cy : 0) + nextNum();
        const x2 = (rel ? cx : 0) + nextNum();
        const y2 = (rel ? cy : 0) + nextNum();
        const nx = (rel ? cx : 0) + nextNum();
        const ny = (rel ? cy : 0) + nextNum();
        segments.push({
          p0: { x: cx, y: cy },
          p1: { x: x1, y: y1 },
          p2: { x: x2, y: y2 },
          p3: { x: nx, y: ny },
        });
        lastCpX = x2;
        lastCpY = y2;
        cx = nx;
        cy = ny;
        lastCmd = cmd;
        break;
      }
      case 'S':
      case 's': {
        const rel = cmd === 's';
        const prevCubic =
          lastCmd === 'C' || lastCmd === 'c' || lastCmd === 'S' || lastCmd === 's';
        const x1 = prevCubic ? 2 * cx - lastCpX : cx;
        const y1 = prevCubic ? 2 * cy - lastCpY : cy;
        const x2 = (rel ? cx : 0) + nextNum();
        const y2 = (rel ? cy : 0) + nextNum();
        const nx = (rel ? cx : 0) + nextNum();
        const ny = (rel ? cy : 0) + nextNum();
        segments.push({
          p0: { x: cx, y: cy },
          p1: { x: x1, y: y1 },
          p2: { x: x2, y: y2 },
          p3: { x: nx, y: ny },
        });
        lastCpX = x2;
        lastCpY = y2;
        cx = nx;
        cy = ny;
        lastCmd = cmd;
        break;
      }
      case 'Q':
      case 'q': {
        const rel = cmd === 'q';
        const qx = (rel ? cx : 0) + nextNum();
        const qy = (rel ? cy : 0) + nextNum();
        const nx = (rel ? cx : 0) + nextNum();
        const ny = (rel ? cy : 0) + nextNum();
        segments.push({
          p0: { x: cx, y: cy },
          p1: { x: cx + (2 / 3) * (qx - cx), y: cy + (2 / 3) * (qy - cy) },
          p2: { x: nx + (2 / 3) * (qx - nx), y: ny + (2 / 3) * (qy - ny) },
          p3: { x: nx, y: ny },
        });
        lastCpX = qx;
        lastCpY = qy;
        cx = nx;
        cy = ny;
        lastCmd = cmd;
        break;
      }
      case 'T':
      case 't': {
        const rel = cmd === 't';
        const prevQuad =
          lastCmd === 'Q' || lastCmd === 'q' || lastCmd === 'T' || lastCmd === 't';
        const qx = prevQuad ? 2 * cx - lastCpX : cx;
        const qy = prevQuad ? 2 * cy - lastCpY : cy;
        const nx = (rel ? cx : 0) + nextNum();
        const ny = (rel ? cy : 0) + nextNum();
        segments.push({
          p0: { x: cx, y: cy },
          p1: { x: cx + (2 / 3) * (qx - cx), y: cy + (2 / 3) * (qy - cy) },
          p2: { x: nx + (2 / 3) * (qx - nx), y: ny + (2 / 3) * (qy - ny) },
          p3: { x: nx, y: ny },
        });
        lastCpX = qx;
        lastCpY = qy;
        cx = nx;
        cy = ny;
        lastCmd = cmd;
        break;
      }
      case 'A':
      case 'a': {
        const rel = cmd === 'a';
        const rx = nextNum();
        const ry = nextNum();
        const xAxisRotation = nextNum();
        const largeArc = nextNum() !== 0;
        const sweep = nextNum() !== 0;
        const nx = (rel ? cx : 0) + nextNum();
        const ny = (rel ? cy : 0) + nextNum();
        segments.push(
          ...arcToCubicSegments(
            cx,
            cy,
            rx,
            ry,
            xAxisRotation,
            largeArc,
            sweep,
            nx,
            ny
          )
        );
        cx = nx;
        cy = ny;
        lastCmd = cmd;
        break;
      }
      default: {
        i += 1;
        break;
      }
    }
  }

  if (!isClosed && segments.length > 0) {
    const first = segments[0]!.p0;
    const last = segments[segments.length - 1]!.p3;
    if (Math.hypot(last.x - first.x, last.y - first.y) <= 1e-3) {
      isClosed = true;
    }
  }

  return { segments, isClosed };
}

export function buildPathArcLengthLut(
  segments: CubicBezierSegment[],
  isClosed = false,
  stepsPerSegment = 64
): PathArcLengthLut {
  const entries: LutEntry[] = [];
  if (segments.length === 0) {
    return { segments: [], entries: [], totalLength: 0, isClosed };
  }

  let cumLength = 0;
  let prevPt = segments[0]!.p0;
  entries.push({
    segIndex: 0,
    t: 0,
    cumLength: 0,
    x: prevPt.x,
    y: prevPt.y,
  });

  for (let sIdx = 0; sIdx < segments.length; sIdx += 1) {
    const seg = segments[sIdx]!;
    const chord =
      Math.hypot(seg.p1.x - seg.p0.x, seg.p1.y - seg.p0.y) +
      Math.hypot(seg.p2.x - seg.p1.x, seg.p2.y - seg.p1.y) +
      Math.hypot(seg.p3.x - seg.p2.x, seg.p3.y - seg.p2.y);
    const steps = Math.max(
      stepsPerSegment,
      Math.min(256, Math.ceil(chord / 2))
    );

    for (let step = 1; step <= steps; step += 1) {
      const t = step / steps;
      const pt = evalCubic(seg, t);
      cumLength += Math.hypot(pt.x - prevPt.x, pt.y - prevPt.y);
      entries.push({
        segIndex: sIdx,
        t,
        cumLength,
        x: pt.x,
        y: pt.y,
      });
      prevPt = pt;
    }
  }

  return {
    segments,
    entries,
    totalLength: cumLength,
    isClosed,
  };
}

export function samplePathAtDistance(
  lut: PathArcLengthLut,
  distance: number,
  flipSide = false
): PathSample {
  if (lut.entries.length === 0 || lut.segments.length === 0) {
    return {
      x: 0,
      y: 0,
      tangentX: flipSide ? -1 : 1,
      tangentY: 0,
      rotationRad: flipSide ? Math.PI : 0,
      distance: 0,
    };
  }

  const L = lut.totalLength;
  let queryDist = flipSide ? L - distance : distance;

  if (L <= 1e-9) {
    const t = getSafeUnitTangent(lut.segments[0]!, 0);
    const tx = flipSide ? -t.x : t.x;
    const ty = flipSide ? -t.y : t.y;
    return {
      x: lut.entries[0]!.x,
      y: lut.entries[0]!.y,
      tangentX: tx,
      tangentY: ty,
      rotationRad: Math.atan2(ty, tx),
      distance: 0,
    };
  }

  if (lut.isClosed && (queryDist < 0 || queryDist > L)) {
    queryDist = ((queryDist % L) + L) % L;
  }

  if (queryDist <= 0) {
    const firstSeg = lut.segments[0]!;
    const t = getSafeUnitTangent(firstSeg, 0);
    const p = {
      x: firstSeg.p0.x + queryDist * t.x,
      y: firstSeg.p0.y + queryDist * t.y,
    };
    const tx = flipSide ? -t.x : t.x;
    const ty = flipSide ? -t.y : t.y;
    return {
      x: p.x,
      y: p.y,
      tangentX: tx,
      tangentY: ty,
      rotationRad: Math.atan2(ty, tx),
      distance,
    };
  }

  if (queryDist >= L) {
    const lastSeg = lut.segments[lut.segments.length - 1]!;
    const t = getSafeUnitTangent(lastSeg, 1);
    const excess = queryDist - L;
    const p = {
      x: lastSeg.p3.x + excess * t.x,
      y: lastSeg.p3.y + excess * t.y,
    };
    const tx = flipSide ? -t.x : t.x;
    const ty = flipSide ? -t.y : t.y;
    return {
      x: p.x,
      y: p.y,
      tangentX: tx,
      tangentY: ty,
      rotationRad: Math.atan2(ty, tx),
      distance,
    };
  }

  // Binary search entries by cumLength
  const entries = lut.entries;
  let lo = 0;
  let hi = entries.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (entries[mid]!.cumLength <= queryDist) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const e0 = entries[lo]!;
  const e1 = entries[hi]!;
  const span = e1.cumLength - e0.cumLength;
  const alpha = span > 1e-9 ? (queryDist - e0.cumLength) / span : 0;

  let segIndex = e1.segIndex;
  let localT: number;
  if (e0.segIndex === e1.segIndex) {
    localT = e0.t + alpha * (e1.t - e0.t);
  } else {
    // Transition from end (t=1) of e0.segIndex to e1.t of e1.segIndex
    localT = alpha * e1.t;
    segIndex = e1.segIndex;
  }

  const seg = lut.segments[segIndex]!;
  const pt = evalCubic(seg, localT);
  const tan = getSafeUnitTangent(seg, localT);
  const tx = flipSide ? -tan.x : tan.x;
  const ty = flipSide ? -tan.y : tan.y;

  return {
    x: pt.x,
    y: pt.y,
    tangentX: tx,
    tangentY: ty,
    rotationRad: Math.atan2(ty, tx),
    distance,
  };
}

export function resolvePathSegments(
  source: VectorNetwork | string
): { segments: CubicBezierSegment[]; isClosed: boolean } {
  if (typeof source === 'string') {
    return svgPathDataToCubicSegments(source);
  }
  return vectorNetworkToCubicSegments(source);
}

export function layoutGlyphsOnPath(
  flatGlyphs: PositionedGlyph[],
  textAdvance: number,
  baselineOffsetY: number,
  pathSource: VectorNetwork | string,
  bind: ExtendedTextPathBind,
  lineMeta: {
    startIndex: number;
    endIndex: number;
    ascent: number;
    descent: number;
    height: number;
  },
  missingFonts: string[]
): TextLayoutResult | null {
  const { segments, isClosed } = resolvePathSegments(pathSource);
  if (segments.length === 0) {
    return null;
  }

  const lut = buildPathArcLengthLut(segments, isClosed);
  const flipSide = Boolean(bind.flipSide ?? bind.reverse);
  const startOffset = Number.isFinite(bind.startOffset) ? bind.startOffset : 0;

  let baseDist = startOffset;
  if (bind.align === 'CENTER') {
    baseDist = (lut.totalLength - textAdvance) * 0.5 + startOffset;
  } else if (bind.align === 'RIGHT') {
    baseDist = lut.totalLength - textAdvance + startOffset;
  }

  const positioned: PositionedGlyph[] = [];
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const g of flatGlyphs) {
    const centerDist = baseDist + g.x + g.advanceWidth * 0.5;
    const sample = samplePathAtDistance(lut, centerDist, flipSide);
    const cosR = Math.cos(sample.rotationRad);
    const sinR = Math.sin(sample.rotationRad);

    // Preserve any vertical shaping yOffset relative to the path normal
    const yDelta = g.y - baselineOffsetY;
    const gx = sample.x - g.advanceWidth * 0.5 * cosR - yDelta * sinR;
    const gy = sample.y - g.advanceWidth * 0.5 * sinR + yDelta * cosR;

    positioned.push({
      ...g,
      x: gx,
      y: gy,
      rotationRad: sample.rotationRad,
    });

    const pad = Math.max(g.fontSize, g.advanceWidth);
    minX = Math.min(minX, gx - pad);
    minY = Math.min(minY, gy - pad);
    maxX = Math.max(maxX, gx + pad);
    maxY = Math.max(maxY, gy + pad);
  }

  if (positioned.length === 0) {
    for (const entry of lut.entries) {
      minX = Math.min(minX, entry.x);
      minY = Math.min(minY, entry.y);
      maxX = Math.max(maxX, entry.x);
      maxY = Math.max(maxY, entry.y);
    }
  }

  const bounds: Rect =
    Number.isFinite(minX) && Number.isFinite(minY)
      ? {
          x: minX,
          y: minY,
          width: Math.max(0, maxX - minX),
          height: Math.max(0, maxY - minY),
        }
      : { x: 0, y: 0, width: 0, height: 0 };

  const lines: TextLineInfo[] =
    positioned.length > 0
      ? [
          {
            index: 0,
            startIndex: lineMeta.startIndex,
            endIndex: lineMeta.endIndex,
            baselineY: positioned[0]!.y,
            x: bounds.x,
            y: bounds.y,
            width: textAdvance,
            height: lineMeta.height,
            ascent: lineMeta.ascent,
            descent: lineMeta.descent,
            glyphStart: 0,
            glyphEnd: positioned.length,
          },
        ]
      : [];

  return {
    lines,
    glyphs: positioned,
    bounds,
    missingFonts,
    truncated: false,
  };
}
