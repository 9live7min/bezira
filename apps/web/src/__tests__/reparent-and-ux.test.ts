import { describe, expect, it } from 'vitest';
import {
  createBaseNodeFields,
  createEmptyDocument,
  createNodeId,
  DocumentStore,
  type FrameNode,
  type GroupNode,
  type Matrix2D,
  type NodeId,
  type ShapeNode,
} from '@vector/core-doc';
import {
  composeMatrix,
  getNodeWorldMatrix,
  hitTestDocument,
  queryMarqueeNodes,
  SpatialIndex,
} from '@vector/geometry';
import {
  canReparentNode,
  computeReparentedLocalTransform,
  convertWorldTransformToParentLocal,
  filterCanvasMarqueeHits,
  findEnclosingArtboardId,
  hitTestArtboardTitleLabel,
  pruneDescendantNodeIds,
  resolveCanvasHitTarget,
} from '../store/reparent-helpers.js';

function expectMatrixClose(actual: Matrix2D, expected: Matrix2D, eps = 1e-4) {
  for (let i = 0; i < 6; i += 1) {
    expect(Math.abs(actual[i]! - expected[i]!)).toBeLessThan(eps);
  }
}

function makeFrame(
  parentId: NodeId,
  name: string,
  x: number,
  y: number,
  width: number,
  height: number,
  opts?: {
    isArtboard?: boolean;
    visible?: boolean;
    locked?: boolean;
    clipContent?: boolean;
    transform?: Matrix2D;
  }
): FrameNode {
  return {
    ...createBaseNodeFields('FRAME', {
      id: createNodeId(),
      name,
      parentId,
      transform: opts?.transform ?? [1, 0, 0, 1, x, y],
      size: { width, height },
      visible: opts?.visible ?? true,
      locked: opts?.locked ?? false,
    }),
    clipContent: opts?.clipContent ?? true,
    layoutGrids: [],
    isArtboard: opts?.isArtboard ?? true,
  };
}

function makeRect(
  parentId: NodeId,
  name: string,
  x: number,
  y: number,
  width: number,
  height: number,
  transform?: Matrix2D
): ShapeNode {
  return {
    ...createBaseNodeFields('SHAPE', {
      id: createNodeId(),
      name,
      parentId,
      transform: transform ?? [1, 0, 0, 1, x, y],
      size: { width, height },
    }),
    shapeKind: 'RECTANGLE',
  };
}

describe('Reparenting Helpers & Atomic DocumentStore Reparenting', () => {
  it('converts world transforms to local coordinates across PAGE and rotated/scaled parents', () => {
    const doc = createEmptyDocument('Transform Test');
    const pageId = doc.activePageId;
    const store = new DocumentStore(doc);

    const parentTransform = composeMatrix({
      tx: 200,
      ty: 120,
      rotation: Math.PI / 6,
      scaleX: 1.5,
      scaleY: 0.8,
      skewX: 0,
    });
    const frame = makeFrame(pageId, 'Transformed Artboard', 0, 0, 500, 400, {
      transform: parentTransform,
    });
    const rect = makeRect(pageId, 'Child Rect', 260, 180, 80, 40);

    store.dispatch({
      txId: 'tx_setup',
      actor: 'human',
      label: 'Setup Transform Test',
      ops: [
        { op: 'create_node', parentId: pageId, node: frame },
        { op: 'create_node', parentId: pageId, node: rect },
      ],
    });

    const state = store.getState();
    const pageLocal = convertWorldTransformToParentLocal(
      state,
      pageId,
      [1, 0, 0, 1, 260, 180]
    );
    expectMatrixClose(pageLocal, [1, 0, 0, 1, 260, 180]);

    const reparentedLocal = computeReparentedLocalTransform(
      state,
      rect.id,
      frame.id
    );
    const reconstructedWorld = (() => {
      const pWorld = getNodeWorldMatrix(state, frame.id);
      const [a1, b1, c1, d1, e1, f1] = pWorld;
      const [a2, b2, c2, d2, e2, f2] = reparentedLocal;
      return [
        a1 * a2 + c1 * b2,
        b1 * a2 + d1 * b2,
        a1 * c2 + c1 * d2,
        b1 * c2 + d1 * d2,
        a1 * e2 + c1 * f2 + e1,
        b1 * e2 + d1 * f2 + f1,
      ] as Matrix2D;
    })();
    expectMatrixClose(reconstructedWorld, getNodeWorldMatrix(state, rect.id));
  });

  it('guards canReparentNode against leaves, self-drops, DOCUMENT/PAGE moves, and descendant cycles', () => {
    const doc = createEmptyDocument('Guard Test');
    const pageId = doc.activePageId;
    const store = new DocumentStore(doc);

    const outer = makeFrame(pageId, 'Outer', 0, 0, 600, 600);
    const innerGroup: GroupNode = {
      ...createBaseNodeFields('GROUP', {
        id: createNodeId(),
        name: 'Inner Group',
        parentId: outer.id,
        transform: [1, 0, 0, 1, 20, 20],
        size: { width: 200, height: 200 },
      }),
    };
    const leaf = makeRect(innerGroup.id, 'Leaf', 10, 10, 50, 50);
    const siblingFrame = makeFrame(pageId, 'Sibling', 700, 0, 300, 300);

    store.dispatch({
      txId: 'tx_guards',
      actor: 'human',
      label: 'Setup Guard Test',
      ops: [
        { op: 'create_node', parentId: pageId, node: outer },
        { op: 'create_node', parentId: outer.id, node: innerGroup },
        { op: 'create_node', parentId: innerGroup.id, node: leaf },
        { op: 'create_node', parentId: pageId, node: siblingFrame },
      ],
    });

    const state = store.getState();

    // Valid containers
    expect(canReparentNode(state, leaf.id, pageId)).toBe(true);
    expect(canReparentNode(state, leaf.id, outer.id)).toBe(true);
    expect(canReparentNode(state, leaf.id, siblingFrame.id)).toBe(true);
    expect(canReparentNode(state, innerGroup.id, siblingFrame.id)).toBe(true);

    // Invalid self-drop & descendant cycles
    expect(canReparentNode(state, outer.id, outer.id)).toBe(false);
    expect(canReparentNode(state, outer.id, innerGroup.id)).toBe(false);
    expect(canReparentNode(state, innerGroup.id, leaf.id)).toBe(false);

    // Invalid targets (leaf) & invalid dragged nodes (PAGE / DOCUMENT / missing)
    expect(canReparentNode(state, siblingFrame.id, leaf.id)).toBe(false);
    expect(canReparentNode(state, pageId, outer.id)).toBe(false);
    expect(canReparentNode(state, state.id, outer.id)).toBe(false);
    expect(canReparentNode(state, 'nonexistent', outer.id)).toBe(false);
  });

  it('finds innermost enclosing artboard respecting Z-order, nested artboards, visibility/lock, and exclusion set', () => {
    const doc = createEmptyDocument('Enclosing Artboard Test');
    const pageId = doc.activePageId;
    const store = new DocumentStore(doc);

    const baseArtboard = makeFrame(pageId, 'Base Artboard', 0, 0, 600, 600);
    const nestedArtboard = makeFrame(
      baseArtboard.id,
      'Nested Frame',
      50,
      50,
      200,
      200,
      { isArtboard: false }
    );
    const topArtboard = makeFrame(pageId, 'Top Artboard', 400, 0, 400, 400);
    const hiddenArtboard = makeFrame(pageId, 'Hidden Artboard', 400, 0, 400, 400, {
      visible: false,
    });
    const lockedArtboard = makeFrame(pageId, 'Locked Artboard', 400, 0, 400, 400, {
      locked: true,
    });

    store.dispatch({
      txId: 'tx_enclosing',
      actor: 'human',
      label: 'Setup Enclosing Artboards',
      ops: [
        { op: 'create_node', parentId: pageId, node: baseArtboard },
        { op: 'create_node', parentId: baseArtboard.id, node: nestedArtboard },
        { op: 'create_node', parentId: pageId, node: topArtboard },
        { op: 'create_node', parentId: pageId, node: hiddenArtboard },
        { op: 'create_node', parentId: pageId, node: lockedArtboard },
      ],
    });

    const state = store.getState();

    // Inside nested frame inside Base Artboard -> returns nestedArtboard
    expect(
      findEnclosingArtboardId(state, pageId, {
        x: 80,
        y: 80,
        width: 40,
        height: 40,
      })
    ).toBe(nestedArtboard.id);

    // Excluding nestedArtboard falls back to baseArtboard
    expect(
      findEnclosingArtboardId(
        state,
        pageId,
        { x: 80, y: 80, width: 40, height: 40 },
        new Set([nestedArtboard.id])
      )
    ).toBe(baseArtboard.id);

    // Overlapping region (x=450, y=100): topArtboard is above baseArtboard; hidden & locked are skipped
    expect(
      findEnclosingArtboardId(state, pageId, { x: 450, y: 100 })
    ).toBe(topArtboard.id);

    // Outside all artboards -> null
    expect(
      findEnclosingArtboardId(state, pageId, { x: 1200, y: 1200 })
    ).toBeNull();
  });

  it('performs atomic reparenting via DocumentStore preserving exact getNodeWorldMatrix invariant and undo/redo', () => {
    const doc = createEmptyDocument('Atomic Reparent Test');
    const pageId = doc.activePageId;
    const store = new DocumentStore(doc);

    const artboardA = makeFrame(pageId, 'Artboard A', 100, 80, 500, 400, {
      transform: composeMatrix({
        tx: 100,
        ty: 80,
        rotation: Math.PI / 8,
        scaleX: 1,
        scaleY: 1,
        skewX: 0,
      }),
    });
    const artboardB = makeFrame(pageId, 'Artboard B', 700, 120, 500, 400, {
      transform: composeMatrix({
        tx: 700,
        ty: 120,
        rotation: -Math.PI / 10,
        scaleX: 1.25,
        scaleY: 1.25,
        skewX: 0,
      }),
    });
    const badge = makeRect(artboardA.id, 'Badge', 140, 90, 96, 44);

    store.dispatch({
      txId: 'tx_init',
      actor: 'human',
      label: 'Setup Atomic Reparent Test',
      ops: [
        { op: 'create_node', parentId: pageId, node: artboardA },
        { op: 'create_node', parentId: pageId, node: artboardB },
        { op: 'create_node', parentId: artboardA.id, node: badge },
      ],
    });

    const worldBefore = getNodeWorldMatrix(store.getState(), badge.id);
    const localInB = computeReparentedLocalTransform(
      store.getState(),
      badge.id,
      artboardB.id
    );

    const reparentRes = store.dispatch({
      txId: 'tx_reparent_to_b',
      actor: 'human',
      ops: [
        {
          op: 'update_node',
          nodeId: badge.id,
          patch: { transform: localInB },
        },
        {
          op: 'move_node',
          nodeId: badge.id,
          newParentId: artboardB.id,
          index: 0,
        },
      ],
      label: 'Reparent Badge to B',
    });
    expect(reparentRes.ok).toBe(true);

    const afterState = store.getState();
    expect(afterState.nodes[badge.id]?.parentId).toBe(artboardB.id);
    expect(afterState.nodes[artboardA.id]?.childIds).not.toContain(badge.id);
    expect(afterState.nodes[artboardB.id]?.childIds).toContain(badge.id);
    expectMatrixClose(getNodeWorldMatrix(afterState, badge.id), worldBefore);

    // Unparent back to PAGE atomically
    const localInPage = computeReparentedLocalTransform(
      afterState,
      badge.id,
      pageId
    );
    const toPageRes = store.dispatch({
      txId: 'tx_reparent_to_page',
      actor: 'human',
      ops: [
        {
          op: 'update_node',
          nodeId: badge.id,
          patch: { transform: localInPage },
        },
        {
          op: 'move_node',
          nodeId: badge.id,
          newParentId: pageId,
          index: 2,
        },
      ],
      label: 'Reparent Badge to Page',
    });
    expect(toPageRes.ok).toBe(true);
    expect(store.getState().nodes[badge.id]?.parentId).toBe(pageId);
    expectMatrixClose(getNodeWorldMatrix(store.getState(), badge.id), worldBefore);

    // Undo restores parent to Artboard B, then Artboard A, preserving world matrix
    expect(store.undo().ok).toBe(true);
    expect(store.getState().nodes[badge.id]?.parentId).toBe(artboardB.id);
    expectMatrixClose(getNodeWorldMatrix(store.getState(), badge.id), worldBefore);

    expect(store.undo().ok).toBe(true);
    expect(store.getState().nodes[badge.id]?.parentId).toBe(artboardA.id);
    expectMatrixClose(getNodeWorldMatrix(store.getState(), badge.id), worldBefore);

    expect(store.redo().ok).toBe(true);
    expect(store.getState().nodes[badge.id]?.parentId).toBe(artboardB.id);
    expectMatrixClose(getNodeWorldMatrix(store.getState(), badge.id), worldBefore);
  });

  it('resolves canvas clicks inside an artboard directly to child layers instead of hijacking back to the artboard', () => {
    const doc = createEmptyDocument('Canvas Hit Resolution Test');
    const pageId = doc.activePageId;
    const store = new DocumentStore(doc);

    const artboard = makeFrame(pageId, '宣发海报 (1920×1080)', 100, 100, 600, 400);
    const childRect = makeRect(artboard.id, 'Child Rect', 40, 40, 120, 80);
    const cardGroup: GroupNode = {
      ...createBaseNodeFields('GROUP', {
        id: createNodeId(),
        name: 'Card Group',
        parentId: artboard.id,
        transform: [1, 0, 0, 1, 240, 40],
        size: { width: 220, height: 140 },
      }),
    };
    const cardBg = makeRect(cardGroup.id, 'Card Bg', 0, 0, 220, 140);
    const cardLabel = makeRect(cardGroup.id, 'Card Label', 20, 20, 120, 30);
    const cardBadge = makeRect(cardGroup.id, 'Card Badge', 20, 70, 80, 30);

    store.dispatch({
      txId: 'tx_hit_setup',
      actor: 'human',
      label: 'Setup Canvas Hit Resolution',
      ops: [
        { op: 'create_node', parentId: pageId, node: artboard },
        { op: 'create_node', parentId: artboard.id, node: childRect },
        { op: 'create_node', parentId: artboard.id, node: cardGroup },
        { op: 'create_node', parentId: cardGroup.id, node: cardBg },
        { op: 'create_node', parentId: cardGroup.id, node: cardLabel },
        { op: 'create_node', parentId: cardGroup.id, node: cardBadge },
      ],
    });

    const state = store.getState();
    const spatialIndex = new SpatialIndex();
    spatialIndex.rebuild(state, pageId);

    // 1. Clicking direct child inside artboard (with nothing selected, or even with artboard selected!)
    //    must target the child rect directly so it can be dragged immediately.
    const hitsOnChild = hitTestDocument(state, pageId, { x: 180, y: 170 }, {
      deep: true,
      tolerance: 4,
      spatialIndex,
    });
    expect(resolveCanvasHitTarget(state, pageId, hitsOnChild, [])).toBe(childRect.id);
    expect(
      resolveCanvasHitTarget(state, pageId, hitsOnChild, [artboard.id])
    ).toBe(childRect.id);
    expect(
      resolveCanvasHitTarget(state, pageId, hitsOnChild, [childRect.id])
    ).toBe(childRect.id);

    // 2. Clicking empty artboard background targets the artboard itself.
    const hitsOnEmptyBoard = hitTestDocument(state, pageId, { x: 650, y: 460 }, {
      deep: true,
      tolerance: 4,
      spatialIndex,
    });
    expect(resolveCanvasHitTarget(state, pageId, hitsOnEmptyBoard, [])).toBe(
      artboard.id
    );

    // 3. Clicking the artboard title label above the artboard selects the artboard itself.
    expect(
      hitTestArtboardTitleLabel(state, pageId, { x: 140, y: 88 }, 1)
    ).toBe(artboard.id);
    expect(
      hitTestArtboardTitleLabel(state, pageId, { x: 140, y: 150 }, 1)
    ).toBeNull();

    // 4. Fresh click on nested leaf inside Card Group inside Artboard targets Card Group first.
    const hitsOnCardLabel = hitTestDocument(state, pageId, { x: 380, y: 170 }, {
      deep: true,
      tolerance: 4,
      spatialIndex,
    });
    expect(resolveCanvasHitTarget(state, pageId, hitsOnCardLabel, [])).toBe(
      cardGroup.id
    );

    // 5. If user already selected Card Label (e.g. via Layer Tree or double-click),
    //    clicking on it preserves Card Label for immediate dragging!
    expect(
      resolveCanvasHitTarget(state, pageId, hitsOnCardLabel, [cardLabel.id])
    ).toBe(cardLabel.id);

    // 6. Sibling continuity: while Card Label inside Card Group is selected,
    //    single-clicking Card Badge inside the same Card Group selects Card Badge directly.
    const hitsOnCardBadge = hitTestDocument(state, pageId, { x: 380, y: 220 }, {
      deep: true,
      tolerance: 4,
      spatialIndex,
    });
    expect(
      resolveCanvasHitTarget(state, pageId, hitsOnCardBadge, [cardLabel.id])
    ).toBe(cardBadge.id);

    // 7. Ctrl/Cmd+Click deepSelect targets deepest leaf directly from scratch.
    expect(
      resolveCanvasHitTarget(state, pageId, hitsOnCardLabel, [], {
        deepSelect: true,
      })
    ).toBe(cardLabel.id);

    // 8. Marquee inside Artboard selects matched child layers, NOT the parent Artboard,
    //    and prunes descendant duplicates so dragging never moves children at 2x speed.
    const marqueeInside = { x: 130, y: 130, width: 350, height: 180 };
    const rawMarquee = queryMarqueeNodes(state, pageId, marqueeInside, 'INTERSECT');
    const filteredMarquee = filterCanvasMarqueeHits(
      state,
      pageId,
      marqueeInside,
      rawMarquee
    );
    expect(filteredMarquee).toEqual([childRect.id, cardGroup.id]);
    expect(filteredMarquee).not.toContain(artboard.id);

    // Marquee enclosing the entire Artboard selects the Artboard as a single unit (no double-move descendants).
    const marqueeWhole = { x: 50, y: 50, width: 700, height: 500 };
    const rawWhole = queryMarqueeNodes(state, pageId, marqueeWhole, 'INTERSECT');
    expect(
      filterCanvasMarqueeHits(state, pageId, marqueeWhole, rawWhole)
    ).toEqual([artboard.id]);

    expect(
      pruneDescendantNodeIds(state, [artboard.id, childRect.id, cardGroup.id, cardLabel.id])
    ).toEqual([artboard.id]);
  });
});
