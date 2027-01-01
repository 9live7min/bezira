import {
  cloneDocument,
  createBaseNodeFields,
  createNodeId,
  DocumentStore,
  SceneNodeSchema,
  TransientRenderCache,
  type NodeGraphNode,
  type SceneNode,
  type ShapeNode,
  type VisualNodeGraph,
} from '@vector/core-doc';
import { describe, expect, it } from 'vitest';
import {
  clearDefaultNodeMemoCache,
  convertNodeGraphToEditableLayersOps,
  createNodeMemoCache,
  createVariationInsertionOps,
  evaluateVisualNodeGraph,
  exportNodeGraphJson,
  getNodeGraphTemplate,
  importNodeGraphJson,
  interpolateExplorationVariations,
  listNodeGraphTemplates,
  mutateExplorationVariation,
  NODE_CATALOG,
  NODE_GRAPH_TEMPLATES,
  runLocalExplorationBatch,
  validateNodeGraph,
} from '../index.js';

function assertAllValidSceneNodes(nodes: readonly SceneNode[]): void {
  expect(nodes.length).toBeGreaterThan(0);
  for (const node of nodes) {
    const parsed = SceneNodeSchema.safeParse(node);
    if (!parsed.success) {
      throw new Error(
        `Invalid SceneNode (${node.id}): ${parsed.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')}`
      );
    }
  }
}

describe('@vector/node-graph', () => {
  it('registers all Section 14 node types and 4 built-in templates', () => {
    const expectedOps = [
      // Inputs
      'Number',
      'Vec2',
      'Color',
      'Seed',
      'CurveRamp',
      'ImageInput',
      'DocLayerRef',
      'TimeIndex',
      // Math/Logic
      'MathOp',
      'Trigonometry',
      'MapRange',
      'Noise1D',
      'Noise2D',
      'RandomRange',
      'Switch',
      'CombineVec2',
      // Geometry
      'PrimitiveShape',
      'Transform',
      'RepeatLinear',
      'RepeatRadial',
      'RepeatGrid',
      'BooleanOp',
      'PathOffset',
      'PathSample',
      'FlowStreamlines',
      'Voronoi',
      'Lissajous',
      'Warp',
      // Style/Output
      'SetFill',
      'SetStroke',
      'ColorRamp',
      'GradientArt',
      'PrintTexture',
      'SceneOutput',
      // Organization
      'Subgraph',
      'GroupFrame',
    ];
    for (const op of expectedOps) {
      expect(NODE_CATALOG[op]).toBeDefined();
    }
    expect(NODE_GRAPH_TEMPLATES.length).toBe(4);
    expect(listNodeGraphTemplates().map((t) => t.name)).toEqual([
      'Radial Kinetic Ring',
      'Voronoi Mosaic',
      'Flow Field Streamlines',
      'Swiss Noise Grid',
    ]);
  });

  it('detects cycles (CYCLE), socket type mismatches (TYPE_MISMATCH), missing nodes, and missing output via Kahn sort', () => {
    // 1. Cycle detection
    const cyclicGraph: VisualNodeGraph = {
      nodes: [
        { id: 'a', op: 'MathOp', position: { x: 0, y: 0 }, inputs: {} },
        { id: 'b', op: 'MathOp', position: { x: 120, y: 0 }, inputs: {} },
        { id: 'out', op: 'SceneOutput', position: { x: 240, y: 0 }, inputs: {} },
      ],
      edges: [
        { id: 'e1', fromNode: 'a', fromPort: 'result', toNode: 'b', toPort: 'a' },
        { id: 'e2', fromNode: 'b', fromPort: 'result', toNode: 'a', toPort: 'b' },
      ],
    };
    const cycleRes = validateNodeGraph(cyclicGraph);
    expect(cycleRes.ok).toBe(false);
    expect(cycleRes.errors.some((e) => e.code === 'CYCLE')).toBe(true);
    expect(cycleRes.order).not.toContain('a');
    expect(cycleRes.order).not.toContain('b');

    // 2. Socket type mismatch (COLOR -> NUMBER, NUMBER -> SHAPE_LIST)
    const mismatchGraph: VisualNodeGraph = {
      nodes: [
        { id: 'c', op: 'Color', position: { x: 0, y: 0 }, inputs: {} },
        { id: 'n', op: 'Number', position: { x: 0, y: 100 }, inputs: { value: 5 } },
        { id: 'm', op: 'MathOp', position: { x: 150, y: 0 }, inputs: {} },
        { id: 'out', op: 'SceneOutput', position: { x: 300, y: 0 }, inputs: {} },
      ],
      edges: [
        { id: 'e_bad_1', fromNode: 'c', fromPort: 'color', toNode: 'm', toPort: 'a' },
        { id: 'e_bad_2', fromNode: 'n', fromPort: 'value', toNode: 'out', toPort: 'shapes' },
      ],
    };
    const mismatchRes = validateNodeGraph(mismatchGraph);
    expect(mismatchRes.ok).toBe(false);
    const typeErrors = mismatchRes.errors.filter((e) => e.code === 'TYPE_MISMATCH');
    expect(typeErrors.length).toBe(2);

    // 3. Missing node & Missing output
    const missingGraph: VisualNodeGraph = {
      nodes: [{ id: 'p', op: 'PrimitiveShape', position: { x: 0, y: 0 }, inputs: {} }],
      edges: [
        { id: 'e_miss', fromNode: 'p', fromPort: 'path', toNode: 'ghost', toPort: 'shapes' },
      ],
    };
    const missingRes = validateNodeGraph(missingGraph);
    expect(missingRes.ok).toBe(false);
    expect(missingRes.errors.some((e) => e.code === 'MISSING_NODE')).toBe(true);
    expect(missingRes.errors.some((e) => e.code === 'MISSING_OUTPUT')).toBe(true);

    // 4. Valid topological order
    const tpl = getNodeGraphTemplate('radial-kinetic-ring')!;
    const validRes = validateNodeGraph(tpl.graph);
    expect(validRes.ok).toBe(true);
    expect(validRes.errors).toEqual([]);
    expect(validRes.order.indexOf('n_prim')).toBeLessThan(
      validRes.order.indexOf('n_radial')
    );
    expect(validRes.order.indexOf('n_fill')).toBeLessThan(
      validRes.order.indexOf('n_out')
    );
  });

  it('performs incremental per-node memoization on downstream parameter tweak and stores output in TransientRenderCache', async () => {
    clearDefaultNodeMemoCache();
    const memoCache = createNodeMemoCache();
    const renderCache = new TransientRenderCache<SceneNode[]>();

    const graph: VisualNodeGraph = {
      nodes: [
        { id: 'inc_seed', op: 'Seed', position: { x: 0, y: 0 }, inputs: { value: 42 } },
        {
          id: 'inc_vor',
          op: 'Voronoi',
          position: { x: 200, y: 0 },
          inputs: { sites: 14, width: 300, height: 300 },
        },
        {
          id: 'inc_color',
          op: 'Color',
          position: { x: 200, y: 150 },
          inputs: { color: { r: 0.9, g: 0.2, b: 0.3, a: 1 } },
        },
        {
          id: 'inc_fill',
          op: 'SetFill',
          position: { x: 400, y: 50 },
          inputs: { opacity: 0.8 },
        },
        {
          id: 'inc_out',
          op: 'SceneOutput',
          position: { x: 600, y: 50 },
          inputs: { name: 'Output' },
        },
      ],
      edges: [
        { id: 'ie1', fromNode: 'inc_seed', fromPort: 'seed', toNode: 'inc_vor', toPort: 'seed' },
        { id: 'ie2', fromNode: 'inc_vor', fromPort: 'shapes', toNode: 'inc_fill', toPort: 'shapes' },
        { id: 'ie3', fromNode: 'inc_color', fromPort: 'color', toNode: 'inc_fill', toPort: 'color' },
        { id: 'ie4', fromNode: 'inc_fill', fromPort: 'shapes', toNode: 'inc_out', toPort: 'shapes' },
      ],
    };

    // First evaluation: all 5 nodes evaluated, stored in TransientRenderCache
    const res1 = await evaluateVisualNodeGraph(graph, {
      seed: 42,
      cache: renderCache,
      nodeId: 'ng_node_1',
      memoCache,
    });
    assertAllValidSceneNodes(res1.nodes);
    expect(res1.stats.evaluatedNodes).toBe(5);
    expect(res1.stats.cacheHits).toBe(0);
    expect(renderCache.stats().entries).toBe(1);

    // Exact same evaluation hits TransientRenderCache directly
    const resHit = await evaluateVisualNodeGraph(graph, {
      seed: 42,
      cache: renderCache,
      nodeId: 'ng_node_1',
      memoCache,
    });
    expect(resHit.nodes).toBe(res1.nodes);
    expect(renderCache.stats().hits).toBe(1);

    // Tweak ONLY a downstream parameter (SetFill opacity & Color):
    // Upstream Seed + Voronoi MUST hit memoCache (cacheHits >= 2), while downstream re-evaluates!
    const tweaked = cloneDocument(graph);
    tweaked.nodes[2]!.inputs.color = { r: 0.1, g: 0.8, b: 0.5, a: 1 };
    tweaked.nodes[3]!.inputs.opacity = 0.55;

    const res2 = await evaluateVisualNodeGraph(tweaked, {
      seed: 42,
      cache: renderCache,
      nodeId: 'ng_node_1',
      memoCache,
    });
    assertAllValidSceneNodes(res2.nodes);
    expect(res2.stats.cacheHits).toBeGreaterThanOrEqual(2);
    expect(res2.stats.evaluatedNodes).toBe(3); // inc_color, inc_fill, inc_out
    expect(res2.nodes[0]!.opacity).toBeCloseTo(0.55, 4);
  });

  it('executes nested Subgraph nodes and math/geometry/boolean/path ops cleanly', async () => {
    const graphWithSubgraph: VisualNodeGraph = {
      subgraphs: {
        starBurst: {
          nodes: [
            {
              id: 'sg_count',
              op: 'Number',
              position: { x: 0, y: 0 },
              inputs: { name: 'count', value: 6 },
              exposed: true,
            },
            {
              id: 'sg_prim',
              op: 'PrimitiveShape',
              position: { x: 160, y: 0 },
              inputs: { shapeKind: 'POLYGON', width: 40, height: 40, pointCount: 6 },
            },
            {
              id: 'sg_rep',
              op: 'RepeatRadial',
              position: { x: 340, y: 0 },
              inputs: { radius: 90, center: { x: 200, y: 200 } },
            },
          ],
          edges: [
            { id: 'sge1', fromNode: 'sg_prim', fromPort: 'path', toNode: 'sg_rep', toPort: 'shapes' },
            { id: 'sge2', fromNode: 'sg_count', fromPort: 'value', toNode: 'sg_rep', toPort: 'count' },
          ],
        },
      },
      nodes: [
        {
          id: 'main_count',
          op: 'MathOp',
          position: { x: 0, y: 0 },
          inputs: { operator: 'ADD', a: 4, b: 4 },
        },
        {
          id: 'main_sub',
          op: 'Subgraph',
          position: { x: 200, y: 0 },
          inputs: { subgraphId: 'starBurst', params: { count: 8 } },
        },
        {
          id: 'main_stroke',
          op: 'SetStroke',
          position: { x: 400, y: 0 },
          inputs: { weight: 2, color: { r: 0.1, g: 0.15, b: 0.25, a: 1 } },
        },
        {
          id: 'main_out',
          op: 'SceneOutput',
          position: { x: 600, y: 0 },
          inputs: { name: 'Subgraph Out' },
        },
      ],
      edges: [
        { id: 'me1', fromNode: 'main_count', fromPort: 'result', toNode: 'main_sub', toPort: 'value' },
        { id: 'me2', fromNode: 'main_sub', fromPort: 'shapes', toNode: 'main_stroke', toPort: 'shapes' },
        { id: 'me3', fromNode: 'main_stroke', fromPort: 'shapes', toNode: 'main_out', toPort: 'shapes' },
      ],
    };

    const validation = validateNodeGraph(graphWithSubgraph);
    expect(validation.ok).toBe(true);

    const res = await evaluateVisualNodeGraph(graphWithSubgraph, {
      exposedParams: { count: 10 },
    });
    assertAllValidSceneNodes(res.nodes);
    expect(res.nodes.length).toBe(10);
    expect(res.nodes[0]!.strokes[0]!.weight).toBe(2);
  });

  it('evaluates BooleanOp, PathOffset, PathSample, DocLayerRef, CurveRamp, and Lissajous', async () => {
    const store = new DocumentStore();
    const pageId = store.getState().activePageId;
    const refRect: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'ref_rect_1',
        name: 'Ref Rect',
        parentId: pageId,
        size: { width: 60, height: 60 },
      }),
      shapeKind: 'RECTANGLE',
    };
    store.dispatch({
      txId: 'add_ref',
      actor: 'human',
      label: 'Add Ref Shape',
      ops: [{ op: 'create_node', parentId: pageId, node: refRect }],
    });

    const opsGraph: VisualNodeGraph = {
      nodes: [
        { id: 'doc_ref', op: 'DocLayerRef', position: { x: 0, y: 0 }, inputs: { targetNodeId: 'ref_rect_1' } },
        { id: 'circ', op: 'PrimitiveShape', position: { x: 0, y: 120 }, inputs: { shapeKind: 'ELLIPSE', width: 60, height: 60, center: { x: 40, y: 40 } } },
        { id: 'bool', op: 'BooleanOp', position: { x: 200, y: 40 }, inputs: { operation: 'UNION' } },
        { id: 'offset', op: 'PathOffset', position: { x: 380, y: 40 }, inputs: { delta: 4, join: 'round' } },
        { id: 'liss', op: 'Lissajous', position: { x: 200, y: 200 }, inputs: { freqX: 2, freqY: 3, samples: 120, width: 240, height: 240 } },
        { id: 'sample', op: 'PathSample', position: { x: 560, y: 120 }, inputs: { count: 8, alignRotation: true } },
        { id: 'out', op: 'SceneOutput', position: { x: 760, y: 120 }, inputs: { name: 'Ops Out' } },
      ],
      edges: [
        { id: 'oe1', fromNode: 'doc_ref', fromPort: 'shapes', toNode: 'bool', toPort: 'a' },
        { id: 'oe2', fromNode: 'circ', fromPort: 'shapes', toNode: 'bool', toPort: 'b' },
        { id: 'oe3', fromNode: 'bool', fromPort: 'path', toNode: 'offset', toPort: 'path' },
        { id: 'oe4', fromNode: 'offset', fromPort: 'shapes', toNode: 'sample', toPort: 'shapes' },
        { id: 'oe5', fromNode: 'liss', fromPort: 'path', toNode: 'sample', toPort: 'guide' },
        { id: 'oe6', fromNode: 'sample', fromPort: 'shapes', toNode: 'out', toPort: 'shapes' },
      ],
    };

    const res = await evaluateVisualNodeGraph(opsGraph, {
      doc: store.getState(),
      width: 300,
      height: 300,
    });
    assertAllValidSceneNodes(res.nodes);
    expect(res.nodes.length).toBe(8);
  });

  it('evaluates all 4 built-in templates into valid SceneNode[]', async () => {
    for (const tpl of NODE_GRAPH_TEMPLATES) {
      const validation = validateNodeGraph(tpl.graph);
      expect(validation.ok).toBe(true);

      const res = await evaluateVisualNodeGraph(tpl.graph, {
        exposedParams: tpl.exposedParams,
        seed: tpl.seed,
        width: tpl.width,
        height: tpl.height,
      });
      assertAllValidSceneNodes(res.nodes);

      // Deterministic check
      const resRepeat = await evaluateVisualNodeGraph(tpl.graph, {
        exposedParams: tpl.exposedParams,
        seed: tpl.seed,
        width: tpl.width,
        height: tpl.height,
      });
      expect(resRepeat.nodes).toEqual(res.nodes);
    }
  });

  it('supports convertNodeGraphToEditableLayersOps + undo and JSON roundtrip', async () => {
    const tpl = getNodeGraphTemplate('radial-kinetic-ring')!;
    const json = exportNodeGraphJson(tpl.graph);
    const imported = importNodeGraphJson(json);
    expect(imported).toEqual(tpl.graph);

    const store = new DocumentStore();
    const pageId = store.getState().activePageId;
    const ngNode: NodeGraphNode = {
      ...createBaseNodeFields('NODE_GRAPH', {
        id: 'ng_layer_1',
        name: 'Radial Ring Graph',
        parentId: pageId,
        size: { width: tpl.width, height: tpl.height },
      }),
      graph: imported,
      exposedParams: { ringCount: 12 },
      seed: tpl.seed,
    };

    store.dispatch({
      txId: 'add_ng',
      actor: 'human',
      label: 'Add NodeGraph Layer',
      ops: [{ op: 'create_node', parentId: pageId, node: ngNode }],
    });

    // Convert replacing original NODE_GRAPH node
    const ops = await convertNodeGraphToEditableLayersOps(
      store.getState(),
      ngNode.id,
      { keepGraphInstance: false }
    );
    expect(ops.length).toBe(14); // 1 group + 12 ring shapes + 1 delete_node

    const convRes = store.dispatch({
      txId: 'conv_ng',
      actor: 'human',
      label: 'Convert NodeGraph to Editable Layers',
      ops,
    });
    expect(convRes.ok).toBe(true);

    const stateAfter = store.getState();
    expect(stateAfter.nodes[ngNode.id]).toBeUndefined();
    const pageChildren = stateAfter.nodes[pageId]!.childIds;
    expect(pageChildren.length).toBe(1);
    const group = stateAfter.nodes[pageChildren[0]!]!;
    expect(group.type).toBe('GROUP');
    expect(group.childIds.length).toBe(12);

    // Undo cleanly restores NODE_GRAPH node
    const undoRes = store.undo();
    expect(undoRes.ok).toBe(true);
    expect(store.getState().nodes[ngNode.id]?.type).toBe('NODE_GRAPH');
  });

  it('runs deterministic Local Exploration batches (GRID, RANDOM, LATIN_HYPERCUBE), mutation, interpolation, and insertion', async () => {
    const batch1 = await runLocalExplorationBatch({
      target: {
        kind: 'PROCEDURAL',
        generatorType: 'voronoi',
        baseParams: { sites: 16, inset: 0.05 },
        width: 320,
        height: 320,
      },
      ranges: [
        { key: 'sites', min: 10, max: 30 },
        { key: 'inset', min: 0.02, max: 0.25 },
      ],
      seedStart: 500,
      count: 6,
      mode: 'LATIN_HYPERCUBE',
    });

    const batch2 = await runLocalExplorationBatch({
      target: {
        kind: 'PROCEDURAL',
        generatorType: 'voronoi',
        baseParams: { sites: 16, inset: 0.05 },
        width: 320,
        height: 320,
      },
      ranges: [
        { key: 'sites', min: 10, max: 30 },
        { key: 'inset', min: 0.02, max: 0.25 },
      ],
      seedStart: 500,
      count: 6,
      mode: 'LATIN_HYPERCUBE',
    });

    expect(batch1.variations.length).toBe(6);
    expect(batch1.variations).toEqual(batch2.variations);
    for (const v of batch1.variations) {
      assertAllValidSceneNodes(v.nodes);
      expect(v.summary.count).toBe(v.nodes.length);
    }

    // NODE_GRAPH exploration batch (GRID mode)
    const tpl = getNodeGraphTemplate('swiss-noise-grid')!;
    const ngBatch = await runLocalExplorationBatch({
      target: {
        kind: 'NODE_GRAPH',
        graph: tpl.graph,
        baseParams: tpl.exposedParams,
        width: tpl.width,
        height: tpl.height,
      },
      ranges: [
        { key: 'cols', values: [3, 4, 5] },
        { key: 'jitter', min: 0, max: 16 },
      ],
      seedStart: 100,
      count: 4,
      mode: 'GRID',
    });
    expect(ngBatch.variations.length).toBe(4);
    for (const v of ngBatch.variations) {
      assertAllValidSceneNodes(v.nodes);
    }

    // Mutate & Interpolate
    const mutated = await mutateExplorationVariation(
      batch1.variations[0]!,
      0.3,
      999
    );
    expect(mutated.seed).toBe(999);
    assertAllValidSceneNodes(mutated.nodes);

    const interp = await interpolateExplorationVariations(
      batch1.variations[0]!,
      batch1.variations[5]!,
      0.5
    );
    assertAllValidSceneNodes(interp.nodes);

    // Insert variation into DocumentStore
    const store = new DocumentStore();
    const pageId = store.getState().activePageId;
    const insertOps = createVariationInsertionOps(
      store.getState(),
      pageId,
      ngBatch.variations[0]!,
      { x: 120, y: 80 }
    );
    expect(insertOps.length).toBe(1);
    const insRes = store.dispatch({
      txId: `ins_${createNodeId()}`,
      actor: 'human',
      label: 'Insert Exploration Variation',
      ops: insertOps,
    });
    expect(insRes.ok).toBe(true);
    expect(store.getState().nodes[pageId]!.childIds.length).toBe(1);
  });
});
