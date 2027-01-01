import { decodePDFRawStream } from 'pdf-lib';
import { expect, it } from 'vitest';
import {
  createBaseNodeFields, createEmptyDocument, DocumentStore,
  type SceneNode, type TextNode,
} from '@vector/core-doc';
import { getGeneratorDefaultParams } from '@vector/procedural';
import { getNodeGraphTemplate } from '@vector/node-graph';
import { FontRegistry } from '@vector/typography';
import { PDFDocument, PDFName, PDFNumber, PDFRawStream } from 'pdf-lib';
import { exportNodesToFormat } from '../node-export.js';
import { exportCssVariables, exportNodesToSvg } from '../index.js';

const decoder = new (globalThis as unknown as { TextDecoder: new () => { decode(bytes: Uint8Array): string } }).TextDecoder();

function documentWith(node: SceneNode) {
  const store = new DocumentStore(createEmptyDocument());
  const result = store.dispatch({
    txId: 'setup', actor: 'system', label: 'Setup',
    ops: [{ op: 'create_node', parentId: store.getState().activePageId, node }],
  });
  expect(result.ok).toBe(true);
  return store.getState();
}

async function rasterPdf(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes);
  const images = pdf.context.enumerateIndirectObjects().flatMap(([, object]) =>
    object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype')) === PDFName.of('Image')
      ? [object] : []
  );
  expect(images.length).toBeGreaterThan(0);
  const image = images[0]!;
  const pixels = decodePDFRawStream(image).decode();
  expect(pixels.some((value) => value !== pixels[0])).toBe(true);
  return image.dict.lookup(PDFName.of('Width'), PDFNumber).asNumber();
}

it.each(['PROCEDURAL', 'NODE_GRAPH'] as const)('renders %s as real geometry in SVG, PNG and PDF', async (type) => {
  const size = { width: 240, height: 240 };
  const template = getNodeGraphTemplate('swiss-noise-grid')!;
  const node: SceneNode = type === 'PROCEDURAL'
    ? { ...createBaseNodeFields('PROCEDURAL', { size }), seed: 7, lockSeed: true,
        generatorType: 'gridArray', params: getGeneratorDefaultParams('gridArray') }
    : { ...createBaseNodeFields('NODE_GRAPH', { size }), graph: template.graph,
        seed: template.seed, exposedParams: template.exposedParams };
  const doc = documentWith(node);
  const svg = decoder.decode((await exportNodesToFormat(doc, { format: 'SVG', transparent: true })).bytes);
  expect(svg).toMatch(/<(path|ellipse|rect|circle) /);
  expect(svg).toContain('<g ');
  if (type === 'PROCEDURAL') expect(exportNodesToSvg(doc)).toMatch(/<(path|ellipse|rect|circle) /);
  const png = await exportNodesToFormat(doc, { format: 'PNG', transparent: true });
  expect(png.bytes.length).toBeGreaterThan(500);
  const pdf = await exportNodesToFormat(doc, { format: 'PDF', includeBackground: true });
  expect(await rasterPdf(pdf.bytes)).toBeGreaterThan(240);
});

it('embeds rendered CJK pixels at print resolution when no font outlines are loaded', async () => {
  const rawText = '中文海报 日本語';
  const text: TextNode = {
    ...createBaseNodeFields('TEXT', {
      size: { width: 240, height: 48 },
      fills: [{ id: 'ink', type: 'SOLID', opacity: 1, visible: true, blendMode: 'NORMAL',
        color: { r: 1, g: 1, b: 1, a: 1 } }],
    }),
    rawText, runs: [{ start: 0, end: rawText.length, fontFamily: 'Microsoft YaHei', fontSize: 24,
      fontWeight: 400, fontStyle: 'normal', lineHeight: { unit: 'AUTO', value: 0 },
      letterSpacing: { unit: 'PIXELS', value: 0 } }],
    boxMode: 'AREA_FIXED', writingMode: 'HORIZONTAL_TB', verticalAlign: 'TOP', textAlign: 'LEFT',
  };
  const pdf = await exportNodesToFormat(documentWith(text), {
    format: 'PDF', includeBackground: true, fontRegistry: new FontRegistry(),
  });
  expect(pdf.warnings.join(' ')).toContain('high-DPI');
  expect(await rasterPdf(pdf.bytes)).toBeGreaterThanOrEqual(960);
  expect(pdf.warnings.join(' ')).not.toContain('WinAnsi');
});

it('exports transparent SVG with actual image MIME and standard filters', async () => {
  const doc = createEmptyDocument();
  const color = { r: 1, g: 0, b: 0, a: 0.5 };
  const image = {
    ...createBaseNodeFields('IMAGE', { size: { width: 40, height: 50 }, effects: [
      { id: 'drop', type: 'DROP_SHADOW', kind: 'RASTER', visible: true, radius: 3,
        offset: { x: 2, y: 3 }, spread: 0, blendMode: 'NORMAL', color },
      { id: 'glow', type: 'GLOW', kind: 'RASTER', visible: true, radius: 2, intensity: 1, inner: false, color },
      { id: 'blur', type: 'LAYER_BLUR', kind: 'RASTER', visible: true, radius: 1 },
    ] }),
    assetId: 'photo', scaleMode: 'FIT', printTextures: [],
    adjustments: {
      exposure: 0, contrast: 0, hue: 0, saturation: 0, temperature: 0, tint: 0, grayscale: false,
      levels: { black: 0, gamma: 1, white: 1 }, curves: { master: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }, sharpen: 0,
    },
  };
  doc.nodes[image.id] = image as SceneNode;
  doc.nodes[doc.activePageId]!.childIds.push(image.id);
  doc.assets.photo = { id: 'photo', mimeType: 'image/jpeg', fileName: 'photo.jpg',
    storage: 'EMBEDDED', sha256: 'abc', pathOrArchiveKey: 'photo.jpg' };
  const svg = decoder.decode((await exportNodesToFormat(doc, {
    format: 'SVG', transparent: true, assets: { photo: Uint8Array.of(255, 216, 255) },
  })).bytes);
  expect(svg).toContain('data:image/jpeg;base64,');
  expect(svg).toContain('filter="url(#');
  expect(svg).toContain('<feGaussianBlur');
  expect(svg).toContain('<feOffset');
  expect(svg).not.toContain('<rect');
});

it('assigns stable unique CSS names to Chinese and colliding ASCII variables', () => {
  const doc = createEmptyDocument();
  for (const [index, name] of ['颜色', '背景', 'A.B', 'A/B', '颜色'].entries()) {
    const id = String(index);
    doc.variables[id] = { id, name, collectionId: 'c', resolvedType: 'FLOAT', scopes: ['ALL'], valuesByMode: { mode: index } };
  }
  const css = exportCssVariables(doc);
  expect(css).toBe(exportCssVariables(doc));
  const names = css.match(/--[a-z0-9-]+/g)!;
  expect(new Set(names).size).toBe(5);
  expect(names.filter((name) => name.startsWith('--token-'))).toHaveLength(3);
});

it('normalizes 0..1 fractional JPEG and WebP export quality instead of clamping to 1%', async () => {
  const doc = createEmptyDocument('Quality Test');
  const bg = {
    ...createBaseNodeFields('SHAPE', {
      name: 'GradientRect',
      parentId: doc.activePageId,
      size: { width: 400, height: 300 },
      fills: [
        {
          id: 'g1',
          type: 'GRADIENT_LINEAR',
          visible: true,
          opacity: 1,
          blendMode: 'NORMAL',
          stops: [
            { position: 0, color: { r: 0.1, g: 0.2, b: 0.8, a: 1 } },
            { position: 0.5, color: { r: 0.9, g: 0.2, b: 0.4, a: 1 } },
            { position: 1, color: { r: 0.95, g: 0.85, b: 0.15, a: 1 } },
          ],
          handlePositions: [
            { x: 0, y: 0 },
            { x: 1, y: 1 },
            { x: 0, y: 1 },
          ],
        },
      ],
    }),
    shapeKind: 'RECTANGLE',
  };
  doc.nodes[bg.id] = bg as SceneNode;
  doc.nodes[doc.activePageId]!.childIds.push(bg.id);

  const jpgFrac = await exportNodesToFormat(doc, { format: 'JPEG', scale: 1, quality: 0.92 });
  const jpgPct = await exportNodesToFormat(doc, { format: 'JPEG', scale: 1, quality: 92 });
  const jpgLow = await exportNodesToFormat(doc, { format: 'JPEG', scale: 1, quality: 5 });

  expect(jpgFrac.bytes.byteLength).toBe(jpgPct.bytes.byteLength);
  expect(jpgFrac.bytes.byteLength).toBeGreaterThan(jpgLow.bytes.byteLength * 2);

  const webpFrac = await exportNodesToFormat(doc, { format: 'WEBP', scale: 1, quality: 0.92 });
  const webpPct = await exportNodesToFormat(doc, { format: 'WEBP', scale: 1, quality: 92 });
  expect(webpFrac.bytes.byteLength).toBe(webpPct.bytes.byteLength);
});
