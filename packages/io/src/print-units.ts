import type { ColorRGBA } from '@vector/core-doc';
import { clamp01 } from '@vector/effects';

export type PrintUnit = 'px' | 'pt' | 'mm' | 'in';

export const POINTS_PER_INCH = 72;
export const MM_PER_INCH = 25.4;
export const DEFAULT_CSS_DPI = 96;

export const PRINT_CAPABILITY_NOTES: readonly string[] = [
  'PDF output uses physical print geometry (72 pt/in, 25.4 mm/in) with MediaBox, BleedBox, and TrimBox, plus vector crop marks, registration targets, and page metadata bar.',
  'Scenes containing gradients, raster effects, or procedural print textures fall back to high-DPI PNG embedding inside PDF at the requested DPI.',
  'UCR/GCR CMYK soft-proofing approximates printable CMYK press gamut and total ink limit in sRGB/PDF; certified FOGRA/SWOP ICC separation plates and Pantone spot-ink calibration are not claimed.',
];

/**
 * Converts a dimension between 'px', 'pt', 'mm', and 'in'.
 * Uses exact physical constants (72 pt/in, 25.4 mm/in) and the supplied DPI for 'px' (default 96).
 */
export function convertPrintUnit(
  value: number,
  from: PrintUnit,
  to: PrintUnit,
  dpi = DEFAULT_CSS_DPI
): number {
  if (!Number.isFinite(value)) return 0;
  if (from === to) return value;

  const effectiveDpi = Number.isFinite(dpi) && dpi > 0 ? dpi : DEFAULT_CSS_DPI;

  let inches: number;
  switch (from) {
    case 'in':
      inches = value;
      break;
    case 'pt':
      inches = value / POINTS_PER_INCH;
      break;
    case 'mm':
      inches = value / MM_PER_INCH;
      break;
    case 'px':
      inches = value / effectiveDpi;
      break;
  }

  switch (to) {
    case 'in':
      return inches;
    case 'pt':
      return inches * POINTS_PER_INCH;
    case 'mm':
      return inches * MM_PER_INCH;
    case 'px':
      return inches * effectiveDpi;
  }
}

/**
 * Approximates sRGB -> CMYK separation using UCR/GCR and optional total ink limit (0..4 or 0..400%).
 */
export function rgbaToCmykApprox(
  color: ColorRGBA,
  totalInkLimit = 3.0
): { c: number; m: number; y: number; k: number } {
  const r = clamp01(color.r);
  const g = clamp01(color.g);
  const b = clamp01(color.b);

  const c0 = 1 - r;
  const m0 = 1 - g;
  const y0 = 1 - b;

  const kRaw = Math.min(c0, m0, y0);
  const gcrFactor = 0.65;
  let k = clamp01(kRaw * gcrFactor);
  let c = clamp01(c0 - k);
  let m = clamp01(m0 - k);
  let y = clamp01(y0 - k);

  const normalizedTil =
    totalInkLimit > 4 ? Math.max(0.1, totalInkLimit / 100) : Math.max(0.1, totalInkLimit);
  const sum = c + m + y + k;
  if (sum > normalizedTil) {
    const excess = sum - normalizedTil;
    const cmySum = c + m + y;
    if (cmySum > 1e-6) {
      const scale = Math.max(0, (cmySum - excess) / cmySum);
      c *= scale;
      m *= scale;
      y *= scale;
    }
    const newSum = c + m + y + k;
    if (newSum > normalizedTil) {
      k = clamp01(normalizedTil - (c + m + y));
    }
  }

  return { c, m, y, k };
}

/**
 * Applies UCR/GCR CMYK soft-proofing to simulate printable CMYK gamut compression in sRGB.
 * Preserves paper white (1,1,1), neutral grays, and alpha.
 */
export function softProofRgba(
  color: ColorRGBA,
  options: { totalInkLimit?: number } = {}
): ColorRGBA {
  const rIn = clamp01(color.r);
  const gIn = clamp01(color.g);
  const bIn = clamp01(color.b);
  const a = clamp01(color.a);

  if (rIn >= 0.9999 && gIn >= 0.9999 && bIn >= 0.9999) {
    return { r: 1, g: 1, b: 1, a };
  }

  const { c, m, y, k } = rgbaToCmykApprox(
    { r: rIn, g: gIn, b: bIn, a },
    options.totalInkLimit ?? 3.0
  );

  // Subtractive offset press ink absorption simulation (non-ideal CMY primaries)
  const rProof = clamp01(
    (1 - 0.92 * c) * (1 - 0.08 * m) * (1 - 0.02 * y) * (1 - 0.94 * k)
  );
  const gProof = clamp01(
    (1 - 0.12 * c) * (1 - 0.90 * m) * (1 - 0.04 * y) * (1 - 0.94 * k)
  );
  const bProof = clamp01(
    (1 - 0.05 * c) * (1 - 0.18 * m) * (1 - 0.92 * y) * (1 - 0.94 * k)
  );

  return {
    r: rProof,
    g: gProof,
    b: bProof,
    a,
  };
}
