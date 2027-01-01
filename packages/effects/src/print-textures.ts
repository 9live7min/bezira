import type {
  BlendMode,
  ColorRGBA,
  PrintTextureKind,
  PrintTextureLayer,
} from '@vector/core-doc';
import { clamp01, normalizeColorRGBA } from './color.js';

export interface PrintTextureCatalogEntry {
  kind: PrintTextureKind;
  name: string;
  labelZh: string;
  category: 'SURFACE' | 'SCREEN_HALFTONE' | 'PRINT_PRESS' | 'DIGITAL_STYLIZE' | 'ENGRAVING';
  description: string;
  defaultParams: {
    scale: number;
    density: number;
    intensity: number;
    angle: number;
    blendMode: BlendMode;
    inkColors: ColorRGBA[];
  };
}

export const PRINT_TEXTURE_CATALOG: readonly PrintTextureCatalogEntry[] = [
  {
    kind: 'paper',
    name: 'Paper & Cold-Press Fiber',
    labelZh: '纸张纤维与冷压纹理',
    category: 'SURFACE',
    description: 'Organic cold-press paper tooth combined with directional cellulose fibers.',
    defaultParams: {
      scale: 2,
      density: 0.55,
      intensity: 0.45,
      angle: 25,
      blendMode: 'MULTIPLY',
      inkColors: [{ r: 0.96, g: 0.94, b: 0.89, a: 1 }],
    },
  },
  {
    kind: 'filmGrain',
    name: 'Film Grain',
    labelZh: '胶片颗粒',
    category: 'SURFACE',
    description: 'Silver-halide grain weighted toward photographic midtones.',
    defaultParams: {
      scale: 1.5,
      density: 0.5,
      intensity: 0.35,
      angle: 0,
      blendMode: 'OVERLAY',
      inkColors: [],
    },
  },
  {
    kind: 'halftone',
    name: 'Halftone Screen',
    labelZh: '半色调网屏',
    category: 'SCREEN_HALFTONE',
    description: 'Rotated amplitude-modulated halftone dot grid controlled by scale and density.',
    defaultParams: {
      scale: 2,
      density: 0.6,
      intensity: 0.85,
      angle: 45,
      blendMode: 'MULTIPLY',
      inkColors: [{ r: 0.08, g: 0.08, b: 0.1, a: 1 }],
    },
  },
  {
    kind: 'screenprint',
    name: 'Screenprint Ink',
    labelZh: '丝网印刷质感',
    category: 'PRINT_PRESS',
    description: 'Posterized silkscreen ink passes with roughened mesh bleed edges.',
    defaultParams: {
      scale: 2,
      density: 0.55,
      intensity: 0.8,
      angle: 15,
      blendMode: 'NORMAL',
      inkColors: [
        { r: 0.92, g: 0.24, b: 0.22, a: 1 },
        { r: 0.12, g: 0.22, b: 0.56, a: 1 },
      ],
    },
  },
  {
    kind: 'overprint',
    name: 'Overprint Misregistration',
    labelZh: '套印偏移',
    category: 'PRINT_PRESS',
    description: 'Simulated press plate misregistration offset across CMY/spot channels.',
    defaultParams: {
      scale: 2.5,
      density: 0.5,
      intensity: 0.75,
      angle: 30,
      blendMode: 'MULTIPLY',
      inkColors: [],
    },
  },
  {
    kind: 'colorSeparation',
    name: 'Color Separation Rosette',
    labelZh: '分色模拟与网点叠加',
    category: 'PRINT_PRESS',
    description: 'Four-plate CMYK / spot color separation screened at offset rosette angles.',
    defaultParams: {
      scale: 2,
      density: 0.6,
      intensity: 0.85,
      angle: 15,
      blendMode: 'NORMAL',
      inkColors: [],
    },
  },
  {
    kind: 'dither',
    name: 'Ordered & Error Dither',
    labelZh: '抖动网点',
    category: 'DIGITAL_STYLIZE',
    description: 'Deterministic Bayer 4x4 ordered and Floyd-Steinberg error-diffusion dithering.',
    defaultParams: {
      scale: 1,
      density: 0.5,
      intensity: 0.9,
      angle: 0,
      blendMode: 'NORMAL',
      inkColors: [
        { r: 0.06, g: 0.06, b: 0.08, a: 1 },
        { r: 0.96, g: 0.96, b: 0.94, a: 1 },
      ],
    },
  },
  {
    kind: 'pixelate',
    name: 'Grid Pixelate',
    labelZh: '像素化网格',
    category: 'DIGITAL_STYLIZE',
    description: 'Controllable cell-averaged pixel mosaic with seeded phase alignment.',
    defaultParams: {
      scale: 2,
      density: 0.5,
      intensity: 1,
      angle: 0,
      blendMode: 'NORMAL',
      inkColors: [],
    },
  },
  {
    kind: 'noise',
    name: 'Seeded Noise',
    labelZh: '可控种子噪点',
    category: 'DIGITAL_STYLIZE',
    description: 'Deterministic monochrome or chromatic noise controlled by seed and scale.',
    defaultParams: {
      scale: 1,
      density: 0.5,
      intensity: 0.4,
      angle: 0,
      blendMode: 'OVERLAY',
      inkColors: [],
    },
  },
  {
    kind: 'photocopy',
    name: 'Photocopy Toner',
    labelZh: '复印机碳粉噪点',
    category: 'PRINT_PRESS',
    description: 'High-contrast xerox thresholding with directional roller streaks and toner grit.',
    defaultParams: {
      scale: 1.5,
      density: 0.6,
      intensity: 0.85,
      angle: 0,
      blendMode: 'NORMAL',
      inkColors: [{ r: 0.06, g: 0.06, b: 0.07, a: 1 }],
    },
  },
  {
    kind: 'etching',
    name: 'Copperplate Etching',
    labelZh: '铜版蚀刻交叉排线',
    category: 'ENGRAVING',
    description: 'Multi-directional intaglio cross-hatching driven by tonal luminance.',
    defaultParams: {
      scale: 1.5,
      density: 0.6,
      intensity: 0.85,
      angle: 45,
      blendMode: 'MULTIPLY',
      inkColors: [{ r: 0.14, g: 0.1, b: 0.08, a: 1 }],
    },
  },
  {
    kind: 'lineHatch',
    name: 'Directional Line Hatch',
    labelZh: '线条排布调子',
    category: 'ENGRAVING',
    description: 'Parallel and cross-directional tonal line hatching with variable stroke weight.',
    defaultParams: {
      scale: 1.8,
      density: 0.55,
      intensity: 0.85,
      angle: 35,
      blendMode: 'MULTIPLY',
      inkColors: [{ r: 0.08, g: 0.09, b: 0.12, a: 1 }],
    },
  },
  {
    kind: 'dotDensity',
    name: 'Stipple Dot Density',
    labelZh: '随机密度圆点网',
    category: 'SCREEN_HALFTONE',
    description: 'Stochastic FM stipple dots modulated by luminance, density, and seed.',
    defaultParams: {
      scale: 1.5,
      density: 0.6,
      intensity: 0.85,
      angle: 0,
      blendMode: 'MULTIPLY',
      inkColors: [{ r: 0.08, g: 0.08, b: 0.1, a: 1 }],
    },
  },
] as const;

export const PRINT_TEXTURE_KINDS: readonly PrintTextureKind[] = PRINT_TEXTURE_CATALOG.map(
  (entry) => entry.kind
);

export type PrintTextureLayerInput = PrintTextureLayer & {
  angleDeg?: number;
};

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export function createDefaultPrintTextureLayer(
  kind: PrintTextureKind,
  overrides: Partial<PrintTextureLayer> & { angleDeg?: number } = {}
): PrintTextureLayer {
  const entry =
    PRINT_TEXTURE_CATALOG.find((c) => c.kind === kind) ?? PRINT_TEXTURE_CATALOG[0]!;
  return {
    id: overrides.id ?? `pt-${kind}-1`,
    kind,
    visible: overrides.visible ?? true,
    scale: finiteOr(overrides.scale, entry.defaultParams.scale),
    density: clamp01(finiteOr(overrides.density, entry.defaultParams.density)),
    intensity: clamp01(finiteOr(overrides.intensity, entry.defaultParams.intensity)),
    angle: finiteOr(overrides.angle ?? overrides.angleDeg, entry.defaultParams.angle),
    seed: Math.trunc(finiteOr(overrides.seed, 1)),
    inkColors:
      overrides.inkColors !== undefined
        ? overrides.inkColors.map(normalizeColorRGBA)
        : entry.defaultParams.inkColors.map((c) => ({ ...c })),
    blendMode: overrides.blendMode ?? entry.defaultParams.blendMode,
  };
}

// Deterministic integer hash -> [0, 1)
function hash2D(ix: number, iy: number, seed: number): number {
  let h = (Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263) + Math.imul(seed | 0, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967296;
}

function hash2DBipolar(ix: number, iy: number, seed: number): number {
  return hash2D(ix, iy, seed) * 2 - 1;
}

function smoothstep(t: number): number {
  return t * t * (3 - 2 * t);
}

function valueNoise2D(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smoothstep(x - ix);
  const fy = smoothstep(y - iy);

  const v00 = hash2D(ix, iy, seed);
  const v10 = hash2D(ix + 1, iy, seed);
  const v01 = hash2D(ix, iy + 1, seed);
  const v11 = hash2D(ix + 1, iy + 1, seed);

  const a = v00 + (v10 - v00) * fx;
  const b = v01 + (v11 - v01) * fx;
  return a + (b - a) * fy;
}

function fbm2D(x: number, y: number, seed: number, octaves = 3): number {
  let value = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    value += amp * valueNoise2D(x * freq, y * freq, seed + i * 97);
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return norm > 0 ? value / norm : 0;
}

function luminance(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function blendChannel(base: number, tex: number, mode: BlendMode): number {
  switch (mode) {
    case 'MULTIPLY':
      return base * tex;
    case 'SCREEN':
      return 1 - (1 - base) * (1 - tex);
    case 'OVERLAY':
      return base < 0.5 ? 2 * base * tex : 1 - 2 * (1 - base) * (1 - tex);
    case 'DARKEN':
      return Math.min(base, tex);
    case 'LIGHTEN':
      return Math.max(base, tex);
    case 'HARD_LIGHT':
      return tex < 0.5 ? 2 * base * tex : 1 - 2 * (1 - base) * (1 - tex);
    case 'SOFT_LIGHT':
      return tex <= 0.5
        ? base - (1 - 2 * tex) * base * (1 - base)
        : base + (2 * tex - 1) * ((base <= 0.25 ? ((16 * base - 12) * base + 4) * base : Math.sqrt(base)) - base);
    case 'COLOR_DODGE':
      return tex >= 1 ? 1 : Math.min(1, base / Math.max(1e-4, 1 - tex));
    case 'COLOR_BURN':
      return tex <= 0 ? 0 : Math.max(0, 1 - (1 - base) / Math.max(1e-4, tex));
    case 'DIFFERENCE':
      return Math.abs(base - tex);
    case 'EXCLUSION':
      return base + tex - 2 * base * tex;
    case 'PASS_THROUGH':
    case 'NORMAL':
    default:
      return tex;
  }
}

function writeBlendedPixel(
  dst: Uint8ClampedArray,
  offset: number,
  baseR: number,
  baseG: number,
  baseB: number,
  texR: number,
  texG: number,
  texB: number,
  blendMode: BlendMode,
  intensity: number
): void {
  const tR = texR <= 0 ? 0 : texR >= 1 ? 1 : texR;
  const tG = texG <= 0 ? 0 : texG >= 1 ? 1 : texG;
  const tB = texB <= 0 ? 0 : texB >= 1 ? 1 : texB;

  let bR: number;
  let bG: number;
  let bB: number;
  if (blendMode === 'MULTIPLY') {
    bR = baseR * tR;
    bG = baseG * tG;
    bB = baseB * tB;
  } else if (blendMode === 'NORMAL' || blendMode === 'PASS_THROUGH') {
    bR = tR;
    bG = tG;
    bB = tB;
  } else if (blendMode === 'OVERLAY') {
    bR = baseR < 0.5 ? 2 * baseR * tR : 1 - 2 * (1 - baseR) * (1 - tR);
    bG = baseG < 0.5 ? 2 * baseG * tG : 1 - 2 * (1 - baseG) * (1 - tG);
    bB = baseB < 0.5 ? 2 * baseB * tB : 1 - 2 * (1 - baseB) * (1 - tB);
  } else if (blendMode === 'SCREEN') {
    bR = 1 - (1 - baseR) * (1 - tR);
    bG = 1 - (1 - baseG) * (1 - tG);
    bB = 1 - (1 - baseB) * (1 - tB);
  } else {
    bR = blendChannel(baseR, tR, blendMode);
    bG = blendChannel(baseG, tG, blendMode);
    bB = blendChannel(baseB, tB, blendMode);
  }

  const invInt = 1 - intensity;
  const outR = baseR * invInt + bR * intensity;
  const outG = baseG * invInt + bG * intensity;
  const outB = baseB * invInt + bB * intensity;

  dst[offset] = Math.round((outR <= 0 ? 0 : outR >= 1 ? 1 : outR) * 255);
  dst[offset + 1] = Math.round((outG <= 0 ? 0 : outG >= 1 ? 1 : outG) * 255);
  dst[offset + 2] = Math.round((outB <= 0 ? 0 : outB >= 1 ? 1 : outB) * 255);
}

// Small bounded LRU cache for position-only deterministic texture scalar fields.
// Changing Fill color, Ink color, BlendMode, or Intensity reuses the cached field
// instead of recomputing millions of FBM / ValueNoise / hash operations per frame.
const MAX_SCALAR_FIELD_CACHE_ENTRIES = 12;
const MAX_SCALAR_FIELD_CACHE_BYTES = 16 * 1024 * 1024;
const scalarFieldCache = new Map<string, Float32Array>();
let scalarFieldCacheBytes = 0;

function getOrComputeScalarField(
  key: string,
  length: number,
  compute: (out: Float32Array) => void
): Float32Array {
  const existing = scalarFieldCache.get(key);
  if (existing && existing.length === length) {
    // Refresh LRU order
    scalarFieldCache.delete(key);
    scalarFieldCache.set(key, existing);
    return existing;
  }

  const arr = new Float32Array(length);
  compute(arr);

  const bytes = arr.byteLength;
  if (bytes <= MAX_SCALAR_FIELD_CACHE_BYTES) {
    while (
      scalarFieldCache.size >= MAX_SCALAR_FIELD_CACHE_ENTRIES ||
      scalarFieldCacheBytes + bytes > MAX_SCALAR_FIELD_CACHE_BYTES
    ) {
      const oldestKey = scalarFieldCache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = scalarFieldCache.get(oldestKey);
      scalarFieldCache.delete(oldestKey);
      if (oldest) scalarFieldCacheBytes -= oldest.byteLength;
    }
    scalarFieldCache.set(key, arr);
    scalarFieldCacheBytes += bytes;
  }
  return arr;
}

const BAYER_4X4 = [
  0 / 16, 8 / 16, 2 / 16, 10 / 16,
  12 / 16, 4 / 16, 14 / 16, 6 / 16,
  3 / 16, 11 / 16, 1 / 16, 9 / 16,
  15 / 16, 7 / 16, 13 / 16, 5 / 16,
];

interface ResolvedLayerParams {
  kind: PrintTextureKind;
  scale: number;
  density: number;
  intensity: number;
  angleDeg: number;
  angleRad: number;
  seed: number;
  inkColors: ColorRGBA[];
  blendMode: BlendMode;
}

function resolveLayerParams(layer: PrintTextureLayerInput): ResolvedLayerParams {
  const scale = Math.max(0.25, finiteOr(layer.scale, 1.5));
  const density = clamp01(finiteOr(layer.density, 0.5));
  const intensity = clamp01(finiteOr(layer.intensity, 0.5));
  const angleDeg = finiteOr(layer.angle ?? layer.angleDeg, 45);
  const angleRad = (angleDeg * Math.PI) / 180;
  const seed = Math.trunc(finiteOr(layer.seed, 1));
  const inkColors = (layer.inkColors ?? []).map(normalizeColorRGBA);
  return {
    kind: layer.kind,
    scale,
    density,
    intensity,
    angleDeg,
    angleRad,
    seed,
    inkColors,
    blendMode: layer.blendMode ?? 'NORMAL',
  };
}

function halftoneCoverageFast(
  x: number,
  y: number,
  cosA: number,
  sinA: number,
  invCell: number,
  invAa: number,
  toneDarkness: number
): number {
  const u = (x * cosA + y * sinA) * invCell;
  const v = (-x * sinA + y * cosA) * invCell;
  const fu = u - Math.floor(u) - 0.5;
  const fv = v - Math.floor(v) - 0.5;
  const dist = Math.sqrt(fu * fu + fv * fv) * 1.4142135623730951;
  const td = toneDarkness <= 0 ? 0 : toneDarkness >= 1 ? 1 : toneDarkness;
  const dotRadius = Math.sqrt(td);
  const val = (dotRadius - dist) * invAa + 0.5;
  return val <= 0 ? 0 : val >= 1 ? 1 : val;
}

function processLayerInPlace(
  src: Uint8ClampedArray,
  dst: Uint8ClampedArray,
  w: number,
  h: number,
  p: ResolvedLayerParams
): void {
  const cosA = Math.cos(p.angleRad);
  const sinA = Math.sin(p.angleRad);
  const inv255 = 1 / 255;
  const primaryInk: ColorRGBA = p.inkColors[0] ?? { r: 0.08, g: 0.08, b: 0.1, a: 1 };
  const paperColor: ColorRGBA = p.inkColors[1] ?? { r: 0.97, g: 0.96, b: 0.93, a: 1 };

  switch (p.kind) {
    case 'paper': {
      const tint = p.inkColors[0] ?? { r: 0.96, g: 0.94, b: 0.89, a: 1 };
      const freq = 0.18 / p.scale;
      const densityScale = 0.5 + p.density;
      const fieldKey = `paper:${w}:${h}:${p.scale}:${p.density}:${p.angleDeg}:${p.seed}`;
      const modField = getOrComputeScalarField(fieldKey, w * h, (out) => {
        const f1u = freq * 0.45;
        const f1v = freq * 3.8;
        const f2x = freq * 2.6;
        const f2y = freq * 0.55;
        let pIdx = 0;
        for (let y = 0; y < h; y++) {
          const yFreq = y * freq;
          const ySin = y * sinA;
          const yCos = y * cosA;
          const yF2 = y * f2y;
          for (let x = 0; x < w; x++, pIdx++) {
            const u = x * cosA + ySin;
            const v = -x * sinA + yCos;
            const tooth = fbm2D(x * freq, yFreq, p.seed, 3);
            const fiber1 = valueNoise2D(u * f1u, v * f1v, p.seed + 313);
            const fiber2 = valueNoise2D(x * f2x, yF2, p.seed + 719);
            const grain = (tooth - 0.5) * 0.28 + (fiber1 - 0.5) * 0.18 + (fiber2 - 0.5) * 0.12;
            out[pIdx] = 1 + grain * densityScale;
          }
        }
      });

      const tintR = tint.r;
      const tintG = tint.g;
      const tintB = tint.b;
      const blendMode = p.blendMode;
      const intensity = p.intensity;
      const total = w * h;
      for (let pIdx = 0; pIdx < total; pIdx++) {
        const idx = pIdx * 4;
        if (src[idx + 3] === 0) continue;
        const mod = modField[pIdx]!;
        writeBlendedPixel(
          dst,
          idx,
          src[idx]! * inv255,
          src[idx + 1]! * inv255,
          src[idx + 2]! * inv255,
          tintR * mod,
          tintG * mod,
          tintB * mod,
          blendMode,
          intensity
        );
      }
      return;
    }

    case 'filmGrain': {
      const grainCell = Math.max(1, p.scale);
      const amp = 0.18 + p.density * 0.45;
      const tint = p.inkColors[0];
      const fieldKey = `filmGrain:${w}:${h}:${grainCell}:${p.density}:${p.seed}`;
      const grainField = getOrComputeScalarField(fieldKey, w * h, (out) => {
        const invCell = 1 / grainCell;
        let pIdx = 0;
        for (let y = 0; y < h; y++) {
          const gy = Math.floor(y * invCell);
          for (let x = 0; x < w; x++, pIdx++) {
            const gx = Math.floor(x * invCell);
            const n1 = hash2DBipolar(gx, gy, p.seed);
            const n2 = hash2DBipolar(gx + 17, gy - 23, p.seed + 101);
            out[pIdx] = (n1 * 0.7 + n2 * 0.3) * amp;
          }
        }
      });

      const hasTint = Boolean(tint);
      const tMulR = tint ? 0.7 + 0.6 * tint.r : 1;
      const tMulG = tint ? 0.7 + 0.6 * tint.g : 1;
      const tMulB = tint ? 0.7 + 0.6 * tint.b : 1;
      const total = w * h;
      for (let pIdx = 0; pIdx < total; pIdx++) {
        const idx = pIdx * 4;
        if (src[idx + 3] === 0) continue;
        const bR = src[idx]! * inv255;
        const bG = src[idx + 1]! * inv255;
        const bB = src[idx + 2]! * inv255;
        const lum = luminance(bR, bG, bB);
        const midtoneMask = 0.35 + 2.6 * lum * (1 - lum);
        const baseTex = 0.5 + grainField[pIdx]! * midtoneMask;

        const texR = hasTint ? clamp01(baseTex * tMulR) : baseTex;
        const texG = hasTint ? clamp01(baseTex * tMulG) : baseTex;
        const texB = hasTint ? clamp01(baseTex * tMulB) : baseTex;

        writeBlendedPixel(dst, idx, bR, bG, bB, texR, texG, texB, p.blendMode, p.intensity);
      }
      return;
    }

    case 'halftone': {
      const cellSize = Math.max(2.5, p.scale * 5.5);
      const invCell = 1 / cellSize;
      const invAa = 1 / Math.max(0.03, 0.85 * invCell);
      const densityGain = 0.5 + p.density * 0.9;
      for (let y = 0; y < h; y++) {
        const cy = Math.floor(y * invCell);
        for (let x = 0; x < w; x++) {
          const idx = (y * w + x) * 4;
          if (src[idx + 3] === 0) continue;
          const bR = src[idx]! * inv255;
          const bG = src[idx + 1]! * inv255;
          const bB = src[idx + 2]! * inv255;
          const lum = luminance(bR, bG, bB);
          const seedJitter = (hash2D(Math.floor(x * invCell), cy, p.seed) - 0.5) * 0.04;
          const cov = halftoneCoverageFast(
            x,
            y,
            cosA,
            sinA,
            invCell,
            invAa,
            (1 - lum) * densityGain + seedJitter
          );

          const texR = paperColor.r * (1 - cov) + primaryInk.r * cov;
          const texG = paperColor.g * (1 - cov) + primaryInk.g * cov;
          const texB = paperColor.b * (1 - cov) + primaryInk.b * cov;

          writeBlendedPixel(dst, idx, bR, bG, bB, texR, texG, texB, p.blendMode, p.intensity);
        }
      }
      return;
    }

    case 'screenprint': {
      const inks: ColorRGBA[] =
        p.inkColors.length >= 2
          ? p.inkColors
          : [primaryInk, { r: 0.9, g: 0.25, b: 0.2, a: 1 }];
      const levels = Math.max(2, Math.min(6, Math.round(2 + p.density * 4)));
      const meshFreq = (0.65 / p.scale) * Math.PI;
      const edgeFreq = 0.28 / p.scale;
      const fieldKey = `screenprint:${w}:${h}:${p.scale}:${p.angleDeg}:${p.seed}`;
      const pairField = getOrComputeScalarField(fieldKey, w * h * 2, (out) => {
        let k = 0;
        for (let y = 0; y < h; y++) {
          const yEdge = y * edgeFreq;
          const ySin = y * sinA;
          const yCos = y * cosA;
          for (let x = 0; x < w; x++, k += 2) {
            out[k] = (valueNoise2D(x * edgeFreq, yEdge, p.seed) - 0.5) * 0.24;
            const u = x * cosA + ySin;
            const v = -x * sinA + yCos;
            out[k + 1] = 0.92 + 0.08 * Math.sin(u * meshFreq) * Math.sin(v * meshFreq);
          }
        }
      });

      const invLevelsMinus1 = 1 / (levels - 1);
      const total = w * h;
      for (let pIdx = 0; pIdx < total; pIdx++) {
        const idx = pIdx * 4;
        if (src[idx + 3] === 0) continue;
        const bR = src[idx]! * inv255;
        const bG = src[idx + 1]! * inv255;
        const bB = src[idx + 2]! * inv255;

        const edgeNoise = pairField[pIdx * 2]!;
        const mesh = pairField[pIdx * 2 + 1]!;
        const lum = clamp01(luminance(bR, bG, bB) + edgeNoise);
        const band = Math.min(levels - 1, Math.floor((1 - lum) * levels));

        let texR = paperColor.r;
        let texG = paperColor.g;
        let texB = paperColor.b;
        if (band > 0) {
          const ink = inks[(band - 1) % inks.length]!;
          const t = band * invLevelsMinus1;
          texR = (paperColor.r * (1 - t) + ink.r * t) * mesh;
          texG = (paperColor.g * (1 - t) + ink.g * t) * mesh;
          texB = (paperColor.b * (1 - t) + ink.b * t) * mesh;
        }

        writeBlendedPixel(dst, idx, bR, bG, bB, texR, texG, texB, p.blendMode, p.intensity);
      }
      return;
    }

    case 'overprint': {
      const shift = Math.max(1, p.scale * (1 + p.density * 3.5));
      const jitterC = (hash2D(1, 0, p.seed) - 0.5) * 0.6;
      const jitterM = (hash2D(2, 0, p.seed) - 0.5) * 0.6;
      const jitterY = (hash2D(3, 0, p.seed) - 0.5) * 0.6;

      const angC = p.angleRad + jitterC;
      const angM = p.angleRad + (2 * Math.PI) / 3 + jitterM;
      const angY = p.angleRad + (4 * Math.PI) / 3 + jitterY;

      const dxC = Math.round(Math.cos(angC) * shift);
      const dyC = Math.round(Math.sin(angC) * shift);
      const dxM = Math.round(Math.cos(angM) * shift);
      const dyM = Math.round(Math.sin(angM) * shift);
      const dxY = Math.round(Math.cos(angY) * shift);
      const dyY = Math.round(Math.sin(angY) * shift);
      const maxX = w - 1;
      const maxY = h - 1;
      const hasTwoInks = p.inkColors.length >= 2;
      const inkA = p.inkColors[0];
      const inkB = p.inkColors[1];

      for (let y = 0; y < h; y++) {
        const yC = (y + dyC < 0 ? 0 : y + dyC > maxY ? maxY : y + dyC) * w;
        const yM = (y + dyM < 0 ? 0 : y + dyM > maxY ? maxY : y + dyM) * w;
        const yY = (y + dyY < 0 ? 0 : y + dyY > maxY ? maxY : y + dyY) * w;
        const rowOff = y * w;
        for (let x = 0; x < w; x++) {
          const idx = (rowOff + x) * 4;
          if (src[idx + 3] === 0) continue;
          const bR = src[idx]! * inv255;
          const bG = src[idx + 1]! * inv255;
          const bB = src[idx + 2]! * inv255;

          const xC = x + dxC < 0 ? 0 : x + dxC > maxX ? maxX : x + dxC;
          const xM = x + dxM < 0 ? 0 : x + dxM > maxX ? maxX : x + dxM;
          const xY = x + dxY < 0 ? 0 : x + dxY > maxX ? maxX : x + dxY;

          const cR = src[(yC + xC) * 4]! * inv255;
          const mG = src[(yM + xM) * 4 + 1]! * inv255;
          const yB = src[(yY + xY) * 4 + 2]! * inv255;

          const cyan = 1 - cR;
          const magenta = 1 - mG;
          const yellow = 1 - yB;

          let texR = 1 - cyan;
          let texG = 1 - magenta;
          let texB = 1 - yellow;

          if (hasTwoInks && inkA && inkB) {
            texR = clamp01(1 - cyan * (1 - inkA.r) - magenta * (1 - inkB.r));
            texG = clamp01(1 - cyan * (1 - inkA.g) - magenta * (1 - inkB.g));
            texB = clamp01(1 - cyan * (1 - inkA.b) - magenta * (1 - inkB.b));
          }

          writeBlendedPixel(dst, idx, bR, bG, bB, texR, texG, texB, p.blendMode, p.intensity);
        }
      }
      return;
    }

    case 'colorSeparation': {
      const cellSize = Math.max(2.5, p.scale * 5);
      const invCell = 1 / cellSize;
      const invAa = 1 / Math.max(0.03, 0.85 * invCell);
      const gain = 0.55 + p.density * 0.85;
      const aC = p.angleRad + (15 * Math.PI) / 180;
      const aM = p.angleRad + (75 * Math.PI) / 180;
      const aY = p.angleRad;
      const aK = p.angleRad + (45 * Math.PI) / 180;
      const cosC = Math.cos(aC), sinC = Math.sin(aC);
      const cosM = Math.cos(aM), sinM = Math.sin(aM);
      const cosY = Math.cos(aY), sinY = Math.sin(aY);
      const cosK = Math.cos(aK), sinK = Math.sin(aK);

      for (let y = 0; y < h; y++) {
        const cy = Math.floor(y * invCell);
        for (let x = 0; x < w; x++) {
          const idx = (y * w + x) * 4;
          if (src[idx + 3] === 0) continue;
          const bR = src[idx]! * inv255;
          const bG = src[idx + 1]! * inv255;
          const bB = src[idx + 2]! * inv255;

          const maxRGB = bR > bG ? (bR > bB ? bR : bB) : (bG > bB ? bG : bB);
          const k = 1 - maxRGB;
          const invK = k < 0.999 ? 1 / (1 - k) : 0;
          const c = (1 - bR - k) * invK;
          const m = (1 - bG - k) * invK;
          const yVal = (1 - bB - k) * invK;

          const seedOff = (hash2D(Math.floor(x * invCell), cy, p.seed) - 0.5) * 0.03;
          const dotC = halftoneCoverageFast(x, y, cosC, sinC, invCell, invAa, c * gain + seedOff);
          const dotM = halftoneCoverageFast(x, y, cosM, sinM, invCell, invAa, m * gain + seedOff);
          const dotY = halftoneCoverageFast(x, y, cosY, sinY, invCell, invAa, yVal * gain + seedOff);
          const dotK = halftoneCoverageFast(x, y, cosK, sinK, invCell, invAa, k * gain + seedOff);

          const kFactor = 1 - dotK * 0.92;
          const texR = (1 - dotC) * kFactor;
          const texG = (1 - dotM) * kFactor;
          const texB = (1 - dotY) * kFactor;

          writeBlendedPixel(dst, idx, bR, bG, bB, texR, texG, texB, p.blendMode, p.intensity);
        }
      }
      return;
    }

    case 'dither': {
      const cell = Math.max(1, Math.round(p.scale));
      const useErrorDiffusion = p.density >= 0.65;

      if (useErrorDiffusion) {
        // Serpentine Floyd-Steinberg error diffusion in luminance space
        const lumBuf = new Float32Array(w * h);
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const idx = (y * w + x) * 4;
            const lum = luminance(src[idx]! / 255, src[idx + 1]! / 255, src[idx + 2]! / 255);
            const jitter = (hash2D(Math.floor(x / cell), Math.floor(y / cell), p.seed) - 0.5) * 0.08;
            lumBuf[y * w + x] = clamp01(lum + jitter);
          }
        }

        for (let y = 0; y < h; y++) {
          const leftToRight = (y & 1) === 0;
          for (let step = 0; step < w; step++) {
            const x = leftToRight ? step : w - 1 - step;
            const pIdx = y * w + x;
            const idx = pIdx * 4;
            if (src[idx + 3] === 0) continue;

            const oldVal = lumBuf[pIdx]!;
            const newVal = oldVal >= 0.5 ? 1 : 0;
            const err = (oldVal - newVal) * (0.65 + p.density * 0.35);

            const dir = leftToRight ? 1 : -1;
            if (x + dir >= 0 && x + dir < w) {
              lumBuf[y * w + (x + dir)]! += err * (7 / 16);
            }
            if (y + 1 < h) {
              if (x - dir >= 0 && x - dir < w) {
                lumBuf[(y + 1) * w + (x - dir)]! += err * (3 / 16);
              }
              lumBuf[(y + 1) * w + x]! += err * (5 / 16);
              if (x + dir >= 0 && x + dir < w) {
                lumBuf[(y + 1) * w + (x + dir)]! += err * (1 / 16);
              }
            }

            const bR = src[idx]! / 255;
            const bG = src[idx + 1]! / 255;
            const bB = src[idx + 2]! / 255;
            const tone = newVal === 0 ? primaryInk : paperColor;
            writeBlendedPixel(dst, idx, bR, bG, bB, tone.r, tone.g, tone.b, p.blendMode, p.intensity);
          }
        }
        return;
      }

      // Ordered Bayer 4x4 with seeded phase offset
      const phaseX = Math.abs(p.seed) % 4;
      const phaseY = Math.abs(p.seed >> 2) % 4;
      const bias = (p.density - 0.5) * 0.25;
      for (let y = 0; y < h; y++) {
        const by = (Math.floor(y / cell) + phaseY) & 3;
        for (let x = 0; x < w; x++) {
          const idx = (y * w + x) * 4;
          if (src[idx + 3] === 0) continue;
          const bR = src[idx]! / 255;
          const bG = src[idx + 1]! / 255;
          const bB = src[idx + 2]! / 255;

          const bx = (Math.floor(x / cell) + phaseX) & 3;
          const threshold = BAYER_4X4[by * 4 + bx]! - bias;
          const lum = luminance(bR, bG, bB);
          const tone = lum >= threshold ? paperColor : primaryInk;

          writeBlendedPixel(dst, idx, bR, bG, bB, tone.r, tone.g, tone.b, p.blendMode, p.intensity);
        }
      }
      return;
    }

    case 'pixelate': {
      const cellSize = Math.max(2, Math.round(p.scale * (2 + p.density * 8)));
      const phaseX = Math.abs(p.seed) % cellSize;
      const phaseY = Math.abs(Math.imul(p.seed, 31)) % cellSize;

      for (let cy = -phaseY; cy < h; cy += cellSize) {
        const y0 = Math.max(0, cy);
        const y1 = Math.min(h, cy + cellSize);
        for (let cx = -phaseX; cx < w; cx += cellSize) {
          const x0 = Math.max(0, cx);
          const x1 = Math.min(w, cx + cellSize);

          let sumR = 0;
          let sumG = 0;
          let sumB = 0;
          let count = 0;
          for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) {
              const idx = (y * w + x) * 4;
              if (src[idx + 3] === 0) continue;
              sumR += src[idx]! / 255;
              sumG += src[idx + 1]! / 255;
              sumB += src[idx + 2]! / 255;
              count++;
            }
          }
          if (count === 0) continue;

          const avgR = sumR / count;
          const avgG = sumG / count;
          const avgB = sumB / count;
          const tintedR = p.inkColors[0] ? avgR * 0.7 + p.inkColors[0].r * 0.3 : avgR;
          const tintedG = p.inkColors[0] ? avgG * 0.7 + p.inkColors[0].g * 0.3 : avgG;
          const tintedB = p.inkColors[0] ? avgB * 0.7 + p.inkColors[0].b * 0.3 : avgB;

          for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) {
              const idx = (y * w + x) * 4;
              if (src[idx + 3] === 0) continue;
              const bR = src[idx]! / 255;
              const bG = src[idx + 1]! / 255;
              const bB = src[idx + 2]! / 255;
              writeBlendedPixel(dst, idx, bR, bG, bB, tintedR, tintedG, tintedB, p.blendMode, p.intensity);
            }
          }
        }
      }
      return;
    }

    case 'noise': {
      const cell = Math.max(1, Math.round(p.scale));
      const invCell = 1 / cell;
      const amp = 0.15 + p.density * 0.65;
      const chromatic = p.inkColors.length === 0;
      if (chromatic) {
        const fieldKey = `noiseC:${w}:${h}:${cell}:${p.density}:${p.seed}`;
        const rgbField = getOrComputeScalarField(fieldKey, w * h * 3, (out) => {
          let k = 0;
          for (let y = 0; y < h; y++) {
            const gy = Math.floor(y * invCell);
            for (let x = 0; x < w; x++, k += 3) {
              const gx = Math.floor(x * invCell);
              out[k] = 0.5 + hash2DBipolar(gx, gy, p.seed) * amp;
              out[k + 1] = 0.5 + hash2DBipolar(gx, gy, p.seed + 193) * amp;
              out[k + 2] = 0.5 + hash2DBipolar(gx, gy, p.seed + 389) * amp;
            }
          }
        });
        const total = w * h;
        for (let pIdx = 0; pIdx < total; pIdx++) {
          const idx = pIdx * 4;
          if (src[idx + 3] === 0) continue;
          const k = pIdx * 3;
          writeBlendedPixel(
            dst,
            idx,
            src[idx]! * inv255,
            src[idx + 1]! * inv255,
            src[idx + 2]! * inv255,
            rgbField[k]!,
            rgbField[k + 1]!,
            rgbField[k + 2]!,
            p.blendMode,
            p.intensity
          );
        }
      } else {
        const fieldKey = `noiseM:${w}:${h}:${cell}:${p.density}:${p.seed}`;
        const monoField = getOrComputeScalarField(fieldKey, w * h, (out) => {
          let pIdx = 0;
          for (let y = 0; y < h; y++) {
            const gy = Math.floor(y * invCell);
            for (let x = 0; x < w; x++, pIdx++) {
              const gx = Math.floor(x * invCell);
              out[pIdx] = clamp01(0.5 + hash2DBipolar(gx, gy, p.seed) * amp);
            }
          }
        });
        const inkA = primaryInk;
        const inkB = p.inkColors[1] ?? { r: 1, g: 1, b: 1, a: 1 };
        const dR = inkB.r - inkA.r;
        const dG = inkB.g - inkA.g;
        const dB = inkB.b - inkA.b;
        const total = w * h;
        for (let pIdx = 0; pIdx < total; pIdx++) {
          const idx = pIdx * 4;
          if (src[idx + 3] === 0) continue;
          const n = monoField[pIdx]!;
          writeBlendedPixel(
            dst,
            idx,
            src[idx]! * inv255,
            src[idx + 1]! * inv255,
            src[idx + 2]! * inv255,
            inkA.r + dR * n,
            inkA.g + dG * n,
            inkA.b + dB * n,
            p.blendMode,
            p.intensity
          );
        }
      }
      return;
    }

    case 'photocopy': {
      const freq = 0.5 / p.scale;
      const threshold = 0.3 + p.density * 0.45;
      const fieldKey = `photocopy:${w}:${h}:${p.scale}:${p.angleDeg}:${p.seed}`;
      const noiseField = getOrComputeScalarField(fieldKey, w * h, (out) => {
        const invScale = 1 / p.scale;
        const fU = freq * 0.12;
        const fV = freq * 2.2;
        let pIdx = 0;
        for (let y = 0; y < h; y++) {
          const ySin = y * sinA;
          const yCos = y * cosA;
          const gy = Math.floor(y * invScale);
          for (let x = 0; x < w; x++, pIdx++) {
            const u = x * cosA + ySin;
            const v = -x * sinA + yCos;
            const streak = (valueNoise2D(u * fU, v * fV, p.seed + 59) - 0.5) * 0.32;
            const grit = (hash2D(Math.floor(x * invScale), gy, p.seed) - 0.5) * 0.28;
            out[pIdx] = streak + grit;
          }
        }
      });

      const total = w * h;
      for (let pIdx = 0; pIdx < total; pIdx++) {
        const idx = pIdx * 4;
        if (src[idx + 3] === 0) continue;
        const bR = src[idx]! * inv255;
        const bG = src[idx + 1]! * inv255;
        const bB = src[idx + 2]! * inv255;
        const lum = luminance(bR, bG, bB);

        const tonerScore = threshold - lum + noiseField[pIdx]!;
        const cov = clamp01(tonerScore * 6 + 0.5);

        const texR = paperColor.r * (1 - cov) + primaryInk.r * cov;
        const texG = paperColor.g * (1 - cov) + primaryInk.g * cov;
        const texB = paperColor.b * (1 - cov) + primaryInk.b * cov;
        writeBlendedPixel(dst, idx, bR, bG, bB, texR, texG, texB, p.blendMode, p.intensity);
      }
      return;
    }

    case 'etching': {
      const spacing = Math.max(2.5, p.scale * 3.8);
      const invSpacing = 1 / spacing;
      const invSpacing3 = 1 / (spacing * 0.85);
      const ang1 = p.angleRad;
      const ang2 = p.angleRad + Math.PI / 3;
      const ang3 = p.angleRad - Math.PI / 4;
      const cos1 = Math.cos(ang1), sin1 = Math.sin(ang1);
      const cos2 = Math.cos(ang2), sin2 = Math.sin(ang2);
      const cos3 = Math.cos(ang3), sin3 = Math.sin(ang3);
      const wobbleKey = `etching:${w}:${h}:${p.seed}`;
      const wobbleField = getOrComputeScalarField(wobbleKey, w * h, (out) => {
        let pIdx = 0;
        for (let y = 0; y < h; y++) {
          const y08 = y * 0.08;
          for (let x = 0; x < w; x++, pIdx++) {
            out[pIdx] = (valueNoise2D(x * 0.08, y08, p.seed) - 0.5) * 0.35;
          }
        }
      });

      const darkGain = 0.6 + p.density * 0.8;
      for (let y = 0; y < h; y++) {
        const yS1 = y * sin1;
        const yS2 = y * sin2;
        const yS3 = y * sin3;
        const rowOff = y * w;
        for (let x = 0; x < w; x++) {
          const pIdx = rowOff + x;
          const idx = pIdx * 4;
          if (src[idx + 3] === 0) continue;
          const bR = src[idx]! * inv255;
          const bG = src[idx + 1]! * inv255;
          const bB = src[idx + 2]! * inv255;
          const darkness = clamp01((1 - luminance(bR, bG, bB)) * darkGain);

          let cov = 0;
          if (darkness > 0.15) {
            const wobble = wobbleField[pIdx]!;
            const t1 = (x * cos1 + yS1) * invSpacing + wobble;
            const d1 = Math.abs(t1 - Math.floor(t1) - 0.5) * 2;
            cov = clamp01((darkness * 0.58 - d1) * 4.5);
            if (darkness > 0.42) {
              const t2 = (x * cos2 + yS2) * invSpacing - wobble;
              const d2 = Math.abs(t2 - Math.floor(t2) - 0.5) * 2;
              const c2 = clamp01(((darkness - 0.25) * 0.65 - d2) * 4.5);
              if (c2 > cov) cov = c2;
              if (darkness > 0.7) {
                const t3 = (x * cos3 + yS3) * invSpacing3 + wobble;
                const d3 = Math.abs(t3 - Math.floor(t3) - 0.5) * 2;
                const c3 = clamp01(((darkness - 0.45) * 0.7 - d3) * 4.5);
                if (c3 > cov) cov = c3;
              }
            }
          }

          const texR = paperColor.r * (1 - cov) + primaryInk.r * cov;
          const texG = paperColor.g * (1 - cov) + primaryInk.g * cov;
          const texB = paperColor.b * (1 - cov) + primaryInk.b * cov;
          writeBlendedPixel(dst, idx, bR, bG, bB, texR, texG, texB, p.blendMode, p.intensity);
        }
      }
      return;
    }

    case 'lineHatch': {
      const spacing = Math.max(2.5, p.scale * 4.2);
      const invSpacing = 1 / spacing;
      const aaMul = spacing * 0.85;
      const darkGain = 0.55 + p.density * 0.85;
      const crossEnable = p.density > 0.5;
      for (let y = 0; y < h; y++) {
        const cy = Math.floor(y * invSpacing);
        const ySin = y * sinA;
        const yCos = y * cosA;
        for (let x = 0; x < w; x++) {
          const idx = (y * w + x) * 4;
          if (src[idx + 3] === 0) continue;
          const bR = src[idx]! * inv255;
          const bG = src[idx + 1]! * inv255;
          const bB = src[idx + 2]! * inv255;
          const darkness = clamp01((1 - luminance(bR, bG, bB)) * darkGain);

          const jitter = (hash2D(Math.floor(x * invSpacing), cy, p.seed) - 0.5) * 0.06;
          const u = (x * cosA + ySin) * invSpacing + jitter;
          const dist1 = Math.abs(u - Math.floor(u) - 0.5) * 2;
          let cov = clamp01((darkness * 0.85 - dist1) * aaMul);

          if (crossEnable && darkness > 0.45) {
            const v = (-x * sinA + yCos) * invSpacing - jitter;
            const dist2 = Math.abs(v - Math.floor(v) - 0.5) * 2;
            const c2 = clamp01(((darkness - 0.35) * 0.85 - dist2) * aaMul);
            if (c2 > cov) cov = c2;
          }

          const texR = paperColor.r * (1 - cov) + primaryInk.r * cov;
          const texG = paperColor.g * (1 - cov) + primaryInk.g * cov;
          const texB = paperColor.b * (1 - cov) + primaryInk.b * cov;
          writeBlendedPixel(dst, idx, bR, bG, bB, texR, texG, texB, p.blendMode, p.intensity);
        }
      }
      return;
    }

    case 'dotDensity': {
      const cell = Math.max(3, p.scale * 5.2);
      const invCell = 1 / cell;
      const aaMul = cell * 0.9;
      const densityScale = 0.4 + p.density * 1.1;
      for (let y = 0; y < h; y++) {
        const ySin = y * sinA;
        const yCos = y * cosA;
        for (let x = 0; x < w; x++) {
          const idx = (y * w + x) * 4;
          if (src[idx + 3] === 0) continue;
          const bR = src[idx]! * inv255;
          const bG = src[idx + 1]! * inv255;
          const bB = src[idx + 2]! * inv255;
          const darkness = 1 - luminance(bR, bG, bB);
          const target = darkness * densityScale;

          const u = (x * cosA + ySin) * invCell;
          const v = (-x * sinA + yCos) * invCell;
          const cu = Math.floor(u);
          const cv = Math.floor(v);
          const fu = u - cu;
          const fv = v - cv;
          const dotRad = 0.16 + 0.28 * clamp01(target);
          const chanceLimit = target + 0.15;

          let maxCov = 0;
          for (let dv = -1; dv <= 1; dv++) {
            const nv = cv + dv;
            for (let du = -1; du <= 1; du++) {
              const nu = cu + du;
              const chance = hash2D(nu, nv, p.seed + 617);
              if (chance > chanceLimit) continue;
              const jx = 0.25 + 0.5 * hash2D(nu, nv, p.seed);
              const jy = 0.25 + 0.5 * hash2D(nu, nv, p.seed + 251);
              const ddx = fu - (du + jx);
              const ddy = fv - (dv + jy);
              const dist = Math.sqrt(ddx * ddx + ddy * ddy);
              const cov = clamp01((dotRad - dist) * aaMul + 0.5);
              if (cov > maxCov) maxCov = cov;
            }
          }

          const texR = paperColor.r * (1 - maxCov) + primaryInk.r * maxCov;
          const texG = paperColor.g * (1 - maxCov) + primaryInk.g * maxCov;
          const texB = paperColor.b * (1 - maxCov) + primaryInk.b * maxCov;
          writeBlendedPixel(dst, idx, bR, bG, bB, texR, texG, texB, p.blendMode, p.intensity);
        }
      }
      return;
    }
  }
}

/**
 * Apply an ordered stack of procedural PrintTextureLayer effects deterministically
 * onto a packed RGBA Uint8ClampedArray buffer (100% browser & Node compatible).
 * Does not mutate the caller's input buffer; returns a new Uint8ClampedArray.
 */
export function applyPrintTexturesToRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  layers: readonly PrintTextureLayerInput[]
): Uint8ClampedArray {
  const w = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
  const h = Number.isFinite(height) ? Math.max(1, Math.floor(height)) : 1;
  const expectedLength = w * h * 4;

  let current = new Uint8ClampedArray(expectedLength);
  current.set(rgba.subarray(0, expectedLength));

  if (!layers || layers.length === 0) {
    return current;
  }

  let scratch: Uint8ClampedArray | null = null;

  for (const rawLayer of layers) {
    if (!rawLayer || !rawLayer.visible) continue;
    const resolved = resolveLayerParams(rawLayer);
    if (resolved.intensity <= 0) continue;

    if (!scratch) {
      scratch = new Uint8ClampedArray(expectedLength);
    }
    scratch.set(current);
    processLayerInPlace(current, scratch, w, h, resolved);
    const tmp = current;
    current = scratch;
    scratch = tmp;
  }

  return current;
}
