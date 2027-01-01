import { describe, expect, it } from 'vitest';
import {
  createBaseNodeFields,
  createEmptyDocument,
  DocumentStore,
  type FrameNode,
  type ShapeNode,
  type TextNode,
} from '@vector/core-doc';
import { PDFDocument } from 'pdf-lib';
import {
  convertPrintUnit,
  PRINT_CAPABILITY_NOTES,
  softProofRgba,
} from '../index.js';
import { exportNodesToFormat } from '../node-export.js';

function bytesToAscii(bytes: Uint8Array, start = 0, end = bytes.length): string {
  let out = '';
  for (let i = start; i < end; i += 1) {
    out += String.fromCharCode(bytes[i]!);
  }
  return out;
}

describe('@vector/io P4 High-DPI Print PDF Output', () => {
  it('converts print units accurately across mm, pt, in, and px', () => {
    // A4 width: 210mm -> 595.2756pt
    expect(convertPrintUnit(210, 'mm', 'pt')).toBeCloseTo(595.2756, 3);
    // A4 height: 297mm -> 841.8898pt
    expect(convertPrintUnit(297, 'mm', 'pt')).toBeCloseTo(841.8898, 3);
    // Roundtrip pt -> mm
    expect(convertPrintUnit(595.2756, 'pt', 'mm')).toBeCloseTo(210, 3);
    // Inches <-> pt / mm / px
    expect(convertPrintUnit(1, 'in', 'pt')).toBeCloseTo(72, 6);
    expect(convertPrintUnit(1, 'in', 'mm')).toBeCloseTo(25.4, 6);
    expect(convertPrintUnit(1, 'in', 'px', 300)).toBeCloseTo(300, 6);
    expect(convertPrintUnit(2480, 'px', 'mm', 300)).toBeCloseTo(209.9733, 3);
    expect(convertPrintUnit(96, 'px', 'pt')).toBeCloseTo(72, 6);

    expect(PRINT_CAPABILITY_NOTES.length).toBeGreaterThanOrEqual(3);

    // CMYK soft-proofing compresses out-of-gamut neon green while preserving white
    expect(softProofRgba({ r: 1, g: 1, b: 1, a: 1 })).toEqual({
      r: 1,
      g: 1,
      b: 1,
      a: 1,
    });
    const proofedGreen = softProofRgba(
      { r: 0, g: 1, b: 0, a: 0.8 },
      { totalInkLimit: 2.8 }
    );
    expect(proofedGreen.a).toBeCloseTo(0.8, 6);
    expect(proofedGreen.g).toBeLessThan(0.95);
    expect(proofedGreen.r).toBeGreaterThan(0.02);
  });

  it('exports A4 vector poster with bleed, crop marks, registration marks, page info bar, and CMYK soft-proof', async () => {
    const doc = createEmptyDocument('A4 Poster');
    const store = new DocumentStore(doc);
    const pageId = doc.activePageId;

    // A4 dimensions in mm: 210 x 297
    const a4Artboard: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: 'a4_art',
        name: 'A4 Poster',
        parentId: pageId,
        size: { width: 210, height: 297 },
        fills: [
          {
            id: 'bg_white',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.98, g: 0.98, b: 0.97, a: 1 },
          },
        ],
      }),
      clipContent: true,
      layoutGrids: [],
      isArtboard: true,
    };

    const heroShape: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'hero_rect',
        name: 'NeonAccent',
        parentId: 'a4_art',
        transform: [1, 0, 0, 1, 20, 20],
        size: { width: 170, height: 80 },
        fills: [
          {
            id: 'f_neon',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0, g: 1, b: 0.2, a: 1 },
          },
        ],
      }),
      shapeKind: 'RECTANGLE',
    };

    const title: TextNode = {
      ...createBaseNodeFields('TEXT', {
        id: 'poster_title',
        name: 'PosterTitle',
        parentId: 'a4_art',
        transform: [1, 0, 0, 1, 20, 120],
        size: { width: 160, height: 20 },
        fills: [
          {
            id: 'f_ink',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.08, g: 0.08, b: 0.1, a: 1 },
          },
        ],
      }),
      rawText: 'A4 Print Edition',
      runs: [
        {
          start: 0,
          end: 16,
          fontFamily: 'Inter',
          fontWeight: 700,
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

    store.dispatch({
      txId: 'setup_a4_poster',
      actor: 'system',
      label: 'Create A4 print poster',
      ops: [
        { op: 'create_node', parentId: pageId, node: a4Artboard },
        { op: 'create_node', parentId: 'a4_art', node: heroShape },
        { op: 'create_node', parentId: 'a4_art', node: title },
      ],
    });

    const pdfRes = await exportNodesToFormat(store.getState(), {
      format: 'PDF',
      includeBackground: true,
      printOptions: {
        unit: 'mm',
        dpi: 300,
        bleedMm: 3,
        cropMarks: true,
        registrationMarks: true,
        pageInfoBar: true,
        softProofCmyk: true,
        totalInkLimit: 2.8,
      },
    });

    expect(pdfRes.mimeType).toBe('application/pdf');
    expect(bytesToAscii(pdfRes.bytes, 0, 5)).toBe('%PDF-');
    expect(
      pdfRes.warnings.some((w) => w.includes('UCR/GCR CMYK soft-proofing'))
    ).toBe(true);

    // Reload with pdf-lib and assert real MediaBox > BleedBox > TrimBox
    const loaded = await PDFDocument.load(pdfRes.bytes);
    expect(loaded.getPageCount()).toBe(1);
    const page = loaded.getPage(0);

    const mediaBox = page.getMediaBox();
    const bleedBox = page.getBleedBox();
    const trimBox = page.getTrimBox();

    const expectedTrimW = convertPrintUnit(210, 'mm', 'pt');
    const expectedTrimH = convertPrintUnit(297, 'mm', 'pt');
    const expectedBleedPt = convertPrintUnit(3, 'mm', 'pt');

    expect(trimBox.width).toBeCloseTo(expectedTrimW, 2);
    expect(trimBox.height).toBeCloseTo(expectedTrimH, 2);
    expect(bleedBox.width).toBeCloseTo(expectedTrimW + expectedBleedPt * 2, 2);
    expect(bleedBox.height).toBeCloseTo(expectedTrimH + expectedBleedPt * 2, 2);

    expect(mediaBox.width).toBeGreaterThan(bleedBox.width);
    expect(mediaBox.height).toBeGreaterThan(bleedBox.height);
    expect(bleedBox.width).toBeGreaterThan(trimBox.width);
    expect(bleedBox.height).toBeGreaterThan(trimBox.height);
    expect(bleedBox.x).toBeLessThan(trimBox.x);
    expect(bleedBox.y).toBeLessThan(trimBox.y);
    expect(trimBox.x).toBeGreaterThan(mediaBox.x);
    expect(trimBox.y).toBeGreaterThan(mediaBox.y);
  });

  it('exports high-DPI raster fallback PDF with print boxes and soft-proofing when gradients are present', async () => {
    const doc = createEmptyDocument('Gradient Print Poster');
    const store = new DocumentStore(doc);
    const pageId = doc.activePageId;

    // 100mm x 140mm flyer with linear gradient
    const flyer: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: 'flyer_art',
        name: 'Flyer',
        parentId: pageId,
        size: { width: 100, height: 140 },
      }),
      clipContent: true,
      layoutGrids: [],
      isArtboard: true,
    };

    const gradBox: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'grad_box',
        name: 'GradBox',
        parentId: 'flyer_art',
        size: { width: 100, height: 140 },
        fills: [
          {
            id: 'fg_lin',
            type: 'GRADIENT_LINEAR',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            stops: [
              { position: 0, color: { r: 0, g: 0.9, b: 1, a: 1 } },
              { position: 1, color: { r: 0.2, g: 0.2, b: 0.9, a: 1 } },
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

    store.dispatch({
      txId: 'setup_flyer',
      actor: 'system',
      label: 'Create gradient flyer',
      ops: [
        { op: 'create_node', parentId: pageId, node: flyer },
        { op: 'create_node', parentId: 'flyer_art', node: gradBox },
      ],
    });

    const pdfRes = await exportNodesToFormat(store.getState(), {
      format: 'PDF',
      printOptions: {
        unit: 'mm',
        dpi: 300,
        bleedMm: 2,
        cropMarks: true,
        registrationMarks: true,
        softProofCmyk: true,
      },
    });

    expect(bytesToAscii(pdfRes.bytes, 0, 5)).toBe('%PDF-');
    expect(pdfRes.warnings.some((w) => w.includes('high-DPI PNG'))).toBe(true);

    const loaded = await PDFDocument.load(pdfRes.bytes);
    const page = loaded.getPage(0);
    expect(page.getMediaBox().width).toBeGreaterThan(page.getBleedBox().width);
    expect(page.getBleedBox().width).toBeGreaterThan(page.getTrimBox().width);
    expect(page.getTrimBox().width).toBeCloseTo(convertPrintUnit(100, 'mm', 'pt'), 2);
  });
});
