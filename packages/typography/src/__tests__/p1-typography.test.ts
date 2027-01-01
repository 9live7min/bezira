import {
  createBaseNodeFields,
  type TextNode,
  type VectorNetwork,
} from '@vector/core-doc';
import { describe, expect, it } from 'vitest';

async function loadNodeFs(): Promise<{
  existsSync(p: string): boolean;
  readFileSync(p: string): Uint8Array;
}> {
  const modName = 'node:fs';
  return (await import(/* @vite-ignore */ modName)) as {
    existsSync(p: string): boolean;
    readFileSync(p: string): Uint8Array;
  };
}
import {
  buildPathArcLengthLut,
  FontRegistry,
  KINSOKU_NO_END,
  KINSOKU_NO_START,
  layoutText,
  resolveFontSubstitutions,
  samplePathAtDistance,
  substituteFontInNode,
  svgPathDataToCubicSegments,
  textNodeToVectorNetwork,
  type ExtendedTextPathBind,
} from '../index.js';

function makeTextNode(overrides: Partial<TextNode> = {}): TextNode {
  const rawText = overrides.rawText ?? 'Hello';
  const defaultRun = {
    start: 0,
    end: rawText.length,
    fontFamily: 'Inter',
    fontWeight: 400,
    fontStyle: 'normal' as const,
    fontSize: 20,
    lineHeight: { unit: 'AUTO' as const, value: 0 },
    letterSpacing: { unit: 'PIXELS' as const, value: 0 },
  };
  return {
    ...createBaseNodeFields('TEXT', {
      size: overrides.size ?? { width: 400, height: 200 },
      fills: overrides.fills ?? [
        {
          id: 'fill_1',
          type: 'SOLID',
          visible: true,
          opacity: 1,
          blendMode: 'NORMAL',
          color: { r: 0, g: 0, b: 0, a: 1 },
        },
      ],
    }),
    rawText,
    runs: overrides.runs ?? [defaultRun],
    boxMode: overrides.boxMode ?? 'POINT',
    writingMode: overrides.writingMode ?? 'HORIZONTAL_TB',
    verticalAlign: overrides.verticalAlign ?? 'TOP',
    textAlign: overrides.textAlign ?? 'LEFT',
    ...overrides,
  };
}

describe('@vector/typography P1 advanced typography', () => {
  it('applies OpenType features (liga, kern, smcp, tnum, ss01) via fontkit layout', async () => {
    const { existsSync, readFileSync } = await loadNodeFs();
    const calibriPath = 'C:\\Windows\\Fonts\\calibri.ttf';
    const arialPath = 'C:\\Windows\\Fonts\\arial.ttf';
    if (!existsSync(calibriPath) || !existsSync(arialPath)) {
      return;
    }

    const registry = new FontRegistry();
    registry.registerFont('Calibri', readFileSync(calibriPath));
    registry.registerFont('Arial', readFileSync(arialPath));

    const caps = registry.getFontCapabilities('Calibri');
    expect(caps?.availableFeatures).toContain('liga');
    expect(caps?.availableFeatures).toContain('smcp');
    expect(caps?.availableFeatures).toContain('tnum');

    // 1. Standard ligatures (liga)
    const ligaOn = layoutText(
      makeTextNode({
        rawText: 'fi',
        runs: [
          {
            start: 0,
            end: 2,
            fontFamily: 'Calibri',
            fontWeight: 400,
            fontStyle: 'normal',
            fontSize: 32,
            lineHeight: { unit: 'AUTO', value: 0 },
            letterSpacing: { unit: 'PIXELS', value: 0 },
            openTypeFeatures: { liga: true },
          },
        ],
      }),
      registry
    );
    const ligaOff = layoutText(
      makeTextNode({
        rawText: 'fi',
        runs: [
          {
            start: 0,
            end: 2,
            fontFamily: 'Calibri',
            fontWeight: 400,
            fontStyle: 'normal',
            fontSize: 32,
            lineHeight: { unit: 'AUTO', value: 0 },
            letterSpacing: { unit: 'PIXELS', value: 0 },
            openTypeFeatures: { liga: false },
          },
        ],
      }),
      registry
    );
    expect(ligaOn.glyphs).toHaveLength(1);
    expect(ligaOff.glyphs).toHaveLength(2);
    expect(ligaOn.glyphs[0]!.glyphId).not.toBe(ligaOff.glyphs[0]!.glyphId);

    // 2. Kerning (kern)
    const kernOn = layoutText(
      makeTextNode({
        rawText: 'AV',
        runs: [
          {
            start: 0,
            end: 2,
            fontFamily: 'Calibri',
            fontWeight: 400,
            fontStyle: 'normal',
            fontSize: 40,
            lineHeight: { unit: 'AUTO', value: 0 },
            letterSpacing: { unit: 'PIXELS', value: 0 },
            openTypeFeatures: { kern: true },
          },
        ],
      }),
      registry
    );
    const kernOff = layoutText(
      makeTextNode({
        rawText: 'AV',
        runs: [
          {
            start: 0,
            end: 2,
            fontFamily: 'Calibri',
            fontWeight: 400,
            fontStyle: 'normal',
            fontSize: 40,
            lineHeight: { unit: 'AUTO', value: 0 },
            letterSpacing: { unit: 'PIXELS', value: 0 },
            openTypeFeatures: { kern: false },
          },
        ],
      }),
      registry
    );
    expect(kernOn.glyphs[1]!.x).toBeLessThan(kernOff.glyphs[1]!.x);

    // 3. Small caps (smcp)
    const smcpOff = layoutText(
      makeTextNode({
        rawText: 'Hello',
        runs: [
          {
            start: 0,
            end: 5,
            fontFamily: 'Calibri',
            fontWeight: 400,
            fontStyle: 'normal',
            fontSize: 24,
            lineHeight: { unit: 'AUTO', value: 0 },
            letterSpacing: { unit: 'PIXELS', value: 0 },
          },
        ],
      }),
      registry
    );
    const smcpOn = layoutText(
      makeTextNode({
        rawText: 'Hello',
        runs: [
          {
            start: 0,
            end: 5,
            fontFamily: 'Calibri',
            fontWeight: 400,
            fontStyle: 'normal',
            fontSize: 24,
            lineHeight: { unit: 'AUTO', value: 0 },
            letterSpacing: { unit: 'PIXELS', value: 0 },
            openTypeFeatures: { smcp: true },
          },
        ],
      }),
      registry
    );
    expect(smcpOn.glyphs[1]!.glyphId).not.toBe(smcpOff.glyphs[1]!.glyphId);
    expect(smcpOn.glyphs[4]!.glyphId).not.toBe(smcpOff.glyphs[4]!.glyphId);

    // 4. Tabular figures (tnum) vs proportional figures (pnum)
    const tnumRes = layoutText(
      makeTextNode({
        rawText: '1234',
        runs: [
          {
            start: 0,
            end: 4,
            fontFamily: 'Calibri',
            fontWeight: 400,
            fontStyle: 'normal',
            fontSize: 24,
            lineHeight: { unit: 'AUTO', value: 0 },
            letterSpacing: { unit: 'PIXELS', value: 0 },
            openTypeFeatures: { tnum: true },
          },
        ],
      }),
      registry
    );
    const pnumRes = layoutText(
      makeTextNode({
        rawText: '1234',
        runs: [
          {
            start: 0,
            end: 4,
            fontFamily: 'Calibri',
            fontWeight: 400,
            fontStyle: 'normal',
            fontSize: 24,
            lineHeight: { unit: 'AUTO', value: 0 },
            letterSpacing: { unit: 'PIXELS', value: 0 },
            openTypeFeatures: { pnum: true },
          },
        ],
      }),
      registry
    );
    expect(tnumRes.glyphs[0]!.advanceWidth).toBeCloseTo(
      tnumRes.glyphs[3]!.advanceWidth,
      4
    );
    expect(pnumRes.glyphs[0]!.advanceWidth).toBeLessThan(
      pnumRes.glyphs[3]!.advanceWidth
    );

    // 5. Stylistic Set 01 (ss01) on Arial ('Il')
    const ssOff = layoutText(
      makeTextNode({
        rawText: 'Il',
        runs: [
          {
            start: 0,
            end: 2,
            fontFamily: 'Arial',
            fontWeight: 400,
            fontStyle: 'normal',
            fontSize: 24,
            lineHeight: { unit: 'AUTO', value: 0 },
            letterSpacing: { unit: 'PIXELS', value: 0 },
          },
        ],
      }),
      registry
    );
    const ssOn = layoutText(
      makeTextNode({
        rawText: 'Il',
        runs: [
          {
            start: 0,
            end: 2,
            fontFamily: 'Arial',
            fontWeight: 400,
            fontStyle: 'normal',
            fontSize: 24,
            lineHeight: { unit: 'AUTO', value: 0 },
            letterSpacing: { unit: 'PIXELS', value: 0 },
            openTypeFeatures: { ss01: true },
          },
        ],
      }),
      registry
    );
    expect(ssOn.glyphs[0]!.glyphId).not.toBe(ssOff.glyphs[0]!.glyphId);
    expect(ssOn.glyphs[1]!.glyphId).not.toBe(ssOff.glyphs[1]!.glyphId);

    // 6. Array form of openTypeFeatures (e.g. ['smcp']) also works via font.layout
    const smcpArray = layoutText(
      makeTextNode({
        rawText: 'Hello',
        runs: [
          {
            start: 0,
            end: 5,
            fontFamily: 'Calibri',
            fontWeight: 400,
            fontStyle: 'normal',
            fontSize: 24,
            lineHeight: { unit: 'AUTO', value: 0 },
            letterSpacing: { unit: 'PIXELS', value: 0 },
            openTypeFeatures: ['smcp'] as unknown as Record<string, boolean>,
          },
        ],
      }),
      registry
    );
    expect(smcpArray.glyphs.map((g) => g.glyphId)).toEqual(
      smcpOn.glyphs.map((g) => g.glyphId)
    );
  });

  it('applies Variable Font axes (wght, wdth) via font.getVariation without path cache collision', async () => {
    const { existsSync, readFileSync } = await loadNodeFs();
    const bahnPath = 'C:\\Windows\\Fonts\\bahnschrift.ttf';
    if (!existsSync(bahnPath)) {
      return;
    }

    const registry = new FontRegistry();
    const reg = registry.registerFont('Bahnschrift', readFileSync(bahnPath));
    expect(reg.variationAxes.wght).toBeDefined();
    expect(reg.variationAxes.wdth).toBeDefined();

    const lightCondensed = layoutText(
      makeTextNode({
        rawText: 'A',
        runs: [
          {
            start: 0,
            end: 1,
            fontFamily: 'Bahnschrift',
            fontWeight: 400,
            fontStyle: 'normal',
            fontSize: 40,
            lineHeight: { unit: 'AUTO', value: 0 },
            letterSpacing: { unit: 'PIXELS', value: 0 },
            variableAxes: { wght: 300, wdth: 75 },
          },
        ],
      }),
      registry
    );

    const boldRegular = layoutText(
      makeTextNode({
        rawText: 'A',
        runs: [
          {
            start: 0,
            end: 1,
            fontFamily: 'Bahnschrift',
            fontWeight: 400,
            fontStyle: 'normal',
            fontSize: 40,
            lineHeight: { unit: 'AUTO', value: 0 },
            letterSpacing: { unit: 'PIXELS', value: 0 },
            variableAxes: { wght: 700, wdth: 100 },
          },
        ],
      }),
      registry
    );

    expect(boldRegular.glyphs[0]!.advanceWidth).toBeGreaterThan(
      lightCondensed.glyphs[0]!.advanceWidth
    );
    expect(boldRegular.glyphs[0]!.pathD).not.toBe(
      lightCondensed.glyphs[0]!.pathD
    );

    // Out-of-range axes clamp cleanly and fontWeight maps to wght when omitted
    const autoWeightBold = layoutText(
      makeTextNode({
        rawText: 'A',
        runs: [
          {
            start: 0,
            end: 1,
            fontFamily: 'Bahnschrift',
            fontWeight: 700,
            fontStyle: 'normal',
            fontSize: 40,
            lineHeight: { unit: 'AUTO', value: 0 },
            letterSpacing: { unit: 'PIXELS', value: 0 },
          },
        ],
      }),
      registry
    );
    expect(autoWeightBold.glyphs[0]!.advanceWidth).toBeCloseTo(
      boldRegular.glyphs[0]!.advanceWidth,
      4
    );

    // Clamping test for opsz/slnt/wght/wdth via getVariationFont
    const variedClamped = registry.getVariationFont(reg, {
      wght: 1200,
      wdth: 10,
      opsz: 24,
      slnt: -12,
    });
    expect(variedClamped).toBeDefined();
  });

  it('lays out multi-column Japanese VERTICAL_RL with upright CJK, rotated Latin/digits, punctuation placement, and kinsoku stability on fallback', async () => {
    const { existsSync, readFileSync } = await loadNodeFs();
    const fallbackRegistry = new FontRegistry();
    const jpText = '日本語「縦書き」A1テスト，東京。';
    const node = makeTextNode({
      rawText: jpText,
      boxMode: 'AREA_AUTO_HEIGHT',
      writingMode: 'VERTICAL_RL',
      size: { width: 200, height: 100 }, // fits 5 CJK glyphs per column at 20px
      runs: [
        {
          start: 0,
          end: jpText.length,
          fontFamily: 'MissingJPFont',
          fontWeight: 400,
          fontStyle: 'normal',
          fontSize: 20,
          lineHeight: { unit: 'PIXELS', value: 30 },
          letterSpacing: { unit: 'PIXELS', value: 0 },
        },
      ],
    });

    const fallbackRes = layoutText(node, fallbackRegistry);
    expect(fallbackRes.missingFonts).toEqual(['MissingJPFont']);
    expect(fallbackRes.lines.length).toBeGreaterThanOrEqual(3);

    // Columns progress right-to-left
    for (let i = 1; i < fallbackRes.lines.length; i += 1) {
      expect(fallbackRes.lines[i - 1]!.x).toBeGreaterThan(
        fallbackRes.lines[i]!.x
      );
    }

    // Kinsoku invariants on every column break
    for (let i = 1; i < fallbackRes.lines.length; i += 1) {
      const col = fallbackRes.lines[i]!;
      const firstCh = fallbackRes.glyphs[col.glyphStart]?.unicode ?? '';
      expect(KINSOKU_NO_START.includes(firstCh)).toBe(false);
    }
    for (let i = 0; i < fallbackRes.lines.length - 1; i += 1) {
      const col = fallbackRes.lines[i]!;
      const lastCh = fallbackRes.glyphs[col.glyphEnd - 1]?.unicode ?? '';
      expect(KINSOKU_NO_END.includes(lastCh)).toBe(false);
    }

    // Upright CJK, rotated brackets (fallback), rotated Latin/digits, corner comma/period
    const byChar = (ch: string) =>
      fallbackRes.glyphs.find((g) => g.unicode === ch)!;
    expect(byChar('日').rotationRad).toBe(0);
    expect(byChar('「').rotationRad).toBeCloseTo(Math.PI / 2, 5);
    expect(byChar('」').rotationRad).toBeCloseTo(Math.PI / 2, 5);
    expect(byChar('A').rotationRad).toBeCloseTo(Math.PI / 2, 5);
    expect(byChar('1').rotationRad).toBeCloseTo(Math.PI / 2, 5);
    expect(byChar('，').rotationRad).toBe(0);
    expect(byChar('。').rotationRad).toBe(0);

    // Comma '，' is shifted right relative to a standard CJK glyph in the same column
    const colOfComma = fallbackRes.lines.find(
      (l) =>
        fallbackRes.glyphs
          .slice(l.glyphStart, l.glyphEnd)
          .some((g) => g.unicode === '，')
    )!;
    const sameColCjk = fallbackRes.glyphs
      .slice(colOfComma.glyphStart, colOfComma.glyphEnd)
      .find((g) => g.unicode === 'ト' || g.unicode === '東')!;
    expect(byChar('，').x).toBeGreaterThan(sameColCjk.x);

    // Line-breaking stability when real CJK font is loaded vs fallback
    const yuPath = 'C:\\Windows\\Fonts\\YuGothR.ttc';
    if (existsSync(yuPath)) {
      const realRegistry = new FontRegistry();
      realRegistry.registerFont('Yu Gothic', readFileSync(yuPath), {
        sourcePath: yuPath,
      });
      const substituted = substituteFontInNode(node, 'MissingJPFont', 'Yu Gothic');
      const realRes = layoutText(substituted, realRegistry);
      expect(realRes.missingFonts).toEqual([]);

      // CJK-only kinsoku line breaks remain stable between fallback and real CJK font
      const cjkOnly = makeTextNode({
        rawText: '日本語「縦書き」テスト，東京。',
        boxMode: 'AREA_AUTO_HEIGHT',
        writingMode: 'VERTICAL_RL',
        size: { width: 200, height: 100 },
        runs: [
          {
            start: 0,
            end: 15,
            fontFamily: 'UnknownFallbackJP',
            fontWeight: 400,
            fontStyle: 'normal',
            fontSize: 20,
            lineHeight: { unit: 'PIXELS', value: 30 },
            letterSpacing: { unit: 'PIXELS', value: 0 },
          },
        ],
      });
      const fbCjk = layoutText(cjkOnly, fallbackRegistry);
      const realCjk = layoutText(
        substituteFontInNode(cjkOnly, 'UnknownFallbackJP', 'Yu Gothic'),
        realRegistry
      );
      expect(realCjk.lines.map((l) => [l.startIndex, l.endIndex])).toEqual(
        fbCjk.lines.map((l) => [l.startIndex, l.endIndex])
      );

      // OpenType 'vert' produces vertical punctuation glyph IDs distinct from horizontal layout
      const horizPunct = layoutText(
        makeTextNode({
          rawText: '，。、「」『』（）',
          writingMode: 'HORIZONTAL_TB',
          runs: [
            {
              start: 0,
              end: 9,
              fontFamily: 'Yu Gothic',
              fontWeight: 400,
              fontStyle: 'normal',
              fontSize: 20,
              lineHeight: { unit: 'PIXELS', value: 30 },
              letterSpacing: { unit: 'PIXELS', value: 0 },
            },
          ],
        }),
        realRegistry
      );
      const vertPunct = layoutText(
        makeTextNode({
          rawText: '，。、「」『』（）',
          writingMode: 'VERTICAL_RL',
          runs: [
            {
              start: 0,
              end: 9,
              fontFamily: 'Yu Gothic',
              fontWeight: 400,
              fontStyle: 'normal',
              fontSize: 20,
              lineHeight: { unit: 'PIXELS', value: 30 },
              letterSpacing: { unit: 'PIXELS', value: 0 },
            },
          ],
        }),
        realRegistry
      );
      for (let i = 0; i < 9; i += 1) {
        expect(vertPunct.glyphs[i]!.glyphId).not.toBe(
          horizPunct.glyphs[i]!.glyphId
        );
        expect(vertPunct.glyphs[i]!.rotationRad).toBe(0);
      }
    }
  });

  it('substitutes fonts immutably via substituteFontInNode and resolveFontSubstitutions', async () => {
    const { existsSync, readFileSync } = await loadNodeFs();
    const arialPath = 'C:\\Windows\\Fonts\\arial.ttf';
    const registry = new FontRegistry();
    if (existsSync(arialPath)) {
      registry.registerFont('Arial', readFileSync(arialPath));
    }

    const original = makeTextNode({
      rawText: 'Title Body',
      missingFonts: ['MissingDisplay', 'MissingBody'],
      runs: [
        {
          start: 0,
          end: 6,
          fontFamily: 'MissingDisplay',
          fontWeight: 700,
          fontStyle: 'normal',
          fontSize: 28,
          lineHeight: { unit: 'AUTO', value: 0 },
          letterSpacing: { unit: 'PIXELS', value: 0 },
        },
        {
          start: 6,
          end: 10,
          fontFamily: 'MissingBody',
          fontWeight: 400,
          fontStyle: 'normal',
          fontSize: 16,
          lineHeight: { unit: 'AUTO', value: 0 },
          letterSpacing: { unit: 'PIXELS', value: 0 },
        },
      ],
    });

    const singleSub = substituteFontInNode(original, 'missingdisplay', 'Arial');
    expect(original.runs[0]!.fontFamily).toBe('MissingDisplay');
    expect(singleSub.runs[0]!.fontFamily).toBe('Arial');
    expect(singleSub.runs[1]!.fontFamily).toBe('MissingBody');
    expect(singleSub.missingFonts).toEqual(['MissingBody']);
    expect(singleSub.fontReplacements?.missingdisplay).toBe('Arial');

    const multiSub = resolveFontSubstitutions(original, {
      MissingDisplay: 'Arial',
      MissingBody: 'Arial',
    });
    expect(multiSub.runs[0]!.fontFamily).toBe('Arial');
    expect(multiSub.runs[1]!.fontFamily).toBe('Arial');
    expect(multiSub.missingFonts).toEqual([]);

    if (existsSync(arialPath)) {
      const laidOut = layoutText(multiSub, registry);
      expect(laidOut.missingFonts).toEqual([]);
      expect(laidOut.glyphs[0]!.pathD.length).toBeGreaterThan(10);
    }
  });

  it('positions and rotates glyphs along cubic Bezier LUT via TextPathBind (pathData and VectorNetwork)', async () => {
    const { existsSync, readFileSync } = await loadNodeFs();
    const registry = new FontRegistry();

    // 1. Arc-length LUT accuracy on diagonal line
    const diagSegs = svgPathDataToCubicSegments('M 0 0 L 300 400');
    const diagLut = buildPathArcLengthLut(diagSegs.segments, diagSegs.isClosed);
    expect(diagLut.totalLength).toBeCloseTo(500, 3);
    const midSample = samplePathAtDistance(diagLut, 250);
    expect(midSample.x).toBeCloseTo(150, 3);
    expect(midSample.y).toBeCloseTo(200, 3);
    expect(midSample.rotationRad).toBeCloseTo(Math.atan2(400, 300), 4);

    // 2. Horizontal path alignments (LEFT / CENTER / RIGHT) and startOffset
    const mkPathNode = (
      align: 'LEFT' | 'CENTER' | 'RIGHT',
      startOffset: number,
      flipSide = false
    ) =>
      makeTextNode({
        rawText: 'ABCD',
        pathBind: {
          pathNodeId: 'path_1',
          pathData: 'M 0 100 L 400 100',
          startOffset,
          align,
          flipSide,
        } as ExtendedTextPathBind,
      });

    const leftRes = layoutText(mkPathNode('LEFT', 25), registry);
    const centerRes = layoutText(mkPathNode('CENTER', 0), registry);
    const rightRes = layoutText(mkPathNode('RIGHT', 0), registry);
    const flippedRes = layoutText(mkPathNode('LEFT', 25, true), registry);

    expect(leftRes.glyphs[0]!.x).toBeCloseTo(25, 3);
    expect(leftRes.glyphs[0]!.y).toBeCloseTo(100, 3);
    expect(leftRes.glyphs[0]!.rotationRad).toBeCloseTo(0, 5);

    const centerMidX =
      (centerRes.glyphs[0]!.x +
        centerRes.glyphs[3]!.x +
        centerRes.glyphs[3]!.advanceWidth) /
      2;
    expect(centerMidX).toBeCloseTo(200, 1);

    const rightEndX =
      rightRes.glyphs[3]!.x + rightRes.glyphs[3]!.advanceWidth;
    expect(rightEndX).toBeCloseTo(400, 1);

    // flipSide reverses tangent by pi and traverses from the end
    expect(Math.abs(flippedRes.glyphs[0]!.rotationRad)).toBeCloseTo(
      Math.PI,
      5
    );
    expect(flippedRes.glyphs[0]!.x).toBeGreaterThan(300);
    expect(flippedRes.glyphs[3]!.x).toBeLessThan(flippedRes.glyphs[0]!.x);

    // 3. Cubic Bezier curve via resolvePath(pathNodeId) -> VectorNetwork
    const waveNetwork: VectorNetwork = {
      vertices: [
        { id: 'v0', x: 0, y: 150, handleMirroring: 'NONE' },
        { id: 'v1', x: 300, y: 150, handleMirroring: 'NONE' },
      ],
      segments: [
        {
          id: 's0',
          start: 'v0',
          end: 'v1',
          tangentStart: { x: 100, y: -150 },
          tangentEnd: { x: -100, y: 150 },
        },
      ],
      regions: [],
    };

    const waveNode = makeTextNode({
      rawText: 'CURVED PATH',
      pathBind: {
        pathNodeId: 'wave_path_id',
        startOffset: 10,
        align: 'LEFT',
      },
    });

    const waveRes = layoutText(waveNode, registry, {
      resolvePath: (id) => (id === 'wave_path_id' ? waveNetwork : null),
    });

    expect(waveRes.glyphs).toHaveLength(11);
    // Early glyphs climb upward (negative tangent angle), middle/later glyphs descend (positive tangent angle)
    expect(waveRes.glyphs[0]!.rotationRad).toBeLessThan(-0.3);
    const maxPositiveSlope = Math.max(
      ...waveRes.glyphs.map((g) => g.rotationRad)
    );
    expect(maxPositiveSlope).toBeGreaterThan(0.2);
    expect(waveRes.glyphs[0]!.y).toBeLessThan(150);

    // 3b. Circular SVG arc pathData: glyphs wrap around circle with smooth tangent rotation
    const circleNode = makeTextNode({
      rawText: 'AROUND CIRCLE',
      pathBind: {
        pathNodeId: 'circle_id',
        pathData: 'M 200 100 A 100 100 0 1 1 199.9 100 Z',
        startOffset: 0,
        align: 'CENTER',
      } as ExtendedTextPathBind,
    });
    const circleRes = layoutText(circleNode, registry);
    expect(circleRes.glyphs).toHaveLength(13);
    const firstRot = circleRes.glyphs[0]!.rotationRad;
    const lastRot = circleRes.glyphs[circleRes.glyphs.length - 1]!.rotationRad;
    expect(Math.abs(lastRot - firstRot)).toBeGreaterThan(0.5);

    // 4. Vector outline conversion respects pathBind rotation when real font is loaded
    const arialPath = 'C:\\Windows\\Fonts\\arial.ttf';
    if (existsSync(arialPath)) {
      registry.registerFont('Arial', readFileSync(arialPath));
      const vecText = makeTextNode({
        rawText: 'HI',
        runs: [
          {
            start: 0,
            end: 2,
            fontFamily: 'Arial',
            fontWeight: 400,
            fontStyle: 'normal',
            fontSize: 24,
            lineHeight: { unit: 'AUTO', value: 0 },
            letterSpacing: { unit: 'PIXELS', value: 0 },
          },
        ],
        pathBind: {
          pathNodeId: 'wave_path_id',
          startOffset: 20,
          align: 'LEFT',
        },
      });
      const net = textNodeToVectorNetwork(vecText, registry, {
        resolvePath: () => waveNetwork,
      });
      expect(net.vertices.length).toBeGreaterThan(8);
      expect(net.regions[0]!.loops.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('parses real OpenType/TTC font family names instead of raw .TTF filenames during scanWindowsSystemFonts', async () => {
    const { existsSync } = await loadNodeFs();
    const registry = new FontRegistry();
    const scanned = await registry.scanWindowsSystemFonts({ load: false });
    if (scanned.length > 0) {
      // No scanned SFNT/TTC entry should retain raw ".TTF"/".OTF"/".TTC" filename extensions
      const rawExtEntries = scanned.filter((s) =>
        /\.(ttf|otf|ttc)$/i.test(s.familyName ?? s.familyGuess)
      );
      expect(rawExtEntries).toHaveLength(0);

      const families = new Set(
        scanned.map((s) => (s.familyName ?? s.familyGuess).toLowerCase())
      );
      expect(families.size).toBeGreaterThan(15);
      expect(families.has('arial') || families.has('segoe ui')).toBe(true);

      // Lazy on-demand load by real family name works for headless export/outlining
      const loaded = await registry.ensureFamilyLoaded('Arial');
      if (existsSync('C:\\Windows\\Fonts\\arial.ttf')) {
        expect(loaded).toBe(true);
        expect(registry.resolveFont('Arial')).not.toBeNull();
      }
    }
  });
});
