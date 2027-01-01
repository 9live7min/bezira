import { describe, expect, it } from 'vitest';
import type { BlendMode, PrintTextureKind, PrintTextureLayer } from '@vector/core-doc';
import {
  PRINT_TEXTURE_CATALOG,
  PRINT_TEXTURE_KINDS,
  applyPrintTexturesToRgba,
  createDefaultPrintTextureLayer,
} from '../index.js';

function createGradientTestImage(width: number, height: number): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const u = x / Math.max(1, width - 1);
      const v = y / Math.max(1, height - 1);
      // Smooth ramp + colored shapes so tonal, edge, and channel effects are all exercised
      buf[idx] = Math.round((0.15 + 0.8 * u) * 255);
      buf[idx + 1] = Math.round((0.2 + 0.65 * (1 - v)) * 255);
      buf[idx + 2] = Math.round((0.25 + 0.6 * v) * 255);
      buf[idx + 3] = 255;
    }
  }
  return buf;
}

function bufferDiffSum(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff += Math.abs(a[i]! - b[i]!);
  }
  return diff;
}

describe('@vector/effects P2 — 13.2 procedural print textures', () => {
  const ALL_13_KINDS: PrintTextureKind[] = [
    'paper',
    'filmGrain',
    'halftone',
    'screenprint',
    'overprint',
    'colorSeparation',
    'dither',
    'pixelate',
    'noise',
    'photocopy',
    'etching',
    'lineHatch',
    'dotDensity',
  ];

  it('exports complete catalog metadata for all 13 print texture kinds', () => {
    expect(PRINT_TEXTURE_CATALOG).toHaveLength(13);
    expect(PRINT_TEXTURE_KINDS).toEqual(ALL_13_KINDS);
    for (const kind of ALL_13_KINDS) {
      const layer = createDefaultPrintTextureLayer(kind);
      expect(layer.kind).toBe(kind);
      expect(layer.visible).toBe(true);
      expect(layer.intensity).toBeGreaterThan(0);
    }
  });

  it('applies all 13 procedural print textures deterministically and non-destructively', () => {
    const w = 32;
    const h = 32;
    const source = createGradientTestImage(w, h);
    const sourceCopy = new Uint8ClampedArray(source);

    for (const kind of ALL_13_KINDS) {
      const layer: PrintTextureLayer = createDefaultPrintTextureLayer(kind, {
        scale: 2,
        density: 0.6,
        intensity: 0.85,
        angle: 35,
        seed: 42,
      });

      const out1 = applyPrintTexturesToRgba(source, w, h, [layer]);
      const out2 = applyPrintTexturesToRgba(source, w, h, [layer]);

      // Does not mutate input buffer
      expect(bufferDiffSum(source, sourceCopy)).toBe(0);
      // Output dimensions match and processing actually modifies pixels
      expect(out1.length).toBe(source.length);
      expect(bufferDiffSum(out1, source)).toBeGreaterThan(500);
      // Bit-for-bit seed reproducibility
      expect(bufferDiffSum(out1, out2)).toBe(0);
    }
  });

  it('preserves transparent pixels and skips invisible or zero-intensity layers', () => {
    const w = 16;
    const h = 16;
    const source = createGradientTestImage(w, h);
    // Punch a transparent hole at (0, 0)
    source[0] = 0;
    source[1] = 0;
    source[2] = 0;
    source[3] = 0;

    const hidden = createDefaultPrintTextureLayer('halftone', { visible: false });
    const zeroIntensity = createDefaultPrintTextureLayer('noise', { intensity: 0 });
    const unchanged = applyPrintTexturesToRgba(source, w, h, [hidden, zeroIntensity]);
    expect(bufferDiffSum(unchanged, source)).toBe(0);

    const active = applyPrintTexturesToRgba(source, w, h, [
      createDefaultPrintTextureLayer('etching', { intensity: 0.8 }),
    ]);
    expect(active[0]).toBe(0);
    expect(active[1]).toBe(0);
    expect(active[2]).toBe(0);
    expect(active[3]).toBe(0);
  });

  it('responds to seed, scale, density, intensity, angle, and inkColors', () => {
    const w = 28;
    const h = 28;
    const source = createGradientTestImage(w, h);

    // Seed sensitivity on stochastic textures
    for (const kind of ['paper', 'filmGrain', 'noise', 'photocopy', 'dotDensity', 'dither'] as const) {
      const a = applyPrintTexturesToRgba(source, w, h, [
        createDefaultPrintTextureLayer(kind, { seed: 1, intensity: 0.8 }),
      ]);
      const b = applyPrintTexturesToRgba(source, w, h, [
        createDefaultPrintTextureLayer(kind, { seed: 999, intensity: 0.8 }),
      ]);
      expect(bufferDiffSum(a, b)).toBeGreaterThan(0);
    }

    // Scale & angle sensitivity on geometric screens
    const htSmall = applyPrintTexturesToRgba(source, w, h, [
      createDefaultPrintTextureLayer('halftone', { scale: 1, angle: 15, intensity: 0.9 }),
    ]);
    const htLarge = applyPrintTexturesToRgba(source, w, h, [
      createDefaultPrintTextureLayer('halftone', { scale: 3, angle: 15, intensity: 0.9 }),
    ]);
    const htRotated = applyPrintTexturesToRgba(source, w, h, [
      createDefaultPrintTextureLayer('halftone', { scale: 3, angle: 60, intensity: 0.9 }),
    ]);
    expect(bufferDiffSum(htSmall, htLarge)).toBeGreaterThan(200);
    expect(bufferDiffSum(htLarge, htRotated)).toBeGreaterThan(200);

    // Density & inkColors sensitivity
    const hatchLight = applyPrintTexturesToRgba(source, w, h, [
      createDefaultPrintTextureLayer('lineHatch', {
        density: 0.2,
        inkColors: [{ r: 0.9, g: 0.1, b: 0.1, a: 1 }],
      }),
    ]);
    const hatchDense = applyPrintTexturesToRgba(source, w, h, [
      createDefaultPrintTextureLayer('lineHatch', {
        density: 0.9,
        inkColors: [{ r: 0.1, g: 0.2, b: 0.9, a: 1 }],
      }),
    ]);
    expect(bufferDiffSum(hatchLight, hatchDense)).toBeGreaterThan(500);
  });

  it('supports MULTIPLY, SCREEN, OVERLAY, NORMAL, and DARKEN blend modes and multi-layer stacks', () => {
    const w = 20;
    const h = 20;
    const source = createGradientTestImage(w, h);
    const modes: BlendMode[] = ['MULTIPLY', 'SCREEN', 'OVERLAY', 'NORMAL', 'DARKEN'];
    const outputs = modes.map((blendMode) =>
      applyPrintTexturesToRgba(source, w, h, [
        createDefaultPrintTextureLayer('halftone', { blendMode, intensity: 0.8 }),
      ])
    );

    // Distinct blend modes yield distinct composited results
    expect(bufferDiffSum(outputs[0]!, outputs[1]!)).toBeGreaterThan(500); // MULTIPLY vs SCREEN
    expect(bufferDiffSum(outputs[1]!, outputs[3]!)).toBeGreaterThan(500); // SCREEN vs NORMAL
    expect(bufferDiffSum(outputs[2]!, outputs[4]!)).toBeGreaterThan(500); // OVERLAY vs DARKEN

    // Multi-layer sequential stacking
    const stacked = applyPrintTexturesToRgba(source, w, h, [
      createDefaultPrintTextureLayer('overprint', { intensity: 0.6, blendMode: 'MULTIPLY' }),
      createDefaultPrintTextureLayer('paper', { intensity: 0.4, blendMode: 'MULTIPLY' }),
      createDefaultPrintTextureLayer('filmGrain', { intensity: 0.35, blendMode: 'OVERLAY' }),
    ]);
    expect(stacked.length).toBe(source.length);
    expect(bufferDiffSum(stacked, source)).toBeGreaterThan(500);
  });

  it('reuses cached scalar fields when changing ink or base color on paper/filmGrain/noise textures', () => {
    const w = 256;
    const h = 256;
    const srcA = createGradientTestImage(w, h);
    const srcB = new Uint8ClampedArray(srcA.length);
    for (let i = 0; i < srcB.length; i += 4) {
      srcB[i] = 20;
      srcB[i + 1] = 140;
      srcB[i + 2] = 240;
      srcB[i + 3] = 255;
    }

    // Warm paper field cache for (256x256, scale=2, density=0.55, angle=25, seed=7)
    const first = applyPrintTexturesToRgba(srcA, w, h, [
      createDefaultPrintTextureLayer('paper', {
        seed: 7,
        inkColors: [{ r: 0.96, g: 0.94, b: 0.89, a: 1 }],
      }),
    ]);

    // Rapid inkColor + fillColor sweep should be deterministic and fast (cached field)
    const t0 = Date.now();
    let last = first;
    for (let k = 0; k < 20; k += 1) {
      last = applyPrintTexturesToRgba(srcB, w, h, [
        createDefaultPrintTextureLayer('paper', {
          seed: 7,
          inkColors: [{ r: k / 20, g: 0.5, b: 1 - k / 20, a: 1 }],
        }),
      ]);
    }
    const elapsedMs = Date.now() - t0;
    expect(bufferDiffSum(first, last)).toBeGreaterThan(10000);
    // 20 frames of 256x256 paper recoloring should complete well under 150ms total (<7.5ms/frame)
    expect(elapsedMs).toBeLessThan(150);

    // Determinism check: repeating initial params produces identical bytes
    const repeat = applyPrintTexturesToRgba(srcA, w, h, [
      createDefaultPrintTextureLayer('paper', {
        seed: 7,
        inkColors: [{ r: 0.96, g: 0.94, b: 0.89, a: 1 }],
      }),
    ]);
    expect(bufferDiffSum(first, repeat)).toBe(0);
  });
});
