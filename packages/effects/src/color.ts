import type { ColorRGBA } from '@vector/core-doc';
import {
  formatHex,
  formatHex8,
  hsl as toCuloriHsl,
  hsv as toCuloriHsv,
  interpolate as culoriInterpolate,
  oklab as toCuloriOklab,
  oklch as toCuloriOklch,
  parse as culoriParse,
  rgb as toCuloriRgb,
  toGamut,
  wcagContrast,
  type CuloriColor,
  type CuloriRgb,
} from 'culori';

export interface ColorHSLA {
  /** Hue in degrees [0, 360) */
  h: number;
  /** Saturation [0, 1] */
  s: number;
  /** Lightness [0, 1] */
  l: number;
  /** Alpha [0, 1] */
  a: number;
}

export interface ColorHSVA {
  /** Hue in degrees [0, 360) */
  h: number;
  /** Saturation [0, 1] */
  s: number;
  /** Value [0, 1] */
  v: number;
  /** Alpha [0, 1] */
  a: number;
}

export interface ColorOKLab {
  /** Perceptual lightness [0, 1] */
  l: number;
  /** Green-red opponent axis */
  a: number;
  /** Blue-yellow opponent axis */
  b: number;
  /** Alpha [0, 1] */
  alpha: number;
}

export interface ColorOKLCH {
  /** Perceptual lightness [0, 1] */
  l: number;
  /** Chroma >= 0 */
  c: number;
  /** Hue in degrees [0, 360) */
  h: number;
  /** Alpha [0, 1] */
  alpha: number;
}

export type WcagLevel = 'AAA' | 'AA' | 'AA_LARGE' | 'FAIL';

export type InterpolationSpace = 'srgb' | 'oklab' | 'oklch';

const gamutMapToSrgb = toGamut('rgb', 'oklch');

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function normalizeHue(hue: number | undefined): number {
  if (hue === undefined || !Number.isFinite(hue)) return 0;
  const wrapped = ((hue % 360) + 360) % 360;
  return wrapped === 360 ? 0 : wrapped;
}

export function normalizeColorRGBA(c: ColorRGBA): ColorRGBA {
  return {
    r: clamp01(c.r),
    g: clamp01(c.g),
    b: clamp01(c.b),
    a: clamp01(c.a),
  };
}

function toCuloriInputRgb(c: ColorRGBA): CuloriRgb {
  const n = normalizeColorRGBA(c);
  return {
    mode: 'rgb',
    r: n.r,
    g: n.g,
    b: n.b,
    alpha: n.a,
  };
}

function culoriToRgba(color: CuloriColor): ColorRGBA {
  const rawRgb = toCuloriRgb(color);
  if (!rawRgb) {
    return { r: 0, g: 0, b: 0, a: 1 };
  }

  const eps = 1e-6;
  const nearInGamut =
    rawRgb.r >= -eps &&
    rawRgb.r <= 1 + eps &&
    rawRgb.g >= -eps &&
    rawRgb.g <= 1 + eps &&
    rawRgb.b >= -eps &&
    rawRgb.b <= 1 + eps;

  const resolved = nearInGamut ? rawRgb : (gamutMapToSrgb(color) ?? rawRgb);
  const alpha = resolved.alpha ?? color.alpha ?? 1;

  return {
    r: clamp01(resolved.r),
    g: clamp01(resolved.g),
    b: clamp01(resolved.b),
    a: clamp01(alpha),
  };
}

/**
 * Parse CSS / HEX / functional color strings into normalized sRGB ColorRGBA.
 * Supports #rgb, #rgba, #rrggbb, #rrggbbaa, rgb(), rgba(), hsl(), hsla(), oklab(), oklch(), and CSS named colors.
 */
export function parseColor(input: string): ColorRGBA | null {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (trimmed.length === 0) return null;

  const parsed = culoriParse(trimmed);
  if (!parsed) return null;

  const rgbVal = toCuloriRgb(parsed);
  if (!rgbVal) return null;

  if (
    !Number.isFinite(rgbVal.r) ||
    !Number.isFinite(rgbVal.g) ||
    !Number.isFinite(rgbVal.b)
  ) {
    return null;
  }

  return culoriToRgba(parsed);
}

/**
 * Convert a ColorRGBA to lowercase HEX string (#rrggbb or #rrggbbaa).
 */
export function rgbaToHex(c: ColorRGBA, includeAlpha = false): string {
  const input = toCuloriInputRgb(c);
  if (includeAlpha) {
    return formatHex8(input) ?? '#000000ff';
  }
  return formatHex(input) ?? '#000000';
}

export function rgbaToCssRgb(c: ColorRGBA): string {
  const n = normalizeColorRGBA(c);
  const r = Math.round(n.r * 255);
  const g = Math.round(n.g * 255);
  const b = Math.round(n.b * 255);
  if (n.a >= 1 - 1e-4) {
    return `rgb(${r}, ${g}, ${b})`;
  }
  const alpha = Number(n.a.toFixed(4));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function rgbaToHsla(c: ColorRGBA): ColorHSLA {
  const n = normalizeColorRGBA(c);
  const converted = toCuloriHsl(toCuloriInputRgb(n));
  return {
    h: normalizeHue(converted?.h),
    s: clamp01(converted?.s ?? 0),
    l: clamp01(converted?.l ?? 0),
    a: n.a,
  };
}

export function hslaToRgba(c: ColorHSLA): ColorRGBA {
  return culoriToRgba({
    mode: 'hsl',
    h: normalizeHue(c.h),
    s: clamp01(c.s),
    l: clamp01(c.l),
    alpha: clamp01(c.a),
  });
}

export function rgbaToHsva(c: ColorRGBA): ColorHSVA {
  const n = normalizeColorRGBA(c);
  const converted = toCuloriHsv(toCuloriInputRgb(n));
  return {
    h: normalizeHue(converted?.h),
    s: clamp01(converted?.s ?? 0),
    v: clamp01(converted?.v ?? 0),
    a: n.a,
  };
}

export function hsvaToRgba(c: ColorHSVA): ColorRGBA {
  return culoriToRgba({
    mode: 'hsv',
    h: normalizeHue(c.h),
    s: clamp01(c.s),
    v: clamp01(c.v),
    alpha: clamp01(c.a),
  });
}

export function rgbaToOklab(c: ColorRGBA): ColorOKLab {
  const n = normalizeColorRGBA(c);
  const converted = toCuloriOklab(toCuloriInputRgb(n));
  return {
    l: converted?.l ?? 0,
    a: converted?.a ?? 0,
    b: converted?.b ?? 0,
    alpha: n.a,
  };
}

export function oklabToRgba(c: ColorOKLab): ColorRGBA {
  return culoriToRgba({
    mode: 'oklab',
    l: Number.isFinite(c.l) ? c.l : 0,
    a: Number.isFinite(c.a) ? c.a : 0,
    b: Number.isFinite(c.b) ? c.b : 0,
    alpha: clamp01(c.alpha),
  });
}

export function rgbaToOklch(c: ColorRGBA): ColorOKLCH {
  const n = normalizeColorRGBA(c);
  const converted = toCuloriOklch(toCuloriInputRgb(n));
  const chroma = converted?.c ?? 0;
  return {
    l: converted?.l ?? 0,
    c: chroma < 1e-7 ? 0 : chroma,
    h: chroma < 1e-7 ? 0 : normalizeHue(converted?.h),
    alpha: n.a,
  };
}

export function oklchToRgba(c: ColorOKLCH): ColorRGBA {
  const chroma = Number.isFinite(c.c) ? Math.max(0, c.c) : 0;
  return culoriToRgba({
    mode: 'oklch',
    l: Number.isFinite(c.l) ? c.l : 0,
    c: chroma,
    h: chroma === 0 ? undefined : normalizeHue(c.h),
    alpha: clamp01(c.alpha),
  });
}

/**
 * Compute WCAG 2.x contrast ratio between foreground and background colors (1..21).
 * Composites semi-transparent foreground over background before measuring luminance.
 */
export function wcagContrastRatio(fg: ColorRGBA, bg: ColorRGBA): number {
  const fgNorm = normalizeColorRGBA(fg);
  const bgNorm = normalizeColorRGBA(bg);

  const effectiveFg: ColorRGBA =
    fgNorm.a < 1
      ? {
          r: fgNorm.r * fgNorm.a + bgNorm.r * (1 - fgNorm.a),
          g: fgNorm.g * fgNorm.a + bgNorm.g * (1 - fgNorm.a),
          b: fgNorm.b * fgNorm.a + bgNorm.b * (1 - fgNorm.a),
          a: 1,
        }
      : fgNorm;

  const ratio = wcagContrast(
    toCuloriInputRgb({ ...effectiveFg, a: 1 }),
    toCuloriInputRgb({ ...bgNorm, a: 1 })
  );
  return Number.isFinite(ratio) ? ratio : 1;
}

/**
 * Classify a WCAG contrast ratio into AAA (>=7), AA (>=4.5), AA_LARGE (>=3), or FAIL (<3).
 */
export function wcagLevel(ratio: number): WcagLevel {
  if (!Number.isFinite(ratio) || ratio < 3) return 'FAIL';
  if (ratio >= 7) return 'AAA';
  if (ratio >= 4.5) return 'AA';
  return 'AA_LARGE';
}

/**
 * Interpolate between two RGBA colors in the specified perceptual or linear color space.
 */
export function interpolateColors(
  a: ColorRGBA,
  b: ColorRGBA,
  t: number,
  space: InterpolationSpace = 'oklab'
): ColorRGBA {
  const clampedT = clamp01(t);
  const aNorm = normalizeColorRGBA(a);
  const bNorm = normalizeColorRGBA(b);

  if (clampedT <= 0) return aNorm;
  if (clampedT >= 1) return bNorm;

  const mode = space === 'srgb' ? 'rgb' : space;
  const interpolator = culoriInterpolate(
    [toCuloriInputRgb(aNorm), toCuloriInputRgb(bNorm)],
    mode
  );
  const sample = interpolator(clampedT);
  return culoriToRgba(sample);
}
