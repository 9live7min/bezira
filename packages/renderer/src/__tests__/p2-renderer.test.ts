import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createBaseNodeFields,
  createEmptyDocument,
  TransientRenderCache,
  type FrameNode,
  type GroupNode,
  type ImageAdjustments,
  type ImageNode,
  type NodeGraphNode,
  type PageNode,
  type PrintTextureLayer,
  type ProceduralNode,
  type SceneNode,
  type ShapeNode,
  type TextNode,
  type VectorPathNode,
} from '@vector/core-doc';
import { createDefaultPrintTextureLayer } from '@vector/effects';
import { FontRegistry } from '@vector/typography';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  computeImageProcessHash,
  prewarmDocumentRenderCache,
  processImagePixels,
} from '../index.js';
import { HeadlessCanvasBackend } from '../headless.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_DIR = path.resolve(__dirname, '..');

function makeDefaultAdjustments(
  overrides: Partial<ImageAdjustments> = {}
): ImageAdjustments {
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
    ...overrides,
  };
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
      // Ignore if absent
    }
  }
  return registry;
}

describe('@vector/renderer P2 rendering features', () => {
  it('processImagePixels applies non-destructive ImageAdjustments and PrintTextures without mutating input', () => {
    const w = 16;
    const h = 16;
    const src = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const idx = (y * w + x) * 4;
        src[idx] = Math.round((x / (w - 1)) * 220 + 20); // R gradient
        src[idx + 1] = 110; // G
        src[idx + 2] = 60; // B
        src[idx + 3] = 255;
      }
    }
    const snapshot = new Uint8ClampedArray(src);

    // 1. Grayscale conversion
    const gray = processImagePixels(
      src,
      w,
      h,
      makeDefaultAdjustments({ grayscale: true })
    );
    expect(src).toEqual(snapshot); // Non-mutating
    for (let i = 0; i < gray.length; i += 4) {
      expect(gray[i]).toBe(gray[i + 1]);
      expect(gray[i + 1]).toBe(gray[i + 2]);
    }

    // 2. Exposure + Contrast + Levels + Curves + Hue/Saturation + Sharpen
    const adjusted = processImagePixels(
      src,
      w,
      h,
      makeDefaultAdjustments({
        exposure: 0.5,
        contrast: 0.3,
        temperature: 0.25,
        tint: -0.1,
        hue: 45,
        saturation: 0.35,
        levels: { black: 0.05, gamma: 1.2, white: 0.95 },
        curves: {
          master: [
            { x: 0, y: 0 },
            { x: 0.5, y: 0.65 },
            { x: 1, y: 1 },
          ],
        },
        sharpen: 0.5,
      })
    );
    expect(adjusted).not.toEqual(src);

    // 3. Print textures (halftone + paper)
    const textures: PrintTextureLayer[] = [
      createDefaultPrintTextureLayer('halftone', {
        scale: 1,
        density: 0.6,
        intensity: 0.85,
        seed: 7,
      }),
      createDefaultPrintTextureLayer('paper', {
        scale: 1.5,
        intensity: 0.5,
        seed: 11,
      }),
    ];
    const printed = processImagePixels(src, w, h, undefined, textures);
    expect(printed).not.toEqual(src);
    // Deterministic across identical runs
    const printed2 = processImagePixels(src, w, h, undefined, textures);
    expect(printed2).toEqual(printed);
  });

  it('renders IMAGE with ImageAdjustments + halftone/paper PrintTextures, pluginData.__printTextures, PROCEDURAL/NODE_GRAPH prewarm hooks, and experimental typography (wave + density) headlessly', async () => {
    const doc = createEmptyDocument('P2 Showcase');
    const pageId = doc.activePageId;
    const page = doc.nodes[pageId] as PageNode;
    page.background = { r: 0.98, g: 0.98, b: 0.99, a: 1 };

    // Build a smooth colorful 64x64 test photo PNG
    const imgW = 64;
    const imgH = 64;
    const rawPhoto = new Uint8Array(imgW * imgH * 4);
    for (let y = 0; y < imgH; y += 1) {
      for (let x = 0; x < imgW; x += 1) {
        const idx = (y * imgW + x) * 4;
        rawPhoto[idx] = Math.round((x / (imgW - 1)) * 230 + 15);
        rawPhoto[idx + 1] = Math.round((y / (imgH - 1)) * 200 + 30);
        rawPhoto[idx + 2] = 180;
        rawPhoto[idx + 3] = 255;
      }
    }
    const photoPng = new Uint8Array(
      await sharp(rawPhoto, {
        raw: { width: imgW, height: imgH, channels: 4 },
      })
        .png()
        .toBuffer()
    );

    const artboardId = 'p2_artboard';
    const rawImageId = 'p2_img_raw';
    const procImageId = 'p2_img_processed';
    const texturedShapeId = 'p2_textured_shape';
    const proceduralId = 'p2_procedural';
    const nodeGraphId = 'p2_node_graph';
    const waveTextId = 'p2_exp_wave';
    const densityTextId = 'p2_exp_density';

    const artboard: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: artboardId,
        name: 'P2 Artboard',
        parentId: pageId,
        childIds: [
          rawImageId,
          procImageId,
          texturedShapeId,
          proceduralId,
          nodeGraphId,
          waveTextId,
          densityTextId,
        ],
        size: { width: 720, height: 520 },
        fills: [
          {
            id: 'ab_bg',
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

    const rawImage: ImageNode = {
      ...createBaseNodeFields('IMAGE', {
        id: rawImageId,
        parentId: artboardId,
        transform: [1, 0, 0, 1, 20, 20],
        size: { width: 128, height: 128 },
      }),
      assetId: 'photo_1',
      scaleMode: 'FILL',
      adjustments: makeDefaultAdjustments(),
      printTextures: [],
    };

    const processedImage: ImageNode = {
      ...createBaseNodeFields('IMAGE', {
        id: procImageId,
        parentId: artboardId,
        transform: [1, 0, 0, 1, 170, 20],
        size: { width: 128, height: 128 },
      }),
      assetId: 'photo_1',
      scaleMode: 'FILL',
      adjustments: makeDefaultAdjustments({
        exposure: -0.25,
        contrast: 0.4,
        grayscale: true,
        levels: { black: 0.05, gamma: 1.1, white: 0.95 },
      }),
      printTextures: [
        createDefaultPrintTextureLayer('halftone', {
          scale: 1.2,
          density: 0.65,
          intensity: 0.9,
          seed: 3,
        }),
        createDefaultPrintTextureLayer('paper', {
          scale: 1.5,
          intensity: 0.45,
          seed: 5,
        }),
      ],
    };

    const texturedShape: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: texturedShapeId,
        parentId: artboardId,
        transform: [1, 0, 0, 1, 320, 20],
        size: { width: 128, height: 128 },
        fills: [
          {
            id: 'ts_fill',
            type: 'GRADIENT_LINEAR',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            stops: [
              { position: 0, color: { r: 0.95, g: 0.85, b: 0.75, a: 1 } },
              { position: 1, color: { r: 0.2, g: 0.35, b: 0.75, a: 1 } },
            ],
            handlePositions: [
              { x: 0, y: 0 },
              { x: 1, y: 1 },
              { x: 0.5, y: 1 },
            ],
          },
        ],
        pluginData: {
          __printTextures: {
            layers: [
              createDefaultPrintTextureLayer('halftone', {
                scale: 1.4,
                density: 0.6,
                intensity: 0.85,
                seed: 9,
              }),
            ],
          },
        },
      }),
      shapeKind: 'RECTANGLE',
    };

    const proceduralNode: ProceduralNode = {
      ...createBaseNodeFields('PROCEDURAL', {
        id: proceduralId,
        parentId: artboardId,
        transform: [1, 0, 0, 1, 470, 20],
        size: { width: 100, height: 100 },
      }),
      generatorType: 'radialArray',
      seed: 123,
      params: { count: 4 },
      lockSeed: true,
    };

    const nodeGraphNode: NodeGraphNode = {
      ...createBaseNodeFields('NODE_GRAPH', {
        id: nodeGraphId,
        parentId: artboardId,
        transform: [1, 0, 0, 1, 590, 20],
        size: { width: 100, height: 100 },
      }),
      graph: {
        nodes: [
          {
            id: 'ng1',
            op: 'circle',
            position: { x: 0, y: 0 },
            inputs: { radius: 40 },
          },
        ],
        edges: [],
      },
      exposedParams: { radius: 40 },
      seed: 7,
    };

    const waveStr = 'EXPERIMENTAL WAVE';
    const waveText: TextNode = {
      ...createBaseNodeFields('TEXT', {
        id: waveTextId,
        parentId: artboardId,
        transform: [1, 0, 0, 1, 30, 230],
        size: { width: 520, height: 110 },
        fills: [
          {
            id: 'wt_fill',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.08, g: 0.14, b: 0.35, a: 1 },
          },
        ],
      }),
      rawText: waveStr,
      runs: [
        {
          start: 0,
          end: waveStr.length,
          fontFamily: 'Arial',
          fontWeight: 700,
          fontStyle: 'normal',
          fontSize: 28,
          lineHeight: { unit: 'AUTO', value: 0 },
          letterSpacing: { unit: 'PIXELS', value: 2 },
        },
      ],
      boxMode: 'POINT',
      writingMode: 'HORIZONTAL_TB',
      verticalAlign: 'TOP',
      textAlign: 'LEFT',
      experimental: {
        mode: 'wave',
        seed: 1,
        params: {
          amplitude: 28,
          wavelength: 160,
          rotateToTangent: true,
        },
      },
    };

    const densityStr = 'DENSITY MODULATION';
    const densityText: TextNode = {
      ...createBaseNodeFields('TEXT', {
        id: densityTextId,
        parentId: artboardId,
        transform: [1, 0, 0, 1, 30, 390],
        size: { width: 560, height: 70 },
        fills: [
          {
            id: 'dt_fill',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.78, g: 0.12, b: 0.18, a: 1 },
          },
        ],
      }),
      rawText: densityStr,
      runs: [
        {
          start: 0,
          end: densityStr.length,
          fontFamily: 'Arial',
          fontWeight: 700,
          fontStyle: 'normal',
          fontSize: 26,
          lineHeight: { unit: 'AUTO', value: 0 },
          letterSpacing: { unit: 'PIXELS', value: 0 },
        },
      ],
      boxMode: 'POINT',
      writingMode: 'HORIZONTAL_TB',
      verticalAlign: 'TOP',
      textAlign: 'LEFT',
      experimental: {
        mode: 'density',
        seed: 42,
        params: {
          pattern: 'linear',
          minOpacity: 0.15,
          maxOpacity: 1.0,
          minSpacing: 0.65,
          maxSpacing: 1.6,
        },
      },
    };

    page.childIds = [artboardId];
    doc.nodes[artboardId] = artboard;
    doc.nodes[rawImageId] = rawImage;
    doc.nodes[procImageId] = processedImage;
    doc.nodes[texturedShapeId] = texturedShape;
    doc.nodes[proceduralId] = proceduralNode;
    doc.nodes[nodeGraphId] = nodeGraphNode;
    doc.nodes[waveTextId] = waveText;
    doc.nodes[densityTextId] = densityText;

    // Prewarm with custom evaluateProcedural (nested Group + VectorPath + Effect) and evaluateNodeGraph hooks
    let procCalls = 0;
    let graphCalls = 0;
    const cache = new TransientRenderCache<SceneNode[]>();

    await prewarmDocumentRenderCache(doc, cache, {
      pageId,
      evaluateProcedural: (pNode) => {
        procCalls += 1;
        const grpId = `${pNode.id}__grp`;
        const subVecId = `${pNode.id}__diamond`;
        const grp: GroupNode = {
          ...createBaseNodeFields('GROUP', {
            id: grpId,
            parentId: pNode.id,
            childIds: [subVecId],
            transform: [1, 0, 0, 1, 10, 10],
            size: { width: 80, height: 80 },
          }),
        };
        const diamondVec: VectorPathNode = {
          ...createBaseNodeFields('VECTOR_PATH', {
            id: subVecId,
            parentId: grpId,
            size: { width: 80, height: 80 },
            fills: [
              {
                id: 'pv_f',
                type: 'SOLID',
                visible: true,
                opacity: 1,
                blendMode: 'NORMAL',
                color: { r: 0.1, g: 0.72, b: 0.45, a: 1 },
              },
            ],
            effects: [
              {
                id: 'pv_ds',
                type: 'DROP_SHADOW',
                kind: 'RASTER',
                visible: true,
                color: { r: 0, g: 0, b: 0, a: 0.4 },
                offset: { x: 3, y: 4 },
                radius: 4,
                spread: 0,
                blendMode: 'NORMAL',
              },
            ],
          }),
          fillRule: 'nonzero',
          network: {
            vertices: [
              { id: 'v0', x: 40, y: 0, handleMirroring: 'NONE' },
              { id: 'v1', x: 80, y: 40, handleMirroring: 'NONE' },
              { id: 'v2', x: 40, y: 80, handleMirroring: 'NONE' },
              { id: 'v3', x: 0, y: 40, handleMirroring: 'NONE' },
            ],
            segments: [
              { id: 's0', start: 'v0', end: 'v1' },
              { id: 's1', start: 'v1', end: 'v2' },
              { id: 's2', start: 'v2', end: 'v3' },
              { id: 's3', start: 'v3', end: 'v0' },
            ],
            regions: [{ fillRule: 'nonzero', loops: [['s0', 's1', 's2', 's3']] }],
          },
        };
        return [grp, diamondVec];
      },
      evaluateNodeGraph: (gNode) => {
        graphCalls += 1;
        const circle: ShapeNode = {
          ...createBaseNodeFields('SHAPE', {
            id: `${gNode.id}__out`,
            parentId: gNode.id,
            transform: [1, 0, 0, 1, 10, 10],
            size: { width: 80, height: 80 },
            fills: [
              {
                id: 'ng_f',
                type: 'SOLID',
                visible: true,
                opacity: 1,
                blendMode: 'NORMAL',
                color: { r: 0.55, g: 0.18, b: 0.85, a: 1 },
              },
            ],
          }),
          shapeKind: 'ELLIPSE',
        };
        return [circle];
      },
    });

    expect(procCalls).toBe(1);
    expect(graphCalls).toBe(1);

    const fontRegistry = await loadTestFonts();
    const backend = new HeadlessCanvasBackend();

    const res1 = await backend.captureRegion({
      doc,
      pageId,
      target: 'ARTBOARD',
      nodeId: artboardId,
      format: 'png',
      scale: 1,
      cache,
      fontRegistry,
      assets: { photo_1: photoPng },
    });

    expect(res1.mimeType).toBe('image/png');
    expect(res1.width).toBe(720);
    expect(res1.height).toBe(520);
    expect(Array.from(res1.buffer.slice(0, 8))).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);

    // Verify processed IMAGE was cached in TransientRenderCache by (nodeId, adjustments+printTextures hash)
    const expectedImgHash = computeImageProcessHash(processedImage, imgW, imgH);
    expect(cache.has(procImageId, expectedImgHash)).toBe(true);

    // Second render should hit cached processed image + cached procedural/node-graph without re-evaluating
    const hitsBefore = cache.stats().hits;
    const res2 = await backend.captureRegion({
      doc,
      pageId,
      target: 'ARTBOARD',
      nodeId: artboardId,
      format: 'png',
      scale: 1,
      cache,
      fontRegistry,
      assets: { photo_1: photoPng },
    });
    expect(cache.stats().hits).toBeGreaterThan(hitsBefore);
    expect(res2.buffer).toEqual(res1.buffer);

    const decoded = await decodePngRgba(res1.buffer);

    // Raw image retains chroma (B != R); processed image is grayscale + halftone/paper
    const rawPx = getPixelAt(decoded, 40, 40);
    const procPx = getPixelAt(decoded, 190, 40);
    expect(Math.abs(rawPx[2] - rawPx[0])).toBeGreaterThan(40);
    expect(Math.abs(procPx[0] - procPx[1])).toBeLessThan(12); // grayscale + warm paper

    // PROCEDURAL nested Group -> VectorPath green diamond center at (470+10+40=520, 20+10+40=70)
    const procCenter = getPixelAt(decoded, 520, 70);
    expect(procCenter[1]).toBeGreaterThan(140);
    expect(procCenter[0]).toBeLessThan(60);

    // NODE_GRAPH purple circle center at (590+10+40=640, 20+10+40=70)
    const ngCenter = getPixelAt(decoded, 640, 70);
    expect(ngCenter[2]).toBeGreaterThan(160);
    expect(ngCenter[1]).toBeLessThan(80);

    // Experimental wave text renders blue ink across both elevated and depressed wave bands
    let waveDarkBlue = 0;
    for (let y = 185; y <= 275; y += 1) {
      for (let x = 25; x <= 420; x += 1) {
        const px = getPixelAt(decoded, x, y);
        if (px[2] > px[0] + 30 && px[0] < 120) waveDarkBlue += 1;
      }
    }
    expect(waveDarkBlue).toBeGreaterThan(120);

    // Experimental density text: right end (high opacity) has noticeably stronger red ink than left start (low opacity 0.15)
    let leftMaxRedDelta = 0;
    let rightMaxRedDelta = 0;
    for (let y = 355; y <= 415; y += 1) {
      for (let x = 25; x <= 110; x += 1) {
        const px = getPixelAt(decoded, x, y);
        leftMaxRedDelta = Math.max(leftMaxRedDelta, px[0] - px[2]);
      }
      for (let x = 260; x <= 430; x += 1) {
        const px = getPixelAt(decoded, x, y);
        rightMaxRedDelta = Math.max(rightMaxRedDelta, px[0] - px[2]);
      }
    }
    expect(leftMaxRedDelta).toBeGreaterThan(15);
    expect(rightMaxRedDelta).toBeGreaterThan(leftMaxRedDelta + 40);
  });

  it('updates print-textured shapes when fill color changes, stacks effects with print textures, and hits cache on translation', async () => {
    const doc = createEmptyDocument('PrintTexture+Effect Cache Test');
    const pageId = doc.activePageId;
    const artboardId = 'ab_pt_fx_1';
    const shapeId = 'sh_pt_fx_1';

    const artboard: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: artboardId,
        name: 'Board',
        parentId: pageId,
        childIds: [shapeId],
        transform: [1, 0, 0, 1, 0, 0],
        size: { width: 220, height: 180 },
        fills: [
          {
            id: 'bg',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 1, g: 1, b: 1, a: 1 },
          },
        ],
      }),
      clipContent: true,
      layoutGrids: [],
      isArtboard: true,
    };

    const shape: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: shapeId,
        name: 'Textured Card',
        parentId: artboardId,
        transform: [1, 0, 0, 1, 30, 30],
        size: { width: 100, height: 80 },
        fills: [
          {
            id: 'fill1',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.05, g: 0.6, b: 1, a: 1 },
          },
        ],
        effects: [
          {
            id: 'ds1',
            type: 'DROP_SHADOW',
            kind: 'RASTER',
            visible: true,
            color: { r: 0, g: 0, b: 0, a: 0.75 },
            offset: { x: 10, y: 12 },
            radius: 4,
            spread: 0,
            blendMode: 'NORMAL',
          },
        ],
        pluginData: {
          __printTextures: {
            layers: [
              {
                id: 'pt1',
                kind: 'paper',
                visible: true,
                scale: 2,
                density: 0.55,
                intensity: 0.45,
                angle: 25,
                seed: 1,
                inkColors: [{ r: 0.96, g: 0.94, b: 0.89, a: 1 }],
                blendMode: 'MULTIPLY',
              },
            ],
          },
        },
      }),
      shapeKind: 'RECTANGLE',
    };

    doc.nodes[pageId]!.childIds.push(artboardId);
    doc.nodes[artboardId] = artboard;
    doc.nodes[shapeId] = shape;

    const cache = new TransientRenderCache();
    const backend = new HeadlessCanvasBackend();

    const blueRes = await backend.captureRegion({
      doc,
      pageId,
      target: 'ARTBOARD',
      nodeId: artboardId,
      format: 'png',
      scale: 1,
      cache,
    });
    const blueImg = await decodePngRgba(blueRes.buffer);
    const blueCenter = getPixelAt(blueImg, 80, 70);
    // Blue fill with paper texture: B > R + 80
    expect(blueCenter[2]).toBeGreaterThan(blueCenter[0] + 80);
    // Drop shadow below/right of shape (at x=80, y=118) is darker than pure white (255)
    const shadowPx = getPixelAt(blueImg, 80, 118);
    expect(shadowPx[0]).toBeLessThan(215);

    // 1. Moving the shape hits cached printtex + effect composite without recomputation
    const hitsBeforeMove = cache.stats().hits;
    const movedDoc = {
      ...doc,
      nodes: {
        ...doc.nodes,
        [shapeId]: {
          ...shape,
          transform: [1, 0, 0, 1, 50, 40] as [number, number, number, number, number, number],
        },
      },
    };
    await backend.captureRegion({
      doc: movedDoc,
      pageId,
      target: 'ARTBOARD',
      nodeId: artboardId,
      format: 'png',
      scale: 1,
      cache,
    });
    expect(cache.stats().hits).toBeGreaterThan(hitsBeforeMove);

    // 2. Changing fill color from blue to red immediately updates textured pixels (no stale cache)
    const redDoc = {
      ...doc,
      nodes: {
        ...doc.nodes,
        [shapeId]: {
          ...shape,
          fills: [
            {
              id: 'fill1',
              type: 'SOLID' as const,
              visible: true,
              opacity: 1,
              blendMode: 'NORMAL' as const,
              color: { r: 0.95, g: 0.12, b: 0.15, a: 1 },
            },
          ],
        },
      },
    };
    const redRes = await backend.captureRegion({
      doc: redDoc,
      pageId,
      target: 'ARTBOARD',
      nodeId: artboardId,
      format: 'png',
      scale: 1,
      cache,
    });
    const redImg = await decodePngRgba(redRes.buffer);
    const redCenter = getPixelAt(redImg, 80, 70);
    expect(redCenter[0]).toBeGreaterThan(redCenter[2] + 80);
  });

  it('keeps image-pipeline.ts and src/index.ts free of Node/N-API/sharp leaks', async () => {
    const browserFiles = ['index.ts', 'image-pipeline.ts'];
    const forbidden = [
      /@napi-rs\/canvas/,
      /['"]sharp['"]/,
      /['"]node:/,
      /['"]fs['"]/,
      /['"]path['"]/,
      /['"]buffer['"]/,
    ];
    for (const file of browserFiles) {
      const content = await fs.readFile(path.join(SRC_DIR, file), 'utf8');
      for (const re of forbidden) {
        expect(content, `${file} matched ${re}`).not.toMatch(re);
      }
    }
  });
});
