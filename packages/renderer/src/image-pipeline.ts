import type {
  ImageAdjustments,
  Point,
  PrintTextureLayer,
} from '@vector/core-doc';
import {
  applyPrintTexturesToRgba,
  softProofRgba as effectsSoftProofRgba,
  type SoftProofOptions as EffectsSoftProofOptions,
} from '@vector/effects';

export interface SoftProofOptions extends EffectsSoftProofOptions {
  enabled: boolean;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  if (v <= 0) return 0;
  if (v >= 1) return 1;
  return v;
}

function clampByte(v: number): number {
  if (!Number.isFinite(v)) return 0;
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return Math.round(v);
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgb(c: number): number {
  if (c <= 0) return 0;
  if (c >= 1) return 1;
  return c <= 0.0031308
    ? 12.92 * c
    : clamp01(1.055 * Math.pow(c, 1 / 2.4) - 0.055);
}

function isIdentityCurve(points: readonly Point[] | undefined): boolean {
  if (!points || points.length === 0) return true;
  if (points.length === 2) {
    const p0 = points[0]!;
    const p1 = points[1]!;
    return (
      Math.abs(p0.x) < 1e-4 &&
      Math.abs(p0.y) < 1e-4 &&
      Math.abs(p1.x - 1) < 1e-4 &&
      Math.abs(p1.y - 1) < 1e-4
    );
  }
  return points.every((p) => Math.abs(p.x - p.y) < 1e-4);
}

function buildCurveLut(points: readonly Point[] | undefined): Float32Array | null {
  if (isIdentityCurve(points) || !points || points.length === 0) {
    return null;
  }

  const sorted = points
    .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
    .map((p) => ({ x: clamp01(p.x), y: clamp01(p.y) }))
    .sort((a, b) => a.x - b.x);

  if (sorted.length === 0) return null;

  // Deduplicate nearly coincident x coordinates
  const pts: Point[] = [sorted[0]!];
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = pts[pts.length - 1]!;
    const curr = sorted[i]!;
    if (curr.x - prev.x > 1e-4) {
      pts.push(curr);
    } else {
      pts[pts.length - 1] = curr;
    }
  }

  const lut = new Float32Array(256);

  if (pts.length === 1) {
    lut.fill(pts[0]!.y);
    return lut;
  }

  // Monotone PCHIP tangents for smooth overshoot-free tone curves
  const n = pts.length;
  const dx = new Float32Array(n - 1);
  const slopes = new Float32Array(n - 1);
  for (let i = 0; i < n - 1; i += 1) {
    dx[i] = pts[i + 1]!.x - pts[i]!.x;
    slopes[i] = (pts[i + 1]!.y - pts[i]!.y) / Math.max(1e-5, dx[i]!);
  }

  const tangents = new Float32Array(n);
  if (n === 2) {
    tangents[0] = slopes[0]!;
    tangents[1] = slopes[0]!;
  } else {
    tangents[0] = slopes[0]!;
    tangents[n - 1] = slopes[n - 2]!;
    for (let i = 1; i < n - 1; i += 1) {
      const s0 = slopes[i - 1]!;
      const s1 = slopes[i]!;
      if (s0 * s1 <= 0) {
        tangents[i] = 0;
      } else {
        const w1 = 2 * dx[i]! + dx[i - 1]!;
        const w2 = dx[i]! + 2 * dx[i - 1]!;
        tangents[i] = (w1 + w2) / (w1 / s0 + w2 / s1);
      }
    }
  }

  for (let i = 0; i < 256; i += 1) {
    const x = i / 255;
    if (x <= pts[0]!.x) {
      lut[i] = pts[0]!.y;
      continue;
    }
    if (x >= pts[n - 1]!.x) {
      lut[i] = pts[n - 1]!.y;
      continue;
    }

    let seg = 0;
    for (let j = 0; j < n - 1; j += 1) {
      if (x <= pts[j + 1]!.x) {
        seg = j;
        break;
      }
    }

    const h = Math.max(1e-5, dx[seg]!);
    const t = (x - pts[seg]!.x) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;

    lut[i] = clamp01(
      h00 * pts[seg]!.y +
        h10 * h * tangents[seg]! +
        h01 * pts[seg + 1]!.y +
        h11 * h * tangents[seg + 1]!
    );
  }

  return lut;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) * 0.5;
  if (max === min) {
    return [0, 0, l];
  }
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) {
    h = (g - b) / d + (g < b ? 6 : 0);
  } else if (max === g) {
    h = (b - r) / d + 2;
  } else {
    h = (r - g) / d + 4;
  }
  return [h * 60, s, l];
}

function hue2rgb(p: number, q: number, tIn: number): number {
  let t = tIn;
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

function hslToRgb(
  hDeg: number,
  s: number,
  l: number
): [number, number, number] {
  if (s <= 1e-6) {
    return [l, l, l];
  }
  const h = (((hDeg % 360) + 360) % 360) / 360;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    hue2rgb(p, q, h + 1 / 3),
    hue2rgb(p, q, h),
    hue2rgb(p, q, h - 1 / 3),
  ];
}

export function hasActiveImageAdjustments(
  adjustments: ImageAdjustments | undefined
): boolean {
  if (!adjustments) return false;
  if (Math.abs(adjustments.exposure || 0) > 1e-4) return true;
  if (Math.abs(adjustments.contrast || 0) > 1e-4) return true;
  if (Math.abs(adjustments.hue || 0) > 1e-4) return true;
  if (Math.abs(adjustments.saturation || 0) > 1e-4) return true;
  if (Math.abs(adjustments.temperature || 0) > 1e-4) return true;
  if (Math.abs(adjustments.tint || 0) > 1e-4) return true;
  if (adjustments.grayscale) return true;
  if (Math.abs(adjustments.sharpen || 0) > 1e-4) return true;

  const lv = adjustments.levels;
  if (
    lv &&
    (Math.abs(lv.black || 0) > 1e-4 ||
      Math.abs((lv.gamma ?? 1) - 1) > 1e-4 ||
      Math.abs((lv.white ?? 1) - 1) > 1e-4)
  ) {
    return true;
  }

  const cv = adjustments.curves;
  if (
    cv &&
    (!isIdentityCurve(cv.master) ||
      !isIdentityCurve(cv.r) ||
      !isIdentityCurve(cv.g) ||
      !isIdentityCurve(cv.b))
  ) {
    return true;
  }

  return false;
}

export function hasActivePrintTextures(
  printTextures: readonly PrintTextureLayer[] | undefined
): boolean {
  if (!printTextures || printTextures.length === 0) return false;
  return printTextures.some((l) => l && l.visible && l.intensity > 0);
}

function applySharpenPass(
  buf: Uint8ClampedArray,
  w: number,
  h: number,
  sharpenAmount: number
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(buf.length);
  out.set(buf);
  if (w < 3 || h < 3 || sharpenAmount <= 0) {
    return out;
  }

  const k = clamp01(sharpenAmount) * 0.4;
  const centerWeight = 1 + 4 * k;

  for (let y = 1; y < h - 1; y += 1) {
    for (let x = 1; x < w - 1; x += 1) {
      const idx = (y * w + x) * 4;
      const a = buf[idx + 3]!;
      if (a === 0) continue;

      const up = ((y - 1) * w + x) * 4;
      const down = ((y + 1) * w + x) * 4;
      const left = (y * w + (x - 1)) * 4;
      const right = (y * w + (x + 1)) * 4;

      for (let ch = 0; ch < 3; ch += 1) {
        const val =
          centerWeight * buf[idx + ch]! -
          k *
            (buf[up + ch]! +
              buf[down + ch]! +
              buf[left + ch]! +
              buf[right + ch]!);
        out[idx + ch] = clampByte(val);
      }
    }
  }

  return out;
}

/**
 * CMYK UCR/GCR soft-proof preview + optional out-of-gamut highlight
 * powered by @vector/effects `softProofRgba`.
 */
export function softProofRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options?: SoftProofOptions
): Uint8ClampedArray {
  if (options && options.enabled === false) {
    const w = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
    const h = Number.isFinite(height) ? Math.max(1, Math.floor(height)) : 1;
    const copy = new Uint8ClampedArray(w * h * 4);
    copy.set(rgba.subarray(0, copy.length));
    return copy;
  }

  const rawTac = options?.totalInkLimit;
  const normalizedTac =
    rawTac !== undefined && Number.isFinite(rawTac)
      ? rawTac > 4
        ? rawTac / 100
        : rawTac
      : undefined;

  return effectsSoftProofRgba(rgba, width, height, {
    ...options,
    ...(normalizedTac !== undefined ? { totalInkLimit: normalizedTac } : {}),
  });
}

/**
 * Pure browser-and-Node-safe pixel processor applying non-destructive ImageAdjustments
 * followed by Section 13.2 procedural PrintTextureLayer effects and optional CMYK soft-proofing without mutating input.
 */
export function processImagePixels(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  adjustments?: ImageAdjustments,
  printTextures?: PrintTextureLayer[],
  softProof?: SoftProofOptions
): Uint8ClampedArray {
  const w = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
  const h = Number.isFinite(height) ? Math.max(1, Math.floor(height)) : 1;
  const expectedLength = w * h * 4;

  let current = new Uint8ClampedArray(expectedLength);
  current.set(rgba.subarray(0, expectedLength));

  if (hasActiveImageAdjustments(adjustments) && adjustments) {
    const exposure = Number.isFinite(adjustments.exposure)
      ? adjustments.exposure
      : 0;
    const exposureGain = Math.abs(exposure) > 1e-4 ? Math.pow(2, exposure) : 1;

    const temp = Number.isFinite(adjustments.temperature)
      ? adjustments.temperature
      : 0;
    const tint = Number.isFinite(adjustments.tint) ? adjustments.tint : 0;

    const contrast = Number.isFinite(adjustments.contrast)
      ? Math.max(-1, Math.min(1, adjustments.contrast))
      : 0;
    const contrastFactor =
      contrast >= 0 ? Math.pow(1 + contrast, 2) : Math.max(0, 1 + contrast);

    const black = clamp01(adjustments.levels?.black ?? 0);
    const white = Math.max(black + 1e-4, clamp01(adjustments.levels?.white ?? 1));
    const gamma = Math.max(0.05, adjustments.levels?.gamma ?? 1);
    const invGamma = 1 / gamma;
    const levelSpan = white - black;
    const hasLevels =
      Math.abs(black) > 1e-4 ||
      Math.abs(white - 1) > 1e-4 ||
      Math.abs(gamma - 1) > 1e-4;

    const masterLut = buildCurveLut(adjustments.curves?.master);
    const rLut = buildCurveLut(adjustments.curves?.r);
    const gLut = buildCurveLut(adjustments.curves?.g);
    const bLut = buildCurveLut(adjustments.curves?.b);

    const hueShift = Number.isFinite(adjustments.hue) ? adjustments.hue : 0;
    const saturation = Number.isFinite(adjustments.saturation)
      ? Math.max(-1, Math.min(1, adjustments.saturation))
      : 0;
    const hasHsl =
      Math.abs(hueShift) > 1e-4 || Math.abs(saturation) > 1e-4;
    const grayscale = Boolean(adjustments.grayscale);

    for (let i = 0; i < expectedLength; i += 4) {
      const a = current[i + 3]!;
      if (a === 0) continue;

      let r = current[i]! / 255;
      let g = current[i + 1]! / 255;
      let b = current[i + 2]! / 255;

      // 1. Exposure (in linear RGB light)
      if (exposureGain !== 1) {
        r = linearToSrgb(srgbToLinear(r) * exposureGain);
        g = linearToSrgb(srgbToLinear(g) * exposureGain);
        b = linearToSrgb(srgbToLinear(b) * exposureGain);
      }

      // 2. White Balance (Temperature & Tint)
      if (Math.abs(temp) > 1e-4 || Math.abs(tint) > 1e-4) {
        r = clamp01(r + temp * 0.18 + tint * 0.075);
        g = clamp01(g - tint * 0.15);
        b = clamp01(b - temp * 0.18 + tint * 0.075);
      }

      // 3. Contrast
      if (contrastFactor !== 1) {
        r = clamp01((r - 0.5) * contrastFactor + 0.5);
        g = clamp01((g - 0.5) * contrastFactor + 0.5);
        b = clamp01((b - 0.5) * contrastFactor + 0.5);
      }

      // 4. Levels (black / gamma / white)
      if (hasLevels) {
        r = Math.pow(clamp01((r - black) / levelSpan), invGamma);
        g = Math.pow(clamp01((g - black) / levelSpan), invGamma);
        b = Math.pow(clamp01((b - black) / levelSpan), invGamma);
      }

      // 5. Curves (master + per-channel)
      if (masterLut) {
        r = masterLut[clampByte(r * 255)]!;
        g = masterLut[clampByte(g * 255)]!;
        b = masterLut[clampByte(b * 255)]!;
      }
      if (rLut) r = rLut[clampByte(r * 255)]!;
      if (gLut) g = gLut[clampByte(g * 255)]!;
      if (bLut) b = bLut[clampByte(b * 255)]!;

      // 6. Hue & Saturation
      if (hasHsl) {
        const [hh, ss, ll] = rgbToHsl(r, g, b);
        const nextH = hh + hueShift;
        const nextS = clamp01(ss * (1 + saturation));
        [r, g, b] = hslToRgb(nextH, nextS, ll);
      }

      // 7. Grayscale
      if (grayscale) {
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        r = lum;
        g = lum;
        b = lum;
      }

      current[i] = clampByte(r * 255);
      current[i + 1] = clampByte(g * 255);
      current[i + 2] = clampByte(b * 255);
    }

    // 8. Sharpen
    const sharpen = clamp01(adjustments.sharpen ?? 0);
    if (sharpen > 1e-4) {
      current = applySharpenPass(current, w, h, sharpen);
    }
  }

  // 9. Section 13.2 Procedural Print Textures
  if (hasActivePrintTextures(printTextures) && printTextures) {
    current = applyPrintTexturesToRgba(current, w, h, printTextures);
  }

  // 10. Optional CMYK Soft-Proof Preview
  if (softProof?.enabled) {
    current = softProofRgba(current, w, h, softProof);
  }

  return current;
}
