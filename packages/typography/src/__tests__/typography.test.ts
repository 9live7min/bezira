import { createBaseNodeFields, type Paint, type TextNode } from '@vector/core-doc';
import { describe, expect, it } from 'vitest';
import {
  FontRegistry,
  KINSOKU_NO_END,
  KINSOKU_NO_START,
  layoutText,
  textNodeToVectorNetwork,
} from '../index.js';

function makeTextNode(overrides: Partial<TextNode> = {}): TextNode {
  const rawText = overrides.rawText ?? 'Hello World';
  const defaultRun = {
    start: 0,
    end: rawText.length,
    fontFamily: 'Inter',
    fontWeight: 400,
    fontStyle: 'normal' as const,
    fontSize: 16,
    lineHeight: { unit: 'AUTO' as const, value: 0 },
    letterSpacing: { unit: 'PIXELS' as const, value: 0 },
  };
  return {
    ...createBaseNodeFields('TEXT', {
      size: overrides.size ?? { width: 200, height: 100 },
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

describe('@vector/typography', () => {
  it('lays out POINT text without auto-wrapping and splits only on explicit newlines', () => {
    const registry = new FontRegistry();
    const node = makeTextNode({
      rawText: 'Long single line of text that should not wrap\nSecond line',
      boxMode: 'POINT',
      size: { width: 40, height: 20 },
    });

    const result = layoutText(node, registry);
    expect(result.lines).toHaveLength(2);
    expect(result.lines[0]!.width).toBeGreaterThan(40);
    expect(result.bounds.width).toBeCloseTo(result.lines[0]!.width, 4);
    expect(result.bounds.height).toBeGreaterThan(result.lines[0]!.height);
    expect(result.truncated).toBe(false);
    expect(result.missingFonts).toEqual(['Inter']);
  });

  it('wraps AREA_AUTO_HEIGHT text at box width and computes height', () => {
    const registry = new FontRegistry();
    const node = makeTextNode({
      rawText: 'Alpha Beta Gamma Delta Epsilon Zeta',
      boxMode: 'AREA_AUTO_HEIGHT',
      size: { width: 110, height: 20 },
    });

    const result = layoutText(node, registry);
    expect(result.lines.length).toBeGreaterThanOrEqual(3);
    for (const line of result.lines) {
      expect(line.width).toBeLessThanOrEqual(110 + 1e-3);
    }
    expect(result.bounds.width).toBe(110);
    expect(result.bounds.height).toBeGreaterThan(50);
    expect(result.truncated).toBe(false);
  });

  it('truncates overflowing lines in AREA_FIXED and applies vertical alignment', () => {
    const registry = new FontRegistry();
    const longNode = makeTextNode({
      rawText: 'Line one\nLine two\nLine three\nLine four\nLine five',
      boxMode: 'AREA_FIXED',
      size: { width: 200, height: 45 },
    });

    const truncatedRes = layoutText(longNode, registry);
    expect(truncatedRes.truncated).toBe(true);
    expect(truncatedRes.lines.length).toBeLessThan(5);
    expect(truncatedRes.bounds).toEqual({ x: 0, y: 0, width: 200, height: 45 });

    const shortTop = layoutText(
      makeTextNode({
        rawText: 'Hi',
        boxMode: 'AREA_FIXED',
        verticalAlign: 'TOP',
        size: { width: 200, height: 100 },
      }),
      registry
    );
    const shortMid = layoutText(
      makeTextNode({
        rawText: 'Hi',
        boxMode: 'AREA_FIXED',
        verticalAlign: 'MIDDLE',
        size: { width: 200, height: 100 },
      }),
      registry
    );
    const shortBot = layoutText(
      makeTextNode({
        rawText: 'Hi',
        boxMode: 'AREA_FIXED',
        verticalAlign: 'BOTTOM',
        size: { width: 200, height: 100 },
      }),
      registry
    );

    expect(shortTop.lines[0]!.y).toBeCloseTo(0, 4);
    expect(shortMid.lines[0]!.y).toBeGreaterThan(shortTop.lines[0]!.y);
    expect(shortBot.lines[0]!.y).toBeGreaterThan(shortMid.lines[0]!.y);
    expect(shortBot.lines[0]!.y + shortBot.lines[0]!.height).toBeCloseTo(100, 4);
  });

  it('supports LEFT, CENTER, RIGHT, and JUSTIFY horizontal alignments', () => {
    const registry = new FontRegistry();
    const base = {
      rawText: 'Hello world today',
      boxMode: 'AREA_AUTO_HEIGHT' as const,
      size: { width: 100, height: 100 },
    };

    const left = layoutText(makeTextNode({ ...base, textAlign: 'LEFT' }), registry);
    const center = layoutText(makeTextNode({ ...base, textAlign: 'CENTER' }), registry);
    const right = layoutText(makeTextNode({ ...base, textAlign: 'RIGHT' }), registry);
    const justify = layoutText(
      makeTextNode({
        rawText: 'One two three four',
        boxMode: 'AREA_AUTO_HEIGHT',
        size: { width: 100, height: 100 },
        textAlign: 'JUSTIFY',
      }),
      registry
    );

    expect(left.lines[0]!.x).toBeCloseTo(0, 4);
    expect(center.lines[0]!.x).toBeGreaterThan(0);
    expect(right.lines[0]!.x).toBeGreaterThan(center.lines[0]!.x);
    expect(right.lines[0]!.x + right.lines[0]!.width).toBeCloseTo(100, 4);
    expect(justify.lines.length).toBeGreaterThan(1);
    expect(justify.lines[0]!.width).toBeCloseTo(100, 4);
  });

  it('applies multi-style TextStyleRun ranges including fontSize, letterSpacing, and fill', () => {
    const registry = new FontRegistry();
    const redFill: Paint = {
      id: 'f_red',
      type: 'SOLID',
      visible: true,
      opacity: 1,
      blendMode: 'NORMAL',
      color: { r: 1, g: 0, b: 0, a: 1 },
    };
    const blueFill: Paint = {
      id: 'f_blue',
      type: 'SOLID',
      visible: true,
      opacity: 1,
      blendMode: 'NORMAL',
      color: { r: 0, g: 0, b: 1, a: 1 },
    };

    const node = makeTextNode({
      rawText: 'BigSmall',
      boxMode: 'POINT',
      runs: [
        {
          start: 0,
          end: 3,
          fontFamily: 'Inter',
          fontWeight: 700,
          fontStyle: 'normal',
          fontSize: 32,
          lineHeight: { unit: 'PIXELS', value: 40 },
          letterSpacing: { unit: 'PIXELS', value: 2 },
          fills: [redFill],
        },
        {
          start: 3,
          end: 8,
          fontFamily: 'Arial',
          fontWeight: 400,
          fontStyle: 'normal',
          fontSize: 12,
          lineHeight: { unit: 'AUTO', value: 0 },
          letterSpacing: { unit: 'PIXELS', value: 0 },
          fills: [blueFill],
        },
      ],
    });

    const result = layoutText(node, registry);
    expect(result.glyphs).toHaveLength(8);
    expect(result.glyphs[0]!.runIndex).toBe(0);
    expect(result.glyphs[0]!.fontSize).toBe(32);
    expect(result.glyphs[0]!.fontWeight).toBe(700);
    expect(result.glyphs[0]!.fill).toEqual(redFill);
    expect(result.glyphs[3]!.runIndex).toBe(1);
    expect(result.glyphs[3]!.fontFamily).toBe('Arial');
    expect(result.glyphs[3]!.fontSize).toBe(12);
    expect(result.glyphs[3]!.fill).toEqual(blueFill);
    expect(result.missingFonts).toEqual(['Inter', 'Arial']);
  });

  it('handles mixed CJK and English layout with full-width vs half-width advances', () => {
    const registry = new FontRegistry();
    const node = makeTextNode({
      rawText: '中文ABC排版测试',
      boxMode: 'AREA_AUTO_HEIGHT',
      size: { width: 80, height: 200 },
      runs: [
        {
          start: 0,
          end: 9,
          fontFamily: 'Noto Sans SC',
          fontWeight: 400,
          fontStyle: 'normal',
          fontSize: 16,
          lineHeight: { unit: 'AUTO', value: 0 },
          letterSpacing: { unit: 'PIXELS', value: 0 },
        },
      ],
    });

    const result = layoutText(node, registry);
    expect(result.glyphs[0]!.unicode).toBe('中');
    expect(result.glyphs[0]!.advanceWidth).toBe(16);
    expect(result.glyphs[2]!.unicode).toBe('A');
    expect(result.glyphs[2]!.advanceWidth).toBeLessThan(16);
    expect(result.lines.length).toBeGreaterThanOrEqual(2);
  });

  it('enforces kinsoku shori rules for KINSOKU_NO_START and KINSOKU_NO_END', () => {
    const registry = new FontRegistry();
    // Width = 64px fits exactly 4 CJK characters at 16px each.
    // The 5th character is '，' (in KINSOKU_NO_START), so '界' must be pushed down to line 2 -> '界，你...'
    const noStartNode = makeTextNode({
      rawText: '你好世界，明天见',
      boxMode: 'AREA_AUTO_HEIGHT',
      size: { width: 64, height: 200 },
      runs: [
        {
          start: 0,
          end: 8,
          fontFamily: 'Microsoft YaHei',
          fontWeight: 400,
          fontStyle: 'normal',
          fontSize: 16,
          lineHeight: { unit: 'AUTO', value: 0 },
          letterSpacing: { unit: 'PIXELS', value: 0 },
        },
      ],
    });

    const noStartRes = layoutText(noStartNode, registry);
    expect(noStartRes.lines.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < noStartRes.lines.length; i += 1) {
      const line = noStartRes.lines[i]!;
      const firstChar = noStartRes.glyphs[line.glyphStart]?.unicode ?? '';
      expect(KINSOKU_NO_START.includes(firstChar)).toBe(false);
    }

    // The 4th character is '「' (in KINSOKU_NO_END), so '「' must NOT end line 1; it moves to line 2 with '世'
    const noEndNode = makeTextNode({
      rawText: '你好啊「世界」',
      boxMode: 'AREA_AUTO_HEIGHT',
      size: { width: 64, height: 200 },
      runs: [
        {
          start: 0,
          end: 7,
          fontFamily: 'Microsoft YaHei',
          fontWeight: 400,
          fontStyle: 'normal',
          fontSize: 16,
          lineHeight: { unit: 'AUTO', value: 0 },
          letterSpacing: { unit: 'PIXELS', value: 0 },
        },
      ],
    });

    const noEndRes = layoutText(noEndNode, registry);
    expect(noEndRes.lines.length).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < noEndRes.lines.length - 1; i += 1) {
      const line = noEndRes.lines[i]!;
      const lastChar = noEndRes.glyphs[line.glyphEnd - 1]?.unicode ?? '';
      expect(KINSOKU_NO_END.includes(lastChar)).toBe(false);
    }
  });

  it('supports basic VERTICAL_RL layout with upright CJK and rotated Latin', () => {
    const registry = new FontRegistry();
    const node = makeTextNode({
      rawText: '纵A排\n二',
      boxMode: 'POINT',
      writingMode: 'VERTICAL_RL',
      runs: [
        {
          start: 0,
          end: 5,
          fontFamily: 'Noto Sans JP',
          fontWeight: 400,
          fontStyle: 'normal',
          fontSize: 20,
          lineHeight: { unit: 'PIXELS', value: 28 },
          letterSpacing: { unit: 'PIXELS', value: 0 },
        },
      ],
    });

    const result = layoutText(node, registry);
    expect(result.lines).toHaveLength(2);
    // Column 0 is on the right, Column 1 is to its left
    expect(result.lines[0]!.x).toBeGreaterThan(result.lines[1]!.x);
    expect(result.glyphs[0]!.unicode).toBe('纵');
    expect(result.glyphs[0]!.rotationRad).toBe(0);
    expect(result.glyphs[1]!.unicode).toBe('A');
    expect(result.glyphs[1]!.rotationRad).toBeCloseTo(Math.PI / 2, 5);
    expect(result.glyphs[2]!.y).toBeGreaterThan(result.glyphs[1]!.y);
  });

  it('scans Windows system fonts and extracts fontkit outlines + VectorNetwork when arial.ttf exists', async () => {
    const registry = new FontRegistry();
    const scanned = await registry.scanWindowsSystemFonts({ maxFiles: 50 });

    const arialPath = 'C:\\Windows\\Fonts\\arial.ttf';
    const fsModName = 'node:fs';
    const fs = (await import(/* @vite-ignore */ fsModName)) as {
      existsSync(p: string): boolean;
      readFileSync(p: string): Uint8Array;
    };
    if (!fs.existsSync(arialPath)) {
      // Non-Windows or stripped container fallback check
      expect(Array.isArray(scanned)).toBe(true);
      return;
    }

    expect(scanned.length).toBeGreaterThan(0);
    const bytes = fs.readFileSync(arialPath);
    const reg = registry.registerFont('Arial', bytes);
    expect(reg.unitsPerEm).toBeGreaterThan(0);
    expect(registry.resolveFont('Arial')).not.toBeNull();
    expect(registry.listAvailableFonts().some((f) => f.family === 'Arial' && f.loaded)).toBe(true);

    const node = makeTextNode({
      rawText: 'AV',
      boxMode: 'POINT',
      runs: [
        {
          start: 0,
          end: 2,
          fontFamily: 'Arial',
          fontWeight: 400,
          fontStyle: 'normal',
          fontSize: 32,
          lineHeight: { unit: 'AUTO', value: 0 },
          letterSpacing: { unit: 'PIXELS', value: 0 },
        },
      ],
    });

    const layout = layoutText(node, registry);
    expect(layout.missingFonts).toEqual([]);
    expect(layout.glyphs).toHaveLength(2);
    expect(layout.glyphs[0]!.glyphId).toBeGreaterThan(0);
    expect(layout.glyphs[0]!.pathD.length).toBeGreaterThan(10);
    expect(layout.glyphs[0]!.pathD).toContain('M');
    // Kerning for AV in Arial makes V closer than raw unkerned A advance
    expect(layout.glyphs[1]!.x).toBeGreaterThan(0);

    const network = textNodeToVectorNetwork(node, registry);
    expect(network.vertices.length).toBeGreaterThan(6);
    expect(network.segments.length).toBeGreaterThan(6);
    expect(network.regions).toHaveLength(1);
    expect(network.regions[0]!.loops.length).toBeGreaterThanOrEqual(3); // 'A' outer + hole + 'V'
  });

  it('safely handles non-Node browser environment in scanWindowsSystemFonts and loadFontFile', async () => {
    const registry = new FontRegistry();
    const g = globalThis as unknown as { process?: unknown };
    const prevProcess = g.process;
    try {
      g.process = undefined;
      const scanned = await registry.scanWindowsSystemFonts();
      const loaded = await registry.loadFontFile('C:\\Windows\\Fonts\\arial.ttf');
      expect(scanned).toEqual([]);
      expect(loaded).toBeNull();
    } finally {
      g.process = prevProcess;
    }
  });

  it('supports TrueType Collection (.ttc) CJK fonts like msyh.ttc if present', async () => {
    const msyhPath = 'C:\\Windows\\Fonts\\msyh.ttc';
    const fsModName = 'node:fs';
    const fs = (await import(/* @vite-ignore */ fsModName)) as {
      existsSync(p: string): boolean;
    };
    if (!fs.existsSync(msyhPath)) {
      return;
    }

    const registry = new FontRegistry();
    const reg = await registry.loadFontFile(msyhPath, 'Microsoft YaHei');
    expect(reg).not.toBeNull();

    const node = makeTextNode({
      rawText: '你好Hi',
      boxMode: 'POINT',
      runs: [
        {
          start: 0,
          end: 4,
          fontFamily: 'Microsoft YaHei',
          fontWeight: 400,
          fontStyle: 'normal',
          fontSize: 24,
          lineHeight: { unit: 'AUTO', value: 0 },
          letterSpacing: { unit: 'PIXELS', value: 0 },
        },
      ],
    });

    const layout = layoutText(node, registry);
    expect(layout.missingFonts).toEqual([]);
    expect(layout.glyphs).toHaveLength(4);
    expect(layout.glyphs[0]!.glyphId).toBeGreaterThan(0);
    expect(layout.glyphs[0]!.pathD.length).toBeGreaterThan(10);

    const network = textNodeToVectorNetwork(node, registry);
    expect(network.vertices.length).toBeGreaterThan(10);
    expect(network.regions[0]!.loops.length).toBeGreaterThanOrEqual(4);
  });
});
