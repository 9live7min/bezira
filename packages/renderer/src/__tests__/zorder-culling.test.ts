import { createCanvas, type Canvas } from '@napi-rs/canvas';
import {
  createBaseNodeFields,
  createEmptyDocument,
  TransientRenderCache,
  type DocumentState,
  type FrameNode,
  type GroupNode,
  type PageNode,
  type SceneNode,
  type ShapeNode,
  type TextNode,
} from '@vector/core-doc';
import { SpatialIndex } from '@vector/geometry';
import { describe, expect, it } from 'vitest';
import {
  buildAncestorInclusiveVisibleSet,
  getOrderedVisibleChildren,
  renderDocumentToContext,
} from '../index.js';

function getCanvasPixel(
  canvas: Canvas,
  x: number,
  y: number
): [number, number, number, number] {
  const ctx = canvas.getContext('2d');
  const px = Math.max(0, Math.min(canvas.width - 1, Math.round(x)));
  const py = Math.max(0, Math.min(canvas.height - 1, Math.round(y)));
  const data = ctx.getImageData(px, py, 1, 1).data;
  return [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0, data[3] ?? 0];
}

function buildPosterWithOver100Children(): {
  doc: DocumentState;
  pageId: string;
  artboardId: string;
  cardInfos: Array<{
    cardId: string;
    groupId: string;
    bgRectId: string;
    accentId: string;
    fgBlockId: string;
    textId: string;
    worldX: number;
    worldY: number;
  }>;
} {
  const doc = createEmptyDocument('Z-Order >100 Children Poster');
  const pageId = doc.activePageId;
  const page = doc.nodes[pageId] as PageNode;
  page.background = { r: 1, g: 1, b: 1, a: 1 };

  const artboardId = 'ab_poster';
  const artboardChildIds: string[] = [];
  const cardInfos: Array<{
    cardId: string;
    groupId: string;
    bgRectId: string;
    accentId: string;
    fgBlockId: string;
    textId: string;
    worldX: number;
    worldY: number;
  }> = [];

  // 30 cards * 4 children each = 120 nested descendants (>64 threshold),
  // PLUS top-level card containers & nested groups inside artboard (total > 120 nodes).
  const cols = 5;
  const rows = 6;
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const idx = row * cols + col;
      const cx = 40 + col * 240;
      const cy = 40 + row * 180;
      const groupId = `card_group_${idx}`;
      const bgRectId = `card_bg_${idx}`;
      const accentId = `card_accent_${idx}`;
      const fgBlockId = `card_fg_${idx}`;
      const textId = `card_txt_${idx}`;

      // Deliberately add the 4 children directly to artboard AND group some to test
      // both >64 direct children on artboard and nested GROUP ancestry.
      // Direct children on artboard: 30 * 4 = 120 nodes (plus 30 groups = 150 > 64!).
      // Background card rect (pure BLUE) is placed FIRST (lowest Z-order).
      const bgRect: ShapeNode = {
        ...createBaseNodeFields('SHAPE', {
          id: bgRectId,
          name: `Card BG ${idx}`,
          parentId: artboardId,
          transform: [1, 0, 0, 1, cx, cy],
          size: { width: 200, height: 140 },
          fills: [
            {
              id: `bg_fill_${idx}`,
              type: 'SOLID',
              visible: true,
              opacity: 1,
              blendMode: 'NORMAL',
              color: { r: 0.05, g: 0.25, b: 0.92, a: 1 },
            },
          ],
        }),
        shapeKind: 'RECTANGLE',
      };

      // Accent bar (bright GREEN) overlaps top edge of Card BG.
      const accentBar: ShapeNode = {
        ...createBaseNodeFields('SHAPE', {
          id: accentId,
          name: `Accent Bar ${idx}`,
          parentId: artboardId,
          transform: [1, 0, 0, 1, cx, cy],
          size: { width: 200, height: 24 },
          fills: [
            {
              id: `acc_fill_${idx}`,
              type: 'SOLID',
              visible: true,
              opacity: 1,
              blendMode: 'NORMAL',
              color: { r: 0.05, g: 0.85, b: 0.25, a: 1 },
            },
          ],
        }),
        shapeKind: 'RECTANGLE',
      };

      // Foreground nested GROUP containing a bright RED badge + dark/yellow TEXT
      // overlapping the center of Card BG.
      const fgBlock: ShapeNode = {
        ...createBaseNodeFields('SHAPE', {
          id: fgBlockId,
          name: `FG Block ${idx}`,
          parentId: groupId,
          transform: [1, 0, 0, 1, 0, 0],
          size: { width: 120, height: 50 },
          fills: [
            {
              id: `fg_fill_${idx}`,
              type: 'SOLID',
              visible: true,
              opacity: 1,
              blendMode: 'NORMAL',
              color: { r: 0.95, g: 0.12, b: 0.12, a: 1 },
            },
          ],
        }),
        shapeKind: 'RECTANGLE',
      };

      const fgText: TextNode = {
        ...createBaseNodeFields('TEXT', {
          id: textId,
          name: `FG Text ${idx}`,
          parentId: groupId,
          transform: [1, 0, 0, 1, 8, 10],
          size: { width: 100, height: 30 },
          fills: [
            {
              id: `txt_fill_${idx}`,
              type: 'SOLID',
              visible: true,
              opacity: 1,
              blendMode: 'NORMAL',
              color: { r: 1, g: 0.95, b: 0.05, a: 1 },
            },
          ],
        }),
        rawText: 'HEADING',
        runs: [
          {
            start: 0,
            end: 7,
            fontFamily: 'Arial',
            fontWeight: 700,
            fontStyle: 'normal',
            fontSize: 18,
            lineHeight: { unit: 'AUTO', value: 0 },
            letterSpacing: { unit: 'PIXELS', value: 0 },
          },
        ],
        boxMode: 'POINT',
        writingMode: 'HORIZONTAL_TB',
        verticalAlign: 'TOP',
        textAlign: 'LEFT',
      };

      const fgGroup: GroupNode = {
        ...createBaseNodeFields('GROUP', {
          id: groupId,
          name: `FG Group ${idx}`,
          parentId: artboardId,
          childIds: [fgBlockId, textId],
          transform: [1, 0, 0, 1, cx + 40, cy + 50],
          size: { width: 120, height: 50 },
        }),
      };

      // Extra spacer shape so direct children count on artboard is >100 (120 direct children)
      const spacerId = `card_spacer_${idx}`;
      const spacer: ShapeNode = {
        ...createBaseNodeFields('SHAPE', {
          id: spacerId,
          name: `Spacer ${idx}`,
          parentId: artboardId,
          transform: [1, 0, 0, 1, cx + 170, cy + 110],
          size: { width: 16, height: 16 },
          fills: [
            {
              id: `sp_fill_${idx}`,
              type: 'SOLID',
              visible: true,
              opacity: 1,
              blendMode: 'NORMAL',
              color: { r: 0.9, g: 0.9, b: 0.9, a: 1 },
            },
          ],
        }),
        shapeKind: 'RECTANGLE',
      };

      doc.nodes[bgRectId] = bgRect;
      doc.nodes[accentId] = accentBar;
      doc.nodes[fgBlockId] = fgBlock;
      doc.nodes[textId] = fgText;
      doc.nodes[groupId] = fgGroup;
      doc.nodes[spacerId] = spacer;

      // Exact Z-order inside artboard: bgRect -> accentBar -> fgGroup -> spacer
      artboardChildIds.push(bgRectId, accentId, fgGroup.id, spacerId);
      cardInfos.push({
        cardId: bgRectId,
        groupId,
        bgRectId,
        accentId,
        fgBlockId,
        textId,
        worldX: cx,
        worldY: cy,
      });
    }
  }

  expect(artboardChildIds.length).toBe(120);

  const artboard: FrameNode = {
    ...createBaseNodeFields('FRAME', {
      id: artboardId,
      name: 'Poster Artboard',
      parentId: pageId,
      childIds: artboardChildIds,
      transform: [1, 0, 0, 1, 0, 0],
      size: { width: 1320, height: 1180 },
      fills: [
        {
          id: 'ab_bg',
          type: 'SOLID',
          visible: true,
          opacity: 1,
          blendMode: 'NORMAL',
          color: { r: 0.97, g: 0.97, b: 0.97, a: 1 },
        },
      ],
    }),
    clipContent: true,
    layoutGrids: [],
    isArtboard: true,
  };

  doc.nodes[artboardId] = artboard;
  page.childIds = [artboardId];

  return { doc, pageId, artboardId, cardInfos };
}

describe('@vector/renderer T1 Z-order culling', () => {
  it('preserves exact parent.childIds Z-order across 25%-400% zoom and pan offsets for >100 nested children even when SpatialIndex order diverges', () => {
    const { doc, pageId, cardInfos } = buildPosterWithOver100Children();
    const spatialIndex = new SpatialIndex();
    spatialIndex.rebuild(doc, pageId);

    // Simulate incremental upsertNode edits where background card rects get newer/higher
    // rbush insertion orders than foreground accent bars & groups — previously this
    // caused visibleByParent to paint background rects OVER foreground elements!
    for (const info of cardInfos) {
      spatialIndex.upsertNode(doc, info.bgRectId);
    }

    const cache = new TransientRenderCache<SceneNode[]>();
    const zoomLevels = [0.25, 0.5, 1, 2, 4];

    for (const zoom of zoomLevels) {
      // Pan across several cards in the poster (top-left, middle, bottom-right)
      const sampleCards = [cardInfos[0]!, cardInfos[12]!, cardInfos[29]!];

      for (const card of sampleCards) {
        const viewW = 640;
        const viewH = 480;
        // Center viewport near this card
        const centerWorldX = card.worldX + 100;
        const centerWorldY = card.worldY + 70;
        const camera = {
          panX: viewW * 0.5 - centerWorldX * zoom,
          panY: viewH * 0.5 - centerWorldY * zoom,
          zoom,
        };

        const canvas = createCanvas(viewW, viewH);
        const ctx = canvas.getContext('2d');
        renderDocumentToContext(ctx, doc, {
          pageId,
          width: viewW,
          height: viewH,
          camera,
          spatialIndex,
          cache,
          lodMinScreenPx: 0,
        });

        const toScreen = (wx: number, wy: number) => ({
          x: wx * zoom + camera.panX,
          y: wy * zoom + camera.panY,
        });

        // 1. Background card interior (bottom-left corner of card, uncovered): BLUE
        const bgPt = toScreen(card.worldX + 20, card.worldY + 115);
        const bgPx = getCanvasPixel(canvas, bgPt.x, bgPt.y);
        expect(bgPx[2]).toBeGreaterThan(200);
        expect(bgPx[0]).toBeLessThan(40);

        // 2. Accent bar (top of card, overlaps bgRect): GREEN (never overwritten by blue bgRect!)
        const accPt = toScreen(card.worldX + 100, card.worldY + 12);
        const accPx = getCanvasPixel(canvas, accPt.x, accPt.y);
        expect(accPx[1]).toBeGreaterThan(180);
        expect(accPx[2]).toBeLessThan(90);

        // 3. Foreground nested GROUP block (center of card, overlaps bgRect): RED (never overwritten!)
        const fgPt = toScreen(card.worldX + 145, card.worldY + 85);
        const fgPx = getCanvasPixel(canvas, fgPt.x, fgPt.y);
        expect(fgPx[0]).toBeGreaterThan(200);
        expect(fgPx[2]).toBeLessThan(60);

        // 4. Foreground TEXT inside the group should have yellow glyphs or red backing, never blue bg
        const txtAreaPt = toScreen(card.worldX + 60, card.worldY + 72);
        const txtPx = getCanvasPixel(canvas, txtAreaPt.x, txtAreaPt.y);
        expect(txtPx[0]).toBeGreaterThan(200);
        expect(txtPx[2]).toBeLessThan(60);
      }
    }
  });

  it('builds ancestor-inclusive visible sets and preserves mask group boundaries for >64 children', () => {
    const doc = createEmptyDocument('Mask Group Culling');
    const pageId = doc.activePageId;
    const page = doc.nodes[pageId] as PageNode;
    page.background = { r: 1, g: 1, b: 1, a: 1 };

    const containerId = 'ab_mask_container';
    const childIds: string[] = [];

    // 70 filler shapes off-screen
    for (let i = 0; i < 70; i += 1) {
      const id = `filler_${i}`;
      doc.nodes[id] = {
        ...createBaseNodeFields('SHAPE', {
          id,
          parentId: containerId,
          transform: [1, 0, 0, 1, 5000 + i * 20, 5000],
          size: { width: 10, height: 10 },
        }),
        shapeKind: 'RECTANGLE',
      } as ShapeNode;
      childIds.push(id);
    }

    // Active mask group: mask rect [0..50, 0..100] (green, NOT directly in visibleSet)
    // masking a red rect [0..100, 0..100] (IN visibleSet).
    const maskId = 'mask_node';
    const maskedId = 'masked_rect';
    const hiddenMaskTerminatorId = 'hidden_mask_terminator';
    const unmaskedSiblingId = 'unmasked_blue_rect';

    doc.nodes[maskId] = {
      ...createBaseNodeFields('SHAPE', {
        id: maskId,
        parentId: containerId,
        isMask: true,
        maskType: 'ALPHA',
        transform: [1, 0, 0, 1, 0, 0],
        size: { width: 50, height: 100 },
        fills: [
          {
            id: 'mf',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0, g: 1, b: 0, a: 1 },
          },
        ],
      }),
      shapeKind: 'RECTANGLE',
    } as ShapeNode;

    doc.nodes[maskedId] = {
      ...createBaseNodeFields('SHAPE', {
        id: maskedId,
        parentId: containerId,
        transform: [1, 0, 0, 1, 0, 0],
        size: { width: 100, height: 100 },
        fills: [
          {
            id: 'mrf',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 1, g: 0, b: 0, a: 1 },
          },
        ],
      }),
      shapeKind: 'RECTANGLE',
    } as ShapeNode;

    // Hidden mask node terminates mask_node's scope so unmaskedSiblingId stays unmasked
    doc.nodes[hiddenMaskTerminatorId] = {
      ...createBaseNodeFields('SHAPE', {
        id: hiddenMaskTerminatorId,
        parentId: containerId,
        visible: false,
        isMask: true,
        maskType: 'ALPHA',
        transform: [1, 0, 0, 1, 0, 0],
        size: { width: 10, height: 10 },
      }),
      shapeKind: 'RECTANGLE',
    } as ShapeNode;

    doc.nodes[unmaskedSiblingId] = {
      ...createBaseNodeFields('SHAPE', {
        id: unmaskedSiblingId,
        parentId: containerId,
        transform: [1, 0, 0, 1, 120, 0],
        size: { width: 60, height: 100 },
        fills: [
          {
            id: 'ubf',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0, g: 0, b: 1, a: 1 },
          },
        ],
      }),
      shapeKind: 'RECTANGLE',
    } as ShapeNode;

    childIds.push(maskId, maskedId, hiddenMaskTerminatorId, unmaskedSiblingId);

    doc.nodes[containerId] = {
      ...createBaseNodeFields('FRAME', {
        id: containerId,
        parentId: pageId,
        childIds,
        transform: [1, 0, 0, 1, 0, 0],
        size: { width: 300, height: 200 },
      }),
      clipContent: false,
      layoutGrids: [],
      isArtboard: true,
    } as FrameNode;
    page.childIds = [containerId];

    // Even if only maskedId and unmaskedSiblingId were returned by spatial query,
    // getOrderedVisibleChildren retains maskId AND hiddenMaskTerminatorId in exact order!
    const visibleSet = buildAncestorInclusiveVisibleSet(doc, pageId, [
      maskedId,
      unmaskedSiblingId,
    ]);
    expect(visibleSet.has(containerId)).toBe(true);
    expect(visibleSet.has(pageId)).toBe(true);

    const ordered = getOrderedVisibleChildren(
      doc,
      containerId,
      childIds,
      visibleSet
    );
    expect(ordered.map((n) => n.id)).toEqual([
      maskId,
      maskedId,
      hiddenMaskTerminatorId,
      unmaskedSiblingId,
    ]);

    // Pixel check via SpatialIndex (note SpatialIndex skips hiddenMaskTerminatorId,
    // yet getOrderedVisibleChildren still preserves it!).
    const sp = new SpatialIndex();
    sp.rebuild(doc, pageId);
    const canvas = createCanvas(220, 120);
    const ctx = canvas.getContext('2d');
    renderDocumentToContext(ctx, doc, {
      pageId,
      width: 220,
      height: 120,
      camera: { panX: 0, panY: 0, zoom: 1 },
      spatialIndex: sp,
    });

    // Inside mask [0..50]: red visible
    const insideMask = getCanvasPixel(canvas, 25, 50);
    expect(insideMask[0]).toBeGreaterThan(220);
    expect(insideMask[2]).toBeLessThan(30);

    // Outside mask [50..100]: masked out -> white page background
    const outsideMask = getCanvasPixel(canvas, 75, 50);
    expect(outsideMask[0]).toBeGreaterThan(240);
    expect(outsideMask[1]).toBeGreaterThan(240);
    expect(outsideMask[2]).toBeGreaterThan(240);

    // Unmasked sibling [120..180]: NOT swallowed by mask_node -> blue visible!
    const unmaskedPx = getCanvasPixel(canvas, 150, 50);
    expect(unmaskedPx[2]).toBeGreaterThan(220);
    expect(unmaskedPx[0]).toBeLessThan(30);
  });
});
