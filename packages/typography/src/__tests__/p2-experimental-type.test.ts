import {
  createBaseNodeFields,
  type ExperimentalTypeSpec,
  type TextNode,
  type VectorNetwork,
} from '@vector/core-doc';
import { describe, expect, it } from 'vitest';
import {
  EXPERIMENTAL_TYPE_MODES,
  FontRegistry,
  layoutText,
  textNodeToVectorNetwork,
} from '../index.js';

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

function makeExperimentalNode(
  experimental: ExperimentalTypeSpec,
  overrides: Partial<TextNode> = {}
): TextNode {
  const rawText = overrides.rawText ?? 'VECTOR TYPE 2026';
  return {
    ...createBaseNodeFields('TEXT', {
      size: overrides.size ?? { width: 320, height: 240 },
      fills: overrides.fills ?? [
        {
          id: 'fill_1',
          type: 'SOLID',
          visible: true,
          opacity: 1,
          blendMode: 'NORMAL',
          color: { r: 0.1, g: 0.1, b: 0.1, a: 1 },
        },
      ],
    }),
    rawText,
    runs: overrides.runs ?? [
      {
        start: 0,
        end: rawText.length,
        fontFamily: 'Inter',
        fontWeight: 400,
        fontStyle: 'normal',
        fontSize: 18,
        lineHeight: { unit: 'AUTO', value: 0 },
        letterSpacing: { unit: 'PIXELS', value: 0 },
      },
    ],
    boxMode: overrides.boxMode ?? 'POINT',
    writingMode: 'HORIZONTAL_TB',
    verticalAlign: 'TOP',
    textAlign: 'LEFT',
    experimental,
    ...overrides,
  };
}

describe('@vector/typography P2 experimental typography (12 modes)', () => {
  it('exposes all 12 experimental typography modes and runs non-destructively', () => {
    expect(EXPERIMENTAL_TYPE_MODES).toHaveLength(12);
    const registry = new FontRegistry();

    for (const mode of EXPERIMENTAL_TYPE_MODES) {
      const node = makeExperimentalNode({ mode, seed: 42, params: {} });
      const snapRaw = node.rawText;
      const snapRuns = JSON.stringify(node.runs);

      const res = layoutText(node, registry);
      expect(res.glyphs.length).toBeGreaterThan(0);
      expect(res.lines.length).toBeGreaterThan(0);
      expect(Number.isFinite(res.bounds.width)).toBe(true);
      expect(Number.isFinite(res.bounds.height)).toBe(true);
      expect(node.rawText).toBe(snapRaw);
      expect(JSON.stringify(node.runs)).toBe(snapRuns);
    }
  });

  it('1. radialArray arranges glyphs around circle and radial spokes', () => {
    const registry = new FontRegistry();
    const ringNode = makeExperimentalNode(
      {
        mode: 'radialArray',
        seed: 1,
        params: { centerX: 150, centerY: 150, radius: 80, alignTangent: true },
      },
      { rawText: 'ABCDEFGH' }
    );
    const ringRes = layoutText(ringNode, registry);
    expect(ringRes.glyphs).toHaveLength(8);
    // All glyph centers should lie ~80px from (150, 150)
    for (const g of ringRes.glyphs) {
      const mx = g.x + (g.advanceWidth * 0.5) * Math.cos(g.rotationRad);
      const my = g.y + (g.advanceWidth * 0.5) * Math.sin(g.rotationRad);
      const dist = Math.hypot(mx - 150, my - 150);
      expect(dist).toBeCloseTo(80, 1);
    }
    const uniqueAngles = new Set(
      ringRes.glyphs.map((g) => Math.round(g.rotationRad * 1000))
    );
    expect(uniqueAngles.size).toBe(8);

    const spokeNode = makeExperimentalNode(
      {
        mode: 'radialArray',
        seed: 1,
        params: {
          centerX: 150,
          centerY: 150,
          radius: 40,
          radialSpoke: true,
          spokes: 4,
          ringSpacing: 25,
        },
      },
      { rawText: '12345678' }
    );
    const spokeRes = layoutText(spokeNode, registry);
    expect(spokeRes.glyphs).toHaveLength(8);
    // Glyph 0 and Glyph 1 share spoke 0 angle at different radii (40 vs 65)
    expect(spokeRes.glyphs[0]!.rotationRad).toBeCloseTo(
      spokeRes.glyphs[1]!.rotationRad,
      5
    );
  });

  it('2. wave applies sinusoidal Y displacement and tangent rotation', () => {
    const registry = new FontRegistry();
    const node = makeExperimentalNode(
      {
        mode: 'wave',
        seed: 1,
        params: { amplitude: 30, frequency: 0.05, rotateToTangent: true },
      },
      { rawText: 'WAVEFORMTEXT' }
    );
    const res = layoutText(node, registry);
    const ys = res.glyphs.map((g) => g.y);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(20);
    expect(res.glyphs.some((g) => Math.abs(g.rotationRad) > 0.1)).toBe(true);
  });

  it('3. grid arranges glyphs into rows and columns with cell spacing', () => {
    const registry = new FontRegistry();
    const node = makeExperimentalNode(
      {
        mode: 'grid',
        seed: 1,
        params: { columns: 3, colSpacing: 40, rowSpacing: 36 },
      },
      { rawText: '1234567' }
    );
    const res = layoutText(node, registry);
    expect(res.lines).toHaveLength(3);
    expect(res.glyphs[0]!.y).toBeCloseTo(res.glyphs[2]!.y, 4);
    expect(res.glyphs[3]!.y - res.glyphs[0]!.y).toBeCloseTo(36, 4);
    expect(res.glyphs[1]!.x - res.glyphs[0]!.x).toBeGreaterThan(30);
  });

  it('4. trackingGradient monotonically increases spacing across glyphs', () => {
    const registry = new FontRegistry();
    const node = makeExperimentalNode(
      {
        mode: 'trackingGradient',
        seed: 1,
        params: { startTracking: 0, endTracking: 30, easing: 'linear' },
      },
      { rawText: 'AAAAA' }
    );
    const res = layoutText(node, registry);
    const gaps: number[] = [];
    for (let i = 1; i < res.glyphs.length; i += 1) {
      gaps.push(res.glyphs[i]!.x - res.glyphs[i - 1]!.x);
    }
    expect(gaps[1]!).toBeGreaterThan(gaps[0]!);
    expect(gaps[2]!).toBeGreaterThan(gaps[1]!);
    expect(gaps[3]!).toBeGreaterThan(gaps[2]!);
  });

  it('5. sizeGradient scales fontSize, advanceWidth, and pathD outlines', async () => {
    const { existsSync, readFileSync } = await loadNodeFs();
    const registry = new FontRegistry();
    const arialPath = 'C:\\Windows\\Fonts\\arial.ttf';
    const hasArial = existsSync(arialPath);
    if (hasArial) {
      registry.registerFont('Arial', readFileSync(arialPath));
    }

    const node = makeExperimentalNode(
      {
        mode: 'sizeGradient',
        seed: 1,
        params: { startScale: 0.5, endScale: 2.5, baselineAlign: 'BASELINE' },
      },
      {
        rawText: 'AAAAA',
        runs: [
          {
            start: 0,
            end: 5,
            fontFamily: hasArial ? 'Arial' : 'Inter',
            fontWeight: 400,
            fontStyle: 'normal',
            fontSize: 20,
            lineHeight: { unit: 'AUTO', value: 0 },
            letterSpacing: { unit: 'PIXELS', value: 0 },
          },
        ],
      }
    );
    const res = layoutText(node, registry);
    expect(res.glyphs[0]!.fontSize).toBeCloseTo(10, 3);
    expect(res.glyphs[4]!.fontSize).toBeCloseTo(50, 3);
    expect(res.glyphs[4]!.advanceWidth).toBeCloseTo(
      res.glyphs[0]!.advanceWidth * 5,
      2
    );
    // Shared baseline alignment
    expect(res.glyphs[0]!.y).toBeCloseTo(res.glyphs[4]!.y, 3);
    if (hasArial) {
      expect(res.glyphs[4]!.pathD).not.toBe(res.glyphs[0]!.pathD);
    }
  });

  it('6. randomJitter produces deterministic seeded offsets/rotations/scales', () => {
    const registry = new FontRegistry();
    const specA: ExperimentalTypeSpec = {
      mode: 'randomJitter',
      seed: 101,
      params: { jitterX: 10, jitterY: 12, jitterAngleDeg: 25, jitterScale: 0.3 },
    };
    const specB: ExperimentalTypeSpec = {
      ...specA,
      seed: 202,
    };

    const resA1 = layoutText(makeExperimentalNode(specA), registry);
    const resA2 = layoutText(makeExperimentalNode(specA), registry);
    const resB = layoutText(makeExperimentalNode(specB), registry);

    expect(resA1.glyphs.map((g) => [g.x, g.y, g.rotationRad, g.fontSize])).toEqual(
      resA2.glyphs.map((g) => [g.x, g.y, g.rotationRad, g.fontSize])
    );
    expect(resA1.glyphs[0]!.y).not.toBeCloseTo(resB.glyphs[0]!.y, 4);
    expect(
      resA1.glyphs.some((g) => Math.abs(g.rotationRad) > 0.01)
    ).toBe(true);
  });

  it('7. density modulates spacing, weight, and paint opacity', () => {
    const registry = new FontRegistry();
    const node = makeExperimentalNode(
      {
        mode: 'density',
        seed: 7,
        params: {
          pattern: 'linear',
          minSpacing: 0.4,
          maxSpacing: 2.0,
          minOpacity: 0.2,
          maxOpacity: 1.0,
          minWeight: 200,
          maxWeight: 900,
        },
      },
      { rawText: 'DENSITY' }
    );
    const res = layoutText(node, registry);
    const first = res.glyphs[0]!;
    const last = res.glyphs[res.glyphs.length - 1]!;
    expect(last.fontWeight).toBeGreaterThan(first.fontWeight);
    expect(last.fill!.opacity).toBeGreaterThan(first.fill!.opacity);
    // Higher density at end => tighter step between last two glyphs than first two
    const stepFirst = res.glyphs[1]!.x - res.glyphs[0]!.x;
    const stepLast =
      res.glyphs[res.glyphs.length - 1]!.x -
      res.glyphs[res.glyphs.length - 2]!.x;
    expect(stepLast).toBeLessThan(stepFirst);
  });

  it('8. slice offsets glyphs across horizontal/vertical slice bands', () => {
    const registry = new FontRegistry();
    const node = makeExperimentalNode(
      {
        mode: 'slice',
        seed: 1,
        params: { slices: 4, offsetX: 16, axis: 'HORIZONTAL' },
      },
      { rawText: 'SLICEDTEXT' }
    );
    const base = layoutText(
      { ...node, experimental: undefined },
      registry
    );
    const res = layoutText(node, registry);

    // Adjacent bands shift in opposite directions (+16 vs -16)
    const shifts = res.glyphs.map((g, i) => g.x - base.glyphs[i]!.x);
    expect(shifts.some((d) => d > 10)).toBe(true);
    expect(shifts.some((d) => d < -10)).toBe(true);
  });

  it('9. stagger alternates glyph offsets by group', () => {
    const registry = new FontRegistry();
    const node = makeExperimentalNode(
      {
        mode: 'stagger',
        seed: 1,
        params: { offsetY: 18, offsetX: 4, groupSize: 1 },
      },
      { rawText: 'STAGGER' }
    );
    const res = layoutText(node, registry);
    expect(res.glyphs[1]!.y - res.glyphs[0]!.y).toBeCloseTo(18, 4);
    expect(res.glyphs[2]!.y).toBeCloseTo(res.glyphs[0]!.y, 4);
    expect(res.glyphs[3]!.y).toBeCloseTo(res.glyphs[1]!.y, 4);
  });

  it('10. contourWarp deforms both glyph positions and pathD outlines', async () => {
    const { existsSync, readFileSync } = await loadNodeFs();
    const registry = new FontRegistry();
    const arialPath = 'C:\\Windows\\Fonts\\arial.ttf';
    const hasArial = existsSync(arialPath);
    if (hasArial) {
      registry.registerFont('Arial', readFileSync(arialPath));
    }

    const baseNode = makeExperimentalNode(
      {
        mode: 'contourWarp',
        seed: 1,
        params: { warpKind: 'twist', intensity: 1.0 },
      },
      {
        rawText: 'WARP',
        runs: [
          {
            start: 0,
            end: 4,
            fontFamily: hasArial ? 'Arial' : 'Inter',
            fontWeight: 400,
            fontStyle: 'normal',
            fontSize: 28,
            lineHeight: { unit: 'AUTO', value: 0 },
            letterSpacing: { unit: 'PIXELS', value: 0 },
          },
        ],
      }
    );
    const plain = layoutText({ ...baseNode, experimental: undefined }, registry);
    const warped = layoutText(baseNode, registry);

    expect(
      warped.glyphs.some((g, i) => Math.abs(g.y - plain.glyphs[i]!.y) > 1)
    ).toBe(true);
    if (hasArial) {
      expect(warped.glyphs[1]!.pathD).not.toBe(plain.glyphs[1]!.pathD);
    }

    // Bulge and pinch produce distinct bounds
    const bulge = layoutText(
      makeExperimentalNode(
        {
          mode: 'contourWarp',
          seed: 1,
          params: { warpKind: 'bulge', intensity: 0.9 },
        },
        { rawText: 'BULGE' }
      ),
      registry
    );
    const pinch = layoutText(
      makeExperimentalNode(
        {
          mode: 'contourWarp',
          seed: 1,
          params: { warpKind: 'pinch', intensity: 0.9 },
        },
        { rawText: 'BULGE' }
      ),
      registry
    );
    expect(bulge.bounds.width).toBeGreaterThan(pinch.bounds.width);
  });

  it('11. pathFill packs glyphs inside target circle/polygon or VectorNetwork', () => {
    const registry = new FontRegistry();
    const circleFill = makeExperimentalNode(
      {
        mode: 'pathFill',
        seed: 1,
        params: { shape: 'circle', repeat: true, padding: 10 },
      },
      {
        rawText: 'FILL',
        size: { width: 200, height: 200 },
      }
    );
    const res = layoutText(circleFill, registry);
    expect(res.lines.length).toBeGreaterThanOrEqual(3);
    expect(res.glyphs.length).toBeGreaterThan(4);
    // Every glyph midpoint stays inside the circle of radius 100 centered at (100, 100)
    for (const g of res.glyphs) {
      const cx = g.x + g.advanceWidth * 0.5;
      const cy = g.y - g.fontSize * 0.3;
      expect(Math.hypot(cx - 100, cy - 100)).toBeLessThanOrEqual(105);
    }

    // Custom VectorNetwork diamond via resolvePath
    const diamond: VectorNetwork = {
      vertices: [
        { id: 'v0', x: 100, y: 0, handleMirroring: 'NONE' },
        { id: 'v1', x: 200, y: 100, handleMirroring: 'NONE' },
        { id: 'v2', x: 100, y: 200, handleMirroring: 'NONE' },
        { id: 'v3', x: 0, y: 100, handleMirroring: 'NONE' },
      ],
      segments: [
        { id: 's0', start: 'v0', end: 'v1' },
        { id: 's1', start: 'v1', end: 'v2' },
        { id: 's2', start: 'v2', end: 'v3' },
        { id: 's3', start: 'v3', end: 'v0' },
      ],
      regions: [{ fillRule: 'nonzero', loops: [['s0', 's1', 's2', 's3']] }],
    };
    const netNode = makeExperimentalNode(
      { mode: 'pathFill', seed: 1, params: { repeat: false, padding: 8 } },
      {
        rawText: 'DIAMOND',
        pathBind: { pathNodeId: 'diamond_1', startOffset: 0, align: 'LEFT' },
      }
    );
    const netRes = layoutText(netNode, registry, {
      resolvePath: (id) => (id === 'diamond_1' ? diamond : null),
    });
    expect(netRes.glyphs.length).toBeGreaterThan(0);
  });

  it('12. flowField places glyphs deterministically along seeded streamlines', () => {
    const registry = new FontRegistry();
    const nodeA = makeExperimentalNode(
      {
        mode: 'flowField',
        seed: 77,
        params: { frequency: 0.02, curlStrength: 1.0, turbulence: 3.14 },
      },
      { rawText: 'STREAMLINEFLOW' }
    );
    const nodeB = makeExperimentalNode(
      {
        mode: 'flowField',
        seed: 999,
        params: { frequency: 0.02, curlStrength: 1.0, turbulence: 3.14 },
      },
      { rawText: 'STREAMLINEFLOW' }
    );

    const resA1 = layoutText(nodeA, registry);
    const resA2 = layoutText(nodeA, registry);
    const resB = layoutText(nodeB, registry);

    expect(resA1.glyphs.map((g) => [g.x, g.y, g.rotationRad])).toEqual(
      resA2.glyphs.map((g) => [g.x, g.y, g.rotationRad])
    );
    expect(resA1.glyphs.length).toBe(14);
    expect(resA1.glyphs[13]!.y).not.toBeCloseTo(resB.glyphs[13]!.y, 2);
  });

  it('supports mixed CJK+Latin text and converts all 12 modes to editable VectorNetwork outlines', async () => {
    const { existsSync, readFileSync } = await loadNodeFs();
    const msyhPath = 'C:\\Windows\\Fonts\\msyh.ttc';
    const arialPath = 'C:\\Windows\\Fonts\\arial.ttf';
    if (!existsSync(msyhPath) || !existsSync(arialPath)) {
      return;
    }

    const registry = new FontRegistry();
    registry.registerFont('Microsoft YaHei', readFileSync(msyhPath));
    registry.registerFont('Arial', readFileSync(arialPath));

    const mixedText = '实验排版AB12';
    for (const mode of EXPERIMENTAL_TYPE_MODES) {
      const node = makeExperimentalNode(
        { mode, seed: 123, params: {} },
        {
          rawText: mixedText,
          runs: [
            {
              start: 0,
              end: 4,
              fontFamily: 'Microsoft YaHei',
              fontWeight: 400,
              fontStyle: 'normal',
              fontSize: 18,
              lineHeight: { unit: 'AUTO', value: 0 },
              letterSpacing: { unit: 'PIXELS', value: 0 },
            },
            {
              start: 4,
              end: mixedText.length,
              fontFamily: 'Arial',
              fontWeight: 400,
              fontStyle: 'normal',
              fontSize: 18,
              lineHeight: { unit: 'AUTO', value: 0 },
              letterSpacing: { unit: 'PIXELS', value: 0 },
            },
          ],
        }
      );

      const layout = layoutText(node, registry);
      expect(layout.missingFonts).toEqual([]);
      expect(layout.glyphs.length).toBeGreaterThanOrEqual(8);

      const network = textNodeToVectorNetwork(node, registry);
      expect(network.vertices.length).toBeGreaterThan(20);
      expect(network.segments.length).toBeGreaterThan(20);
      expect(network.regions).toHaveLength(1);
      expect(network.regions[0]!.loops.length).toBeGreaterThanOrEqual(8);
    }
  });
});
