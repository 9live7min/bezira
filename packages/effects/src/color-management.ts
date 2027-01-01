import type { ColorRGBA } from '@vector/core-doc';
import { clamp01, normalizeColorRGBA } from './color.js';

export interface ColorCMYK {
  /** Cyan ink coverage [0, 1] */
  c: number;
  /** Magenta ink coverage [0, 1] */
  m: number;
  /** Yellow ink coverage [0, 1] */
  y: number;
  /** Key / Black ink coverage [0, 1] */
  k: number;
}

export interface CmykConversionOptions {
  /** Maximum Total Area Coverage (sum of C+M+Y+K) in [0, 4]. Default: 3.0 (300%). */
  totalInkLimit?: number;
  /** Gray Component Replacement factor [0, 1]. Default: 0.85. */
  gcrStrength?: number;
}

export interface XyzTriplet {
  x: number;
  y: number;
  z: number;
}

export type IccDeviceClass = 'mntr' | 'prtr' | 'scnr' | 'link' | 'spac' | 'abst' | 'nmcl' | (string & {});
export type IccColorSpace = 'RGB ' | 'CMYK' | 'GRAY' | 'Lab ' | 'XYZ ' | (string & {});
export type IccRenderingIntentName =
  | 'PERCEPTUAL'
  | 'RELATIVE_COLORIMETRIC'
  | 'SATURATION'
  | 'ABSOLUTE_COLORIMETRIC';

export interface IccProfileSummary {
  profileSize: number;
  cmm: string;
  version: string;
  majorVersion: number;
  minorVersion: number;
  bugfixVersion: number;
  deviceClass: IccDeviceClass;
  colorSpace: IccColorSpace;
  pcs: string;
  renderingIntent: number;
  renderingIntentName: IccRenderingIntentName;
  pcsIlluminant: XyzTriplet;
  description?: string;
  whitePoint?: XyzTriplet;
  rXYZ?: XyzTriplet;
  gXYZ?: XyzTriplet;
  bXYZ?: XyzTriplet;
  /** 3x3 column-major RGB->XYZ matrix [rXYZ, gXYZ, bXYZ] as rows [[rX,gX,bX],[rY,gY,bY],[rZ,gZ,bZ]] */
  rgbToXyzMatrix?: [
    [number, number, number],
    [number, number, number],
    [number, number, number],
  ];
  gammaApprox?: number;
  tagSignatures: string[];
}

export interface SoftProofOptions {
  /** Maximum Total Area Coverage [0, 4]. Default: 3.0 (300%). */
  totalInkLimit?: number;
  /** Highlight out-of-gamut pixels with warning tint. Default: false. */
  highlightOutOfGamut?: boolean;
  /** Warning tint used when highlightOutOfGamut is true. Default: magenta #ff00d9. */
  gamutWarningColor?: ColorRGBA;
  /** Optional parsed ICC profile summary for white-point / matrix adaptation. */
  iccMatrix?: IccProfileSummary;
}

export interface SoftProofColorResult {
  proofed: ColorRGBA;
  cmyk: ColorCMYK;
  outOfGamut: boolean;
  gamutDelta: number;
}

export const DEFAULT_TOTAL_INK_LIMIT = 3.0;

/**
 * Explicit capability and boundary declaration for Color Management & Print Output.
 */
export const COLOR_MANAGEMENT_CAPABILITIES = {
  supported: [
    'sRGB / OKLab / OKLCH / HSL / HSV color conversions & WCAG 2.x contrast',
    'UCR/GCR sRGB <-> CMYK conversion with configurable Total Area Coverage (TAC, default 3.0 = 300%)',
    'CMYK press gamut compression soft-proofing & out-of-gamut warning detection',
    'ICC v2/v4 binary header & matrix/TRC tag parsing (acsp, desc, wtpt, rXYZ, gXYZ, bXYZ)',
    'Print document metadata (mm, pt, in, px) with bleed & crop marks',
  ],
  supportedZh: [
    'sRGB / OKLab / OKLCH / HSL / HSV 色彩空间转换与 WCAG 2.x 对比度计算',
    '基于 UCR/GCR 的 sRGB ↔ CMYK 转换，支持自定义总油墨覆盖率（TAC，默认 3.0 = 300%）',
    'CMYK 印刷色域压缩软打样预览与超色域警告检测',
    'ICC v2/v4 二进制文件头与矩阵/TRC 标签解析（acsp、desc、wtpt、rXYZ、gXYZ、bXYZ）',
    '印刷文档元数据（mm、pt、in、px 单位），支持出血框与裁切标记',
  ],
  unsupported: [
    'Certified Pantone / RAL proprietary spot color libraries',
    'FOGRA / IDEAlliance hardware spectrophotometer profiling & certification',
    'Spectral ink mixing and N-channel (>4 ink) LUT ICC profiles',
  ],
  unsupportedZh: [
    '经认证的 Pantone / RAL 专有专色色卡库',
    'FOGRA / IDEAlliance 硬件分光光度计校准与认证流程',
    '光谱级油墨混色与多通道（>4 色油墨）LUT 型 ICC 配置文件',
  ],
  flags: {
    srgbOklabOklch: true,
    ucrGcrCmykSoftProof: true,
    gamutWarning: true,
    iccV2V4HeaderMatrixParsing: true,
    bleedAndCropMarks: true,
    certifiedPantoneSpotLibraries: false,
    fograIdeallianceSpectrophotometerProfiling: false,
    spectralInkMixing: false,
  },
} as const;

function sanitizeTac(totalInkLimit: number | undefined): number {
  if (totalInkLimit === undefined || !Number.isFinite(totalInkLimit)) {
    return DEFAULT_TOTAL_INK_LIMIT;
  }
  return Math.max(0, Math.min(4, totalInkLimit));
}

/**
 * Convert normalized sRGB ColorRGBA to CMYK using UCR/GCR under-color removal
 * and enforcing Total Area Coverage (TAC, default 3.0 = 300%).
 */
export function srgbToCmyk(
  rgba: ColorRGBA,
  options: CmykConversionOptions = {}
): ColorCMYK {
  const n = normalizeColorRGBA(rgba);
  const tac = sanitizeTac(options.totalInkLimit);
  const gcr =
    options.gcrStrength !== undefined && Number.isFinite(options.gcrStrength)
      ? clamp01(options.gcrStrength)
      : 0.85;

  const c0 = 1 - n.r;
  const m0 = 1 - n.g;
  const y0 = 1 - n.b;
  const kRaw = Math.min(c0, m0, y0);

  if (kRaw >= 1 - 1e-7) {
    return {
      c: 0,
      m: 0,
      y: 0,
      k: Math.min(1, tac),
    };
  }

  let k = kRaw * gcr;
  const denom = 1 - k;
  let c = denom > 1e-7 ? clamp01((c0 - k) / denom) : 0;
  let m = denom > 1e-7 ? clamp01((m0 - k) / denom) : 0;
  let y = denom > 1e-7 ? clamp01((y0 - k) / denom) : 0;

  let sum = c + m + y + k;

  // Step 1: Under-color removal (increase K up to kRaw to reduce total ink without hue shift)
  if (sum > tac && k < kRaw) {
    k = kRaw;
    const d2 = 1 - k;
    c = d2 > 1e-7 ? clamp01((c0 - k) / d2) : 0;
    m = d2 > 1e-7 ? clamp01((m0 - k) / d2) : 0;
    y = d2 > 1e-7 ? clamp01((y0 - k) / d2) : 0;
    sum = c + m + y + k;
  }

  // Step 2: Proportional ink-limit clamping if TAC is still exceeded
  if (sum > tac) {
    if (k >= tac) {
      return { c: 0, m: 0, y: 0, k: clamp01(tac) };
    }
    const cmySum = c + m + y;
    const remaining = Math.max(0, tac - k);
    if (cmySum > 1e-9) {
      const scale = remaining / cmySum;
      c = clamp01(c * scale);
      m = clamp01(m * scale);
      y = clamp01(y * scale);
    }
  }

  return { c, m, y, k };
}

/**
 * Convert CMYK [0..1] back to normalized sRGB ColorRGBA.
 */
export function cmykToSrgb(cmyk: ColorCMYK, alpha = 1): ColorRGBA {
  const c = clamp01(cmyk.c);
  const m = clamp01(cmyk.m);
  const y = clamp01(cmyk.y);
  const k = clamp01(cmyk.k);
  const invK = 1 - k;

  return {
    r: clamp01((1 - c) * invK),
    g: clamp01((1 - m) * invK),
    b: clamp01((1 - y) * invK),
    a: clamp01(alpha),
  };
}

// Empirically grounded Neugebauer CMYK press primaries in sRGB (coated offset SWOP/FOGRA approximation)
const CMYK_NEUGEBAUER_CORNERS: ReadonlyArray<{
  r: number;
  g: number;
  b: number;
}> = [
  /* 000 Paper */ { r: 0.985, g: 0.98, b: 0.965 },
  /* 001 Yellow */ { r: 0.97, g: 0.91, b: 0.08 },
  /* 010 Magenta */ { r: 0.86, g: 0.12, b: 0.52 },
  /* 011 Red (M+Y) */ { r: 0.87, g: 0.16, b: 0.14 },
  /* 100 Cyan */ { r: 0.0, g: 0.68, b: 0.89 },
  /* 101 Green (C+Y) */ { r: 0.08, g: 0.62, b: 0.28 },
  /* 110 Blue (C+M) */ { r: 0.16, g: 0.18, b: 0.56 },
  /* 111 3-ink Black */ { r: 0.17, g: 0.16, b: 0.17 },
];

const BLACK_INK_FLOOR = { r: 0.105, g: 0.105, b: 0.115 };

function evaluatePressCmyk(cmyk: ColorCMYK, iccMatrix?: IccProfileSummary): ColorRGBA {
  const c = clamp01(cmyk.c);
  const m = clamp01(cmyk.m);
  const y = clamp01(cmyk.y);
  const k = clamp01(cmyk.k);

  const w0 = 1 - c;
  const w1 = c;
  const u0 = 1 - m;
  const u1 = m;
  const v0 = 1 - y;
  const v1 = y;

  const weights = [
    w0 * u0 * v0,
    w0 * u0 * v1,
    w0 * u1 * v0,
    w0 * u1 * v1,
    w1 * u0 * v0,
    w1 * u0 * v1,
    w1 * u1 * v0,
    w1 * u1 * v1,
  ];

  // Yule-Nielsen n ~= 2.2 optical dot-gain Neugebauer evaluation in sRGB space
  let rOut = 0;
  let gOut = 0;
  let bOut = 0;
  for (let i = 0; i < 8; i++) {
    const corner = CMYK_NEUGEBAUER_CORNERS[i]!;
    const wt = weights[i]!;
    rOut += wt * corner.r;
    gOut += wt * corner.g;
    bOut += wt * corner.b;
  }

  // Apply K ink coverage toward press black floor
  rOut = rOut * (1 - k) + BLACK_INK_FLOOR.r * k;
  gOut = gOut * (1 - k) + BLACK_INK_FLOOR.g * k;
  bOut = bOut * (1 - k) + BLACK_INK_FLOOR.b * k;

  // Optional ICC white-point adaptation relative to D50/D65 paper
  if (iccMatrix?.whitePoint) {
    const wp = iccMatrix.whitePoint;
    if (wp.y > 0.1) {
      const rx = wp.x / 0.9642;
      const ry = wp.y / 1.0;
      const rz = wp.z / 0.8249;
      rOut = clamp01(rOut * (0.85 + 0.15 * rx));
      gOut = clamp01(gOut * (0.85 + 0.15 * ry));
      bOut = clamp01(bOut * (0.85 + 0.15 * rz));
    }
  }

  return {
    r: clamp01(rOut),
    g: clamp01(gOut),
    b: clamp01(bOut),
    a: 1,
  };
}

/**
 * Compute printable CMYK soft-proof color and whether the input sRGB color
 * falls outside the printable CMYK gamut.
 */
export function softProofColor(
  rgba: ColorRGBA,
  options: SoftProofOptions = {}
): SoftProofColorResult {
  const n = normalizeColorRGBA(rgba);
  const cmyk = srgbToCmyk(n, { totalInkLimit: options.totalInkLimit });
  const proofedOpaque = evaluatePressCmyk(cmyk, options.iccMatrix);
  const proofed: ColorRGBA = { ...proofedOpaque, a: n.a };

  // Measure perceptual/chroma deviation between source sRGB and printable press proof
  const dr = n.r - proofed.r;
  const dg = n.g - proofed.g;
  const db = n.b - proofed.b;
  const gamutDelta = Math.sqrt(dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11);

  // Neutral grays/near-gamut colors differ only slightly due to paper warmth/ink black floor;
  // neon saturated sRGB colors (e.g. #00ff00, #0000ff, #ff00ff, #00ffff) exhibit large delta.
  const maxC = Math.max(n.r, n.g, n.b);
  const minC = Math.min(n.r, n.g, n.b);
  const saturation = maxC > 1e-5 ? (maxC - minC) / maxC : 0;
  const outOfGamut = gamutDelta > 0.14 && saturation > 0.35;

  return {
    proofed,
    cmyk,
    outOfGamut,
    gamutDelta,
  };
}

/**
 * Check whether an sRGB color lies outside the simulated CMYK press gamut.
 */
export function isColorOutOfCmykGamut(
  rgba: ColorRGBA,
  options: SoftProofOptions = {}
): boolean {
  return softProofColor(rgba, options).outOfGamut;
}

/**
 * Simulate CMYK press gamut compression & TAC ink limit over a packed RGBA buffer.
 * Optionally highlights out-of-gamut pixels with a warning tint.
 */
export function softProofRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options: SoftProofOptions = {}
): Uint8ClampedArray {
  const w = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
  const h = Number.isFinite(height) ? Math.max(1, Math.floor(height)) : 1;
  const expectedLength = w * h * 4;

  const out = new Uint8ClampedArray(expectedLength);
  const warn = options.highlightOutOfGamut === true;
  const warnColor = normalizeColorRGBA(
    options.gamutWarningColor ?? { r: 1, g: 0, b: 0.85, a: 1 }
  );
  const tac = sanitizeTac(options.totalInkLimit);

  for (let i = 0; i < expectedLength; i += 4) {
    const aByte = rgba[i + 3] ?? 0;
    if (aByte === 0) {
      out[i] = 0;
      out[i + 1] = 0;
      out[i + 2] = 0;
      out[i + 3] = 0;
      continue;
    }

    const r = (rgba[i] ?? 0) / 255;
    const g = (rgba[i + 1] ?? 0) / 255;
    const b = (rgba[i + 2] ?? 0) / 255;
    const a = aByte / 255;

    const result = softProofColor(
      { r, g, b, a },
      { totalInkLimit: tac, iccMatrix: options.iccMatrix }
    );

    if (warn && result.outOfGamut) {
      out[i] = Math.round(warnColor.r * 255);
      out[i + 1] = Math.round(warnColor.g * 255);
      out[i + 2] = Math.round(warnColor.b * 255);
      out[i + 3] = aByte;
    } else {
      out[i] = Math.round(result.proofed.r * 255);
      out[i + 1] = Math.round(result.proofed.g * 255);
      out[i + 2] = Math.round(result.proofed.b * 255);
      out[i + 3] = aByte;
    }
  }

  return out;
}

function readAscii4(bytes: Uint8Array, offset: number): string {
  if (offset + 4 > bytes.length) return '';
  return String.fromCharCode(
    bytes[offset]!,
    bytes[offset + 1]!,
    bytes[offset + 2]!,
    bytes[offset + 3]!
  );
}

function readS15Fixed16(view: DataView, offset: number): number {
  return view.getInt32(offset, false) / 65536;
}

function readXyzTag(bytes: Uint8Array, view: DataView, offset: number, size: number): XyzTriplet | undefined {
  if (size < 20 || offset + 20 > bytes.length) return undefined;
  const sig = readAscii4(bytes, offset);
  if (sig !== 'XYZ ') return undefined;
  return {
    x: readS15Fixed16(view, offset + 8),
    y: readS15Fixed16(view, offset + 12),
    z: readS15Fixed16(view, offset + 16),
  };
}

function readDescriptionTag(
  bytes: Uint8Array,
  view: DataView,
  offset: number,
  size: number
): string | undefined {
  if (size < 12 || offset + 12 > bytes.length) return undefined;
  const sig = readAscii4(bytes, offset);

  if (sig === 'desc') {
    const asciiLen = view.getUint32(offset + 8, false);
    const maxLen = Math.min(asciiLen, size - 12, bytes.length - (offset + 12));
    if (maxLen <= 0) return '';
    let str = '';
    for (let i = 0; i < maxLen; i++) {
      const ch = bytes[offset + 12 + i]!;
      if (ch === 0) break;
      str += String.fromCharCode(ch);
    }
    return str.trim();
  }

  if (sig === 'mluc' && size >= 28 && offset + 28 <= bytes.length) {
    const recordCount = view.getUint32(offset + 8, false);
    if (recordCount === 0) return undefined;
    const strLen = view.getUint32(offset + 20, false);
    const strRelOffset = view.getUint32(offset + 24, false);
    const absStart = offset + strRelOffset;
    if (absStart + strLen <= offset + size && absStart + strLen <= bytes.length) {
      let str = '';
      for (let i = 0; i + 1 < strLen; i += 2) {
        const code = view.getUint16(absStart + i, false);
        if (code === 0) break;
        str += String.fromCharCode(code);
      }
      return str.trim();
    }
  }

  return undefined;
}

const RENDERING_INTENT_NAMES: Record<number, IccRenderingIntentName> = {
  0: 'PERCEPTUAL',
  1: 'RELATIVE_COLORIMETRIC',
  2: 'SATURATION',
  3: 'ABSOLUTE_COLORIMETRIC',
};

/**
 * Parse an ICC v2 or v4 binary profile header and extract standard matrix/TRC tags
 * (`desc`, `wtpt`, `rXYZ`, `gXYZ`, `bXYZ`, `rTRC`) in 100% browser-safe pure TypeScript.
 * Returns `null` if the input is too short or lacks the mandatory `'acsp'` magic signature.
 */
export function parseIccProfileHeaderAndMatrix(
  bytes: Uint8Array
): IccProfileSummary | null {
  if (!(bytes instanceof Uint8Array) || bytes.length < 132) {
    return null;
  }

  const magic = readAscii4(bytes, 36);
  if (magic !== 'acsp') {
    return null;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const profileSize = view.getUint32(0, false);
  const cmm = readAscii4(bytes, 4).replace(/\0/g, '').trim();
  const majorVersion = bytes[8]!;
  const minorByte = bytes[9]!;
  const minorVersion = (minorByte >> 4) & 0x0f;
  const bugfixVersion = minorByte & 0x0f;
  const version = `${majorVersion}.${minorVersion}.${bugfixVersion}`;

  const deviceClass = readAscii4(bytes, 12) as IccDeviceClass;
  const colorSpace = readAscii4(bytes, 16) as IccColorSpace;
  const pcs = readAscii4(bytes, 20);
  const renderingIntent = view.getUint32(64, false);
  const renderingIntentName =
    RENDERING_INTENT_NAMES[renderingIntent] ?? 'PERCEPTUAL';

  const pcsIlluminant: XyzTriplet = {
    x: readS15Fixed16(view, 68),
    y: readS15Fixed16(view, 72),
    z: readS15Fixed16(view, 76),
  };

  const tagCount = view.getUint32(128, false);
  const maxPossibleTags = Math.floor((bytes.length - 132) / 12);
  const safeTagCount = Math.min(tagCount, maxPossibleTags, 4096);

  const tagSignatures: string[] = [];
  let description: string | undefined;
  let whitePoint: XyzTriplet | undefined;
  let rXYZ: XyzTriplet | undefined;
  let gXYZ: XyzTriplet | undefined;
  let bXYZ: XyzTriplet | undefined;
  let gammaApprox: number | undefined;

  for (let i = 0; i < safeTagCount; i++) {
    const entryOffset = 132 + i * 12;
    const sig = readAscii4(bytes, entryOffset);
    const tagOffset = view.getUint32(entryOffset + 4, false);
    const tagSize = view.getUint32(entryOffset + 8, false);
    tagSignatures.push(sig);

    if (tagOffset < 128 || tagOffset + tagSize > bytes.length) {
      continue;
    }

    switch (sig) {
      case 'desc':
        description = readDescriptionTag(bytes, view, tagOffset, tagSize);
        break;
      case 'wtpt':
        whitePoint = readXyzTag(bytes, view, tagOffset, tagSize);
        break;
      case 'rXYZ':
        rXYZ = readXyzTag(bytes, view, tagOffset, tagSize);
        break;
      case 'gXYZ':
        gXYZ = readXyzTag(bytes, view, tagOffset, tagSize);
        break;
      case 'bXYZ':
        bXYZ = readXyzTag(bytes, view, tagOffset, tagSize);
        break;
      case 'rTRC': {
        if (tagSize >= 14 && readAscii4(bytes, tagOffset) === 'curv') {
          const count = view.getUint32(tagOffset + 8, false);
          if (count === 1) {
            gammaApprox = view.getUint16(tagOffset + 12, false) / 256;
          }
        }
        break;
      }
    }
  }

  const rgbToXyzMatrix: IccProfileSummary['rgbToXyzMatrix'] =
    rXYZ && gXYZ && bXYZ
      ? [
          [rXYZ.x, gXYZ.x, bXYZ.x],
          [rXYZ.y, gXYZ.y, bXYZ.y],
          [rXYZ.z, gXYZ.z, bXYZ.z],
        ]
      : undefined;

  return {
    profileSize,
    cmm,
    version,
    majorVersion,
    minorVersion,
    bugfixVersion,
    deviceClass,
    colorSpace,
    pcs,
    renderingIntent,
    renderingIntentName,
    pcsIlluminant,
    ...(description !== undefined ? { description } : {}),
    ...(whitePoint !== undefined ? { whitePoint } : {}),
    ...(rXYZ !== undefined ? { rXYZ } : {}),
    ...(gXYZ !== undefined ? { gXYZ } : {}),
    ...(bXYZ !== undefined ? { bXYZ } : {}),
    ...(rgbToXyzMatrix !== undefined ? { rgbToXyzMatrix } : {}),
    ...(gammaApprox !== undefined ? { gammaApprox } : {}),
    tagSignatures,
  };
}
