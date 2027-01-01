import * as fs from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import {
  createBaseNodeFields,
  createEmptyDocument,
  createNodeId,
  DocumentStore,
  SceneNodeSchema,
  TransientRenderCache,
  type FrameNode,
  type GeneratorType,
  type GeometryGeneratorType,
  type GradientGeneratorType,
  type ImageNode,
  type NodeGraphNode,
  type PrintTextureKind,
  type ProceduralNode,
  type SceneNode,
  type ShapeNode,
  type TextNode,
  type VisualNodeGraph,
} from '../../packages/core-doc/dist/index.js';
import {
  applyPrintTexturesToRgba,
  createDefaultPrintTextureLayer,
  PRINT_TEXTURE_KINDS,
} from '../../packages/effects/dist/index.js';
import { exportNodesToSvgWithReportAsync } from '../../packages/io/dist/index.js';
import {
  clearDefaultNodeMemoCache,
  convertNodeGraphToEditableLayersOps,
  createNodeMemoCache,
  createVariationInsertionOps,
  evaluateVisualNodeGraph,
  getNodeGraphTemplate,
  interpolateExplorationVariations,
  mutateExplorationVariation,
  runLocalExplorationBatch,
  validateNodeGraph,
} from '../../packages/node-graph/dist/index.js';
import {
  convertProceduralToEditableLayersOps,
  evaluateFlowField,
  evaluateGenerator,
  evaluateProceduralNode,
  GEOMETRY_GENERATORS,
  GRADIENT_GENERATORS,
} from '../../packages/procedural/dist/index.js';
import { prewarmDocumentRenderCache } from '../../packages/renderer/dist/index.js';
import { HeadlessCanvasBackend } from '../../packages/renderer/dist/headless.js';
import {
  loadGfxProjFromBytes,
  saveGfxProjToBytes,
} from '../../packages/storage/dist/index.js';
import {
  EXPERIMENTAL_TYPE_MODES,
  FontRegistry,
  layoutText,
} from '../../packages/typography/dist/index.js';
import { decodePngRgba, getPixelAt, loadSharp } from '../p1/helpers.js';

const ALL_25_GEOMETRY_GENERATORS: readonly GeometryGeneratorType[] = [
  'linearArray',
  'gridArray',
  'radialArray',
  'polarArray',
  'symmetryMirror',
  'recursiveFractal',
  'spiral',
  'lissajous',
  'superellipse',
  'parametricCurve',
  'waveform',
  'contourLines',
  'voronoi',
  'delaunay',
  'moire',
  'geometricCutout',
  'continuousFold',
  'accordionFold',
  'shapeBlend',
  'pathInterpolation',
  'shapeMorph',
  'imageLumaGrid',
  'imageColorDistribution',
  'concentricRings',
  'phyllotaxis',
];

const ALL_10_GRADIENT_GENERATORS: readonly GradientGeneratorType[] = [
  'multiPointMesh',
  'freeformBlob',
  'fluidDomain',
  'ribbonBand',
  'pathAlongGradient',
  'multiLayerBlend',
  'facetedGradient',
  'warpedGradient',
  'chromaticJitter',
  'contourGradient',
];

const ALL_13_PRINT_TEXTURES: readonly PrintTextureKind[] = [
  'paper',
  'filmGrain',
  'halftone',
  'screenprint',
  'overprint',
  'colorSeparation',
  'dither',
  'pixelate',
  'noise',
  'photocopy',
  'etching',
  'lineHatch',
  'dotDensity',
];

function assertValidSceneNodes(nodes: readonly SceneNode[]): void {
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

async function loadTestFonts(): Promise<FontRegistry> {
  const registry = new FontRegistry();
  for (const [p, fam] of [
    ['C:\\Windows\\Fonts\\arial.ttf', 'Arial'],
    ['C:\\Windows\\Fonts\\segoeui.ttf', 'Segoe UI'],
  ] as const) {
    try {
      await fs.access(p);
      await registry.loadFontFile(p, fam);
    } catch {
      // Ignore missing font
    }
  }
  return registry;
}

describe('Test G — Procedural Generators, Experimental Type, Print Textures, Visual Node Graph & Local Exploration', () => {
  it('verifies all 25 geometry generators, 10 gradient generators, flow field/particles, TransientRenderCache non-persistence in .gfxproj, headless render, and convert+undo/redo', async () => {
    expect(Object.keys(GEOMETRY_GENERATORS).sort()).toEqual(
      [...ALL_25_GEOMETRY_GENERATORS].sort()
    );
    expect(Object.keys(GRADIENT_GENERATORS).sort()).toEqual(
      [...ALL_10_GRADIENT_GENERATORS].sort()
    );

    const allGenerators: readonly GeneratorType[] = [
      ...ALL_25_GEOMETRY_GENERATORS,
      ...ALL_10_GRADIENT_GENERATORS,
    ];
    for (const genType of allGenerators) {
      const a = evaluateGenerator(genType, {
        width: 240,
        height: 240,
        seed: 2026,
        params: {},
      });
      const b = evaluateGenerator(genType, {
        width: 240,
        height: 240,
        seed: 2026,
        params: {},
      });
      assertValidSceneNodes(a);
      expect(a).toEqual(b);
    }

    // Flow field + particle system determinism
    const flowA = evaluateFlowField({
      width: 300,
      height: 300,
      seed: 99,
      fieldType: 'CURL',
      count: 40,
      steps: 20,
      stepSize: 5,
    });
    const flowB = evaluateFlowField({
      width: 300,
      height: 300,
      seed: 99,
      fieldType: 'CURL',
      count: 40,
      steps: 20,
      stepSize: 5,
    });
    assertValidSceneNodes(flowA);
    expect(flowA).toEqual(flowB);

    // DocumentStore + TransientRenderCache + .gfxproj non-persistence
    const store = new DocumentStore(createEmptyDocument('Procedural Persistence Check'));
    const pageId = store.getState().activePageId;

    const artboard: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: 'proc_art',
        name: 'ProceduralBoard',
        parentId: pageId,
        size: { width: 320, height: 320 },
        fills: [
          {
            id: createNodeId(),
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.98, g: 0.98, b: 0.99, a: 1 },
          },
        ],
      }),
      clipContent: true,
      layoutGrids: [],
      isArtboard: true,
    };

    const procNode: ProceduralNode = {
      ...createBaseNodeFields('PROCEDURAL', {
        id: 'proc_phyllotaxis',
        name: 'SunflowerProc',
        parentId: 'proc_art',
        transform: [1, 0, 0, 1, 20, 20],
        size: { width: 280, height: 280 },
      }),
      generatorType: 'phyllotaxis',
      seed: 42,
      params: { count: 48 },
      lockSeed: true,
    };

    store.dispatch({
      txId: createNodeId(),
      actor: 'human',
      label: 'Create procedural artboard',
      ops: [
        { op: 'create_node', parentId: pageId, node: artboard },
        { op: 'create_node', parentId: 'proc_art', node: procNode },
      ],
    });

    const cache = new TransientRenderCache<SceneNode[]>();
    await prewarmDocumentRenderCache(store.getState(), cache, {
      pageId,
      evaluateProcedural: (n) => evaluateProceduralNode(n),
    });
    expect(cache.stats().entries).toBe(1);

    // Ensure generated children live ONLY in TransientRenderCache, NOT in DocumentStore or .gfxproj
    expect(store.getNode('proc_phyllotaxis')!.childIds).toEqual([]);
    const zipBytes = saveGfxProjToBytes(store.getState());
    const reloaded = loadGfxProjFromBytes(zipBytes);
    expect(reloaded.document.nodes['proc_phyllotaxis']?.type).toBe('PROCEDURAL');
    expect(reloaded.document.nodes['proc_phyllotaxis']?.childIds).toEqual([]);
    expect(Object.keys(reloaded.document.nodes)).toEqual(
      Object.keys(store.getState().nodes)
    );

    // HeadlessCanvasBackend renders real non-background pixels from cached procedural output
    const backend = new HeadlessCanvasBackend();
    const shot = await backend.captureRegion({
      doc: store.getState(),
      pageId,
      target: 'ARTBOARD',
      nodeId: 'proc_art',
      format: 'png',
      scale: 1,
      cache,
    });
    expect(Array.from(shot.buffer.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(shot.metrics.dominantColors.length).toBeGreaterThanOrEqual(2);

    // Convert PROCEDURAL -> editable layers + Undo/Redo
    const convOps = convertProceduralToEditableLayersOps(
      store.getState(),
      'proc_phyllotaxis',
      { keepGeneratorInstance: false, cache }
    );
    expect(convOps.length).toBeGreaterThan(10);
    const convRes = store.dispatch({
      txId: createNodeId(),
      actor: 'human',
      label: 'Convert Procedural',
      ops: convOps,
    });
    expect(convRes.ok).toBe(true);
    expect(store.getNode('proc_phyllotaxis')).toBeUndefined();
    const groupId = store.getNode('proc_art')!.childIds[0]!;
    expect(store.getNode(groupId)?.type).toBe('GROUP');
    expect(store.getNode(groupId)!.childIds.length).toBe(48);

    expect(store.undo().ok).toBe(true);
    expect(store.getNode('proc_phyllotaxis')?.type).toBe('PROCEDURAL');
    expect(store.redo().ok).toBe(true);
    expect(store.getNode('proc_phyllotaxis')).toBeUndefined();
  });

  it('verifies all 12 Experimental Typography modes and all 13 Print Textures render cleanly via HeadlessCanvasBackend and export SVG', async () => {
    expect(EXPERIMENTAL_TYPE_MODES).toHaveLength(12);
    expect(PRINT_TEXTURE_KINDS).toEqual(ALL_13_PRINT_TEXTURES);

    const fontRegistry = await loadTestFonts();

    // 1. All 12 experimental typography modes lay out non-destructively
    for (const mode of EXPERIMENTAL_TYPE_MODES) {
      const node: TextNode = {
        ...createBaseNodeFields('TEXT', {
          id: `exp_${mode}`,
          name: `Exp_${mode}`,
          size: { width: 260, height: 120 },
          fills: [
            {
              id: createNodeId(),
              type: 'SOLID',
              visible: true,
              opacity: 1,
              blendMode: 'NORMAL',
              color: { r: 0.1, g: 0.15, b: 0.35, a: 1 },
            },
          ],
        }),
        rawText: 'VECTOR 2026',
        runs: [
          {
            start: 0,
            end: 11,
            fontFamily: 'Arial',
            fontWeight: 700,
            fontStyle: 'normal',
            fontSize: 20,
            lineHeight: { unit: 'AUTO', value: 0 },
            letterSpacing: { unit: 'PIXELS', value: 0 },
          },
        ],
        boxMode: 'POINT',
        writingMode: 'HORIZONTAL_TB',
        verticalAlign: 'TOP',
        textAlign: 'LEFT',
        experimental: { mode, seed: 77, params: {} },
      };
      const res = layoutText(node, fontRegistry);
      expect(res.glyphs.length).toBeGreaterThan(0);
    }

    // 2. All 13 print textures apply deterministically on RGBA buffers
    const w = 24;
    const h = 24;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i += 1) {
      rgba[i * 4] = 80 + (i % 24) * 6;
      rgba[i * 4 + 1] = 120;
      rgba[i * 4 + 2] = 200;
      rgba[i * 4 + 3] = 255;
    }
    for (const kind of ALL_13_PRINT_TEXTURES) {
      const layer = createDefaultPrintTextureLayer(kind, {
        intensity: 0.85,
        seed: 123,
      });
      const out1 = applyPrintTexturesToRgba(rgba, w, h, [layer]);
      const out2 = applyPrintTexturesToRgba(rgba, w, h, [layer]);
      expect(out1).toEqual(out2);
      expect(out1).not.toEqual(rgba);
    }

    // 3. Render Experimental Typography + Image with PrintTextures + Textured Shape via HeadlessCanvasBackend & SVG Export
    const sharp = await loadSharp();
    const rawImg = new Uint8Array(32 * 32 * 4);
    for (let y = 0; y < 32; y += 1) {
      for (let x = 0; x < 32; x += 1) {
        const idx = (y * 32 + x) * 4;
        rawImg[idx] = 220;
        rawImg[idx + 1] = 160;
        rawImg[idx + 2] = 90;
        rawImg[idx + 3] = 255;
      }
    }
    const imgPng = new Uint8Array(
      await sharp(rawImg, { raw: { width: 32, height: 32, channels: 4 } })
        .png()
        .toBuffer()
    );

    const store = new DocumentStore(createEmptyDocument('Exp Type & Print Texture Scene'));
    const pageId = store.getState().activePageId;

    const artboard: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: 'p2_mix_art',
        name: 'MixArtboard',
        parentId: pageId,
        size: { width: 420, height: 260 },
        fills: [
          {
            id: createNodeId(),
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.98, g: 0.98, b: 0.99, a: 1 },
          },
        ],
      }),
      clipContent: true,
      layoutGrids: [],
      isArtboard: true,
    };

    const imgNode: ImageNode = {
      ...createBaseNodeFields('IMAGE', {
        id: 'p2_img_tex',
        name: 'HalftonePhoto',
        parentId: 'p2_mix_art',
        transform: [1, 0, 0, 1, 20, 20],
        size: { width: 120, height: 120 },
      }),
      assetId: 'asset_photo',
      scaleMode: 'FILL',
      adjustments: {
        exposure: 0,
        contrast: 0.25,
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
      printTextures: [
        createDefaultPrintTextureLayer('halftone', { intensity: 0.9, seed: 5 }),
        createDefaultPrintTextureLayer('paper', { intensity: 0.4, seed: 9 }),
      ],
    };

    const waveText: TextNode = {
      ...createBaseNodeFields('TEXT', {
        id: 'p2_wave_text',
        name: 'WaveHeadline',
        parentId: 'p2_mix_art',
        transform: [1, 0, 0, 1, 20, 175],
        size: { width: 380, height: 70 },
        fills: [
          {
            id: createNodeId(),
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.1, g: 0.15, b: 0.5, a: 1 },
          },
        ],
      }),
      rawText: 'WAVE TYPOGRAPHY',
      runs: [
        {
          start: 0,
          end: 15,
          fontFamily: 'Arial',
          fontWeight: 700,
          fontStyle: 'normal',
          fontSize: 26,
          lineHeight: { unit: 'AUTO', value: 0 },
          letterSpacing: { unit: 'PIXELS', value: 1 },
        },
      ],
      boxMode: 'POINT',
      writingMode: 'HORIZONTAL_TB',
      verticalAlign: 'TOP',
      textAlign: 'LEFT',
      experimental: {
        mode: 'wave',
        seed: 1,
        params: { amplitude: 20, frequency: 0.05, rotateToTangent: true },
      },
    };

    const texturedShape: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'p2_shape_tex',
        name: 'EtchedBox',
        parentId: 'p2_mix_art',
        transform: [1, 0, 0, 1, 170, 20],
        size: { width: 120, height: 120 },
        fills: [
          {
            id: createNodeId(),
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.85, g: 0.35, b: 0.2, a: 1 },
          },
        ],
        pluginData: {
          __printTextures: {
            layers: [
              createDefaultPrintTextureLayer('etching', { intensity: 0.85, seed: 3 }),
            ],
          },
        },
      }),
      shapeKind: 'RECTANGLE',
    };

    store.dispatch({
      txId: createNodeId(),
      actor: 'human',
      label: 'Build P2 print texture + exp type scene',
      ops: [
        { op: 'create_node', parentId: pageId, node: artboard },
        { op: 'create_node', parentId: 'p2_mix_art', node: imgNode },
        { op: 'create_node', parentId: 'p2_mix_art', node: waveText },
        { op: 'create_node', parentId: 'p2_mix_art', node: texturedShape },
      ],
    });

    const backend = new HeadlessCanvasBackend();
    const cache = new TransientRenderCache<SceneNode[]>();
    const shot = await backend.captureRegion({
      doc: store.getState(),
      pageId,
      target: 'ARTBOARD',
      nodeId: 'p2_mix_art',
      format: 'png',
      scale: 1,
      cache,
      fontRegistry,
      assets: { asset_photo: imgPng },
    });
    const decoded = await decodePngRgba(shot.buffer);
    // Textured shape region (220, 70) should be non-white
    const shapePx = getPixelAt(decoded, 220, 70);
    expect(shapePx[0]).toBeGreaterThan(shapePx[2]);

    const svgRes = await exportNodesToSvgWithReportAsync(
      store.getState(),
      ['p2_mix_art'],
      { fontRegistry, assets: { asset_photo: imgPng }, cache }
    );
    expect(svgRes.svg).toContain('<svg');
    expect(svgRes.warnings.length).toBeGreaterThan(0);
  });

  it('verifies Visual Node Graph (cycle/type rejection, memo cache hits, Subgraph, convert+undo) and Local Exploration batch/interpolate/mutate/insert', async () => {
    // 1. Cycle rejection
    const cyclicGraph: VisualNodeGraph = {
      nodes: [
        { id: 'a', op: 'MathOp', position: { x: 0, y: 0 }, inputs: {} },
        { id: 'b', op: 'MathOp', position: { x: 100, y: 0 }, inputs: {} },
        { id: 'out', op: 'SceneOutput', position: { x: 200, y: 0 }, inputs: {} },
      ],
      edges: [
        { id: 'e1', fromNode: 'a', fromPort: 'result', toNode: 'b', toPort: 'a' },
        { id: 'e2', fromNode: 'b', fromPort: 'result', toNode: 'a', toPort: 'b' },
      ],
    };
    const cycleRes = validateNodeGraph(cyclicGraph);
    expect(cycleRes.ok).toBe(false);
    expect(cycleRes.errors.some((e) => e.code === 'CYCLE')).toBe(true);

    // 2. Socket type mismatch rejection
    const mismatchGraph: VisualNodeGraph = {
      nodes: [
        { id: 'c', op: 'Color', position: { x: 0, y: 0 }, inputs: {} },
        { id: 'm', op: 'MathOp', position: { x: 150, y: 0 }, inputs: {} },
        { id: 'out', op: 'SceneOutput', position: { x: 300, y: 0 }, inputs: {} },
      ],
      edges: [
        { id: 'bad', fromNode: 'c', fromPort: 'color', toNode: 'm', toPort: 'a' },
      ],
    };
    const mismatchRes = validateNodeGraph(mismatchGraph);
    expect(mismatchRes.ok).toBe(false);
    expect(mismatchRes.errors.some((e) => e.code === 'TYPE_MISMATCH')).toBe(true);

    // 3. Incremental memo cache hits on downstream change
    clearDefaultNodeMemoCache();
    const memoCache = createNodeMemoCache();
    const renderCache = new TransientRenderCache<SceneNode[]>();

    const graph: VisualNodeGraph = {
      nodes: [
        { id: 's', op: 'Seed', position: { x: 0, y: 0 }, inputs: { value: 42 } },
        { id: 'v', op: 'Voronoi', position: { x: 180, y: 0 }, inputs: { sites: 12, width: 280, height: 280 } },
        { id: 'c', op: 'Color', position: { x: 180, y: 140 }, inputs: { color: { r: 0.2, g: 0.6, b: 0.9, a: 1 } } },
        { id: 'f', op: 'SetFill', position: { x: 360, y: 50 }, inputs: { opacity: 0.9 } },
        { id: 'o', op: 'SceneOutput', position: { x: 540, y: 50 }, inputs: { name: 'Out' } },
      ],
      edges: [
        { id: 'e1', fromNode: 's', fromPort: 'seed', toNode: 'v', toPort: 'seed' },
        { id: 'e2', fromNode: 'v', fromPort: 'shapes', toNode: 'f', toPort: 'shapes' },
        { id: 'e3', fromNode: 'c', fromPort: 'color', toNode: 'f', toPort: 'color' },
        { id: 'e4', fromNode: 'f', fromPort: 'shapes', toNode: 'o', toPort: 'shapes' },
      ],
    };

    const r1 = await evaluateVisualNodeGraph(graph, {
      seed: 42,
      cache: renderCache,
      nodeId: 'ng_inc',
      memoCache,
    });
    expect(r1.stats.evaluatedNodes).toBe(5);

    const tweaked = structuredClone(graph);
    tweaked.nodes[3]!.inputs.opacity = 0.5;
    const r2 = await evaluateVisualNodeGraph(tweaked, {
      seed: 42,
      cache: renderCache,
      nodeId: 'ng_inc',
      memoCache,
    });
    expect(r2.stats.cacheHits).toBeGreaterThanOrEqual(2);
    expect(r2.nodes[0]!.opacity).toBeCloseTo(0.5, 4);

    // 4. Subgraph evaluation
    const subgraphGraph: VisualNodeGraph = {
      subgraphs: {
        ringSub: {
          nodes: [
            { id: 'sg_n', op: 'Number', position: { x: 0, y: 0 }, inputs: { name: 'count', value: 5 }, exposed: true },
            { id: 'sg_p', op: 'PrimitiveShape', position: { x: 150, y: 0 }, inputs: { shapeKind: 'POLYGON', width: 32, height: 32, pointCount: 5 } },
            { id: 'sg_r', op: 'RepeatRadial', position: { x: 320, y: 0 }, inputs: { radius: 80, center: { x: 150, y: 150 } } },
          ],
          edges: [
            { id: 'se1', fromNode: 'sg_p', fromPort: 'path', toNode: 'sg_r', toPort: 'shapes' },
            { id: 'se2', fromNode: 'sg_n', fromPort: 'value', toNode: 'sg_r', toPort: 'count' },
          ],
        },
      },
      nodes: [
        { id: 'm_sub', op: 'Subgraph', position: { x: 150, y: 0 }, inputs: { subgraphId: 'ringSub', params: { count: 7 } } },
        { id: 'm_out', op: 'SceneOutput', position: { x: 380, y: 0 }, inputs: { name: 'SubOut' } },
      ],
      edges: [
        { id: 'me1', fromNode: 'm_sub', fromPort: 'shapes', toNode: 'm_out', toPort: 'shapes' },
      ],
    };
    expect(validateNodeGraph(subgraphGraph).ok).toBe(true);
    const subRes = await evaluateVisualNodeGraph(subgraphGraph, {
      exposedParams: { count: 7 },
    });
    assertValidSceneNodes(subRes.nodes);
    expect(subRes.nodes).toHaveLength(7);

    // 5. NODE_GRAPH convertToEditableLayers + undo/redo
    const tpl = getNodeGraphTemplate('radial-kinetic-ring')!;
    const store = new DocumentStore(createEmptyDocument('NodeGraph Convert Check'));
    const pageId = store.getState().activePageId;
    const ngNode: NodeGraphNode = {
      ...createBaseNodeFields('NODE_GRAPH', {
        id: 'ng_node_layer',
        name: 'RadialRing',
        parentId: pageId,
        size: { width: tpl.width, height: tpl.height },
      }),
      graph: tpl.graph,
      exposedParams: { ringCount: 10 },
      seed: tpl.seed,
    };
    store.dispatch({
      txId: createNodeId(),
      actor: 'human',
      label: 'Add NodeGraph',
      ops: [{ op: 'create_node', parentId: pageId, node: ngNode }],
    });
    const convOps = await convertNodeGraphToEditableLayersOps(
      store.getState(),
      ngNode.id,
      { keepGraphInstance: false }
    );
    expect(
      store.dispatch({
        txId: createNodeId(),
        actor: 'human',
        label: 'Convert NodeGraph',
        ops: convOps,
      }).ok
    ).toBe(true);
    expect(store.getNode(ngNode.id)).toBeUndefined();
    expect(store.undo().ok).toBe(true);
    expect(store.getNode(ngNode.id)?.type).toBe('NODE_GRAPH');

    // 6. Local Generative Exploration (runLocalExplorationBatch, interpolate, mutate, insert)
    const batch = await runLocalExplorationBatch({
      target: {
        kind: 'PROCEDURAL',
        generatorType: 'voronoi',
        baseParams: { sites: 14, inset: 0.05 },
        width: 240,
        height: 240,
      },
      ranges: [
        { key: 'sites', min: 8, max: 24 },
        { key: 'inset', min: 0.02, max: 0.2 },
      ],
      seedStart: 300,
      count: 4,
      mode: 'LATIN_HYPERCUBE',
    });
    expect(batch.variations).toHaveLength(4);
    for (const v of batch.variations) {
      assertValidSceneNodes(v.nodes);
    }

    const mutated = await mutateExplorationVariation(batch.variations[0]!, 0.25, 888);
    expect(mutated.seed).toBe(888);
    assertValidSceneNodes(mutated.nodes);

    const interp = await interpolateExplorationVariations(
      batch.variations[0]!,
      batch.variations[3]!,
      0.5
    );
    assertValidSceneNodes(interp.nodes);

    const insertOps = createVariationInsertionOps(
      store.getState(),
      pageId,
      interp,
      { x: 50, y: 50 }
    );
    expect(
      store.dispatch({
        txId: createNodeId(),
        actor: 'human',
        label: 'Insert Exploration',
        ops: insertOps,
      }).ok
    ).toBe(true);
  });
});
