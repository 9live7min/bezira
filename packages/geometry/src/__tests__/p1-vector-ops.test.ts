import { describe, expect, it } from 'vitest';
import {
  createBaseNodeFields,
  DocumentStore,
  TransientRenderCache,
  type BooleanOpNode,
  type ShapeNode,
  type VectorNetwork,
  type VectorPathNode,
} from '@vector/core-doc';
import {
  applyMatrixToPoint,
  applyWarpModifier,
  booleanOperateNetworks,
  cleanVectorNetwork,
  computeLoopSignedArea,
  computeNodeWorldBounds,
  createCompoundPath,
  decomposeMatrix,
  deleteVertexPreserveShape,
  disconnectVertex,
  distributeAlongPath,
  evaluateBooleanNode,
  getVectorNetworkBounds,
  insertVertexOnSegment,
  isPointInVectorNetwork,
  joinVertices,
  offsetVectorNetwork,
  outlineStrokeToVectorNetwork,
  pointToVectorNetworkDistance,
  releaseCompoundPath,
  reverseVectorNetwork,
  setVertexHandleMirroring,
  shapeNodeToVectorNetwork,
  simplifyVectorNetwork,
  smoothVectorNetwork,
  svgPathToVectorNetwork,
  tidyUpSelection,
  transformVectorNetwork,
  translateMatrix,
} from '../index.js';

function makeShape(
  id: string,
  parentId: string,
  x: number,
  y: number,
  width: number,
  height: number,
  shapeKind: ShapeNode['shapeKind'] = 'RECTANGLE',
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
    shapeKind,
    ...(extra.arcData ? { arcData: extra.arcData } : {}),
  };
}

function networkTotalArea(net: VectorNetwork): number {
  let sum = 0;
  for (const r of net.regions) {
    // Use evenodd-friendly signed area sum: outer positive, holes negative or alternating
    const areas = r.loops.map((l) => Math.abs(computeLoopSignedArea(net, l)));
    if (areas.length === 1) {
      sum += areas[0];
    } else {
      // Signed area sum respects opposite winding from PathKit; fallback to max - rest if same sign
      const signedSum = r.loops.reduce(
        (acc, l) => acc + computeLoopSignedArea(net, l),
        0
      );
      if (Math.abs(signedSum) > 1e-4) {
        sum += Math.abs(signedSum);
      } else {
        areas.sort((a, b) => b - a);
        sum += areas[0] - areas.slice(1).reduce((a, b) => a + b, 0);
      }
    }
  }
  return sum;
}

describe('@vector/geometry P1 vector operations & booleans', () => {
  describe('booleanOperateNetworks', () => {
    it('executes UNION, SUBTRACT, INTERSECT, EXCLUDE on overlapping rectangles and circles', async () => {
      const rectA = svgPathToVectorNetwork('M 0 0 L 100 0 L 100 100 L 0 100 Z');
      const rectB = svgPathToVectorNetwork('M 50 0 L 150 0 L 150 100 L 50 100 Z');

      const united = await booleanOperateNetworks([rectA, rectB], 'UNION');
      expect(united).toHaveLength(1);
      expect(getVectorNetworkBounds(united[0])).toEqual({
        x: 0,
        y: 0,
        width: 150,
        height: 100,
      });
      expect(networkTotalArea(united[0])).toBeCloseTo(15000, 1);

      const subtracted = await booleanOperateNetworks([rectA, rectB], 'SUBTRACT');
      expect(subtracted).toHaveLength(1);
      expect(getVectorNetworkBounds(subtracted[0])).toEqual({
        x: 0,
        y: 0,
        width: 50,
        height: 100,
      });
      expect(networkTotalArea(subtracted[0])).toBeCloseTo(5000, 1);

      const intersected = await booleanOperateNetworks([rectA, rectB], 'INTERSECT');
      expect(intersected).toHaveLength(1);
      expect(getVectorNetworkBounds(intersected[0])).toEqual({
        x: 50,
        y: 0,
        width: 50,
        height: 100,
      });
      expect(networkTotalArea(intersected[0])).toBeCloseTo(5000, 1);

      const excluded = await booleanOperateNetworks([rectA, rectB], 'EXCLUDE');
      expect(excluded).toHaveLength(1);
      expect(networkTotalArea(excluded[0])).toBeCloseTo(10000, 1);
      expect(isPointInVectorNetwork(excluded[0], { x: 25, y: 50 }, 'evenodd')).toBe(true);
      expect(isPointInVectorNetwork(excluded[0], { x: 75, y: 50 }, 'evenodd')).toBe(false);
      expect(isPointInVectorNetwork(excluded[0], { x: 125, y: 50 }, 'evenodd')).toBe(true);
    });

    it('implements topological DIVIDE on two overlapping circles yielding 3 disjoint closed pieces', async () => {
      const circleBase = shapeNodeToVectorNetwork(
        makeShape('c', 'p', 0, 0, 100, 100, 'ELLIPSE')
      );
      const circleA = transformVectorNetwork(circleBase, translateMatrix(0, 0));
      const circleB = transformVectorNetwork(circleBase, translateMatrix(50, 0));

      const pieces = await booleanOperateNetworks([circleA, circleB], 'DIVIDE');
      expect(pieces).toHaveLength(3);

      // Verify each piece is closed and has significant positive area
      const areas = pieces.map((p) => {
        expect(p.regions.length).toBeGreaterThan(0);
        return networkTotalArea(p);
      });
      const totalDivideArea = areas.reduce((a, b) => a + b, 0);
      const [unionNet] = await booleanOperateNetworks([circleA, circleB], 'UNION');
      expect(totalDivideArea).toBeCloseTo(networkTotalArea(unionNet), 0);

      // Left crescent center (15, 50), overlap lens center (75, 50), right crescent center (135, 50)
      const probes = [
        { x: 15, y: 50 },
        { x: 75, y: 50 },
        { x: 135, y: 50 },
      ];
      for (const probe of probes) {
        const hitCount = pieces.filter((p) =>
          isPointInVectorNetwork(p, probe, 'evenodd')
        ).length;
        expect(hitCount).toBe(1);
      }
    });

    it('handles DIVIDE splitting a rectangle into disconnected islands and 3-circle Venn diagrams', async () => {
      const rect = svgPathToVectorNetwork('M 0 20 L 120 20 L 120 80 L 0 80 Z');
      const bar = svgPathToVectorNetwork('M 40 0 L 80 0 L 80 100 L 40 100 Z');

      const splitPieces = await booleanOperateNetworks([rect, bar], 'DIVIDE');
      // Left rect, middle overlap, right rect, top bar stub, bottom bar stub => 5 pieces
      expect(splitPieces).toHaveLength(5);
      for (const pt of [
        { x: 20, y: 50 },
        { x: 60, y: 50 },
        { x: 100, y: 50 },
        { x: 60, y: 10 },
        { x: 60, y: 90 },
      ]) {
        expect(
          splitPieces.filter((p) => isPointInVectorNetwork(p, pt, 'evenodd')).length
        ).toBe(1);
      }

      const circleBase = shapeNodeToVectorNetwork(
        makeShape('c', 'p', 0, 0, 100, 100, 'ELLIPSE')
      );
      const c1 = transformVectorNetwork(circleBase, translateMatrix(0, 0));
      const c2 = transformVectorNetwork(circleBase, translateMatrix(45, 0));
      const c3 = transformVectorNetwork(circleBase, translateMatrix(22.5, 40));
      const venn = await booleanOperateNetworks([c1, c2, c3], 'DIVIDE');
      expect(venn).toHaveLength(7);
    });

    it('handles self-intersecting figure-8, nested donut holes, collinear edges, and sub-1e-6 degeneracies', async () => {
      // Self-intersecting figure-8 bowtie
      const fig8 = svgPathToVectorNetwork('M 0 0 L 100 100 L 100 0 L 0 100 Z');
      fig8.regions[0].fillRule = 'evenodd';
      const dividedFig8 = await booleanOperateNetworks([fig8], 'DIVIDE');
      expect(dividedFig8).toHaveLength(2);
      expect(networkTotalArea(dividedFig8[0])).toBeCloseTo(2500, 1);
      expect(networkTotalArea(dividedFig8[1])).toBeCloseTo(2500, 1);

      // Nested donut hole: outer [0..100], inner [25..75]
      const outer = svgPathToVectorNetwork('M 0 0 L 100 0 L 100 100 L 0 100 Z');
      const inner = svgPathToVectorNetwork('M 25 25 L 75 25 L 75 75 L 25 75 Z');
      const donut = (await booleanOperateNetworks([outer, inner], 'SUBTRACT'))[0];
      expect(isPointInVectorNetwork(donut, { x: 50, y: 50 }, 'evenodd')).toBe(false);
      expect(isPointInVectorNetwork(donut, { x: 10, y: 10 }, 'evenodd')).toBe(true);

      const bar = svgPathToVectorNetwork('M 40 -10 L 60 -10 L 60 110 L 40 110 Z');
      const donutSub = await booleanOperateNetworks([donut, bar], 'SUBTRACT');
      expect(donutSub).toHaveLength(1);
      expect(isPointInVectorNetwork(donutSub[0], { x: 50, y: 10 }, 'evenodd')).toBe(false);
      expect(isPointInVectorNetwork(donutSub[0], { x: 10, y: 50 }, 'evenodd')).toBe(true);

      // Collinear touching edges
      const leftSq = svgPathToVectorNetwork('M 0 0 L 50 0 L 50 50 L 0 50 Z');
      const rightSq = svgPathToVectorNetwork('M 50 0 L 100 0 L 100 50 L 50 50 Z');
      const collinearUnion = await booleanOperateNetworks([leftSq, rightSq], 'UNION');
      expect(collinearUnion).toHaveLength(1);
      expect(collinearUnion[0].regions[0].loops).toHaveLength(1);
      expect(getVectorNetworkBounds(collinearUnion[0])).toEqual({
        x: 0,
        y: 0,
        width: 100,
        height: 50,
      });
      const collinearIntersect = await booleanOperateNetworks(
        [leftSq, rightSq],
        'INTERSECT'
      );
      expect(collinearIntersect).toHaveLength(0);

      // Degenerate zero-area and sub-1e-6 edges
      const zeroArea = svgPathToVectorNetwork('M 0 0 L 100 0 L 50 0 Z');
      const subEpsRect: VectorNetwork = {
        vertices: [
          { id: 'v0', x: 0, y: 0, handleMirroring: 'NONE' },
          { id: 'v1', x: 50, y: 0, handleMirroring: 'NONE' },
          { id: 'v2', x: 50 + 1e-8, y: 0, handleMirroring: 'NONE' },
          { id: 'v3', x: 50, y: 50, handleMirroring: 'NONE' },
          { id: 'v4', x: 0, y: 50, handleMirroring: 'NONE' },
        ],
        segments: [
          { id: 's0', start: 'v0', end: 'v1' },
          { id: 's1', start: 'v1', end: 'v2' },
          { id: 's2', start: 'v2', end: 'v3' },
          { id: 's3', start: 'v3', end: 'v4' },
          { id: 's4', start: 'v4', end: 'v0' },
        ],
        regions: [{ fillRule: 'nonzero', loops: [['s0', 's1', 's2', 's3', 's4']] }],
      };

      const cleanedSubEps = cleanVectorNetwork(subEpsRect);
      expect(cleanedSubEps.segments).toHaveLength(4);
      const unionWithDegenerate = await booleanOperateNetworks(
        [subEpsRect, zeroArea],
        'UNION'
      );
      expect(unionWithDegenerate).toHaveLength(1);
      expect(networkTotalArea(unionWithDegenerate[0])).toBeCloseTo(2500, 1);
      expect(await booleanOperateNetworks([zeroArea], 'UNION')).toEqual([]);
    });

    it('evaluateBooleanNode computes and caches into TransientRenderCache without mutating doc', async () => {
      const store = new DocumentStore();
      const pageId = store.getState().activePageId;

      const boolNode: BooleanOpNode = {
        ...createBaseNodeFields('BOOLEAN_OP', {
          id: 'bool_1',
          parentId: pageId,
          transform: [1, 0, 0, 1, 20, 30],
        }),
        booleanOperation: 'SUBTRACT',
      };
      const baseRect = makeShape('r_base', 'bool_1', 0, 0, 100, 100, 'RECTANGLE');
      const holeCircle = makeShape('c_hole', 'bool_1', 25, 25, 50, 50, 'ELLIPSE');

      store.dispatch({
        txId: 'tx_bool',
        actor: 'human',
        label: 'create boolean node',
        ops: [
          { op: 'create_node', parentId: pageId, node: boolNode },
          { op: 'create_node', parentId: 'bool_1', node: baseRect },
          { op: 'create_node', parentId: 'bool_1', node: holeCircle },
        ],
      });

      const docBefore = store.getState();
      const snapshotBefore = JSON.stringify(docBefore);
      const cache = new TransientRenderCache<VectorNetwork>();

      const res1 = await evaluateBooleanNode(docBefore, 'bool_1', cache);
      expect(res1).not.toBeNull();
      expect(isPointInVectorNetwork(res1!, { x: 50, y: 50 }, 'evenodd')).toBe(false);
      expect(isPointInVectorNetwork(res1!, { x: 10, y: 10 }, 'evenodd')).toBe(true);
      expect(cache.stats().entries).toBe(1);
      expect(cache.stats().misses).toBe(1);
      expect(cache.stats().hits).toBe(0);

      // Second evaluation hits cache
      const res2 = await evaluateBooleanNode(docBefore, 'bool_1', cache);
      expect(res2).not.toBeNull();
      expect(cache.stats().hits).toBe(1);

      // DocumentState must not be mutated
      expect(JSON.stringify(store.getState())).toBe(snapshotBefore);

      // Mutating a child produces a new sourceHash and recomputes
      store.dispatch({
        txId: 'tx_move_hole',
        actor: 'human',
        label: 'move hole',
        ops: [
          {
            op: 'update_node',
            nodeId: 'c_hole',
            patch: { transform: [1, 0, 0, 1, 50, 25] },
          },
        ],
      });
      const res3 = await evaluateBooleanNode(store.getState(), 'bool_1', cache);
      expect(res3).not.toBeNull();
      expect(isPointInVectorNetwork(res3!, { x: 30, y: 50 }, 'evenodd')).toBe(true);
      expect(isPointInVectorNetwork(res3!, { x: 75, y: 50 }, 'evenodd')).toBe(false);

      // Nested BOOLEAN_OP inside BOOLEAN_OP
      const outerBool: BooleanOpNode = {
        ...createBaseNodeFields('BOOLEAN_OP', {
          id: 'bool_outer',
          parentId: pageId,
          transform: [1, 0, 0, 1, 0, 0],
        }),
        booleanOperation: 'UNION',
      };
      const extraRect = makeShape('r_extra', 'bool_outer', 90, 30, 60, 100, 'RECTANGLE');
      store.dispatch({
        txId: 'tx_nested_bool',
        actor: 'human',
        label: 'nested boolean',
        ops: [
          { op: 'create_node', parentId: pageId, node: outerBool },
          { op: 'move_node', nodeId: 'bool_1', newParentId: 'bool_outer', index: 0 },
          { op: 'create_node', parentId: 'bool_outer', node: extraRect },
        ],
      });
      const nestedRes = await evaluateBooleanNode(store.getState(), 'bool_outer', cache);
      expect(nestedRes).not.toBeNull();
      expect(getVectorNetworkBounds(nestedRes!)).toEqual({
        x: 20,
        y: 30,
        width: 130,
        height: 100,
      });
    });
  });

  describe('path-editing operations', () => {
    it('supports insertVertexOnSegment (De Casteljau) and deleteVertexPreserveShape', () => {
      const curveNet = svgPathToVectorNetwork('M 0 0 C 0 100 100 100 100 0');
      const segId = curveNet.segments[0].id;

      const split = insertVertexOnSegment(curveNet, segId, 0.5);
      expect(split.vertices).toHaveLength(3);
      expect(split.segments).toHaveLength(2);
      const midVertex = split.vertices[2];
      // Cubic (0,0),(0,100),(100,100),(100,0) at t=0.5 => x=50, y=75
      expect(midVertex.x).toBeCloseTo(50, 5);
      expect(midVertex.y).toBeCloseTo(75, 5);
      expect(midVertex.handleMirroring).toBe('ANGLE_AND_LENGTH');

      // Deleting inserted vertex recovers the original cubic curve
      const restored = deleteVertexPreserveShape(split, midVertex.id);
      expect(restored.vertices).toHaveLength(2);
      expect(restored.segments).toHaveLength(1);
      expect(
        pointToVectorNetworkDistance(restored, { x: 50, y: 75 })
      ).toBeLessThan(1e-4);
    });

    it('supports setVertexHandleMirroring, joinVertices, disconnectVertex, and reverseVectorNetwork', () => {
      const net: VectorNetwork = {
        vertices: [
          { id: 'v0', x: 0, y: 0, handleMirroring: 'NONE' },
          { id: 'v1', x: 50, y: 0, handleMirroring: 'NONE' },
          { id: 'v2', x: 100, y: 0, handleMirroring: 'NONE' },
        ],
        segments: [
          {
            id: 's0',
            start: 'v0',
            end: 'v1',
            tangentEnd: { x: -20, y: -10 },
          },
          {
            id: 's1',
            start: 'v1',
            end: 'v2',
            tangentStart: { x: 40, y: 0 },
          },
        ],
        regions: [],
      };

      const angleMirrored = setVertexHandleMirroring(net, 'v1', 'ANGLE');
      const s0a = angleMirrored.segments[0];
      const s1a = angleMirrored.segments[1];
      const len0 = Math.hypot(s0a.tangentEnd!.x, s0a.tangentEnd!.y);
      const len1 = Math.hypot(s1a.tangentStart!.x, s1a.tangentStart!.y);
      expect(len0).toBeCloseTo(Math.hypot(20, 10), 5);
      expect(len1).toBeCloseTo(40, 5);
      const dotUnit =
        (s0a.tangentEnd!.x / len0) * (s1a.tangentStart!.x / len1) +
        (s0a.tangentEnd!.y / len0) * (s1a.tangentStart!.y / len1);
      expect(dotUnit).toBeCloseTo(-1, 6);

      const fullMirrored = setVertexHandleMirroring(net, 'v1', 'ANGLE_AND_LENGTH');
      expect(fullMirrored.segments[0].tangentEnd!.x).toBeCloseTo(
        -fullMirrored.segments[1].tangentStart!.x,
        6
      );
      expect(fullMirrored.segments[0].tangentEnd!.y).toBeCloseTo(
        -fullMirrored.segments[1].tangentStart!.y,
        6
      );

      // Disconnect v1 on s1, then re-join
      const disconnected = disconnectVertex(net, 'v1', 's1');
      expect(disconnected.vertices).toHaveLength(4);
      const newV = disconnected.vertices[3];
      expect(disconnected.segments[1].start).toBe(newV.id);

      const rejoined = joinVertices(disconnected, 'v1', newV.id);
      expect(rejoined.vertices).toHaveLength(3);
      expect(rejoined.segments[1].start).toBe('v1');

      // Join two non-coincident endpoints of an open V-shape to form a closed triangle
      const openTri: VectorNetwork = {
        vertices: [
          { id: 'a', x: 0, y: 0, handleMirroring: 'NONE' },
          { id: 'b', x: 100, y: 0, handleMirroring: 'NONE' },
          { id: 'c', x: 50, y: 80, handleMirroring: 'NONE' },
        ],
        segments: [
          { id: 'ab', start: 'a', end: 'b' },
          { id: 'bc', start: 'b', end: 'c' },
        ],
        regions: [],
      };
      const closedTri = joinVertices(openTri, 'c', 'a');
      expect(closedTri.segments).toHaveLength(3);
      expect(closedTri.regions).toHaveLength(1);
      expect(closedTri.regions[0].loops[0]).toHaveLength(3);

      // Reverse flips winding sign
      const origArea = computeLoopSignedArea(
        closedTri,
        closedTri.regions[0].loops[0]
      );
      const reversed = reverseVectorNetwork(closedTri);
      const revArea = computeLoopSignedArea(
        reversed,
        reversed.regions[0].loops[0]
      );
      expect(revArea).toBeCloseTo(-origArea, 4);
    });

    it('simplifies noisy polylines/curves and smooths polygons', () => {
      // Noisy collinear polyline with 25 points along y = 0..0.4
      const pts = [];
      for (let i = 0; i <= 24; i += 1) {
        pts.push({
          id: `v_${i}`,
          x: i * 10,
          y: (i % 2 === 0 ? 0.3 : -0.3) * (i === 0 || i === 24 ? 0 : 1),
          handleMirroring: 'NONE' as const,
        });
      }
      const noisyLine: VectorNetwork = {
        vertices: pts,
        segments: pts.slice(0, -1).map((_, i) => ({
          id: `s_${i}`,
          start: `v_${i}`,
          end: `v_${i + 1}`,
        })),
        regions: [],
      };
      const simplifiedLine = simplifyVectorNetwork(noisyLine, 1.0);
      expect(simplifiedLine.vertices).toHaveLength(2);
      expect(simplifiedLine.segments).toHaveLength(1);

      // Dense sampled sine curve simplified via cubic curve fitting
      const denseCurve: VectorNetwork = {
        vertices: [],
        segments: [],
        regions: [],
      };
      const nSamples = 40;
      for (let i = 0; i <= nSamples; i += 1) {
        const x = (i / nSamples) * 200;
        const y = Math.sin((i / nSamples) * Math.PI * 2) * 40;
        denseCurve.vertices.push({
          id: `v_${i}`,
          x,
          y,
          handleMirroring: 'NONE',
        });
        if (i > 0) {
          denseCurve.segments.push({
            id: `s_${i - 1}`,
            start: `v_${i - 1}`,
            end: `v_${i}`,
          });
        }
      }
      const fitted = simplifyVectorNetwork(denseCurve, 1.5);
      expect(fitted.segments.length).toBeLessThan(12);
      expect(
        fitted.segments.some((s) => s.tangentStart || s.tangentEnd)
      ).toBe(true);

      // Smooth a square polygon into curved C1 segments
      const square = svgPathToVectorNetwork('M 0 0 L 100 0 L 100 100 L 0 100 Z');
      const smoothed = smoothVectorNetwork(square, 1, 0.6);
      expect(smoothed.segments.every((s) => s.tangentStart && s.tangentEnd)).toBe(
        true
      );
      expect(smoothed.vertices.every((v) => v.handleMirroring === 'ANGLE')).toBe(
        true
      );
    });

    it('offsets closed and open paths (positive & negative) and outlines uniform & variable-width strokes', async () => {
      const rect = svgPathToVectorNetwork('M 0 0 L 100 0 L 100 100 L 0 100 Z');

      const outward = await offsetVectorNetwork(rect, 10, 'miter', 4);
      expect(getVectorNetworkBounds(outward)).toEqual({
        x: -10,
        y: -10,
        width: 120,
        height: 120,
      });

      const inward = await offsetVectorNetwork(rect, -10, 'miter', 4);
      expect(getVectorNetworkBounds(inward)).toEqual({
        x: 10,
        y: 10,
        width: 80,
        height: 80,
      });

      // Open line offset
      const line: VectorNetwork = {
        vertices: [
          { id: 'v0', x: 0, y: 0, handleMirroring: 'NONE' },
          { id: 'v1', x: 100, y: 0, handleMirroring: 'NONE' },
        ],
        segments: [{ id: 's0', start: 'v0', end: 'v1' }],
        regions: [],
      };
      const offsetOpen = await offsetVectorNetwork(line, 12);
      expect(offsetOpen.vertices[0].y).toBeCloseTo(-12, 5);
      expect(offsetOpen.vertices[1].y).toBeCloseTo(-12, 5);

      // Uniform stroke outline via PathKit
      const uniformOutline = await outlineStrokeToVectorNetwork(
        line,
        20,
        'ROUND',
        'MITER',
        4
      );
      const uBounds = getVectorNetworkBounds(uniformOutline);
      expect(uBounds.x).toBeCloseTo(-10, 1);
      expect(uBounds.width).toBeCloseTo(120, 1);
      expect(uBounds.height).toBeCloseTo(20, 1);

      // Variable-width stroke outline (tapers from 4px -> 30px -> 4px)
      const varOutline = await outlineStrokeToVectorNetwork(
        line,
        20,
        'NONE',
        'MITER',
        4,
        [
          { offset: 0, widthFactor: 0.2 },
          { offset: 0.5, widthFactor: 1.5 },
          { offset: 1, widthFactor: 0.2 },
        ]
      );
      const vBounds = getVectorNetworkBounds(varOutline);
      expect(vBounds.height).toBeCloseTo(30, 1);
      expect(isPointInVectorNetwork(varOutline, { x: 50, y: 12 }, 'evenodd')).toBe(
        true
      );
      expect(isPointInVectorNetwork(varOutline, { x: 5, y: 12 }, 'evenodd')).toBe(
        false
      );

      // Variable-width stroke outline on a closed loop + round offset join
      const closedVarOutline = await outlineStrokeToVectorNetwork(
        rect,
        10,
        'ROUND',
        'ROUND',
        4,
        [
          { offset: 0, widthFactor: 0.5 },
          { offset: 0.5, widthFactor: 1.5 },
          { offset: 1, widthFactor: 0.5 },
        ]
      );
      expect(closedVarOutline.regions.length).toBeGreaterThan(0);
      expect(isPointInVectorNetwork(closedVarOutline, { x: 50, y: 50 }, 'evenodd')).toBe(
        false
      );
      expect(isPointInVectorNetwork(closedVarOutline, { x: 50, y: 0 }, 'evenodd')).toBe(
        true
      );

      const roundOutward = await offsetVectorNetwork(rect, 10, 'round', 4);
      const roundBounds = getVectorNetworkBounds(roundOutward);
      expect(roundBounds.width).toBeCloseTo(120, 1);
      expect(isPointInVectorNetwork(roundOutward, { x: -9, y: -9 }, 'evenodd')).toBe(
        false
      );
    });

    it('creates and releases compound paths, distributes along path, and applies lattice warp', () => {
      const outer = svgPathToVectorNetwork('M 0 0 L 100 0 L 100 100 L 0 100 Z');
      const inner = svgPathToVectorNetwork('M 25 25 L 75 25 L 75 75 L 25 75 Z');

      const compound = createCompoundPath([outer, inner]);
      expect(compound.regions[0].loops).toHaveLength(2);
      expect(compound.regions[0].fillRule).toBe('evenodd');
      expect(isPointInVectorNetwork(compound, { x: 50, y: 50 }, 'evenodd')).toBe(
        false
      );
      expect(isPointInVectorNetwork(compound, { x: 10, y: 10 }, 'evenodd')).toBe(
        true
      );

      const released = releaseCompoundPath(compound);
      expect(released).toHaveLength(2);
      expect(getVectorNetworkBounds(released[0])).toEqual({
        x: 0,
        y: 0,
        width: 100,
        height: 100,
      });
      expect(getVectorNetworkBounds(released[1])).toEqual({
        x: 25,
        y: 25,
        width: 50,
        height: 50,
      });

      // distributeAlongPath on a curved quarter-circle arc
      const dot = svgPathToVectorNetwork('M -5 -5 L 5 -5 L 5 5 L -5 5 Z');
      const guide = svgPathToVectorNetwork('M 0 0 L 100 0 L 100 100');
      const evenDist = distributeAlongPath(dot, guide, {
        count: 5,
        alignRotation: true,
        spacingMode: 'EVEN',
      });
      expect(evenDist).toHaveLength(5);
      // Item 0 at (0, 0) angle 0; Item 2 at corner (100, 0); Item 4 at (100, 100) angle PI/2
      expect(applyMatrixToPoint(evenDist[0].matrix, { x: 0, y: 0 })).toEqual({
        x: 0,
        y: 0,
      });
      const endPt = applyMatrixToPoint(evenDist[4].matrix, { x: 0, y: 0 });
      expect(endPt.x).toBeCloseTo(100, 4);
      expect(endPt.y).toBeCloseTo(100, 4);
      expect(decomposeMatrix(evenDist[4].matrix).rotation).toBeCloseTo(
        Math.PI / 2,
        4
      );

      const fixedDist = distributeAlongPath(dot, guide, {
        count: 3,
        alignRotation: false,
        spacingMode: 'FIXED',
        spacingPx: 25,
      });
      expect(fixedDist).toHaveLength(3);
      expect(
        applyMatrixToPoint(fixedDist[2].matrix, { x: 0, y: 0 }).x
      ).toBeCloseTo(50, 4);
      expect(decomposeMatrix(fixedDist[2].matrix).rotation).toBeCloseTo(0, 6);

      // Lattice warp modifier (2x2 grid pushing center upward & outward, bending edges into cubics)
      const gridPoints = [];
      for (let r = 0; r <= 2; r += 1) {
        for (let c = 0; c <= 2; c += 1) {
          let x = c / 2;
          let y = r / 2;
          if (c === 1 && r === 0) y = -0.25; // pull top-center upward
          if (c === 1 && r === 2) y = 1.25; // pull bottom-center downward
          gridPoints.push({ x, y });
        }
      }
      const warped = applyWarpModifier(outer, {
        kind: 'FREEFORM_LATTICE',
        cols: 2,
        rows: 2,
        controlPoints: gridPoints,
        intensity: 1,
      });
      const warpedBounds = getVectorNetworkBounds(warped);
      expect(warpedBounds.y).toBeCloseTo(-25, 1);
      expect(warpedBounds.height).toBeCloseTo(150, 1);
      expect(
        warped.segments.some((s) => s.tangentStart || s.tangentEnd)
      ).toBe(true);

      // PERSPECTIVE, ARC, and WAVE warp modes
      const persp = applyWarpModifier(outer, {
        kind: 'PERSPECTIVE',
        cols: 1,
        rows: 1,
        controlPoints: [
          { x: 0.2, y: 0 },
          { x: 0.8, y: 0 },
          { x: 0, y: 1 },
          { x: 1, y: 1 },
        ],
        intensity: 1,
      });
      expect(isPointInVectorNetwork(persp, { x: 5, y: 5 }, 'evenodd')).toBe(false);
      expect(isPointInVectorNetwork(persp, { x: 50, y: 50 }, 'evenodd')).toBe(true);

      const wave = applyWarpModifier(outer, {
        kind: 'WAVE',
        cols: 1,
        rows: 1,
        controlPoints: [],
        intensity: 1,
      });
      expect(getVectorNetworkBounds(wave).height).toBeGreaterThan(100);

      const arc = applyWarpModifier(outer, {
        kind: 'ARC',
        cols: 1,
        rows: 1,
        controlPoints: [],
        intensity: 1,
      });
      expect(arc.segments.some((s) => s.tangentStart || s.tangentEnd)).toBe(true);
    });
  });

  describe('tidyUpSelection', () => {
    it('recognizes grid/row structure, infers gaps, and arranges nodes cleanly', () => {
      const store = new DocumentStore();
      const pageId = store.getState().activePageId;

      // Scattered 2x2 grid with uneven spacing
      store.dispatch({
        txId: 'tx_tidy_setup',
        actor: 'human',
        label: 'setup scattered grid',
        ops: [
          { op: 'create_node', parentId: pageId, node: makeShape('n1', pageId, 10, 20, 40, 40) },
          { op: 'create_node', parentId: pageId, node: makeShape('n2', pageId, 75, 24, 40, 40) }, // hGap=25
          { op: 'create_node', parentId: pageId, node: makeShape('n3', pageId, 14, 90, 40, 40) }, // vGap=26
          { op: 'create_node', parentId: pageId, node: makeShape('n4', pageId, 82, 95, 40, 40) },
        ],
      });

      const ops = tidyUpSelection(store.getState(), ['n1', 'n2', 'n3', 'n4'], {
        gapX: 20,
        gapY: 30,
        columns: 2,
      });
      expect(ops.length).toBeGreaterThan(0);

      store.dispatch({
        txId: 'tx_tidy_apply',
        actor: 'human',
        label: 'apply tidy',
        ops,
      });

      const doc = store.getState();
      const b1 = computeNodeWorldBounds(doc, 'n1');
      const b2 = computeNodeWorldBounds(doc, 'n2');
      const b3 = computeNodeWorldBounds(doc, 'n3');
      const b4 = computeNodeWorldBounds(doc, 'n4');

      expect(b1).toEqual({ x: 10, y: 20, width: 40, height: 40 });
      expect(b2).toEqual({ x: 70, y: 20, width: 40, height: 40 });
      expect(b3).toEqual({ x: 10, y: 90, width: 40, height: 40 });
      expect(b4).toEqual({ x: 70, y: 90, width: 40, height: 40 });

      // Smart auto-detection on a single messy row (no options passed)
      store.dispatch({
        txId: 'tx_row_setup',
        actor: 'human',
        label: 'setup messy row',
        ops: [
          { op: 'create_node', parentId: pageId, node: makeShape('r1', pageId, 200, 300, 30, 30) },
          { op: 'create_node', parentId: pageId, node: makeShape('r2', pageId, 250, 305, 30, 30) }, // gap 20
          { op: 'create_node', parentId: pageId, node: makeShape('r3', pageId, 300, 298, 30, 30) }, // gap 20
        ],
      });
      const autoOps = tidyUpSelection(store.getState(), ['r1', 'r2', 'r3']);
      store.dispatch({
        txId: 'tx_row_tidy',
        actor: 'human',
        label: 'auto tidy row',
        ops: autoOps,
      });
      const docAfterRow = store.getState();
      const rb1 = computeNodeWorldBounds(docAfterRow, 'r1');
      const rb2 = computeNodeWorldBounds(docAfterRow, 'r2');
      const rb3 = computeNodeWorldBounds(docAfterRow, 'r3');
      expect(rb1.y).toBeCloseTo(298, 6);
      expect(rb2.y).toBeCloseTo(298, 6);
      expect(rb3.y).toBeCloseTo(298, 6);
      expect(rb2.x - (rb1.x + rb1.width)).toBeCloseTo(20, 6);
      expect(rb3.x - (rb2.x + rb2.width)).toBeCloseTo(20, 6);
    });
  });
});
