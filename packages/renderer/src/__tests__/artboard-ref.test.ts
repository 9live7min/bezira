import { createCanvas, type Canvas } from '@napi-rs/canvas';
import {
  createBaseNodeFields,
  createEmptyDocument,
  TransientRenderCache,
  type ArtboardRefNode,
  type DocumentState,
  type FrameNode,
  type PageNode,
  type SceneNode,
  type ShapeNode,
  type TextNode,
} from '@vector/core-doc';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  computeCappedRasterDimensions,
  createModeOverriddenDocView,
  renderDocumentToContext,
} from '../index.js';
import {
  HeadlessCanvasBackend,
  MAX_CAPTURE_DIMENSION,
  MAX_CAPTURE_PIXEL_BUDGET,
} from '../headless.js';

function getCanvasPixel(
  canvas: Canvas,
  x: number,
  y: number
): [number, number, number, number] {
  const ctx = canvas.getContext('2d');
  const px = Math.max(0, Math.min(canvas.width - 1, Math.round(x)));
  const py = Math.max(0, Math.min(canvas.height - 1, Math.round(y)));
  const d = ctx.getImageData(px, py, 1, 1).data;
  return [d[0] ?? 0, d[1] ?? 0, d[2] ?? 0, d[3] ?? 0];
}

function createSolidPaint(
  id: string,
  r: number,
  g: number,
  b: number,
  a = 1,
  boundVariableId?: string
) {
  return {
    id,
    type: 'SOLID' as const,
    visible: true,
    opacity: 1,
    blendMode: 'NORMAL' as const,
    color: { r, g, b, a },
    ...(boundVariableId ? { boundVariableId } : {}),
  };
}

function makeSourceArtboardDoc(): {
  doc: DocumentState;
  pageId: string;
  sourceId: string;
  childRectId: string;
  refId: string;
} {
  const doc = createEmptyDocument('ArtboardRef Test');
  const pageId = doc.activePageId;
  const page = doc.nodes[pageId] as PageNode;
  page.background = { r: 1, g: 1, b: 1, a: 1 };

  const sourceId = 'ab_source';
  const childRectId = 'rect_in_source';
  const refId = 'ref_1';

  const childRect: ShapeNode = {
    ...createBaseNodeFields('SHAPE', {
      id: childRectId,
      name: 'Inner Rect',
      parentId: sourceId,
      transform: [1, 0, 0, 1, 20, 20],
      size: { width: 160, height: 120 },
      fills: [createSolidPaint('src_rect_fill', 0.92, 0.12, 0.12)],
    }),
    shapeKind: 'RECTANGLE',
  };

  const sourceAb: FrameNode = {
    ...createBaseNodeFields('FRAME', {
      id: sourceId,
      name: 'Source Artboard',
      parentId: pageId,
      childIds: [childRectId],
      transform: [1, 0, 0, 1, 0, 0],
      size: { width: 200, height: 160 },
      fills: [createSolidPaint('src_ab_bg', 0.96, 0.96, 0.96)],
    }),
    clipContent: true,
    layoutGrids: [],
    isArtboard: true,
  };

  const refNode: ArtboardRefNode = {
    ...createBaseNodeFields('ARTBOARD_REF', {
      id: refId,
      name: 'Live Ref',
      parentId: pageId,
      transform: [1, 0, 0, 1, 300, 0],
      size: { width: 200, height: 160 },
    }),
    type: 'ARTBOARD_REF',
    sourceNodeId: sourceId,
    scaleMode: 'CONTAIN',
    clipContent: true,
  };

  doc.nodes[childRectId] = childRect;
  doc.nodes[sourceId] = sourceAb;
  doc.nodes[refId] = refNode;
  page.childIds = [sourceId, refId];

  return { doc, pageId, sourceId, childRectId, refId };
}

describe('@vector/renderer T3 ARTBOARD_REF, Caching & 16384px Cap', () => {
  it('renders live source content, updates immediately when source edits, and caches offscreen bitmaps in screen mode', () => {
    const { doc, pageId, childRectId, refId } = makeSourceArtboardDoc();
    const cache = new TransientRenderCache<SceneNode[]>();
    const canvas = createCanvas(540, 200);
    const ctx = canvas.getContext('2d');

    renderDocumentToContext(ctx, doc, {
      pageId,
      width: 540,
      height: 200,
      camera: { panX: 0, panY: 0, zoom: 1 },
      cache,
      isExport: false,
    });

    // ARTBOARD_REF is at x=300..500; inner rect is at x=320..480, y=20..140 -> RED
    const initialPx = getCanvasPixel(canvas, 400, 80);
    expect(initialPx[0]).toBeGreaterThan(210);
    expect(initialPx[1]).toBeLessThan(60);

    // Offscreen bitmap cache should be populated under `artboardref:${refId}`
    const cacheKeysBeforeEdit = Array.from(
      (cache as unknown as { entries?: Map<string, unknown> }).entries?.keys?.() ??
        []
    );
    expect(cacheKeysBeforeEdit.some((k) => k.startsWith(`artboardref:${refId}`))).toBe(
      true
    );

    // Mutate source child fill from RED -> GREEN
    const rect = doc.nodes[childRectId] as ShapeNode;
    doc.nodes[childRectId] = {
      ...rect,
      fills: [createSolidPaint('src_rect_fill', 0.08, 0.85, 0.16)],
    };

    renderDocumentToContext(ctx, doc, {
      pageId,
      width: 540,
      height: 200,
      camera: { panX: 0, panY: 0, zoom: 1 },
      cache,
      isExport: false,
    });

    const updatedPx = getCanvasPixel(canvas, 400, 80);
    expect(updatedPx[1]).toBeGreaterThan(190);
    expect(updatedPx[0]).toBeLessThan(60);
  });

  it('bypasses screen cache (artboardref: and effect:) when isExport is true without reading or writing stale cache entries', () => {
    const { doc, pageId, refId } = makeSourceArtboardDoc();
    // Add DROP_SHADOW effect to ARTBOARD_REF to exercise renderNodeWithEffects cache bypass too
    const refNode = doc.nodes[refId] as ArtboardRefNode;
    refNode.effects = [
      {
        id: 'fx_shadow',
        type: 'DROP_SHADOW',
        kind: 'RASTER',
        visible: true,
        color: { r: 0, g: 0, b: 0, a: 0.4 },
        offset: { x: 4, y: 4 },
        radius: 6,
        spread: 0,
        blendMode: 'NORMAL',
      },
    ];

    const exportCache = new TransientRenderCache<unknown>();
    // Poison cache with a bogus function/getter or check cache entries stay empty of screen keys
    const originalGet = exportCache.get.bind(exportCache);
    const originalSet = exportCache.set.bind(exportCache);
    const readIds: string[] = [];
    const writtenIds: string[] = [];
    exportCache.get = (nodeId, sourceHash) => {
      readIds.push(nodeId);
      return originalGet(nodeId, sourceHash);
    };
    exportCache.set = (nodeId, sourceHash, value, estimatedBytes) => {
      writtenIds.push(nodeId);
      originalSet(nodeId, sourceHash, value, estimatedBytes);
    };

    const canvas = createCanvas(540, 200);
    const ctx = canvas.getContext('2d');
    renderDocumentToContext(ctx, doc, {
      pageId,
      width: 540,
      height: 200,
      camera: { panX: 0, panY: 0, zoom: 1 },
      cache: exportCache,
      isExport: true,
    });

    // Neither artboardref:* nor effect:* / effect-preview:* should be read or written during export
    expect(readIds.some((id) => id.startsWith('artboardref:'))).toBe(false);
    expect(readIds.some((id) => id.startsWith('effect:'))).toBe(false);
    expect(readIds.some((id) => id.startsWith('effect-preview:'))).toBe(false);
    expect(writtenIds.some((id) => id.startsWith('artboardref:'))).toBe(false);
    expect(writtenIds.some((id) => id.startsWith('effect:'))).toBe(false);
    expect(writtenIds.some((id) => id.startsWith('effect-preview:'))).toBe(false);

    // Exported pixels still render crisp red interior
    const px = getCanvasPixel(canvas, 400, 80);
    expect(px[0]).toBeGreaterThan(210);
    expect(px[1]).toBeLessThan(60);

    // Also verify leaf LOD exclusion: high lodMinScreenPx does NOT cull/blank ARTBOARD_REF
    const lodCanvas = createCanvas(540, 200);
    renderDocumentToContext(lodCanvas.getContext('2d'), doc, {
      pageId,
      width: 540,
      height: 200,
      camera: { panX: 0, panY: 0, zoom: 1 },
      lodMinScreenPx: 500,
      isExport: true,
    });
    const lodPx = getCanvasPixel(lodCanvas, 400, 80);
    expect(lodPx[0]).toBeGreaterThan(210);
  });

  it('guards against missing sources, DAG cycles, and nesting depth > 4 with clean warning placeholders', () => {
    const doc = createEmptyDocument('Cycle & Missing Source Guard');
    const pageId = doc.activePageId;
    const page = doc.nodes[pageId] as PageNode;
    page.background = { r: 1, g: 1, b: 1, a: 1 };

    // 1. Missing source
    const missingRef: ArtboardRefNode = {
      ...createBaseNodeFields('ARTBOARD_REF', {
        id: 'ref_missing',
        name: 'Missing Ref',
        parentId: pageId,
        transform: [1, 0, 0, 1, 10, 10],
        size: { width: 120, height: 90 },
      }),
      type: 'ARTBOARD_REF',
      sourceNodeId: 'does_not_exist',
      scaleMode: 'CONTAIN',
      clipContent: true,
    };

    // 2. Direct cycle: frameA contains refB -> frameB contains refA -> frameA
    const frameA: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: 'frame_a',
        name: 'Frame A',
        parentId: pageId,
        childIds: ['ref_to_b'],
        transform: [1, 0, 0, 1, 150, 10],
        size: { width: 120, height: 90 },
        fills: [createSolidPaint('fa_bg', 0.9, 0.95, 1)],
      }),
      clipContent: true,
      layoutGrids: [],
      isArtboard: true,
    };
    const frameB: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: 'frame_b',
        name: 'Frame B',
        parentId: pageId,
        childIds: ['ref_to_a'],
        transform: [1, 0, 0, 1, 300, 10],
        size: { width: 120, height: 90 },
        fills: [createSolidPaint('fb_bg', 0.95, 0.9, 1)],
      }),
      clipContent: true,
      layoutGrids: [],
      isArtboard: true,
    };
    const refToB: ArtboardRefNode = {
      ...createBaseNodeFields('ARTBOARD_REF', {
        id: 'ref_to_b',
        parentId: 'frame_a',
        transform: [1, 0, 0, 1, 10, 10],
        size: { width: 100, height: 70 },
      }),
      type: 'ARTBOARD_REF',
      sourceNodeId: 'frame_b',
      scaleMode: 'CONTAIN',
      clipContent: true,
    };
    const refToA: ArtboardRefNode = {
      ...createBaseNodeFields('ARTBOARD_REF', {
        id: 'ref_to_a',
        parentId: 'frame_b',
        transform: [1, 0, 0, 1, 10, 10],
        size: { width: 80, height: 50 },
      }),
      type: 'ARTBOARD_REF',
      sourceNodeId: 'frame_a',
      scaleMode: 'CONTAIN',
      clipContent: true,
    };

    // 3. Chain of depth 5 (> MAX_ARTBOARD_REF_DEPTH = 4)
    const leafFrame: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: 'leaf_src',
        parentId: pageId,
        transform: [1, 0, 0, 1, 10, 120],
        size: { width: 100, height: 80 },
        fills: [createSolidPaint('leaf_fill', 0.1, 0.8, 0.3)],
      }),
      clipContent: true,
      layoutGrids: [],
      isArtboard: true,
    };

    doc.nodes['ref_missing'] = missingRef;
    doc.nodes['frame_a'] = frameA;
    doc.nodes['frame_b'] = frameB;
    doc.nodes['ref_to_b'] = refToB;
    doc.nodes['ref_to_a'] = refToA;
    doc.nodes['leaf_src'] = leafFrame;

    let prevTarget = 'leaf_src';
    const chainIds: string[] = ['leaf_src'];
    for (let d = 1; d <= 5; d += 1) {
      const fId = `chain_frame_${d}`;
      const rId = `chain_ref_${d}`;
      doc.nodes[rId] = {
        ...createBaseNodeFields('ARTBOARD_REF', {
          id: rId,
          parentId: fId,
          transform: [1, 0, 0, 1, 5, 5],
          size: { width: 90, height: 70 },
        }),
        type: 'ARTBOARD_REF',
        sourceNodeId: prevTarget,
        scaleMode: 'CONTAIN',
        clipContent: true,
      } as ArtboardRefNode;
      doc.nodes[fId] = {
        ...createBaseNodeFields('FRAME', {
          id: fId,
          parentId: pageId,
          childIds: [rId],
          transform: [1, 0, 0, 1, 120 * d, 120],
          size: { width: 100, height: 80 },
        }),
        clipContent: true,
        layoutGrids: [],
        isArtboard: true,
      } as FrameNode;
      chainIds.push(fId);
      prevTarget = fId;
    }

    page.childIds = ['ref_missing', 'frame_a', 'frame_b', ...chainIds];

    const canvas = createCanvas(800, 240);
    expect(() =>
      renderDocumentToContext(canvas.getContext('2d'), doc, {
        pageId,
        width: 800,
        height: 240,
        camera: { panX: 0, panY: 0, zoom: 1 },
      })
    ).not.toThrow();

    // Missing ref at (12, 12) renders amber warning tint (non-white)
    const missingPx = getCanvasPixel(canvas, 12, 12);
    expect(missingPx[0]).toBeGreaterThan(200);
    expect(missingPx[2]).toBeLessThan(240);

    // Direct cycle (frame_a at x=150..270): cycle placeholder renders red tint / text (never infinite loop)
    const cyclePx = getCanvasPixel(canvas, 210, 55);
    expect(cyclePx[0]).toBeGreaterThan(170);
    expect(cyclePx[0]).toBeGreaterThanOrEqual(cyclePx[1]);

    // Depth 4 (chain_frame_4 at x=480..580) still reaches leafFrame (green: high G, low R)
    const depth4Px = getCanvasPixel(canvas, 530, 160);
    expect(depth4Px[1]).toBeGreaterThan(150);
    expect(depth4Px[0]).toBeLessThan(60);

    // Depth 5 (chain_frame_5 at x=600..700): hits MAX_ARTBOARD_REF_DEPTH (cycle/depth placeholder: red tint/text, NOT green)
    const depth5Center = getCanvasPixel(canvas, 650, 160);
    expect(depth5Center[0]).toBeGreaterThan(170);
    expect(depth5Center[0]).toBeGreaterThanOrEqual(depth5Center[1]);
  });

  it('enforces modeOverrides precedence (sourceAncestors/sourceNode < refAncestors < refNode.modeOverrides) with VARIABLE_ALIAS cycle guard', () => {
    const doc = createEmptyDocument('Mode Overrides Precedence');
    const pageId = doc.activePageId;
    const page = doc.nodes[pageId] as PageNode;
    page.background = { r: 1, g: 1, b: 1, a: 1 };

    const colId = 'col_theme';
    doc.variableCollections[colId] = {
      id: colId,
      name: 'Theme',
      defaultModeId: 'mode_light',
      modes: [
        { modeId: 'mode_light', name: 'Light' },
        { modeId: 'mode_source', name: 'Source' },
        { modeId: 'mode_ref_parent', name: 'RefParent' },
        { modeId: 'mode_ref_own', name: 'RefOwn' },
      ],
    };

    // Base color variable + alias variable + cyclic alias variable
    doc.variables['var_bg'] = {
      id: 'var_bg',
      collectionId: colId,
      name: 'bg',
      resolvedType: 'COLOR',
      scopes: ['FILL'],
      valuesByMode: {
        mode_light: { r: 0.9, g: 0.9, b: 0.9, a: 1 },
        mode_source: { r: 0.95, g: 0.1, b: 0.1, a: 1 }, // RED
        mode_ref_parent: { r: 0.1, g: 0.85, b: 0.1, a: 1 }, // GREEN
        mode_ref_own: { r: 0.1, g: 0.2, b: 0.95, a: 1 }, // BLUE
      },
    };
    doc.variables['var_alias'] = {
      id: 'var_alias',
      collectionId: colId,
      name: 'bgAlias',
      resolvedType: 'COLOR',
      scopes: ['FILL'],
      valuesByMode: {
        mode_light: { type: 'VARIABLE_ALIAS', variableId: 'var_bg' },
        mode_source: { type: 'VARIABLE_ALIAS', variableId: 'var_bg' },
        mode_ref_parent: { type: 'VARIABLE_ALIAS', variableId: 'var_bg' },
        mode_ref_own: { type: 'VARIABLE_ALIAS', variableId: 'var_bg' },
      },
    };
    doc.variables['var_cycle_a'] = {
      id: 'var_cycle_a',
      collectionId: colId,
      name: 'cycleA',
      resolvedType: 'COLOR',
      scopes: ['FILL'],
      valuesByMode: {
        mode_light: { type: 'VARIABLE_ALIAS', variableId: 'var_cycle_b' },
      },
    };
    doc.variables['var_cycle_b'] = {
      id: 'var_cycle_b',
      collectionId: colId,
      name: 'cycleB',
      resolvedType: 'COLOR',
      scopes: ['FILL'],
      valuesByMode: {
        mode_light: { type: 'VARIABLE_ALIAS', variableId: 'var_cycle_a' },
      },
    };
    doc.variables['var_radius'] = {
      id: 'var_radius',
      collectionId: colId,
      name: 'radius',
      resolvedType: 'FLOAT',
      scopes: ['RADIUS'],
      valuesByMode: {
        mode_light: 0,
        mode_source: 4,
        mode_ref_parent: 12,
        mode_ref_own: 24,
      },
    };
    doc.variables['var_width'] = {
      id: 'var_width',
      collectionId: colId,
      name: 'cardWidth',
      resolvedType: 'FLOAT',
      scopes: ['WIDTH_HEIGHT'],
      valuesByMode: {
        mode_light: 60,
        mode_ref_own: 100,
      },
    };
    doc.variables['var_font_size'] = {
      id: 'var_font_size',
      collectionId: colId,
      name: 'fontSize',
      resolvedType: 'FLOAT',
      scopes: ['TEXT'],
      valuesByMode: {
        mode_light: 12,
        mode_ref_own: 22,
      },
    };

    const srcCardId = 'src_card';
    const srcTextId = 'src_txt';
    const srcFrameId = 'src_frame';

    doc.nodes[srcCardId] = {
      ...createBaseNodeFields('SHAPE', {
        id: srcCardId,
        parentId: srcFrameId,
        transform: [1, 0, 0, 1, 10, 10],
        size: { width: 60, height: 80 },
        fills: [createSolidPaint('card_fill', 0.5, 0.5, 0.5, 1, 'var_alias')],
        boundVariables: {
          cornerRadius: { type: 'VARIABLE_ALIAS', variableId: 'var_radius' },
          width: { type: 'VARIABLE_ALIAS', variableId: 'var_width' },
          // Cyclic alias should not crash or overwrite fill
          opacity: { type: 'VARIABLE_ALIAS', variableId: 'var_cycle_a' },
        },
      }),
      shapeKind: 'RECTANGLE',
    } as ShapeNode;

    doc.nodes[srcTextId] = {
      ...createBaseNodeFields('TEXT', {
        id: srcTextId,
        parentId: srcFrameId,
        transform: [1, 0, 0, 1, 10, 50],
        size: { width: 80, height: 30 },
        fills: [createSolidPaint('txt_f', 0, 0, 0)],
        boundVariables: {
          fontSize: { type: 'VARIABLE_ALIAS', variableId: 'var_font_size' },
        },
      }),
      rawText: 'Hi',
      runs: [
        {
          start: 0,
          end: 2,
          fontFamily: 'Arial',
          fontWeight: 400,
          fontStyle: 'normal',
          fontSize: 12,
          lineHeight: { unit: 'AUTO', value: 0 },
          letterSpacing: { unit: 'PIXELS', value: 0 },
          fills: [createSolidPaint('run_f', 0, 0, 0, 1, 'var_alias')],
        },
      ],
      boxMode: 'POINT',
      writingMode: 'HORIZONTAL_TB',
      verticalAlign: 'TOP',
      textAlign: 'LEFT',
    } as TextNode;

    // Source node sets mode_source (RED)
    doc.nodes[srcFrameId] = {
      ...createBaseNodeFields('FRAME', {
        id: srcFrameId,
        parentId: pageId,
        childIds: [srcCardId, srcTextId],
        transform: [1, 0, 0, 1, 0, 0],
        size: { width: 120, height: 100 },
      }),
      clipContent: true,
      layoutGrids: [],
      isArtboard: true,
      modeOverrides: { [colId]: 'mode_source' },
    } as FrameNode;

    // Ref 1: no parent override, no own override -> inherits mode_source (RED)
    const refSourceOnly: ArtboardRefNode = {
      ...createBaseNodeFields('ARTBOARD_REF', {
        id: 'ref_source_only',
        parentId: pageId,
        transform: [1, 0, 0, 1, 140, 0],
        size: { width: 120, height: 100 },
      }),
      type: 'ARTBOARD_REF',
      sourceNodeId: srcFrameId,
      scaleMode: 'CONTAIN',
      clipContent: true,
    };

    // Ref 2: inside refParentFrame (mode_ref_parent = GREEN), no own override -> GREEN
    const refParentFrame: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: 'ref_parent_frame',
        parentId: pageId,
        childIds: ['ref_inherit_parent', 'ref_own_override'],
        transform: [1, 0, 0, 1, 280, 0],
        size: { width: 260, height: 100 },
      }),
      clipContent: false,
      layoutGrids: [],
      isArtboard: false,
      modeOverrides: { [colId]: 'mode_ref_parent' },
    };

    const refInheritParent: ArtboardRefNode = {
      ...createBaseNodeFields('ARTBOARD_REF', {
        id: 'ref_inherit_parent',
        parentId: 'ref_parent_frame',
        transform: [1, 0, 0, 1, 0, 0],
        size: { width: 120, height: 100 },
      }),
      type: 'ARTBOARD_REF',
      sourceNodeId: srcFrameId,
      scaleMode: 'CONTAIN',
      clipContent: true,
    };

    // Ref 3: inside refParentFrame, sets own modeOverrides (mode_ref_own = BLUE) -> BLUE wins!
    const refOwnOverride: ArtboardRefNode = {
      ...createBaseNodeFields('ARTBOARD_REF', {
        id: 'ref_own_override',
        parentId: 'ref_parent_frame',
        transform: [1, 0, 0, 1, 140, 0],
        size: { width: 120, height: 100 },
      }),
      type: 'ARTBOARD_REF',
      sourceNodeId: srcFrameId,
      scaleMode: 'CONTAIN',
      clipContent: true,
      modeOverrides: { [colId]: 'mode_ref_own' },
    };

    doc.nodes['ref_source_only'] = refSourceOnly;
    doc.nodes['ref_parent_frame'] = refParentFrame;
    doc.nodes['ref_inherit_parent'] = refInheritParent;
    doc.nodes['ref_own_override'] = refOwnOverride;
    page.childIds = [srcFrameId, 'ref_source_only', 'ref_parent_frame'];

    // Unit check on createModeOverriddenDocView
    const viewOwn = createModeOverriddenDocView(doc, srcFrameId, {
      [colId]: 'mode_ref_own',
    });
    const patchedCard = viewOwn.nodes[srcCardId] as ShapeNode;
    const patchedText = viewOwn.nodes[srcTextId] as TextNode;
    expect(patchedCard.size.width).toBe(100);
    expect(patchedCard.cornerRadii).toEqual([24, 24, 24, 24]);
    expect(patchedText.runs[0]!.fontSize).toBe(22);
    expect((patchedText.runs[0]!.fills![0] as { color: { b: number } }).color.b).toBeCloseTo(
      0.95
    );
    // Original doc remains unmutated
    expect((doc.nodes[srcCardId] as ShapeNode).size.width).toBe(60);

    // Pixel check of all 3 precedence levels
    const canvas = createCanvas(560, 120);
    renderDocumentToContext(canvas.getContext('2d'), doc, {
      pageId,
      width: 560,
      height: 120,
      camera: { panX: 0, panY: 0, zoom: 1 },
    });

    // Ref 1 (x=140..260): source mode (RED)
    const r1Px = getCanvasPixel(canvas, 180, 40);
    expect(r1Px[0]).toBeGreaterThan(200);
    expect(r1Px[1]).toBeLessThan(50);

    // Ref 2 (x=280..400): refAncestors (GREEN)
    const r2Px = getCanvasPixel(canvas, 320, 40);
    expect(r2Px[1]).toBeGreaterThan(190);
    expect(r2Px[0]).toBeLessThan(50);

    // Ref 3 (x=420..540): refNode.modeOverrides (BLUE)
    const r3Px = getCanvasPixel(canvas, 460, 40);
    expect(r3Px[2]).toBeGreaterThan(200);
    expect(r3Px[0]).toBeLessThan(50);
  });

  it('supports 16384px single-edge cap with width * height <= 64_000_000 budget in computeCappedRasterDimensions and HeadlessCanvasBackend', async () => {
    expect(MAX_CAPTURE_DIMENSION).toBe(16384);
    expect(MAX_CAPTURE_PIXEL_BUDGET).toBe(64_000_000);

    // 4000 x 16000 = 64,000,000 fits without clamping
    const tallOk = computeCappedRasterDimensions(4000, 16000, 1);
    expect(tallOk.clamped).toBe(false);
    expect(tallOk.pixelWidth).toBe(4000);
    expect(tallOk.pixelHeight).toBe(16000);
    expect(tallOk.effectiveScale).toBeCloseTo(1);

    // 20000 x 2000 exceeds 16384px single-edge cap -> preserves aspect ratio cleanly
    const wideClamped = computeCappedRasterDimensions(20000, 2000, 1);
    expect(wideClamped.clamped).toBe(true);
    expect(wideClamped.pixelWidth).toBe(16384);
    expect(wideClamped.pixelHeight).toBe(1638);
    expect(wideClamped.pixelWidth * wideClamped.pixelHeight).toBeLessThanOrEqual(
      64_000_000
    );

    // 10000 x 10000 exceeds 64M budget -> scales down uniformly to 8000 x 8000
    const areaClamped = computeCappedRasterDimensions(10000, 10000, 1);
    expect(areaClamped.clamped).toBe(true);
    expect(areaClamped.pixelWidth).toBe(8000);
    expect(areaClamped.pixelHeight).toBe(8000);
    expect(areaClamped.pixelWidth * areaClamped.pixelHeight).toBe(64_000_000);

    // HeadlessCanvasBackend renders a 400 x 12000 tall artboard (>8192px old cap!) without clamping
    const doc = createEmptyDocument('Tall Export 12000px');
    const pageId = doc.activePageId;
    const page = doc.nodes[pageId] as PageNode;
    const abId = 'ab_tall';
    const bottomRectId = 'rect_bottom';

    doc.nodes[bottomRectId] = {
      ...createBaseNodeFields('SHAPE', {
        id: bottomRectId,
        parentId: abId,
        transform: [1, 0, 0, 1, 40, 11800],
        size: { width: 320, height: 150 },
        fills: [createSolidPaint('bot_fill', 0.1, 0.4, 0.95)],
      }),
      shapeKind: 'RECTANGLE',
    } as ShapeNode;

    doc.nodes[abId] = {
      ...createBaseNodeFields('FRAME', {
        id: abId,
        parentId: pageId,
        childIds: [bottomRectId],
        transform: [1, 0, 0, 1, 0, 0],
        size: { width: 400, height: 12000 },
        fills: [createSolidPaint('ab_tall_bg', 0.98, 0.98, 0.98)],
      }),
      clipContent: true,
      layoutGrids: [],
      isArtboard: true,
    } as FrameNode;
    page.childIds = [abId];

    const backend = new HeadlessCanvasBackend();
    const res = await backend.captureRegion({
      doc,
      pageId,
      target: 'ARTBOARD',
      nodeId: abId,
      scale: 1,
      format: 'png',
    });

    expect(res.width).toBe(400);
    expect(res.height).toBe(12000);

    const { data, info } = await sharp(res.buffer)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(info.width).toBe(400);
    expect(info.height).toBe(12000);

    // Sample bottom rect at (200, 11875) -> blue
    const idx = (11875 * 400 + 200) * 4;
    expect(data[idx + 2]).toBeGreaterThan(210);
    expect(data[idx]).toBeLessThan(50);
  });
});
