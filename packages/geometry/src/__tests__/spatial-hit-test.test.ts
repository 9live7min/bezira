import { describe, expect, it } from 'vitest';
import {
  createBaseNodeFields,
  DocumentStore,
  type BooleanOpNode,
  type FrameNode,
  type GroupNode,
  type ShapeNode,
  type Stroke,
  type VectorPathNode,
} from '@vector/core-doc';
import {
  composeMatrix,
  hitTestDocument,
  SpatialIndex,
  svgPathToVectorNetwork,
} from '../index.js';

function makeStroke(
  weight: number,
  align: Stroke['align'] = 'CENTER'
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

function makeShape(
  id: string,
  parentId: string,
  x: number,
  y: number,
  width: number,
  height: number,
  extra: Partial<ShapeNode> = {}
): ShapeNode {
  return {
    ...createBaseNodeFields('SHAPE', {
      id,
      parentId,
      name: id,
      transform: extra.transform ?? [1, 0, 0, 1, x, y],
      size: { width, height },
      ...extra,
    }),
    shapeKind: extra.shapeKind ?? 'RECTANGLE',
    ...(extra.cornerRadii ? { cornerRadii: extra.cornerRadii } : {}),
    ...(extra.pointCount !== undefined ? { pointCount: extra.pointCount } : {}),
    ...(extra.innerRadius !== undefined
      ? { innerRadius: extra.innerRadius }
      : {}),
    ...(extra.arcData ? { arcData: extra.arcData } : {}),
    ...(extra.arrowStart ? { arrowStart: extra.arrowStart } : {}),
    ...(extra.arrowEnd ? { arrowEnd: extra.arrowEnd } : {}),
  };
}

function makeFrame(
  id: string,
  parentId: string,
  x: number,
  y: number,
  width: number,
  height: number,
  options: {
    clipContent?: boolean;
    visible?: boolean;
    locked?: boolean;
  } = {}
): FrameNode {
  return {
    ...createBaseNodeFields('FRAME', {
      id,
      parentId,
      name: id,
      transform: [1, 0, 0, 1, x, y],
      size: { width, height },
      visible: options.visible ?? true,
      locked: options.locked ?? false,
    }),
    clipContent: options.clipContent ?? false,
    layoutGrids: [],
    isArtboard: false,
  };
}

describe('SpatialIndex-accelerated hitTestDocument', () => {
  it('matches unindexed hitTestDocument identically across shapes, strokes, rotations, nested groups, clipping frames, locked/hidden ancestors, and deep true/false', () => {
    const store = new DocumentStore();
    const pageId = store.getState().activePageId;

    // 1. Plain rect + overlapping ellipse
    const rect1 = makeShape('rect_1', pageId, 20, 20, 80, 60);
    const ellipse1 = makeShape('ellipse_1', pageId, 60, 30, 80, 80, {
      shapeKind: 'ELLIPSE',
    });

    // 2. Rotated & scaled rectangle with OUTSIDE stroke
    const rotatedRect = makeShape('rot_rect', pageId, 0, 0, 40, 20, {
      transform: composeMatrix({
        tx: 220,
        ty: 50,
        rotation: Math.PI / 4,
        scaleX: 2,
        scaleY: 2,
      }),
      strokes: [makeStroke(10, 'OUTSIDE')],
    });

    // 3. Stroked horizontal LINE (height=0) and stroked ARROW (arrowhead extends outside 0..height)
    const strokedLine = makeShape('stroked_line', pageId, 20, 170, 120, 0, {
      shapeKind: 'LINE',
      strokes: [makeStroke(12, 'CENTER')],
    });
    const strokedArrow = makeShape('stroked_arrow', pageId, 180, 170, 100, 0, {
      shapeKind: 'ARROW',
      arrowEnd: 'ARROW',
      strokes: [makeStroke(8, 'CENTER')],
    });

    // 4. Stroked open VectorPath (curved Bezier)
    const strokedPath: VectorPathNode = {
      ...createBaseNodeFields('VECTOR_PATH', {
        id: 'stroked_path',
        parentId: pageId,
        transform: [1, 0, 0, 1, 320, 150],
        strokes: [makeStroke(14, 'CENTER')],
      }),
      network: svgPathToVectorNetwork('M 0 20 C 30 -10 70 50 100 20'),
      fillRule: 'nonzero',
    };

    // 5. Nested groups + unclipped frame inside group + empty group
    const emptyGroup: GroupNode = {
      ...createBaseNodeFields('GROUP', {
        id: 'empty_group',
        parentId: pageId,
        transform: [1, 0, 0, 1, 20, 20],
        size: { width: 100, height: 100 },
      }),
    };
    const outerGroup: GroupNode = {
      ...createBaseNodeFields('GROUP', {
        id: 'outer_grp',
        parentId: pageId,
      }),
    };
    const innerGroup: GroupNode = {
      ...createBaseNodeFields('GROUP', {
        id: 'inner_grp',
        parentId: 'outer_grp',
      }),
    };
    const innerLeaf1 = makeShape('inner_leaf_1', 'inner_grp', 40, 240, 50, 50);
    const innerLeaf2 = makeShape('inner_leaf_2', 'inner_grp', 60, 260, 50, 50);
    const unclippedInGroup = makeFrame(
      'unclipped_in_grp',
      'outer_grp',
      130,
      240,
      40,
      40,
      { clipContent: false }
    );
    const overflowInGroup = makeShape(
      'overflow_in_grp',
      'unclipped_in_grp',
      50,
      0,
      40,
      40
    );

    // 6. BOOLEAN_OP container with overlapping children
    const boolOp: BooleanOpNode = {
      ...createBaseNodeFields('BOOLEAN_OP', {
        id: 'bool_op',
        parentId: pageId,
      }),
      booleanOperation: 'UNION',
    };
    const boolChild = makeShape('bool_child', 'bool_op', 260, 240, 60, 60);

    // 7. Clipping frame (hit inside & outside clip) + unclipped frame at top level
    const clipFrame = makeFrame('clip_frame', pageId, 360, 240, 80, 80, {
      clipContent: true,
    });
    const insideClip = makeShape('inside_clip', 'clip_frame', 10, 10, 40, 40);
    const outsideClip = makeShape('outside_clip', 'clip_frame', 95, 10, 40, 40);
    const clipChildGroup: GroupNode = {
      ...createBaseNodeFields('GROUP', {
        id: 'clip_child_grp',
        parentId: 'clip_frame',
      }),
    };
    const clipGrpOverflow = makeShape(
      'clip_grp_overflow',
      'clip_child_grp',
      70,
      50,
      50,
      20
    );

    const topUnclipped = makeFrame('top_unclipped', pageId, 20, 360, 40, 40, {
      clipContent: false,
    });
    const topUnclippedOverflow = makeShape(
      'top_unclipped_overflow',
      'top_unclipped',
      60,
      0,
      40,
      40
    );

    // 8. Locked & hidden ancestors containing visible/unlocked children
    const lockedFrame = makeFrame('locked_frame', pageId, 200, 360, 80, 80, {
      locked: true,
    });
    const underLocked = makeShape('under_locked', 'locked_frame', 10, 10, 40, 40);
    const hiddenFrame = makeFrame('hidden_frame', pageId, 300, 360, 80, 80, {
      visible: false,
    });
    const underHidden = makeShape('under_hidden', 'hidden_frame', 10, 10, 40, 40);

    store.dispatch({
      txId: 'tx_spatial_equiv',
      actor: 'human',
      label: 'build comprehensive hit-test scene',
      ops: [
        { op: 'create_node', parentId: pageId, node: rect1 },
        { op: 'create_node', parentId: pageId, node: ellipse1 },
        { op: 'create_node', parentId: pageId, node: rotatedRect },
        { op: 'create_node', parentId: pageId, node: strokedLine },
        { op: 'create_node', parentId: pageId, node: strokedArrow },
        { op: 'create_node', parentId: pageId, node: strokedPath },
        { op: 'create_node', parentId: pageId, node: emptyGroup },
        { op: 'create_node', parentId: pageId, node: outerGroup },
        { op: 'create_node', parentId: 'outer_grp', node: innerGroup },
        { op: 'create_node', parentId: 'inner_grp', node: innerLeaf1 },
        { op: 'create_node', parentId: 'inner_grp', node: innerLeaf2 },
        { op: 'create_node', parentId: 'outer_grp', node: unclippedInGroup },
        {
          op: 'create_node',
          parentId: 'unclipped_in_grp',
          node: overflowInGroup,
        },
        { op: 'create_node', parentId: pageId, node: boolOp },
        { op: 'create_node', parentId: 'bool_op', node: boolChild },
        { op: 'create_node', parentId: pageId, node: clipFrame },
        { op: 'create_node', parentId: 'clip_frame', node: insideClip },
        { op: 'create_node', parentId: 'clip_frame', node: outsideClip },
        { op: 'create_node', parentId: 'clip_frame', node: clipChildGroup },
        {
          op: 'create_node',
          parentId: 'clip_child_grp',
          node: clipGrpOverflow,
        },
        { op: 'create_node', parentId: pageId, node: topUnclipped },
        {
          op: 'create_node',
          parentId: 'top_unclipped',
          node: topUnclippedOverflow,
        },
        { op: 'create_node', parentId: pageId, node: lockedFrame },
        { op: 'create_node', parentId: 'locked_frame', node: underLocked },
        { op: 'create_node', parentId: pageId, node: hiddenFrame },
        { op: 'create_node', parentId: 'hidden_frame', node: underHidden },
      ],
    });

    const doc = store.getState();
    const spatialIndex = new SpatialIndex();
    spatialIndex.rebuild(doc, pageId);

    const probePoints = [
      { x: 30, y: 30 }, // rect_1 only (empty_group must not hit)
      { x: 80, y: 55 }, // rect_1 + ellipse_1 overlap
      { x: 63, y: 33 }, // outside ellipse corner, inside rect_1
      { x: 130, y: 95 }, // ellipse_1 only
      { x: 245, y: 85 }, // rotated scaled rect interior
      { x: 220, y: 36 }, // rotated scaled rect OUTSIDE stroke edge!
      { x: 80, y: 174 }, // stroked_line off-centerline within stroke half-width (6px)
      { x: 80, y: 178 }, // just outside stroked_line without tol, inside with tol=4
      { x: 274, y: 165 }, // stroked_arrow upper arrowhead wing
      { x: 274, y: 175 }, // stroked_arrow lower arrowhead wing
      { x: 370, y: 170 }, // stroked_path center
      { x: 345, y: 162 }, // stroked_path upper curve stroke
      { x: 75, y: 275 }, // outer_grp -> inner_grp -> inner_leaf_1 + inner_leaf_2
      { x: 195, y: 255 }, // overflow_in_grp outside unclipped_in_grp inside outer_grp
      { x: 290, y: 270 }, // bool_op -> bool_child
      { x: 385, y: 265 }, // inside clip_frame & inside_clip
      { x: 465, y: 265 }, // outside_clip (clipped away by clip_frame!)
      { x: 435, y: 300 }, // clip_grp_overflow inside clip_frame
      { x: 455, y: 300 }, // clip_grp_overflow outside clip_frame (clipped!)
      { x: 95, y: 375 }, // top_unclipped_overflow (deep=true hits child; deep=false hits nothing)
      { x: 225, y: 385 }, // inside locked_frame -> under_locked (must be empty)
      { x: 325, y: 385 }, // inside hidden_frame -> under_hidden (must be empty)
      { x: 999, y: 999 }, // empty space
    ];

    for (const pt of probePoints) {
      for (const deep of [true, false]) {
        for (const tolerance of [0, 4]) {
          const expected = hitTestDocument(doc, pageId, pt, {
            deep,
            tolerance,
          });
          const actual = hitTestDocument(doc, pageId, pt, {
            deep,
            tolerance,
            spatialIndex,
          });
          expect(
            actual,
            `Mismatch at (${pt.x},${pt.y}) deep=${deep} tol=${tolerance}`
          ).toEqual(expected);
        }
      }
    }

    // Spot-check key semantic assertions
    expect(
      hitTestDocument(doc, pageId, { x: 80, y: 174 }, { spatialIndex })
    ).toEqual(['stroked_line']);
    expect(
      hitTestDocument(doc, pageId, { x: 274, y: 165 }, { spatialIndex })
    ).toEqual(['stroked_arrow']);
    expect(
      hitTestDocument(doc, pageId, { x: 75, y: 275 }, { deep: true, spatialIndex })
    ).toEqual(['outer_grp', 'inner_grp', 'inner_leaf_1', 'inner_leaf_2']);
    expect(
      hitTestDocument(doc, pageId, { x: 75, y: 275 }, { deep: false, spatialIndex })
    ).toEqual(['outer_grp']);
    expect(
      hitTestDocument(doc, pageId, { x: 195, y: 255 }, { deep: true, spatialIndex })
    ).toEqual(['outer_grp', 'overflow_in_grp']);
    expect(
      hitTestDocument(doc, pageId, { x: 195, y: 255 }, { deep: false, spatialIndex })
    ).toEqual(['outer_grp']);
    expect(
      hitTestDocument(doc, pageId, { x: 465, y: 265 }, { spatialIndex })
    ).toEqual([]);
    expect(
      hitTestDocument(doc, pageId, { x: 95, y: 375 }, { deep: true, spatialIndex })
    ).toEqual(['top_unclipped_overflow']);
    expect(
      hitTestDocument(doc, pageId, { x: 95, y: 375 }, { deep: false, spatialIndex })
    ).toEqual([]);
    expect(
      hitTestDocument(doc, pageId, { x: 225, y: 385 }, { spatialIndex })
    ).toEqual([]);
    expect(
      hitTestDocument(doc, pageId, { x: 325, y: 385 }, { spatialIndex })
    ).toEqual([]);

    // Also verify SpatialIndex.upsertNode preserves stroke padding after moving stroked_line
    store.dispatch({
      txId: 'tx_move_line',
      actor: 'human',
      label: 'move stroked line',
      ops: [
        {
          op: 'update_node',
          nodeId: 'stroked_line',
          patch: { transform: [1, 0, 0, 1, 500, 500] },
        },
      ],
    });
    const movedDoc = store.getState();
    spatialIndex.upsertNode(movedDoc, 'stroked_line');
    expect(
      hitTestDocument(movedDoc, pageId, { x: 560, y: 505 }, { spatialIndex })
    ).toEqual(['stroked_line']);
    expect(
      hitTestDocument(movedDoc, pageId, { x: 80, y: 174 }, { spatialIndex })
    ).toEqual([]);
  });

  it('handles 2,000 nodes with exact equivalence and < 2ms average query latency', () => {
    const store = new DocumentStore();
    const pageId = store.getState().activePageId;

    const ops = [];
    for (let i = 0; i < 2000; i += 1) {
      const col = i % 50;
      const row = Math.floor(i / 50);
      ops.push({
        op: 'create_node' as const,
        parentId: pageId,
        node: makeShape(
          `s2k_${i}`,
          pageId,
          col * 100,
          row * 100,
          70,
          70,
          {
            shapeKind: i % 3 === 0 ? 'ELLIPSE' : 'RECTANGLE',
            strokes: i % 5 === 0 ? [makeStroke(4, 'OUTSIDE')] : [],
          }
        ),
      });
    }
    store.dispatch({
      txId: 'tx_2k',
      actor: 'system',
      label: 'bulk 2000 shapes',
      ops,
    });

    const doc = store.getState();
    const spatialIndex = new SpatialIndex();
    spatialIndex.rebuild(doc, pageId);
    expect(spatialIndex.size).toBe(2000);

    const samplePoints = [];
    for (let k = 0; k < 50; k += 1) {
      const idx = (k * 39) % 2000;
      const col = idx % 50;
      const row = Math.floor(idx / 50);
      samplePoints.push({ x: col * 100 + 35, y: row * 100 + 35 });
    }

    // Verify exact equivalence first
    for (const pt of samplePoints) {
      expect(
        hitTestDocument(doc, pageId, pt, { deep: true, spatialIndex })
      ).toEqual(hitTestDocument(doc, pageId, pt, { deep: true }));
      expect(
        hitTestDocument(doc, pageId, pt, { deep: false, spatialIndex })
      ).toEqual(hitTestDocument(doc, pageId, pt, { deep: false }));
    }

    // Measure average indexed query latency across 50 queries
    const nowMs = (): number => {
      const perf = (globalThis as { performance?: { now(): number } })
        .performance;
      return perf ? perf.now() : Date.now();
    };
    const t0 = nowMs();
    for (const pt of samplePoints) {
      const hits = hitTestDocument(doc, pageId, pt, {
        deep: true,
        spatialIndex,
      });
      expect(hits.length).toBe(1);
    }
    const avgMs = (nowMs() - t0) / samplePoints.length;
    expect(avgMs).toBeLessThan(2);
  });
});
