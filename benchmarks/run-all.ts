import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  createBaseNodeFields,
  createEmptyDocument,
  createNodeId,
  DocumentStore,
  TransientRenderCache,
  type DocOp,
  type DocumentState,
  type FrameNode,
  type ImageNode,
  type Paint,
  type SceneNode,
  type ShapeKind,
  type ShapeNode,
  type TextNode,
  type Transaction,
  type VectorNetwork,
  type VectorPathNode,
  type VectorSegment,
  type VectorVertex,
} from '../packages/core-doc/dist/index.js';
import {
  booleanOperateNetworks,
  hitTestDocument,
  initPathKit,
  simplifyVectorNetwork,
  SpatialIndex,
} from '../packages/geometry/dist/index.js';
import { VectorDaemonServer } from '../packages/mcp-server/dist/index.js';
import {
  buildVectorPathNode,
  evaluateFlowField,
  evaluateGenerator,
  hashSeed,
  makePalette,
  makeSolidFill,
  makeStroke,
  mulberry32,
  polylineToVectorNetwork,
  samplePaletteColor,
} from '../packages/procedural/dist/index.js';
import {
  prewarmDocumentRenderCache,
  renderDocumentToContext,
  type CanvasRenderContext,
  type OffscreenCanvasLike,
  type ViewportCamera,
} from '../packages/renderer/dist/index.js';
import { HeadlessCanvasBackend } from '../packages/renderer/dist/headless.js';
import {
  loadGfxProjFromBytes,
  saveGfxProjToBytes,
} from '../packages/storage/dist/index.js';
import { WalRecoveryStore } from '../packages/storage/dist/node-fs.js';
import { FontRegistry } from '../packages/typography/dist/index.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const MONOREPO_ROOT = path.resolve(THIS_DIR, '..');

const rendererRequire = createRequire(
  path.join(MONOREPO_ROOT, 'packages', 'renderer', 'package.json')
);
const proceduralRequire = createRequire(
  path.join(MONOREPO_ROOT, 'packages', 'procedural', 'package.json')
);
const mcpRequire = createRequire(
  path.join(MONOREPO_ROOT, 'packages', 'mcp-server', 'package.json')
);

async function loadExternalDeps() {
  const [canvasMod, sharpMod, d3DelaunayMod, mcpClientMod, mcpHttpMod] =
    await Promise.all([
      import(pathToFileURL(rendererRequire.resolve('@napi-rs/canvas')).href),
      import(pathToFileURL(rendererRequire.resolve('sharp')).href),
      import(pathToFileURL(proceduralRequire.resolve('d3-delaunay')).href),
      import(
        pathToFileURL(
          mcpRequire.resolve('@modelcontextprotocol/sdk/client/index.js')
        ).href
      ),
      import(
        pathToFileURL(
          mcpRequire.resolve(
            '@modelcontextprotocol/sdk/client/streamableHttp.js'
          )
        ).href
      ),
    ]);

  return {
    createCanvas: canvasMod.createCanvas as typeof import('@napi-rs/canvas').createCanvas,
    sharp: (sharpMod.default ?? sharpMod) as typeof import('sharp'),
    Delaunay: d3DelaunayMod.Delaunay as typeof import('d3-delaunay').Delaunay,
    Client: mcpClientMod.Client as typeof import('@modelcontextprotocol/sdk/client/index.js').Client,
    StreamableHTTPClientTransport: mcpHttpMod.StreamableHTTPClientTransport as typeof import('@modelcontextprotocol/sdk/client/streamableHttp.js').StreamableHTTPClientTransport,
  };
}

function maybeGc(): void {
  const g = globalThis as unknown as { gc?: () => void };
  if (typeof g.gc === 'function') {
    g.gc();
  }
}

function fmtMs(ms: number): string {
  return ms < 0.1 ? `${ms.toFixed(4)} ms` : `${ms.toFixed(2)} ms`;
}

function fmtMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function makeSolidPaint(r: number, g: number, b: number, a = 1): Paint {
  return {
    id: createNodeId(),
    type: 'SOLID',
    visible: true,
    opacity: 1,
    blendMode: 'NORMAL',
    color: { r, g, b, a },
  };
}

function makeCubicLoopNetwork(
  cx: number,
  cy: number,
  baseRadius: number,
  amplitude: number,
  lobes: number,
  segmentsCount: number,
  phaseOffset = 0
): VectorNetwork {
  const vertices: VectorVertex[] = new Array(segmentsCount);
  const segments: VectorSegment[] = new Array(segmentsCount);
  const loop: string[] = new Array(segmentsCount);

  const pts: Array<{ x: number; y: number; tx: number; ty: number }> =
    new Array(segmentsCount);

  const dTheta = (Math.PI * 2) / segmentsCount;
  for (let i = 0; i < segmentsCount; i += 1) {
    const theta = i * dTheta + phaseOffset;
    const r = baseRadius + amplitude * Math.sin(lobes * theta);
    const drdTheta = amplitude * lobes * Math.cos(lobes * theta);
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);

    const x = cx + r * cosT;
    const y = cy + r * sinT;
    // Derivative dP/dTheta
    const dx = drdTheta * cosT - r * sinT;
    const dy = drdTheta * sinT + r * cosT;
    // Hermite-to-cubic handle length = dTheta / 3
    const handleScale = dTheta / 3;
    pts[i] = {
      x,
      y,
      tx: dx * handleScale,
      ty: dy * handleScale,
    };
    vertices[i] = {
      id: `v_${i}`,
      x,
      y,
      handleMirroring: 'ANGLE_AND_LENGTH',
    };
  }

  for (let i = 0; i < segmentsCount; i += 1) {
    const nextIdx = (i + 1) % segmentsCount;
    const cur = pts[i]!;
    const nxt = pts[nextIdx]!;
    const segId = `s_${i}`;
    segments[i] = {
      id: segId,
      start: `v_${i}`,
      end: `v_${nextIdx}`,
      tangentStart: { x: cur.tx, y: cur.ty },
      tangentEnd: { x: -nxt.tx, y: -nxt.ty },
    };
    loop[i] = segId;
  }

  return {
    vertices,
    segments,
    regions: [{ fillRule: 'nonzero', loops: [loop] }],
  };
}

function makeSimpleCubicBlobNetwork(
  w: number,
  h: number,
  seedOffset: number
): VectorNetwork {
  const k = 0.5522847498;
  const rx = w * 0.5;
  const ry = h * 0.5;
  const wobble = (seedOffset % 7) * 0.04;
  const vertices: VectorVertex[] = [
    { id: 'v_0', x: rx, y: 0, handleMirroring: 'ANGLE_AND_LENGTH' },
    { id: 'v_1', x: w, y: ry, handleMirroring: 'ANGLE_AND_LENGTH' },
    { id: 'v_2', x: rx, y: h, handleMirroring: 'ANGLE_AND_LENGTH' },
    { id: 'v_3', x: 0, y: ry, handleMirroring: 'ANGLE_AND_LENGTH' },
  ];
  const segments: VectorSegment[] = [
    {
      id: 's_0',
      start: 'v_0',
      end: 'v_1',
      tangentStart: { x: rx * (k + wobble), y: 0 },
      tangentEnd: { x: 0, y: -ry * k },
    },
    {
      id: 's_1',
      start: 'v_1',
      end: 'v_2',
      tangentStart: { x: 0, y: ry * (k - wobble) },
      tangentEnd: { x: rx * k, y: 0 },
    },
    {
      id: 's_2',
      start: 'v_2',
      end: 'v_3',
      tangentStart: { x: -rx * (k + wobble), y: 0 },
      tangentEnd: { x: 0, y: ry * k },
    },
    {
      id: 's_3',
      start: 'v_3',
      end: 'v_0',
      tangentStart: { x: 0, y: -ry * k },
      tangentEnd: { x: -rx * (k - wobble), y: 0 },
    },
  ];
  return {
    vertices,
    segments,
    regions: [{ fillRule: 'nonzero', loops: [['s_0', 's_1', 's_2', 's_3']] }],
  };
}

async function loadSystemFonts(): Promise<{
  registry: FontRegistry;
  loadedFamilies: string[];
}> {
  const registry = new FontRegistry();
  const loadedFamilies: string[] = [];
  const candidates: Array<[string, string]> = [
    ['C:\\Windows\\Fonts\\arial.ttf', 'Arial'],
    ['C:\\Windows\\Fonts\\segoeui.ttf', 'Segoe UI'],
  ];
  for (const [fontPath, family] of candidates) {
    try {
      await fs.access(fontPath);
      await registry.loadFontFile(fontPath, family);
      loadedFamilies.push(family);
    } catch {
      // Optional font file not present
    }
  }
  return { registry, loadedFamilies };
}

function buildMixed1000Doc(): {
  doc: DocumentState;
  pageId: string;
  artboardId: string;
  counts: { shapes: number; paths: number; texts: number; total: number };
} {
  const doc = createEmptyDocument('Bench1_1000_Mixed');
  const pageId = doc.activePageId;
  const page = doc.nodes[pageId]!;

  const artboardId = 'bench1_artboard';
  const artboard: FrameNode = {
    ...createBaseNodeFields('FRAME', {
      id: artboardId,
      name: 'Bench1Artboard',
      parentId: pageId,
      transform: [1, 0, 0, 1, 0, 0],
      size: { width: 2400, height: 1800 },
      fills: [makeSolidPaint(0.06, 0.08, 0.13, 1)],
    }),
    clipContent: true,
    layoutGrids: [],
    isArtboard: true,
  };
  doc.nodes[artboardId] = artboard;
  page.childIds.push(artboardId);

  const shapeKinds: ShapeKind[] = ['RECTANGLE', 'ELLIPSE', 'POLYGON', 'STAR'];
  let shapes = 0;
  let paths = 0;
  let texts = 0;

  for (let i = 0; i < 1000; i += 1) {
    const col = i % 40;
    const row = Math.floor(i / 40);
    const x = 30 + col * 58;
    const y = 30 + row * 68;
    const r = ((i * 37) % 255) / 255;
    const g = ((i * 73) % 255) / 255;
    const b = ((i * 113) % 255) / 255;

    if (i % 5 === 4) {
      // 200 Text nodes
      const id = `b1_text_${i}`;
      const textNode: TextNode = {
        ...createBaseNodeFields('TEXT', {
          id,
          name: `Label_${i}`,
          parentId: artboardId,
          transform: [1, 0, 0, 1, x, y],
          size: { width: 52, height: 20 },
          fills: [makeSolidPaint(0.95, 0.97, 1, 1)],
        }),
        rawText: `L${i}`,
        runs: [
          {
            start: 0,
            end: `L${i}`.length,
            fontFamily: 'Arial',
            fontWeight: 600,
            fontStyle: 'normal',
            fontSize: 11,
            lineHeight: { unit: 'AUTO', value: 0 },
            letterSpacing: { unit: 'PIXELS', value: 0 },
          },
        ],
        boxMode: 'AREA_FIXED',
        writingMode: 'HORIZONTAL_TB',
        verticalAlign: 'TOP',
        textAlign: 'LEFT',
      };
      doc.nodes[id] = textNode;
      artboard.childIds.push(id);
      texts += 1;
    } else if (i % 2 === 1) {
      // 400 VectorPath nodes (cubic Bezier blobs)
      const id = `b1_path_${i}`;
      const net = makeSimpleCubicBlobNetwork(42, 42, i);
      const pathNode: VectorPathNode = {
        ...createBaseNodeFields('VECTOR_PATH', {
          id,
          name: `Path_${i}`,
          parentId: artboardId,
          transform: [1, 0, 0, 1, x, y],
          size: { width: 42, height: 42 },
          fills: [makeSolidPaint(r, g, b, 0.85)],
        }),
        network: net,
        fillRule: 'nonzero',
      };
      doc.nodes[id] = pathNode;
      artboard.childIds.push(id);
      paths += 1;
    } else {
      // 400 Shape nodes
      const id = `b1_shape_${i}`;
      const kind = shapeKinds[(i >> 1) % shapeKinds.length]!;
      const shapeNode: ShapeNode = {
        ...createBaseNodeFields('SHAPE', {
          id,
          name: `Shape_${i}`,
          parentId: artboardId,
          transform: [1, 0, 0, 1, x, y],
          size: { width: 44, height: 44 },
          fills: [makeSolidPaint(r, g, b, 0.9)],
        }),
        shapeKind: kind,
        ...(kind === 'RECTANGLE' ? { cornerRadii: [6, 6, 6, 6] } : {}),
        ...(kind === 'POLYGON' ? { pointCount: 6 } : {}),
        ...(kind === 'STAR' ? { pointCount: 5, innerRadius: 0.45 } : {}),
      };
      doc.nodes[id] = shapeNode;
      artboard.childIds.push(id);
      shapes += 1;
    }
  }

  return {
    doc,
    pageId,
    artboardId,
    counts: { shapes, paths, texts, total: shapes + paths + texts },
  };
}

function build10000LayerDoc(includeComplexNet = false): {
  doc: DocumentState;
  pageId: string;
  layerCount: number;
  samplePoints: Array<{ x: number; y: number }>;
} {
  const doc = createEmptyDocument('Bench_10000_Layers');
  const pageId = doc.activePageId;
  const page = doc.nodes[pageId]!;
  const cols = 100;
  const spacing = 120;
  const layerCount = 10_000;

  for (let i = 0; i < layerCount; i += 1) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = col * spacing;
    const y = row * spacing;
    const id = `n10k_${i}`;
    const r = ((i * 29) % 255) / 255;
    const g = ((i * 61) % 255) / 255;
    const b = ((i * 97) % 255) / 255;

    if (includeComplexNet && i % 5 === 0) {
      const pathNode: VectorPathNode = {
        ...createBaseNodeFields('VECTOR_PATH', {
          id,
          name: `Layer_${i}`,
          parentId: pageId,
          transform: [1, 0, 0, 1, x, y],
          size: { width: 84, height: 84 },
          fills: [makeSolidPaint(r, g, b, 0.9)],
        }),
        network: makeSimpleCubicBlobNetwork(84, 84, i),
        fillRule: 'nonzero',
      };
      doc.nodes[id] = pathNode;
    } else {
      const shapeNode: ShapeNode = {
        ...createBaseNodeFields('SHAPE', {
          id,
          name: `Layer_${i}`,
          parentId: pageId,
          transform: [1, 0, 0, 1, x, y],
          size: { width: 84, height: 84 },
          fills: [makeSolidPaint(r, g, b, 0.9)],
        }),
        shapeKind: i % 2 === 0 ? 'RECTANGLE' : 'ELLIPSE',
        ...(i % 2 === 0 ? { cornerRadii: [8, 8, 8, 8] } : {}),
      };
      doc.nodes[id] = shapeNode;
    }
    page.childIds.push(id);
  }

  const samplePoints: Array<{ x: number; y: number }> = [];
  for (let k = 0; k < 50; k += 1) {
    const idx = (k * 199) % layerCount;
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    samplePoints.push({ x: col * spacing + 42, y: row * spacing + 42 });
  }

  return { doc, pageId, layerCount, samplePoints };
}

function parseJsonToolText(res: {
  content: Array<{ type: string; text?: string }>;
}): Record<string, unknown> {
  const block = res.content.find((c) => c.type === 'text');
  if (!block || !block.text) {
    throw new Error('Expected text content block in MCP tool response.');
  }
  return JSON.parse(block.text) as Record<string, unknown>;
}

async function main() {
  const deps = await loadExternalDeps();
  const { registry: fontRegistry, loadedFamilies } = await loadSystemFonts();

  const cpus = os.cpus();
  const env = {
    timestampIso: new Date().toISOString(),
    platform: os.platform(),
    arch: os.arch(),
    osRelease: os.release(),
    cpuModel: cpus[0]?.model ?? 'Unknown',
    cpuCores: cpus.length,
    cpuSpeedMhz: cpus[0]?.speed ?? 0,
    totalMemBytes: os.totalmem(),
    freeMemBytes: os.freemem(),
    nodeVersion: process.version,
    v8Version: process.versions.v8,
    loadedFonts: loadedFamilies,
  };

  console.log('========================================================================');
  console.log('Vector Studio — P4 Performance Benchmark Suite');
  console.log('========================================================================');
  console.log(`Timestamp : ${env.timestampIso}`);
  console.log(`OS        : ${env.platform} ${env.arch} (release ${env.osRelease})`);
  console.log(`CPU       : ${env.cpuModel} (${env.cpuCores} logical cores @ ${env.cpuSpeedMhz} MHz)`);
  console.log(`Memory    : ${fmtMb(env.totalMemBytes)} total (${fmtMb(env.freeMemBytes)} free)`);
  console.log(`Runtime   : Node.js ${env.nodeVersion} (V8 ${env.v8Version})`);
  console.log(`Fonts     : ${loadedFamilies.length > 0 ? loadedFamilies.join(', ') : 'Metric fallback'}`);
  console.log('------------------------------------------------------------------------\n');

  const results: Record<string, unknown> = { env };

  // =========================================================================
  // BENCH 1: 1,000 Mixed Vector/Text Layers Render & 10 Pan/Zoom Frames
  // =========================================================================
  {
    console.log('[Bench 1] 1,000 Mixed Vector/Text Layers Render + 10 Pan/Zoom Frames...');
    maybeGc();
    const heapBefore = process.memoryUsage().heapUsed;
    const { doc, pageId, artboardId, counts } = buildMixed1000Doc();
    const backend = new HeadlessCanvasBackend();
    backend.syncFonts(fontRegistry);

    const cache = new TransientRenderCache<SceneNode[]>();
    await prewarmDocumentRenderCache(doc, cache, { pageId });

    // Full HeadlessCanvasBackend PNG capture (1280x720 viewport)
    const capStart = performance.now();
    const capRes = await backend.captureRegion({
      doc,
      pageId,
      target: 'VIEWPORT',
      width: 1280,
      height: 720,
      scale: 1,
      format: 'png',
      camera: { panX: 40, panY: 20, zoom: 0.5 },
      cache,
      fontRegistry,
    });
    const fullCaptureMs = performance.now() - capStart;

    // 10 pan/zoom frames via renderDocumentToContext on @napi-rs/canvas
    const vpW = 1280;
    const vpH = 720;
    const canvas = deps.createCanvas(vpW, vpH);
    const skCtx = canvas.getContext('2d');
    const createOffscreenCanvas = (w: number, h: number): OffscreenCanvasLike => {
      const oc = deps.createCanvas(w, h);
      return {
        canvas: oc,
        ctx: oc.getContext('2d') as unknown as CanvasRenderContext,
        width: w,
        height: h,
      };
    };

    const spatial = new SpatialIndex();
    spatial.rebuild(doc, pageId);

    // Warmup frame
    renderDocumentToContext(skCtx as unknown as CanvasRenderContext, doc, {
      pageId,
      camera: { panX: 0, panY: 0, zoom: 0.55 },
      width: vpW,
      height: vpH,
      devicePixelRatio: 1,
      cache,
      spatialIndex: spatial,
      fontRegistry,
      createOffscreenCanvas,
    });

    const frameTimes: number[] = [];
    let totalRendered = 0;
    let totalCulled = 0;

    for (let f = 0; f < 10; f += 1) {
      const cam: ViewportCamera = {
        panX: -f * 45 + 20,
        panY: -f * 30 + 15,
        zoom: 0.45 + f * 0.08,
      };
      const t0 = performance.now();
      const stats = renderDocumentToContext(
        skCtx as unknown as CanvasRenderContext,
        doc,
        {
          pageId,
          camera: cam,
          width: vpW,
          height: vpH,
          devicePixelRatio: 1,
          cache,
          spatialIndex: spatial,
          fontRegistry,
          createOffscreenCanvas,
        }
      );
      frameTimes.push(performance.now() - t0);
      totalRendered += stats.renderedNodes;
      totalCulled += stats.culledNodes;
    }

    const heapAfter = process.memoryUsage().heapUsed;
    const avgFrameMs =
      frameTimes.reduce((a, b) => a + b, 0) / frameTimes.length;
    const minFrameMs = Math.min(...frameTimes);
    const maxFrameMs = Math.max(...frameTimes);
    const fps = 1000 / avgFrameMs;

    results.bench1 = {
      counts,
      artboardId,
      fullCapturePngBytes: capRes.buffer.byteLength,
      fullCaptureMs,
      frames: 10,
      avgFrameMs,
      minFrameMs,
      maxFrameMs,
      effectiveFps: fps,
      avgRenderedNodes: totalRendered / 10,
      avgCulledNodes: totalCulled / 10,
      heapDeltaBytes: heapAfter - heapBefore,
    };

    console.log(
      `  Mix: ${counts.shapes} shapes + ${counts.paths} cubic paths + ${counts.texts} text = ${counts.total} nodes`
    );
    console.log(
      `  HeadlessCanvasBackend PNG capture (1280x720): ${fmtMs(fullCaptureMs)} (${(capRes.buffer.byteLength / 1024).toFixed(1)} KB)`
    );
    console.log(
      `  10 pan/zoom frames: avg ${fmtMs(avgFrameMs)}/frame (min ${fmtMs(minFrameMs)}, max ${fmtMs(maxFrameMs)}) => ${fps.toFixed(1)} FPS`
    );
    console.log(
      `  Avg rendered/culled per frame: ${(totalRendered / 10).toFixed(1)} / ${(totalCulled / 10).toFixed(1)} | Heap delta: ${fmtMb(heapAfter - heapBefore)}\n`
    );
  }

  // =========================================================================
  // BENCH 2: 10,000 Layers SpatialIndex (rbush) Build, Culling, hitTestDocument & Render
  // =========================================================================
  {
    console.log('[Bench 2] 10,000 Layers SpatialIndex Build, Culling, hitTestDocument & Render...');
    maybeGc();
    const heapBeforeBuild = process.memoryUsage().heapUsed;
    const { doc, pageId, layerCount, samplePoints } = build10000LayerDoc(true);

    const spatial = new SpatialIndex();
    const buildStart = performance.now();
    spatial.rebuild(doc, pageId);
    const buildMs = performance.now() - buildStart;
    const heapAfterBuild = process.memoryUsage().heapUsed;

    // 10 pan frames viewport frustum culling via SpatialIndex.searchRect
    const vpW = 1280;
    const vpH = 720;
    const cullTimes: number[] = [];
    let cullCandidateSum = 0;

    for (let f = 0; f < 10; f += 1) {
      const viewRect = {
        x: f * 850,
        y: f * 620,
        width: vpW,
        height: vpH,
      };
      const t0 = performance.now();
      const visibleIds = spatial.searchRect(viewRect);
      cullTimes.push(performance.now() - t0);
      cullCandidateSum += visibleIds.length;
    }

    // hitTestDocument point query latency (50 points): SpatialIndex-indexed vs unindexed baseline vs SpatialIndex.hitPoint
    const hitDocIndexedTimes: number[] = [];
    let hitDocIndexedCount = 0;
    for (const pt of samplePoints) {
      const t0 = performance.now();
      const hits = hitTestDocument(doc, pageId, pt, {
        deep: true,
        spatialIndex: spatial,
      });
      hitDocIndexedTimes.push(performance.now() - t0);
      hitDocIndexedCount += hits.length;
    }

    const hitDocUnindexedTimes: number[] = [];
    let hitDocUnindexedCount = 0;
    for (const pt of samplePoints) {
      const t0 = performance.now();
      const hits = hitTestDocument(doc, pageId, pt, { deep: true });
      hitDocUnindexedTimes.push(performance.now() - t0);
      hitDocUnindexedCount += hits.length;
    }

    const hitIndexTimes: number[] = [];
    let hitIndexCount = 0;
    for (const pt of samplePoints) {
      const t0 = performance.now();
      const hits = spatial.hitPoint(pt, 0);
      hitIndexTimes.push(performance.now() - t0);
      hitIndexCount += hits.length;
    }

    // 10 pan frames HeadlessCanvasBackend / renderDocumentToContext with SpatialIndex
    const canvas = deps.createCanvas(vpW, vpH);
    const skCtx = canvas.getContext('2d');
    const cache = new TransientRenderCache<SceneNode[]>();
    const createOffscreenCanvas = (w: number, h: number): OffscreenCanvasLike => {
      const oc = deps.createCanvas(w, h);
      return {
        canvas: oc,
        ctx: oc.getContext('2d') as unknown as CanvasRenderContext,
        width: w,
        height: h,
      };
    };

    const renderTimes: number[] = [];
    let renderedSum = 0;
    let culledSum = 0;
    for (let f = 0; f < 10; f += 1) {
      const cam: ViewportCamera = {
        panX: -(f * 850),
        panY: -(f * 620),
        zoom: 1,
      };
      const t0 = performance.now();
      const stats = renderDocumentToContext(
        skCtx as unknown as CanvasRenderContext,
        doc,
        {
          pageId,
          camera: cam,
          width: vpW,
          height: vpH,
          devicePixelRatio: 1,
          cache,
          spatialIndex: spatial,
          fontRegistry,
          createOffscreenCanvas,
        }
      );
      renderTimes.push(performance.now() - t0);
      renderedSum += stats.renderedNodes;
      culledSum += stats.culledNodes;
    }

    const backend = new HeadlessCanvasBackend();
    const capStart = performance.now();
    const capRes = await backend.captureRegion({
      doc,
      pageId,
      target: 'VIEWPORT',
      width: vpW,
      height: vpH,
      scale: 1,
      format: 'png',
      camera: { panX: -1200, panY: -1200, zoom: 1 },
      spatialIndex: spatial,
      cache,
      fontRegistry,
    });
    const headlessCapMs = performance.now() - capStart;

    const avgCullMs = cullTimes.reduce((a, b) => a + b, 0) / cullTimes.length;
    const avgHitDocIndexedMs =
      hitDocIndexedTimes.reduce((a, b) => a + b, 0) / hitDocIndexedTimes.length;
    const maxHitDocIndexedMs = Math.max(...hitDocIndexedTimes);
    const avgHitDocUnindexedMs =
      hitDocUnindexedTimes.reduce((a, b) => a + b, 0) /
      hitDocUnindexedTimes.length;
    const maxHitDocUnindexedMs = Math.max(...hitDocUnindexedTimes);
    const hitDocSpeedup = avgHitDocUnindexedMs / Math.max(1e-6, avgHitDocIndexedMs);
    const avgHitIndexMs =
      hitIndexTimes.reduce((a, b) => a + b, 0) / hitIndexTimes.length;
    const avgRenderMs =
      renderTimes.reduce((a, b) => a + b, 0) / renderTimes.length;
    const renderFps = 1000 / avgRenderMs;

    results.bench2 = {
      layerCount,
      spatialIndexSize: spatial.size,
      buildMs,
      buildHeapDeltaBytes: heapAfterBuild - heapBeforeBuild,
      avgCullMs,
      avgVisibleCandidates: cullCandidateSum / 10,
      avgHitTestDocumentIndexedMs: avgHitDocIndexedMs,
      maxHitTestDocumentIndexedMs: maxHitDocIndexedMs,
      avgHitTestDocumentIndexedHits: hitDocIndexedCount / samplePoints.length,
      avgHitTestDocumentUnindexedMs: avgHitDocUnindexedMs,
      maxHitTestDocumentUnindexedMs: maxHitDocUnindexedMs,
      avgHitTestDocumentUnindexedHits:
        hitDocUnindexedCount / samplePoints.length,
      hitTestDocumentSpeedup: hitDocSpeedup,
      avgSpatialHitPointMs: avgHitIndexMs,
      avgSpatialHitPointHits: hitIndexCount / samplePoints.length,
      avgRenderMs,
      renderFps,
      avgRenderedNodes: renderedSum / 10,
      avgCulledNodes: culledSum / 10,
      headlessCaptureMs: headlessCapMs,
      headlessPngBytes: capRes.buffer.byteLength,
    };

    console.log(
      `  SpatialIndex.rebuild(${layerCount} nodes): ${fmtMs(buildMs)} (size=${spatial.size}, heap delta=${fmtMb(heapAfterBuild - heapBeforeBuild)})`
    );
    console.log(
      `  Frustum culling (10 pan frames, 1280x720): avg ${fmtMs(avgCullMs)}/frame, avg visible ${(cullCandidateSum / 10).toFixed(1)} / ${layerCount}`
    );
    console.log(
      `  hitTestDocument indexed (50 queries): avg ${fmtMs(avgHitDocIndexedMs)} (max ${fmtMs(maxHitDocIndexedMs)}) vs unindexed: avg ${fmtMs(avgHitDocUnindexedMs)} (max ${fmtMs(maxHitDocUnindexedMs)}) => ${hitDocSpeedup.toFixed(1)}x speedup | SpatialIndex.hitPoint: avg ${fmtMs(avgHitIndexMs)}`
    );
    console.log(
      `  10 pan frames render (with SpatialIndex): avg ${fmtMs(avgRenderMs)}/frame (${renderFps.toFixed(1)} FPS), avg rendered ${(renderedSum / 10).toFixed(1)}`
    );
    console.log(
      `  HeadlessCanvasBackend full PNG capture (1280x720): ${fmtMs(headlessCapMs)} (${(capRes.buffer.byteLength / 1024).toFixed(1)} KB)\n`
    );
  }

  // =========================================================================
  // BENCH 3: Complex Cubic Bezier Paths (1,000+ segs) & Booleans + Simplify
  // =========================================================================
  {
    console.log('[Bench 3] Complex Cubic Bezier Paths (1,024 segs/shape), Booleans & Simplify...');
    maybeGc();
    const pkInitStart = performance.now();
    await initPathKit();
    const pkInitMs = performance.now() - pkInitStart;

    const netA = makeCubicLoopNetwork(500, 500, 260, 42, 24, 1024, 0);
    const netB = makeCubicLoopNetwork(620, 540, 240, 38, 19, 1024, 0.35);

    const heapBefore = process.memoryUsage().heapUsed;

    const unionTimes: number[] = [];
    let unionOutSegs = 0;
    let unionOutVerts = 0;
    for (let i = 0; i < 5; i += 1) {
      const t0 = performance.now();
      const res = await booleanOperateNetworks([netA, netB], 'UNION');
      unionTimes.push(performance.now() - t0);
      if (i === 0 && res[0]) {
        unionOutSegs = res[0].segments.length;
        unionOutVerts = res[0].vertices.length;
      }
    }

    const subtractTimes: number[] = [];
    let subOutSegs = 0;
    let subOutVerts = 0;
    for (let i = 0; i < 5; i += 1) {
      const t0 = performance.now();
      const res = await booleanOperateNetworks([netA, netB], 'SUBTRACT');
      subtractTimes.push(performance.now() - t0);
      if (i === 0 && res[0]) {
        subOutSegs = res[0].segments.length;
        subOutVerts = res[0].vertices.length;
      }
    }

    const simplifyTimes: number[] = [];
    let simpOutSegs = 0;
    let simpOutVerts = 0;
    for (let i = 0; i < 5; i += 1) {
      const t0 = performance.now();
      const simplified = simplifyVectorNetwork(netA, 1.5);
      simplifyTimes.push(performance.now() - t0);
      if (i === 0) {
        simpOutSegs = simplified.segments.length;
        simpOutVerts = simplified.vertices.length;
      }
    }

    const heapAfter = process.memoryUsage().heapUsed;
    const avgUnionMs =
      unionTimes.reduce((a, b) => a + b, 0) / unionTimes.length;
    const avgSubtractMs =
      subtractTimes.reduce((a, b) => a + b, 0) / subtractTimes.length;
    const avgSimplifyMs =
      simplifyTimes.reduce((a, b) => a + b, 0) / simplifyTimes.length;

    results.bench3 = {
      pathKitInitMs: pkInitMs,
      inputSegmentsPerPath: netA.segments.length,
      iterations: 5,
      unionAvgMs: avgUnionMs,
      unionMinMs: Math.min(...unionTimes),
      unionMaxMs: Math.max(...unionTimes),
      unionOutSegments: unionOutSegs,
      unionOutVertices: unionOutVerts,
      subtractAvgMs: avgSubtractMs,
      subtractMinMs: Math.min(...subtractTimes),
      subtractMaxMs: Math.max(...subtractTimes),
      subtractOutSegments: subOutSegs,
      subtractOutVertices: subOutVerts,
      simplifyAvgMs: avgSimplifyMs,
      simplifyMinMs: Math.min(...simplifyTimes),
      simplifyMaxMs: Math.max(...simplifyTimes),
      simplifyOutSegments: simpOutSegs,
      simplifyOutVertices: simpOutVerts,
      heapDeltaBytes: heapAfter - heapBefore,
    };

    console.log(`  PathKit WASM init: ${fmtMs(pkInitMs)}`);
    console.log(
      `  UNION (1,024 + 1,024 cubic segs, 5 runs): avg ${fmtMs(avgUnionMs)} (out: ${unionOutSegs} segs, ${unionOutVerts} verts)`
    );
    console.log(
      `  SUBTRACT (1,024 - 1,024 cubic segs, 5 runs): avg ${fmtMs(avgSubtractMs)} (out: ${subOutSegs} segs, ${subOutVerts} verts)`
    );
    console.log(
      `  simplifyVectorNetwork(1,024 cubic segs, tol=1.5, 5 runs): avg ${fmtMs(avgSimplifyMs)} (out: ${simpOutSegs} segs, ${simpOutVerts} verts) | Heap delta: ${fmtMb(heapAfter - heapBefore)}\n`
    );
  }

  // =========================================================================
  // BENCH 4: Procedural Flow Field (5,000 x 100 steps) & Voronoi (1,000 sites)
  // =========================================================================
  {
    console.log('[Bench 4] Procedural Flow Field (5,000 particles x 100 steps) & Voronoi (1,000 sites)...');
    maybeGc();
    const heapBeforeFlow = process.memoryUsage().heapUsed;
    const flowStart = performance.now();
    const flowNodes = evaluateFlowField({
      width: 1600,
      height: 1200,
      seed: 1337,
      fieldType: 'CURL',
      count: 5000,
      steps: 100,
      stepSize: 5,
    });
    const flowMs = performance.now() - flowStart;
    const heapAfterFlow = process.memoryUsage().heapUsed;

    let flowVertices = 0;
    let flowSegments = 0;
    for (const n of flowNodes) {
      flowVertices += n.network.vertices.length;
      flowSegments += n.network.segments.length;
    }
    const totalParticleSteps = 5000 * 100;
    const stepsPerSec = (totalParticleSteps / flowMs) * 1000;

    // 4b-1: @vector/procedural evaluateGenerator('voronoi', { sites: 1000 }) (uncapped up to 2,000 sites)
    maybeGc();
    const heapBeforeVorGen = process.memoryUsage().heapUsed;
    const vorGenStart = performance.now();
    const vorGenNodes = evaluateGenerator('voronoi', {
      width: 1600,
      height: 1200,
      seed: 42,
      params: { sites: 1000, relaxations: 1, inset: 0.06, filled: true },
    });
    const vorGenMs = performance.now() - vorGenStart;
    const heapAfterVorGen = process.memoryUsage().heapUsed;

    let vorGenVertices = 0;
    let vorGenSegments = 0;
    for (const n of vorGenNodes) {
      if (n.type === 'VECTOR_PATH') {
        vorGenVertices += n.network.vertices.length;
        vorGenSegments += n.network.segments.length;
      }
    }

    // 4b-2: Direct d3-delaunay 1,000-site Voronoi + VectorPathNode generation (matching procedural pipeline)
    maybeGc();
    const heapBeforeVor = process.memoryUsage().heapUsed;
    const vor1000Start = performance.now();
    const rng = mulberry32(hashSeed(42, 'voronoi1000'));
    const palette = makePalette(42, {}, 5);
    const pts: Array<[number, number]> = new Array(1000);
    for (let i = 0; i < 1000; i += 1) {
      pts[i] = [rng() * 1600, rng() * 1200];
    }
    let delaunay = deps.Delaunay.from(pts);
    let voronoi = delaunay.voronoi([0, 0, 1600, 1200]);
    // 1 Lloyd relaxation pass
    for (let i = 0; i < pts.length; i += 1) {
      const poly = voronoi.cellPolygon(i);
      if (!poly || poly.length < 3) continue;
      let sx = 0;
      let sy = 0;
      const cnt = poly.length - 1;
      for (let k = 0; k < cnt; k += 1) {
        sx += poly[k]![0];
        sy += poly[k]![1];
      }
      if (cnt > 0) pts[i] = [sx / cnt, sy / cnt];
    }
    delaunay = deps.Delaunay.from(pts);
    voronoi = delaunay.voronoi([0, 0, 1600, 1200]);

    const vor1000Nodes: VectorPathNode[] = [];
    for (let i = 0; i < pts.length; i += 1) {
      const poly = voronoi.cellPolygon(i);
      if (!poly || poly.length < 4) continue;
      const cellPts = [];
      let cx = 0;
      let cy = 0;
      for (let k = 0; k < poly.length - 1; k += 1) {
        const px = poly[k]![0];
        const py = poly[k]![1];
        cx += px;
        cy += py;
        cellPts.push({ x: px, y: py });
      }
      cx /= cellPts.length;
      cy /= cellPts.length;
      const insetPts = cellPts.map((p) => ({
        x: cx + (p.x - cx) * 0.94,
        y: cy + (p.y - cy) * 0.94,
      }));
      const t = Math.max(0, Math.min(1, (cx / 1600) * 0.6 + (cy / 1200) * 0.4));
      const color = samplePaletteColor(palette, t);
      vor1000Nodes.push(
        buildVectorPathNode({
          id: `bench_vor_${i}`,
          name: `Voronoi ${i + 1}`,
          network: polylineToVectorNetwork(insetPts, true),
          fills: [makeSolidFill(color, `fill_${i}`, 0.88)],
          strokes: [makeStroke({ r: 0.08, g: 0.1, b: 0.14, a: 0.6 }, 1.2, `stroke_${i}`)],
        })
      );
    }
    const vor1000Ms = performance.now() - vor1000Start;
    const heapAfterVor = process.memoryUsage().heapUsed;

    let vorVertices = 0;
    let vorSegments = 0;
    for (const n of vor1000Nodes) {
      vorVertices += n.network.vertices.length;
      vorSegments += n.network.segments.length;
    }

    results.bench4 = {
      flowField: {
        particles: 5000,
        steps: 100,
        durationMs: flowMs,
        stepsPerSec,
        streamlines: flowNodes.length,
        vertices: flowVertices,
        segments: flowSegments,
        heapDeltaBytes: heapAfterFlow - heapBeforeFlow,
      },
      voronoiGenerator: {
        requestedSites: 1000,
        relaxations: 1,
        actualCells: vorGenNodes.length,
        durationMs: vorGenMs,
        vertices: vorGenVertices,
        segments: vorGenSegments,
        heapDeltaBytes: heapAfterVorGen - heapBeforeVorGen,
      },
      voronoi1000Direct: {
        sites: 1000,
        relaxations: 1,
        cells: vor1000Nodes.length,
        durationMs: vor1000Ms,
        vertices: vorVertices,
        segments: vorSegments,
        heapDeltaBytes: heapAfterVor - heapBeforeVor,
      },
    };

    console.log(
      `  Flow Field (5,000 x 100 steps): ${fmtMs(flowMs)} | ${(stepsPerSec / 1e6).toFixed(2)}M steps/sec | ${flowNodes.length} streamlines, ${flowSegments} cubic segs | Heap delta: ${fmtMb(heapAfterFlow - heapBeforeFlow)}`
    );
    console.log(
      `  Voronoi via evaluateGenerator('voronoi', sites=1000): ${fmtMs(vorGenMs)} (${vorGenNodes.length} cells, ${vorGenVertices} verts, ${vorGenSegments} segs) | Heap delta: ${fmtMb(heapAfterVorGen - heapBeforeVorGen)}`
    );
    console.log(
      `  Voronoi 1,000 sites (d3-delaunay + 1 Lloyd relax + VectorPathNode): ${fmtMs(vor1000Ms)} (${vor1000Nodes.length} cells, ${vorVertices} verts, ${vorSegments} segs) | Heap delta: ${fmtMb(heapAfterVor - heapBeforeVor)}\n`
    );
  }

  // =========================================================================
  // BENCH 5: Sequential MCP Tool Mutations vs use_design QuickJS Batch (500 & 2,000 nodes)
  // =========================================================================
  {
    console.log('[Bench 5] Sequential MCP Tool Mutations vs single use_design QuickJS Batch (500 & 2,000 nodes)...');
    const bench5Runs: Record<string, unknown> = {};

    for (const count of [500, 2000] as const) {
      // 5A: Sequential MCP create_shape calls
      const seqDaemon = new VectorDaemonServer({
        host: '127.0.0.1',
        port: 0,
        writeDiscoveryFile: false,
      });
      const seqInfo = await seqDaemon.start();
      const seqTransport = new deps.StreamableHTTPClientTransport(
        new URL(seqInfo.httpUrl)
      );
      const seqClient = new deps.Client({
        name: `bench5-seq-${count}`,
        version: '1.0.0',
      });
      await seqClient.connect(seqTransport);

      maybeGc();
      const seqHeapBefore = process.memoryUsage().heapUsed;
      const seqStart = performance.now();
      for (let i = 0; i < count; i += 1) {
        const col = i % 50;
        const row = Math.floor(i / 50);
        await seqClient.callTool({
          name: 'create_shape',
          arguments: {
            shapeKind: i % 2 === 0 ? 'RECTANGLE' : 'ELLIPSE',
            name: `Seq_${i}`,
            x: col * 24,
            y: row * 24,
            width: 18,
            height: 18,
            fill: '#38bdf8',
          },
        });
      }
      const seqMs = performance.now() - seqStart;
      const seqHeapAfter = process.memoryUsage().heapUsed;
      const seqNodeCount = Object.keys(seqDaemon.getDocumentState().nodes).length;

      await seqTransport.close().catch(() => {});
      await seqClient.close().catch(() => {});
      await seqDaemon.stop();

      // 5B: Single use_design QuickJS sandbox batch
      const batchDaemon = new VectorDaemonServer({
        host: '127.0.0.1',
        port: 0,
        writeDiscoveryFile: false,
      });
      const batchInfo = await batchDaemon.start();
      const batchTransport = new deps.StreamableHTTPClientTransport(
        new URL(batchInfo.httpUrl)
      );
      const batchClient = new deps.Client({
        name: `bench5-batch-${count}`,
        version: '1.0.0',
      });
      await batchClient.connect(batchTransport);

      maybeGc();
      const batchHeapBefore = process.memoryUsage().heapUsed;
      const batchStart = performance.now();
      const batchRes = parseJsonToolText(
        (await batchClient.callTool({
          name: 'use_design',
          arguments: {
            label: `Bench5 Batch ${count}`,
            maxOps: count + 100,
            timeoutMs: 30000,
            code: `
              for (let i = 0; i < ${count}; i++) {
                const col = i % 50;
                const row = Math.floor(i / 50);
                vec.createShape({
                  shapeKind: i % 2 === 0 ? 'RECTANGLE' : 'ELLIPSE',
                  name: 'Batch_' + i,
                  x: col * 24,
                  y: row * 24,
                  width: 18,
                  height: 18,
                  fill: '#38bdf8'
                });
              }
              (${count});
            `,
          },
        })) as { content: Array<{ type: string; text?: string }> }
      );
      const batchMs = performance.now() - batchStart;
      const batchHeapAfter = process.memoryUsage().heapUsed;
      const batchNodeCount = Object.keys(
        batchDaemon.getDocumentState().nodes
      ).length;

      await batchTransport.close().catch(() => {});
      await batchClient.close().catch(() => {});
      await batchDaemon.stop();

      const speedup = seqMs / batchMs;
      bench5Runs[`nodes_${count}`] = {
        count,
        sequential: {
          totalMs: seqMs,
          avgPerCallMs: seqMs / count,
          opsPerSec: (count / seqMs) * 1000,
          finalNodeCount: seqNodeCount,
          heapDeltaBytes: seqHeapAfter - seqHeapBefore,
        },
        useDesignBatch: {
          totalMs: batchMs,
          sandboxDurationMs: batchRes.durationMs,
          opCount: batchRes.opCount,
          opsPerSec: (count / batchMs) * 1000,
          finalNodeCount: batchNodeCount,
          heapDeltaBytes: batchHeapAfter - batchHeapBefore,
        },
        speedup,
      };

      console.log(
        `  [${count} nodes] Sequential MCP: ${fmtMs(seqMs)} (${fmtMs(seqMs / count)}/call, ${((count / seqMs) * 1000).toFixed(1)} ops/s) | use_design Batch: ${fmtMs(batchMs)} (${((count / batchMs) * 1000).toFixed(1)} ops/s) => ${speedup.toFixed(2)}x speedup`
      );
    }
    console.log('');
    results.bench5 = bench5Runs;
  }

  // =========================================================================
  // BENCH 6: Large .gfxproj (10,000 nodes + embedded PNG) Save/Load & WAL Replay (500 tx)
  // =========================================================================
  {
    console.log('[Bench 6] Large .gfxproj (10,000 nodes + embedded PNG) Save/Load & WAL Replay (500 tx)...');
    const { doc, pageId, layerCount } = build10000LayerDoc(false);

    // Create a 512x512 synthetic PNG asset and attach as embedded IMAGE node
    const imgW = 512;
    const imgH = 512;
    const rawRgba = new Uint8Array(imgW * imgH * 4);
    for (let y = 0; y < imgH; y += 1) {
      for (let x = 0; x < imgW; x += 1) {
        const idx = (y * imgW + x) * 4;
        rawRgba[idx] = (x * 255) / imgW;
        rawRgba[idx + 1] = (y * 255) / imgH;
        rawRgba[idx + 2] = ((x ^ y) * 255) / 512;
        rawRgba[idx + 3] = 255;
      }
    }
    const pngBytes = new Uint8Array(
      await deps
        .sharp(rawRgba, { raw: { width: imgW, height: imgH, channels: 4 } })
        .png({ compressionLevel: 6 })
        .toBuffer()
    );

    const assetId = 'hero_embedded_png';
    doc.assets[assetId] = {
      id: assetId,
      mimeType: 'image/png',
      sha256: '0'.repeat(64),
      width: imgW,
      height: imgH,
      storage: 'EMBEDDED',
      pathOrArchiveKey: `assets/${assetId}.png`,
      fileName: 'hero_embedded.png',
    };
    const imgNode: ImageNode = {
      ...createBaseNodeFields('IMAGE', {
        id: 'b6_hero_image',
        name: 'HeroImage',
        parentId: pageId,
        transform: [1, 0, 0, 1, 0, 0],
        size: { width: imgW, height: imgH },
      }),
      assetId,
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
    doc.nodes[imgNode.id] = imgNode;
    doc.nodes[pageId]!.childIds.push(imgNode.id);

    maybeGc();
    const saveHeapBefore = process.memoryUsage().heapUsed;
    const saveStart = performance.now();
    const gfxBytes = saveGfxProjToBytes(doc, {
      assets: { [assetId]: pngBytes },
    });
    const saveMs = performance.now() - saveStart;
    const saveHeapAfter = process.memoryUsage().heapUsed;

    maybeGc();
    const loadHeapBefore = process.memoryUsage().heapUsed;
    const loadStart = performance.now();
    const loaded = loadGfxProjFromBytes(gfxBytes);
    const loadMs = performance.now() - loadStart;
    const loadHeapAfter = process.memoryUsage().heapUsed;

    // WAL Recovery Store append & replay (500 transactions)
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-bench6-wal-'));
    let walAppendMs = 0;
    let walReplayMs = 0;
    let walTxCount = 0;
    let walFileBytes = 0;
    const walHeapBefore = process.memoryUsage().heapUsed;

    try {
      const wal = new WalRecoveryStore(tmpDir);
      const walDocId = doc.id;

      const appendStart = performance.now();
      for (let i = 0; i < 500; i += 1) {
        const op: DocOp = {
          op: 'update_node',
          nodeId: `n10k_${i}`,
          patch: { name: `Updated_${i}`, opacity: 0.9 },
        };
        const tx: Transaction = {
          txId: `wal_tx_${i}`,
          actor: 'human',
          label: `Update node ${i}`,
          baseVersion: i,
          conflictPolicy: 'NODE_LEVEL',
          ops: [op],
        };
        await wal.appendTransaction(walDocId, tx);
      }
      walAppendMs = performance.now() - appendStart;

      const st = await fs.stat(wal.getWalPath(walDocId));
      walFileBytes = st.size;

      const replayStart = performance.now();
      const replayed = await wal.replay(walDocId);
      walReplayMs = performance.now() - replayStart;
      walTxCount = replayed.transactions.length;
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
    const walHeapAfter = process.memoryUsage().heapUsed;

    const totalNodesInDoc = Object.keys(loaded.document.nodes).length;
    results.bench6 = {
      sceneLayers: layerCount + 1,
      totalDocNodes: totalNodesInDoc,
      embeddedPngBytes: pngBytes.byteLength,
      gfxprojBytes: gfxBytes.byteLength,
      saveMs,
      saveHeapDeltaBytes: saveHeapAfter - saveHeapBefore,
      loadMs,
      loadHeapDeltaBytes: loadHeapAfter - loadHeapBefore,
      walTxCount,
      walFileBytes,
      walAppendMs,
      walReplayMs,
      walReplayTxPerSec: (walTxCount / walReplayMs) * 1000,
      walHeapDeltaBytes: walHeapAfter - walHeapBefore,
    };

    console.log(
      `  saveGfxProjToBytes (${totalNodesInDoc} nodes + ${(pngBytes.byteLength / 1024).toFixed(1)} KB PNG): ${fmtMs(saveMs)} => ${fmtMb(gfxBytes.byteLength)} archive | Heap delta: ${fmtMb(saveHeapAfter - saveHeapBefore)}`
    );
    console.log(
      `  loadGfxProjFromBytes (unzip + SHA-256 + Zod validate): ${fmtMs(loadMs)} (loaded ${totalNodesInDoc} nodes) | Heap delta: ${fmtMb(loadHeapAfter - loadHeapBefore)}`
    );
    console.log(
      `  WalRecoveryStore (500 tx, ${(walFileBytes / 1024).toFixed(1)} KB): append (with fsync/tx) ${fmtMs(walAppendMs)} | replay ${fmtMs(walReplayMs)} (${((walTxCount / walReplayMs) * 1000).toFixed(1)} tx/sec)\n`
    );
  }

  console.log('--- JSON_RESULTS_START ---');
  console.log(JSON.stringify(results, null, 2));
  console.log('--- JSON_RESULTS_END ---');
}

main().catch((err) => {
  console.error('Benchmark suite failed:', err);
  process.exitCode = 1;
});
