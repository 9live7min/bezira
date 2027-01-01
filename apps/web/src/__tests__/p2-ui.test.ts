import { describe, expect, it } from 'vitest';
import {
  createBaseNodeFields,
  createNodeId,
  type ImageNode,
  type NodeGraphNode,
  type ProceduralNode,
  type TextNode,
} from '@vector/core-doc';
import { runLocalExplorationBatch, validateNodeGraph } from '@vector/node-graph';
import { computeNodeSourceHash, prewarmDocumentRenderCache } from '@vector/renderer';
import { evaluateVisualNodeGraph } from '@vector/node-graph';
import { evaluateProceduralNode } from '@vector/procedural';
import { buildCreateShapeOp, useEditorStore } from '../store/editor-store.js';

describe('P2 Store & Studio Actions', () => {
  it('creates, updates, prewarms, and converts PROCEDURAL layers into editable groups', async () => {
    const store = useEditorStore.getState();
    const tabId = store.newDocument('P2 Procedural');

    const procId = store.createProceduralLayer('radialArray', {
      seed: 42,
      params: { count: 12, rings: 2 },
      size: { width: 320, height: 320 },
    });
    expect(procId).toBeTruthy();

    let tab = useEditorStore.getState().getActiveTab();
    let procNode = tab.store.getNode(procId!) as ProceduralNode;
    expect(procNode.type).toBe('PROCEDURAL');
    expect(procNode.generatorType).toBe('radialArray');
    expect(procNode.seed).toBe(42);

    // Update params & seed
    store.updateProceduralParams(procId!, { count: 16, rings: 3 }, 99, true);
    tab = useEditorStore.getState().getActiveTab();
    procNode = tab.store.getNode(procId!) as ProceduralNode;
    expect(procNode.seed).toBe(99);
    expect(procNode.lockSeed).toBe(true);
    expect(procNode.params.count).toBe(16);

    // Prewarm populates TransientRenderCache via evaluateProcedural callback
    await prewarmDocumentRenderCache(tab.store.getState(), tab.cache, {
      pageId: tab.activePageId,
      evaluateProcedural: (n) => evaluateProceduralNode(n),
    });
    const hash = computeNodeSourceHash(tab.store.getState(), procNode);
    const cached = tab.cache.get(procNode.id, hash);
    expect(Array.isArray(cached)).toBe(true);
    expect(cached!.length).toBeGreaterThan(0);

    // Convert while keeping generator instance
    const keepGroupId = await store.convertProceduralOrGraphToLayers(procId!, true);
    expect(keepGroupId).toBeTruthy();
    expect(useEditorStore.getState().getActiveTab().store.getNode(procId!)).toBeDefined();
    const keepGroup = useEditorStore
      .getState()
      .getActiveTab()
      .store.getNode(keepGroupId!);
    expect(keepGroup?.type).toBe('GROUP');
    expect(keepGroup!.childIds.length).toBeGreaterThan(0);

    // Convert and replace original generator instance
    const replaceGroupId = await store.convertProceduralOrGraphToLayers(
      procId!,
      false
    );
    expect(replaceGroupId).toBeTruthy();
    expect(
      useEditorStore.getState().getActiveTab().store.getNode(procId!)
    ).toBeUndefined();

    store.closeTab(tabId);
  });

  it('creates, edits, prewarms, and converts NODE_GRAPH layers', async () => {
    const store = useEditorStore.getState();
    const tabId = store.newDocument('P2 NodeGraph');

    const ngId = store.createNodeGraphLayer('radial-kinetic-ring');
    expect(ngId).toBeTruthy();

    let tab = useEditorStore.getState().getActiveTab();
    let ngNode = tab.store.getNode(ngId!) as NodeGraphNode;
    expect(ngNode.type).toBe('NODE_GRAPH');
    expect(validateNodeGraph(ngNode.graph).ok).toBe(true);

    // Update exposed parameter and graph node position
    const movedGraph = {
      ...ngNode.graph,
      nodes: ngNode.graph.nodes.map((n, i) =>
        i === 0 ? { ...n, position: { x: 88, y: 64 } } : n
      ),
    };
    store.updateNodeGraph(
      ngId!,
      movedGraph,
      { ...ngNode.exposedParams, ringCount: 10 },
      777
    );
    tab = useEditorStore.getState().getActiveTab();
    ngNode = tab.store.getNode(ngId!) as NodeGraphNode;
    expect(ngNode.exposedParams.ringCount).toBe(10);
    expect(ngNode.seed).toBe(777);

    // Prewarm evaluates NODE_GRAPH into TransientRenderCache
    await prewarmDocumentRenderCache(tab.store.getState(), tab.cache, {
      pageId: tab.activePageId,
      evaluateNodeGraph: async (n) => {
        const res = await evaluateVisualNodeGraph(n.graph, {
          exposedParams: n.exposedParams,
          seed: n.seed,
          doc: tab.store.getState(),
          nodeId: n.id,
          width: n.size.width,
          height: n.size.height,
        });
        return res.nodes;
      },
    });
    const ngHash = computeNodeSourceHash(tab.store.getState(), ngNode);
    const ngCached = tab.cache.get(ngNode.id, ngHash);
    expect(Array.isArray(ngCached)).toBe(true);
    expect(ngCached!.length).toBeGreaterThan(0);

    // Convert NodeGraph output to editable layers
    const groupId = await store.convertProceduralOrGraphToLayers(ngId!, false);
    expect(groupId).toBeTruthy();
    const afterDoc = useEditorStore.getState().getActiveTab().store.getState();
    expect(afterDoc.nodes[ngId!]).toBeUndefined();
    expect(afterDoc.nodes[groupId!]?.type).toBe('GROUP');
    expect(afterDoc.nodes[groupId!]!.childIds.length).toBeGreaterThan(0);

    store.closeTab(tabId);
  });

  it('runs local exploration batch and inserts variations as generator or editable layers', async () => {
    const store = useEditorStore.getState();
    const tabId = store.newDocument('P2 Exploration');

    const batch = await runLocalExplorationBatch({
      target: {
        kind: 'PROCEDURAL',
        generatorType: 'spiral',
        baseParams: { turns: 4, arms: 2 },
        width: 300,
        height: 300,
      },
      ranges: [{ key: 'turns', min: 2, max: 8 }],
      seedStart: 100,
      count: 4,
      mode: 'LATIN_HYPERCUBE',
    });

    expect(batch.variations).toHaveLength(4);
    expect(batch.variations[0]!.nodes.length).toBeGreaterThan(0);

    const insertedProcId = store.insertExplorationVariation(batch.variations[0]!, {
      asEditableLayers: false,
      position: { x: 40, y: 40 },
    });
    expect(insertedProcId).toBeTruthy();
    expect(
      useEditorStore.getState().getActiveTab().store.getNode(insertedProcId!)?.type
    ).toBe('PROCEDURAL');

    const insertedGroupId = store.insertExplorationVariation(batch.variations[1]!, {
      asEditableLayers: true,
      position: { x: 380, y: 40 },
    });
    expect(insertedGroupId).toBeTruthy();
    const groupNode = useEditorStore
      .getState()
      .getActiveTab()
      .store.getNode(insertedGroupId!);
    expect(groupNode?.type).toBe('GROUP');
    expect(groupNode!.childIds.length).toBeGreaterThan(0);

    store.closeTab(tabId);
  });

  it('updates experimental typography, image adjustments, and print textures', () => {
    const store = useEditorStore.getState();
    const tabId = store.newDocument('P2 Type & Print');
    const pageId = store.getActiveTab().activePageId;

    const textId = createNodeId();
    const textNode: TextNode = {
      ...createBaseNodeFields('TEXT', {
        id: textId,
        name: 'Kinetic Headline',
        parentId: pageId,
        size: { width: 320, height: 120 },
      }),
      rawText: 'VECTOR P2',
      runs: [
        {
          start: 0,
          end: 9,
          fontFamily: 'Inter',
          fontWeight: 700,
          fontStyle: 'normal',
          fontSize: 32,
          lineHeight: { unit: 'AUTO', value: 0 },
          letterSpacing: { unit: 'PIXELS', value: 0 },
        },
      ],
      boxMode: 'AREA_FIXED',
      writingMode: 'HORIZONTAL_TB',
      verticalAlign: 'TOP',
      textAlign: 'LEFT',
    };

    const imgId = createNodeId();
    const imgNode: ImageNode = {
      ...createBaseNodeFields('IMAGE', {
        id: imgId,
        name: 'Poster Photo',
        parentId: pageId,
        size: { width: 240, height: 240 },
      }),
      assetId: 'asset_demo',
      scaleMode: 'FILL',
      adjustments: {
        exposure: 0,
        contrast: 0,
        hue: 0,
        saturation: 0,
        temperature: 0,
        tint: 0,
        grayscale: false,
        levels: { black: 0, gamma: 1, white: 1 },
        curves: {
          master: [
            { x: 0, y: 0 },
            { x: 1, y: 1 },
          ],
        },
        sharpen: 0,
      },
      printTextures: [],
    };

    const shapeRes = buildCreateShapeOp(
      pageId,
      'RECTANGLE',
      10,
      10,
      120,
      120,
      'Print Card'
    );

    store.dispatchTx(
      [
        { op: 'create_node', parentId: pageId, node: textNode },
        { op: 'create_node', parentId: pageId, node: imgNode },
        shapeRes.op,
      ],
      'Add P2 Test Nodes'
    );

    // Experimental Typography
    store.setExperimentalTypography(textId, {
      mode: 'flowField',
      seed: 555,
      params: { frequency: 0.02, curlStrength: 0.9, rotateToFlow: true },
    });
    expect(
      (useEditorStore.getState().getActiveTab().store.getNode(textId) as TextNode)
        .experimental?.mode
    ).toBe('flowField');

    store.setExperimentalTypography(textId, undefined);
    expect(
      (useEditorStore.getState().getActiveTab().store.getNode(textId) as TextNode)
        .experimental
    ).toBeUndefined();

    // Image Adjustments + Print Textures on IMAGE
    store.setImageAdjustments(imgId, {
      ...imgNode.adjustments,
      exposure: 0.45,
      contrast: 0.3,
      grayscale: true,
    });
    const updatedImg = useEditorStore
      .getState()
      .getActiveTab()
      .store.getNode(imgId) as ImageNode;
    expect(updatedImg.adjustments.exposure).toBeCloseTo(0.45);
    expect(updatedImg.adjustments.grayscale).toBe(true);

    store.setPrintTextures(imgId, [
      {
        id: 'pt_1',
        kind: 'halftone',
        visible: true,
        scale: 2,
        density: 0.65,
        intensity: 0.85,
        angle: 45,
        seed: 1337,
        inkColors: [{ r: 0.1, g: 0.1, b: 0.12, a: 1 }],
        blendMode: 'MULTIPLY',
      },
    ]);
    expect(
      (useEditorStore.getState().getActiveTab().store.getNode(imgId) as ImageNode)
        .printTextures[0]?.kind
    ).toBe('halftone');

    // Print Textures on SHAPE via pluginData.__printTextures.layers
    store.setPrintTextures(shapeRes.nodeId, [
      {
        id: 'pt_2',
        kind: 'screenprint',
        visible: true,
        scale: 1.5,
        density: 0.5,
        intensity: 0.6,
        angle: 15,
        seed: 7,
        inkColors: [{ r: 0.9, g: 0.2, b: 0.2, a: 1 }],
        blendMode: 'MULTIPLY',
      },
    ]);
    const updatedShape = useEditorStore
      .getState()
      .getActiveTab()
      .store.getNode(shapeRes.nodeId)!;
    expect(
      (updatedShape.pluginData?.__printTextures?.layers as Array<{ kind: string }>)?.[0]
        ?.kind
    ).toBe('screenprint');

    // UI dock toggles
    store.setShowProceduralPanel(true);
    store.setShowNodeGraphDock(true);
    store.setShowExplorationModal(true);
    expect(useEditorStore.getState().showProceduralPanel).toBe(true);
    expect(useEditorStore.getState().showNodeGraphDock).toBe(true);
    expect(useEditorStore.getState().showExplorationModal).toBe(true);
    store.setShowProceduralPanel(false);
    store.setShowNodeGraphDock(false);
    store.setShowExplorationModal(false);

    store.closeTab(tabId);
  });
});
