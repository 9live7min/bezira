import { describe, expect, it, vi } from 'vitest';
import {
  createBaseNodeFields,
  createEmptyDocument,
  cloneDocument,
  DocumentStore,
  TransientRenderCache,
  validateDocumentState,
  validateSceneNode,
  validateTransaction,
  AiAnnotationItemSchema,
  type AiAnnotationItem,
  type BooleanOpNode,
  type ComponentNode,
  type ComponentSetNode,
  type DocChangeEvent,
  type FrameNode,
  type GroupNode,
  type ImageNode,
  type InstanceNode,
  type NodeGraphNode,
  type PageNode,
  type ProceduralNode,
  type SceneNode,
  type SectionNode,
  type ShapeNode,
  type TextNode,
  type VectorPathNode,
} from '../index.js';

function makeRectShape(
  id: string,
  parentId: string,
  name = 'Rect'
): ShapeNode {
  return {
    ...createBaseNodeFields('SHAPE', {
      id,
      parentId,
      name,
      size: { width: 120, height: 80 },
      transform: [1, 0, 0, 1, 10, 20],
      transformOrigin: { x: 0.5, y: 0.5 },
      fills: [
        {
          id: 'fill_1',
          type: 'SOLID',
          visible: true,
          opacity: 1,
          blendMode: 'NORMAL',
          color: { r: 0.2, g: 0.5, b: 0.9, a: 1 },
        },
      ],
    }),
    shapeKind: 'RECTANGLE',
    cornerRadii: [8, 8, 8, 8],
    cornerSmoothing: 0.6,
  };
}

function makeFrame(id: string, parentId: string, name = 'Frame'): FrameNode {
  return {
    ...createBaseNodeFields('FRAME', {
      id,
      parentId,
      name,
      size: { width: 400, height: 300 },
    }),
    clipContent: true,
    isArtboard: true,
    layoutGrids: [
      {
        id: 'grid_1',
        pattern: 'COLUMNS',
        visible: true,
        color: { r: 1, g: 0, b: 0, a: 0.1 },
        sectionSize: 64,
        gutterSize: 16,
        offset: 24,
        count: 4,
        alignment: 'STRETCH',
      },
    ],
    autoLayout: {
      mode: 'WRAP',
      primaryAxisSizingMode: 'FIXED',
      counterAxisSizingMode: 'AUTO',
      primaryAxisAlignItems: 'MIN',
      counterAxisAlignItems: 'CENTER',
      paddingTop: 12,
      paddingRight: 12,
      paddingBottom: 12,
      paddingLeft: 12,
      itemSpacing: 8,
      counterAxisSpacing: 16,
      strokesIncludedInLayout: false,
    },
  };
}

describe('@vector/core-doc schemas & factory', () => {
  it('creates a valid empty document and clones cleanly', () => {
    const doc = createEmptyDocument('Poster Alpha');
    expect(doc.formatVersion).toBe('1.0.0');
    expect(doc.version).toBe(0);
    expect(doc.pageIds).toHaveLength(1);
    expect(doc.nodes[doc.id]?.type).toBe('DOCUMENT');
    expect(doc.nodes[doc.activePageId]?.type).toBe('PAGE');

    const validation = validateDocumentState(doc);
    expect(validation.success).toBe(true);

    const cloned = cloneDocument(doc);
    cloned.metadata.title = 'Mutated';
    expect(doc.metadata.title).toBe('Poster Alpha');
  });

  it('validates all 15 SceneNode types and complex sub-schemas with Zod', () => {
    const doc = createEmptyDocument();
    const pageId = doc.activePageId;

    const frame = makeFrame('frame_1', pageId);
    const section: SectionNode = {
      ...createBaseNodeFields('SECTION', { id: 'sec_1', parentId: pageId }),
      background: { r: 0.15, g: 0.15, b: 0.2, a: 1 },
      collapsed: false,
    };
    const group: GroupNode = {
      ...createBaseNodeFields('GROUP', { id: 'grp_1', parentId: pageId }),
    };
    const boolOp: BooleanOpNode = {
      ...createBaseNodeFields('BOOLEAN_OP', { id: 'bool_1', parentId: pageId }),
      booleanOperation: 'DIVIDE',
    };
    const shape = makeRectShape('shape_1', pageId);
    const vecPath: VectorPathNode = {
      ...createBaseNodeFields('VECTOR_PATH', {
        id: 'vec_1',
        parentId: pageId,
        strokes: [
          {
            id: 'str_1',
            visible: true,
            paints: [
              {
                id: 'gp_1',
                type: 'GRADIENT_FREEFORM',
                visible: true,
                opacity: 1,
                blendMode: 'NORMAL',
                mode: 'MESH',
                points: [
                  {
                    id: 'pt_1',
                    x: 0.2,
                    y: 0.3,
                    color: { r: 1, g: 0.2, b: 0.4, a: 1 },
                    radius: 0.5,
                    strength: 1,
                  },
                ],
                meshGrid: {
                  cols: 1,
                  rows: 1,
                  vertices: [
                    { x: 0, y: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
                    { x: 1, y: 0, color: { r: 0, g: 1, b: 0, a: 1 } },
                    { x: 0, y: 1, color: { r: 0, g: 0, b: 1, a: 1 } },
                    { x: 1, y: 1, color: { r: 1, g: 1, b: 1, a: 1 } },
                  ],
                },
              },
            ],
            weight: 3,
            align: 'CENTER',
            cap: 'ROUND',
            join: 'MITER',
            miterLimit: 4,
            dashPattern: [6, 3],
            dashOffset: 0,
            widthProfile: [
              { offset: 0, widthFactor: 0.5 },
              { offset: 1, widthFactor: 1.5 },
            ],
          },
        ],
        effects: [
          {
            id: 'fx_1',
            type: 'DROP_SHADOW',
            kind: 'RASTER',
            visible: true,
            color: { r: 0, g: 0, b: 0, a: 0.4 },
            offset: { x: 0, y: 8 },
            radius: 16,
            spread: 0,
            blendMode: 'MULTIPLY',
            rasterDpi: 300,
          },
        ],
      }),
      network: {
        vertices: [
          { id: 'v1', x: 0, y: 0, handleMirroring: 'NONE' },
          { id: 'v2', x: 100, y: 50, handleMirroring: 'ANGLE' },
        ],
        segments: [
          {
            id: 's1',
            start: 'v1',
            end: 'v2',
            tangentStart: { x: 30, y: 0 },
            tangentEnd: { x: -30, y: 0 },
          },
        ],
        regions: [{ fillRule: 'evenodd', loops: [['s1']] }],
      },
      fillRule: 'evenodd',
      isCompoundPath: true,
      warpModifier: {
        kind: 'ARC',
        cols: 1,
        rows: 1,
        controlPoints: [
          { x: 0, y: 0 },
          { x: 1, y: 0 },
          { x: 0, y: 1 },
          { x: 1, y: 1 },
        ],
        intensity: 0.5,
      },
    };
    const textNode: TextNode = {
      ...createBaseNodeFields('TEXT', { id: 'txt_1', parentId: pageId }),
      rawText: 'Vector 设计',
      runs: [
        {
          start: 0,
          end: 9,
          fontFamily: 'Inter',
          fontWeight: 700,
          fontStyle: 'normal',
          fontSize: 48,
          lineHeight: { unit: 'PERCENT', value: 120 },
          letterSpacing: { unit: 'PIXELS', value: -0.5 },
          openTypeFeatures: { liga: true, kern: true },
          variableAxes: { wght: 700 },
        },
      ],
      boxMode: 'AREA_AUTO_HEIGHT',
      writingMode: 'HORIZONTAL_TB',
      verticalAlign: 'TOP',
      textAlign: 'LEFT',
      pathBind: { pathNodeId: 'vec_1', startOffset: 0.1, align: 'CENTER' },
      experimental: { mode: 'wave', seed: 42, params: { amplitude: 18 } },
    };
    const imageNode: ImageNode = {
      ...createBaseNodeFields('IMAGE', { id: 'img_1', parentId: pageId }),
      assetId: 'asset_1',
      scaleMode: 'FILL',
      adjustments: {
        exposure: 0.2,
        contrast: 0.1,
        hue: 0,
        saturation: -0.1,
        temperature: 0.05,
        tint: 0,
        grayscale: false,
        levels: { black: 0, gamma: 1, white: 1 },
        curves: { master: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
        sharpen: 0.25,
      },
      printTextures: [
        {
          id: 'ptex_1',
          kind: 'halftone',
          visible: true,
          scale: 4,
          density: 0.8,
          intensity: 0.6,
          angle: 45,
          seed: 7,
          inkColors: [{ r: 0.05, g: 0.05, b: 0.05, a: 1 }],
          blendMode: 'MULTIPLY',
        },
      ],
    };
    const compNode: ComponentNode = {
      ...createBaseNodeFields('COMPONENT', { id: 'cmp_1', parentId: pageId }),
      componentKey: 'btn/primary',
      description: 'Primary button',
      propertyDefs: {
        label: { type: 'TEXT', defaultValue: 'Click' },
        disabled: { type: 'BOOLEAN', defaultValue: false },
      },
    };
    const compSetNode: ComponentSetNode = {
      ...createBaseNodeFields('COMPONENT_SET', {
        id: 'cmps_1',
        parentId: pageId,
      }),
      componentKey: 'btn',
      description: 'Button variants',
      propertyDefs: {
        variant: {
          type: 'VARIANT',
          defaultValue: 'Primary',
          variantOptions: ['Primary', 'Ghost'],
        },
      },
      variantAxes: { size: ['S', 'M', 'L'] },
    };
    const instNode: InstanceNode = {
      ...createBaseNodeFields('INSTANCE', { id: 'inst_1', parentId: pageId }),
      componentId: 'cmp_1',
      variantValues: { size: 'M' },
      overrides: { txt_1: { rawText: 'Submit' } },
    };
    const procNode: ProceduralNode = {
      ...createBaseNodeFields('PROCEDURAL', { id: 'proc_1', parentId: pageId }),
      generatorType: 'phyllotaxis',
      seed: 1337,
      params: { count: 250, divergenceDeg: 137.5 },
      lockSeed: true,
      outputSummary: {
        count: 250,
        bounds: { x: 0, y: 0, width: 200, height: 200 },
      },
    };
    const graphNode: NodeGraphNode = {
      ...createBaseNodeFields('NODE_GRAPH', { id: 'ng_1', parentId: pageId }),
      graph: {
        nodes: [
          {
            id: 'n1',
            op: 'voronoi',
            position: { x: 100, y: 100 },
            inputs: { sites: 32 },
            exposed: true,
          },
        ],
        edges: [],
        subgraphs: {
          sub1: { nodes: [], edges: [] },
        },
      },
      exposedParams: { sites: 32 },
      seed: 99,
    };

    const allNodes: SceneNode[] = [
      doc.nodes[doc.id],
      doc.nodes[pageId],
      frame,
      section,
      group,
      boolOp,
      shape,
      vecPath,
      textNode,
      imageNode,
      compNode,
      compSetNode,
      instNode,
      procNode,
      graphNode,
    ];

    for (const node of allNodes) {
      const res = validateSceneNode(node);
      expect(res.success, `Failed validating node type ${node.type}`).toBe(
        true
      );
      expect('cachedOutputs' in node).toBe(false);
    }

    // Invalid node rejected
    const badNode = { ...shape, opacity: 2.5 };
    expect(validateSceneNode(badNode).success).toBe(false);
  });
});

describe('DocumentStore operations, undo/redo, and conflict resolution', () => {
  it('executes all DocOps and performs exact undo/redo', () => {
    const store = new DocumentStore();
    const pageId = store.getState().activePageId;
    const events: DocChangeEvent[] = [];
    const unsubscribe = store.subscribe((ev) => events.push(ev));

    // 1. Create frame + nested shape + variable collection + variable + style + asset + metadata
    const frame = makeFrame('f1', pageId, 'Card');
    const shape = makeRectShape('s1', 'f1', 'Background');

    const res1 = store.dispatch({
      txId: 'tx_1',
      actor: 'human',
      label: 'Create card and tokens',
      baseVersion: 0,
      ops: [
        { op: 'create_node', parentId: pageId, node: frame },
        { op: 'create_node', parentId: 'f1', node: shape },
        {
          op: 'set_variable_collection',
          collection: {
            id: 'col_theme',
            name: 'Theme',
            modes: [
              { modeId: 'm_light', name: 'Light' },
              { modeId: 'm_dark', name: 'Dark' },
            ],
            defaultModeId: 'm_light',
          },
        },
        {
          op: 'set_variable',
          variable: {
            id: 'var_bg',
            collectionId: 'col_theme',
            name: 'color/bg/primary',
            resolvedType: 'COLOR',
            scopes: ['FILL'],
            valuesByMode: {
              m_light: { r: 1, g: 1, b: 1, a: 1 },
              m_dark: { r: 0.1, g: 0.1, b: 0.12, a: 1 },
            },
          },
        },
        {
          op: 'set_style',
          style: {
            id: 'style_brand',
            name: 'Brand Blue',
            styleType: 'PAINT',
            value: [
              {
                id: 'p1',
                type: 'SOLID',
                visible: true,
                opacity: 1,
                blendMode: 'NORMAL',
                color: { r: 0.1, g: 0.4, b: 0.9, a: 1 },
              },
            ],
          },
        },
        {
          op: 'set_asset',
          asset: {
            id: 'asset_hero',
            mimeType: 'image/png',
            sha256: 'abc123',
            width: 800,
            height: 600,
            storage: 'EMBEDDED',
            pathOrArchiveKey: 'assets/asset_hero.png',
            fileName: 'hero.png',
          },
        },
        {
          op: 'set_metadata',
          patch: { title: 'Design System Doc', units: 'mm' },
        },
      ],
    });

    expect(res1.ok).toBe(true);
    if (!res1.ok) throw new Error('expected ok');
    expect(res1.version).toBe(1);
    expect(res1.createdNodeIds).toEqual(['f1', 's1']);
    expect(store.getState().metadata.title).toBe('Design System Doc');
    expect(store.getState().variables['var_bg']).toBeDefined();
    expect(store.getState().styles['style_brand']).toBeDefined();
    expect(store.getState().assets['asset_hero']).toBeDefined();

    // 2. Update, move, and delete operations
    const shape2 = makeRectShape('s2', 'f1', 'Foreground');
    const res2 = store.dispatch({
      txId: 'tx_2',
      actor: 'mcp',
      label: 'Add second shape and reorder',
      baseVersion: 1,
      ops: [
        { op: 'create_node', parentId: 'f1', node: shape2 },
        { op: 'move_node', nodeId: 's2', newParentId: 'f1', index: 0 },
        { op: 'update_node', nodeId: 's1', patch: { opacity: 0.5 } },
        { op: 'delete_variable', variableId: 'var_bg' },
      ],
    });
    expect(res2.ok).toBe(true);
    expect(store.getNode('f1')?.childIds).toEqual(['s2', 's1']);
    expect(store.getNode('s1')?.opacity).toBe(0.5);
    expect(store.getState().variables['var_bg']).toBeUndefined();

    // 3. Delete subtree and undo it
    const res3 = store.dispatch({
      txId: 'tx_3',
      actor: 'human',
      label: 'Delete frame subtree',
      ops: [{ op: 'delete_node', nodeId: 'f1' }],
    });
    expect(res3.ok).toBe(true);
    expect(store.getNode('f1')).toBeUndefined();
    expect(store.getNode('s1')).toBeUndefined();
    expect(store.getNode('s2')).toBeUndefined();

    // Undo delete_node restores full subtree at exact order
    const u1 = store.undo();
    expect(u1.ok).toBe(true);
    if (u1.ok) expect(u1.event.isUndoRedo).toBe(true);
    expect(store.getNode('f1')?.childIds).toEqual(['s2', 's1']);
    expect(store.getNode('s1')?.opacity).toBe(0.5);

    // Undo tx_2
    const u2 = store.undo();
    expect(u2.ok).toBe(true);
    expect(store.getNode('s2')).toBeUndefined();
    expect(store.getNode('f1')?.childIds).toEqual(['s1']);
    expect(store.getNode('s1')?.opacity).toBe(1);
    expect(store.getState().variables['var_bg']).toBeDefined();

    // Undo tx_1
    const u3 = store.undo();
    expect(u3.ok).toBe(true);
    expect(store.getNode('f1')).toBeUndefined();
    expect(store.getState().variables['var_bg']).toBeUndefined();
    expect(store.getState().variableCollections['col_theme']).toBeUndefined();
    expect(store.getState().styles['style_brand']).toBeUndefined();
    expect(store.getState().assets['asset_hero']).toBeUndefined();
    expect(store.getState().metadata.title).toBe('Untitled Bezira Document');

    // Redo all 3
    expect(store.redo().ok).toBe(true);
    expect(store.redo().ok).toBe(true);
    expect(store.redo().ok).toBe(true);
    expect(store.getNode('f1')).toBeUndefined();

    unsubscribe();
    expect(events.length).toBe(9);
  });

  it('handles STRICT, NODE_LEVEL, and FORCE conflict policies accurately', () => {
    const store = new DocumentStore();
    const pageId = store.getState().activePageId;

    store.dispatch({
      txId: 'init',
      actor: 'human',
      label: 'Init shapes',
      ops: [
        { op: 'create_node', parentId: pageId, node: makeRectShape('a', pageId) },
        { op: 'create_node', parentId: pageId, node: makeRectShape('b', pageId) },
      ],
    });

    // Human edits node 'a' -> version becomes 2
    const humanRes = store.dispatch({
      txId: 'human_edit_a',
      actor: 'human',
      label: 'Move A',
      baseVersion: 1,
      ops: [{ op: 'update_node', nodeId: 'a', patch: { name: 'A-Human' } }],
    });
    expect(humanRes.ok).toBe(true);
    expect(store.getVersion()).toBe(2);

    // AI attempts STRICT edit on disjoint node 'b' with stale baseVersion: 1 -> REJECTED
    const strictRes = store.dispatch({
      txId: 'ai_strict_b',
      actor: 'mcp',
      label: 'Strict edit B',
      baseVersion: 1,
      conflictPolicy: 'STRICT',
      ops: [{ op: 'update_node', nodeId: 'b', patch: { name: 'B-AI' } }],
    });
    expect(strictRes.ok).toBe(false);
    if (!strictRes.ok) {
      expect(strictRes.error.code).toBe('VERSION_CONFLICT');
    }

    // AI attempts NODE_LEVEL edit on disjoint node 'b' with baseVersion: 1 -> MERGED CLEANLY
    const nodeLevelDisjoint = store.dispatch({
      txId: 'ai_disjoint_b',
      actor: 'mcp',
      label: 'Disjoint edit B',
      baseVersion: 1,
      conflictPolicy: 'NODE_LEVEL',
      ops: [{ op: 'update_node', nodeId: 'b', patch: { name: 'B-AI' } }],
    });
    expect(nodeLevelDisjoint.ok).toBe(true);
    expect(store.getNode('b')?.name).toBe('B-AI');

    // AI attempts NODE_LEVEL edit on overlapping node 'a' with stale baseVersion: 1 -> REJECTED with conflictingNodeIds
    const nodeLevelOverlap = store.dispatch({
      txId: 'ai_overlap_a',
      actor: 'mcp',
      label: 'Overlap edit A',
      baseVersion: 1,
      conflictPolicy: 'NODE_LEVEL',
      ops: [{ op: 'update_node', nodeId: 'a', patch: { name: 'A-AI' } }],
    });
    expect(nodeLevelOverlap.ok).toBe(false);
    if (!nodeLevelOverlap.ok) {
      expect(nodeLevelOverlap.error.code).toBe('VERSION_CONFLICT');
      expect(nodeLevelOverlap.error.conflictingNodeIds).toEqual(['a']);
    }
    expect(store.getNode('a')?.name).toBe('A-Human');

    // FORCE overrides version conflict
    const forceRes = store.dispatch({
      txId: 'ai_force_a',
      actor: 'mcp',
      label: 'Force edit A',
      baseVersion: 1,
      conflictPolicy: 'FORCE',
      ops: [{ op: 'update_node', nodeId: 'a', patch: { name: 'A-Forced' } }],
    });
    expect(forceRes.ok).toBe(true);
    expect(store.getNode('a')?.name).toBe('A-Forced');
  });

  it('supports selective AI transaction rollback (undoTransaction)', () => {
    const store = new DocumentStore();
    const pageId = store.getState().activePageId;

    // AI creates node 'ai_box' in tx_ai_1
    const aiRes = store.dispatch({
      txId: 'tx_ai_1',
      actor: 'mcp',
      label: 'AI add banner',
      ops: [
        {
          op: 'create_node',
          parentId: pageId,
          node: makeRectShape('ai_box', pageId, 'AI Banner'),
        },
      ],
    });
    expect(aiRes.ok).toBe(true);

    // Human creates disjoint node 'human_box' later
    const humanRes = store.dispatch({
      txId: 'tx_human_1',
      actor: 'human',
      label: 'Human add title',
      ops: [
        {
          op: 'create_node',
          parentId: pageId,
          node: makeRectShape('human_box', pageId, 'Human Box'),
        },
      ],
    });
    expect(humanRes.ok).toBe(true);

    // Selectively undo AI tx_ai_1 without removing Human's node
    const rollbackRes = store.undoTransaction('tx_ai_1');
    expect(rollbackRes.ok).toBe(true);
    expect(store.getNode('ai_box')).toBeUndefined();
    expect(store.getNode('human_box')?.name).toBe('Human Box');

    // If Human modifies a node touched by an AI tx, selective rollback detects conflict unless forced
    store.dispatch({
      txId: 'tx_ai_2',
      actor: 'mcp',
      label: 'AI update human_box',
      ops: [{ op: 'update_node', nodeId: 'human_box', patch: { opacity: 0.3 } }],
    });
    store.dispatch({
      txId: 'tx_human_2',
      actor: 'human',
      label: 'Human move human_box',
      ops: [{ op: 'update_node', nodeId: 'human_box', patch: { name: 'Edited' } }],
    });

    const blockedRollback = store.undoTransaction('tx_ai_2');
    expect(blockedRollback.ok).toBe(false);
    if (!blockedRollback.ok) {
      expect(blockedRollback.error.code).toBe('VERSION_CONFLICT');
    }

    const forcedRollback = store.undoTransaction('tx_ai_2', { force: true });
    expect(forcedRollback.ok).toBe(true);
    expect(store.getNode('human_box')?.opacity).toBe(1);
  });

  it('executes PostTransactionResolver hooks before commit and records exact undo', () => {
    const store = new DocumentStore();
    const pageId = store.getState().activePageId;

    const resolverSpy = vi.fn();
    store.registerResolver({
      name: 'mock-autolayout',
      resolve(draft, event) {
        resolverSpy(event.version);
        for (const id of event.createdNodeIds) {
          const node = draft.nodes[id];
          if (node && node.type === 'SHAPE') {
            node.transform = [1, 0, 0, 1, 200, 300];
          }
        }
      },
    });

    const res = store.dispatch({
      txId: 'tx_resolver',
      actor: 'human',
      label: 'Create resolved shape',
      ops: [
        {
          op: 'create_node',
          parentId: pageId,
          node: makeRectShape('r1', pageId),
        },
      ],
    });
    expect(res.ok).toBe(true);
    expect(resolverSpy).toHaveBeenCalledWith(1);
    expect(store.getNode('r1')?.transform).toEqual([1, 0, 0, 1, 200, 300]);

    // Update a sibling via resolver side-effect and undo cleanly
    store.registerResolver({
      name: 'mock-autolayout',
      resolve(draft) {
        const r1 = draft.nodes['r1'];
        if (r1 && r1.name === 'Trigger') {
          r1.size = { width: 999, height: 888 };
        }
      },
    });

    store.dispatch({
      txId: 'tx_trigger',
      actor: 'human',
      label: 'Trigger resolver resize',
      ops: [{ op: 'update_node', nodeId: 'r1', patch: { name: 'Trigger' } }],
    });
    expect(store.getNode('r1')?.size).toEqual({ width: 999, height: 888 });

    store.undo();
    expect(store.getNode('r1')?.name).toBe('Rect');
    expect(store.getNode('r1')?.size).toEqual({ width: 120, height: 80 });
  });

  it('prevents invalid operations such as deleting root or creating cycle in move_node', () => {
    const store = new DocumentStore();
    const docId = store.getState().id;
    const pageId = store.getState().activePageId;

    const delDoc = store.dispatch({
      txId: 'bad_del_doc',
      actor: 'human',
      label: 'Delete doc',
      ops: [{ op: 'delete_node', nodeId: docId }],
    });
    expect(delDoc.ok).toBe(false);

    const delLastPage = store.dispatch({
      txId: 'bad_del_page',
      actor: 'human',
      label: 'Delete only page',
      ops: [{ op: 'delete_node', nodeId: pageId }],
    });
    expect(delLastPage.ok).toBe(false);

    store.dispatch({
      txId: 'add_frames',
      actor: 'human',
      label: 'Add nested frames',
      ops: [
        { op: 'create_node', parentId: pageId, node: makeFrame('p_frame', pageId) },
        { op: 'create_node', parentId: 'p_frame', node: makeFrame('c_frame', 'p_frame') },
      ],
    });

    const cycleMove = store.dispatch({
      txId: 'bad_cycle',
      actor: 'human',
      label: 'Cycle move',
      ops: [{ op: 'move_node', nodeId: 'p_frame', newParentId: 'c_frame', index: 0 }],
    });
    expect(cycleMove.ok).toBe(false);
    if (!cycleMove.ok) {
      expect(cycleMove.error.code).toBe('INVALID_OPERATION');
    }

    // Multiple pages: deleting active page switches activePageId and undo restores
    const page2: PageNode = {
      ...createBaseNodeFields('PAGE', {
        id: 'page_2',
        parentId: docId,
        name: 'Page 2',
      }),
      guides: [],
      layoutGridVisible: true,
      background: { r: 0.2, g: 0.2, b: 0.2, a: 1 },
    };
    store.dispatch({
      txId: 'add_page2',
      actor: 'human',
      label: 'Add page 2',
      ops: [{ op: 'create_node', parentId: docId, node: page2 }],
    });
    expect(store.getState().pageIds).toEqual([pageId, 'page_2']);

    store.dispatch({
      txId: 'del_page1',
      actor: 'human',
      label: 'Delete active page 1',
      ops: [{ op: 'delete_node', nodeId: pageId }],
    });
    expect(store.getState().activePageId).toBe('page_2');
    store.undo();
    expect(store.getState().activePageId).toBe(pageId);
    expect(store.getState().pageIds).toEqual([pageId, 'page_2']);
  });

  it('validates transactions via validateTransaction helper', () => {
    const valid = validateTransaction({
      txId: 't1',
      actor: 'script',
      label: 'Valid',
      ops: [{ op: 'set_metadata', patch: { title: 'Hello' } }],
    });
    expect(valid.success).toBe(true);

    const invalid = validateTransaction({
      txId: '',
      actor: 'unknown',
      label: 'Bad',
      ops: [],
    });
    expect(invalid.success).toBe(false);
  });

  it('handles unsetting optional fields, same-parent move reorder, descendant delete conflicts, and checkpoints', () => {
    const store = new DocumentStore();
    const pageId = store.getState().activePageId;

    const frame = makeFrame('f1', pageId);
    const s1 = makeRectShape('s1', 'f1', 'S1');
    const s2 = makeRectShape('s2', 'f1', 'S2');
    const s3 = makeRectShape('s3', 'f1', 'S3');

    store.dispatch({
      txId: 'setup',
      actor: 'human',
      label: 'Setup',
      ops: [
        { op: 'create_node', parentId: pageId, node: frame },
        { op: 'create_node', parentId: 'f1', node: s1 },
        { op: 'create_node', parentId: 'f1', node: s2 },
        { op: 'create_node', parentId: 'f1', node: s3 },
      ],
    });

    const cp = store.createCheckpoint('Before reorder');

    // Same-parent move forward & backward
    store.dispatch({
      txId: 'move_forward',
      actor: 'human',
      label: 'Move s1 to end',
      ops: [{ op: 'move_node', nodeId: 's1', newParentId: 'f1', index: 2 }],
    });
    expect(store.getNode('f1')?.childIds).toEqual(['s2', 's3', 's1']);
    store.undo();
    expect(store.getNode('f1')?.childIds).toEqual(['s1', 's2', 's3']);

    // Unset optional field via undefined patch and undo/redo
    store.dispatch({
      txId: 'unset_radii',
      actor: 'human',
      label: 'Clear cornerRadii',
      ops: [{ op: 'update_node', nodeId: 's1', patch: { cornerRadii: undefined } }],
    });
    expect((store.getNode('s1') as ShapeNode).cornerRadii).toBeUndefined();
    store.undo();
    expect((store.getNode('s1') as ShapeNode).cornerRadii).toEqual([8, 8, 8, 8]);
    store.redo();
    expect((store.getNode('s1') as ShapeNode).cornerRadii).toBeUndefined();

    // Concurrent descendant edit blocks parent delete under NODE_LEVEL
    const vBefore = store.getVersion();
    store.dispatch({
      txId: 'edit_child',
      actor: 'human',
      label: 'Edit s2',
      ops: [{ op: 'update_node', nodeId: 's2', patch: { name: 'S2-Updated' } }],
    });
    const staleDelParent = store.dispatch({
      txId: 'del_parent',
      actor: 'mcp',
      label: 'Delete f1',
      baseVersion: vBefore,
      conflictPolicy: 'NODE_LEVEL',
      ops: [{ op: 'delete_node', nodeId: 'f1' }],
    });
    expect(staleDelParent.ok).toBe(false);
    if (!staleDelParent.ok) {
      expect(staleDelParent.error.code).toBe('VERSION_CONFLICT');
      expect(staleDelParent.error.conflictingNodeIds).toContain('s2');
    }

    // Restore checkpoint
    const restoreRes = store.restoreCheckpoint(cp.id);
    expect(restoreRes.ok).toBe(true);
    expect((store.getNode('s1') as ShapeNode).cornerRadii).toEqual([8, 8, 8, 8]);
    expect(store.getNode('s2')?.name).toBe('S2');
  });

  it('updates undoStack and redoStack BEFORE firing syncBus subscribers on undo/redo/undoTransaction', () => {
    const store = new DocumentStore();
    const pageId = store.getState().activePageId;

    const snapshots: Array<{
      txId: string;
      isUndoRedo: boolean;
      undoLen: number;
      redoLen: number;
      firstRolledBack?: boolean;
    }> = [];

    store.subscribe((ev) => {
      snapshots.push({
        txId: ev.tx.txId,
        isUndoRedo: ev.isUndoRedo,
        undoLen: store.getHistory().length,
        redoLen: store.getRedoStack().length,
        firstRolledBack: store.getHistory()[0]?.rolledBack,
      });
    });

    store.dispatch({
      txId: 'tx_a',
      actor: 'human',
      label: 'Create A',
      ops: [{ op: 'create_node', parentId: pageId, node: makeRectShape('a', pageId) }],
    });
    store.dispatch({
      txId: 'tx_b',
      actor: 'human',
      label: 'Create B',
      ops: [{ op: 'create_node', parentId: pageId, node: makeRectShape('b', pageId) }],
    });

    store.undo();
    store.redo();
    store.undoTransaction('tx_a');

    expect(snapshots).toEqual([
      { txId: 'tx_a', isUndoRedo: false, undoLen: 1, redoLen: 0, firstRolledBack: undefined },
      { txId: 'tx_b', isUndoRedo: false, undoLen: 2, redoLen: 0, firstRolledBack: undefined },
      { txId: expect.stringMatching(/^undo_tx_b_/), isUndoRedo: true, undoLen: 1, redoLen: 1, firstRolledBack: undefined },
      { txId: expect.stringMatching(/^redo_tx_b_/), isUndoRedo: true, undoLen: 2, redoLen: 0, firstRolledBack: undefined },
      { txId: expect.stringMatching(/^rollback_tx_a_/), isUndoRedo: true, undoLen: 3, redoLen: 0, firstRolledBack: true },
    ]);
  });

  it('preserves resolver DocOp[] mutations across undo() and redo() without marking DOCUMENT root modified', () => {
    const store = new DocumentStore();
    const docId = store.getState().id;
    const pageId = store.getState().activePageId;

    store.dispatch({
      txId: 'init_frame',
      actor: 'human',
      label: 'Init frame',
      ops: [
        { op: 'create_node', parentId: pageId, node: makeFrame('f1', pageId) },
        { op: 'create_node', parentId: 'f1', node: makeRectShape('old_child', 'f1', 'OldChild') },
      ],
    });

    store.registerResolver({
      name: 'op-returning-resolver',
      resolve(draft, event) {
        if (!event.createdNodeIds.includes('trigger')) return [];
        return [
          { op: 'update_node', nodeId: 'f1', patch: { size: { width: 555, height: 444 } } },
          { op: 'create_node', parentId: 'f1', node: makeRectShape('resolved_child', 'f1', 'ResolvedChild') },
          { op: 'delete_node', nodeId: 'old_child' },
        ];
      },
    });

    const res = store.dispatch({
      txId: 'tx_with_ops_resolver',
      actor: 'human',
      label: 'Create trigger node',
      ops: [
        { op: 'create_node', parentId: 'f1', node: makeRectShape('trigger', 'f1', 'Trigger') },
      ],
    });

    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error('expected ok');
    // Root DOCUMENT must NOT be marked modified
    expect(res.modifiedNodeIds).not.toContain(docId);
    expect(res.modifiedNodeIds).toContain('f1');
    expect(res.createdNodeIds).toEqual(['trigger', 'resolved_child']);
    expect(res.deletedNodeIds).toEqual(['old_child']);
    expect(store.getNode('f1')?.size).toEqual({ width: 555, height: 444 });
    expect(store.getNode('resolved_child')?.name).toBe('ResolvedChild');
    expect(store.getNode('old_child')).toBeUndefined();

    // Undo reverts both user op and all resolver ops
    const uRes = store.undo();
    expect(uRes.ok).toBe(true);
    expect(store.getNode('f1')?.size).toEqual({ width: 400, height: 300 });
    expect(store.getNode('trigger')).toBeUndefined();
    expect(store.getNode('resolved_child')).toBeUndefined();
    expect(store.getNode('old_child')?.name).toBe('OldChild');

    // Redo replays BOTH user op and resolver ops deterministically
    const rRes = store.redo();
    expect(rRes.ok).toBe(true);
    expect(store.getNode('f1')?.size).toEqual({ width: 555, height: 444 });
    expect(store.getNode('trigger')?.name).toBe('Trigger');
    expect(store.getNode('resolved_child')?.name).toBe('ResolvedChild');
    expect(store.getNode('old_child')).toBeUndefined();
  });

  it('preserves in-place structural resolver mutations across undo() and redo() without childIds patch error or DOCUMENT diff', () => {
    const store = new DocumentStore();
    const docId = store.getState().id;
    const pageId = store.getState().activePageId;

    store.dispatch({
      txId: 'init_inplace',
      actor: 'human',
      label: 'Init frame',
      ops: [
        { op: 'create_node', parentId: pageId, node: makeFrame('f1', pageId) },
        { op: 'create_node', parentId: 'f1', node: makeRectShape('to_del', 'f1', 'ToDelete') },
      ],
    });

    store.registerResolver({
      name: 'inplace-structural-resolver',
      resolve(draft, event) {
        if (!event.createdNodeIds.includes('trigger2')) return;
        const f1 = draft.nodes['f1'];
        if (!f1) return;
        // Mutate f1 size in place
        f1.size = { width: 777, height: 666 };
        // Delete 'to_del' in place
        f1.childIds = f1.childIds.filter((id) => id !== 'to_del');
        delete draft.nodes['to_del'];
        // Create 'added_inplace' in place
        const added = makeRectShape('added_inplace', 'f1', 'AddedInPlace');
        draft.nodes['added_inplace'] = added;
        f1.childIds.push('added_inplace');
      },
    });

    const res = store.dispatch({
      txId: 'tx_inplace',
      actor: 'human',
      label: 'Trigger in-place structural resolver',
      ops: [
        { op: 'create_node', parentId: 'f1', node: makeRectShape('trigger2', 'f1', 'Trigger2') },
      ],
    });

    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error('expected ok');
    expect(res.modifiedNodeIds).not.toContain(docId);
    expect(res.modifiedNodeIds).toContain('f1');
    expect(res.createdNodeIds).toEqual(['trigger2', 'added_inplace']);
    expect(res.deletedNodeIds).toEqual(['to_del']);
    expect(store.getNode('f1')?.size).toEqual({ width: 777, height: 666 });
    expect(store.getNode('f1')?.childIds).toEqual(['trigger2', 'added_inplace']);

    // Undo must succeed cleanly without childIds update_node error
    const uRes = store.undo();
    expect(uRes.ok).toBe(true);
    expect(store.getNode('f1')?.size).toEqual({ width: 400, height: 300 });
    expect(store.getNode('f1')?.childIds).toEqual(['to_del']);
    expect(store.getNode('to_del')?.name).toBe('ToDelete');
    expect(store.getNode('added_inplace')).toBeUndefined();
    expect(store.getNode('trigger2')).toBeUndefined();

    // Redo must restore both user op and in-place structural resolver mutations
    const rRes = store.redo();
    expect(rRes.ok).toBe(true);
    expect(store.getNode('f1')?.size).toEqual({ width: 777, height: 666 });
    expect(store.getNode('f1')?.childIds).toEqual(['trigger2', 'added_inplace']);
    expect(store.getNode('to_del')).toBeUndefined();
    expect(store.getNode('added_inplace')?.name).toBe('AddedInPlace');
  });
});

describe('TransientRenderCache', () => {
  it('caches by (nodeId, sourceHash), evicts LRU entries, and invalidates by nodeId', () => {
    const cache = new TransientRenderCache<SceneNode[]>({
      maxEntries: 2,
      maxBytes: 2048,
    });
    const dummy = [makeRectShape('out_1', 'proc_1')];

    cache.set('n1', 'h1', dummy, 500);
    cache.set('n2', 'h1', dummy, 500);
    expect(cache.get('n1', 'h1')).toBe(dummy); // refreshes n1
    cache.set('n3', 'h1', dummy, 500); // evicts n2 (LRU)

    expect(cache.get('n2', 'h1')).toBeUndefined();
    expect(cache.get('n1', 'h1')).toBe(dummy);
    expect(cache.get('n3', 'h1')).toBe(dummy);

    const removed = cache.invalidateNode('n1');
    expect(removed).toBe(1);
    expect(cache.get('n1', 'h1')).toBeUndefined();

    const stats = cache.stats();
    expect(stats.evictions).toBe(1);
    expect(stats.entries).toBe(1);
    expect(stats.totalBytes).toBe(500);
  });
});

describe('DocumentMetadata.aiAnnotations & set_metadata undo/redo', () => {
  it('validates AiAnnotationItemSchema and supports creating/deleting aiAnnotations with exact undo/redo', () => {
    const store = new DocumentStore(createEmptyDocument('AI Pins'));
    const pageId = store.getState().activePageId;
    const shape = makeRectShape('pin_rect', pageId, 'Hero Card');

    store.dispatch({
      txId: 'tx_shape',
      actor: 'human',
      label: 'Add shape',
      ops: [{ op: 'create_node', parentId: pageId, node: shape }],
    });

    expect(store.getState().metadata.aiAnnotations).toBeUndefined();
    expect(validateDocumentState(store.getState()).success).toBe(true);

    const pin: AiAnnotationItem = {
      id: 'pin_1',
      nodeId: 'pin_rect',
      pageId,
      prompt: 'Make corner radius 16px and add soft shadow',
      status: 'open',
      author: 'human',
      anchorOffset: { x: 1, y: 0 },
      createdAt: '2027-01-01T00:00:00.000Z',
      updatedAt: '2027-01-01T00:00:00.000Z',
    };
    expect(AiAnnotationItemSchema.safeParse(pin).success).toBe(true);
    expect(AiAnnotationItemSchema.safeParse({ ...pin, prompt: '' }).success).toBe(false);

    const addRes = store.dispatch({
      txId: 'tx_add_pin',
      actor: 'human',
      label: 'Create AI annotation',
      ops: [{ op: 'set_metadata', patch: { aiAnnotations: [pin] } }],
    });
    expect(addRes.ok).toBe(true);
    expect(store.getState().metadata.aiAnnotations).toEqual([pin]);
    expect(validateDocumentState(store.getState()).success).toBe(true);

    // Undo must delete aiAnnotations back to undefined (key removed)
    const undoRes = store.undo();
    expect(undoRes.ok).toBe(true);
    expect(store.getState().metadata.aiAnnotations).toBeUndefined();
    expect('aiAnnotations' in store.getState().metadata).toBe(false);

    // Redo restores aiAnnotations
    const redoRes = store.redo();
    expect(redoRes.ok).toBe(true);
    expect(store.getState().metadata.aiAnnotations).toEqual([pin]);

    // Clearing to empty array [] keeps key defined for WS JSON serialization
    const clearRes = store.dispatch({
      txId: 'tx_clear_pin',
      actor: 'mcp',
      label: 'Delete AI annotation',
      ops: [{ op: 'set_metadata', patch: { aiAnnotations: [] } }],
    });
    expect(clearRes.ok).toBe(true);
    expect(store.getState().metadata.aiAnnotations).toEqual([]);
    expect(validateDocumentState(store.getState()).success).toBe(true);
  });
});
