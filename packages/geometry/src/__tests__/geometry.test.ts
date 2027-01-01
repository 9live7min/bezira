import { describe, expect, it } from 'vitest';
import {
  createBaseNodeFields,
  createEmptyDocument,
  DocumentStore,
  type FrameNode,
  type GroupNode,
  type ShapeNode,
  type VectorPathNode,
} from '@vector/core-doc';
import {
  alignNodes,
  applyMatrixToPoint,
  composeMatrix,
  computeNodeLocalBounds,
  computeNodeWorldBounds,
  computeSnapGuides,
  decomposeMatrix,
  distributeNodes,
  getNodeWorldMatrix,
  getVectorNetworkBounds,
  hitTestDocument,
  identityMatrix,
  initPathKit,
  invertMatrix,
  isPointInVectorNetwork,
  multiplyMatrices,
  pointToVectorNetworkDistance,
  queryMarqueeNodes,
  rotateMatrix,
  scaleMatrix,
  shapeNodeToVectorNetwork,
  skewMatrix,
  SpatialIndex,
  svgPathToVectorNetwork,
  transformRect,
  translateMatrix,
  vectorNetworkToSvgPath,
} from '../index.js';

function makeRect(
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
      transform: [1, 0, 0, 1, x, y],
      size: { width, height },
      ...extra,
    }),
    shapeKind: extra.shapeKind ?? 'RECTANGLE',
    ...(extra.cornerRadii ? { cornerRadii: extra.cornerRadii } : {}),
    ...(extra.pointCount !== undefined ? { pointCount: extra.pointCount } : {}),
    ...(extra.innerRadius !== undefined ? { innerRadius: extra.innerRadius } : {}),
    ...(extra.arcData ? { arcData: extra.arcData } : {}),
  };
}

function makeFrame(
  id: string,
  parentId: string,
  x: number,
  y: number,
  width: number,
  height: number,
  options: { clipContent?: boolean; isArtboard?: boolean } = {}
): FrameNode {
  return {
    ...createBaseNodeFields('FRAME', {
      id,
      parentId,
      name: id,
      transform: [1, 0, 0, 1, x, y],
      size: { width, height },
    }),
    clipContent: options.clipContent ?? false,
    layoutGrids: [],
    isArtboard: options.isArtboard ?? false,
  };
}

describe('@vector/geometry', () => {
  describe('initPathKit', () => {
    it('initializes PathKit singleton in Node and executes boolean ops', async () => {
      const [pk1, pk2] = await Promise.all([initPathKit(), initPathKit()]);
      expect(pk1).toBe(pk2);

      const p1 = pk1.NewPath().rect(0, 0, 100, 100);
      const p2 = pk1.NewPath().rect(50, 50, 100, 100);
      const united = pk1.MakeFromOp(p1, p2, pk1.PathOp.UNION);

      expect(united).not.toBeNull();
      const bounds = united!.getBounds();
      expect(bounds.fLeft).toBeCloseTo(0, 5);
      expect(bounds.fTop).toBeCloseTo(0, 5);
      expect(bounds.fRight).toBeCloseTo(150, 5);
      expect(bounds.fBottom).toBeCloseTo(150, 5);
      expect(united!.toSVGString()).toContain('M');

      p1.delete();
      p2.delete();
      united!.delete();
    });
  });

  describe('matrix operations', () => {
    it('handles basic primitives, multiplication, inversion, and point/rect transforms', () => {
      const id = identityMatrix();
      expect(id).toEqual([1, 0, 0, 1, 0, 0]);

      const t = translateMatrix(10, 20);
      const s = scaleMatrix(2, 3);
      const r = rotateMatrix(Math.PI / 2);
      const sk = skewMatrix(Math.atan(0.5), 0);

      expect(applyMatrixToPoint(t, { x: 5, y: 6 })).toEqual({ x: 15, y: 26 });
      expect(applyMatrixToPoint(s, { x: 5, y: 6 })).toEqual({ x: 10, y: 18 });

      const rPt = applyMatrixToPoint(r, { x: 10, y: 0 });
      expect(rPt.x).toBeCloseTo(0, 6);
      expect(rPt.y).toBeCloseTo(10, 6);

      const skPt = applyMatrixToPoint(sk, { x: 0, y: 10 });
      expect(skPt.x).toBeCloseTo(5, 6);
      expect(skPt.y).toBeCloseTo(10, 6);

      const combined = multiplyMatrices(t, multiplyMatrices(r, s));
      const inv = invertMatrix(combined);
      expect(inv).not.toBeNull();

      const p = { x: 7, y: -3 };
      const transformed = applyMatrixToPoint(combined, p);
      const roundtrip = applyMatrixToPoint(inv!, transformed);
      expect(roundtrip.x).toBeCloseTo(p.x, 8);
      expect(roundtrip.y).toBeCloseTo(p.y, 8);

      expect(invertMatrix([1, 2, 2, 4, 0, 0])).toBeNull();

      const rotatedBox = transformRect(rotateMatrix(Math.PI / 4), {
        x: 0,
        y: 0,
        width: 10,
        height: 10,
      });
      const diag = 10 * Math.SQRT2;
      expect(rotatedBox.width).toBeCloseTo(diag, 6);
      expect(rotatedBox.height).toBeCloseTo(diag, 6);
    });

    it('roundtrips composeMatrix and decomposeMatrix including skew, negative scale, and origin', () => {
      const cases = [
        { tx: 25, ty: -40, rotation: 0.65, scaleX: 1.5, scaleY: 2.25, skewX: 0.35 },
        { tx: 0, ty: 12, rotation: -1.1, scaleX: 2, scaleY: -3, skewX: -0.4 },
        { tx: 100, ty: 200, rotation: Math.PI / 3, scaleX: 1, scaleY: 1, skewX: 0 },
      ];

      for (const c of cases) {
        const m = composeMatrix(c);
        const dec = decomposeMatrix(m);
        expect(dec.tx).toBeCloseTo(c.tx, 6);
        expect(dec.ty).toBeCloseTo(c.ty, 6);
        expect(dec.rotation).toBeCloseTo(c.rotation, 6);
        expect(dec.scaleX).toBeCloseTo(c.scaleX, 6);
        expect(dec.scaleY).toBeCloseTo(c.scaleY, 6);
        expect(dec.skewX).toBeCloseTo(c.skewX, 6);

        const recomposed = composeMatrix(dec);
        for (let i = 0; i < 6; i += 1) {
          expect(recomposed[i]).toBeCloseTo(m[i], 6);
        }
      }

      // Origin pivot test: rotating 90 deg around (50, 50) keeps (50, 50) fixed
      const aroundCenter = composeMatrix({
        tx: 0,
        ty: 0,
        rotation: Math.PI / 2,
        scaleX: 1,
        scaleY: 1,
        skewX: 0,
        originX: 50,
        originY: 50,
      });
      const centerAfter = applyMatrixToPoint(aroundCenter, { x: 50, y: 50 });
      expect(centerAfter.x).toBeCloseTo(50, 6);
      expect(centerAfter.y).toBeCloseTo(50, 6);
      const topLeftAfter = applyMatrixToPoint(aroundCenter, { x: 0, y: 0 });
      expect(topLeftAfter.x).toBeCloseTo(100, 6);
      expect(topLeftAfter.y).toBeCloseTo(0, 6);
    });

    it('computes nested world matrices via getNodeWorldMatrix', () => {
      const store = new DocumentStore();
      const doc = store.getState();
      const pageId = doc.activePageId;

      store.dispatch({
        txId: 'tx_1',
        actor: 'human',
        label: 'create nested',
        ops: [
          { op: 'create_node', parentId: pageId, node: makeFrame('f1', pageId, 100, 50, 300, 300) },
          { op: 'create_node', parentId: 'f1', node: makeRect('r1', 'f1', 20, 30, 40, 40) },
        ],
      });

      const wm = getNodeWorldMatrix(store.getState(), 'r1');
      expect(applyMatrixToPoint(wm, { x: 0, y: 0 })).toEqual({ x: 120, y: 80 });
    });
  });

  describe('vector networks & SVG paths', () => {
    it('parses all SVG path commands (M/L/H/V/C/S/Q/T/A/Z rel+abs) and roundtrips cleanly', () => {
      const d =
        'M 10 10 h 40 v 30 l -20 10 c 5 10 15 10 20 0 s 15 -10 20 0 q 10 -20 20 0 t 20 0 a 15 15 0 0 1 30 0 z';
      const net = svgPathToVectorNetwork(d);
      expect(net.vertices.length).toBeGreaterThan(5);
      expect(net.segments.length).toBeGreaterThan(5);
      expect(net.regions.length).toBe(1);
      expect(net.regions[0].loops.length).toBe(1);

      const outD = vectorNetworkToSvgPath(net);
      expect(outD.startsWith('M 10 10')).toBe(true);
      expect(outD.endsWith('Z')).toBe(true);

      // Re-parsing exported SVG produces identical bounds
      const net2 = svgPathToVectorNetwork(outD);
      const b1 = getVectorNetworkBounds(net);
      const b2 = getVectorNetworkBounds(net2);
      expect(b2.x).toBeCloseTo(b1.x, 4);
      expect(b2.y).toBeCloseTo(b1.y, 4);
      expect(b2.width).toBeCloseTo(b1.width, 4);
      expect(b2.height).toBeCloseTo(b1.height, 4);

      // Zero-length arc regression guard
      const degenerate = svgPathToVectorNetwork('M 10 10 A 20 20 0 1 1 10 10 L 30 10');
      expect(degenerate.segments.length).toBe(1);

      // Non-finite / overflow coordinates regression guard (must never yield NaN or Infinity)
      for (const badPath of [
        'M 1e309 1e309 L 10 10',
        'M 1e309 1e309 C 0 0 10 10 20 20',
        'm 1e308 1e308 l 1e308 1e308',
        'M 0 0 A 1e309 10 0 0 1 10 10',
        'M 0 0 L 1e309 0',
      ]) {
        const badNet = svgPathToVectorNetwork(badPath);
        for (const v of badNet.vertices) {
          expect(Number.isFinite(v.x)).toBe(true);
          expect(Number.isFinite(v.y)).toBe(true);
        }
        const badBounds = getVectorNetworkBounds(badNet);
        expect(Number.isFinite(badBounds.x)).toBe(true);
        expect(Number.isFinite(badBounds.y)).toBe(true);
        expect(Number.isFinite(badBounds.width)).toBe(true);
        expect(Number.isFinite(badBounds.height)).toBe(true);
        expect(badNet).toEqual({ vertices: [], segments: [], regions: [] });
      }
    });

    it('computes exact cubic Bezier extrema bounds tighter than control-point hull', () => {
      // S-curve from (0, 0) to (100, 0) with control points at (0, 100) and (100, -100)
      // Analytical extrema in y: y(t) = 3(1-t)^2 t (100) + 3(1-t) t^2 (-100) = 300 t (1-t)(1-2t)
      // dy/dt = 0 at 6t^2 - 6t + 1 = 0 => t = (3 +/- sqrt(3))/6
      // Max/min y = +/- 100 / (2 * sqrt(3)) ≈ +/- 28.867513459
      const net = svgPathToVectorNetwork('M 0 0 C 0 100 100 -100 100 0');
      const bounds = getVectorNetworkBounds(net);
      const expectedMaxY = 100 / (2 * Math.sqrt(3));

      expect(bounds.x).toBeCloseTo(0, 5);
      expect(bounds.width).toBeCloseTo(100, 5);
      expect(bounds.y).toBeCloseTo(-expectedMaxY, 4);
      expect(bounds.height).toBeCloseTo(2 * expectedMaxY, 4);
      // Strictly tighter than control hull [-100, 100]
      expect(bounds.height).toBeLessThan(60);
    });

    it('converts all ShapeNode kinds to VectorNetworks accurately', () => {
      const pageId = 'p1';
      const rounded = shapeNodeToVectorNetwork(
        makeRect('rect', pageId, 0, 0, 100, 60, { cornerRadii: [12, 12, 12, 12] })
      );
      expect(rounded.regions.length).toBe(1);
      expect(getVectorNetworkBounds(rounded)).toEqual({
        x: 0,
        y: 0,
        width: 100,
        height: 60,
      });

      const ellipse = shapeNodeToVectorNetwork(
        makeRect('ell', pageId, 0, 0, 80, 40, { shapeKind: 'ELLIPSE' })
      );
      expect(isPointInVectorNetwork(ellipse, { x: 40, y: 20 })).toBe(true);
      expect(isPointInVectorNetwork(ellipse, { x: 2, y: 2 })).toBe(false);

      const poly = shapeNodeToVectorNetwork(
        makeRect('poly', pageId, 0, 0, 100, 100, { shapeKind: 'POLYGON', pointCount: 6 })
      );
      expect(poly.vertices.length).toBe(6);
      expect(isPointInVectorNetwork(poly, { x: 50, y: 50 })).toBe(true);

      const star = shapeNodeToVectorNetwork(
        makeRect('star', pageId, 0, 0, 100, 100, {
          shapeKind: 'STAR',
          pointCount: 5,
          innerRadius: 0.4,
        })
      );
      expect(star.vertices.length).toBe(10);
      expect(isPointInVectorNetwork(star, { x: 50, y: 50 })).toBe(true);

      const line = shapeNodeToVectorNetwork(
        makeRect('line', pageId, 0, 0, 100, 0, { shapeKind: 'LINE' })
      );
      expect(pointToVectorNetworkDistance(line, { x: 50, y: 5 })).toBeCloseTo(5, 6);

      const arrow = shapeNodeToVectorNetwork(
        makeRect('arrow', pageId, 0, 0, 100, 0, { shapeKind: 'ARROW', arrowEnd: 'ARROW' })
      );
      expect(arrow.segments.length).toBe(3);

      const ring = shapeNodeToVectorNetwork(
        makeRect('arc', pageId, 0, 0, 100, 100, {
          shapeKind: 'ARC',
          arcData: { startAngle: 0, endAngle: Math.PI * 2, innerRadius: 0.5 },
        })
      );
      // Center hole is empty, ring body is filled
      expect(isPointInVectorNetwork(ring, { x: 50, y: 50 }, 'evenodd')).toBe(false);
      expect(isPointInVectorNetwork(ring, { x: 85, y: 50 }, 'evenodd')).toBe(true);
    });
  });

  describe('bounds, hitTestDocument & queryMarqueeNodes', () => {
    it('computes world bounds, respects visible/locked/clipContent, and returns back-to-front hits', () => {
      const store = new DocumentStore();
      const pageId = store.getState().activePageId;

      const frame = makeFrame('frame_clip', pageId, 0, 0, 100, 100, {
        clipContent: true,
      });
      const insideChild = makeRect('inside', 'frame_clip', 10, 10, 40, 40);
      const clippedChild = makeRect('clipped', 'frame_clip', 120, 10, 40, 40);
      const lockedRect = makeRect('locked', pageId, 10, 10, 40, 40, { locked: true });
      const hiddenRect = makeRect('hidden', pageId, 10, 10, 40, 40, { visible: false });

      const group: GroupNode = {
        ...createBaseNodeFields('GROUP', {
          id: 'grp_1',
          parentId: pageId,
          name: 'Group 1',
        }),
      };
      const grpChild1 = makeRect('gc1', 'grp_1', 200, 10, 30, 30);
      const grpChild2 = makeRect('gc2', 'grp_1', 250, 40, 50, 60);

      const pathNode: VectorPathNode = {
        ...createBaseNodeFields('VECTOR_PATH', {
          id: 'vp_1',
          parentId: pageId,
          transform: [1, 0, 0, 1, 300, 0],
        }),
        network: svgPathToVectorNetwork('M 0 0 L 50 0 L 50 50 L 0 50 Z'),
        fillRule: 'nonzero',
      };

      store.dispatch({
        txId: 'tx_scene',
        actor: 'human',
        label: 'build scene',
        ops: [
          { op: 'create_node', parentId: pageId, node: frame },
          { op: 'create_node', parentId: 'frame_clip', node: insideChild },
          { op: 'create_node', parentId: 'frame_clip', node: clippedChild },
          { op: 'create_node', parentId: pageId, node: lockedRect },
          { op: 'create_node', parentId: pageId, node: hiddenRect },
          { op: 'create_node', parentId: pageId, node: group },
          { op: 'create_node', parentId: 'grp_1', node: grpChild1 },
          { op: 'create_node', parentId: 'grp_1', node: grpChild2 },
          { op: 'create_node', parentId: pageId, node: pathNode },
        ],
      });

      const doc = store.getState();

      // Group world bounds should equal union of children: [200,10]..[300,100]
      expect(computeNodeWorldBounds(doc, 'grp_1')).toEqual({
        x: 200,
        y: 10,
        width: 100,
        height: 90,
      });
      expect(computeNodeLocalBounds(pathNode)).toEqual({
        x: 0,
        y: 0,
        width: 50,
        height: 50,
      });

      // Hit inside clipped frame hits frame_clip + inside (back-to-front), skipping locked & hidden
      expect(hitTestDocument(doc, pageId, { x: 25, y: 25 })).toEqual([
        'frame_clip',
        'inside',
      ]);
      // Deep false only returns top-level frame_clip
      expect(hitTestDocument(doc, pageId, { x: 25, y: 25 }, { deep: false })).toEqual([
        'frame_clip',
      ]);
      // Clipped child outside frame bounds is NOT hit
      expect(hitTestDocument(doc, pageId, { x: 135, y: 25 })).toEqual([]);
      // Group shallow vs deep hit
      expect(hitTestDocument(doc, pageId, { x: 215, y: 25 }, { deep: false })).toEqual([
        'grp_1',
      ]);
      expect(hitTestDocument(doc, pageId, { x: 215, y: 25 }, { deep: true })).toEqual([
        'grp_1',
        'gc1',
      ]);
      // Vector path hit
      expect(hitTestDocument(doc, pageId, { x: 320, y: 20 })).toEqual(['vp_1']);

      // Marquee INTERSECT vs CONTAIN
      expect(
        queryMarqueeNodes(doc, pageId, { x: 5, y: 5, width: 50, height: 50 }, 'CONTAIN')
      ).toEqual(['inside']);
      expect(
        queryMarqueeNodes(doc, pageId, { x: 195, y: 5, width: 40, height: 40 }, 'INTERSECT')
      ).toEqual(['grp_1', 'gc1']);
    });
  });

  describe('SpatialIndex', () => {
    it('indexes 1,500+ items and supports fast searchRect, hitPoint, upsertNode, removeNode', () => {
      const store = new DocumentStore();
      const pageId = store.getState().activePageId;

      const ops = [];
      for (let i = 0; i < 1500; i += 1) {
        const col = i % 50;
        const row = Math.floor(i / 50);
        ops.push({
          op: 'create_node' as const,
          parentId: pageId,
          node: makeRect(`n_${i}`, pageId, col * 100, row * 100, 80, 80),
        });
      }

      store.dispatch({
        txId: 'tx_bulk',
        actor: 'system',
        label: 'bulk 1500',
        ops,
      });

      const doc = store.getState();
      const index = new SpatialIndex();
      index.rebuild(doc, pageId);
      expect(index.size).toBe(1500);

      // Query top-left 2x2 cells: [0..150, 0..150] -> col 0,1 and row 0,1 => n_0, n_1, n_50, n_51
      const rectHits = index.searchRect({ x: 10, y: 10, width: 120, height: 120 });
      expect(rectHits).toEqual(['n_0', 'n_1', 'n_50', 'n_51']);

      // Point query on n_523 (col 23, row 10 => x=2300..2380, y=1000..1080)
      expect(index.hitPoint({ x: 2340, y: 1040 })).toEqual(['n_523']);

      // Update n_0 position and upsert
      store.dispatch({
        txId: 'tx_move',
        actor: 'human',
        label: 'move n_0',
        ops: [
          {
            op: 'update_node',
            nodeId: 'n_0',
            patch: { transform: [1, 0, 0, 1, 9999, 9999] },
          },
        ],
      });
      index.upsertNode(store.getState(), 'n_0');
      expect(index.hitPoint({ x: 40, y: 40 })).toEqual([]);
      expect(index.hitPoint({ x: 10020, y: 10020 })).toEqual(['n_0']);

      // Remove n_1
      index.removeNode('n_1');
      expect(index.size).toBe(1499);
      expect(index.hitPoint({ x: 140, y: 40 })).toEqual([]);
    });
  });

  describe('snap & align / distribute', () => {
    it('computes object, guide, node, and pixel snap guides', () => {
      const store = new DocumentStore();
      const pageId = store.getState().activePageId;

      store.dispatch({
        txId: 'tx_snap',
        actor: 'human',
        label: 'setup snap targets',
        ops: [
          {
            op: 'update_node',
            nodeId: pageId,
            patch: { guides: [{ axis: 'X', offset: 250 }] },
          },
          { op: 'create_node', parentId: pageId, node: makeRect('target_a', pageId, 100, 50, 80, 60) },
          { op: 'create_node', parentId: pageId, node: makeRect('moving', pageId, 103, 198, 40, 40) },
        ],
      });

      const doc = store.getState();
      // Left edge 103 snaps to target_a left 100 (dx = -3); no Y object snap near 198 so pixel snap or none
      const snap1 = computeSnapGuides(
        doc,
        pageId,
        { x: 103, y: 198, width: 40, height: 40 },
        ['moving'],
        { snapObjects: true, threshold: 6 }
      );
      expect(snap1.dx).toBeCloseTo(-3, 6);
      expect(snap1.dy).toBe(0);
      expect(snap1.guides.some((g) => g.axis === 'X' && g.position === 100)).toBe(true);

      // Snap to page guide at x=250 via right edge (207 + 40 = 247 -> dx = +3)
      const snap2 = computeSnapGuides(
        doc,
        pageId,
        { x: 207, y: 52, width: 40, height: 40 },
        ['moving'],
        { snapObjects: true, threshold: 6 }
      );
      expect(snap2.dx).toBeCloseTo(3, 6);
      expect(snap2.dy).toBeCloseTo(-2, 6); // aligns top 52 -> target_a top 50

      // Pixel snap fallback
      const snapPix = computeSnapGuides(
        doc,
        pageId,
        { x: 400.3, y: 400.7, width: 20, height: 20 },
        ['moving'],
        { snapObjects: false, snapPixel: true, threshold: 6 }
      );
      expect(snapPix.dx).toBeCloseTo(-0.3, 6);
      expect(snapPix.dy).toBeCloseTo(0.3, 6);
    });

    it('alignNodes and distributeNodes generate valid DocOp[] patches across modes', () => {
      const store = new DocumentStore();
      const pageId = store.getState().activePageId;

      store.dispatch({
        txId: 'tx_align_setup',
        actor: 'human',
        label: 'align setup',
        ops: [
          {
            op: 'create_node',
            parentId: pageId,
            node: makeFrame('art', pageId, 100, 100, 400, 300, { isArtboard: true }),
          },
          { op: 'create_node', parentId: 'art', node: makeRect('a', 'art', 20, 40, 40, 40) },
          { op: 'create_node', parentId: 'art', node: makeRect('b', 'art', 150, 100, 60, 60) },
          { op: 'create_node', parentId: 'art', node: makeRect('c', 'art', 300, 20, 20, 20) },
        ],
      });

      // Align LEFT to KEY_OBJECT ('b' world x = 250)
      const keyOps = alignNodes(store.getState(), ['a', 'b', 'c'], 'LEFT', 'KEY_OBJECT', 'b');
      expect(keyOps.length).toBe(2); // b stays stationary
      store.dispatch({
        txId: 'tx_align_key',
        actor: 'human',
        label: 'align key',
        ops: keyOps,
      });
      expect(computeNodeWorldBounds(store.getState(), 'a').x).toBeCloseTo(250, 6);
      expect(computeNodeWorldBounds(store.getState(), 'c').x).toBeCloseTo(250, 6);

      // Align TOP to ARTBOARD (art world y = 100)
      const artOps = alignNodes(store.getState(), ['a', 'b'], 'TOP', 'ARTBOARD');
      store.dispatch({
        txId: 'tx_align_art',
        actor: 'human',
        label: 'align artboard',
        ops: artOps,
      });
      expect(computeNodeWorldBounds(store.getState(), 'a').y).toBeCloseTo(100, 6);
      expect(computeNodeWorldBounds(store.getState(), 'b').y).toBeCloseTo(100, 6);

      // Distribute horizontally with explicit spacing = 20
      // Put a at x=100(w=40), b at x=200(w=60), c at x=400(w=20)
      store.dispatch({
        txId: 'tx_prep_dist',
        actor: 'human',
        label: 'prep dist',
        ops: [
          { op: 'update_node', nodeId: 'a', patch: { transform: [1, 0, 0, 1, 0, 0] } },
          { op: 'update_node', nodeId: 'b', patch: { transform: [1, 0, 0, 1, 100, 0] } },
          { op: 'update_node', nodeId: 'c', patch: { transform: [1, 0, 0, 1, 300, 0] } },
        ],
      });

      const distFixedOps = distributeNodes(store.getState(), ['a', 'b', 'c'], 'HORIZONTAL', 20);
      store.dispatch({
        txId: 'tx_dist_fixed',
        actor: 'human',
        label: 'dist fixed',
        ops: distFixedOps,
      });
      // a: [100..140], b: [160..220], c: [240..260]
      expect(computeNodeWorldBounds(store.getState(), 'a').x).toBeCloseTo(100, 6);
      expect(computeNodeWorldBounds(store.getState(), 'b').x).toBeCloseTo(160, 6);
      expect(computeNodeWorldBounds(store.getState(), 'c').x).toBeCloseTo(240, 6);

      // Distribute auto equal-gap: move c to x=400 (world 500, right=520); span=[100..520]=420, widths=40+60+20=120 => gap=150 => b at 100+40+150=290
      store.dispatch({
        txId: 'tx_prep_auto',
        actor: 'human',
        label: 'prep auto',
        ops: [{ op: 'update_node', nodeId: 'c', patch: { transform: [1, 0, 0, 1, 400, 0] } }],
      });
      const distAutoOps = distributeNodes(store.getState(), ['a', 'b', 'c'], 'HORIZONTAL');
      store.dispatch({
        txId: 'tx_dist_auto',
        actor: 'human',
        label: 'dist auto',
        ops: distAutoOps,
      });
      expect(computeNodeWorldBounds(store.getState(), 'b').x).toBeCloseTo(290, 6);
    });
  });
});
