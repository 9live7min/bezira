import { describe, expect, it } from 'vitest';
import {
  createBaseNodeFields,
  createEmptyDocument,
  createNodeId,
  DocumentStore,
  TransientRenderCache,
  type BooleanOpNode,
  type FrameNode,
  type GroupNode,
  type Paint,
  type ShapeNode,
  type VectorNetwork,
  type VectorPathNode,
} from '../../packages/core-doc/dist/index.js';
import {
  applyMatrixToPoint,
  applyWarpModifier,
  booleanOperateNetworks,
  cleanVectorNetwork,
  computeLoopSignedArea,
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
  transformVectorNetwork,
  translateMatrix,
} from '../../packages/geometry/dist/index.js';
import {
  exportNodesToSvgWithReportAsync,
  importSvgToNodes,
} from '../../packages/io/dist/index.js';
import { prewarmDocumentRenderCache } from '../../packages/renderer/dist/index.js';
import { HeadlessCanvasBackend } from '../../packages/renderer/dist/headless.js';
import { decodePngRgba, getPixelAt } from './helpers.js';

function solidPaint(r: number, g: number, b: number, a = 1, opacity = 1): Paint {
  return {
    id: createNodeId(),
    type: 'SOLID',
    visible: true,
    opacity,
    blendMode: 'NORMAL',
    color: { r, g, b, a },
  };
}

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
  };
}

function networkTotalArea(net: VectorNetwork): number {
  let sum = 0;
  for (const r of net.regions) {
    const areas = r.loops.map((l) => Math.abs(computeLoopSignedArea(net, l)));
    if (areas.length === 1) {
      sum += areas[0]!;
    } else {
      const signedSum = r.loops.reduce(
        (acc, l) => acc + computeLoopSignedArea(net, l),
        0
      );
      if (Math.abs(signedSum) > 1e-4) {
        sum += Math.abs(signedSum);
      } else {
        areas.sort((a, b) => b - a);
        sum += areas[0]! - areas.slice(1).reduce((a, b) => a + b, 0);
      }
    }
  }
  return sum;
}

describe('Test E — Pro Vector Editing, Booleans, Warps, & Masks', () => {
  it('executes all 5 Boolean ops (UNION, SUBTRACT, INTERSECT, EXCLUDE, DIVIDE) across standard, self-intersecting, nested holes, collinear, and degenerate sub-1e-6 geometries', async () => {
    const rectA = svgPathToVectorNetwork('M 0 0 L 100 0 L 100 100 L 0 100 Z');
    const rectB = svgPathToVectorNetwork('M 50 0 L 150 0 L 150 100 L 50 100 Z');

    const united = await booleanOperateNetworks([rectA, rectB], 'UNION');
    expect(united).toHaveLength(1);
    expect(networkTotalArea(united[0]!)).toBeCloseTo(15000, 1);

    const subtracted = await booleanOperateNetworks([rectA, rectB], 'SUBTRACT');
    expect(subtracted).toHaveLength(1);
    expect(networkTotalArea(subtracted[0]!)).toBeCloseTo(5000, 1);

    const intersected = await booleanOperateNetworks([rectA, rectB], 'INTERSECT');
    expect(intersected).toHaveLength(1);
    expect(networkTotalArea(intersected[0]!)).toBeCloseTo(5000, 1);

    const excluded = await booleanOperateNetworks([rectA, rectB], 'EXCLUDE');
    expect(excluded).toHaveLength(1);
    expect(networkTotalArea(excluded[0]!)).toBeCloseTo(10000, 1);
    expect(isPointInVectorNetwork(excluded[0]!, { x: 25, y: 50 }, 'evenodd')).toBe(true);
    expect(isPointInVectorNetwork(excluded[0]!, { x: 75, y: 50 }, 'evenodd')).toBe(false);

    // DIVIDE overlapping circles -> 3 regions (left crescent, lens, right crescent)
    const circleBase = shapeNodeToVectorNetwork(
      makeShape('c', 'p', 0, 0, 100, 100, 'ELLIPSE')
    );
    const circleA = transformVectorNetwork(circleBase, translateMatrix(0, 0));
    const circleB = transformVectorNetwork(circleBase, translateMatrix(50, 0));
    const divided = await booleanOperateNetworks([circleA, circleB], 'DIVIDE');
    expect(divided).toHaveLength(3);
    expect(divided.filter((p) => isPointInVectorNetwork(p, { x: 15, y: 50 }, 'evenodd'))).toHaveLength(1);
    expect(divided.filter((p) => isPointInVectorNetwork(p, { x: 75, y: 50 }, 'evenodd'))).toHaveLength(1);
    expect(divided.filter((p) => isPointInVectorNetwork(p, { x: 135, y: 50 }, 'evenodd'))).toHaveLength(1);

    // Self-intersecting figure-8 bowtie
    const fig8 = svgPathToVectorNetwork('M 0 0 L 100 100 L 100 0 L 0 100 Z');
    fig8.regions[0]!.fillRule = 'evenodd';
    const dividedFig8 = await booleanOperateNetworks([fig8], 'DIVIDE');
    expect(dividedFig8).toHaveLength(2);
    expect(networkTotalArea(dividedFig8[0]!)).toBeCloseTo(2500, 1);
    expect(networkTotalArea(dividedFig8[1]!)).toBeCloseTo(2500, 1);

    // Nested donut hole
    const outer = svgPathToVectorNetwork('M 0 0 L 100 0 L 100 100 L 0 100 Z');
    const inner = svgPathToVectorNetwork('M 25 25 L 75 25 L 75 75 L 25 75 Z');
    const [donut] = await booleanOperateNetworks([outer, inner], 'SUBTRACT');
    expect(donut).toBeDefined();
    expect(isPointInVectorNetwork(donut!, { x: 50, y: 50 }, 'evenodd')).toBe(false);
    expect(isPointInVectorNetwork(donut!, { x: 10, y: 10 }, 'evenodd')).toBe(true);

    // Collinear touching edges
    const leftSq = svgPathToVectorNetwork('M 0 0 L 50 0 L 50 50 L 0 50 Z');
    const rightSq = svgPathToVectorNetwork('M 50 0 L 100 0 L 100 50 L 50 50 Z');
    const collinearUnion = await booleanOperateNetworks([leftSq, rightSq], 'UNION');
    expect(collinearUnion).toHaveLength(1);
    expect(getVectorNetworkBounds(collinearUnion[0]!)).toEqual({
      x: 0,
      y: 0,
      width: 100,
      height: 50,
    });
    expect(await booleanOperateNetworks([leftSq, rightSq], 'INTERSECT')).toHaveLength(0);

    // Degenerate sub-1e-6 edge + zero-area triangle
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
    expect(cleanVectorNetwork(subEpsRect).segments).toHaveLength(4);
    const degenerateUnion = await booleanOperateNetworks([subEpsRect, zeroArea], 'UNION');
    expect(degenerateUnion).toHaveLength(1);
    expect(networkTotalArea(degenerateUnion[0]!)).toBeCloseTo(2500, 1);
  });

  it('evaluates non-destructive BOOLEAN_OP via prewarm, renders headlessly, exports SVG, and flattens to editable VECTOR_PATH with undo', async () => {
    const doc = createEmptyDocument('Boolean E2E');
    const store = new DocumentStore(doc);
    const pageId = doc.activePageId;

    const artboard: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: 'art_bool',
        name: 'BooleanArtboard',
        parentId: pageId,
        size: { width: 200, height: 200 },
        fills: [solidPaint(1, 1, 1)],
      }),
      clipContent: true,
      layoutGrids: [],
      isArtboard: true,
    };

    const boolNode: BooleanOpNode = {
      ...createBaseNodeFields('BOOLEAN_OP', {
        id: 'bool_donut',
        name: 'CutoutRing',
        parentId: 'art_bool',
        transform: [1, 0, 0, 1, 40, 40],
        size: { width: 120, height: 120 },
        fills: [solidPaint(0.9, 0.15, 0.15)],
      }),
      booleanOperation: 'SUBTRACT',
    };
    const baseRect = makeShape('bool_outer', 'bool_donut', 0, 0, 120, 120, 'RECTANGLE');
    const holeEllipse = makeShape('bool_hole', 'bool_donut', 30, 30, 60, 60, 'ELLIPSE');

    store.dispatch({
      txId: createNodeId(),
      actor: 'human',
      label: 'Create non-destructive boolean',
      ops: [
        { op: 'create_node', parentId: pageId, node: artboard },
        { op: 'create_node', parentId: 'art_bool', node: boolNode },
        { op: 'create_node', parentId: 'bool_donut', node: baseRect },
        { op: 'create_node', parentId: 'bool_donut', node: holeEllipse },
      ],
    });

    const cache = new TransientRenderCache<unknown>();
    const evaluatedNet = await evaluateBooleanNode(store.getState(), 'bool_donut', cache);
    expect(evaluatedNet).not.toBeNull();
    expect(isPointInVectorNetwork(evaluatedNet!, { x: 60, y: 60 }, 'evenodd')).toBe(false);
    expect(isPointInVectorNetwork(evaluatedNet!, { x: 15, y: 15 }, 'evenodd')).toBe(true);

    await prewarmDocumentRenderCache(store.getState(), cache, { pageId });

    const backend = new HeadlessCanvasBackend();
    const shot = await backend.captureRegion({
      doc: store.getState(),
      pageId,
      target: 'ARTBOARD',
      nodeId: 'art_bool',
      scale: 1,
      format: 'png',
    });
    const img = await decodePngRgba(shot.buffer);
    // Ring corner (50, 50) -> red; cutout center (100, 100) -> white artboard background
    const ringPx = getPixelAt(img, 50, 50);
    const holePx = getPixelAt(img, 100, 100);
    expect(ringPx[0]).toBeGreaterThan(190);
    expect(ringPx[1]).toBeLessThan(80);
    expect(holePx[0]).toBeGreaterThan(235);
    expect(holePx[1]).toBeGreaterThan(235);
    expect(holePx[2]).toBeGreaterThan(235);

    const svgReport = await exportNodesToSvgWithReportAsync(store.getState(), ['art_bool'], {
      cache,
    });
    expect(svgReport.svg).toContain('<path');
    expect(svgReport.svg).toContain('fill-rule="evenodd"');

    // Convert BOOLEAN_OP -> editable VECTOR_PATH
    const curBool = store.getNode('bool_donut') as BooleanOpNode;
    const flattenedId = createNodeId();
    const flattenedNode: VectorPathNode = {
      ...createBaseNodeFields('VECTOR_PATH', {
        id: flattenedId,
        name: `${curBool.name} Path`,
        parentId: 'art_bool',
        transform: [...curBool.transform],
        size: { ...curBool.size },
        fills: [...curBool.fills],
        strokes: [...curBool.strokes],
      }),
      network: evaluatedNet!,
      fillRule: 'evenodd',
      isCompoundPath: evaluatedNet!.regions.some((r) => r.loops.length > 1),
    };

    const flattenRes = store.dispatch({
      txId: createNodeId(),
      actor: 'human',
      label: 'Flatten Boolean to VectorPath',
      ops: [
        { op: 'delete_node', nodeId: 'bool_donut' },
        { op: 'create_node', parentId: 'art_bool', node: flattenedNode },
      ],
    });
    expect(flattenRes.ok).toBe(true);
    expect(store.getNode(flattenedId)?.type).toBe('VECTOR_PATH');
    expect(store.getNode('bool_donut')).toBeUndefined();

    // Undo restores non-destructive BOOLEAN_OP and its children
    expect(store.undo().ok).toBe(true);
    expect(store.getNode('bool_donut')?.type).toBe('BOOLEAN_OP');
    expect(store.getNode('bool_hole')?.type).toBe('SHAPE');
  });

  it('supports Pen/Bezier vertex editing, handle mirroring, join/disconnect, reverse, simplify, smooth, offset, stroke outline, compound paths, distributeAlongPath, and lattice warp', async () => {
    // 1. De Casteljau insertVertexOnSegment + deleteVertexPreserveShape
    const curveNet = svgPathToVectorNetwork('M 0 0 C 0 100 100 100 100 0');
    const split = insertVertexOnSegment(curveNet, curveNet.segments[0]!.id, 0.5);
    expect(split.vertices).toHaveLength(3);
    expect(split.segments).toHaveLength(2);
    const midV = split.vertices[2]!;
    expect(midV.x).toBeCloseTo(50, 4);
    expect(midV.y).toBeCloseTo(75, 4);
    const restored = deleteVertexPreserveShape(split, midV.id);
    expect(restored.vertices).toHaveLength(2);
    expect(pointToVectorNetworkDistance(restored, { x: 50, y: 75 })).toBeLessThan(1e-3);

    // 2. setVertexHandleMirroring, disconnectVertex, joinVertices, reverseVectorNetwork
    const twoSeg: VectorNetwork = {
      vertices: [
        { id: 'v0', x: 0, y: 0, handleMirroring: 'NONE' },
        { id: 'v1', x: 50, y: 0, handleMirroring: 'NONE' },
        { id: 'v2', x: 100, y: 0, handleMirroring: 'NONE' },
      ],
      segments: [
        { id: 's0', start: 'v0', end: 'v1', tangentEnd: { x: -20, y: -10 } },
        { id: 's1', start: 'v1', end: 'v2', tangentStart: { x: 40, y: 0 } },
      ],
      regions: [],
    };
    const mirrored = setVertexHandleMirroring(twoSeg, 'v1', 'ANGLE_AND_LENGTH');
    expect(mirrored.segments[0]!.tangentEnd!.x).toBeCloseTo(
      -mirrored.segments[1]!.tangentStart!.x,
      6
    );
    const disc = disconnectVertex(twoSeg, 'v1', 's1');
    expect(disc.vertices).toHaveLength(4);
    const rejoined = joinVertices(disc, 'v1', disc.vertices[3]!.id);
    expect(rejoined.vertices).toHaveLength(3);

    const closedSquare = svgPathToVectorNetwork('M 0 0 L 80 0 L 80 80 L 0 80 Z');
    const areaOrig = computeLoopSignedArea(
      closedSquare,
      closedSquare.regions[0]!.loops[0]!
    );
    const revSquare = reverseVectorNetwork(closedSquare);
    const areaRev = computeLoopSignedArea(
      revSquare,
      revSquare.regions[0]!.loops[0]!
    );
    expect(areaRev).toBeCloseTo(-areaOrig, 4);

    // 3. simplifyVectorNetwork + smoothVectorNetwork
    const noisyPts = Array.from({ length: 15 }, (_, i) => ({
      id: `nv_${i}`,
      x: i * 10,
      y: i === 0 || i === 14 ? 0 : i % 2 === 0 ? 0.25 : -0.25,
      handleMirroring: 'NONE' as const,
    }));
    const noisyLine: VectorNetwork = {
      vertices: noisyPts,
      segments: noisyPts.slice(0, -1).map((_, i) => ({
        id: `ns_${i}`,
        start: `nv_${i}`,
        end: `nv_${i + 1}`,
      })),
      regions: [],
    };
    const simplified = simplifyVectorNetwork(noisyLine, 1.0);
    expect(simplified.vertices).toHaveLength(2);
    const smoothed = smoothVectorNetwork(closedSquare, 1, 0.5);
    expect(smoothed.segments.every((s) => s.tangentStart && s.tangentEnd)).toBe(true);

    // 4. offsetVectorNetwork + outlineStrokeToVectorNetwork (with widthProfile)
    const outward = await offsetVectorNetwork(closedSquare, 10, 'miter', 4);
    expect(getVectorNetworkBounds(outward)).toEqual({
      x: -10,
      y: -10,
      width: 100,
      height: 100,
    });
    const line: VectorNetwork = {
      vertices: [
        { id: 'l0', x: 0, y: 0, handleMirroring: 'NONE' },
        { id: 'l1', x: 100, y: 0, handleMirroring: 'NONE' },
      ],
      segments: [{ id: 'ls0', start: 'l0', end: 'l1' }],
      regions: [],
    };
    const varOutlined = await outlineStrokeToVectorNetwork(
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
    expect(getVectorNetworkBounds(varOutlined).height).toBeCloseTo(30, 1);

    // 5. Compound path + distributeAlongPath + lattice applyWarpModifier
    const innerSq = svgPathToVectorNetwork('M 20 20 L 60 20 L 60 60 L 20 60 Z');
    const compound = createCompoundPath([closedSquare, innerSq]);
    expect(compound.regions[0]!.loops).toHaveLength(2);
    expect(isPointInVectorNetwork(compound, { x: 40, y: 40 }, 'evenodd')).toBe(false);
    const released = releaseCompoundPath(compound);
    expect(released).toHaveLength(2);

    const dot = svgPathToVectorNetwork('M -4 -4 L 4 -4 L 4 4 L -4 4 Z');
    const guide = svgPathToVectorNetwork('M 0 0 L 100 0 L 100 100');
    const distributed = distributeAlongPath(dot, guide, {
      count: 5,
      alignRotation: true,
      spacingMode: 'EVEN',
    });
    expect(distributed).toHaveLength(5);
    expect(decomposeMatrix(distributed[4]!.matrix).rotation).toBeCloseTo(Math.PI / 2, 4);

    const latticePts = [];
    for (let r = 0; r <= 2; r += 1) {
      for (let c = 0; c <= 2; c += 1) {
        let x = c / 2;
        let y = r / 2;
        if (c === 1 && r === 0) y = -0.25;
        latticePts.push({ x, y });
      }
    }
    const warped = applyWarpModifier(closedSquare, {
      kind: 'FREEFORM_LATTICE',
      cols: 2,
      rows: 2,
      controlPoints: latticePts,
      intensity: 1,
    });
    expect(getVectorNetworkBounds(warped).y).toBeCloseTo(-20, 1);
    expect(warped.segments.some((s) => s.tangentStart || s.tangentEnd)).toBe(true);
  });

  it('renders ALPHA, OUTLINE, and LUMINANCE masks accurately in HeadlessCanvasBackend and roundtrips SVG', async () => {
    const doc = createEmptyDocument('Mask Parity');
    const store = new DocumentStore(doc);
    const pageId = doc.activePageId;

    const artboard: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: 'mask_art',
        name: 'MaskArt',
        parentId: pageId,
        size: { width: 360, height: 140 },
        fills: [solidPaint(0.96, 0.96, 0.98)],
      }),
      clipContent: true,
      layoutGrids: [],
      isArtboard: true,
    };

    const makeMaskGroup = (
      gid: string,
      x: number,
      maskType: 'ALPHA' | 'OUTLINE' | 'LUMINANCE',
      maskColor: [number, number, number],
      contentColor: [number, number, number]
    ): [GroupNode, ShapeNode, ShapeNode] => {
      const grp: GroupNode = {
        ...createBaseNodeFields('GROUP', {
          id: gid,
          name: `${maskType}Group`,
          parentId: 'mask_art',
          transform: [1, 0, 0, 1, x, 20],
          size: { width: 100, height: 100 },
        }),
      };
      const mask: ShapeNode = {
        ...createBaseNodeFields('SHAPE', {
          id: `${gid}_mask`,
          name: `${maskType}Mask`,
          parentId: gid,
          isMask: true,
          maskType,
          size: { width: 80, height: 80 },
          fills: [solidPaint(maskColor[0], maskColor[1], maskColor[2], 1, 1)],
        }),
        shapeKind: 'ELLIPSE',
      };
      const content: ShapeNode = {
        ...createBaseNodeFields('SHAPE', {
          id: `${gid}_content`,
          name: `${maskType}Content`,
          parentId: gid,
          size: { width: 100, height: 100 },
          fills: [solidPaint(contentColor[0], contentColor[1], contentColor[2])],
        }),
        shapeKind: 'RECTANGLE',
      };
      return [grp, mask, content];
    };

    const [aGrp, aMask, aCont] = makeMaskGroup('g_alpha', 10, 'ALPHA', [0, 0, 0], [0.1, 0.35, 0.9]);
    const [oGrp, oMask, oCont] = makeMaskGroup('g_outline', 130, 'OUTLINE', [1, 1, 1], [0.9, 0.25, 0.2]);
    const [lGrp, lMask, lCont] = makeMaskGroup('g_lum', 250, 'LUMINANCE', [0.5, 0.5, 0.5], [0.1, 0.8, 0.3]);

    store.dispatch({
      txId: createNodeId(),
      actor: 'human',
      label: 'Create mask test groups',
      ops: [
        { op: 'create_node', parentId: pageId, node: artboard },
        { op: 'create_node', parentId: 'mask_art', node: aGrp },
        { op: 'create_node', parentId: aGrp.id, node: aMask },
        { op: 'create_node', parentId: aGrp.id, node: aCont },
        { op: 'create_node', parentId: 'mask_art', node: oGrp },
        { op: 'create_node', parentId: oGrp.id, node: oMask },
        { op: 'create_node', parentId: oGrp.id, node: oCont },
        { op: 'create_node', parentId: 'mask_art', node: lGrp },
        { op: 'create_node', parentId: lGrp.id, node: lMask },
        { op: 'create_node', parentId: lGrp.id, node: lCont },
      ],
    });

    const backend = new HeadlessCanvasBackend();
    const shot = await backend.captureRegion({
      doc: store.getState(),
      pageId,
      target: 'ARTBOARD',
      nodeId: 'mask_art',
      scale: 1,
      format: 'png',
    });
    const img = await decodePngRgba(shot.buffer);

    // ALPHA: center (50, 60) -> blue; corner outside ellipse (12, 22) -> near-white background
    const alphaCenter = getPixelAt(img, 50, 60);
    const alphaCorner = getPixelAt(img, 12, 22);
    expect(alphaCenter[2]).toBeGreaterThan(180);
    expect(alphaCenter[0]).toBeLessThan(80);
    expect(alphaCorner[0]).toBeGreaterThan(230);

    // OUTLINE: center (170, 60) -> red; corner outside ellipse (132, 22) -> near-white
    const outlineCenter = getPixelAt(img, 170, 60);
    const outlineCorner = getPixelAt(img, 132, 22);
    expect(outlineCenter[0]).toBeGreaterThan(190);
    expect(outlineCenter[1]).toBeLessThan(100);
    expect(outlineCorner[0]).toBeGreaterThan(230);

    // LUMINANCE (50% grey mask over green): partially attenuated green in center, near-white outside
    const lumCenter = getPixelAt(img, 290, 60);
    const lumCorner = getPixelAt(img, 252, 22);
    expect(lumCenter[1]).toBeGreaterThan(lumCenter[0] + 40);
    expect(lumCorner[0]).toBeGreaterThan(230);

    // SVG export & import roundtrip preserves masks/clips
    const { svg } = await exportNodesToSvgWithReportAsync(store.getState(), ['mask_art']);
    expect(svg).toContain('<mask');
    expect(svg).toContain('<clipPath');
    expect(svg).toContain('mask-type="luminance"');

    const reimported = importSvgToNodes(svg);
    const maskNodes = reimported.nodes.filter((n) => n.isMask);
    expect(maskNodes.length).toBeGreaterThanOrEqual(2);
  });
});
