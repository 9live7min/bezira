import { describe, expect, it } from 'vitest';
import {
  createBaseNodeFields,
  DocumentStore,
  type ArtboardRefNode,
  type FrameNode,
  type Stroke,
} from '@vector/core-doc';
import {
  composeMatrix,
  computeNodeLocalBounds,
  computeNodePaddedLocalBounds,
  computeNodeWorldBounds,
  hitTestDocument,
  SpatialIndex,
} from '../index.js';

function makeStroke(
  weight: number,
  align: Stroke['align'] = 'OUTSIDE'
): Stroke {
  return {
    id: `stroke_${weight}_${align}`,
    visible: true,
    weight,
    align,
    cap: 'ROUND',
    join: 'ROUND',
    miterLimit: 4,
    dashPattern: [],
    dashOffset: 0,
    paints: [
      {
        id: 'sp',
        type: 'SOLID',
        visible: true,
        opacity: 1,
        blendMode: 'NORMAL',
        color: { r: 0, g: 0, b: 0, a: 1 },
      },
    ],
  };
}

function makeArtboard(
  id: string,
  parentId: string,
  x: number,
  y: number,
  width: number,
  height: number
): FrameNode {
  return {
    ...createBaseNodeFields('FRAME', {
      id,
      parentId,
      name: id,
      transform: [1, 0, 0, 1, x, y],
      size: { width, height },
    }),
    clipContent: true,
    layoutGrids: [],
    isArtboard: true,
  };
}

function makeArtboardRef(
  id: string,
  parentId: string,
  sourceNodeId: string,
  x: number,
  y: number,
  width: number,
  height: number,
  extra: Partial<ArtboardRefNode> = {}
): ArtboardRefNode {
  return {
    ...createBaseNodeFields('ARTBOARD_REF', {
      id,
      parentId,
      name: id,
      transform: extra.transform ?? [1, 0, 0, 1, x, y],
      size: { width, height },
      strokes: extra.strokes ?? [],
      visible: extra.visible ?? true,
      locked: extra.locked ?? false,
    }),
    sourceNodeId,
    scaleMode: extra.scaleMode ?? 'CONTAIN',
    clipContent: extra.clipContent ?? true,
    ...(extra.cornerRadii ? { cornerRadii: extra.cornerRadii } : {}),
    ...(extra.modeOverrides ? { modeOverrides: extra.modeOverrides } : {}),
  };
}

describe('@vector/geometry ARTBOARD_REF bounds & hit-testing', () => {
  it('computes local, padded local, and own world bounds without unioning sourceNodeId', () => {
    const store = new DocumentStore();
    const pageId = store.getState().activePageId;

    // Source artboard lives far away at (1000, 2000) with size 800x600
    const sourceAb = makeArtboard('src_ab', pageId, 1000, 2000, 800, 600);
    // ArtboardRef lives at (50, 80) with size 200x100 and OUTSIDE 8px stroke
    const refOutside = makeArtboardRef(
      'ref_outside',
      pageId,
      sourceAb.id,
      50,
      80,
      200,
      100,
      { strokes: [makeStroke(8, 'OUTSIDE')] }
    );
    // Scaled/rotated ArtboardRef
    const refRotated = makeArtboardRef(
      'ref_rotated',
      pageId,
      sourceAb.id,
      0,
      0,
      100,
      50,
      {
        transform: composeMatrix({
          tx: 400,
          ty: 100,
          rotation: Math.PI / 2,
          scaleX: 2,
          scaleY: 2,
        }),
      }
    );

    store.dispatch({
      txId: 'tx_bounds',
      actor: 'human',
      label: 'Add artboard & refs',
      ops: [
        { op: 'create_node', parentId: pageId, node: sourceAb },
        { op: 'create_node', parentId: pageId, node: refOutside },
        { op: 'create_node', parentId: pageId, node: refRotated },
      ],
    });

    const doc = store.getState();

    expect(computeNodeLocalBounds(refOutside)).toEqual({
      x: 0,
      y: 0,
      width: 200,
      height: 100,
    });
    expect(computeNodePaddedLocalBounds(refOutside)).toEqual({
      x: -8,
      y: -8,
      width: 216,
      height: 116,
    });

    // World bounds reflect refOutside's own rect, NOT src_ab at (1000, 2000)
    expect(computeNodeWorldBounds(doc, 'ref_outside')).toEqual({
      x: 50,
      y: 80,
      width: 200,
      height: 100,
    });

    // Rotated 90 deg CW and scaled 2x: (0..100, 0..50) -> (-100..0, 0..200) + (400, 100)
    const rotBounds = computeNodeWorldBounds(doc, 'ref_rotated');
    expect(rotBounds.x).toBeCloseTo(300, 5);
    expect(rotBounds.y).toBeCloseTo(100, 5);
    expect(rotBounds.width).toBeCloseTo(100, 5);
    expect(rotBounds.height).toBeCloseTo(200, 5);
  });

  it('supports hit-testing with cornerRadii, strokes, tolerance, and SpatialIndex parity', () => {
    const store = new DocumentStore();
    const pageId = store.getState().activePageId;

    const sourceAb = makeArtboard('src_ab', pageId, 1000, 1000, 400, 400);

    // Sharp-corner ref at (20, 20) 100x100 with CENTER 6px stroke (outset = 3)
    const sharpRef = makeArtboardRef('ref_sharp', pageId, sourceAb.id, 20, 20, 100, 100, {
      strokes: [makeStroke(6, 'CENTER')],
    });

    // Rounded-corner ref at (200, 20) 100x100 with cornerRadii [20, 20, 20, 20]
    const roundedRef = makeArtboardRef(
      'ref_rounded',
      pageId,
      sourceAb.id,
      200,
      20,
      100,
      100,
      {
        cornerRadii: [20, 20, 20, 20],
        strokes: [makeStroke(4, 'INSIDE')],
      }
    );

    // Rounded-corner ref inside a clipping frame
    const clipFrame: FrameNode = {
      ...makeArtboard('clip_frame', pageId, 20, 200, 80, 80),
      isArtboard: false,
      clipContent: true,
    };
    const clippedRef = makeArtboardRef(
      'ref_clipped',
      clipFrame.id,
      sourceAb.id,
      40,
      10,
      80,
      60,
      { cornerRadii: [10, 10, 10, 10] }
    );

    store.dispatch({
      txId: 'tx_hit',
      actor: 'human',
      label: 'Create hit-test scene',
      ops: [
        { op: 'create_node', parentId: pageId, node: sourceAb },
        { op: 'create_node', parentId: pageId, node: sharpRef },
        { op: 'create_node', parentId: pageId, node: roundedRef },
        { op: 'create_node', parentId: pageId, node: clipFrame },
        { op: 'create_node', parentId: clipFrame.id, node: clippedRef },
      ],
    });

    const doc = store.getState();
    const spatialIndex = new SpatialIndex();
    spatialIndex.rebuild(doc, pageId);

    // Verify SpatialIndex indexed all ARTBOARD_REF nodes
    expect(spatialIndex.searchRect({ x: 18, y: 18, width: 10, height: 10 })).toContain(
      'ref_sharp'
    );
    expect(spatialIndex.hitPoint({ x: 250, y: 70 })).toContain('ref_rounded');

    // Sharp rect interior & stroke outset
    expect(
      hitTestDocument(doc, pageId, { x: 70, y: 70 }, { spatialIndex })
    ).toEqual(['ref_sharp']);
    // 2px outside sharp edge (within CENTER 6px stroke outset of 3px)
    expect(
      hitTestDocument(doc, pageId, { x: 18, y: 70 }, { spatialIndex })
    ).toEqual(['ref_sharp']);
    // 5px outside sharp edge (outside 3px outset, inside with tolerance=3)
    expect(
      hitTestDocument(doc, pageId, { x: 15, y: 70 }, { tolerance: 0, spatialIndex })
    ).toEqual([]);
    expect(
      hitTestDocument(doc, pageId, { x: 15, y: 70 }, { tolerance: 3, spatialIndex })
    ).toEqual(['ref_sharp']);

    // Rounded rect corner exclusion: (202, 22) is local (2, 2) -> distance to (20,20) is hypot(18,18) = 25.45 > 20
    expect(
      hitTestDocument(doc, pageId, { x: 202, y: 22 }, { spatialIndex })
    ).toEqual([]);
    // With tolerance=6: 25.45 <= 20 + 6 = 26 -> hits!
    expect(
      hitTestDocument(doc, pageId, { x: 202, y: 22 }, { tolerance: 6, spatialIndex })
    ).toEqual(['ref_rounded']);
    // Inside rounded corner: (208, 28) is local (8, 8) -> distance to (20,20) is hypot(12,12) = 16.97 <= 20 -> hits!
    expect(
      hitTestDocument(doc, pageId, { x: 208, y: 28 }, { spatialIndex })
    ).toEqual(['ref_rounded']);
    // Bottom-right rounded corner: (298, 118) is local (98, 98) -> outside radius 20 -> miss!
    expect(
      hitTestDocument(doc, pageId, { x: 298, y: 118 }, { spatialIndex })
    ).toEqual([]);

    // Clipping parent frame clips ref_clipped outside x=100
    expect(
      hitTestDocument(doc, pageId, { x: 80, y: 240 }, { deep: true, spatialIndex })
    ).toEqual(['clip_frame', 'ref_clipped']);
    expect(
      hitTestDocument(doc, pageId, { x: 110, y: 240 }, { deep: true, spatialIndex })
    ).toEqual([]);

    // Equivalence between indexed & unindexed across all probes
    const probes = [
      { x: 70, y: 70 },
      { x: 18, y: 70 },
      { x: 15, y: 70 },
      { x: 202, y: 22 },
      { x: 208, y: 28 },
      { x: 298, y: 118 },
      { x: 80, y: 240 },
      { x: 110, y: 240 },
    ];
    for (const pt of probes) {
      for (const deep of [true, false]) {
        for (const tolerance of [0, 6]) {
          expect(
            hitTestDocument(doc, pageId, pt, { deep, tolerance, spatialIndex })
          ).toEqual(hitTestDocument(doc, pageId, pt, { deep, tolerance }));
        }
      }
    }

    // SpatialIndex upsertNode & removeNode work cleanly on ARTBOARD_REF
    store.dispatch({
      txId: 'tx_move_ref',
      actor: 'human',
      label: 'Move rounded ref',
      ops: [
        {
          op: 'update_node',
          nodeId: 'ref_rounded',
          patch: { transform: [1, 0, 0, 1, 600, 20] },
        },
      ],
    });
    const movedDoc = store.getState();
    spatialIndex.upsertNode(movedDoc, 'ref_rounded');
    expect(
      hitTestDocument(movedDoc, pageId, { x: 250, y: 70 }, { spatialIndex })
    ).toEqual([]);
    expect(
      hitTestDocument(movedDoc, pageId, { x: 650, y: 70 }, { spatialIndex })
    ).toEqual(['ref_rounded']);

    spatialIndex.removeNode('ref_rounded');
    expect(spatialIndex.hitPoint({ x: 650, y: 70 })).not.toContain('ref_rounded');
  });
});
