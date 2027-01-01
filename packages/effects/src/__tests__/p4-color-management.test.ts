import { describe, expect, it } from 'vitest';
import type { ColorRGBA } from '@vector/core-doc';
import {
  COLOR_MANAGEMENT_CAPABILITIES,
  DEFAULT_TOTAL_INK_LIMIT,
  cmykToSrgb,
  isColorOutOfCmykGamut,
  parseIccProfileHeaderAndMatrix,
  softProofColor,
  softProofRgba,
  srgbToCmyk,
} from '../index.js';

function writeAscii4(buf: Uint8Array, offset: number, str: string): void {
  for (let i = 0; i < 4; i++) {
    buf[offset + i] = str.charCodeAt(i) & 0xff;
  }
}

function writeS15Fixed16(view: DataView, offset: number, value: number): void {
  view.setInt32(offset, Math.round(value * 65536), false);
}

/**
 * Construct a valid synthetic ICC v2 RGB monitor profile binary with
 * `desc`, `wtpt`, `rXYZ`, `gXYZ`, `bXYZ`, and `rTRC` (gamma 2.2) tags.
 */
function buildSyntheticSrgbIccV2(): Uint8Array {
  const tags: Array<{ sig: string; data: Uint8Array }> = [];

  // 1. desc tag
  const descText = 'Vector Synthetic sRGB\0';
  const descBuf = new Uint8Array(12 + descText.length);
  const descView = new DataView(descBuf.buffer);
  writeAscii4(descBuf, 0, 'desc');
  descView.setUint32(8, descText.length, false);
  for (let i = 0; i < descText.length; i++) {
    descBuf[12 + i] = descText.charCodeAt(i);
  }
  tags.push({ sig: 'desc', data: descBuf });

  // 2. XYZ tags
  const makeXyzTag = (x: number, y: number, z: number): Uint8Array => {
    const b = new Uint8Array(20);
    const v = new DataView(b.buffer);
    writeAscii4(b, 0, 'XYZ ');
    writeS15Fixed16(v, 8, x);
    writeS15Fixed16(v, 12, y);
    writeS15Fixed16(v, 16, z);
    return b;
  };
  tags.push({ sig: 'wtpt', data: makeXyzTag(0.9505, 1.0, 1.089) });
  tags.push({ sig: 'rXYZ', data: makeXyzTag(0.4361, 0.2225, 0.0139) });
  tags.push({ sig: 'gXYZ', data: makeXyzTag(0.3851, 0.7169, 0.0971) });
  tags.push({ sig: 'bXYZ', data: makeXyzTag(0.1431, 0.0606, 0.7141) });

  // 3. rTRC gamma 2.2 curv tag
  const trcBuf = new Uint8Array(14);
  const trcView = new DataView(trcBuf.buffer);
  writeAscii4(trcBuf, 0, 'curv');
  trcView.setUint32(8, 1, false);
  trcView.setUint16(12, Math.round(2.2 * 256), false);
  tags.push({ sig: 'rTRC', data: trcBuf });

  const tableOffset = 132;
  const dataStart = tableOffset + tags.length * 12;
  let totalSize = dataStart;
  for (const t of tags) {
    totalSize += t.data.length;
  }

  const profile = new Uint8Array(totalSize);
  const view = new DataView(profile.buffer);

  view.setUint32(0, totalSize, false);
  writeAscii4(profile, 4, 'ADBE');
  profile[8] = 2; // v2
  profile[9] = 0x40; // .4.0
  writeAscii4(profile, 12, 'mntr');
  writeAscii4(profile, 16, 'RGB ');
  writeAscii4(profile, 20, 'XYZ ');
  writeAscii4(profile, 36, 'acsp');
  writeAscii4(profile, 40, 'MSFT');
  view.setUint32(64, 1, false); // Relative Colorimetric
  writeS15Fixed16(view, 68, 0.9642);
  writeS15Fixed16(view, 72, 1.0);
  writeS15Fixed16(view, 76, 0.8249);

  view.setUint32(128, tags.length, false);
  let cursor = dataStart;
  for (let i = 0; i < tags.length; i++) {
    const t = tags[i]!;
    const entryPos = tableOffset + i * 12;
    writeAscii4(profile, entryPos, t.sig);
    view.setUint32(entryPos + 4, cursor, false);
    view.setUint32(entryPos + 8, t.data.length, false);
    profile.set(t.data, cursor);
    cursor += t.data.length;
  }

  return profile;
}

describe('@vector/effects P4 — color management & CMYK soft-proof', () => {
  it('converts sRGB <-> CMYK with UCR/GCR and enforces Total Area Coverage (TAC)', () => {
    expect(DEFAULT_TOTAL_INK_LIMIT).toBe(3.0);

    // Pure black & white extremes
    expect(srgbToCmyk({ r: 0, g: 0, b: 0, a: 1 })).toEqual({ c: 0, m: 0, y: 0, k: 1 });
    expect(srgbToCmyk({ r: 1, g: 1, b: 1, a: 1 })).toEqual({ c: 0, m: 0, y: 0, k: 0 });

    // Roundtrip midtones under TAC limit
    const samples: ColorRGBA[] = [
      { r: 0.72, g: 0.35, b: 0.24, a: 1 },
      { r: 0.25, g: 0.55, b: 0.78, a: 0.8 },
      { r: 0.5, g: 0.5, b: 0.5, a: 1 },
    ];

    for (const s of samples) {
      const cmyk = srgbToCmyk(s);
      const totalInk = cmyk.c + cmyk.m + cmyk.y + cmyk.k;
      expect(totalInk).toBeLessThanOrEqual(3.0 + 1e-6);

      const roundtrip = cmykToSrgb(cmyk, s.a);
      expect(roundtrip.r).toBeCloseTo(s.r, 5);
      expect(roundtrip.g).toBeCloseTo(s.g, 5);
      expect(roundtrip.b).toBeCloseTo(s.b, 5);
      expect(roundtrip.a).toBeCloseTo(s.a, 5);
    }

    // Dark saturated rich color clamped to strict custom TAC (2.2 = 220%)
    const deepIndigo: ColorRGBA = { r: 0.02, g: 0.03, b: 0.35, a: 1 };
    const capped = srgbToCmyk(deepIndigo, { totalInkLimit: 2.2, gcrStrength: 0.4 });
    expect(capped.c + capped.m + capped.y + capped.k).toBeLessThanOrEqual(2.2 + 1e-6);
  });

  it('soft-proofs RGBA buffers and flags saturated neon RGB as out-of-gamut', () => {
    const neonGreen: ColorRGBA = { r: 0, g: 1, b: 0, a: 1 };
    const mutedGray: ColorRGBA = { r: 0.52, g: 0.52, b: 0.52, a: 1 };
    const warmTerracotta: ColorRGBA = { r: 0.7, g: 0.34, b: 0.22, a: 1 };

    expect(isColorOutOfCmykGamut(neonGreen)).toBe(true);
    expect(isColorOutOfCmykGamut({ r: 0, g: 0, b: 1, a: 1 })).toBe(true);
    expect(isColorOutOfCmykGamut(mutedGray)).toBe(false);
    expect(isColorOutOfCmykGamut(warmTerracotta)).toBe(false);

    const proofNeon = softProofColor(neonGreen);
    // CMYK press compression reduces neon green saturation & purity
    expect(proofNeon.proofed.g).toBeLessThan(0.95);
    expect(proofNeon.proofed.r).toBeGreaterThan(0.02);

    // 2x1 RGBA buffer: pixel 0 = neon green, pixel 1 = muted gray, plus transparent pixel
    const rgba = new Uint8ClampedArray([
      0, 255, 0, 255,
      133, 133, 133, 255,
      0, 0, 0, 0,
    ]);

    const proofedBuf = softProofRgba(rgba, 3, 1, { highlightOutOfGamut: false });
    expect(proofedBuf.length).toBe(12);
    expect(proofedBuf[1]!).toBeLessThan(240); // neon green compressed
    expect(proofedBuf[3]).toBe(255);
    expect(proofedBuf[11]).toBe(0); // transparent pixel preserved

    const warnedBuf = softProofRgba(rgba, 3, 1, {
      highlightOutOfGamut: true,
      gamutWarningColor: { r: 1, g: 0, b: 1, a: 1 },
    });
    // Pixel 0 (neon green) tinted with warning magenta
    expect(warnedBuf[0]).toBe(255);
    expect(warnedBuf[1]).toBe(0);
    expect(warnedBuf[2]).toBe(255);
    // Pixel 1 (muted gray) NOT tinted magenta
    expect(Math.abs(warnedBuf[4]! - warnedBuf[5]!)).toBeLessThan(15);
  });

  it('parses valid ICC v2/v4 headers and matrix tags and rejects invalid payloads', () => {
    expect(parseIccProfileHeaderAndMatrix(new Uint8Array(64))).toBeNull();

    const invalidMagic = new Uint8Array(132);
    expect(parseIccProfileHeaderAndMatrix(invalidMagic)).toBeNull();

    const iccBytes = buildSyntheticSrgbIccV2();
    const parsed = parseIccProfileHeaderAndMatrix(iccBytes);
    expect(parsed).not.toBeNull();
    expect(parsed!.profileSize).toBe(iccBytes.length);
    expect(parsed!.cmm).toBe('ADBE');
    expect(parsed!.version).toBe('2.4.0');
    expect(parsed!.deviceClass).toBe('mntr');
    expect(parsed!.colorSpace).toBe('RGB ');
    expect(parsed!.pcs).toBe('XYZ ');
    expect(parsed!.renderingIntent).toBe(1);
    expect(parsed!.renderingIntentName).toBe('RELATIVE_COLORIMETRIC');
    expect(parsed!.description).toBe('Vector Synthetic sRGB');
    expect(parsed!.gammaApprox).toBeCloseTo(2.2, 2);

    expect(parsed!.whitePoint!.x).toBeCloseTo(0.9505, 3);
    expect(parsed!.rXYZ!.x).toBeCloseTo(0.4361, 3);
    expect(parsed!.gXYZ!.y).toBeCloseTo(0.7169, 3);
    expect(parsed!.bXYZ!.z).toBeCloseTo(0.7141, 3);
    expect(parsed!.rgbToXyzMatrix).toBeDefined();
    expect(parsed!.rgbToXyzMatrix![0][0]).toBeCloseTo(0.4361, 3);
    expect(parsed!.rgbToXyzMatrix![0][1]).toBeCloseTo(0.3851, 3);
    expect(parsed!.rgbToXyzMatrix![0][2]).toBeCloseTo(0.1431, 3);

    // Works seamlessly when passed into softProofRgba
    const px = new Uint8ClampedArray([0, 255, 0, 255]);
    const proofWithIcc = softProofRgba(px, 1, 1, { iccMatrix: parsed! });
    expect(proofWithIcc[1]!).toBeLessThan(240);
  });

  it('declares honest Color Management supported vs unsupported boundaries', () => {
    expect(COLOR_MANAGEMENT_CAPABILITIES.flags.ucrGcrCmykSoftProof).toBe(true);
    expect(COLOR_MANAGEMENT_CAPABILITIES.flags.gamutWarning).toBe(true);
    expect(COLOR_MANAGEMENT_CAPABILITIES.flags.iccV2V4HeaderMatrixParsing).toBe(true);
    expect(COLOR_MANAGEMENT_CAPABILITIES.flags.certifiedPantoneSpotLibraries).toBe(false);
    expect(COLOR_MANAGEMENT_CAPABILITIES.flags.fograIdeallianceSpectrophotometerProfiling).toBe(false);
    expect(COLOR_MANAGEMENT_CAPABILITIES.flags.spectralInkMixing).toBe(false);
    expect(COLOR_MANAGEMENT_CAPABILITIES.supported.length).toBeGreaterThanOrEqual(4);
    expect(COLOR_MANAGEMENT_CAPABILITIES.unsupported.length).toBeGreaterThanOrEqual(3);
    expect(COLOR_MANAGEMENT_CAPABILITIES.supportedZh).toHaveLength(
      COLOR_MANAGEMENT_CAPABILITIES.supported.length
    );
    expect(COLOR_MANAGEMENT_CAPABILITIES.unsupportedZh).toHaveLength(
      COLOR_MANAGEMENT_CAPABILITIES.unsupported.length
    );
    for (const item of [
      ...COLOR_MANAGEMENT_CAPABILITIES.supportedZh,
      ...COLOR_MANAGEMENT_CAPABILITIES.unsupportedZh,
    ]) {
      expect(item.trim().length).toBeGreaterThan(4);
      expect(/[\u4e00-\u9fff]/.test(item)).toBe(true);
    }
  });
});
