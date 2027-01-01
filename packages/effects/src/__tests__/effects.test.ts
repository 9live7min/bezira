import { describe, expect, it } from 'vitest';
import { createBaseNodeFields, type ColorRGBA, type Effect, type ImageNode, type Paint, type ShapeNode, type Stroke } from '@vector/core-doc';
import {
  ColorHistoryRingBuffer,
  DEFAULT_SWATCHES,
  OKLCH_HARMONY_GENERATOR,
  type StandardGradientPaint,
  createColorHistoryBuffer,
  getEffectMetadata,
  getExportCompatibilityWarnings,
  getLinearGradientEndpoints,
  getRadialGradientGeometry,
  getStrokeBoundsExpansion,
  hslaToRgba,
  hsvaToRgba,
  interpolateColors,
  isRasterEffect,
  oklabToRgba,
  oklchToRgba,
  paintToCss,
  parseColor,
  resolveGradientStops,
  resolvePaint,
  resolveStroke,
  rgbaToHex,
  rgbaToHsla,
  rgbaToHsva,
  rgbaToOklab,
  rgbaToOklch,
  wcagContrastRatio,
  wcagLevel,
} from '../index.js';

function expectRgbaClose(actual: ColorRGBA, expected: ColorRGBA, eps = 1e-3): void {
  expect(actual.r).toBeCloseTo(expected.r, 3);
  expect(actual.g).toBeCloseTo(expected.g, 3);
  expect(actual.b).toBeCloseTo(expected.b, 3);
  expect(actual.a).toBeCloseTo(expected.a, 3);
  expect(Math.abs(actual.r - expected.r)).toBeLessThan(eps);
  expect(Math.abs(actual.g - expected.g)).toBeLessThan(eps);
  expect(Math.abs(actual.b - expected.b)).toBeLessThan(eps);
  expect(Math.abs(actual.a - expected.a)).toBeLessThan(eps);
}

describe('@vector/effects — color conversions & WCAG', () => {
  it('parses HEX (#rgb, #rrggbb, #rrggbbaa), rgb(), rgba(), hsl(), oklab(), oklch()', () => {
    expectRgbaClose(parseColor('#f00')!, { r: 1, g: 0, b: 0, a: 1 });
    expectRgbaClose(parseColor('#336699')!, { r: 0.2, g: 0.4, b: 0.6, a: 1 });
    expectRgbaClose(parseColor('#33669980')!, { r: 0.2, g: 0.4, b: 0.6, a: 128 / 255 });
    expectRgbaClose(parseColor('rgb(255, 128, 0)')!, { r: 1, g: 128 / 255, b: 0, a: 1 });
    expectRgbaClose(parseColor('rgba(51, 102, 153, 0.5)')!, { r: 0.2, g: 0.4, b: 0.6, a: 0.5 });
    expectRgbaClose(parseColor('hsl(120, 100%, 50%)')!, { r: 0, g: 1, b: 0, a: 1 });
    expectRgbaClose(parseColor('hsl(240 100% 50% / 0.25)')!, { r: 0, g: 0, b: 1, a: 0.25 });

    const oklabRed = parseColor('oklab(0.627955 0.224863 0.125846)')!;
    expect(oklabRed).not.toBeNull();
    expectRgbaClose(oklabRed, { r: 1, g: 0, b: 0, a: 1 }, 5e-3);

    const oklchWhite = parseColor('oklch(1 0 0)')!;
    expectRgbaClose(oklchWhite, { r: 1, g: 1, b: 1, a: 1 }, 5e-3);

    // Out-of-gamut OKLCH gets smoothly gamut-mapped into [0, 1] sRGB
    const wide = parseColor('oklch(0.7 0.37 150 / 0.8)')!;
    expect(wide.r).toBeGreaterThanOrEqual(0);
    expect(wide.r).toBeLessThanOrEqual(1);
    expect(wide.g).toBeGreaterThanOrEqual(0);
    expect(wide.g).toBeLessThanOrEqual(1);
    expect(wide.b).toBeGreaterThanOrEqual(0);
    expect(wide.b).toBeLessThanOrEqual(1);
    expect(wide.a).toBeCloseTo(0.8, 4);

    expect(parseColor('')).toBeNull();
    expect(parseColor('not-a-color')).toBeNull();
  });

  it('formats HEX with and without alpha', () => {
    const c: ColorRGBA = { r: 0.2, g: 0.4, b: 0.6, a: 0.5 };
    expect(rgbaToHex(c)).toBe('#336699');
    expect(rgbaToHex(c, false)).toBe('#336699');
    expect(rgbaToHex(c, true)).toBe('#33669980');
  });

  it('roundtrips RGBA <-> HSLA, HSVA, OKLab, OKLCH losslessly within sRGB', () => {
    const samples: ColorRGBA[] = [
      { r: 0, g: 0, b: 0, a: 1 },
      { r: 1, g: 1, b: 1, a: 1 },
      { r: 0.5, g: 0.5, b: 0.5, a: 0.75 },
      { r: 1, g: 0, b: 0, a: 1 },
      { r: 0.14, g: 0.52, b: 0.89, a: 0.9 },
      { r: 0.91, g: 0.72, b: 0.18, a: 0.4 },
    ];

    for (const c of samples) {
      expectRgbaClose(hslaToRgba(rgbaToHsla(c)), c, 1e-4);
      expectRgbaClose(hsvaToRgba(rgbaToHsva(c)), c, 1e-4);
      expectRgbaClose(oklabToRgba(rgbaToOklab(c)), c, 5e-4);
      expectRgbaClose(oklchToRgba(rgbaToOklch(c)), c, 5e-4);
    }
  });

  it('computes WCAG contrast ratios and classification levels', () => {
    const black: ColorRGBA = { r: 0, g: 0, b: 0, a: 1 };
    const white: ColorRGBA = { r: 1, g: 1, b: 1, a: 1 };
    const midGray: ColorRGBA = { r: 0.46, g: 0.46, b: 0.46, a: 1 };
    const lightGray: ColorRGBA = { r: 0.58, g: 0.58, b: 0.58, a: 1 };

    const maxRatio = wcagContrastRatio(black, white);
    expect(maxRatio).toBeCloseTo(21, 1);
    expect(wcagLevel(maxRatio)).toBe('AAA');

    const sameRatio = wcagContrastRatio(white, white);
    expect(sameRatio).toBeCloseTo(1, 3);
    expect(wcagLevel(sameRatio)).toBe('FAIL');

    const aaRatio = wcagContrastRatio(midGray, white);
    expect(aaRatio).toBeGreaterThanOrEqual(4.5);
    expect(aaRatio).toBeLessThan(7);
    expect(wcagLevel(aaRatio)).toBe('AA');

    const aaLargeRatio = wcagContrastRatio(lightGray, white);
    expect(aaLargeRatio).toBeGreaterThanOrEqual(3);
    expect(aaLargeRatio).toBeLessThan(4.5);
    expect(wcagLevel(aaLargeRatio)).toBe('AA_LARGE');

    // Semi-transparent foreground over white reduces contrast
    const translucentBlack: ColorRGBA = { r: 0, g: 0, b: 0, a: 0.5 };
    expect(wcagContrastRatio(translucentBlack, white)).toBeLessThan(5);
  });

  it('interpolates colors in srgb, oklab, and oklch', () => {
    const red: ColorRGBA = { r: 1, g: 0, b: 0, a: 1 };
    const blue: ColorRGBA = { r: 0, g: 0, b: 1, a: 0.5 };

    expectRgbaClose(interpolateColors(red, blue, 0, 'oklab'), red);
    expectRgbaClose(interpolateColors(red, blue, 1, 'oklab'), blue);

    const midSrgb = interpolateColors(red, blue, 0.5, 'srgb');
    expectRgbaClose(midSrgb, { r: 0.5, g: 0, b: 0.5, a: 0.75 });

    const midOklab = interpolateColors(red, blue, 0.5, 'oklab');
    const midOklch = interpolateColors(red, blue, 0.5, 'oklch');
    expect(midOklab.a).toBeCloseTo(0.75, 4);
    expect(midOklch.a).toBeCloseTo(0.75, 4);
    // OKLCH goes through hue arc rather than desaturated straight line in OKLab
    expect(rgbaToOklch(midOklch).c).toBeGreaterThan(rgbaToOklch(midOklab).c * 0.9);
  });
});

describe('@vector/effects — paints, strokes, swatches & history', () => {
  it('resolves gradient stops with sorting and opacity scaling', () => {
    const stops = resolveGradientStops(
      [
        { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } },
        { position: 0, color: { r: 1, g: 0, b: 0, a: 0.8 } },
      ],
      0.5
    );
    expect(stops[0]!.position).toBe(0);
    expect(stops[0]!.color.a).toBeCloseTo(0.4, 5);
    expect(stops[1]!.position).toBe(1);
    expect(stops[1]!.color.a).toBeCloseTo(0.5, 5);
  });

  it('computes linear gradient endpoints and radial gradient geometry', () => {
    const linear: StandardGradientPaint = {
      id: 'g1',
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
    const endpoints = getLinearGradientEndpoints(linear, 400, 200);
    expect(endpoints.start).toEqual({ x: 0, y: 100 });
    expect(endpoints.end).toEqual({ x: 400, y: 100 });
    expect(endpoints.length).toBeCloseTo(400, 5);
    expect(endpoints.angleDeg).toBeCloseTo(90, 5);

    const radial: StandardGradientPaint = {
      id: 'g2',
      type: 'GRADIENT_RADIAL',
      visible: true,
      opacity: 1,
      blendMode: 'NORMAL',
      stops: linear.stops,
      handlePositions: [
        { x: 0.5, y: 0.5 },
        { x: 1, y: 0.5 },
        { x: 0.5, y: 1 },
      ],
    };
    const geom = getRadialGradientGeometry(radial, 400, 200);
    expect(geom.center).toEqual({ x: 200, y: 100 });
    expect(geom.radiusX).toBeCloseTo(200, 5);
    expect(geom.radiusY).toBeCloseTo(100, 5);
    expect(geom.radius).toBeCloseTo(200, 5);
  });

  it('converts all Paint variants to CSS and resolves Paint & Stroke alignment', () => {
    const solid: Paint = {
      id: 'p1',
      type: 'SOLID',
      visible: true,
      opacity: 0.5,
      blendMode: 'NORMAL',
      color: { r: 1, g: 0, b: 0, a: 1 },
    };
    expect(paintToCss(solid)).toBe('rgba(255, 0, 0, 0.5)');
    expect(paintToCss({ ...solid, visible: false })).toBe('none');

    const angular: Paint = {
      id: 'p2',
      type: 'GRADIENT_ANGULAR',
      visible: true,
      opacity: 1,
      blendMode: 'NORMAL',
      stops: [
        { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
        { position: 1, color: { r: 0, g: 1, b: 0, a: 1 } },
      ],
      handlePositions: [
        { x: 0.5, y: 0.5 },
        { x: 1, y: 0.5 },
        { x: 0.5, y: 1 },
      ],
    };
    expect(paintToCss(angular)).toContain('conic-gradient(');

    const freeform: Paint = {
      id: 'p3',
      type: 'GRADIENT_FREEFORM',
      visible: true,
      opacity: 1,
      blendMode: 'NORMAL',
      mode: 'FREEFORM',
      points: [
        {
          id: 'pt1',
          x: 0.25,
          y: 0.25,
          color: { r: 1, g: 0.2, b: 0.4, a: 1 },
          radius: 0.6,
          strength: 1,
        },
      ],
    };
    expect(paintToCss(freeform)).toContain('radial-gradient(');
    expect(resolvePaint(freeform).type).toBe('GRADIENT_FREEFORM');

    const image: Paint = {
      id: 'p4',
      type: 'IMAGE',
      visible: true,
      opacity: 1,
      blendMode: 'NORMAL',
      assetId: 'asset-123',
      scaleMode: 'FILL',
    };
    expect(paintToCss(image)).toBe('url("asset://asset-123")');

    const strokeInside: Stroke = {
      id: 's1',
      visible: true,
      paints: [solid],
      weight: 8,
      align: 'INSIDE',
      cap: 'ROUND',
      join: 'MITER',
      miterLimit: 4,
      dashPattern: [4, 2],
      dashOffset: 1,
    };
    const resolvedInside = resolveStroke(strokeInside);
    expect(resolvedInside.boundsExpansion).toEqual({ innerOffset: 8, outerOffset: 0 });
    expect(getStrokeBoundsExpansion({ ...strokeInside, align: 'CENTER' })).toEqual({
      innerOffset: 4,
      outerOffset: 4,
    });
    expect(getStrokeBoundsExpansion({ ...strokeInside, align: 'OUTSIDE' })).toEqual({
      innerOffset: 0,
      outerOffset: 8,
    });
  });

  it('provides curated swatches, OKLCH harmonies, and a deduplicating color history ring buffer', () => {
    expect(DEFAULT_SWATCHES.length).toBeGreaterThanOrEqual(4);
    expect(DEFAULT_SWATCHES[0]!.swatches.length).toBeGreaterThanOrEqual(6);

    const base: ColorRGBA = { r: 0.15, g: 0.45, b: 0.9, a: 1 };
    const comp = OKLCH_HARMONY_GENERATOR(base, 'COMPLEMENTARY');
    expect(comp).toHaveLength(2);
    const triadic = OKLCH_HARMONY_GENERATOR.generate(base, 'TRIADIC');
    expect(triadic).toHaveLength(3);
    const mono = OKLCH_HARMONY_GENERATOR(base, 'MONOCHROMATIC', 6);
    expect(mono).toHaveLength(6);

    const history: ColorHistoryRingBuffer = createColorHistoryBuffer(3);
    const c1 = { r: 1, g: 0, b: 0, a: 1 };
    const c2 = { r: 0, g: 1, b: 0, a: 1 };
    const c3 = { r: 0, g: 0, b: 1, a: 1 };
    const c4 = { r: 1, g: 1, b: 0, a: 1 };

    history.push(c1);
    history.push(c2);
    history.push(c3);
    history.push(c1); // moves c1 to front without duplicating
    expect(history.size).toBe(3);
    expectRgbaClose(history.getAll()[0]!, c1);

    history.push(c4); // evicts oldest (c2)
    expect(history.size).toBe(3);
    expectRgbaClose(history.getAll()[0]!, c4);
    expectRgbaClose(history.getAll()[2]!, c3);
  });
});

describe('@vector/effects — raster metadata & export compatibility warnings', () => {
  it('identifies raster effects and builds metadata descriptors', () => {
    const effects: Effect[] = [
      {
        id: 'e1',
        type: 'DROP_SHADOW',
        kind: 'RASTER',
        visible: true,
        color: { r: 0, g: 0, b: 0, a: 0.4 },
        offset: { x: 0, y: 4 },
        radius: 12,
        spread: 0,
        blendMode: 'NORMAL',
        rasterDpi: 300,
      },
      {
        id: 'e2',
        type: 'NOISE',
        kind: 'RASTER',
        visible: true,
        amount: 0.2,
        monochrome: true,
        seed: 42,
      },
    ];

    expect(isRasterEffect(effects[0]!)).toBe(true);
    expect(isRasterEffect(effects[1]!)).toBe(true);
    expect(getEffectMetadata(effects[0]!).label).toBe('Raster (300 DPI)');
    expect(getEffectMetadata(effects[1]!).effectiveDpi).toBe(144);
  });

  it('produces accurate SVG, PDF, PNG, and FIGMA compatibility warnings', () => {
    const cleanVectorShape: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        fills: [
          {
            id: 'f1',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.1, g: 0.2, b: 0.3, a: 1 },
          },
        ],
        strokes: [
          {
            id: 's1',
            visible: true,
            paints: [
              {
                id: 'sp1',
                type: 'SOLID',
                visible: true,
                opacity: 1,
                blendMode: 'NORMAL',
                color: { r: 0, g: 0, b: 0, a: 1 },
              },
            ],
            weight: 2,
            align: 'CENTER',
            cap: 'ROUND',
            join: 'ROUND',
            miterLimit: 4,
            dashPattern: [],
            dashOffset: 0,
          },
        ],
      }),
      shapeKind: 'RECTANGLE',
    };

    expect(getExportCompatibilityWarnings(cleanVectorShape, 'SVG')).toEqual([]);
    expect(getExportCompatibilityWarnings(cleanVectorShape, 'PDF')).toEqual([]);
    expect(getExportCompatibilityWarnings(cleanVectorShape, 'PNG')).toEqual([]);
    expect(getExportCompatibilityWarnings(cleanVectorShape, 'FIGMA')).toEqual([]);

    const shadowAndInsideStroke: ShapeNode = {
      ...cleanVectorShape,
      strokes: [
        {
          ...cleanVectorShape.strokes[0]!,
          align: 'INSIDE',
        },
      ],
      effects: [
        {
          id: 'fx1',
          type: 'DROP_SHADOW',
          kind: 'RASTER',
          visible: true,
          color: { r: 0, g: 0, b: 0, a: 0.5 },
          offset: { x: 0, y: 4 },
          radius: 10,
          spread: 0,
          blendMode: 'NORMAL',
          rasterDpi: 72,
        },
        {
          id: 'fx2',
          type: 'NOISE',
          kind: 'RASTER',
          visible: true,
          amount: 0.15,
          monochrome: true,
          seed: 7,
        },
      ],
    };

    const svgWarnings = getExportCompatibilityWarnings(shadowAndInsideStroke, 'SVG');
    expect(svgWarnings.some((w) => w.includes('[RASTER EFFECT]') && w.includes('DROP_SHADOW'))).toBe(true);
    expect(svgWarnings.some((w) => w.includes('[RASTER EFFECT]') && w.includes('NOISE'))).toBe(true);
    expect(svgWarnings.some((w) => w.includes('[VECTOR OUTLINE]') && w.includes('INSIDE'))).toBe(true);

    const pdfWarnings = getExportCompatibilityWarnings(shadowAndInsideStroke, 'PDF');
    expect(pdfWarnings.some((w) => w.includes('[LOW DPI]') && w.includes('72 DPI'))).toBe(true);
    expect(pdfWarnings.some((w) => w.includes('[DPI]') && w.includes('NOISE'))).toBe(true);

    const figmaWarnings = getExportCompatibilityWarnings(shadowAndInsideStroke, 'FIGMA');
    expect(figmaWarnings.some((w) => w.includes('NOISE') && w.includes('no native Figma'))).toBe(true);

    // PNG handles raster effects natively unless rasterDpi < 72
    expect(getExportCompatibilityWarnings(shadowAndInsideStroke, 'PNG')).toEqual([]);

    const imageWithTextures: ImageNode = {
      ...createBaseNodeFields('IMAGE'),
      assetId: 'img-1',
      scaleMode: 'FILL',
      adjustments: {
        exposure: 0.3,
        contrast: 0,
        hue: 0,
        saturation: 0,
        temperature: 0,
        tint: 0,
        grayscale: false,
        levels: { black: 0, gamma: 1, white: 1 },
        curves: { master: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
        sharpen: 0,
      },
      printTextures: [
        {
          id: 'pt1',
          kind: 'halftone',
          visible: true,
          scale: 4,
          density: 0.5,
          intensity: 0.8,
          angle: 45,
          seed: 1,
          inkColors: [{ r: 0, g: 0, b: 0, a: 1 }],
          blendMode: 'MULTIPLY',
        },
      ],
    };

    const imgSvgWarnings = getExportCompatibilityWarnings(imageWithTextures, 'SVG');
    expect(imgSvgWarnings.some((w) => w.includes('print texture'))).toBe(true);
    expect(imgSvgWarnings.some((w) => w.includes('ImageAdjustments'))).toBe(true);
  });
});
