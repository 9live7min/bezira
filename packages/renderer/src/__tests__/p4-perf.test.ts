import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createBaseNodeFields,
  createEmptyDocument,
  TransientRenderCache,
  type DocumentState,
  type PageNode,
  type SceneNode,
  type ShapeNode,
  type TextNode,
} from '@vector/core-doc';
import { SpatialIndex } from '@vector/geometry';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  computeSpatialIndexCacheHash,
  computeSpatialIndexCacheNodeId,
  processImagePixels,
  renderDocumentToContext,
} from '../index.js';
import { HeadlessCanvasBackend } from '../headless.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_DIR = path.resolve(__dirname, '..');

function build10kLayerDocument(): { doc: DocumentState; pageId: string } {
  const doc = createEmptyDocument('10k Layers Stress Doc');
  const pageId = doc.activePageId;
  const page = doc.nodes[pageId] as PageNode;
  page.background = { r: 0.96, g: 0.97, b: 0.98, a: 1 };

  const cols = 100;
  const cellStep = 100;
  const childIds: string[] = [];

  for (let i = 0; i < 10_000; i += 1) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = col * cellStep;
    const y = row * cellStep;
    const kindMod = i % 5;

    if (kindMod === 4) {
      const id = `n_txt_${i}`;
      const txt: TextNode = {
        ...createBaseNodeFields('TEXT', {
          id,
          name: `Label ${i}`,
          parentId: pageId,
          transform: [1, 0, 0, 1, x + 4, y + 8],
          size: { width: 48, height: 20 },
          fills: [
            {
              id: `tf_${i}`,
              type: 'SOLID',
              visible: true,
              opacity: 1,
              blendMode: 'NORMAL',
              color: { r: 0.1, g: 0.14, b: 0.22, a: 1 },
            },
          ],
        }),
        rawText: `${i}`,
        runs: [
          {
            start: 0,
            end: String(i).length,
            fontFamily: 'Arial',
            fontWeight: 400,
            fontStyle: 'normal',
            fontSize: 12,
            lineHeight: { unit: 'AUTO', value: 0 },
            letterSpacing: { unit: 'PIXELS', value: 0 },
          },
        ],
        boxMode: 'POINT',
        writingMode: 'HORIZONTAL_TB',
        verticalAlign: 'TOP',
        textAlign: 'LEFT',
      };
      doc.nodes[id] = txt;
      childIds.push(id);
    } else {
      const id = `n_shp_${i}`;
      const shp: ShapeNode = {
        ...createBaseNodeFields('SHAPE', {
          id,
          name: `Shape ${i}`,
          parentId: pageId,
          transform: [1, 0, 0, 1, x, y],
          size: { width: 40, height: 40 },
          fills: [
            {
              id: `sf_${i}`,
              type: 'SOLID',
              visible: true,
              opacity: 1,
              blendMode: 'NORMAL',
              color: {
                r: (col % 10) / 10,
                g: (row % 10) / 10,
                b: 0.65,
                a: 1,
              },
            },
          ],
        }),
        shapeKind: kindMod % 2 === 0 ? 'RECTANGLE' : 'ELLIPSE',
      };
      doc.nodes[id] = shp;
      childIds.push(id);
    }
  }

  page.childIds = childIds;
  return { doc, pageId };
}

async function decodePngRgba(
  pngBytes: Uint8Array
): Promise<{ data: Uint8Array; width: number; height: number }> {
  const { data, info } = await sharp(pngBytes)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data), width: info.width, height: info.height };
}

function getPixelAt(
  buf: { data: Uint8Array; width: number; height: number },
  x: number,
  y: number
): [number, number, number, number] {
  const px = Math.max(0, Math.min(buf.width - 1, Math.round(x)));
  const py = Math.max(0, Math.min(buf.height - 1, Math.round(y)));
  const idx = (py * buf.width + px) * 4;
  return [
    buf.data[idx] ?? 0,
    buf.data[idx + 1] ?? 0,
    buf.data[idx + 2] ?? 0,
    buf.data[idx + 3] ?? 0,
  ];
}

describe('@vector/renderer P4 10,000-layer performance & CMYK soft-proof', () => {
  it('auto-caches SpatialIndex in TransientRenderCache and culls 10,000 layers to <5% per zoomed viewport across 5 pan renders', async () => {
    const { doc, pageId } = build10kLayerDocument();
    const page = doc.nodes[pageId] as PageNode;
    expect(page.childIds).toHaveLength(10_000);

    const cache = new TransientRenderCache<SceneNode[]>();
    const { createCanvas } = await import('@napi-rs/canvas');
    const canvas = createCanvas(800, 600);
    const ctx = canvas.getContext('2d');

    const panPositions = [
      { panX: 0, panY: 0, zoom: 1 },
      { panX: -2000, panY: -1500, zoom: 1 },
      { panX: -5000, panY: -4000, zoom: 1 },
      { panX: -7500, panY: -6500, zoom: 1 },
      { panX: -3200, panY: -8100, zoom: 1 },
    ];

    const spNodeId = computeSpatialIndexCacheNodeId(pageId);
    const spHash = computeSpatialIndexCacheHash(
      doc.version,
      page.childIds.length
    );

    const renderedCounts: number[] = [];
    const panDurationsMs: number[] = [];

    for (let i = 0; i < panPositions.length; i += 1) {
      const t0 = performance.now();
      const stats = renderDocumentToContext(ctx, doc, {
        pageId,
        width: 800,
        height: 600,
        camera: panPositions[i],
        cache,
      });
      const elapsed = performance.now() - t0;

      renderedCounts.push(stats.renderedNodes);
      panDurationsMs.push(elapsed);

      // Verify SpatialIndex was auto-cached on frame 1 and reused on frames 2..5
      expect(cache.has(spNodeId, spHash)).toBe(true);
      const cachedIdx = (cache as unknown as TransientRenderCache<unknown>).get(
        spNodeId,
        spHash
      );
      expect(cachedIdx).toBeInstanceOf(SpatialIndex);

      // Strictly < 5% (< 500) of 10,000 nodes rendered per zoomed viewport
      expect(stats.renderedNodes).toBeGreaterThan(0);
      expect(stats.renderedNodes).toBeLessThan(500);
      expect(stats.culledNodes).toBeGreaterThan(9_500);
    }

    // Subsequent pan frames (2..5) should be fast (< 150ms each even in headless CI)
    for (let i = 1; i < panDurationsMs.length; i += 1) {
      expect(panDurationsMs[i]!).toBeLessThan(150);
    }

    // Verify HeadlessCanvasBackend renders zoomed pan cleanly to PNG
    const backend = new HeadlessCanvasBackend();
    const res = await backend.captureRegion({
      doc,
      pageId,
      target: 'VIEWPORT',
      width: 400,
      height: 300,
      camera: { panX: -1000, panY: -1000, zoom: 1 },
      cache,
    });
    expect(res.mimeType).toBe('image/png');
    expect(res.metrics.nonEmptyPixelRatio).toBeGreaterThan(0.95);

    // Verify LOD proxy/culling when zoomed far out (lodMinScreenPx: 0.75)
    const lodStats = renderDocumentToContext(ctx, doc, {
      pageId,
      width: 800,
      height: 600,
      camera: { panX: 0, panY: 0, zoom: 0.01 },
      lodMinScreenPx: 0.75,
      cache,
    });
    expect(lodStats.renderedNodes).toBeGreaterThan(0);
  });

  it('applies CMYK soft-proof and out-of-gamut highlighting cleanly in processImagePixels and HeadlessCanvasBackend', async () => {
    // 1. Unit check on processImagePixels with neutral gray vs neon green & neon cyan
    const src = new Uint8ClampedArray([
      128, 128, 128, 255, // neutral gray (in-gamut)
      0, 255, 0, 255, // neon green (out-of-gamut)
      0, 255, 255, 255, // neon cyan (out-of-gamut)
      255, 0, 255, 255, // neon magenta (out-of-gamut)
    ]);

    const proofed = processImagePixels(src, 4, 1, undefined, undefined, {
      enabled: true,
      totalInkLimit: 2.8,
      highlightOutOfGamut: true,
    });

    // Neutral gray stays near-neutral (not flagged as out-of-gamut warning magenta)
    expect(Math.abs(proofed[0]! - proofed[1]!)).toBeLessThanOrEqual(6);
    expect(Math.abs(proofed[1]! - proofed[2]!)).toBeLessThanOrEqual(6);
    expect(Math.abs(proofed[0]! - 128)).toBeLessThan(20);

    // Neon green & neon cyan are flagged by out-of-gamut highlight (#ff00d9)
    expect(proofed[4]!).toBeGreaterThan(240);
    expect(proofed[5]!).toBeLessThan(20);
    expect(proofed[8]!).toBeGreaterThan(240);
    expect(proofed[9]!).toBeLessThan(20);

    // 2. End-to-end HeadlessCanvasBackend softProof preview test
    const doc = createEmptyDocument('SoftProof Test');
    const pageId = doc.activePageId;
    const page = doc.nodes[pageId] as PageNode;
    page.background = { r: 1, g: 1, b: 1, a: 1 };

    const neonRect: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'sp_neon',
        parentId: pageId,
        transform: [1, 0, 0, 1, 20, 20],
        size: { width: 80, height: 80 },
        fills: [
          {
            id: 'neon_f',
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

    const grayRect: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'sp_gray',
        parentId: pageId,
        transform: [1, 0, 0, 1, 120, 20],
        size: { width: 80, height: 80 },
        fills: [
          {
            id: 'gray_f',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.5, g: 0.5, b: 0.5, a: 1 },
          },
        ],
      }),
      shapeKind: 'RECTANGLE',
    };

    page.childIds = ['sp_neon', 'sp_gray'];
    doc.nodes['sp_neon'] = neonRect;
    doc.nodes['sp_gray'] = grayRect;

    const backend = new HeadlessCanvasBackend();
    const normalRes = await backend.captureRegion({
      doc,
      pageId,
      target: 'VIEWPORT',
      width: 220,
      height: 120,
      camera: { panX: 0, panY: 0, zoom: 1 },
    });
    const proofRes = await backend.captureRegion({
      doc,
      pageId,
      target: 'VIEWPORT',
      width: 220,
      height: 120,
      camera: { panX: 0, panY: 0, zoom: 1 },
      softProof: {
        enabled: true,
        totalInkLimit: 2.8,
        highlightOutOfGamut: true,
      },
    });

    const normalBuf = await decodePngRgba(normalRes.buffer);
    const proofBuf = await decodePngRgba(proofRes.buffer);

    // Neon green pixel at (60, 60): normally (0, 255, 0), soft-proofed gamut warning has high R & B (#ff00d9)
    const neonNormal = getPixelAt(normalBuf, 60, 60);
    const neonProof = getPixelAt(proofBuf, 60, 60);
    expect(neonNormal[1]).toBeGreaterThan(240);
    expect(neonNormal[0]).toBeLessThan(15);
    expect(neonProof[0]).toBeGreaterThan(240);
    expect(neonProof[1]).toBeLessThan(20);
    expect(neonProof[2]).toBeGreaterThan(200);

    // Neutral gray pixel at (160, 60) stays near-neutral (not gamut-highlighted)
    const grayProof = getPixelAt(proofBuf, 160, 60);
    expect(Math.abs(grayProof[0] - grayProof[1])).toBeLessThanOrEqual(6);
    expect(Math.abs(grayProof[1] - grayProof[2])).toBeLessThanOrEqual(6);
  });

  it('keeps src/index.ts free of Node/N-API/sharp leaks', async () => {
    const content = await fs.readFile(path.join(SRC_DIR, 'index.ts'), 'utf8');
    for (const re of [
      /@napi-rs\/canvas/,
      /['"]sharp['"]/,
      /['"]node:/,
      /['"]fs['"]/,
      /['"]path['"]/,
    ]) {
      expect(content).not.toMatch(re);
    }
  });
});
