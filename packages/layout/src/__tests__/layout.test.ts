import { describe, expect, it } from 'vitest';
import {
  createBaseNodeFields,
  createEmptyDocument,
  DocumentStore,
  type AutoLayoutConfig,
  type FrameNode,
  type LayoutGrid,
  type Matrix2D,
  type ShapeNode,
  type TextNode,
} from '@vector/core-doc';
import { composeMatrix } from '@vector/geometry';
import { defaultFontRegistry, layoutText } from '@vector/typography';
import {
  applyConstraintsOnResize,
  attachLayoutResolver,
  computeAutoLayoutForFrame,
  computeLayoutGridRects,
  createLayoutResolver,
} from '../index.js';

function makeAutoLayout(
  overrides: Partial<AutoLayoutConfig> = {}
): AutoLayoutConfig {
  return {
    mode: 'HORIZONTAL',
    primaryAxisSizingMode: 'FIXED',
    counterAxisSizingMode: 'FIXED',
    primaryAxisAlignItems: 'MIN',
    counterAxisAlignItems: 'MIN',
    paddingTop: 0,
    paddingRight: 0,
    paddingBottom: 0,
    paddingLeft: 0,
    itemSpacing: 0,
    counterAxisSpacing: 0,
    strokesIncludedInLayout: false,
    ...overrides,
  };
}

function makeFrame(
  id: string,
  parentId: string | null,
  overrides: Partial<FrameNode> = {}
): FrameNode {
  return {
    ...createBaseNodeFields('FRAME', {
      id,
      parentId,
      name: id,
      size: overrides.size ?? { width: 400, height: 300 },
      transform: overrides.transform,
      constraints: overrides.constraints,
      layoutAlign: overrides.layoutAlign,
      layoutSizingHorizontal: overrides.layoutSizingHorizontal ?? 'FIXED',
      layoutSizingVertical: overrides.layoutSizingVertical ?? 'FIXED',
      layoutPositioning: overrides.layoutPositioning,
      minWidth: overrides.minWidth,
      maxWidth: overrides.maxWidth,
      minHeight: overrides.minHeight,
      maxHeight: overrides.maxHeight,
      visible: overrides.visible,
      strokes: overrides.strokes,
      childIds: overrides.childIds,
    }),
    clipContent: overrides.clipContent ?? true,
    isArtboard: overrides.isArtboard ?? false,
    layoutGrids: overrides.layoutGrids ?? [],
    ...(overrides.autoLayout ? { autoLayout: overrides.autoLayout } : {}),
  };
}

function makeRect(
  id: string,
  parentId: string | null,
  overrides: Partial<ShapeNode> = {}
): ShapeNode {
  return {
    ...createBaseNodeFields('SHAPE', {
      id,
      parentId,
      name: id,
      size: overrides.size ?? { width: 100, height: 50 },
      transform: overrides.transform,
      constraints: overrides.constraints,
      layoutAlign: overrides.layoutAlign,
      layoutSizingHorizontal: overrides.layoutSizingHorizontal ?? 'FIXED',
      layoutSizingVertical: overrides.layoutSizingVertical ?? 'FIXED',
      layoutPositioning: overrides.layoutPositioning,
      minWidth: overrides.minWidth,
      maxWidth: overrides.maxWidth,
      minHeight: overrides.minHeight,
      maxHeight: overrides.maxHeight,
      visible: overrides.visible,
      strokes: overrides.strokes,
      fills: overrides.fills,
    }),
    shapeKind: 'RECTANGLE',
  };
}

function makeText(
  id: string,
  parentId: string | null,
  rawText: string,
  overrides: Partial<TextNode> = {}
): TextNode {
  const fontSize = overrides.runs?.[0]?.fontSize ?? 16;
  return {
    ...createBaseNodeFields('TEXT', {
      id,
      parentId,
      name: id,
      size: overrides.size ?? { width: 120, height: 24 },
      transform: overrides.transform,
      constraints: overrides.constraints,
      layoutAlign: overrides.layoutAlign,
      layoutSizingHorizontal: overrides.layoutSizingHorizontal ?? 'FIXED',
      layoutSizingVertical: overrides.layoutSizingVertical ?? 'FIXED',
      layoutPositioning: overrides.layoutPositioning,
      minWidth: overrides.minWidth,
      maxWidth: overrides.maxWidth,
      minHeight: overrides.minHeight,
      maxHeight: overrides.maxHeight,
      visible: overrides.visible,
    }),
    rawText,
    runs: overrides.runs ?? [
      {
        start: 0,
        end: rawText.length,
        fontFamily: 'Inter',
        fontWeight: 400,
        fontStyle: 'normal',
        fontSize,
        lineHeight: { unit: 'AUTO', value: 0 },
        letterSpacing: { unit: 'PIXELS', value: 0 },
      },
    ],
    boxMode: overrides.boxMode ?? 'POINT',
    writingMode: overrides.writingMode ?? 'HORIZONTAL_TB',
    verticalAlign: overrides.verticalAlign ?? 'TOP',
    textAlign: overrides.textAlign ?? 'LEFT',
  };
}

describe('@vector/layout — Auto Layout', () => {
  it('lays out HORIZONTAL and VERTICAL frames with padding, gap, and alignments', () => {
    const doc = createEmptyDocument();
    const pageId = doc.activePageId;

    const frame = makeFrame('f_horiz', pageId, {
      size: { width: 300, height: 100 },
      childIds: ['r1', 'r2'],
      autoLayout: makeAutoLayout({
        mode: 'HORIZONTAL',
        paddingTop: 10,
        paddingRight: 10,
        paddingBottom: 10,
        paddingLeft: 10,
        itemSpacing: 12,
        primaryAxisAlignItems: 'CENTER',
        counterAxisAlignItems: 'MAX',
      }),
    });
    const r1 = makeRect('r1', 'f_horiz', { size: { width: 40, height: 30 } });
    const r2 = makeRect('r2', 'f_horiz', { size: { width: 60, height: 50 } });

    doc.nodes[pageId]!.childIds.push(frame.id);
    doc.nodes[frame.id] = frame;
    doc.nodes[r1.id] = r1;
    doc.nodes[r2.id] = r2;

    const placements = computeAutoLayoutForFrame(doc, frame.id);
    const byId = new Map(placements.map((p) => [p.nodeId, p]));

    // Total content width = 40 + 12 + 60 = 112; avail = 280; startX = 10 + (280 - 112)/2 = 94
    expect(byId.get('r1')!.transform).toEqual([1, 0, 0, 1, 94, 60]);
    expect(byId.get('r2')!.transform).toEqual([1, 0, 0, 1, 146, 40]);

    // Switch to VERTICAL HUG width & height
    frame.autoLayout = makeAutoLayout({
      mode: 'VERTICAL',
      primaryAxisSizingMode: 'AUTO',
      counterAxisSizingMode: 'AUTO',
      paddingTop: 8,
      paddingRight: 12,
      paddingBottom: 16,
      paddingLeft: 12,
      itemSpacing: 6,
      counterAxisAlignItems: 'CENTER',
    });
    frame.layoutSizingHorizontal = 'HUG';
    frame.layoutSizingVertical = 'HUG';

    const vPlacements = computeAutoLayoutForFrame(doc, frame.id);
    const vById = new Map(vPlacements.map((p) => [p.nodeId, p]));

    // Width = 12 + 60 + 12 = 84; Height = 8 + 30 + 6 + 50 + 16 = 110
    expect(vById.get('f_horiz')!.size).toEqual({ width: 84, height: 110 });
    expect(vById.get('r1')!.transform).toEqual([1, 0, 0, 1, 22, 8]);
    expect(vById.get('r2')!.transform).toEqual([1, 0, 0, 1, 12, 44]);
  });

  it('supports SPACE_BETWEEN and FILL with min/max water-filling clamps', () => {
    const doc = createEmptyDocument();
    const pageId = doc.activePageId;

    const frame = makeFrame('f_sb', pageId, {
      size: { width: 320, height: 80 },
      childIds: ['a', 'b', 'c'],
      autoLayout: makeAutoLayout({
        mode: 'HORIZONTAL',
        paddingLeft: 10,
        paddingRight: 10,
        paddingTop: 10,
        paddingBottom: 10,
        itemSpacing: 99, // ignored when SPACE_BETWEEN has free space
        primaryAxisAlignItems: 'SPACE_BETWEEN',
        counterAxisAlignItems: 'CENTER',
      }),
    });
    const a = makeRect('a', 'f_sb', { size: { width: 40, height: 20 } });
    const b = makeRect('b', 'f_sb', { size: { width: 60, height: 40 } });
    const c = makeRect('c', 'f_sb', { size: { width: 40, height: 20 } });

    doc.nodes[pageId]!.childIds.push(frame.id);
    doc.nodes[frame.id] = frame;
    doc.nodes[a.id] = a;
    doc.nodes[b.id] = b;
    doc.nodes[c.id] = c;

    const sbPlacements = new Map(
      computeAutoLayoutForFrame(doc, frame.id).map((p) => [p.nodeId, p])
    );
    // Avail width = 300; children = 140; 2 gaps => 80 each
    expect(sbPlacements.get('a')!.transform).toEqual([1, 0, 0, 1, 10, 30]);
    expect(sbPlacements.get('b')!.transform).toEqual([1, 0, 0, 1, 130, 20]);
    expect(sbPlacements.get('c')!.transform).toEqual([1, 0, 0, 1, 270, 30]);

    // Test FILL with min/max clamps:
    // Avail = 300; itemSpacing = 10 -> 2 gaps = 20 -> pool = 280 for 3 FILL items:
    // a: maxWidth 60 (clamped to 60 -> 220 left for b, c)
    // b: minWidth 140 (equal share 110 < 140 -> clamped to 140 -> 80 left for c)
    // c: unclamped -> gets 80!
    frame.autoLayout = makeAutoLayout({
      mode: 'HORIZONTAL',
      paddingLeft: 10,
      paddingRight: 10,
      paddingTop: 10,
      paddingBottom: 10,
      itemSpacing: 10,
    });
    a.layoutSizingHorizontal = 'FILL';
    a.maxWidth = 60;
    b.layoutSizingHorizontal = 'FILL';
    b.minWidth = 140;
    c.layoutSizingHorizontal = 'FILL';
    a.layoutSizingVertical = 'FILL';

    const fillPlacements = new Map(
      computeAutoLayoutForFrame(doc, frame.id).map((p) => [p.nodeId, p])
    );
    expect(fillPlacements.get('a')!.size).toEqual({ width: 60, height: 60 });
    expect(fillPlacements.get('b')!.size).toEqual({ width: 140, height: 40 });
    expect(fillPlacements.get('c')!.size).toEqual({ width: 80, height: 20 });
    expect(fillPlacements.get('a')!.transform).toEqual([1, 0, 0, 1, 10, 10]);
    expect(fillPlacements.get('b')!.transform).toEqual([1, 0, 0, 1, 80, 10]);
    expect(fillPlacements.get('c')!.transform).toEqual([1, 0, 0, 1, 230, 10]);
  });

  it('supports WRAP mode with counterAxisSpacing, alignment, and HUG height', () => {
    const doc = createEmptyDocument();
    const pageId = doc.activePageId;

    // Avail width = 200 - 20 = 180
    // Line 1: 80 + 10 + 80 = 170 (<= 180); next item 60 overflows (170 + 10 + 60 = 240)
    // Line 2: 60 + 10 + 50 = 120
    const frame = makeFrame('f_wrap', pageId, {
      size: { width: 200, height: 100 },
      layoutSizingVertical: 'HUG',
      childIds: ['w1', 'w2', 'w3', 'w4'],
      autoLayout: makeAutoLayout({
        mode: 'WRAP',
        primaryAxisSizingMode: 'FIXED',
        counterAxisSizingMode: 'AUTO',
        paddingTop: 12,
        paddingRight: 10,
        paddingBottom: 12,
        paddingLeft: 10,
        itemSpacing: 10,
        counterAxisSpacing: 16,
        primaryAxisAlignItems: 'MIN',
        counterAxisAlignItems: 'CENTER',
      }),
    });

    const w1 = makeRect('w1', 'f_wrap', { size: { width: 80, height: 20 } });
    const w2 = makeRect('w2', 'f_wrap', { size: { width: 80, height: 40 } });
    const w3 = makeRect('w3', 'f_wrap', { size: { width: 60, height: 30 } });
    const w4 = makeRect('w4', 'f_wrap', { size: { width: 50, height: 30 } });

    doc.nodes[pageId]!.childIds.push(frame.id);
    doc.nodes[frame.id] = frame;
    doc.nodes[w1.id] = w1;
    doc.nodes[w2.id] = w2;
    doc.nodes[w3.id] = w3;
    doc.nodes[w4.id] = w4;

    const placements = new Map(
      computeAutoLayoutForFrame(doc, frame.id).map((p) => [p.nodeId, p])
    );

    // Line 1 maxH = 40, Line 2 maxH = 30, gap = 16 -> total height = 12 + 40 + 16 + 30 + 12 = 110
    expect(placements.get('f_wrap')!.size).toEqual({ width: 200, height: 110 });
    // w1 is centered vertically in line 1 (height 40): y = 12 + (40 - 20)/2 = 22
    expect(placements.get('w1')!.transform).toEqual([1, 0, 0, 1, 10, 22]);
    expect(placements.get('w2')!.transform).toEqual([1, 0, 0, 1, 100, 12]);
    // Line 2 starts at y = 12 + 40 + 16 = 68
    expect(placements.get('w3')!.transform).toEqual([1, 0, 0, 1, 10, 68]);
    expect(placements.get('w4')!.transform).toEqual([1, 0, 0, 1, 80, 68]);
  });

  it('excludes ABSOLUTE children from flow while updating them via Constraints', () => {
    const doc = createEmptyDocument();
    const pageId = doc.activePageId;

    const frame = makeFrame('f_abs', pageId, {
      size: { width: 100, height: 100 },
      layoutSizingHorizontal: 'HUG',
      layoutSizingVertical: 'HUG',
      childIds: ['flow1', 'badge'],
      autoLayout: makeAutoLayout({
        mode: 'HORIZONTAL',
        primaryAxisSizingMode: 'AUTO',
        counterAxisSizingMode: 'AUTO',
        paddingTop: 10,
        paddingRight: 10,
        paddingBottom: 10,
        paddingLeft: 10,
      }),
    });

    const flow1 = makeRect('flow1', 'f_abs', { size: { width: 180, height: 60 } });
    // Badge is positioned at top-right of initial 100x100 frame: x=80, y=5, size=15x15 -> right margin = 5
    const badge = makeRect('badge', 'f_abs', {
      size: { width: 15, height: 15 },
      transform: [1, 0, 0, 1, 80, 5],
      layoutPositioning: 'ABSOLUTE',
      constraints: { horizontal: 'RIGHT', vertical: 'BOTTOM' },
    });

    doc.nodes[pageId]!.childIds.push(frame.id);
    doc.nodes[frame.id] = frame;
    doc.nodes[flow1.id] = flow1;
    doc.nodes[badge.id] = badge;

    const placements = new Map(
      computeAutoLayoutForFrame(doc, frame.id).map((p) => [p.nodeId, p])
    );

    // Frame hugs flow1 -> new size = 200 x 80 (deltaW = +100, deltaH = -20)
    expect(placements.get('f_abs')!.size).toEqual({ width: 200, height: 80 });
    expect(placements.get('flow1')!.transform).toEqual([1, 0, 0, 1, 10, 10]);
    // Badge shifts by (+100, -20): x = 180 (right margin 5 preserved), y = -15 (bottom margin 80 preserved)
    expect(placements.get('badge')!.transform).toEqual([1, 0, 0, 1, 180, -15]);
  });

  it('resolves deeply nested Auto Layout + HUG + FILL + TEXT AREA_AUTO_HEIGHT & POINT + BASELINE', () => {
    const doc = createEmptyDocument();
    const pageId = doc.activePageId;

    const outer = makeFrame('outer', pageId, {
      size: { width: 300, height: 100 },
      layoutSizingHorizontal: 'FIXED',
      layoutSizingVertical: 'HUG',
      childIds: ['middle', 'sidebar'],
      autoLayout: makeAutoLayout({
        mode: 'HORIZONTAL',
        primaryAxisSizingMode: 'FIXED',
        counterAxisSizingMode: 'AUTO',
        paddingTop: 16,
        paddingRight: 16,
        paddingBottom: 16,
        paddingLeft: 16,
        itemSpacing: 12,
      }),
    });

    // Middle frame fills remaining width: 300 - 32 - 12 - 60 = 196, and hugs height
    const middle = makeFrame('middle', 'outer', {
      size: { width: 100, height: 50 },
      layoutSizingHorizontal: 'FILL',
      layoutSizingVertical: 'HUG',
      childIds: ['para', 'chipRow'],
      autoLayout: makeAutoLayout({
        mode: 'VERTICAL',
        primaryAxisSizingMode: 'AUTO',
        counterAxisSizingMode: 'FIXED',
        paddingTop: 8,
        paddingRight: 8,
        paddingBottom: 8,
        paddingLeft: 8,
        itemSpacing: 8,
      }),
    });

    // AREA_AUTO_HEIGHT text fills middle inner width: 196 - 16 = 180
    const paraText =
      'Vector layout engine supports deeply nested auto layout frames and automatic text height wrapping.';
    const para = makeText('para', 'middle', paraText, {
      boxMode: 'AREA_AUTO_HEIGHT',
      layoutSizingHorizontal: 'FILL',
      layoutSizingVertical: 'HUG',
      size: { width: 100, height: 20 },
    });

    const expectedParaLayout = layoutText(
      { ...para, size: { width: 180, height: 20 } },
      defaultFontRegistry
    );

    // Nested horizontal row with BASELINE alignment between POINT text nodes of different sizes
    const chipRow = makeFrame('chipRow', 'middle', {
      size: { width: 50, height: 20 },
      layoutSizingHorizontal: 'HUG',
      layoutSizingVertical: 'HUG',
      childIds: ['bigLabel', 'smallLabel'],
      autoLayout: makeAutoLayout({
        mode: 'HORIZONTAL',
        primaryAxisSizingMode: 'AUTO',
        counterAxisSizingMode: 'AUTO',
        itemSpacing: 6,
        counterAxisAlignItems: 'BASELINE',
      }),
    });

    const bigLabel = makeText('bigLabel', 'chipRow', '24', {
      boxMode: 'POINT',
      layoutSizingHorizontal: 'HUG',
      layoutSizingVertical: 'HUG',
      runs: [
        {
          start: 0,
          end: 2,
          fontFamily: 'Inter',
          fontWeight: 700,
          fontStyle: 'normal',
          fontSize: 28,
          lineHeight: { unit: 'AUTO', value: 0 },
          letterSpacing: { unit: 'PIXELS', value: 0 },
        },
      ],
    });
    const smallLabel = makeText('smallLabel', 'chipRow', 'px', {
      boxMode: 'POINT',
      layoutSizingHorizontal: 'HUG',
      layoutSizingVertical: 'HUG',
      runs: [
        {
          start: 0,
          end: 2,
          fontFamily: 'Inter',
          fontWeight: 400,
          fontStyle: 'normal',
          fontSize: 12,
          lineHeight: { unit: 'AUTO', value: 0 },
          letterSpacing: { unit: 'PIXELS', value: 0 },
        },
      ],
    });

    const bigLayout = layoutText(bigLabel, defaultFontRegistry);
    const smallLayout = layoutText(smallLabel, defaultFontRegistry);

    const sidebar = makeRect('sidebar', 'outer', {
      size: { width: 60, height: 40 },
    });

    doc.nodes[pageId]!.childIds.push(outer.id);
    for (const n of [outer, middle, para, chipRow, bigLabel, smallLabel, sidebar]) {
      doc.nodes[n.id] = n;
    }

    const placements = new Map(
      computeAutoLayoutForFrame(doc, outer.id, defaultFontRegistry).map((p) => [
        p.nodeId,
        p,
      ])
    );

    expect(placements.get('middle')!.size.width).toBeCloseTo(196, 5);
    expect(placements.get('para')!.size.width).toBeCloseTo(180, 5);
    expect(placements.get('para')!.size.height).toBeCloseTo(
      expectedParaLayout.bounds.height,
      5
    );
    expect(expectedParaLayout.lines.length).toBeGreaterThan(1);

    // Baseline alignment inside chipRow: smallLabel shifts down so its baseline matches bigLabel
    const expectedSmallY =
      bigLayout.lines[0]!.baselineY - smallLayout.lines[0]!.baselineY;
    expect(placements.get('bigLabel')!.transform[5]).toBeCloseTo(0, 5);
    expect(placements.get('smallLabel')!.transform[5]).toBeCloseTo(
      expectedSmallY,
      5
    );
    expect(placements.get('chipRow')!.size.width).toBeCloseTo(
      bigLayout.bounds.width + 6 + smallLayout.bounds.width,
      5
    );

    const expectedMiddleH =
      8 +
      expectedParaLayout.bounds.height +
      8 +
      placements.get('chipRow')!.size.height +
      8;
    expect(placements.get('middle')!.size.height).toBeCloseTo(
      expectedMiddleH,
      5
    );
    expect(placements.get('outer')!.size.height).toBeCloseTo(
      16 + expectedMiddleH + 16,
      5
    );
  });
});

describe('@vector/layout — Constraints', () => {
  it('applies LEFT, RIGHT, BOTH, CENTER, SCALE across horizontal and vertical axes', () => {
    const oldParent = { width: 400, height: 200 };
    const newParent = { width: 600, height: 300 };

    const leftTop = makeRect('c_lt', null, {
      transform: [1, 0, 0, 1, 20, 15],
      size: { width: 80, height: 40 },
      constraints: { horizontal: 'LEFT', vertical: 'TOP' },
    });
    expect(applyConstraintsOnResize(leftTop, oldParent, newParent)).toEqual({
      transform: [1, 0, 0, 1, 20, 15],
      size: { width: 80, height: 40 },
    });

    const rightBottom = makeRect('c_rb', null, {
      transform: [1, 0, 0, 1, 300, 140],
      size: { width: 80, height: 40 },
      constraints: { horizontal: 'RIGHT', vertical: 'BOTTOM' },
    });
    expect(applyConstraintsOnResize(rightBottom, oldParent, newParent)).toEqual({
      transform: [1, 0, 0, 1, 500, 240],
      size: { width: 80, height: 40 },
    });

    const bothBoth = makeRect('c_bb', null, {
      transform: [1, 0, 0, 1, 20, 10],
      size: { width: 360, height: 180 },
      constraints: { horizontal: 'BOTH', vertical: 'BOTH' },
    });
    expect(applyConstraintsOnResize(bothBoth, oldParent, newParent)).toEqual({
      transform: [1, 0, 0, 1, 20, 10],
      size: { width: 560, height: 280 },
    });

    const centerCenter = makeRect('c_cc', null, {
      transform: [1, 0, 0, 1, 150, 75],
      size: { width: 100, height: 50 },
      constraints: { horizontal: 'CENTER', vertical: 'CENTER' },
    });
    expect(applyConstraintsOnResize(centerCenter, oldParent, newParent)).toEqual({
      transform: [1, 0, 0, 1, 250, 125],
      size: { width: 100, height: 50 },
    });

    const scaleScale = makeRect('c_ss', null, {
      transform: [1, 0, 0, 1, 100, 50],
      size: { width: 200, height: 100 },
      constraints: { horizontal: 'SCALE', vertical: 'SCALE' },
    });
    expect(applyConstraintsOnResize(scaleScale, oldParent, newParent)).toEqual({
      transform: [1, 0, 0, 1, 150, 75],
      size: { width: 300, height: 150 },
    });

    // Preserves non-identity rotation matrix components [a,b,c,d]
    const rotated = makeRect('c_rot', null, {
      transform: composeMatrix({ tx: 100, ty: 40, rotation: Math.PI / 4 }),
      size: { width: 50, height: 50 },
      constraints: { horizontal: 'RIGHT', vertical: 'CENTER' },
    });
    const rotRes = applyConstraintsOnResize(rotated, oldParent, newParent);
    expect(rotRes.transform.slice(0, 4)).toEqual(rotated.transform.slice(0, 4));
    expect(rotRes.transform[4]).toBeCloseTo(rotated.transform[4] + 200, 6);
    expect(rotRes.transform[5]).toBeCloseTo(rotated.transform[5] + 50, 6);
  });
});

describe('@vector/layout — Layout Grids', () => {
  it('computes COLUMNS, ROWS, and GRID rects accurately', () => {
    const frameSize = { width: 400, height: 300 };

    const stretchCols: LayoutGrid = {
      id: 'g_cols_stretch',
      pattern: 'COLUMNS',
      visible: true,
      color: { r: 1, g: 0, b: 0, a: 0.1 },
      sectionSize: 64,
      gutterSize: 16,
      offset: 24,
      count: 4,
      alignment: 'STRETCH',
    };
    const colRects = computeLayoutGridRects(frameSize, stretchCols);
    expect(colRects).toEqual([
      { x: 24, y: 0, width: 76, height: 300 },
      { x: 116, y: 0, width: 76, height: 300 },
      { x: 208, y: 0, width: 76, height: 300 },
      { x: 300, y: 0, width: 76, height: 300 },
    ]);

    const centerCols: LayoutGrid = {
      id: 'g_cols_center',
      pattern: 'COLUMNS',
      visible: true,
      color: { r: 1, g: 0, b: 0, a: 0.1 },
      sectionSize: 50,
      gutterSize: 20,
      count: 3,
      alignment: 'CENTER',
    };
    // Total span = 50*3 + 20*2 = 190 -> startX = (400 - 190)/2 = 105
    expect(computeLayoutGridRects(frameSize, centerCols)).toEqual([
      { x: 105, y: 0, width: 50, height: 300 },
      { x: 175, y: 0, width: 50, height: 300 },
      { x: 245, y: 0, width: 50, height: 300 },
    ]);

    const maxRows: LayoutGrid = {
      id: 'g_rows_max',
      pattern: 'ROWS',
      visible: true,
      color: { r: 0, g: 0, b: 1, a: 0.1 },
      sectionSize: 40,
      gutterSize: 10,
      offset: 20,
      count: 2,
      alignment: 'MAX',
    };
    // Total span = 40*2 + 10 = 90 -> startY = 300 - 20 - 90 = 190
    expect(computeLayoutGridRects(frameSize, maxRows)).toEqual([
      { x: 0, y: 190, width: 400, height: 40 },
      { x: 0, y: 240, width: 400, height: 40 },
    ]);

    const gridCells: LayoutGrid = {
      id: 'g_grid',
      pattern: 'GRID',
      visible: true,
      color: { r: 0, g: 1, b: 0, a: 0.1 },
      sectionSize: 150,
    };
    // 400x300 with 150px cells => 3 cols (150,150,100) x 2 rows (150,150) = 6 cells
    const cells = computeLayoutGridRects(frameSize, gridCells);
    expect(cells).toHaveLength(6);
    expect(cells[2]).toEqual({ x: 300, y: 0, width: 100, height: 150 });
    expect(cells[5]).toEqual({ x: 300, y: 150, width: 100, height: 150 });

    expect(
      computeLayoutGridRects(frameSize, { ...gridCells, visible: false })
    ).toEqual([]);
  });
});

describe('@vector/layout — DocumentStore PostTransactionResolver & Undo/Redo', () => {
  it('propagates nested Auto Layout on create, update, move, delete with exact undo/redo', () => {
    const store = new DocumentStore();
    store.registerResolver(createLayoutResolver(defaultFontRegistry));
    const pageId = store.getState().activePageId;

    const outer = makeFrame('outer_al', pageId, {
      size: { width: 100, height: 100 },
      layoutSizingHorizontal: 'HUG',
      layoutSizingVertical: 'HUG',
      autoLayout: makeAutoLayout({
        mode: 'HORIZONTAL',
        primaryAxisSizingMode: 'AUTO',
        counterAxisSizingMode: 'AUTO',
        paddingTop: 10,
        paddingRight: 10,
        paddingBottom: 10,
        paddingLeft: 10,
        itemSpacing: 12,
      }),
    });

    const inner = makeFrame('inner_al', 'outer_al', {
      size: { width: 40, height: 40 },
      layoutSizingHorizontal: 'HUG',
      layoutSizingVertical: 'HUG',
      autoLayout: makeAutoLayout({
        mode: 'VERTICAL',
        primaryAxisSizingMode: 'AUTO',
        counterAxisSizingMode: 'AUTO',
        paddingTop: 8,
        paddingRight: 8,
        paddingBottom: 8,
        paddingLeft: 8,
        itemSpacing: 4,
      }),
    });

    const item1 = makeRect('item1', 'inner_al', { size: { width: 50, height: 20 } });
    const item2 = makeRect('item2', 'inner_al', { size: { width: 70, height: 30 } });
    const item3 = makeRect('item3', 'outer_al', { size: { width: 40, height: 40 } });

    const res1 = store.dispatch({
      txId: 'tx_create_tree',
      actor: 'human',
      label: 'Create nested auto layout',
      ops: [
        { op: 'create_node', parentId: pageId, node: outer },
        { op: 'create_node', parentId: outer.id, node: inner },
        { op: 'create_node', parentId: inner.id, node: item1 },
        { op: 'create_node', parentId: inner.id, node: item2 },
        { op: 'create_node', parentId: outer.id, node: item3 },
      ],
    });
    expect(res1.ok).toBe(true);

    // inner: w = 8 + 70 + 8 = 86; h = 8 + 20 + 4 + 30 + 8 = 70
    // outer: w = 10 + 86 + 12 + 40 + 10 = 158; h = 10 + 70 + 10 = 90
    expect(store.getNode('inner_al')!.size).toEqual({ width: 86, height: 70 });
    expect(store.getNode('outer_al')!.size).toEqual({ width: 158, height: 90 });
    expect(store.getNode('item2')!.transform).toEqual([1, 0, 0, 1, 8, 32]);
    expect(store.getNode('item3')!.transform).toEqual([1, 0, 0, 1, 108, 10]);

    // Update item1 width to 100 -> propagates bottom-up through inner_al and outer_al
    const res2 = store.dispatch({
      txId: 'tx_resize_item1',
      actor: 'human',
      label: 'Widen item1',
      ops: [
        {
          op: 'update_node',
          nodeId: 'item1',
          patch: { size: { width: 100, height: 20 } },
        },
      ],
    });
    expect(res2.ok).toBe(true);
    expect(store.getNode('inner_al')!.size).toEqual({ width: 116, height: 70 });
    expect(store.getNode('outer_al')!.size).toEqual({ width: 188, height: 90 });
    expect(store.getNode('item3')!.transform).toEqual([1, 0, 0, 1, 138, 10]);

    // Non-layout property update should NOT produce redundant layout modifications
    const resNoop = store.dispatch({
      txId: 'tx_fill_only',
      actor: 'human',
      label: 'Change fill',
      ops: [
        {
          op: 'update_node',
          nodeId: 'item1',
          patch: {
            fills: [
              {
                id: 'f1',
                type: 'SOLID',
                visible: true,
                opacity: 1,
                blendMode: 'NORMAL',
                color: { r: 1, g: 0, b: 0, a: 1 },
              },
            ],
          },
        },
      ],
    });
    expect(resNoop.ok).toBe(true);
    if (resNoop.ok) {
      const nonDocModified = resNoop.modifiedNodeIds.filter(
        (id) => id !== store.getState().id
      );
      expect(nonDocModified).toEqual(['item1']);
    }

    // Undo fill change, then undo resize -> exact restoration of sizes & transforms
    expect(store.undo().ok).toBe(true);
    expect(store.undo().ok).toBe(true);
    expect(store.getNode('inner_al')!.size).toEqual({ width: 86, height: 70 });
    expect(store.getNode('outer_al')!.size).toEqual({ width: 158, height: 90 });
    expect(store.getNode('item3')!.transform).toEqual([1, 0, 0, 1, 108, 10]);

    // Redo resize -> exact restoration of widened layout
    expect(store.redo().ok).toBe(true);
    expect(store.getNode('inner_al')!.size).toEqual({ width: 116, height: 70 });
    expect(store.getNode('outer_al')!.size).toEqual({ width: 188, height: 90 });
    expect(store.getNode('item3')!.transform).toEqual([1, 0, 0, 1, 138, 10]);

    // Move item2 from inner_al to outer_al
    const resMove = store.dispatch({
      txId: 'tx_move_item2',
      actor: 'human',
      label: 'Move item2 to outer',
      ops: [
        { op: 'move_node', nodeId: 'item2', newParentId: 'outer_al', index: 2 },
      ],
    });
    expect(resMove.ok).toBe(true);
    // inner now only has item1 (100x20) -> 116x36; outer has inner(116x36) + item3(40x40) + item2(70x30)
    expect(store.getNode('inner_al')!.size).toEqual({ width: 116, height: 36 });
    expect(store.getNode('outer_al')!.size).toEqual({
      width: 10 + 116 + 12 + 40 + 12 + 70 + 10,
      height: 10 + 40 + 10,
    });

    // Delete item2 -> outer shrinks back
    const resDel = store.dispatch({
      txId: 'tx_delete_item2',
      actor: 'human',
      label: 'Delete item2',
      ops: [{ op: 'delete_node', nodeId: 'item2' }],
    });
    expect(resDel.ok).toBe(true);
    expect(store.getNode('outer_al')!.size).toEqual({
      width: 10 + 116 + 12 + 40 + 10,
      height: 10 + 40 + 10,
    });

    // Undo delete -> item2 and outer size restored!
    expect(store.undo().ok).toBe(true);
    expect(store.getNode('item2')).toBeDefined();
    expect(store.getNode('outer_al')!.size).toEqual({
      width: 270,
      height: 60,
    });
  });

  it('applies Constraints on non-AutoLayout parent resize and cascades into AutoLayout child, with undo/redo', () => {
    const store = new DocumentStore();
    attachLayoutResolver(store, defaultFontRegistry);
    const pageId = store.getState().activePageId;

    const parent = makeFrame('non_al_parent', pageId, {
      size: { width: 400, height: 300 },
    });

    const rightBadge = makeRect('right_badge', parent.id, {
      transform: [1, 0, 0, 1, 340, 20],
      size: { width: 40, height: 40 },
      constraints: { horizontal: 'RIGHT', vertical: 'TOP' },
    });

    // Child Auto Layout frame stretched via BOTH constraint on horizontal axis
    const childAl = makeFrame('child_al', parent.id, {
      transform: [1, 0, 0, 1, 20, 100],
      size: { width: 360, height: 60 },
      constraints: { horizontal: 'BOTH', vertical: 'TOP' },
      autoLayout: makeAutoLayout({
        mode: 'HORIZONTAL',
        paddingLeft: 10,
        paddingRight: 10,
        paddingTop: 10,
        paddingBottom: 10,
        itemSpacing: 10,
      }),
    });
    const fillChild = makeRect('fill_child', childAl.id, {
      size: { width: 100, height: 40 },
      layoutSizingHorizontal: 'FILL',
    });

    store.dispatch({
      txId: 'tx_init_constraints',
      actor: 'human',
      label: 'Create non-AL parent with constrained children',
      ops: [
        { op: 'create_node', parentId: pageId, node: parent },
        { op: 'create_node', parentId: parent.id, node: rightBadge },
        { op: 'create_node', parentId: parent.id, node: childAl },
        { op: 'create_node', parentId: childAl.id, node: fillChild },
      ],
    });

    expect(store.getNode('fill_child')!.size.width).toBe(340);

    // Resize non-AL parent from 400x300 to 600x400
    const resResize = store.dispatch({
      txId: 'tx_resize_parent',
      actor: 'human',
      label: 'Resize parent frame',
      ops: [
        {
          op: 'update_node',
          nodeId: parent.id,
          patch: { size: { width: 600, height: 400 } },
        },
      ],
    });
    expect(resResize.ok).toBe(true);

    const expectedRightTransform: Matrix2D = [1, 0, 0, 1, 540, 20];
    expect(store.getNode('right_badge')!.transform).toEqual(
      expectedRightTransform
    );
    expect(store.getNode('child_al')!.size).toEqual({ width: 560, height: 60 });
    expect(store.getNode('fill_child')!.size.width).toBe(540);

    // Undo resize -> everything reverts cleanly
    expect(store.undo().ok).toBe(true);
    expect(store.getNode('right_badge')!.transform).toEqual([1, 0, 0, 1, 340, 20]);
    expect(store.getNode('child_al')!.size).toEqual({ width: 360, height: 60 });
    expect(store.getNode('fill_child')!.size.width).toBe(340);

    // Redo resize -> everything reapplies cleanly
    expect(store.redo().ok).toBe(true);
    expect(store.getNode('right_badge')!.transform).toEqual(
      expectedRightTransform
    );
    expect(store.getNode('child_al')!.size).toEqual({ width: 560, height: 60 });
    expect(store.getNode('fill_child')!.size.width).toBe(540);

    // Subsequent resize after undo should also work via attachLayoutResolver snapshot sync
    expect(store.undo().ok).toBe(true);
    store.dispatch({
      txId: 'tx_resize_again',
      actor: 'human',
      label: 'Resize parent to 500',
      ops: [
        {
          op: 'update_node',
          nodeId: parent.id,
          patch: { size: { width: 500, height: 300 } },
        },
      ],
    });
    expect(store.getNode('right_badge')!.transform).toEqual([1, 0, 0, 1, 440, 20]);
    expect(store.getNode('child_al')!.size).toEqual({ width: 460, height: 60 });
    expect(store.getNode('fill_child')!.size.width).toBe(440);
  });
});
