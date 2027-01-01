import { describe, expect, it } from 'vitest';
import {
  createBaseNodeFields,
  type ColorRGBA,
  type GradientStop,
  type Paint,
  type ShapeNode,
  type StrokeWidthSample,
} from '@vector/core-doc';
import {
  addFreeformStop,
  findActiveMaskForNode,
  getAngularGradientColorAtAngle,
  getAngularGradientFactor,
  getDiamondGradientFactor,
  getEffectBoundsPadding,
  getEffectiveBlurSigma,
  isValidMaskNode,
  moveFreeformStop,
  normalizeEffect,
  normalizeEffects,
  normalizeMaskType,
  normalizeStrokeWidthProfile,
  partitionMaskGroups,
  renderFreeformGradientRgba,
  rgbaToOklab,
  sampleDiamondGradientAtPoint,
  sampleFreeformGradientPixel,
  sampleGradientStops,
  sampleStrokeProfileCurve,
  sampleStrokeWidthAt,
  updateLinearRadialHandles,
  validateMaskType,
  type FreeformGradientPaint,
  type StandardGradientPaint,
} from '../index.js';

function expectRgbaClose(actual: ColorRGBA, expected: ColorRGBA, eps = 1e-2): void {
  expect(Math.abs(actual.r - expected.r)).toBeLessThan(eps);
  expect(Math.abs(actual.g - expected.g)).toBeLessThan(eps);
  expect(Math.abs(actual.b - expected.b)).toBeLessThan(eps);
  expect(Math.abs(actual.a - expected.a)).toBeLessThan(eps);
}

describe('@vector/effects P1 — advanced freeform & mesh gradients', () => {
  it('samples freeform gradient pixels with exact control point hits and smooth Shepard blending', () => {
    expectRgbaClose(sampleFreeformGradientPixel([], 0.5, 0.5), { r: 0, g: 0, b: 0, a: 0 });

    const red: ColorRGBA = { r: 1, g: 0, b: 0, a: 1 };
    const blue: ColorRGBA = { r: 0, g: 0, b: 1, a: 1 };
    const points = [
      { x: 0, y: 0.5, color: red, power: 2 },
      { x: 1, y: 0.5, color: blue, power: 2 },
    ];

    expectRgbaClose(sampleFreeformGradientPixel(points, 0, 0.5), red, 1e-4);
    expectRgbaClose(sampleFreeformGradientPixel(points, 1, 0.5), blue, 1e-4);

    // Midpoint in sRGB should be (0.5, 0, 0.5, 1)
    const midSrgb = sampleFreeformGradientPixel(points, 0.5, 0.5, 'srgb');
    expectRgbaClose(midSrgb, { r: 0.5, g: 0, b: 0.5, a: 1 }, 1e-4);

    // Midpoint in OKLab should match culori perceptual midpoint closely
    const midOklab = sampleFreeformGradientPixel(points, 0.5, 0.5, 'oklab');
    const lab = rgbaToOklab(midOklab);
    const labRed = rgbaToOklab(red);
    const labBlue = rgbaToOklab(blue);
    expect(lab.l).toBeCloseTo((labRed.l + labBlue.l) * 0.5, 2);
  });

  it('renders freeform gradient RGBA buffers for FREEFORM, MESH, and RIBBON modes', () => {
    const freeformPaint: FreeformGradientPaint = {
      id: 'ff-1',
      type: 'GRADIENT_FREEFORM',
      visible: true,
      opacity: 1,
      blendMode: 'NORMAL',
      mode: 'FREEFORM',
      points: [
        {
          id: 'p1',
          x: 0.05,
          y: 0.5,
          color: { r: 1, g: 0, b: 0, a: 1 },
          radius: 0.6,
          strength: 1,
        },
        {
          id: 'p2',
          x: 0.95,
          y: 0.5,
          color: { r: 0, g: 1, b: 0, a: 1 },
          radius: 0.6,
          strength: 1,
        },
      ],
    };

    const buf = renderFreeformGradientRgba(freeformPaint, 32, 16);
    expect(buf).toBeInstanceOf(Uint8ClampedArray);
    expect(buf.length).toBe(32 * 16 * 4);

    // Left middle pixel (x=1, y=8) should be strongly red
    const leftOffset = (8 * 32 + 1) * 4;
    expect(buf[leftOffset]!).toBeGreaterThan(220);
    expect(buf[leftOffset + 1]!).toBeLessThan(40);
    expect(buf[leftOffset + 3]!).toBe(255);

    // Right middle pixel (x=30, y=8) should be strongly green
    const rightOffset = (8 * 32 + 30) * 4;
    expect(buf[rightOffset + 1]!).toBeGreaterThan(220);
    expect(buf[rightOffset]!).toBeLessThan(40);
    expect(buf[rightOffset + 3]!).toBe(255);

    // Hidden paint yields zeroed RGBA buffer
    const hiddenBuf = renderFreeformGradientRgba({ ...freeformPaint, visible: false }, 8, 8);
    expect(hiddenBuf.every((v) => v === 0)).toBe(true);

    // Regular 1x1 mesh grid (4 corner vertices)
    const meshPaint: FreeformGradientPaint = {
      id: 'mesh-1',
      type: 'GRADIENT_FREEFORM',
      visible: true,
      opacity: 0.5,
      blendMode: 'NORMAL',
      mode: 'MESH',
      points: [],
      meshGrid: {
        cols: 1,
        rows: 1,
        vertices: [
          { x: 0, y: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
          { x: 1, y: 0, color: { r: 0, g: 1, b: 0, a: 1 } },
          { x: 0, y: 1, color: { r: 0, g: 0, b: 1, a: 1 } },
          { x: 1, y: 1, color: { r: 1, g: 1, b: 1, a: 1 } },
        ],
      },
    };

    const meshBuf = renderFreeformGradientRgba(meshPaint, 16, 16);
    expect(meshBuf.length).toBe(16 * 16 * 4);
    // Top-left corner (0, 0) predominantly red with ~0.5 opacity
    expect(meshBuf[0]!).toBeGreaterThan(220);
    expect(meshBuf[3]!).toBeGreaterThan(120);
    expect(meshBuf[3]!).toBeLessThan(135);
    // Bottom-right corner (15, 15) bright white with ~0.5 opacity
    const brOffset = (15 * 16 + 15) * 4;
    expect(meshBuf[brOffset]!).toBeGreaterThan(220);
    expect(meshBuf[brOffset + 1]!).toBeGreaterThan(220);
    expect(meshBuf[brOffset + 2]!).toBeGreaterThan(220);

    // Deformed mesh grid falls back cleanly to triangle barycentric + IDW
    const deformedMesh: FreeformGradientPaint = {
      ...meshPaint,
      opacity: 1,
      meshGrid: {
        cols: 1,
        rows: 1,
        vertices: [
          { x: 0.1, y: 0.1, color: { r: 1, g: 0, b: 0, a: 1 } },
          { x: 0.9, y: 0.15, color: { r: 0, g: 1, b: 0, a: 1 } },
          { x: 0.15, y: 0.9, color: { r: 0, g: 0, b: 1, a: 1 } },
          { x: 0.85, y: 0.85, color: { r: 1, g: 1, b: 0, a: 1 } },
        ],
      },
    };
    const deformedBuf = renderFreeformGradientRgba(deformedMesh, 16, 16);
    expect(deformedBuf[3]!).toBe(255);

    // Ribbon / Along-path mode
    const ribbonPaint: FreeformGradientPaint = {
      ...freeformPaint,
      mode: 'RIBBON',
    };
    const ribbonBuf = renderFreeformGradientRgba(ribbonPaint, 16, 8);
    expect(ribbonBuf[(4 * 16 + 0) * 4]!).toBeGreaterThan(220);
    expect(ribbonBuf[(4 * 16 + 15) * 4 + 1]!).toBeGreaterThan(220);
  });

  it('computes angular and diamond gradient math accurately', () => {
    const stops: GradientStop[] = [
      { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
      { position: 0.5, color: { r: 0, g: 1, b: 0, a: 1 } },
      { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } },
    ];

    expectRgbaClose(getAngularGradientColorAtAngle(stops, 0), { r: 1, g: 0, b: 0, a: 1 }, 1e-3);
    expectRgbaClose(getAngularGradientColorAtAngle(stops, Math.PI), { r: 0, g: 1, b: 0, a: 1 }, 1e-3);
    expectRgbaClose(
      getAngularGradientColorAtAngle(stops, Math.PI * 1.5, 0, 0.5, 'srgb'),
      { r: 0, g: 0.5, b: 0.5, a: 0.5 },
      1e-3
    );

    // Wrapping negative and >= 2*PI angles with startAngle offset
    expectRgbaClose(
      getAngularGradientColorAtAngle(stops, Math.PI / 2, Math.PI / 2),
      { r: 1, g: 0, b: 0, a: 1 },
      1e-3
    );
    expect(getAngularGradientFactor({ x: 0.5, y: 0 }, { x: 0.5, y: 0.5 }, -Math.PI / 2)).toBeCloseTo(
      0,
      5
    );
    expectRgbaClose(sampleGradientStops(stops, 0.25, 1, 'srgb'), { r: 0.5, g: 0.5, b: 0, a: 1 }, 1e-3);

    // Diamond gradient factor
    const center = { x: 0.5, y: 0.5 };
    const endHandle = { x: 1, y: 0.5 };
    const widthHandle = { x: 0.5, y: 1 };

    expect(getDiamondGradientFactor(center, center, endHandle, widthHandle)).toBeCloseTo(0, 6);
    expect(getDiamondGradientFactor(endHandle, center, endHandle, widthHandle)).toBeCloseTo(1, 6);
    expect(getDiamondGradientFactor(widthHandle, center, endHandle, widthHandle)).toBeCloseTo(1, 6);
    expect(getDiamondGradientFactor({ x: 0.75, y: 0.75 }, center, endHandle, widthHandle)).toBeCloseTo(
      1,
      6
    );
    expect(getDiamondGradientFactor({ x: 0.75, y: 0.5 }, center, endHandle, widthHandle)).toBeCloseTo(
      0.5,
      6
    );

    const diamondPaint: StandardGradientPaint = {
      id: 'd1',
      type: 'GRADIENT_DIAMOND',
      visible: true,
      opacity: 1,
      blendMode: 'NORMAL',
      stops: [
        { position: 0, color: { r: 1, g: 1, b: 1, a: 1 } },
        { position: 1, color: { r: 0, g: 0, b: 0, a: 1 } },
      ],
      handlePositions: [center, endHandle, widthHandle],
    };
    expectRgbaClose(sampleDiamondGradientAtPoint(diamondPaint, center), { r: 1, g: 1, b: 1, a: 1 }, 1e-3);
    expectRgbaClose(
      sampleDiamondGradientAtPoint(diamondPaint, { x: 0.75, y: 0.75 }),
      { r: 0, g: 0, b: 0, a: 1 },
      1e-3
    );
  });

  it('immutably manipulates freeform control points and linear/radial handles', () => {
    const baseFreeform: FreeformGradientPaint = {
      id: 'ff-edit',
      type: 'GRADIENT_FREEFORM',
      visible: true,
      opacity: 1,
      blendMode: 'NORMAL',
      mode: 'FREEFORM',
      points: [
        {
          id: 'pt-1',
          x: 0.2,
          y: 0.2,
          color: { r: 1, g: 0, b: 0, a: 1 },
          radius: 0.5,
          strength: 1,
        },
      ],
    };

    const withSecond = addFreeformStop(baseFreeform, {
      id: 'pt-1', // collides with existing id, must deduplicate
      x: 1.5, // clamped to 1
      y: 0.8,
      color: { r: 0, g: 0, b: 1, a: 1 },
    });

    expect(baseFreeform.points).toHaveLength(1);
    expect(withSecond.points).toHaveLength(2);
    expect(withSecond.points[1]!.id).not.toBe('pt-1');
    expect(withSecond.points[1]!.x).toBe(1);
    expect(withSecond.points[1]!.y).toBe(0.8);

    const moved = moveFreeformStop(withSecond, 'pt-1', { x: -0.2, y: 0.65 });
    expect(withSecond.points[0]!.x).toBe(0.2);
    expect(moved.points[0]!.x).toBe(0);
    expect(moved.points[0]!.y).toBe(0.65);

    const linear: StandardGradientPaint = {
      id: 'lin-1',
      type: 'GRADIENT_LINEAR',
      visible: true,
      opacity: 1,
      blendMode: 'NORMAL',
      stops: [
        { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
        { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } },
      ],
      handlePositions: [
        { x: 0, y: 0.5 },
        { x: 1, y: 0.5 },
        { x: 0.5, y: 1 },
      ],
    };

    const updatedLinear = updateLinearRadialHandles(linear, {
      start: { x: 0.1, y: 0.2 },
      end: { x: 0.9, y: 0.8 },
    });
    expect(linear.handlePositions[0]).toEqual({ x: 0, y: 0.5 });
    expect(updatedLinear.handlePositions).toEqual([
      { x: 0.1, y: 0.2 },
      { x: 0.9, y: 0.8 },
      { x: 0.5, y: 1 },
    ]);
  });
});

describe('@vector/effects P1 — variable stroke width profile', () => {
  it('falls back to baseWidth when profile is undefined or empty', () => {
    expect(sampleStrokeWidthAt(undefined, 0.5, 12)).toBe(12);
    expect(sampleStrokeWidthAt([], 0.5, 12)).toBe(12);
    expect(sampleStrokeWidthAt([{ offset: 0.5, widthFactor: 2 }], 0.2, 0)).toBe(0);
    expect(sampleStrokeWidthAt([{ offset: 0.5, widthFactor: 1.5 }], 0.9, 10)).toBe(15);
  });

  it('interpolates 2-point and multi-point width profiles smoothly without overshoot', () => {
    const linearProfile: StrokeWidthSample[] = [
      { offset: 0, widthFactor: 1 },
      { offset: 1, widthFactor: 3 },
    ];
    expect(sampleStrokeWidthAt(linearProfile, 0, 10)).toBeCloseTo(10, 5);
    expect(sampleStrokeWidthAt(linearProfile, 0.5, 10)).toBeCloseTo(20, 5);
    expect(sampleStrokeWidthAt(linearProfile, 1, 10)).toBeCloseTo(30, 5);

    // Tapered bell profile: 0 -> 2 -> 0 (unsorted input)
    const bellProfile: StrokeWidthSample[] = [
      { offset: 1, widthFactor: 0 },
      { offset: 0, widthFactor: 0 },
      { offset: 0.5, widthFactor: 2 },
    ];
    expect(sampleStrokeWidthAt(bellProfile, 0, 10)).toBeCloseTo(0, 5);
    expect(sampleStrokeWidthAt(bellProfile, 0.5, 10)).toBeCloseTo(20, 5);
    expect(sampleStrokeWidthAt(bellProfile, 1, 10)).toBeCloseTo(0, 5);

    const curve = sampleStrokeProfileCurve(bellProfile, 10, 21);
    expect(curve).toHaveLength(21);
    for (const w of curve) {
      expect(w).toBeGreaterThanOrEqual(0);
      expect(w).toBeLessThanOrEqual(20 + 1e-6);
    }
    // Symmetric around t = 0.5
    expect(curve[5]!).toBeCloseTo(curve[15]!, 4);
    expect(curve[5]!).toBeGreaterThan(0);
    expect(curve[5]!).toBeLessThan(20);

    // Duplicate offset samples merge cleanly without NaN
    const dupProfile = normalizeStrokeWidthProfile([
      { offset: 0.5, widthFactor: 1 },
      { offset: 0.5, widthFactor: 3 },
    ]);
    expect(dupProfile).toHaveLength(1);
    expect(dupProfile[0]!.widthFactor).toBe(2);
  });
});

describe('@vector/effects P1 — effect normalization & Figma mask semantics', () => {
  it('normalizes all P1 raster effects including FEATHER alias and bounds padding', () => {
    const normalized = normalizeEffects([
      { type: 'DROP_SHADOW', radius: -5, offset: { x: 4, y: 6 }, spread: 2 },
      { type: 'INNER_SHADOW', blendMode: 'MULTIPLY' },
      { type: 'LAYER_BLUR', radius: 10, rasterDpi: 300 },
      { type: 'BACKGROUND_BLUR', radius: 16, rasterDpi: -10 },
      { type: 'GLOW', inner: false, radius: 12, intensity: 1.5 },
      { type: 'FEATHER', radius: 6 },
      { type: 'NOISE', amount: 2.5, monochrome: false, seed: 42.9 },
    ]);

    expect(normalized).toHaveLength(7);
    expect(normalized[0]!.type).toBe('DROP_SHADOW');
    if (normalized[0]!.type === 'DROP_SHADOW') {
      expect(normalized[0]!.radius).toBe(0);
      expect(normalized[0]!.offset).toEqual({ x: 4, y: 6 });
    }
    expect(normalized[2]!.rasterDpi).toBe(300);
    expect(normalized[3]!.rasterDpi).toBeUndefined();
    expect(normalized[5]!.type).toBe('EDGE_FEATHER');
    if (normalized[6]!.type === 'NOISE') {
      expect(normalized[6]!.amount).toBe(1);
      expect(normalized[6]!.seed).toBe(42);
    }

    expect(() => normalizeEffect({ type: 'UNKNOWN_FX' as never })).toThrow();
    expect(getEffectiveBlurSigma(10)).toBe(5);

    const padding = getEffectBoundsPadding(normalized);
    expect(padding.right).toBeGreaterThanOrEqual(12);
    expect(padding.bottom).toBeGreaterThanOrEqual(12);
  });

  it('validates mask types and resolves sibling masks using Figma mask group semantics', () => {
    expect(validateMaskType('ALPHA')).toBe('ALPHA');
    expect(validateMaskType('OUTLINE')).toBe('OUTLINE');
    expect(validateMaskType('LUMINANCE')).toBe('LUMINANCE');
    expect(validateMaskType('INVALID')).toBeNull();
    expect(normalizeMaskType(undefined)).toBe('ALPHA');

    const makeRect = (
      id: string,
      opts: { isMask?: boolean; maskType?: 'ALPHA' | 'OUTLINE' | 'LUMINANCE'; visible?: boolean } = {}
    ): ShapeNode => ({
      ...createBaseNodeFields('SHAPE', { id, ...opts }),
      shapeKind: 'RECTANGLE',
    });

    const bg = makeRect('bg');
    const maskAlpha = makeRect('mask-alpha', { isMask: true });
    const masked1 = makeRect('masked-1');
    const masked2 = makeRect('masked-2');
    const maskLuma = makeRect('mask-luma', { isMask: true, maskType: 'LUMINANCE' });
    const masked3 = makeRect('masked-3');
    const hiddenMask = makeRect('mask-hidden', { isMask: true, maskType: 'OUTLINE', visible: false });
    const unmaskedAfterHidden = makeRect('unmasked-after-hidden');

    const siblings = [
      bg,
      maskAlpha,
      masked1,
      masked2,
      maskLuma,
      masked3,
      hiddenMask,
      unmaskedAfterHidden,
    ];

    expect(isValidMaskNode(maskAlpha)).toBe(true);
    expect(isValidMaskNode(hiddenMask)).toBe(false);
    expect(isValidMaskNode(bg)).toBe(false);

    // Below mask -> not masked
    expect(findActiveMaskForNode(siblings, 0)).toBeNull();
    // Mask itself -> not masked
    expect(findActiveMaskForNode(siblings, 1)).toBeNull();
    // Above maskAlpha -> masked by maskAlpha (default ALPHA)
    expect(findActiveMaskForNode(siblings, 2)).toEqual({
      maskNode: maskAlpha,
      maskIndex: 1,
      maskType: 'ALPHA',
    });
    expect(findActiveMaskForNode(siblings, 3)).toEqual({
      maskNode: maskAlpha,
      maskIndex: 1,
      maskType: 'ALPHA',
    });
    // Second mask itself -> not masked by first mask
    expect(findActiveMaskForNode(siblings, 4)).toBeNull();
    // Above maskLuma -> masked by maskLuma
    expect(findActiveMaskForNode(siblings, 5)).toEqual({
      maskNode: maskLuma,
      maskIndex: 4,
      maskType: 'LUMINANCE',
    });
    // Hidden mask breaks previous mask group and does not mask subsequent nodes
    expect(findActiveMaskForNode(siblings, 6)).toBeNull();
    expect(findActiveMaskForNode(siblings, 7)).toBeNull();
    // Out-of-bounds
    expect(findActiveMaskForNode(siblings, -1)).toBeNull();
    expect(findActiveMaskForNode(siblings, 99)).toBeNull();

    const groups = partitionMaskGroups(siblings);
    expect(groups).toHaveLength(4);
    expect(groups[0]!.maskNode).toBeNull();
    expect(groups[0]!.nodes.map((n) => n.id)).toEqual(['bg']);
    expect(groups[1]!.maskNode?.id).toBe('mask-alpha');
    expect(groups[1]!.nodes.map((n) => n.id)).toEqual(['masked-1', 'masked-2']);
    expect(groups[2]!.maskNode?.id).toBe('mask-luma');
    expect(groups[2]!.nodes.map((n) => n.id)).toEqual(['masked-3']);
    expect(groups[3]!.maskNode).toBeNull();
    expect(groups[3]!.nodes.map((n) => n.id)).toEqual(['mask-hidden', 'unmasked-after-hidden']);
  });
});
