import type {
  ColorRGBA,
  GeometryGeneratorType,
  Point,
  SceneNode,
  ShapeKind,
  VectorNetwork,
} from '@vector/core-doc';
import { clamp01, interpolateColors } from '@vector/effects';
import { Delaunay } from 'd3-delaunay';
import Delaunator from 'delaunator';
import {
  createSeededNoise2D,
  fbm2D,
  hashSeed,
  mulberry32,
} from './prng.js';
import type { ProceduralEvalContext } from './types.js';
import {
  buildShapeNode,
  buildVectorPathNode,
  catmullRomToVectorNetwork,
  colorLuminance,
  makePalette,
  makeSolidFill,
  makeStroke,
  multiLoopToVectorNetwork,
  paramBool,
  paramInt,
  paramNumber,
  paramString,
  polylineToVectorNetwork,
  samplePaletteColor,
  sampleRgbaSource,
} from './vector-helpers.js';

export type GeometryGeneratorFn = (ctx: ProceduralEvalContext) => SceneNode[];

function resolveShapeKind(raw: string): ShapeKind {
  switch (raw.toUpperCase()) {
    case 'ELLIPSE':
    case 'CIRCLE':
      return 'ELLIPSE';
    case 'POLYGON':
    case 'HEXAGON':
    case 'TRIANGLE':
      return 'POLYGON';
    case 'STAR':
      return 'STAR';
    case 'LINE':
      return 'LINE';
    default:
      return 'RECTANGLE';
  }
}

function makeRegularPolygonPoints(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  sides: number,
  rotRad = -Math.PI / 2
): Point[] {
  const pts: Point[] = [];
  for (let i = 0; i < sides; i += 1) {
    const a = rotRad + (Math.PI * 2 * i) / sides;
    pts.push({ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) });
  }
  return pts;
}

function makeStarPoints(
  cx: number,
  cy: number,
  outerR: number,
  innerRatio: number,
  spikes: number,
  rotRad = -Math.PI / 2
): Point[] {
  const pts: Point[] = [];
  for (let i = 0; i < spikes * 2; i += 1) {
    const r = i % 2 === 0 ? outerR : outerR * innerRatio;
    const a = rotRad + (Math.PI * i) / spikes;
    pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  }
  return pts;
}

function sampleShapeContour(
  kind: string,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  numSamples: number,
  rotRad = 0
): Point[] {
  const pts: Point[] = [];
  const lower = kind.toLowerCase();

  if (lower === 'square' || lower === 'rect' || lower === 'rectangle') {
    for (let i = 0; i < numSamples; i += 1) {
      const t = i / numSamples;
      const p = t * 4;
      let lx = 0;
      let ly = 0;
      if (p < 1) {
        lx = -rx + 2 * rx * p;
        ly = -ry;
      } else if (p < 2) {
        lx = rx;
        ly = -ry + 2 * ry * (p - 1);
      } else if (p < 3) {
        lx = rx - 2 * rx * (p - 2);
        ly = ry;
      } else {
        lx = -rx;
        ly = ry - 2 * ry * (p - 3);
      }
      const c = Math.cos(rotRad);
      const s = Math.sin(rotRad);
      pts.push({ x: cx + lx * c - ly * s, y: cy + lx * s + ly * c });
    }
    return pts;
  }

  if (lower === 'triangle' || lower === 'polygon' || lower === 'hexagon') {
    const sides = lower === 'triangle' ? 3 : lower === 'hexagon' ? 6 : 5;
    const corners = makeRegularPolygonPoints(0, 0, rx, ry, sides, -Math.PI / 2 + rotRad);
    for (let i = 0; i < numSamples; i += 1) {
      const pos = (i / numSamples) * sides;
      const idx = Math.floor(pos) % sides;
      const frac = pos - Math.floor(pos);
      const a = corners[idx]!;
      const b = corners[(idx + 1) % sides]!;
      pts.push({
        x: cx + a.x + (b.x - a.x) * frac,
        y: cy + a.y + (b.y - a.y) * frac,
      });
    }
    return pts;
  }

  if (lower === 'star') {
    const corners = makeStarPoints(0, 0, Math.min(rx, ry), 0.45, 5, -Math.PI / 2 + rotRad);
    const totalEdges = corners.length;
    for (let i = 0; i < numSamples; i += 1) {
      const pos = (i / numSamples) * totalEdges;
      const idx = Math.floor(pos) % totalEdges;
      const frac = pos - Math.floor(pos);
      const a = corners[idx]!;
      const b = corners[(idx + 1) % totalEdges]!;
      pts.push({
        x: cx + a.x + (b.x - a.x) * frac,
        y: cy + a.y + (b.y - a.y) * frac,
      });
    }
    return pts;
  }

  // Default circle / ellipse
  for (let i = 0; i < numSamples; i += 1) {
    const a = rotRad - Math.PI / 2 + (Math.PI * 2 * i) / numSamples;
    pts.push({ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) });
  }
  return pts;
}

// 1. linearArray
export function generateLinearArray(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const count = paramInt(params, 'count', 12, 2, 120);
  const shapeKind = resolveShapeKind(paramString(params, 'shapeKind', 'RECTANGLE'));
  const baseSize = paramNumber(params, 'itemSize', Math.min(width, height) * 0.09, 4, 400);
  const endScale = paramNumber(params, 'endScale', 0.45, 0.1, 4);
  const rotationStepDeg = paramNumber(params, 'rotationStep', 12, -180, 180);
  const angleDeg = paramNumber(params, 'angle', 0, -180, 180);
  const jitter = paramNumber(params, 'jitter', 0, 0, 1);

  const rng = mulberry32(hashSeed(seed, 'linearArray'));
  const palette = makePalette(seed, params, 5);
  const rad = (angleDeg * Math.PI) / 180;
  const span = Math.min(width, height) * 0.72;
  const cx = width * 0.5;
  const cy = height * 0.5;
  const dx = Math.cos(rad) * span;
  const dy = Math.sin(rad) * span;
  const startX = cx - dx * 0.5;
  const startY = cy - dy * 0.5;

  const nodes: SceneNode[] = [];
  for (let i = 0; i < count; i += 1) {
    const t = count <= 1 ? 0.5 : i / (count - 1);
    const scale = 1 + (endScale - 1) * t;
    const w = baseSize * scale;
    const h = baseSize * scale;
    const jx = jitter > 0 ? (rng() - 0.5) * jitter * baseSize : 0;
    const jy = jitter > 0 ? (rng() - 0.5) * jitter * baseSize : 0;
    const px = startX + dx * t - w * 0.5 + jx;
    const py = startY + dy * t - h * 0.5 + jy;
    const color = samplePaletteColor(palette, t);

    nodes.push(
      buildShapeNode({
        id: `proc_linear_${i}`,
        name: `Linear Item ${i + 1}`,
        shapeKind,
        x: px,
        y: py,
        width: w,
        height: h,
        rotationRad: (i * rotationStepDeg * Math.PI) / 180,
        fills: [makeSolidFill(color, `fill_${i}`)],
        strokes: [makeStroke({ r: 0.08, g: 0.1, b: 0.14, a: 0.25 }, 1, `stroke_${i}`)],
        pointCount: shapeKind === 'POLYGON' ? 6 : shapeKind === 'STAR' ? 5 : undefined,
        cornerRadii: shapeKind === 'RECTANGLE' ? [4, 4, 4, 4] : undefined,
      })
    );
  }
  return nodes;
}

// 2. gridArray
export function generateGridArray(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const cols = paramInt(params, 'cols', 8, 1, 48);
  const rows = paramInt(params, 'rows', 8, 1, 48);
  const shapeKind = resolveShapeKind(paramString(params, 'shapeKind', 'ELLIPSE'));
  const padding = paramNumber(params, 'padding', 0.12, 0, 0.4);
  const fillRatio = paramNumber(params, 'fillRatio', 0.72, 0.1, 1.3);
  const noiseScale = paramNumber(params, 'noiseScale', 0.35, 0.02, 4);
  const jitter = paramNumber(params, 'jitter', 0.1, 0, 1);

  const noise = createSeededNoise2D(hashSeed(seed, 'gridArray'));
  const rng = mulberry32(hashSeed(seed, 'gridJitter'));
  const palette = makePalette(seed, params, 5);

  const padX = width * padding;
  const padY = height * padding;
  const usableW = Math.max(10, width - padX * 2);
  const usableH = Math.max(10, height - padY * 2);
  const cellW = usableW / cols;
  const cellH = usableH / rows;

  const nodes: SceneNode[] = [];
  let idx = 0;
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const n = 0.5 + 0.5 * noise(c * noiseScale, r * noiseScale);
      const scale = (0.35 + 0.65 * n) * fillRatio;
      const w = Math.max(2, cellW * scale);
      const h = Math.max(2, cellH * scale);
      const jx = (rng() - 0.5) * jitter * cellW;
      const jy = (rng() - 0.5) * jitter * cellH;
      const cx = padX + (c + 0.5) * cellW + jx;
      const cy = padY + (r + 0.5) * cellH + jy;
      const color = samplePaletteColor(palette, n);

      nodes.push(
        buildShapeNode({
          id: `proc_grid_${idx}`,
          name: `Grid (${c},${r})`,
          shapeKind,
          x: cx - w * 0.5,
          y: cy - h * 0.5,
          width: w,
          height: h,
          rotationRad: (n - 0.5) * Math.PI * 0.5,
          fills: [makeSolidFill(color, `fill_${idx}`)],
          cornerRadii: shapeKind === 'RECTANGLE' ? [w * 0.2, w * 0.2, w * 0.2, w * 0.2] : undefined,
        })
      );
      idx += 1;
    }
  }
  return nodes;
}

// 3. radialArray
export function generateRadialArray(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const count = paramInt(params, 'count', 18, 3, 180);
  const rings = paramInt(params, 'rings', 3, 1, 12);
  const shapeKind = resolveShapeKind(paramString(params, 'shapeKind', 'RECTANGLE'));
  const innerRadiusRatio = paramNumber(params, 'innerRadiusRatio', 0.16, 0.02, 0.8);
  const outerRadiusRatio = paramNumber(params, 'outerRadiusRatio', 0.42, 0.1, 0.9);
  const twistDeg = paramNumber(params, 'twist', 18, -180, 180);

  const palette = makePalette(seed, params, 5);
  const cx = width * 0.5;
  const cy = height * 0.5;
  const maxR = Math.min(width, height) * outerRadiusRatio;
  const minR = Math.min(width, height) * innerRadiusRatio;

  const nodes: SceneNode[] = [];
  let idx = 0;
  for (let ring = 0; ring < rings; ring += 1) {
    const rt = rings <= 1 ? 0.5 : ring / (rings - 1);
    const radius = minR + (maxR - minR) * rt;
    const itemW = Math.max(4, (maxR / Math.max(3, rings)) * (0.45 + 0.35 * rt));
    const itemH = Math.max(3, itemW * 0.42);
    const ringCount = Math.max(3, Math.round(count * (0.6 + 0.4 * rt)));
    const twistRad = ((ring * twistDeg) * Math.PI) / 180;

    for (let i = 0; i < ringCount; i += 1) {
      const theta = twistRad + (Math.PI * 2 * i) / ringCount;
      const px = cx + radius * Math.cos(theta) - itemW * 0.5;
      const py = cy + radius * Math.sin(theta) - itemH * 0.5;
      const color = samplePaletteColor(palette, (i / ringCount + rt * 0.5) % 1);

      nodes.push(
        buildShapeNode({
          id: `proc_radial_${idx}`,
          name: `Radial R${ring + 1}-${i + 1}`,
          shapeKind,
          x: px,
          y: py,
          width: itemW,
          height: itemH,
          rotationRad: theta,
          fills: [makeSolidFill(color, `fill_${idx}`)],
          cornerRadii: shapeKind === 'RECTANGLE' ? [itemH * 0.4, itemH * 0.4, itemH * 0.4, itemH * 0.4] : undefined,
        })
      );
      idx += 1;
    }
  }
  return nodes;
}

// 4. polarArray
export function generatePolarArray(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const spokes = paramInt(params, 'spokes', 12, 3, 72);
  const steps = paramInt(params, 'steps', 6, 1, 24);
  const startAngleDeg = paramNumber(params, 'startAngle', 0, -360, 360);
  const sweepDeg = paramNumber(params, 'sweepAngle', 360, 30, 360);
  const spiralOffset = paramNumber(params, 'spiralOffset', 0.25, -2, 2);

  const palette = makePalette(seed, params, 5);
  const cx = width * 0.5;
  const cy = height * 0.5;
  const maxR = Math.min(width, height) * 0.44;
  const minR = maxR * 0.12;
  const startRad = (startAngleDeg * Math.PI) / 180;
  const sweepRad = (sweepDeg * Math.PI) / 180;

  const nodes: SceneNode[] = [];
  let idx = 0;
  for (let s = 0; s < spokes; s += 1) {
    const st = spokes <= 1 ? 0 : s / (spokes - (sweepDeg < 360 ? 1 : 0));
    for (let k = 0; k < steps; k += 1) {
      const kt = steps <= 1 ? 0.5 : k / (steps - 1);
      const r = minR + (maxR - minR) * kt;
      const angle = startRad + st * sweepRad + kt * spiralOffset;
      const size = Math.max(3, (maxR / steps) * (0.28 + 0.52 * kt));
      const px = cx + r * Math.cos(angle) - size * 0.5;
      const py = cy + r * Math.sin(angle) - size * 0.5;
      const color = samplePaletteColor(palette, kt * 0.7 + st * 0.3);

      nodes.push(
        buildShapeNode({
          id: `proc_polar_${idx}`,
          name: `Polar (${s + 1},${k + 1})`,
          shapeKind: k % 2 === 0 ? 'ELLIPSE' : 'POLYGON',
          pointCount: 6,
          x: px,
          y: py,
          width: size,
          height: size,
          rotationRad: angle,
          fills: [makeSolidFill(color, `fill_${idx}`, 0.9)],
        })
      );
      idx += 1;
    }
  }
  return nodes;
}

// 5. symmetryMirror
export function generateSymmetryMirror(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const folds = paramInt(params, 'folds', 8, 2, 24);
  const layers = paramInt(params, 'layers', 4, 1, 10);
  const mirrorAxes = paramBool(params, 'mirrorAxes', true);

  const rng = mulberry32(hashSeed(seed, 'symmetryMirror'));
  const palette = makePalette(seed, params, 5);
  const cx = width * 0.5;
  const cy = height * 0.5;
  const maxR = Math.min(width, height) * 0.44;

  const nodes: SceneNode[] = [];
  let idx = 0;

  for (let l = 0; l < layers; l += 1) {
    const r0 = maxR * (0.18 + (0.65 * l) / Math.max(1, layers));
    const r1 = maxR * (0.32 + (0.68 * (l + 1)) / Math.max(1, layers));
    const ctrlOffset = (rng() - 0.5) * 0.65;
    const midAngle = (Math.PI / folds) * (0.35 + rng() * 0.5);
    const color = samplePaletteColor(palette, l / Math.max(1, layers - 1));

    const wedgeLocal: Point[] = [
      { x: r0, y: 0 },
      {
        x: (r0 + r1) * 0.5 * Math.cos(midAngle * (0.6 + ctrlOffset)),
        y: (r0 + r1) * 0.5 * Math.sin(midAngle * (0.6 + ctrlOffset)),
      },
      { x: r1 * Math.cos(midAngle), y: r1 * Math.sin(midAngle) },
      { x: r0 * Math.cos(midAngle * 1.15), y: r0 * Math.sin(midAngle * 1.15) },
    ];

    for (let f = 0; f < folds; f += 1) {
      const baseAngle = (Math.PI * 2 * f) / folds;
      const rotPts = wedgeLocal.map((p) => {
        const c = Math.cos(baseAngle);
        const s = Math.sin(baseAngle);
        return { x: cx + p.x * c - p.y * s, y: cy + p.x * s + p.y * c };
      });
      nodes.push(
        buildVectorPathNode({
          id: `proc_sym_${idx}`,
          name: `Symmetry L${l + 1} F${f + 1}`,
          network: catmullRomToVectorNetwork(rotPts, true, 0.55),
          fills: [makeSolidFill(color, `fill_${idx}`, 0.85)],
          strokes: [makeStroke({ r: 1, g: 1, b: 1, a: 0.35 }, 1, `stroke_${idx}`)],
        })
      );
      idx += 1;

      if (mirrorAxes) {
        const mirroredPts = wedgeLocal.map((p) => {
          const mp = { x: p.x, y: -p.y };
          const c = Math.cos(baseAngle);
          const s = Math.sin(baseAngle);
          return { x: cx + mp.x * c - mp.y * s, y: cy + mp.x * s + mp.y * c };
        });
        nodes.push(
          buildVectorPathNode({
            id: `proc_sym_${idx}`,
            name: `Symmetry Mirror L${l + 1} F${f + 1}`,
            network: catmullRomToVectorNetwork(mirroredPts, true, 0.55),
            fills: [makeSolidFill(color, `fill_${idx}`, 0.72)],
            strokes: [makeStroke({ r: 1, g: 1, b: 1, a: 0.25 }, 1, `stroke_${idx}`)],
          })
        );
        idx += 1;
      }
    }
  }
  return nodes;
}

// 6. recursiveFractal
export function generateRecursiveFractal(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const fractalKind = paramString(params, 'fractalKind', 'tree').toLowerCase();
  const depth = paramInt(params, 'depth', fractalKind === 'tree' ? 6 : 4, 1, 8);
  const branchAngleDeg = paramNumber(params, 'branchAngle', 26, 5, 75);
  const lengthRatio = paramNumber(params, 'lengthRatio', 0.72, 0.4, 0.9);
  const asymmetry = paramNumber(params, 'asymmetry', 0.15, 0, 1);

  const rng = mulberry32(hashSeed(seed, 'recursiveFractal'));
  const palette = makePalette(seed, params, 5);
  const nodes: SceneNode[] = [];

  if (fractalKind === 'sierpinski') {
    const size = Math.min(width, height) * 0.78;
    const h = (size * Math.sqrt(3)) / 2;
    const cx = width * 0.5;
    const topY = height * 0.5 - h * 0.55;
    const a: Point = { x: cx, y: topY };
    const b: Point = { x: cx - size * 0.5, y: topY + h };
    const c: Point = { x: cx + size * 0.5, y: topY + h };
    let idx = 0;

    const subdivide = (p1: Point, p2: Point, p3: Point, level: number): void => {
      if (level <= 0) {
        const color = samplePaletteColor(palette, (idx % 16) / 15);
        nodes.push(
          buildVectorPathNode({
            id: `proc_frac_${idx}`,
            name: `Sierpinski ${idx + 1}`,
            network: polylineToVectorNetwork([p1, p2, p3], true),
            fills: [makeSolidFill(color, `fill_${idx}`)],
          })
        );
        idx += 1;
        return;
      }
      const m12 = { x: (p1.x + p2.x) * 0.5, y: (p1.y + p2.y) * 0.5 };
      const m23 = { x: (p2.x + p3.x) * 0.5, y: (p2.y + p3.y) * 0.5 };
      const m31 = { x: (p3.x + p1.x) * 0.5, y: (p3.y + p1.y) * 0.5 };
      subdivide(p1, m12, m31, level - 1);
      subdivide(m12, p2, m23, level - 1);
      subdivide(m31, m23, p3, level - 1);
    };
    subdivide(a, b, c, Math.min(depth, 5));
    return nodes;
  }

  if (fractalKind === 'koch') {
    const r = Math.min(width, height) * 0.38;
    const cx = width * 0.5;
    const cy = height * 0.52;
    let pts: Point[] = makeRegularPolygonPoints(cx, cy, r, r, 3, -Math.PI / 2);
    const iters = Math.min(depth, 4);
    for (let it = 0; it < iters; it += 1) {
      const next: Point[] = [];
      for (let i = 0; i < pts.length; i += 1) {
        const p0 = pts[i]!;
        const p1 = pts[(i + 1) % pts.length]!;
        const dx = p1.x - p0.x;
        const dy = p1.y - p0.y;
        const a = { x: p0.x + dx / 3, y: p0.y + dy / 3 };
        const c = { x: p0.x + (dx * 2) / 3, y: p0.y + (dy * 2) / 3 };
        const cos60 = 0.5;
        const sin60 = Math.sqrt(3) / 2;
        const vx = dx / 3;
        const vy = dy / 3;
        const b = {
          x: a.x + vx * cos60 + vy * sin60,
          y: a.y - vx * sin60 + vy * cos60,
        };
        next.push(p0, a, b, c);
      }
      pts = next;
    }
    nodes.push(
      buildVectorPathNode({
        id: 'proc_frac_koch',
        name: 'Koch Snowflake',
        network: polylineToVectorNetwork(pts, true),
        fills: [makeSolidFill(palette[0]!, 'fill_koch', 0.25)],
        strokes: [makeStroke(palette[1] ?? palette[0]!, 2, 'stroke_koch')],
      })
    );
    return nodes;
  }

  // Recursive branching tree
  const baseLen = Math.min(width, height) * 0.24;
  const startPt: Point = { x: width * 0.5, y: height * 0.88 };
  const angleRad = (branchAngleDeg * Math.PI) / 180;
  let segIdx = 0;

  const grow = (p0: Point, angle: number, len: number, level: number): void => {
    if (level <= 0 || len < 2) return;
    const p1: Point = {
      x: p0.x + Math.cos(angle) * len,
      y: p0.y + Math.sin(angle) * len,
    };
    const t = 1 - level / depth;
    const color = samplePaletteColor(palette, t);
    const weight = Math.max(1, (level / depth) * 6);

    nodes.push(
      buildVectorPathNode({
        id: `proc_frac_${segIdx}`,
        name: `Branch D${depth - level + 1}`,
        network: polylineToVectorNetwork([p0, p1], false),
        strokes: [makeStroke(color, weight, `stroke_${segIdx}`)],
      })
    );
    segIdx += 1;

    const j1 = (rng() - 0.5) * asymmetry * 0.7;
    const j2 = (rng() - 0.5) * asymmetry * 0.7;
    grow(p1, angle - angleRad + j1, len * lengthRatio, level - 1);
    grow(p1, angle + angleRad + j2, len * lengthRatio, level - 1);
  };

  grow(startPt, -Math.PI / 2, baseLen, depth);
  return nodes;
}

// 7. spiral
export function generateSpiral(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const turns = paramNumber(params, 'turns', 6, 1, 24);
  const arms = paramInt(params, 'arms', 2, 1, 8);
  const pointsPerTurn = paramInt(params, 'pointsPerTurn', 24, 8, 64);
  const spiralType = paramString(params, 'spiralType', 'archimedean').toLowerCase();
  const strokeWeight = paramNumber(params, 'strokeWeight', 2.5, 0.5, 20);

  const palette = makePalette(seed, params, 5);
  const cx = width * 0.5;
  const cy = height * 0.5;
  const maxR = Math.min(width, height) * 0.44;
  const totalPts = Math.max(16, Math.round(turns * pointsPerTurn));
  const nodes: SceneNode[] = [];

  for (let arm = 0; arm < arms; arm += 1) {
    const armOffset = (Math.PI * 2 * arm) / arms;
    const pts: Point[] = [];
    for (let i = 0; i <= totalPts; i += 1) {
      const t = i / totalPts;
      const theta = armOffset + t * turns * Math.PI * 2;
      let r: number;
      if (spiralType === 'logarithmic') {
        r = maxR * (Math.exp(2.4 * t) - 1) / (Math.exp(2.4) - 1);
      } else if (spiralType === 'fermat') {
        r = maxR * Math.sqrt(t);
      } else {
        r = maxR * t;
      }
      pts.push({ x: cx + r * Math.cos(theta), y: cy + r * Math.sin(theta) });
    }
    const color = samplePaletteColor(palette, arms <= 1 ? 0.3 : arm / (arms - 1));
    nodes.push(
      buildVectorPathNode({
        id: `proc_spiral_${arm}`,
        name: `Spiral Arm ${arm + 1}`,
        network: catmullRomToVectorNetwork(pts, false, 0.5),
        strokes: [makeStroke(color, strokeWeight, `stroke_${arm}`)],
      })
    );
  }
  return nodes;
}

// 8. lissajous
export function generateLissajous(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const freqA = paramInt(params, 'freqA', 3, 1, 15);
  const freqB = paramInt(params, 'freqB', 4, 1, 15);
  const deltaDeg = paramNumber(params, 'delta', 45, 0, 360);
  const layers = paramInt(params, 'layers', 4, 1, 16);
  const samples = paramInt(params, 'samples', 180, 48, 512);
  const strokeWeight = paramNumber(params, 'strokeWeight', 2, 0.5, 16);

  const palette = makePalette(seed, params, 5);
  const cx = width * 0.5;
  const cy = height * 0.5;
  const rx = width * 0.42;
  const ry = height * 0.42;
  const baseDelta = (deltaDeg * Math.PI) / 180;

  const nodes: SceneNode[] = [];
  for (let l = 0; l < layers; l += 1) {
    const tLayer = layers <= 1 ? 0 : l / (layers - 1);
    const delta = baseDelta + l * 0.14;
    const scale = 1 - tLayer * 0.28;
    const pts: Point[] = [];
    for (let i = 0; i < samples; i += 1) {
      const t = (Math.PI * 2 * i) / samples;
      pts.push({
        x: cx + rx * scale * Math.sin(freqA * t + delta),
        y: cy + ry * scale * Math.sin(freqB * t),
      });
    }
    const color = samplePaletteColor(palette, tLayer);
    nodes.push(
      buildVectorPathNode({
        id: `proc_lissajous_${l}`,
        name: `Lissajous ${l + 1}`,
        network: catmullRomToVectorNetwork(pts, true, 0.5),
        strokes: [makeStroke(color, strokeWeight, `stroke_${l}`, 0.85)],
      })
    );
  }
  return nodes;
}

// 9. superellipse
export function generateSuperellipse(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const exponent = paramNumber(params, 'exponent', 2.6, 0.25, 12);
  const count = paramInt(params, 'count', 6, 1, 24);
  const rotationStepDeg = paramNumber(params, 'rotationStep', 6, -45, 45);
  const filled = paramBool(params, 'filled', false);

  const palette = makePalette(seed, params, 5);
  const cx = width * 0.5;
  const cy = height * 0.5;
  const rx = width * 0.42;
  const ry = height * 0.42;
  const samples = 96;

  const nodes: SceneNode[] = [];
  for (let k = 0; k < count; k += 1) {
    const t = count <= 1 ? 0 : k / (count - 1);
    const scale = 1 - t * 0.72;
    const n = Math.max(0.25, exponent * (1 - t * 0.35));
    const rot = ((k * rotationStepDeg) * Math.PI) / 180;
    const cosR = Math.cos(rot);
    const sinR = Math.sin(rot);
    const pts: Point[] = [];

    for (let i = 0; i < samples; i += 1) {
      const theta = (Math.PI * 2 * i) / samples;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const lx = Math.sign(cosT) * Math.pow(Math.abs(cosT), 2 / n) * rx * scale;
      const ly = Math.sign(sinT) * Math.pow(Math.abs(sinT), 2 / n) * ry * scale;
      pts.push({
        x: cx + lx * cosR - ly * sinR,
        y: cy + lx * sinR + ly * cosR,
      });
    }

    const color = samplePaletteColor(palette, t);
    nodes.push(
      buildVectorPathNode({
        id: `proc_superellipse_${k}`,
        name: `Superellipse ${k + 1}`,
        network: catmullRomToVectorNetwork(pts, true, 0.45),
        fills: filled ? [makeSolidFill(color, `fill_${k}`, 0.35 + 0.45 * t)] : [],
        strokes: [makeStroke(color, 2, `stroke_${k}`)],
      })
    );
  }
  return nodes;
}

// 10. parametricCurve
export function generateParametricCurve(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const curveKind = paramString(params, 'curveKind', 'rose').toLowerCase();
  const petals = paramInt(params, 'petals', 5, 2, 16);
  const ratio = paramNumber(params, 'ratio', 0.36, 0.1, 0.9);
  const layers = paramInt(params, 'layers', 3, 1, 10);
  const samples = paramInt(params, 'samples', 180, 60, 480);

  const palette = makePalette(seed, params, 5);
  const cx = width * 0.5;
  const cy = height * 0.5;
  const scale = Math.min(width, height) * 0.4;

  const nodes: SceneNode[] = [];
  for (let l = 0; l < layers; l += 1) {
    const lt = layers <= 1 ? 0 : l / (layers - 1);
    const layerScale = scale * (1 - lt * 0.35);
    const pts: Point[] = [];

    for (let i = 0; i < samples; i += 1) {
      const t = (Math.PI * 2 * i) / samples;
      let x = 0;
      let y = 0;
      if (curveKind === 'hypotrochoid') {
        const R = 1;
        const r = ratio;
        const d = ratio * (0.8 + lt * 0.5);
        x = ((R - r) * Math.cos(t) + d * Math.cos(((R - r) / r) * t)) * layerScale * 0.85;
        y = ((R - r) * Math.sin(t) - d * Math.sin(((R - r) / r) * t)) * layerScale * 0.85;
      } else if (curveKind === 'epitrochoid') {
        const R = 1;
        const r = ratio * 0.45;
        const d = r * (1.2 + lt * 0.5);
        const norm = 1 / (R + r + d);
        x = ((R + r) * Math.cos(t) - d * Math.cos(((R + r) / r) * t)) * layerScale * norm;
        y = ((R + r) * Math.sin(t) - d * Math.sin(((R + r) / r) * t)) * layerScale * norm;
      } else if (curveKind === 'butterfly') {
        const r =
          Math.exp(Math.cos(t)) -
          2 * Math.cos(4 * t) +
          Math.pow(Math.sin(t / 12), 5);
        x = Math.sin(t) * r * layerScale * 0.28;
        y = -Math.cos(t) * r * layerScale * 0.28;
      } else {
        // Rose curve
        const r = Math.cos(petals * t + lt * 0.3) * layerScale;
        x = r * Math.cos(t);
        y = r * Math.sin(t);
      }
      pts.push({ x: cx + x, y: cy + y });
    }

    const color = samplePaletteColor(palette, lt);
    nodes.push(
      buildVectorPathNode({
        id: `proc_param_${l}`,
        name: `Parametric ${curveKind} ${l + 1}`,
        network: catmullRomToVectorNetwork(pts, true, 0.5),
        strokes: [makeStroke(color, 2, `stroke_${l}`, 0.9)],
      })
    );
  }
  return nodes;
}

// 11. waveform
export function generateWaveform(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const lines = paramInt(params, 'lines', 14, 1, 64);
  const frequency = paramNumber(params, 'frequency', 3.2, 0.2, 16);
  const amplitude = paramNumber(params, 'amplitude', height * 0.08, 2, height * 0.45);
  const noiseAmount = paramNumber(params, 'noiseAmount', 0.45, 0, 2);
  const samples = paramInt(params, 'samples', 80, 16, 240);

  const noise = createSeededNoise2D(hashSeed(seed, 'waveform'));
  const palette = makePalette(seed, params, 5);
  const marginX = width * 0.08;
  const spanX = width - marginX * 2;
  const marginY = height * 0.14;
  const spanY = height - marginY * 2;

  const nodes: SceneNode[] = [];
  for (let l = 0; l < lines; l += 1) {
    const lt = lines <= 1 ? 0.5 : l / (lines - 1);
    const baseY = marginY + lt * spanY;
    const pts: Point[] = [];
    for (let i = 0; i < samples; i += 1) {
      const xt = i / (samples - 1);
      const envelope = Math.sin(xt * Math.PI);
      const wave = Math.sin(xt * Math.PI * 2 * frequency + lt * 3.0);
      const n = noise(xt * 3.5, lt * 2.5) * noiseAmount;
      pts.push({
        x: marginX + xt * spanX,
        y: baseY + (wave * 0.65 + n) * amplitude * envelope,
      });
    }
    const color = samplePaletteColor(palette, lt);
    nodes.push(
      buildVectorPathNode({
        id: `proc_wave_${l}`,
        name: `Waveform ${l + 1}`,
        network: catmullRomToVectorNetwork(pts, false, 0.5),
        strokes: [makeStroke(color, 2, `stroke_${l}`)],
      })
    );
  }
  return nodes;
}

// 12. contourLines (Marching Squares scalar field contours)
interface Seg2D {
  ax: number;
  ay: number;
  bx: number;
  by: number;
}

function stitchSegmentsToPolylines(segments: readonly Seg2D[], eps = 1e-3): Array<{ points: Point[]; closed: boolean }> {
  const used = new Uint8Array(segments.length);
  const result: Array<{ points: Point[]; closed: boolean }> = [];
  const near = (x1: number, y1: number, x2: number, y2: number): boolean =>
    Math.abs(x1 - x2) <= eps && Math.abs(y1 - y2) <= eps;

  for (let i = 0; i < segments.length; i += 1) {
    if (used[i]) continue;
    used[i] = 1;
    const s = segments[i]!;
    const chain: Point[] = [
      { x: s.ax, y: s.ay },
      { x: s.bx, y: s.by },
    ];

    let extended = true;
    while (extended) {
      extended = false;
      const head = chain[0]!;
      const tail = chain[chain.length - 1]!;
      for (let j = 0; j < segments.length; j += 1) {
        if (used[j]) continue;
        const cand = segments[j]!;
        if (near(tail.x, tail.y, cand.ax, cand.ay)) {
          chain.push({ x: cand.bx, y: cand.by });
          used[j] = 1;
          extended = true;
          break;
        }
        if (near(tail.x, tail.y, cand.bx, cand.by)) {
          chain.push({ x: cand.ax, y: cand.ay });
          used[j] = 1;
          extended = true;
          break;
        }
        if (near(head.x, head.y, cand.bx, cand.by)) {
          chain.unshift({ x: cand.ax, y: cand.ay });
          used[j] = 1;
          extended = true;
          break;
        }
        if (near(head.x, head.y, cand.ax, cand.ay)) {
          chain.unshift({ x: cand.bx, y: cand.by });
          used[j] = 1;
          extended = true;
          break;
        }
      }
    }

    const first = chain[0]!;
    const last = chain[chain.length - 1]!;
    const closed = chain.length >= 4 && near(first.x, first.y, last.x, last.y);
    if (closed) {
      chain.pop();
    }
    if (chain.length >= 2) {
      result.push({ points: chain, closed });
    }
  }
  return result;
}

export function extractMarchingSquaresContours(
  field: Float64Array,
  cols: number,
  rows: number,
  width: number,
  height: number,
  levels: readonly number[]
): Array<{ levelIndex: number; level: number; points: Point[]; closed: boolean }> {
  const dx = width / (cols - 1);
  const dy = height / (rows - 1);
  const contours: Array<{ levelIndex: number; level: number; points: Point[]; closed: boolean }> = [];

  const interp = (v1: number, v2: number, iso: number): number => {
    const denom = v2 - v1;
    if (Math.abs(denom) < 1e-9) return 0.5;
    return Math.max(0, Math.min(1, (iso - v1) / denom));
  };

  for (let li = 0; li < levels.length; li += 1) {
    const iso = levels[li]!;
    const segs: Seg2D[] = [];

    for (let r = 0; r < rows - 1; r += 1) {
      for (let c = 0; c < cols - 1; c += 1) {
        const tl = field[r * cols + c]!;
        const tr = field[r * cols + c + 1]!;
        const br = field[(r + 1) * cols + c + 1]!;
        const bl = field[(r + 1) * cols + c]!;

        const mask =
          (tl >= iso ? 8 : 0) |
          (tr >= iso ? 4 : 0) |
          (br >= iso ? 2 : 0) |
          (bl >= iso ? 1 : 0);

        if (mask === 0 || mask === 15) continue;

        const x0 = c * dx;
        const y0 = r * dy;
        const top = (): [number, number] => [x0 + interp(tl, tr, iso) * dx, y0];
        const right = (): [number, number] => [x0 + dx, y0 + interp(tr, br, iso) * dy];
        const bottom = (): [number, number] => [x0 + interp(bl, br, iso) * dx, y0 + dy];
        const left = (): [number, number] => [x0, y0 + interp(tl, bl, iso) * dy];

        const pushEdge = (e1: [number, number], e2: [number, number]): void => {
          segs.push({ ax: e1[0], ay: e1[1], bx: e2[0], by: e2[1] });
        };

        switch (mask) {
          case 1:
          case 14:
            pushEdge(left(), bottom());
            break;
          case 2:
          case 13:
            pushEdge(bottom(), right());
            break;
          case 3:
          case 12:
            pushEdge(left(), right());
            break;
          case 4:
          case 11:
            pushEdge(top(), right());
            break;
          case 5: {
            const center = (tl + tr + br + bl) * 0.25;
            if (center >= iso) {
              pushEdge(top(), left());
              pushEdge(bottom(), right());
            } else {
              pushEdge(top(), right());
              pushEdge(left(), bottom());
            }
            break;
          }
          case 6:
          case 9:
            pushEdge(top(), bottom());
            break;
          case 7:
          case 8:
            pushEdge(top(), left());
            break;
          case 10: {
            const center = (tl + tr + br + bl) * 0.25;
            if (center >= iso) {
              pushEdge(top(), right());
              pushEdge(left(), bottom());
            } else {
              pushEdge(top(), left());
              pushEdge(bottom(), right());
            }
            break;
          }
        }
      }
    }

    const chains = stitchSegmentsToPolylines(segs);
    for (const ch of chains) {
      contours.push({
        levelIndex: li,
        level: iso,
        points: ch.points,
        closed: ch.closed,
      });
    }
  }
  return contours;
}

export function generateContourLines(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const levelsCount = paramInt(params, 'levels', 10, 2, 32);
  const resolution = paramInt(params, 'resolution', 44, 16, 96);
  const noiseScale = paramNumber(params, 'noiseScale', 2.4, 0.5, 8);
  const smooth = paramBool(params, 'smooth', true);

  const noise = createSeededNoise2D(hashSeed(seed, 'contourLines'));
  const palette = makePalette(seed, params, 5);
  const cols = resolution;
  const rows = resolution;
  const field = new Float64Array(cols * rows);

  for (let r = 0; r < rows; r += 1) {
    const v = r / (rows - 1);
    for (let c = 0; c < cols; c += 1) {
      const u = c / (cols - 1);
      const radialFalloff = Math.max(0, 1 - Math.hypot(u - 0.5, v - 0.5) * 1.35);
      const n = 0.5 + 0.5 * fbm2D(noise, u * noiseScale, v * noiseScale, { octaves: 4 });
      field[r * cols + c] = 0.65 * n + 0.35 * radialFalloff;
    }
  }

  const levels: number[] = [];
  for (let i = 1; i <= levelsCount; i += 1) {
    levels.push(0.18 + (0.68 * i) / (levelsCount + 1));
  }

  const contours = extractMarchingSquaresContours(field, cols, rows, width, height, levels);
  const nodes: SceneNode[] = [];
  for (let i = 0; i < contours.length; i += 1) {
    const ch = contours[i]!;
    const t = levelsCount <= 1 ? 0.5 : ch.levelIndex / (levelsCount - 1);
    const color = samplePaletteColor(palette, t);
    const net = smooth
      ? catmullRomToVectorNetwork(ch.points, ch.closed, 0.4)
      : polylineToVectorNetwork(ch.points, ch.closed);

    nodes.push(
      buildVectorPathNode({
        id: `proc_contour_${i}`,
        name: `Contour L${ch.levelIndex + 1}`,
        network: net,
        strokes: [makeStroke(color, 1.6, `stroke_${i}`)],
      })
    );
  }
  return nodes;
}

// 13. voronoi (d3-delaunay)
export function generateVoronoi(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const siteCount = paramInt(params, 'sites', 28, 3, 2000);
  const relaxations = paramInt(params, 'relaxations', 1, 0, 5);
  const insetRatio = paramNumber(params, 'inset', 0.06, 0, 0.45);
  const filled = paramBool(params, 'filled', true);

  const rng = mulberry32(hashSeed(seed, 'voronoi'));
  const palette = makePalette(seed, params, 5);

  const pts: Array<[number, number]> = [];
  for (let i = 0; i < siteCount; i += 1) {
    pts.push([rng() * width, rng() * height]);
  }

  let delaunay = Delaunay.from(pts);
  let voronoi = delaunay.voronoi([0, 0, width, height]);

  for (let iter = 0; iter < relaxations; iter += 1) {
    for (let i = 0; i < pts.length; i += 1) {
      const poly = voronoi.cellPolygon(i);
      if (!poly || poly.length < 3) continue;
      let sx = 0;
      let sy = 0;
      const count = poly.length - 1; // last == first in d3-delaunay
      for (let k = 0; k < count; k += 1) {
        sx += poly[k]![0];
        sy += poly[k]![1];
      }
      if (count > 0) {
        pts[i] = [sx / count, sy / count];
      }
    }
    delaunay = Delaunay.from(pts);
    voronoi = delaunay.voronoi([0, 0, width, height]);
  }

  const nodes: SceneNode[] = [];
  for (let i = 0; i < pts.length; i += 1) {
    const poly = voronoi.cellPolygon(i);
    if (!poly || poly.length < 4) continue;
    const rawPts: Point[] = [];
    for (let k = 0; k < poly.length - 1; k += 1) {
      rawPts.push({ x: poly[k]![0], y: poly[k]![1] });
    }
    let cx = 0;
    let cy = 0;
    for (const p of rawPts) {
      cx += p.x;
      cy += p.y;
    }
    cx /= rawPts.length;
    cy /= rawPts.length;

    const cellPts =
      insetRatio > 0
        ? rawPts.map((p) => ({
            x: cx + (p.x - cx) * (1 - insetRatio),
            y: cy + (p.y - cy) * (1 - insetRatio),
          }))
        : rawPts;

    const t = clamp01(cx / Math.max(1, width) * 0.6 + cy / Math.max(1, height) * 0.4);
    const color = samplePaletteColor(palette, t);

    nodes.push(
      buildVectorPathNode({
        id: `proc_voronoi_${i}`,
        name: `Voronoi Cell ${i + 1}`,
        network: polylineToVectorNetwork(cellPts, true),
        fills: filled ? [makeSolidFill(color, `fill_${i}`, 0.88)] : [],
        strokes: [makeStroke({ r: 0.08, g: 0.1, b: 0.14, a: 0.6 }, 1.2, `stroke_${i}`)],
      })
    );
  }
  return nodes;
}

// 14. delaunay (delaunator)
export function generateDelaunay(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const pointCount = paramInt(params, 'points', 36, 4, 300);
  const includeCorners = paramBool(params, 'includeCorners', true);
  const filled = paramBool(params, 'filled', true);

  const rng = mulberry32(hashSeed(seed, 'delaunay'));
  const palette = makePalette(seed, params, 5);
  const coords: number[] = [];

  if (includeCorners) {
    coords.push(0, 0, width, 0, width, height, 0, height);
    coords.push(width * 0.5, 0, width, height * 0.5, width * 0.5, height, 0, height * 0.5);
  }

  for (let i = 0; i < pointCount; i += 1) {
    coords.push(rng() * width, rng() * height);
  }

  const delaunay = new Delaunator(coords);
  const tris = delaunay.triangles;
  const nodes: SceneNode[] = [];

  for (let tIdx = 0; tIdx < tris.length; tIdx += 3) {
    const i0 = tris[tIdx]! * 2;
    const i1 = tris[tIdx + 1]! * 2;
    const i2 = tris[tIdx + 2]! * 2;

    const p0: Point = { x: coords[i0]!, y: coords[i0 + 1]! };
    const p1: Point = { x: coords[i1]!, y: coords[i1 + 1]! };
    const p2: Point = { x: coords[i2]!, y: coords[i2 + 1]! };

    const cx = (p0.x + p1.x + p2.x) / 3;
    const cy = (p0.y + p1.y + p2.y) / 3;
    const u = clamp01(cx / Math.max(1, width));
    const v = clamp01(cy / Math.max(1, height));
    const color = samplePaletteColor(palette, u * 0.65 + v * 0.35);

    const triId = tIdx / 3;
    nodes.push(
      buildVectorPathNode({
        id: `proc_delaunay_${triId}`,
        name: `Delaunay Tri ${triId + 1}`,
        network: polylineToVectorNetwork([p0, p1, p2], true),
        fills: filled ? [makeSolidFill(color, `fill_${triId}`, 0.85)] : [],
        strokes: [makeStroke({ r: 1, g: 1, b: 1, a: 0.35 }, 1, `stroke_${triId}`)],
      })
    );
  }
  return nodes;
}

// 15. moire
export function generateMoire(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const pattern = paramString(params, 'pattern', 'rings').toLowerCase();
  const count = paramInt(params, 'count', 18, 4, 80);
  const offsetDist = paramNumber(params, 'offset', Math.min(width, height) * 0.06, 0, 200);
  const angleDeg = paramNumber(params, 'angle', 14, -90, 90);
  const strokeWeight = paramNumber(params, 'strokeWeight', 1.4, 0.3, 10);

  const palette = makePalette(seed, params, 3);
  const c1 = palette[0]!;
  const c2 = palette[1] ?? palette[0]!;
  const nodes: SceneNode[] = [];
  let idx = 0;

  if (pattern === 'lines') {
    const diag = Math.hypot(width, height);
    const step = diag / count;
    const cx = width * 0.5;
    const cy = height * 0.5;
    const rad = (angleDeg * Math.PI) / 180;

    for (let layer = 0; layer < 2; layer += 1) {
      const a = layer === 0 ? 0 : rad;
      const cosA = Math.cos(a);
      const sinA = Math.sin(a);
      const nx = -sinA;
      const ny = cosA;
      const color = layer === 0 ? c1 : c2;

      for (let i = -count; i <= count; i += 1) {
        const d = i * step * 0.55;
        const px = cx + nx * d;
        const py = cy + ny * d;
        const p0 = { x: px - cosA * diag * 0.5, y: py - sinA * diag * 0.5 };
        const p1 = { x: px + cosA * diag * 0.5, y: py + sinA * diag * 0.5 };
        nodes.push(
          buildVectorPathNode({
            id: `proc_moire_${idx}`,
            name: `Moire Line ${idx + 1}`,
            network: polylineToVectorNetwork([p0, p1], false),
            strokes: [makeStroke(color, strokeWeight, `stroke_${idx}`, 0.78)],
          })
        );
        idx += 1;
      }
    }
    return nodes;
  }

  // Concentric overlapping rings
  const cx1 = width * 0.5 - offsetDist * 0.5;
  const cy1 = height * 0.5;
  const cx2 = width * 0.5 + offsetDist * 0.5;
  const cy2 = height * 0.5 + offsetDist * 0.25;
  const maxR = Math.min(width, height) * 0.45;

  for (let layer = 0; layer < 2; layer += 1) {
    const lx = layer === 0 ? cx1 : cx2;
    const ly = layer === 0 ? cy1 : cy2;
    const color = layer === 0 ? c1 : c2;
    for (let i = 1; i <= count; i += 1) {
      const r = (maxR * i) / count;
      nodes.push(
        buildShapeNode({
          id: `proc_moire_${idx}`,
          name: `Moire Ring ${idx + 1}`,
          shapeKind: 'ELLIPSE',
          x: lx - r,
          y: ly - r,
          width: r * 2,
          height: r * 2,
          fills: [],
          strokes: [makeStroke(color, strokeWeight, `stroke_${idx}`, 0.75)],
        })
      );
      idx += 1;
    }
  }
  return nodes;
}

// 16. geometricCutout
export function generateGeometricCutout(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const layers = paramInt(params, 'layers', 5, 1, 16);
  const outerSides = paramInt(params, 'outerSides', 4, 3, 12);
  const innerSides = paramInt(params, 'innerSides', 6, 3, 16);

  const rng = mulberry32(hashSeed(seed, 'geometricCutout'));
  const palette = makePalette(seed, params, 5);
  const cx = width * 0.5;
  const cy = height * 0.5;
  const maxR = Math.min(width, height) * 0.44;
  const nodes: SceneNode[] = [];

  for (let i = 0; i < layers; i += 1) {
    const t = layers <= 1 ? 0 : i / (layers - 1);
    const outerR = maxR * (1 - t * 0.55);
    const innerR = outerR * (0.42 + rng() * 0.2);
    const rot = t * Math.PI * 0.4 + rng() * 0.25;
    const ox = (rng() - 0.5) * maxR * 0.14;
    const oy = (rng() - 0.5) * maxR * 0.14;

    const outerPts = makeRegularPolygonPoints(cx + ox, cy + oy, outerR, outerR, outerSides, rot);
    const innerPts = makeRegularPolygonPoints(
      cx - ox * 0.5,
      cy - oy * 0.5,
      innerR,
      innerR,
      innerSides,
      -rot
    ).reverse();

    const color = samplePaletteColor(palette, t);
    nodes.push(
      buildVectorPathNode({
        id: `proc_cutout_${i}`,
        name: `Cutout Layer ${i + 1}`,
        network: multiLoopToVectorNetwork([outerPts, innerPts], 'evenodd'),
        fillRule: 'evenodd',
        fills: [makeSolidFill(color, `fill_${i}`, 0.88)],
        strokes: [makeStroke({ r: 1, g: 1, b: 1, a: 0.25 }, 1, `stroke_${i}`)],
      })
    );
  }
  return nodes;
}

// 17. continuousFold
export function generateContinuousFold(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const folds = paramInt(params, 'folds', 8, 2, 32);
  const amplitude = paramNumber(params, 'amplitude', height * 0.16, 4, height * 0.4);
  const ribbonHeight = paramNumber(params, 'ribbonHeight', height * 0.42, 20, height * 0.85);

  const noise = createSeededNoise2D(hashSeed(seed, 'continuousFold'));
  const palette = makePalette(seed, params, 5);
  const marginX = width * 0.08;
  const spanX = width - marginX * 2;
  const stepX = spanX / folds;
  const centerY = height * 0.5;

  const topPts: Point[] = [];
  const botPts: Point[] = [];
  for (let i = 0; i <= folds; i += 1) {
    const t = i / folds;
    const x = marginX + i * stepX;
    const wave = (i % 2 === 0 ? -1 : 1) * amplitude * (0.65 + 0.35 * noise(t * 2, 0.5));
    const shear = (i % 2 === 0 ? -1 : 1) * stepX * 0.12;
    topPts.push({ x: x + shear, y: centerY - ribbonHeight * 0.5 + wave });
    botPts.push({ x: x - shear, y: centerY + ribbonHeight * 0.5 + wave });
  }

  const nodes: SceneNode[] = [];
  for (let i = 0; i < folds; i += 1) {
    const t = folds <= 1 ? 0.5 : i / (folds - 1);
    const baseColor = samplePaletteColor(palette, t);
    const shade = i % 2 === 0 ? 1.0 : 0.72;
    const shaded: ColorRGBA = {
      r: clamp01(baseColor.r * shade),
      g: clamp01(baseColor.g * shade),
      b: clamp01(baseColor.b * shade),
      a: baseColor.a,
    };
    const quad = [topPts[i]!, topPts[i + 1]!, botPts[i + 1]!, botPts[i]!];
    nodes.push(
      buildVectorPathNode({
        id: `proc_fold_${i}`,
        name: `Fold Facet ${i + 1}`,
        network: polylineToVectorNetwork(quad, true),
        fills: [makeSolidFill(shaded, `fill_${i}`)],
        strokes: [makeStroke({ r: 1, g: 1, b: 1, a: 0.18 }, 0.8, `stroke_${i}`)],
      })
    );
  }
  return nodes;
}

// 18. accordionFold
export function generateAccordionFold(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const pleats = paramInt(params, 'pleats', 12, 2, 48);
  const depth = paramNumber(params, 'depth', width * 0.04, 2, width * 0.25);
  const tilt = paramNumber(params, 'tilt', height * 0.08, 0, height * 0.35);

  const palette = makePalette(seed, params, 5);
  const marginX = width * 0.1;
  const marginY = height * 0.12;
  const spanX = width - marginX * 2;
  const pleatW = spanX / pleats;
  const topY = marginY;
  const botY = height - marginY;

  const nodes: SceneNode[] = [];
  for (let i = 0; i < pleats; i += 1) {
    const t = pleats <= 1 ? 0.5 : i / (pleats - 1);
    const x0 = marginX + i * pleatW;
    const x1 = x0 + pleatW;
    const isEven = i % 2 === 0;
    const yOff0 = isEven ? 0 : tilt;
    const yOff1 = isEven ? tilt : 0;
    const xShift0 = isEven ? 0 : depth * 0.25;
    const xShift1 = isEven ? depth * 0.25 : 0;

    const quad: Point[] = [
      { x: x0 + xShift0, y: topY + yOff0 },
      { x: x1 + xShift1, y: topY + yOff1 },
      { x: x1 - xShift1, y: botY - yOff1 },
      { x: x0 - xShift0, y: botY - yOff0 },
    ];
    const base = samplePaletteColor(palette, t);
    const factor = isEven ? 1.0 : 0.65;
    const color: ColorRGBA = {
      r: clamp01(base.r * factor),
      g: clamp01(base.g * factor),
      b: clamp01(base.b * factor),
      a: base.a,
    };

    nodes.push(
      buildVectorPathNode({
        id: `proc_accordion_${i}`,
        name: `Accordion Pleat ${i + 1}`,
        network: polylineToVectorNetwork(quad, true),
        fills: [makeSolidFill(color, `fill_${i}`)],
        strokes: [makeStroke({ r: 0, g: 0, b: 0, a: 0.2 }, 0.8, `stroke_${i}`)],
      })
    );
  }
  return nodes;
}

// 19. shapeBlend
export function generateShapeBlend(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const steps = paramInt(params, 'steps', 12, 2, 64);
  const startShape = paramString(params, 'startShape', 'circle');
  const endShape = paramString(params, 'endShape', 'star');
  const samples = paramInt(params, 'samples', 60, 16, 160);

  const palette = makePalette(seed, params, 5);
  const cx = width * 0.5;
  const cy = height * 0.5;
  const rStart = Math.min(width, height) * 0.14;
  const rEnd = Math.min(width, height) * 0.44;
  const ptsA = sampleShapeContour(startShape, cx, cy, rStart, rStart, samples, 0);
  const ptsB = sampleShapeContour(endShape, cx, cy, rEnd, rEnd, samples, Math.PI / 6);

  const nodes: SceneNode[] = [];
  for (let i = steps - 1; i >= 0; i -= 1) {
    const t = steps <= 1 ? 0.5 : i / (steps - 1);
    const blended: Point[] = [];
    for (let k = 0; k < samples; k += 1) {
      const a = ptsA[k]!;
      const b = ptsB[k]!;
      blended.push({
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
      });
    }
    const color = samplePaletteColor(palette, t);
    nodes.push(
      buildVectorPathNode({
        id: `proc_shapeblend_${i}`,
        name: `Shape Blend ${i + 1}`,
        network: catmullRomToVectorNetwork(blended, true, 0.4),
        fills: [makeSolidFill(color, `fill_${i}`, 0.24)],
        strokes: [makeStroke(color, 1.8, `stroke_${i}`, 0.9)],
      })
    );
  }
  return nodes;
}

// 20. pathInterpolation
export function generatePathInterpolation(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const steps = paramInt(params, 'steps', 18, 2, 80);
  const samples = paramInt(params, 'samples', 48, 12, 160);
  const waveA = paramNumber(params, 'waveA', 1.5, 0.2, 6);
  const waveB = paramNumber(params, 'waveB', 3.5, 0.2, 8);

  const rng = mulberry32(hashSeed(seed, 'pathInterpolation'));
  const palette = makePalette(seed, params, 5);
  const marginX = width * 0.08;
  const spanX = width - marginX * 2;
  const topY = height * 0.18;
  const botY = height * 0.82;
  const phaseA = rng() * Math.PI * 2;
  const phaseB = rng() * Math.PI * 2;

  const pathA: Point[] = [];
  const pathB: Point[] = [];
  for (let i = 0; i < samples; i += 1) {
    const u = i / (samples - 1);
    const x = marginX + u * spanX;
    pathA.push({
      x,
      y: topY + Math.sin(u * Math.PI * 2 * waveA + phaseA) * height * 0.1,
    });
    pathB.push({
      x,
      y: botY + Math.cos(u * Math.PI * 2 * waveB + phaseB) * height * 0.12,
    });
  }

  const nodes: SceneNode[] = [];
  for (let s = 0; s < steps; s += 1) {
    const t = steps <= 1 ? 0.5 : s / (steps - 1);
    const pts: Point[] = [];
    for (let i = 0; i < samples; i += 1) {
      const a = pathA[i]!;
      const b = pathB[i]!;
      pts.push({
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
      });
    }
    const color = samplePaletteColor(palette, t);
    nodes.push(
      buildVectorPathNode({
        id: `proc_pathinterp_${s}`,
        name: `Path Step ${s + 1}`,
        network: catmullRomToVectorNetwork(pts, false, 0.5),
        strokes: [makeStroke(color, 1.8, `stroke_${s}`, 0.9)],
      })
    );
  }
  return nodes;
}

// 21. shapeMorph
export function generateShapeMorph(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const frames = paramInt(params, 'frames', 8, 2, 32);
  const organicNoise = paramNumber(params, 'organicNoise', 0.35, 0, 1);
  const lobes = paramInt(params, 'lobes', 5, 2, 12);

  const noise = createSeededNoise2D(hashSeed(seed, 'shapeMorph'));
  const palette = makePalette(seed, params, 5);
  const samples = 64;
  const radius = Math.min(width, height) * 0.18;
  const startX = width * 0.22;
  const endX = width * 0.78;
  const cy = height * 0.5;

  const nodes: SceneNode[] = [];
  for (let f = 0; f < frames; f += 1) {
    const t = frames <= 1 ? 0.5 : f / (frames - 1);
    const cx = startX + (endX - startX) * t;
    const pts: Point[] = [];
    for (let i = 0; i < samples; i += 1) {
      const theta = (Math.PI * 2 * i) / samples;
      const harmonic = 1 + 0.28 * t * Math.cos(lobes * theta + t * Math.PI);
      const n = 1 + organicNoise * noise(Math.cos(theta) * 1.5 + t * 2, Math.sin(theta) * 1.5);
      const r = radius * harmonic * n;
      pts.push({ x: cx + r * Math.cos(theta), y: cy + r * Math.sin(theta) });
    }
    const color = samplePaletteColor(palette, t);
    nodes.push(
      buildVectorPathNode({
        id: `proc_morph_${f}`,
        name: `Morph Frame ${f + 1}`,
        network: catmullRomToVectorNetwork(pts, true, 0.5),
        fills: [makeSolidFill(color, `fill_${f}`, 0.35)],
        strokes: [makeStroke(color, 1.8, `stroke_${f}`)],
      })
    );
  }
  return nodes;
}

// 22. imageLumaGrid (supports optional RgbaSampleSource + procedural fallback grid)
export function generateImageLumaGrid(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params, imageSampler } = ctx;
  const cols = paramInt(params, 'cols', 18, 2, 64);
  const rows = paramInt(params, 'rows', 18, 2, 64);
  const shapeKind = resolveShapeKind(paramString(params, 'shapeKind', 'ELLIPSE'));
  const invert = paramBool(params, 'invert', false);
  const minRatio = paramNumber(params, 'minRatio', 0.12, 0.02, 0.9);
  const maxRatio = paramNumber(params, 'maxRatio', 0.92, 0.1, 1.2);
  const monochrome = paramBool(params, 'monochrome', false);

  const fallbackNoise = createSeededNoise2D(hashSeed(seed, 'imageLumaGrid'));
  const cellW = width / cols;
  const cellH = height / rows;
  const nodes: SceneNode[] = [];
  let idx = 0;

  for (let r = 0; r < rows; r += 1) {
    const v = (r + 0.5) / rows;
    for (let c = 0; c < cols; c += 1) {
      const u = (c + 0.5) / cols;
      const rgba = sampleRgbaSource(imageSampler, u, v, fallbackNoise);
      const rawLuma = colorLuminance(rgba);
      const luma = invert ? 1 - rawLuma : rawLuma;
      const scale = minRatio + (maxRatio - minRatio) * luma;
      const w = Math.max(1.5, cellW * scale);
      const h = Math.max(1.5, cellH * scale);
      const cx = (c + 0.5) * cellW;
      const cy = (r + 0.5) * cellH;
      const fillColor: ColorRGBA = monochrome
        ? { r: rawLuma, g: rawLuma, b: rawLuma, a: rgba.a }
        : rgba;

      nodes.push(
        buildShapeNode({
          id: `proc_luma_${idx}`,
          name: `Luma Cell (${c},${r})`,
          shapeKind,
          x: cx - w * 0.5,
          y: cy - h * 0.5,
          width: w,
          height: h,
          fills: [makeSolidFill(fillColor, `fill_${idx}`)],
        })
      );
      idx += 1;
    }
  }
  return nodes;
}

// 23. imageColorDistribution
export function generateImageColorDistribution(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params, imageSampler } = ctx;
  const count = paramInt(params, 'count', 140, 8, 600);
  const minSize = paramNumber(params, 'minSize', 6, 2, 100);
  const maxSize = paramNumber(params, 'maxSize', 28, 4, 200);
  const shapeKind = resolveShapeKind(paramString(params, 'shapeKind', 'ELLIPSE'));

  const rng = mulberry32(hashSeed(seed, 'imageColorDistribution'));
  const fallbackNoise = createSeededNoise2D(hashSeed(seed, 'imageColorNoise'));
  const nodes: SceneNode[] = [];

  for (let i = 0; i < count; i += 1) {
    const u = rng();
    const v = rng();
    const rgba = sampleRgbaSource(imageSampler, u, v, fallbackNoise);
    const luma = colorLuminance(rgba);
    const maxCh = Math.max(rgba.r, rgba.g, rgba.b);
    const minCh = Math.min(rgba.r, rgba.g, rgba.b);
    const sat = maxCh > 1e-6 ? (maxCh - minCh) / maxCh : 0;
    const size = minSize + (maxSize - minSize) * (0.4 * luma + 0.6 * sat);
    const px = u * (width - size);
    const py = v * (height - size);

    nodes.push(
      buildShapeNode({
        id: `proc_imgcol_${i}`,
        name: `Color Sample ${i + 1}`,
        shapeKind,
        x: px,
        y: py,
        width: size,
        height: size,
        rotationRad: rng() * Math.PI * 2,
        fills: [makeSolidFill(rgba, `fill_${i}`, 0.85)],
      })
    );
  }
  return nodes;
}

// 24. concentricRings
export function generateConcentricRings(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const rings = paramInt(params, 'rings', 12, 2, 60);
  const minWeight = paramNumber(params, 'minWeight', 1.5, 0.5, 20);
  const maxWeight = paramNumber(params, 'maxWeight', 8, 1, 40);
  const dashed = paramBool(params, 'dashed', false);
  const offsetAmp = paramNumber(params, 'centerDrift', 0, 0, 1);

  const rng = mulberry32(hashSeed(seed, 'concentricRings'));
  const palette = makePalette(seed, params, 5);
  const cx = width * 0.5;
  const cy = height * 0.5;
  const maxR = Math.min(width, height) * 0.45;
  const minR = maxR * 0.08;
  const nodes: SceneNode[] = [];

  for (let i = 0; i < rings; i += 1) {
    const t = rings <= 1 ? 0.5 : i / (rings - 1);
    const r = minR + (maxR - minR) * t;
    const weight = minWeight + (maxWeight - minWeight) * (1 - t * 0.6);
    const drift = offsetAmp * maxR * 0.12;
    const dx = (rng() - 0.5) * drift;
    const dy = (rng() - 0.5) * drift;
    const color = samplePaletteColor(palette, t);
    const dashPattern = dashed ? [Math.max(4, r * 0.18), Math.max(3, r * 0.09)] : [];

    nodes.push(
      buildShapeNode({
        id: `proc_ring_${i}`,
        name: `Concentric Ring ${i + 1}`,
        shapeKind: 'ELLIPSE',
        x: cx + dx - r,
        y: cy + dy - r,
        width: r * 2,
        height: r * 2,
        fills: [],
        strokes: [makeStroke(color, weight, `stroke_${i}`, 0.9, dashPattern)],
      })
    );
  }
  return nodes;
}

// 25. phyllotaxis
export function generatePhyllotaxis(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const count = paramInt(params, 'count', 140, 10, 800);
  const angleDeg = paramNumber(params, 'divergenceAngle', 137.507764, 90, 180);
  const minSize = paramNumber(params, 'minSize', 4, 1, 50);
  const maxSize = paramNumber(params, 'maxSize', 18, 2, 100);
  const shapeKind = resolveShapeKind(paramString(params, 'shapeKind', 'ELLIPSE'));

  const palette = makePalette(seed, params, 5);
  const cx = width * 0.5;
  const cy = height * 0.5;
  const maxR = Math.min(width, height) * 0.44;
  const angleRad = (angleDeg * Math.PI) / 180;
  const cScale = maxR / Math.sqrt(Math.max(1, count));
  const nodes: SceneNode[] = [];

  for (let i = 0; i < count; i += 1) {
    const t = count <= 1 ? 0 : i / (count - 1);
    const r = cScale * Math.sqrt(i + 0.5);
    const theta = i * angleRad;
    const size = minSize + (maxSize - minSize) * t;
    const px = cx + r * Math.cos(theta) - size * 0.5;
    const py = cy + r * Math.sin(theta) - size * 0.5;
    const color = samplePaletteColor(palette, t);

    nodes.push(
      buildShapeNode({
        id: `proc_phyllo_${i}`,
        name: `Phyllotaxis Seed ${i + 1}`,
        shapeKind,
        x: px,
        y: py,
        width: size,
        height: size,
        rotationRad: theta,
        fills: [makeSolidFill(color, `fill_${i}`, 0.92)],
      })
    );
  }
  return nodes;
}

export const GEOMETRY_GENERATORS: Record<GeometryGeneratorType, GeometryGeneratorFn> = {
  linearArray: generateLinearArray,
  gridArray: generateGridArray,
  radialArray: generateRadialArray,
  polarArray: generatePolarArray,
  symmetryMirror: generateSymmetryMirror,
  recursiveFractal: generateRecursiveFractal,
  spiral: generateSpiral,
  lissajous: generateLissajous,
  superellipse: generateSuperellipse,
  parametricCurve: generateParametricCurve,
  waveform: generateWaveform,
  contourLines: generateContourLines,
  voronoi: generateVoronoi,
  delaunay: generateDelaunay,
  moire: generateMoire,
  geometricCutout: generateGeometricCutout,
  continuousFold: generateContinuousFold,
  accordionFold: generateAccordionFold,
  shapeBlend: generateShapeBlend,
  pathInterpolation: generatePathInterpolation,
  shapeMorph: generateShapeMorph,
  imageLumaGrid: generateImageLumaGrid,
  imageColorDistribution: generateImageColorDistribution,
  concentricRings: generateConcentricRings,
  phyllotaxis: generatePhyllotaxis,
};
