import type { Point } from '@vector/core-doc';
import { createNoise2D, type NoiseFunction2D } from 'simplex-noise';

/**
 * Deterministic 32-bit PRNG (Mulberry32). Returns values in [0, 1).
 */
export function mulberry32(seed: number): () => number {
  let state = (Math.floor(Number.isFinite(seed) ? seed : 0) >>> 0) || 1;
  return function next(): number {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Mixes a numeric seed with an arbitrary salt string/number deterministically.
 */
export function hashSeed(seed: number, salt: string | number = 0): number {
  let h = (Math.floor(Number.isFinite(seed) ? seed : 0) ^ 0x811c9dc5) >>> 0;
  const s = String(salt);
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export class SeededRandom {
  private readonly rng: () => number;

  constructor(seed: number) {
    this.rng = mulberry32(seed);
  }

  next(): number {
    return this.rng();
  }

  range(min: number, max: number): number {
    return min + (max - min) * this.rng();
  }

  int(min: number, maxInclusive: number): number {
    const lo = Math.ceil(min);
    const hi = Math.floor(maxInclusive);
    if (hi <= lo) return lo;
    return Math.floor(lo + (hi - lo + 1) * this.rng());
  }

  chance(probability = 0.5): boolean {
    return this.rng() < probability;
  }

  pick<T>(items: readonly T[]): T {
    if (items.length === 0) {
      throw new Error('Cannot pick from an empty array');
    }
    return items[Math.floor(this.rng() * items.length)]!;
  }

  gaussian(mean = 0, stdDev = 1): number {
    const u1 = Math.max(1e-7, this.rng());
    const u2 = this.rng();
    const z0 = Math.sqrt(-2 * Math.log(u1)) * Math.cos(Math.PI * 2 * u2);
    return mean + z0 * stdDev;
  }
}

/**
 * Seeded 2D Simplex noise using `simplex-noise` + `mulberry32`.
 */
export function createSeededNoise2D(seed: number): NoiseFunction2D {
  return createNoise2D(mulberry32(seed));
}

/**
 * Classic seeded 2D gradient lattice Perlin noise returning approximately [-1, 1].
 */
export function createSeededPerlin2D(seed: number): NoiseFunction2D {
  const rng = mulberry32(hashSeed(seed, 'perlin'));
  const perm = new Uint8Array(512);
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) p[i] = i;
  for (let i = 255; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = p[i]!;
    p[i] = p[j]!;
    p[j] = tmp;
  }
  for (let i = 0; i < 512; i += 1) {
    perm[i] = p[i & 255]!;
  }

  const grad2: Array<[number, number]> = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [Math.SQRT1_2, Math.SQRT1_2],
    [-Math.SQRT1_2, Math.SQRT1_2],
    [Math.SQRT1_2, -Math.SQRT1_2],
    [-Math.SQRT1_2, -Math.SQRT1_2],
  ];

  const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);
  const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

  return (x: number, y: number): number => {
    const xi = Math.floor(x) & 255;
    const yi = Math.floor(y) & 255;
    const xf = x - Math.floor(x);
    const yf = y - Math.floor(y);
    const u = fade(xf);
    const v = fade(yf);

    const aa = perm[perm[xi]! + yi]! & 7;
    const ab = perm[perm[xi]! + yi + 1]! & 7;
    const ba = perm[perm[xi + 1]! + yi]! & 7;
    const bb = perm[perm[xi + 1]! + yi + 1]! & 7;

    const gAA = grad2[aa]!;
    const gBA = grad2[ba]!;
    const gAB = grad2[ab]!;
    const gBB = grad2[bb]!;

    const x1 = lerp(
      gAA[0] * xf + gAA[1] * yf,
      gBA[0] * (xf - 1) + gBA[1] * yf,
      u
    );
    const x2 = lerp(
      gAB[0] * xf + gAB[1] * (yf - 1),
      gBB[0] * (xf - 1) + gBB[1] * (yf - 1),
      u
    );
    return Math.max(-1, Math.min(1, lerp(x1, x2, v) * Math.SQRT2));
  };
}

export interface FbmOptions {
  octaves?: number;
  lacunarity?: number;
  gain?: number;
}

/**
 * Multi-octave Fractal Brownian Motion (fBm) normalized to [-1, 1].
 */
export function fbm2D(
  noise: NoiseFunction2D,
  x: number,
  y: number,
  options: FbmOptions = {}
): number {
  const octaves = Math.max(1, Math.min(8, Math.floor(options.octaves ?? 4)));
  const lacunarity = options.lacunarity ?? 2.0;
  const gain = options.gain ?? 0.5;

  let amplitude = 1;
  let frequency = 1;
  let sum = 0;
  let norm = 0;

  for (let i = 0; i < octaves; i += 1) {
    sum += amplitude * noise(x * frequency, y * frequency);
    norm += amplitude;
    frequency *= lacunarity;
    amplitude *= gain;
  }

  return norm > 0 ? sum / norm : 0;
}

/**
 * Divergence-free 2D curl vector from a scalar 2D noise field via central finite differences.
 */
export function curl2D(
  noise: NoiseFunction2D,
  x: number,
  y: number,
  eps = 0.002
): Point {
  const inv2Eps = 1 / (2 * eps);
  const dNdy = (noise(x, y + eps) - noise(x, y - eps)) * inv2Eps;
  const dNdx = (noise(x + eps, y) - noise(x - eps, y)) * inv2Eps;
  const vx = dNdy;
  const vy = -dNdx;
  const len = Math.hypot(vx, vy);
  if (len <= 1e-8) {
    return { x: 1, y: 0 };
  }
  return { x: vx / len, y: vy / len };
}
