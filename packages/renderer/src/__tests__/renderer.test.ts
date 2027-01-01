import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createBaseNodeFields,
  createEmptyDocument,
  TransientRenderCache,
  type DocumentState,
  type FrameNode,
  type ImageNode,
  type ProceduralNode,
  type SceneNode,
  type ShapeNode,
  type TextNode,
  type VectorPathNode,
} from '@vector/core-doc';
import { SpatialIndex } from '@vector/geometry';
import { FontRegistry } from '@vector/typography';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  computeNodeSourceHash,
  computeObjectiveVisualMetrics,
  fitRectInViewport,
  renderDocumentToContext,
  screenToWorld,
  worldToScreen,
  zoomAtPoint,
  type ViewportCamera,
} from '../index.js';
import {
  captureRegion,
  HeadlessCanvasBackend,
  NodeRenderCaptureService,
} from '../headless.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_DIR = path.resolve(__dirname, '..');

function makeDefaultImageAdjustments() {
  return {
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
  };
}

function buildMultiLayerTestDocument(): {
  doc: DocumentState;
  pageId: string;
  artboardId: string;
  rectId: string;
  textId: string;
  imageId: string;
  proceduralId: string;
} {
  const doc = createEmptyDocument('Renderer Multi-Layer Test');
  const pageId = doc.activePageId;
  const page = doc.nodes[pageId]!;

  const artboardId = 'artboard_1';
  const rectId = 'shape_rect_grad';
  const ellipseId = 'shape_ellipse_overlap';
  const clippedChildId = 'shape_clipped_overflow';
  const vectorPathId = 'vector_curve_1';
  const textId = 'text_cjk_latin';
  const imageId = 'image_asset_1';
  const proceduralId = 'proc_cached_1';
  const offscreenId = 'shape_offscreen';

  const artboard: FrameNode = {
    ...createBaseNodeFields('FRAME', {
      id: artboardId,
      name: 'Poster Artboard',
      parentId: pageId,
      childIds: [
        rectId,
        ellipseId,
        clippedChildId,
        vectorPathId,
        textId,
        imageId,
        proceduralId,
      ],
      transform: [1, 0, 0, 1, 0, 0],
      size: { width: 400, height: 300 },
      fills: [
        {
          id: 'ab_bg',
          type: 'SOLID',
          visible: true,
          opacity: 1,
          blendMode: 'NORMAL',
          color: { r: 0.97, g: 0.98, b: 0.99, a: 1 },
        },
      ],
    }),
    clipContent: true,
    layoutGrids: [],
    isArtboard: true,
  };

  const rectShape: ShapeNode = {
    ...createBaseNodeFields('SHAPE', {
      id: rectId,
      name: 'Gradient Card',
      parentId: artboardId,
      transform: [1, 0, 0, 1, 24, 24],
      size: { width: 180, height: 110 },
      fills: [
        {
          id: 'grad_fill',
          type: 'GRADIENT_LINEAR',
          visible: true,
          opacity: 1,
          blendMode: 'NORMAL',
          stops: [
            { position: 0, color: { r: 0.08, g: 0.34, b: 0.94, a: 1 } },
            { position: 1, color: { r: 0.9, g: 0.22, b: 0.18, a: 1 } },
          ],
          handlePositions: [
            { x: 0, y: 0 },
            { x: 1, y: 1 },
            { x: 0.5, y: 1 },
          ],
        },
      ],
      strokes: [
        {
          id: 'rect_stroke',
          visible: true,
          weight: 4,
          align: 'OUTSIDE',
          cap: 'ROUND',
          join: 'ROUND',
          miterLimit: 4,
          dashPattern: [],
          dashOffset: 0,
          paints: [
            {
              id: 'stroke_p',
              type: 'SOLID',
              visible: true,
              opacity: 1,
              blendMode: 'NORMAL',
              color: { r: 0.06, g: 0.09, b: 0.16, a: 1 },
            },
          ],
        },
      ],
    }),
    shapeKind: 'RECTANGLE',
    cornerRadii: [12, 12, 12, 12],
  };

  // Deliberately overlaps rectShape to exercise overlappingSiblingsCount
  const ellipseShape: ShapeNode = {
    ...createBaseNodeFields('SHAPE', {
      id: ellipseId,
      name: 'Overlapping Circle',
      parentId: artboardId,
      transform: [1, 0, 0, 1, 140, 60],
      size: { width: 90, height: 90 },
      opacity: 0.9,
      fills: [
        {
          id: 'ell_fill',
          type: 'GRADIENT_RADIAL',
          visible: true,
          opacity: 1,
          blendMode: 'NORMAL',
          stops: [
            { position: 0, color: { r: 0.96, g: 0.78, b: 0.08, a: 1 } },
            { position: 1, color: { r: 0.06, g: 0.64, b: 0.42, a: 1 } },
          ],
          handlePositions: [
            { x: 0.5, y: 0.5 },
            { x: 1, y: 0.5 },
            { x: 0.5, y: 1 },
          ],
        },
      ],
    }),
    shapeKind: 'ELLIPSE',
  };

  // Extends beyond artboard right edge (x: 360 + 80 = 440 > 400) to exercise clippedChildrenCount
  const clippedChild: ShapeNode = {
    ...createBaseNodeFields('SHAPE', {
      id: clippedChildId,
      name: 'Clipped Edge Badge',
      parentId: artboardId,
      transform: [1, 0, 0, 1, 360, 20],
      size: { width: 80, height: 40 },
      fills: [
        {
          id: 'clip_fill',
          type: 'SOLID',
          visible: true,
          opacity: 1,
          blendMode: 'NORMAL',
          color: { r: 0.55, g: 0.25, b: 0.85, a: 1 },
        },
      ],
    }),
    shapeKind: 'RECTANGLE',
  };

  const vectorPath: VectorPathNode = {
    ...createBaseNodeFields('VECTOR_PATH', {
      id: vectorPathId,
      name: 'Wave Curve',
      parentId: artboardId,
      transform: [1, 0, 0, 1, 24, 230],
      size: { width: 200, height: 40 },
      strokes: [
        {
          id: 'vp_stroke',
          visible: true,
          weight: 4,
          align: 'CENTER',
          cap: 'ROUND',
          join: 'ROUND',
          miterLimit: 4,
          dashPattern: [8, 4],
          dashOffset: 0,
          paints: [
            {
              id: 'vp_p',
              type: 'SOLID',
              visible: true,
              opacity: 1,
              blendMode: 'NORMAL',
              color: { r: 0.08, g: 0.08, b: 0.1, a: 1 },
            },
          ],
        },
      ],
    }),
    fillRule: 'nonzero',
    network: {
      vertices: [
        { id: 'v0', x: 0, y: 20, handleMirroring: 'NONE' },
        { id: 'v1', x: 180, y: 20, handleMirroring: 'NONE' },
      ],
      segments: [
        {
          id: 's0',
          start: 'v0',
          end: 'v1',
          tangentStart: { x: 60, y: -30 },
          tangentEnd: { x: -60, y: 30 },
        },
      ],
      regions: [],
    },
  };

  const rawText = 'Vector 设计引擎 2026';
  const textNode: TextNode = {
    ...createBaseNodeFields('TEXT', {
      id: textId,
      name: 'Headline',
      parentId: artboardId,
      transform: [1, 0, 0, 1, 24, 165],
      size: { width: 260, height: 48 },
      fills: [
        {
          id: 'txt_fill',
          type: 'SOLID',
          visible: true,
          opacity: 1,
          blendMode: 'NORMAL',
          color: { r: 0.05, g: 0.07, b: 0.12, a: 1 },
        },
      ],
    }),
    rawText,
    runs: [
      {
        start: 0,
        end: rawText.length,
        fontFamily: 'Segoe UI',
        fontWeight: 700,
        fontStyle: 'normal',
        fontSize: 22,
        lineHeight: { unit: 'PIXELS', value: 28 },
        letterSpacing: { unit: 'PIXELS', value: 0 },
      },
    ],
    boxMode: 'AREA_FIXED',
    writingMode: 'HORIZONTAL_TB',
    verticalAlign: 'TOP',
    textAlign: 'LEFT',
  };

  const imageNode: ImageNode = {
    ...createBaseNodeFields('IMAGE', {
      id: imageId,
      name: 'Embedded Sample Image',
      parentId: artboardId,
      transform: [1, 0, 0, 1, 270, 150],
      size: { width: 100, height: 100 },
    }),
    assetId: 'asset_checker_png',
    scaleMode: 'FILL',
    adjustments: makeDefaultImageAdjustments(),
    printTextures: [],
  };

  const proceduralNode: ProceduralNode = {
    ...createBaseNodeFields('PROCEDURAL', {
      id: proceduralId,
      name: 'Cached Dots',
      parentId: artboardId,
      transform: [1, 0, 0, 1, 260, 40],
      size: { width: 80, height: 80 },
    }),
    generatorType: 'gridArray',
    seed: 42,
    params: { cols: 2, rows: 2 },
    lockSeed: true,
  };

  const offscreenShape: ShapeNode = {
    ...createBaseNodeFields('SHAPE', {
      id: offscreenId,
      name: 'Far Offscreen Shape',
      parentId: pageId,
      transform: [1, 0, 0, 1, 5000, 5000],
      size: { width: 120, height: 120 },
      fills: [
        {
          id: 'off_fill',
          type: 'SOLID',
          visible: true,
          opacity: 1,
          blendMode: 'NORMAL',
          color: { r: 0, g: 1, b: 0, a: 1 },
        },
      ],
    }),
    shapeKind: 'RECTANGLE',
  };

  page.childIds = [artboardId, offscreenId];
  doc.nodes[artboardId] = artboard;
  doc.nodes[rectId] = rectShape;
  doc.nodes[ellipseId] = ellipseShape;
  doc.nodes[clippedChildId] = clippedChild;
  doc.nodes[vectorPathId] = vectorPath;
  doc.nodes[textId] = textNode;
  doc.nodes[imageId] = imageNode;
  doc.nodes[proceduralId] = proceduralNode;
  doc.nodes[offscreenId] = offscreenShape;

  return {
    doc,
    pageId,
    artboardId,
    rectId,
    textId,
    imageId,
    proceduralId,
  };
}

describe('@vector/renderer', () => {
  it('supports cursor-anchored viewport zoom with <0.001px drift and zoom clamping', () => {
    const cam0: ViewportCamera = { panX: 120, panY: -45, zoom: 1.5 };
    const cursor = { x: 413.25, y: 287.75 };

    const worldBefore = screenToWorld(cursor, cam0);
    const cam1 = zoomAtPoint(cam0, cursor, 1.37);
    const screenAfter1 = worldToScreen(worldBefore, cam1);
    expect(Math.hypot(screenAfter1.x - cursor.x, screenAfter1.y - cursor.y)).toBeLessThan(0.001);

    // Chained zooms across wide ranges
    let camChain = cam0;
    for (const f of [1.25, 2.0, 0.4, 3.3, 0.75]) {
      camChain = zoomAtPoint(camChain, cursor, f);
    }
    const screenAfterChain = worldToScreen(worldBefore, camChain);
    expect(
      Math.hypot(screenAfterChain.x - cursor.x, screenAfterChain.y - cursor.y)
    ).toBeLessThan(0.001);

    // Clamping bounds [0.02..256]
    expect(zoomAtPoint(cam0, cursor, 10000).zoom).toBe(256);
    expect(zoomAtPoint(cam0, cursor, 0.00001).zoom).toBe(0.02);

    // fitRectInViewport centers the target rect in the viewport
    const fitCam = fitRectInViewport({ x: 100, y: 50, width: 400, height: 200 }, 1000, 600, 50);
    const centerScreen = worldToScreen({ x: 300, y: 150 }, fitCam);
    expect(centerScreen.x).toBeCloseTo(500, 4);
    expect(centerScreen.y).toBeCloseTo(300, 4);
  });

  it('renders multi-layer document headlessly to PNG/JPEG/WebP with real pixels, assets, cached procedural nodes, and objective visual metrics', async () => {
    const { doc, pageId, artboardId, proceduralId } =
      buildMultiLayerTestDocument();

    // Create a real 32x32 PNG image asset using sharp
    const rawImg = new Uint8Array(32 * 32 * 4);
    for (let y = 0; y < 32; y += 1) {
      for (let x = 0; x < 32; x += 1) {
        const idx = (y * 32 + x) * 4;
        const checker = ((x >> 3) + (y >> 3)) % 2 === 0;
        rawImg[idx] = checker ? 20 : 235;
        rawImg[idx + 1] = checker ? 180 : 90;
        rawImg[idx + 2] = checker ? 240 : 40;
        rawImg[idx + 3] = 255;
      }
    }
    const assetPng = new Uint8Array(
      await sharp(rawImg, { raw: { width: 32, height: 32, channels: 4 } })
        .png()
        .toBuffer()
    );

    // Populate TransientRenderCache for the PROCEDURAL node
    const cache = new TransientRenderCache<SceneNode[]>();
    const procNode = doc.nodes[proceduralId]!;
    const procHash = computeNodeSourceHash(doc, procNode);
    const syntheticDot: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'synth_dot_1',
        name: 'Synth Dot',
        parentId: proceduralId,
        transform: [1, 0, 0, 1, 10, 10],
        size: { width: 40, height: 40 },
        fills: [
          {
            id: 'sd_fill',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.05, g: 0.72, b: 0.65, a: 1 },
          },
        ],
      }),
      shapeKind: 'ELLIPSE',
    };
    cache.set(proceduralId, procHash, [syntheticDot]);

    // Attempt to load a real Windows font if present so fontkit outline pathD path is also exercised
    const fontRegistry = new FontRegistry();
    for (const candidate of [
      'C:\\Windows\\Fonts\\segoeui.ttf',
      'C:\\Windows\\Fonts\\arial.ttf',
    ]) {
      try {
        await fs.access(candidate);
        await fontRegistry.loadFontFile(candidate, 'Segoe UI');
        break;
      } catch {
        // Fallback metric layout will still run cleanly
      }
    }

    const backend = new HeadlessCanvasBackend();
    const service = new NodeRenderCaptureService(backend);

    const pngResult = await service.captureRegion({
      doc,
      pageId,
      target: 'ARTBOARD',
      nodeId: artboardId,
      format: 'png',
      scale: 1,
      cache,
      fontRegistry,
      assets: { asset_checker_png: assetPng },
      showGrid: true,
      showGuides: true,
      showArtboardTitles: true,
    });

    // Real PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
    expect(pngResult.mimeType).toBe('image/png');
    expect(pngResult.width).toBe(400);
    expect(pngResult.height).toBe(300);
    expect(Array.from(pngResult.buffer.slice(0, 8))).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);

    // Objective visual metrics assertions
    expect(pngResult.metrics.nonEmptyPixelRatio).toBeGreaterThan(0.5);
    expect(pngResult.metrics.pixelCoverageRatio).toBeGreaterThan(0.5);
    expect(pngResult.metrics.dominantColors.length).toBeGreaterThanOrEqual(2);
    expect(pngResult.metrics.dominantColors.length).toBeLessThanOrEqual(5);
    for (const dc of pngResult.metrics.dominantColors) {
      expect(dc.hex).toMatch(/^#[0-9a-f]{6}$/);
      expect(dc.ratio).toBeGreaterThan(0);
    }
    expect(pngResult.metrics.overlappingSiblingsCount).toBeGreaterThanOrEqual(1);
    expect(pngResult.metrics.clippedChildrenCount).toBeGreaterThanOrEqual(1);
    expect(pngResult.metrics.textReadabilityContrast.length).toBe(1);
    expect(
      pngResult.metrics.textReadabilityContrast[0]!.contrastRatio
    ).toBeGreaterThan(4.5);

    // JPEG magic bytes: FF D8 FF
    const jpegResult = await captureRegion({
      doc,
      pageId,
      target: 'ARTBOARD',
      nodeId: artboardId,
      format: 'jpeg',
      quality: 85,
      cache,
      fontRegistry,
      assets: { asset_checker_png: assetPng },
    });
    expect(jpegResult.mimeType).toBe('image/jpeg');
    expect(Array.from(jpegResult.buffer.slice(0, 3))).toEqual([0xff, 0xd8, 0xff]);

    // WebP magic bytes: RIFF....WEBP
    const webpResult = await captureRegion({
      doc,
      pageId,
      target: 'NODE',
      nodeId: 'shape_rect_grad',
      format: 'webp',
      scale: 2,
      cache,
      fontRegistry,
    });
    expect(webpResult.mimeType).toBe('image/webp');
    expect(Buffer.from(webpResult.buffer.slice(0, 4)).toString('ascii')).toBe('RIFF');
    expect(Buffer.from(webpResult.buffer.slice(8, 12)).toString('ascii')).toBe('WEBP');
    expect(webpResult.metrics.nonEmptyPixelRatio).toBeGreaterThan(0.5);
  });

  it('uses SpatialIndex frustum culling to skip off-screen nodes', async () => {
    const { doc, pageId } = buildMultiLayerTestDocument();
    const spatialIndex = new SpatialIndex();
    spatialIndex.rebuild(doc, pageId);

    const { createCanvas } = await import('@napi-rs/canvas');
    const canvas = createCanvas(400, 300);
    const ctx = canvas.getContext('2d');

    const stats = renderDocumentToContext(ctx, doc, {
      pageId,
      width: 400,
      height: 300,
      camera: { panX: 0, panY: 0, zoom: 1 },
      spatialIndex,
    });

    expect(stats.renderedNodes).toBeGreaterThan(0);
    expect(stats.culledNodes).toBeGreaterThanOrEqual(1);
  });

  it('computes pure Uint8Array visual metrics accurately on synthetic RGBA buffers', () => {
    const doc = createEmptyDocument('Synthetic Buffer Metrics');
    const pageId = doc.activePageId;
    const width = 40;
    const height = 40;
    const rgba = new Uint8ClampedArray(width * height * 4);

    // Paint top half (50%) solid red, leave bottom half (50%) transparent
    for (let y = 0; y < 20; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const idx = (y * width + x) * 4;
        rgba[idx] = 220;
        rgba[idx + 1] = 40;
        rgba[idx + 2] = 40;
        rgba[idx + 3] = 255;
      }
    }

    const metrics = computeObjectiveVisualMetrics(
      rgba,
      width,
      height,
      doc,
      pageId,
      { x: 0, y: 0, width: 40, height: 40 }
    );

    expect(metrics.totalPixels).toBe(1600);
    expect(metrics.nonEmptyPixelCount).toBe(800);
    expect(metrics.nonEmptyPixelRatio).toBeCloseTo(0.5, 4);
    expect(metrics.pixelCoverageRatio).toBeCloseTo(0.5, 4);
    expect(metrics.dominantColors[0]?.hex).toBe('#dc2828');
  });

  it('keeps browser entry (src/index.ts and browser modules) free of Node/N-API/sharp imports', async () => {
    const browserFiles = [
      'index.ts',
      'viewport.ts',
      'canvas-pass.ts',
      'visual-metrics.ts',
      'types.ts',
    ];
    const forbiddenPatterns = [
      /@napi-rs\/canvas/,
      /['"]sharp['"]/,
      /['"]node:/,
      /['"]fs['"]/,
      /['"]path['"]/,
      /['"]child_process['"]/,
      /['"]buffer['"]/,
    ];

    for (const file of browserFiles) {
      const content = await fs.readFile(path.join(SRC_DIR, file), 'utf8');
      for (const pattern of forbiddenPatterns) {
        expect(content, `${file} matched forbidden pattern ${pattern}`).not.toMatch(
          pattern
        );
      }
    }
  });
});
