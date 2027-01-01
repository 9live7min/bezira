import {
  createBaseNodeFields,
  createNodeId,
  DocumentStore,
  SceneNodeSchema,
  TransientRenderCache,
  type GeneratorType,
  type GeometryGeneratorType,
  type GradientGeneratorType,
  type ProceduralNode,
  type SceneNode,
} from '@vector/core-doc';
import { describe, expect, it } from 'vitest';
import {
  convertProceduralToEditableLayers,
  convertProceduralToEditableLayersOps,
  createSeededNoise2D,
  createSeededPerlin2D,
  curl2D,
  evaluateFlowField,
  evaluateGenerator,
  evaluateProceduralNode,
  fbm2D,
  GENERATOR_CATALOG,
  GEOMETRY_GENERATORS,
  getGeneratorCatalog,
  GRADIENT_GENERATORS,
  mulberry32,
  type RgbaBufferSource,
} from '../index.js';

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

function makeProceduralNode(
  generatorType: GeneratorType,
  seed = 1337,
  params: Record<string, unknown> = {},
  overrides: Partial<ProceduralNode> = {}
): ProceduralNode {
  return {
    ...createBaseNodeFields('PROCEDURAL', {
      id: overrides.id ?? createNodeId(),
      name: overrides.name ?? `Proc_${generatorType}`,
      parentId: overrides.parentId ?? null,
      size: overrides.size ?? { width: 400, height: 400 },
    }),
    generatorType,
    seed,
    params,
    lockSeed: overrides.lockSeed ?? true,
    ...overrides,
  };
}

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
    expect(node.type === 'VECTOR_PATH' || node.type === 'SHAPE').toBe(true);
    if (node.type === 'VECTOR_PATH') {
      expect(node.network.vertices.length).toBeGreaterThanOrEqual(2);
      expect(node.network.segments.length).toBeGreaterThanOrEqual(1);
    }
  }
}

describe('@vector/procedural', () => {
  it('provides deterministic PRNG and seeded Simplex/Perlin/fBm/Curl noise', () => {
    const r1 = mulberry32(42);
    const r2 = mulberry32(42);
    const r3 = mulberry32(99);
    const seq1 = Array.from({ length: 10 }, () => r1());
    const seq2 = Array.from({ length: 10 }, () => r2());
    const seq3 = Array.from({ length: 10 }, () => r3());
    expect(seq1).toEqual(seq2);
    expect(seq1).not.toEqual(seq3);
    for (const v of seq1) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }

    const s1 = createSeededNoise2D(2026);
    const s2 = createSeededNoise2D(2026);
    const p1 = createSeededPerlin2D(2026);
    expect(fbm2D(s1, 1.25, -0.75)).toBe(fbm2D(s2, 1.25, -0.75));
    expect(Math.abs(p1(0.42, 0.84))).toBeLessThanOrEqual(1);

    const curl = curl2D(s1, 0.5, 0.5);
    expect(Math.hypot(curl.x, curl.y)).toBeCloseTo(1, 5);
  });

  it('evaluates ALL 25 geometry generators deterministically with valid SceneNodes', () => {
    expect(Object.keys(GEOMETRY_GENERATORS).sort()).toEqual(
      [...ALL_25_GEOMETRY_GENERATORS].sort()
    );

    for (const genType of ALL_25_GEOMETRY_GENERATORS) {
      const a = evaluateGenerator(genType, {
        width: 320,
        height: 320,
        seed: 777,
        params: {},
      });
      const b = evaluateGenerator(genType, {
        width: 320,
        height: 320,
        seed: 777,
        params: {},
      });
      assertValidSceneNodes(a);
      expect(a).toEqual(b);
    }
  });

  it('supports real RgbaSampleSource in imageLumaGrid and imageColorDistribution', () => {
    const w = 16;
    const h = 16;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const idx = (y * w + x) * 4;
        // Left half bright red, right half dark blue
        if (x < w / 2) {
          data[idx] = 250;
          data[idx + 1] = 20;
          data[idx + 2] = 20;
          data[idx + 3] = 255;
        } else {
          data[idx] = 10;
          data[idx + 1] = 20;
          data[idx + 2] = 60;
          data[idx + 3] = 255;
        }
      }
    }
    const source: RgbaBufferSource = { width: w, height: h, data, id: 'test-img' };

    const lumaNodes = evaluateGenerator('imageLumaGrid', {
      width: 200,
      height: 200,
      seed: 101,
      params: { cols: 4, rows: 2 },
      imageSampler: source,
    });
    expect(lumaNodes.length).toBe(8);
    // Left column (red, brighter) should produce larger dot than right column (dark blue)
    expect(lumaNodes[0]!.size.width).toBeGreaterThan(lumaNodes[3]!.size.width);

    const colorNodes = evaluateGenerator('imageColorDistribution', {
      width: 200,
      height: 200,
      seed: 101,
      params: { count: 24 },
      imageSampler: source,
    });
    assertValidSceneNodes(colorNodes);
  });

  it('evaluates ALL 10 gradient art generators deterministically with valid SceneNodes', () => {
    expect(Object.keys(GRADIENT_GENERATORS).sort()).toEqual(
      [...ALL_10_GRADIENT_GENERATORS].sort()
    );

    for (const genType of ALL_10_GRADIENT_GENERATORS) {
      const a = evaluateGenerator(genType, {
        width: 360,
        height: 360,
        seed: 9001,
        params: {},
      });
      const b = evaluateGenerator(genType, {
        width: 360,
        height: 360,
        seed: 9001,
        params: {},
      });
      assertValidSceneNodes(a);
      expect(a).toEqual(b);

      const hasGradientOrColor = a.some(
        (n) =>
          n.fills.some(
            (f) =>
              f.type === 'GRADIENT_FREEFORM' ||
              f.type === 'GRADIENT_LINEAR' ||
              f.type === 'GRADIENT_RADIAL' ||
              f.type === 'SOLID'
          )
      );
      expect(hasGradientOrColor).toBe(true);
    }

    const mesh = evaluateGenerator('multiPointMesh', {
      width: 300,
      height: 300,
      seed: 42,
      params: { cols: 3, rows: 3 },
    });
    expect(mesh[0]!.fills[0]!.type).toBe('GRADIENT_FREEFORM');
    if (mesh[0]!.fills[0]!.type === 'GRADIENT_FREEFORM') {
      expect(mesh[0]!.fills[0]!.mode).toBe('MESH');
      expect(mesh[0]!.fills[0]!.meshGrid?.vertices.length).toBe(16);
    }
  });

  it('evaluates flowField across Perlin/Simplex/Curl, attractors/repulsors, guidePath, and imageLuma', () => {
    for (const fieldType of ['PERLIN', 'SIMPLEX', 'CURL'] as const) {
      const nodes = evaluateFlowField({
        width: 400,
        height: 400,
        seed: 555,
        fieldType,
        count: 30,
        steps: 24,
        stepSize: 6,
        damping: 0.2,
        turbulence: 0.3,
        densityVariation: 0.4,
        attractors: [{ x: 200, y: 200, strength: 1.4, radius: 160 }],
        repulsors: [{ x: 80, y: 80, strength: 1.0, radius: 100 }],
        guidePath: [
          { x: 40, y: 360 },
          { x: 200, y: 200 },
          { x: 360, y: 40 },
        ],
        imageLuma: (u, v) => ({ r: u, g: v, b: 0.5, a: 1 }),
      });

      assertValidSceneNodes(nodes);
      // Verify cubic Bezier tangent handles are fitted
      const first = nodes[0]!;
      expect(first.type).toBe('VECTOR_PATH');
      if (first.type === 'VECTOR_PATH' && first.network.segments.length > 1) {
        const hasCubicHandles = first.network.segments.some(
          (s) => s.tangentStart !== undefined || s.tangentEnd !== undefined
        );
        expect(hasCubicHandles).toBe(true);
      }
    }
  });

  it('simulates 5,000 particles x 100 steps comfortably fast', () => {
    const t0 = Date.now();
    const streamlines = evaluateFlowField({
      width: 1000,
      height: 1000,
      seed: 2026,
      fieldType: 'CURL',
      count: 5000,
      steps: 100,
      stepSize: 5,
      damping: 0.15,
    });
    const elapsedMs = Date.now() - t0;

    expect(streamlines.length).toBeGreaterThanOrEqual(4500);
    expect(elapsedMs).toBeLessThan(2000);
  });

  it('exposes complete GENERATOR_CATALOG with bilingual labels, schemas, and valid presets', () => {
    const catalog = getGeneratorCatalog();
    expect(catalog.length).toBe(37); // 25 geo + 10 gradient + flowField + particleSystem

    for (const genType of [
      ...ALL_25_GEOMETRY_GENERATORS,
      ...ALL_10_GRADIENT_GENERATORS,
      'flowField',
      'particleSystem',
    ] as const) {
      const spec = GENERATOR_CATALOG[genType];
      expect(spec).toBeDefined();
      expect(spec.labels['zh-CN'].length).toBeGreaterThan(0);
      expect(spec.labels['en-US'].length).toBeGreaterThan(0);
      expect(spec.paramsSchema.length).toBeGreaterThan(0);
      expect(spec.presets.length).toBeGreaterThan(0);

      for (const preset of spec.presets) {
        const out = evaluateGenerator(genType, {
          width: 240,
          height: 240,
          seed: preset.seed ?? 1337,
          params: preset.params,
        });
        expect(out.length).toBeGreaterThan(0);
      }
    }
  });

  it('caches evaluated ProceduralNode outputs in TransientRenderCache without mutating store', () => {
    const cache = new TransientRenderCache<SceneNode[]>();
    const node = makeProceduralNode('voronoi', 123, { sites: 16 });

    const out1 = evaluateProceduralNode(node, { cache });
    expect(out1.length).toBeGreaterThan(0);
    expect(cache.stats().misses).toBe(1);
    expect(cache.stats().hits).toBe(0);
    expect(cache.stats().entries).toBe(1);

    const out2 = evaluateProceduralNode(node, { cache });
    expect(out2).toBe(out1);
    expect(cache.stats().hits).toBe(1);

    // Changing params or seed causes recomputation
    const mutated: ProceduralNode = { ...node, seed: 456 };
    const out3 = evaluateProceduralNode(mutated, { cache });
    expect(out3).not.toBe(out1);
    expect(out3).not.toEqual(out1);
    expect(cache.stats().misses).toBe(2);
  });

  it('materializes PROCEDURAL nodes into editable GROUP + layers via convertProceduralToEditableLayersOps', () => {
    const store = new DocumentStore();
    const pageId = store.getState().activePageId;
    const procNode = makeProceduralNode('phyllotaxis', 88, { count: 25 }, {
      id: 'proc_test_1',
      parentId: pageId,
      name: 'Sunflower',
    });

    const addRes = store.dispatch({
      txId: 'add_proc',
      actor: 'human',
      label: 'Add Procedural Node',
      ops: [{ op: 'create_node', parentId: pageId, node: procNode }],
    });
    expect(addRes.ok).toBe(true);

    // 1. Convert keeping generator instance
    const keepOps = convertProceduralToEditableLayersOps(
      store.getState(),
      procNode.id,
      { keepGeneratorInstance: true }
    );
    expect(keepOps.length).toBe(26); // 1 group + 25 shapes
    expect(keepOps.some((o) => o.op === 'delete_node')).toBe(false);

    // 2. Convert replacing generator instance
    const convRes = convertProceduralToEditableLayers(store, procNode.id, {
      keepGeneratorInstance: false,
    });
    expect(convRes.ok).toBe(true);

    const stateAfter = store.getState();
    expect(stateAfter.nodes[procNode.id]).toBeUndefined();
    const pageChildren = stateAfter.nodes[pageId]!.childIds;
    expect(pageChildren.length).toBe(1);

    const groupNode = stateAfter.nodes[pageChildren[0]!]!;
    expect(groupNode.type).toBe('GROUP');
    expect(groupNode.childIds.length).toBe(25);
    for (const cid of groupNode.childIds) {
      const child = stateAfter.nodes[cid]!;
      expect(child.type === 'SHAPE' || child.type === 'VECTOR_PATH').toBe(true);
    }

    // Undo restores the original PROCEDURAL node cleanly
    const undoRes = store.undo();
    expect(undoRes.ok).toBe(true);
    expect(store.getState().nodes[procNode.id]?.type).toBe('PROCEDURAL');
  });

  it('supports up to 2,000 sites in voronoi generator without clamping to 250', () => {
    const sitesParam = GENERATOR_CATALOG.voronoi.paramsSchema.find(
      (p) => p.key === 'sites'
    );
    expect(sitesParam).toBeDefined();
    expect(sitesParam?.default).toBe(28);
    expect(sitesParam?.max).toBe(2000);

    const cells = evaluateGenerator('voronoi', {
      width: 1600,
      height: 1200,
      seed: 42,
      params: { sites: 1000, relaxations: 1, inset: 0.06, filled: true },
    });
    expect(cells.length).toBeGreaterThanOrEqual(900);
    expect(cells.length).toBeLessThanOrEqual(1000);
    assertValidSceneNodes(cells.slice(0, 25));
  });
});
