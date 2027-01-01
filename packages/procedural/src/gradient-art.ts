import type {
  BlendMode,
  ColorRGBA,
  FreeformControlPoint,
  GradientGeneratorType,
  GradientStop,
  MeshGridVertex,
  Paint,
  Point,
  SceneNode,
} from '@vector/core-doc';
import { clamp01, interpolateColors, oklchToRgba, rgbaToOklch } from '@vector/effects';
import Delaunator from 'delaunator';
import { extractMarchingSquaresContours } from './geometry-generators.js';
import { createSeededNoise2D, fbm2D, hashSeed, mulberry32 } from './prng.js';
import type { ProceduralEvalContext } from './types.js';
import {
  buildShapeNode,
  buildVectorPathNode,
  catmullRomToVectorNetwork,
  makeLinearGradientFill,
  makePalette,
  makeRadialGradientFill,
  makeSolidFill,
  makeStroke,
  paramInt,
  paramNumber,
  polylineToVectorNetwork,
  samplePaletteColor,
} from './vector-helpers.js';

export type GradientGeneratorFn = (ctx: ProceduralEvalContext) => SceneNode[];

function makeFreeformPaint(
  id: string,
  mode: 'MESH' | 'FREEFORM' | 'RIBBON' | 'ALONG_PATH',
  points: FreeformControlPoint[],
  meshGrid?: { cols: number; rows: number; vertices: MeshGridVertex[] },
  opacity = 1,
  blendMode: BlendMode = 'NORMAL'
): Paint {
  return {
    id,
    type: 'GRADIENT_FREEFORM',
    visible: true,
    opacity: clamp01(opacity),
    blendMode,
    mode,
    points,
    ...(meshGrid ? { meshGrid } : {}),
  };
}

function makeRibbonStripPolygon(
  centerline: readonly Point[],
  halfWidths: readonly number[]
): Point[] {
  const n = centerline.length;
  if (n < 2) return [];
  const left: Point[] = [];
  const right: Point[] = [];

  for (let i = 0; i < n; i += 1) {
    const prev = centerline[Math.max(0, i - 1)]!;
    const next = centerline[Math.min(n - 1, i + 1)]!;
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    const hw = halfWidths[i] ?? halfWidths[halfWidths.length - 1] ?? 12;
    const p = centerline[i]!;
    left.push({ x: p.x + nx * hw, y: p.y + ny * hw });
    right.push({ x: p.x - nx * hw, y: p.y - ny * hw });
  }

  return [...left, ...right.reverse()];
}

// 1. multiPointMesh
export function generateMultiPointMesh(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const cols = paramInt(params, 'cols', 4, 2, 10);
  const rows = paramInt(params, 'rows', 4, 2, 10);
  const warpAmount = paramNumber(params, 'warp', 0.25, 0, 0.8);

  const rng = mulberry32(hashSeed(seed, 'multiPointMesh'));
  const noise = createSeededNoise2D(hashSeed(seed, 'meshNoise'));
  const palette = makePalette(seed, params, 5);

  const vertices: MeshGridVertex[] = [];
  const points: FreeformControlPoint[] = [];

  for (let r = 0; r <= rows; r += 1) {
    for (let c = 0; c <= cols; c += 1) {
      const baseU = c / cols;
      const baseV = r / rows;
      const isEdge = c === 0 || c === cols || r === 0 || r === rows;
      const jx = isEdge ? 0 : (rng() - 0.5) * (warpAmount / cols);
      const jy = isEdge ? 0 : (rng() - 0.5) * (warpAmount / rows);
      const x = clamp01(baseU + jx);
      const y = clamp01(baseV + jy);
      const t = clamp01(0.5 + 0.5 * noise(baseU * 2.2, baseV * 2.2));
      const color = samplePaletteColor(palette, t);
      vertices.push({ x, y, color });
      points.push({
        id: `mp_${r}_${c}`,
        x,
        y,
        color,
        radius: 0.65,
        strength: 1,
      });
    }
  }

  return [
    buildShapeNode({
      id: 'proc_mesh_0',
      name: 'Multi-Point Mesh',
      shapeKind: 'RECTANGLE',
      x: 0,
      y: 0,
      width,
      height,
      cornerRadii: [16, 16, 16, 16],
      fills: [
        makeFreeformPaint('mesh_fill_0', 'MESH', points, {
          cols,
          rows,
          vertices,
        }),
      ],
    }),
  ];
}

// 2. freeformBlob
export function generateFreeformBlob(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const blobCount = paramInt(params, 'blobs', 4, 1, 12);
  const lobes = paramInt(params, 'lobes', 6, 3, 14);
  const irregularity = paramNumber(params, 'irregularity', 0.35, 0.05, 0.8);

  const rng = mulberry32(hashSeed(seed, 'freeformBlob'));
  const noise = createSeededNoise2D(hashSeed(seed, 'blobNoise'));
  const palette = makePalette(seed, params, 5);
  const nodes: SceneNode[] = [];

  for (let b = 0; b < blobCount; b += 1) {
    const bt = blobCount <= 1 ? 0.5 : b / (blobCount - 1);
    const cx = width * (0.25 + rng() * 0.5);
    const cy = height * (0.25 + rng() * 0.5);
    const baseR = Math.min(width, height) * (0.24 + rng() * 0.16);
    const samples = Math.max(16, lobes * 4);
    const pts: Point[] = [];

    for (let i = 0; i < samples; i += 1) {
      const theta = (Math.PI * 2 * i) / samples;
      const n = noise(Math.cos(theta) * 1.4 + b * 3.1, Math.sin(theta) * 1.4);
      const r = baseR * (1 + irregularity * n);
      pts.push({ x: cx + r * Math.cos(theta), y: cy + r * Math.sin(theta) });
    }

    const c1 = samplePaletteColor(palette, bt);
    const c2 = samplePaletteColor(palette, (bt + 0.35) % 1);
    const c3 = samplePaletteColor(palette, (bt + 0.7) % 1);

    const ffPts: FreeformControlPoint[] = [
      { id: `fb_${b}_0`, x: 0.25, y: 0.25, color: c1, radius: 0.7, strength: 1.1 },
      { id: `fb_${b}_1`, x: 0.78, y: 0.35, color: c2, radius: 0.7, strength: 1.0 },
      { id: `fb_${b}_2`, x: 0.45, y: 0.8, color: c3, radius: 0.75, strength: 1.0 },
    ];

    nodes.push(
      buildVectorPathNode({
        id: `proc_blob_${b}`,
        name: `Freeform Blob ${b + 1}`,
        network: catmullRomToVectorNetwork(pts, true, 0.55),
        fills: [makeFreeformPaint(`fill_blob_${b}`, 'FREEFORM', ffPts, undefined, 0.86)],
        blendMode: b === 0 ? 'NORMAL' : 'SCREEN',
      })
    );
  }
  return nodes;
}

// 3. fluidDomain
export function generateFluidDomain(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const streams = paramInt(params, 'streams', 10, 3, 28);
  const warpStrength = paramNumber(params, 'warpStrength', 1.6, 0.2, 4);
  const steps = paramInt(params, 'steps', 36, 12, 80);

  const noise = createSeededNoise2D(hashSeed(seed, 'fluidDomain'));
  const palette = makePalette(seed, params, 5);

  const bgPoints: FreeformControlPoint[] = palette.map((color, idx) => {
    const angle = (Math.PI * 2 * idx) / palette.length;
    return {
      id: `fd_bg_${idx}`,
      x: clamp01(0.5 + 0.36 * Math.cos(angle)),
      y: clamp01(0.5 + 0.36 * Math.sin(angle)),
      color,
      radius: 0.75,
      strength: 1,
    };
  });

  const nodes: SceneNode[] = [
    buildShapeNode({
      id: 'proc_fluid_bg',
      name: 'Fluid Domain Base',
      shapeKind: 'RECTANGLE',
      x: 0,
      y: 0,
      width,
      height,
      fills: [makeFreeformPaint('fluid_bg_fill', 'FREEFORM', bgPoints, undefined, 0.95)],
    }),
  ];

  for (let s = 0; s < streams; s += 1) {
    const st = streams <= 1 ? 0.5 : s / (streams - 1);
    const centerPts: Point[] = [];
    const widths: number[] = [];
    const baseY = height * (0.1 + 0.8 * st);

    for (let i = 0; i <= steps; i += 1) {
      const u = i / steps;
      const v = st;
      // Domain warping: fbm(p + fbm(p))
      const qx = fbm2D(noise, u * 2.1, v * 2.1, { octaves: 3 });
      const qy = fbm2D(noise, u * 2.1 + 5.2, v * 2.1 + 1.3, { octaves: 3 });
      const wx = fbm2D(noise, u * 2 + qx * warpStrength, v * 2 + qy * warpStrength, {
        octaves: 3,
      });
      const wy = fbm2D(
        noise,
        u * 2 + qx * warpStrength + 4.1,
        v * 2 + qy * warpStrength + 8.3,
        { octaves: 3 }
      );
      centerPts.push({
        x: u * width + wx * width * 0.08,
        y: baseY + wy * height * 0.22,
      });
      widths.push((height / streams) * (0.28 + 0.22 * Math.sin(u * Math.PI)));
    }

    const poly = makeRibbonStripPolygon(centerPts, widths);
    const cStart = samplePaletteColor(palette, st);
    const cEnd = samplePaletteColor(palette, (st + 0.4) % 1);
    const stops: GradientStop[] = [
      { position: 0, color: cStart },
      { position: 1, color: cEnd },
    ];

    nodes.push(
      buildVectorPathNode({
        id: `proc_fluid_stream_${s}`,
        name: `Fluid Stream ${s + 1}`,
        network: catmullRomToVectorNetwork(poly, true, 0.45),
        fills: [
          makeLinearGradientFill(
            stops,
            { x: 0, y: 0.2 },
            { x: 1, y: 0.8 },
            `fluid_grad_${s}`,
            0.62,
            s % 2 === 0 ? 'SCREEN' : 'OVERLAY'
          ),
        ],
      })
    );
  }
  return nodes;
}

// 4. ribbonBand
export function generateRibbonBand(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const bands = paramInt(params, 'bands', 5, 1, 16);
  const ribbonWidth = paramNumber(params, 'ribbonWidth', height * 0.14, 8, height * 0.5);
  const waves = paramNumber(params, 'waves', 1.6, 0.5, 5);

  const rng = mulberry32(hashSeed(seed, 'ribbonBand'));
  const palette = makePalette(seed, params, 5);
  const nodes: SceneNode[] = [];

  for (let b = 0; b < bands; b += 1) {
    const bt = bands <= 1 ? 0.5 : b / (bands - 1);
    const phase = rng() * Math.PI * 2;
    const baseY = height * (0.18 + 0.64 * bt);
    const amp = height * (0.1 + rng() * 0.12);
    const samples = 40;
    const centerPts: Point[] = [];
    const widths: number[] = [];

    for (let i = 0; i <= samples; i += 1) {
      const u = i / samples;
      centerPts.push({
        x: width * (-0.05 + 1.1 * u),
        y: baseY + Math.sin(u * Math.PI * 2 * waves + phase) * amp,
      });
      widths.push(ribbonWidth * (0.45 + 0.55 * Math.sin(u * Math.PI)));
    }

    const poly = makeRibbonStripPolygon(centerPts, widths);
    const c0 = samplePaletteColor(palette, bt);
    const c1 = samplePaletteColor(palette, (bt + 0.3) % 1);
    const c2 = samplePaletteColor(palette, (bt + 0.6) % 1);
    const ribbonPoints: FreeformControlPoint[] = [
      { id: `rb_${b}_0`, x: 0.08, y: 0.3, color: c0, radius: 0.5, strength: 1 },
      { id: `rb_${b}_1`, x: 0.5, y: 0.5, color: c1, radius: 0.5, strength: 1 },
      { id: `rb_${b}_2`, x: 0.92, y: 0.7, color: c2, radius: 0.5, strength: 1 },
    ];

    nodes.push(
      buildVectorPathNode({
        id: `proc_ribbon_${b}`,
        name: `Ribbon Band ${b + 1}`,
        network: catmullRomToVectorNetwork(poly, true, 0.5),
        fills: [
          makeFreeformPaint(
            `fill_ribbon_${b}`,
            'RIBBON',
            ribbonPoints,
            undefined,
            0.88,
            b === 0 ? 'NORMAL' : 'SOFT_LIGHT'
          ),
        ],
      })
    );
  }
  return nodes;
}

// 5. pathAlongGradient
export function generatePathAlongGradient(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const controlCount = paramInt(params, 'controlPoints', 6, 3, 14);
  const strokeWidth = paramNumber(params, 'strokeWidth', Math.min(width, height) * 0.14, 8, 200);

  const rng = mulberry32(hashSeed(seed, 'pathAlongGradient'));
  const palette = makePalette(seed, params, 5);
  const spine: Point[] = [];
  const margin = Math.min(width, height) * 0.14;

  for (let i = 0; i < controlCount; i += 1) {
    const t = controlCount <= 1 ? 0.5 : i / (controlCount - 1);
    spine.push({
      x: margin + t * (width - margin * 2),
      y: height * (0.2 + 0.6 * (0.5 + 0.45 * Math.sin(t * Math.PI * 2 + rng() * 1.2))),
    });
  }

  // Subdivide spine smoothly to compute ribbon polygon
  const dense: Point[] = [];
  const widths: number[] = [];
  const steps = 48;
  for (let i = 0; i <= steps; i += 1) {
    const u = i / steps;
    const f = u * (spine.length - 1);
    const idx = Math.min(spine.length - 2, Math.floor(f));
    const lt = f - idx;
    const p0 = spine[idx]!;
    const p1 = spine[idx + 1]!;
    dense.push({ x: p0.x + (p1.x - p0.x) * lt, y: p0.y + (p1.y - p0.y) * lt });
    widths.push(strokeWidth * (0.35 + 0.65 * Math.sin(u * Math.PI)));
  }

  const ffPoints: FreeformControlPoint[] = spine.map((pt, idx) => ({
    id: `pag_${idx}`,
    x: clamp01(pt.x / Math.max(1, width)),
    y: clamp01(pt.y / Math.max(1, height)),
    color: samplePaletteColor(palette, idx / Math.max(1, spine.length - 1)),
    radius: 0.45,
    strength: 1,
  }));

  const poly = makeRibbonStripPolygon(dense, widths);
  const ribbonNode = buildVectorPathNode({
    id: 'proc_pathalong_ribbon',
    name: 'Along-Path Gradient Ribbon',
    network: catmullRomToVectorNetwork(poly, true, 0.5),
    fills: [makeFreeformPaint('fill_pathalong', 'ALONG_PATH', ffPoints, undefined, 0.95)],
  });

  const guideStroke = buildVectorPathNode({
    id: 'proc_pathalong_spine',
    name: 'Along-Path Guide Spine',
    network: catmullRomToVectorNetwork(spine, false, 0.5),
    strokes: [makeStroke({ r: 1, g: 1, b: 1, a: 0.55 }, 2, 'stroke_pathalong')],
  });

  return [ribbonNode, guideStroke];
}

// 6. multiLayerBlend
export function generateMultiLayerBlend(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const layers = paramInt(params, 'layers', 6, 2, 16);

  const rng = mulberry32(hashSeed(seed, 'multiLayerBlend'));
  const palette = makePalette(seed, params, 6);
  const modes: BlendMode[] = ['SCREEN', 'OVERLAY', 'SOFT_LIGHT', 'MULTIPLY', 'COLOR_DODGE'];
  const nodes: SceneNode[] = [];

  // Base gradient frame
  nodes.push(
    buildShapeNode({
      id: 'proc_mlb_base',
      name: 'Multi-Layer Base',
      shapeKind: 'RECTANGLE',
      x: 0,
      y: 0,
      width,
      height,
      fills: [
        makeLinearGradientFill(
          [
            { position: 0, color: palette[0]! },
            { position: 1, color: palette[palette.length - 1]! },
          ],
          { x: 0, y: 0 },
          { x: 1, y: 1 },
          'mlb_base_fill'
        ),
      ],
    })
  );

  for (let i = 0; i < layers; i += 1) {
    const t = i / Math.max(1, layers - 1);
    const w = width * (0.42 + rng() * 0.45);
    const h = height * (0.42 + rng() * 0.45);
    const x = rng() * (width - w * 0.5) - w * 0.25;
    const y = rng() * (height - h * 0.5) - h * 0.25;
    const cA = samplePaletteColor(palette, t);
    const cB = { ...samplePaletteColor(palette, (t + 0.5) % 1), a: 0 };

    nodes.push(
      buildShapeNode({
        id: `proc_mlb_${i + 1}`,
        name: `Blend Layer ${i + 1}`,
        shapeKind: i % 3 === 0 ? 'ELLIPSE' : i % 3 === 1 ? 'POLYGON' : 'RECTANGLE',
        pointCount: 6,
        x,
        y,
        width: w,
        height: h,
        rotationRad: rng() * Math.PI,
        blendMode: modes[i % modes.length]!,
        opacity: 0.72,
        fills: [
          makeRadialGradientFill(
            [
              { position: 0, color: cA },
              { position: 1, color: cB },
            ],
            { x: 0.5, y: 0.5 },
            { x: 1, y: 0.5 },
            { x: 0.5, y: 1 },
            `mlb_fill_${i + 1}`
          ),
        ],
      })
    );
  }
  return nodes;
}

// 7. facetedGradient (delaunator colored triangles)
export function generateFacetedGradient(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const cols = paramInt(params, 'cols', 8, 2, 28);
  const rows = paramInt(params, 'rows', 8, 2, 28);
  const jitter = paramNumber(params, 'jitter', 0.45, 0, 0.9);

  const rng = mulberry32(hashSeed(seed, 'facetedGradient'));
  const noise = createSeededNoise2D(hashSeed(seed, 'facetedNoise'));
  const palette = makePalette(seed, params, 5);
  const coords: number[] = [];

  for (let r = 0; r <= rows; r += 1) {
    for (let c = 0; c <= cols; c += 1) {
      const bx = (c / cols) * width;
      const by = (r / rows) * height;
      const isBorder = c === 0 || c === cols || r === 0 || r === rows;
      const jx = isBorder ? 0 : ((rng() - 0.5) * jitter * width) / cols;
      const jy = isBorder ? 0 : ((rng() - 0.5) * jitter * height) / rows;
      coords.push(
        Math.max(0, Math.min(width, bx + jx)),
        Math.max(0, Math.min(height, by + jy))
      );
    }
  }

  const delaunay = new Delaunator(coords);
  const tris = delaunay.triangles;
  const nodes: SceneNode[] = [];

  for (let i = 0; i < tris.length; i += 3) {
    const i0 = tris[i]! * 2;
    const i1 = tris[i + 1]! * 2;
    const i2 = tris[i + 2]! * 2;
    const p0: Point = { x: coords[i0]!, y: coords[i0 + 1]! };
    const p1: Point = { x: coords[i1]!, y: coords[i1 + 1]! };
    const p2: Point = { x: coords[i2]!, y: coords[i2 + 1]! };

    const cx = (p0.x + p1.x + p2.x) / 3;
    const cy = (p0.y + p1.y + p2.y) / 3;
    const u = clamp01(cx / Math.max(1, width));
    const v = clamp01(cy / Math.max(1, height));
    const n = 0.5 + 0.5 * noise(u * 2.4, v * 2.4);
    const t0 = clamp01(u * 0.55 + v * 0.35 + n * 0.15);
    const t1 = clamp01(t0 + 0.12);
    const cA = samplePaletteColor(palette, t0);
    const cB = samplePaletteColor(palette, t1);

    const triIdx = i / 3;
    nodes.push(
      buildVectorPathNode({
        id: `proc_facet_${triIdx}`,
        name: `Facet ${triIdx + 1}`,
        network: polylineToVectorNetwork([p0, p1, p2], true),
        fills: [
          makeLinearGradientFill(
            [
              { position: 0, color: cA },
              { position: 1, color: cB },
            ],
            { x: 0, y: 0 },
            { x: 1, y: 1 },
            `facet_fill_${triIdx}`
          ),
        ],
        strokes: [makeStroke(cA, 0.5, `facet_edge_${triIdx}`, 0.7)],
      })
    );
  }
  return nodes;
}

// 8. warpedGradient
export function generateWarpedGradient(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const strips = paramInt(params, 'strips', 14, 3, 40);
  const cols = paramInt(params, 'segments', 24, 8, 64);
  const warpAmp = paramNumber(params, 'warpAmp', height * 0.12, 0, height * 0.35);

  const noise = createSeededNoise2D(hashSeed(seed, 'warpedGradient'));
  const palette = makePalette(seed, params, 5);
  const nodes: SceneNode[] = [];
  const stripH = height / strips;

  for (let s = 0; s < strips; s += 1) {
    const st = s / Math.max(1, strips);
    const stNext = (s + 1) / Math.max(1, strips);
    const topPts: Point[] = [];
    const botPts: Point[] = [];

    for (let c = 0; c <= cols; c += 1) {
      const u = c / cols;
      const x = u * width;
      const dyTop = noise(u * 2.5, st * 2.5) * warpAmp;
      const dyBot = noise(u * 2.5, stNext * 2.5) * warpAmp;
      topPts.push({ x, y: st * height + dyTop - stripH * 0.15 });
      botPts.push({ x, y: stNext * height + dyBot + stripH * 0.15 });
    }

    const poly = [...topPts, ...botPts.reverse()];
    const c0 = samplePaletteColor(palette, st);
    const c1 = samplePaletteColor(palette, (st + 0.35) % 1);
    const c2 = samplePaletteColor(palette, stNext);

    nodes.push(
      buildVectorPathNode({
        id: `proc_warped_${s}`,
        name: `Warped Gradient Strip ${s + 1}`,
        network: catmullRomToVectorNetwork(poly, true, 0.4),
        fills: [
          makeLinearGradientFill(
            [
              { position: 0, color: c0 },
              { position: 0.5, color: c1 },
              { position: 1, color: c2 },
            ],
            { x: 0, y: 0.5 },
            { x: 1, y: 0.5 },
            `warped_fill_${s}`,
            0.9
          ),
        ],
      })
    );
  }
  return nodes;
}

// 9. chromaticJitter
export function generateChromaticJitter(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const count = paramInt(params, 'shapes', 8, 2, 24);
  const spread = paramNumber(params, 'spread', Math.min(width, height) * 0.045, 2, 120);

  const rng = mulberry32(hashSeed(seed, 'chromaticJitter'));
  const palette = makePalette(seed, params, 4);
  const baseColor = palette[0]!;
  const oklch = rgbaToOklch(baseColor);
  const channels: ColorRGBA[] = [
    oklchToRgba({ l: clamp01(oklch.l + 0.05), c: Math.max(0.18, oklch.c), h: oklch.h, alpha: 1 }),
    oklchToRgba({ l: clamp01(oklch.l + 0.08), c: Math.max(0.18, oklch.c), h: (oklch.h + 110) % 360, alpha: 1 }),
    oklchToRgba({ l: clamp01(oklch.l + 0.05), c: Math.max(0.18, oklch.c), h: (oklch.h + 220) % 360, alpha: 1 }),
  ];

  const nodes: SceneNode[] = [];
  let idx = 0;

  for (let i = 0; i < count; i += 1) {
    const cx = width * (0.2 + rng() * 0.6);
    const cy = height * (0.2 + rng() * 0.6);
    const size = Math.min(width, height) * (0.18 + rng() * 0.25);

    for (let ch = 0; ch < channels.length; ch += 1) {
      const angle = (Math.PI * 2 * ch) / channels.length + rng() * 0.4;
      const dx = Math.cos(angle) * spread * (0.5 + rng() * 0.8);
      const dy = Math.sin(angle) * spread * (0.5 + rng() * 0.8);
      const col = channels[ch]!;

      nodes.push(
        buildShapeNode({
          id: `proc_chroma_${idx}`,
          name: `Chromatic ${i + 1}-${ch + 1}`,
          shapeKind: i % 2 === 0 ? 'ELLIPSE' : 'RECTANGLE',
          x: cx + dx - size * 0.5,
          y: cy + dy - size * 0.5,
          width: size,
          height: size,
          cornerRadii: i % 2 === 1 ? [size * 0.2, size * 0.2, size * 0.2, size * 0.2] : undefined,
          blendMode: 'SCREEN',
          opacity: 0.78,
          fills: [
            makeRadialGradientFill(
              [
                { position: 0, color: col },
                { position: 1, color: { ...col, a: 0 } },
              ],
              { x: 0.5, y: 0.5 },
              { x: 1, y: 0.5 },
              { x: 0.5, y: 1 },
              `chroma_fill_${idx}`
            ),
          ],
        })
      );
      idx += 1;
    }
  }
  return nodes;
}

// 10. contourGradient
export function generateContourGradient(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params } = ctx;
  const levelsCount = paramInt(params, 'levels', 9, 3, 24);
  const resolution = paramInt(params, 'resolution', 40, 16, 80);
  const noiseScale = paramNumber(params, 'noiseScale', 2.2, 0.5, 6);

  const noise = createSeededNoise2D(hashSeed(seed, 'contourGradient'));
  const palette = makePalette(seed, params, 5);
  const cols = resolution;
  const rows = resolution;
  const field = new Float64Array(cols * rows);

  for (let r = 0; r < rows; r += 1) {
    const v = r / (rows - 1);
    for (let c = 0; c < cols; c += 1) {
      const u = c / (cols - 1);
      const radial = Math.max(0, 1 - Math.hypot(u - 0.5, v - 0.5) * 1.25);
      const n = 0.5 + 0.5 * fbm2D(noise, u * noiseScale, v * noiseScale, { octaves: 4 });
      field[r * cols + c] = 0.55 * n + 0.45 * radial;
    }
  }

  const levels: number[] = [];
  for (let i = 1; i <= levelsCount; i += 1) {
    levels.push(0.15 + (0.72 * i) / (levelsCount + 1));
  }

  const contours = extractMarchingSquaresContours(field, cols, rows, width, height, levels);
  const nodes: SceneNode[] = [
    buildShapeNode({
      id: 'proc_cgrad_bg',
      name: 'Contour Gradient Base',
      shapeKind: 'RECTANGLE',
      x: 0,
      y: 0,
      width,
      height,
      fills: [
        makeLinearGradientFill(
          [
            { position: 0, color: palette[0]! },
            { position: 1, color: interpolateColors(palette[0]!, palette[1] ?? palette[0]!, 0.4, 'oklab') },
          ],
          { x: 0, y: 0 },
          { x: 1, y: 1 },
          'cgrad_bg_fill'
        ),
      ],
    }),
  ];

  for (let i = 0; i < contours.length; i += 1) {
    const ch = contours[i]!;
    const t = levelsCount <= 1 ? 0.5 : ch.levelIndex / (levelsCount - 1);
    const c0 = samplePaletteColor(palette, t);
    const c1 = samplePaletteColor(palette, clamp01(t + 0.25));

    nodes.push(
      buildVectorPathNode({
        id: `proc_cgrad_${i}`,
        name: `Contour Band ${i + 1}`,
        network: catmullRomToVectorNetwork(ch.points, ch.closed, 0.45),
        fills: ch.closed
          ? [
              makeLinearGradientFill(
                [
                  { position: 0, color: c0 },
                  { position: 1, color: c1 },
                ],
                { x: 0, y: 0 },
                { x: 1, y: 1 },
                `cgrad_fill_${i}`,
                0.72
              ),
            ]
          : [],
        strokes: [makeStroke(c1, 2, `cgrad_stroke_${i}`, 0.85)],
      })
    );
  }
  return nodes;
}

export const GRADIENT_GENERATORS: Record<GradientGeneratorType, GradientGeneratorFn> = {
  multiPointMesh: generateMultiPointMesh,
  freeformBlob: generateFreeformBlob,
  fluidDomain: generateFluidDomain,
  ribbonBand: generateRibbonBand,
  pathAlongGradient: generatePathAlongGradient,
  multiLayerBlend: generateMultiLayerBlend,
  facetedGradient: generateFacetedGradient,
  warpedGradient: generateWarpedGradient,
  chromaticJitter: generateChromaticJitter,
  contourGradient: generateContourGradient,
};
