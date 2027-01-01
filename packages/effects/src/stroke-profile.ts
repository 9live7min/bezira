import type { StrokeWidthSample } from '@vector/core-doc';
import { clamp01 } from './color.js';

export type StrokeProfileInterpolation = 'cubic' | 'linear';

/**
 * Sort, clamp offsets to [0, 1], sanitize widthFactor >= 0, and merge duplicate offsets.
 */
export function normalizeStrokeWidthProfile(
  profile: readonly StrokeWidthSample[] | undefined
): StrokeWidthSample[] {
  if (!profile || profile.length === 0) return [];

  const cleaned = profile
    .filter(
      (s) =>
        s !== undefined &&
        s !== null &&
        Number.isFinite(s.offset) &&
        Number.isFinite(s.widthFactor)
    )
    .map((s) => ({
      offset: clamp01(s.offset),
      widthFactor: Math.max(0, s.widthFactor),
    }))
    .sort((a, b) => a.offset - b.offset);

  if (cleaned.length <= 1) return cleaned;

  const merged: StrokeWidthSample[] = [cleaned[0]!];
  for (let i = 1; i < cleaned.length; i++) {
    const curr = cleaned[i]!;
    const prev = merged[merged.length - 1]!;
    if (Math.abs(curr.offset - prev.offset) <= 1e-7) {
      // Average duplicate offset samples to preserve monotonicity without zero division
      merged[merged.length - 1] = {
        offset: prev.offset,
        widthFactor: (prev.widthFactor + curr.widthFactor) * 0.5,
      };
    } else {
      merged.push(curr);
    }
  }
  return merged;
}

function computePchipSlopes(samples: readonly StrokeWidthSample[]): number[] {
  const n = samples.length;
  const slopes = new Array<number>(n).fill(0);
  if (n < 2) return slopes;

  const h = new Array<number>(n - 1);
  const d = new Array<number>(n - 1);

  for (let i = 0; i < n - 1; i++) {
    const dx = samples[i + 1]!.offset - samples[i]!.offset;
    h[i] = dx;
    d[i] = dx > 1e-9 ? (samples[i + 1]!.widthFactor - samples[i]!.widthFactor) / dx : 0;
  }

  if (n === 2) {
    slopes[0] = d[0]!;
    slopes[1] = d[0]!;
    return slopes;
  }

  for (let i = 1; i < n - 1; i++) {
    const dPrev = d[i - 1]!;
    const dCurr = d[i]!;
    if (dPrev === 0 || dCurr === 0 || dPrev * dCurr <= 0) {
      slopes[i] = 0;
    } else {
      const hPrev = h[i - 1]!;
      const hCurr = h[i]!;
      const w1 = 2 * hCurr + hPrev;
      const w2 = hCurr + 2 * hPrev;
      slopes[i] = (w1 + w2) / (w1 / dPrev + w2 / dCurr);
    }
  }

  // Endpoint 0
  const h0 = h[0]!;
  const h1 = h[1]!;
  const d0 = d[0]!;
  const d1 = d[1]!;
  let m0 = h0 + h1 > 1e-9 ? ((2 * h0 + h1) * d0 - h0 * d1) / (h0 + h1) : d0;
  if (Math.sign(m0) !== Math.sign(d0)) {
    m0 = 0;
  } else if (Math.sign(d0) !== Math.sign(d1) && Math.abs(m0) > Math.abs(3 * d0)) {
    m0 = 3 * d0;
  }
  slopes[0] = m0;

  // Endpoint n - 1
  const hLast = h[n - 2]!;
  const hPrevLast = h[n - 3]!;
  const dLast = d[n - 2]!;
  const dPrevLast = d[n - 3]!;
  let mLast =
    hLast + hPrevLast > 1e-9
      ? ((2 * hLast + hPrevLast) * dLast - hLast * dPrevLast) / (hLast + hPrevLast)
      : dLast;
  if (Math.sign(mLast) !== Math.sign(dLast)) {
    mLast = 0;
  } else if (
    Math.sign(dLast) !== Math.sign(dPrevLast) &&
    Math.abs(mLast) > Math.abs(3 * dLast)
  ) {
    mLast = 3 * dLast;
  }
  slopes[n - 1] = mLast;

  return slopes;
}

/**
 * Sample variable stroke width at normalized path parameter t in [0, 1].
 * Uses monotone PCHIP cubic Hermite interpolation by default (exact linear for 2 points,
 * C1 smooth and overshoot-free for 3+ points), or piecewise linear when specified.
 */
export function sampleStrokeWidthAt(
  profile: StrokeWidthSample[] | undefined,
  t: number,
  baseWidth: number,
  mode: StrokeProfileInterpolation = 'cubic'
): number {
  const safeBase = Number.isFinite(baseWidth) && baseWidth > 0 ? baseWidth : 0;
  if (safeBase === 0) return 0;

  const samples = normalizeStrokeWidthProfile(profile);
  if (samples.length === 0) return safeBase;
  if (samples.length === 1) return safeBase * samples[0]!.widthFactor;

  const pos = clamp01(t);
  const first = samples[0]!;
  if (pos <= first.offset) return safeBase * first.widthFactor;

  const last = samples[samples.length - 1]!;
  if (pos >= last.offset) return safeBase * last.widthFactor;

  let segIndex = 0;
  for (let i = 0; i < samples.length - 1; i++) {
    if (pos <= samples[i + 1]!.offset) {
      segIndex = i;
      break;
    }
  }

  const p0 = samples[segIndex]!;
  const p1 = samples[segIndex + 1]!;
  const dx = p1.offset - p0.offset;
  if (dx <= 1e-9) return safeBase * p1.widthFactor;

  const s = (pos - p0.offset) / dx;

  if (mode === 'linear' || samples.length === 2) {
    const factor = p0.widthFactor * (1 - s) + p1.widthFactor * s;
    return safeBase * Math.max(0, factor);
  }

  const slopes = computePchipSlopes(samples);
  const m0 = slopes[segIndex]!;
  const m1 = slopes[segIndex + 1]!;

  const s2 = s * s;
  const s3 = s2 * s;
  const h00 = 2 * s3 - 3 * s2 + 1;
  const h10 = s3 - 2 * s2 + s;
  const h01 = -2 * s3 + 3 * s2;
  const h11 = s3 - s2;

  const factor =
    h00 * p0.widthFactor +
    h10 * dx * m0 +
    h01 * p1.widthFactor +
    h11 * dx * m1;

  return safeBase * Math.max(0, factor);
}

/**
 * Sample an evenly spaced array of stroke widths along [0, 1] for outline expansion.
 */
export function sampleStrokeProfileCurve(
  profile: StrokeWidthSample[] | undefined,
  baseWidth: number,
  sampleCount: number,
  mode: StrokeProfileInterpolation = 'cubic'
): number[] {
  const count = Number.isFinite(sampleCount) ? Math.max(2, Math.floor(sampleCount)) : 2;
  const result = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    result[i] = sampleStrokeWidthAt(profile, t, baseWidth, mode);
  }
  return result;
}
