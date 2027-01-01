import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createBaseNodeFields,
  createEmptyDocument,
  TransientRenderCache,
  type BooleanOpNode,
  type DocumentState,
  type FrameNode,
  type GroupNode,
  type PageNode,
  type SceneNode,
  type ShapeNode,
  type TextNode,
  type VectorPathNode,
} from '@vector/core-doc';
import { FontRegistry } from '@vector/typography';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  computeDiamondPaintHash,
  computeFreeformPaintHash,
  computeNodeSourceHash,
  getInteractiveGradientHandles,
  getLatticeWarpGridEdges,
  getLatticeWarpHandles,
  prewarmDocumentRenderCache,
  renderDocumentToContext,
} from '../index.js';
import { HeadlessCanvasBackend } from '../headless.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_DIR = path.resolve(__dirname, '..');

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

async function loadTestFontRegistry(): Promise<FontRegistry> {
  const registry = new FontRegistry();
  const candidates: Array<[string, string]> = [
    ['C:\\Windows\\Fonts\\arial.ttf', 'Arial'],
    ['C:\\Windows\\Fonts\\segoeui.ttf', 'Segoe UI'],
    ['C:\\Windows\\Fonts\\YuGothR.ttc', 'Yu Gothic'],
    ['C:\\Windows\\Fonts\\msgothic.ttc', 'MS Gothic'],
  ];
  for (const [filePath, family] of candidates) {
    try {
      await fs.access(filePath);
      await fontLoadSafe(registry, filePath, family);
    } catch {
      // Skip absent system font
    }
  }
  return registry;
}

async function fontLoadSafe(
  registry: FontRegistry,
  filePath: string,
  family: string
): Promise<void> {
  try {
    await registry.loadFontFile(filePath, family);
  } catch {
    // Ignore unsupported TTC/font quirks
  }
}

describe('@vector/renderer P1 rendering features', () => {
  it('renders complete P1 scene headlessly with BOOLEAN_OP, ALPHA/LUMINANCE masks, advanced gradients, variable-width stroke, effects, curved TextPathBind, and VERTICAL_RL Japanese text', async () => {
    const doc = createEmptyDocument('P1 Full Showcase');
    const pageId = doc.activePageId;
    const page = doc.nodes[pageId]!;

    const artboardId = 'p1_artboard';
    const boolId = 'p1_bool_sub';
    const boolRectId = 'p1_bool_rect';
    const boolHoleId = 'p1_bool_hole';
    const alphaGroupId = 'p1_alpha_group';
    const alphaMaskId = 'p1_alpha_mask';
    const alphaChildId = 'p1_alpha_child';
    const lumGroupId = 'p1_lum_group';
    const lumMaskId = 'p1_lum_mask';
    const lumChildId = 'p1_lum_child';
    const freeformId = 'p1_freeform_rect';
    const angularId = 'p1_angular_circle';
    const varStrokeId = 'p1_var_stroke';
    const effectsRectId = 'p1_effects_rect';
    const curvePathId = 'p1_text_curve_path';
    const pathTextId = 'p1_path_text';
    const verticalJpId = 'p1_vertical_jp';

    const artboard: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: artboardId,
        name: 'P1 Artboard',
        parentId: pageId,
        childIds: [
          boolId,
          alphaGroupId,
          lumGroupId,
          freeformId,
          angularId,
          varStrokeId,
          effectsRectId,
          curvePathId,
          pathTextId,
          verticalJpId,
        ],
        size: { width: 800, height: 600 },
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
      layoutGrids: [
        {
          id: 'grid_cols',
          pattern: 'COLUMNS',
          visible: true,
          color: { r: 0.95, g: 0.2, b: 0.2, a: 0.12 },
          sectionSize: 80,
          gutterSize: 16,
          offset: 20,
          count: 4,
          alignment: 'STRETCH',
        },
      ],
      isArtboard: true,
    };

    // 1. BOOLEAN_OP (SUBTRACT circle hole out of red square)
    const boolNode: BooleanOpNode = {
      ...createBaseNodeFields('BOOLEAN_OP', {
        id: boolId,
        name: 'Boolean Cutout',
        parentId: artboardId,
        childIds: [boolRectId, boolHoleId],
        transform: [1, 0, 0, 1, 20, 20],
        size: { width: 120, height: 120 },
        fills: [
          {
            id: 'bool_fill',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.85, g: 0.15, b: 0.15, a: 1 },
          },
        ],
      }),
      booleanOperation: 'SUBTRACT',
    };
    const boolRect: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: boolRectId,
        parentId: boolId,
        size: { width: 120, height: 120 },
      }),
      shapeKind: 'RECTANGLE',
    };
    const boolHole: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: boolHoleId,
        parentId: boolId,
        transform: [1, 0, 0, 1, 30, 30],
        size: { width: 60, height: 60 },
      }),
      shapeKind: 'ELLIPSE',
    };

    // 2. ALPHA Mask Group (circular mask over blue square)
    const alphaGroup: GroupNode = {
      ...createBaseNodeFields('GROUP', {
        id: alphaGroupId,
        parentId: artboardId,
        childIds: [alphaMaskId, alphaChildId],
        transform: [1, 0, 0, 1, 170, 20],
        size: { width: 120, height: 120 },
      }),
    };
    const alphaMask: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: alphaMaskId,
        parentId: alphaGroupId,
        isMask: true,
        maskType: 'ALPHA',
        size: { width: 120, height: 120 },
        fills: [
          {
            id: 'am_fill',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0, g: 0, b: 0, a: 1 },
          },
        ],
      }),
      shapeKind: 'ELLIPSE',
    };
    const alphaChild: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: alphaChildId,
        parentId: alphaGroupId,
        size: { width: 120, height: 120 },
        fills: [
          {
            id: 'ac_fill',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.1, g: 0.35, b: 0.9, a: 1 },
          },
        ],
      }),
      shapeKind: 'RECTANGLE',
    };

    // 3. LUMINANCE Mask Group (white-to-black linear gradient mask over green square)
    const lumGroup: GroupNode = {
      ...createBaseNodeFields('GROUP', {
        id: lumGroupId,
        parentId: artboardId,
        childIds: [lumMaskId, lumChildId],
        transform: [1, 0, 0, 1, 320, 20],
        size: { width: 120, height: 120 },
      }),
    };
    const lumMask: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: lumMaskId,
        parentId: lumGroupId,
        isMask: true,
        maskType: 'LUMINANCE',
        size: { width: 120, height: 120 },
        fills: [
          {
            id: 'lm_fill',
            type: 'GRADIENT_LINEAR',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            stops: [
              { position: 0, color: { r: 1, g: 1, b: 1, a: 1 } },
              { position: 1, color: { r: 0, g: 0, b: 0, a: 1 } },
            ],
            handlePositions: [
              { x: 0, y: 0.5 },
              { x: 1, y: 0.5 },
              { x: 0.5, y: 1 },
            ],
          },
        ],
      }),
      shapeKind: 'RECTANGLE',
    };
    const lumChild: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: lumChildId,
        parentId: lumGroupId,
        size: { width: 120, height: 120 },
        fills: [
          {
            id: 'lc_fill',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.08, g: 0.68, b: 0.32, a: 1 },
          },
        ],
      }),
      shapeKind: 'RECTANGLE',
    };

    // 4. GRADIENT_FREEFORM
    const freeformRect: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: freeformId,
        parentId: artboardId,
        transform: [1, 0, 0, 1, 470, 20],
        size: { width: 140, height: 120 },
        fills: [
          {
            id: 'ff_fill',
            type: 'GRADIENT_FREEFORM',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            mode: 'FREEFORM',
            points: [
              {
                id: 'p1',
                x: 0.2,
                y: 0.2,
                color: { r: 0.96, g: 0.25, b: 0.45, a: 1 },
                radius: 0.8,
                strength: 1,
              },
              {
                id: 'p2',
                x: 0.8,
                y: 0.8,
                color: { r: 0.12, g: 0.72, b: 0.92, a: 1 },
                radius: 0.8,
                strength: 1,
              },
            ],
          },
        ],
      }),
      shapeKind: 'RECTANGLE',
      cornerRadii: [12, 12, 12, 12],
    };

    // 5. GRADIENT_ANGULAR
    const angularCircle: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: angularId,
        parentId: artboardId,
        transform: [1, 0, 0, 1, 640, 20],
        size: { width: 120, height: 120 },
        fills: [
          {
            id: 'ang_fill',
            type: 'GRADIENT_ANGULAR',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            stops: [
              { position: 0, color: { r: 0.95, g: 0.15, b: 0.15, a: 1 } },
              { position: 0.33, color: { r: 0.15, g: 0.85, b: 0.25, a: 1 } },
              { position: 0.66, color: { r: 0.15, g: 0.25, b: 0.95, a: 1 } },
              { position: 1, color: { r: 0.95, g: 0.15, b: 0.15, a: 1 } },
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

    // 6. Variable-width stroke on VECTOR_PATH
    const varStrokeNode: VectorPathNode = {
      ...createBaseNodeFields('VECTOR_PATH', {
        id: varStrokeId,
        parentId: artboardId,
        transform: [1, 0, 0, 1, 20, 180],
        size: { width: 260, height: 80 },
        strokes: [
          {
            id: 'vs_stroke',
            visible: true,
            weight: 18,
            align: 'CENTER',
            cap: 'ROUND',
            join: 'ROUND',
            miterLimit: 4,
            dashPattern: [],
            dashOffset: 0,
            widthProfile: [
              { offset: 0, widthFactor: 0.15 },
              { offset: 0.5, widthFactor: 1.5 },
              { offset: 1, widthFactor: 0.15 },
            ],
            paints: [
              {
                id: 'vs_p',
                type: 'SOLID',
                visible: true,
                opacity: 1,
                blendMode: 'NORMAL',
                color: { r: 0.14, g: 0.16, b: 0.28, a: 1 },
              },
            ],
          },
        ],
      }),
      fillRule: 'nonzero',
      network: {
        vertices: [
          { id: 'v0', x: 10, y: 40, handleMirroring: 'NONE' },
          { id: 'v1', x: 250, y: 40, handleMirroring: 'NONE' },
        ],
        segments: [
          {
            id: 's0',
            start: 'v0',
            end: 'v1',
            tangentStart: { x: 80, y: -35 },
            tangentEnd: { x: -80, y: 35 },
          },
        ],
        regions: [],
      },
    };

    // 7. DROP_SHADOW + LAYER_BLUR
    const effectsRect: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: effectsRectId,
        parentId: artboardId,
        transform: [1, 0, 0, 1, 320, 180],
        size: { width: 120, height: 80 },
        fills: [
          {
            id: 'eff_fill',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.95, g: 0.65, b: 0.12, a: 1 },
          },
        ],
        effects: [
          {
            id: 'fx_ds',
            type: 'DROP_SHADOW',
            kind: 'RASTER',
            visible: true,
            color: { r: 0.05, g: 0.05, b: 0.12, a: 0.55 },
            offset: { x: 10, y: 12 },
            radius: 8,
            spread: 2,
            blendMode: 'NORMAL',
          },
          {
            id: 'fx_lb',
            type: 'LAYER_BLUR',
            kind: 'RASTER',
            visible: true,
            radius: 2,
          },
        ],
      }),
      shapeKind: 'RECTANGLE',
    };

    // 8. TextPathBind curved text
    const curvePath: VectorPathNode = {
      ...createBaseNodeFields('VECTOR_PATH', {
        id: curvePathId,
        parentId: artboardId,
        transform: [1, 0, 0, 1, 40, 340],
        size: { width: 340, height: 100 },
        strokes: [
          {
            id: 'cp_s',
            visible: true,
            weight: 1.5,
            align: 'CENTER',
            cap: 'ROUND',
            join: 'ROUND',
            miterLimit: 4,
            dashPattern: [4, 4],
            dashOffset: 0,
            paints: [
              {
                id: 'cp_p',
                type: 'SOLID',
                visible: true,
                opacity: 0.5,
                blendMode: 'NORMAL',
                color: { r: 0.4, g: 0.45, b: 0.55, a: 1 },
              },
            ],
          },
        ],
      }),
      fillRule: 'nonzero',
      network: {
        vertices: [
          { id: 'cv0', x: 0, y: 60, handleMirroring: 'NONE' },
          { id: 'cv1', x: 340, y: 60, handleMirroring: 'NONE' },
        ],
        segments: [
          {
            id: 'cs0',
            start: 'cv0',
            end: 'cv1',
            tangentStart: { x: 110, y: -90 },
            tangentEnd: { x: -110, y: 90 },
          },
        ],
        regions: [],
      },
    };

    const pathTextStr = 'CURVED VECTOR TYPOGRAPHY';
    const pathText: TextNode = {
      ...createBaseNodeFields('TEXT', {
        id: pathTextId,
        parentId: artboardId,
        transform: [1, 0, 0, 1, 40, 340],
        size: { width: 340, height: 100 },
        fills: [
          {
            id: 'pt_fill',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.08, g: 0.1, b: 0.18, a: 1 },
          },
        ],
      }),
      rawText: pathTextStr,
      runs: [
        {
          start: 0,
          end: pathTextStr.length,
          fontFamily: 'Arial',
          fontWeight: 700,
          fontStyle: 'normal',
          fontSize: 20,
          lineHeight: { unit: 'AUTO', value: 0 },
          letterSpacing: { unit: 'PIXELS', value: 1 },
        },
      ],
      boxMode: 'POINT',
      writingMode: 'HORIZONTAL_TB',
      verticalAlign: 'TOP',
      textAlign: 'LEFT',
      pathBind: {
        pathNodeId: curvePathId,
        startOffset: 10,
        align: 'LEFT',
      },
    };

    // 9. VERTICAL_RL Japanese + Latin text
    const jpTextStr = '日本語縦書きA「テスト」';
    const verticalJp: TextNode = {
      ...createBaseNodeFields('TEXT', {
        id: verticalJpId,
        parentId: artboardId,
        transform: [1, 0, 0, 1, 520, 180],
        size: { width: 160, height: 340 },
        fills: [
          {
            id: 'jp_fill',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.07, g: 0.09, b: 0.14, a: 1 },
          },
        ],
      }),
      rawText: jpTextStr,
      runs: [
        {
          start: 0,
          end: jpTextStr.length,
          fontFamily: 'Yu Gothic',
          fontWeight: 400,
          fontStyle: 'normal',
          fontSize: 24,
          lineHeight: { unit: 'PIXELS', value: 36 },
          letterSpacing: { unit: 'PIXELS', value: 2 },
        },
      ],
      boxMode: 'AREA_FIXED',
      writingMode: 'VERTICAL_RL',
      verticalAlign: 'TOP',
      textAlign: 'LEFT',
    };

    page.childIds = [artboardId];
    doc.nodes[artboardId] = artboard;
    doc.nodes[boolId] = boolNode;
    doc.nodes[boolRectId] = boolRect;
    doc.nodes[boolHoleId] = boolHole;
    doc.nodes[alphaGroupId] = alphaGroup;
    doc.nodes[alphaMaskId] = alphaMask;
    doc.nodes[alphaChildId] = alphaChild;
    doc.nodes[lumGroupId] = lumGroup;
    doc.nodes[lumMaskId] = lumMask;
    doc.nodes[lumChildId] = lumChild;
    doc.nodes[freeformId] = freeformRect;
    doc.nodes[angularId] = angularCircle;
    doc.nodes[varStrokeId] = varStrokeNode;
    doc.nodes[effectsRectId] = effectsRect;
    doc.nodes[curvePathId] = curvePath;
    doc.nodes[pathTextId] = pathText;
    doc.nodes[verticalJpId] = verticalJp;

    const cache = new TransientRenderCache<SceneNode[]>();
    await prewarmDocumentRenderCache(doc, cache, { pageId });

    // Confirm prewarm populated BOOLEAN_OP & variable-width stroke entries
    expect(cache.has(boolId, computeNodeSourceHash(doc, boolNode))).toBe(true);
    expect(cache.stats().entries).toBeGreaterThanOrEqual(2);

    const fontRegistry = await loadTestFontRegistry();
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
      showLayoutGrids: true,
    });

    expect(res1.mimeType).toBe('image/png');
    expect(res1.width).toBe(800);
    expect(res1.height).toBe(600);
    expect(Array.from(res1.buffer.slice(0, 8))).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
    expect(res1.metrics.nonEmptyPixelRatio).toBeGreaterThan(0.95);
    expect(res1.metrics.pixelCoverageRatio).toBeGreaterThan(0.1);
    expect(res1.metrics.dominantColors.length).toBeGreaterThanOrEqual(2);
    expect(res1.metrics.textReadabilityContrast.length).toBe(2);

    // Confirm GRADIENT_FREEFORM was cached in TransientRenderCache by (nodeId, paintHash)
    const freeformPaint = freeformRect.fills[0]!;
    if (freeformPaint.type === 'GRADIENT_FREEFORM') {
      const ffHash = computeFreeformPaintHash(freeformPaint, 140, 120);
      expect(cache.has(freeformId, ffHash)).toBe(true);
    }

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
      showLayoutGrids: true,
    });
    expect(cache.stats().hits).toBeGreaterThan(hitsBefore);
    expect(res2.buffer.byteLength).toBe(res1.buffer.byteLength);

    // Pixel-level verification on decoded PNG
    const decoded = await decodePngRgba(res1.buffer);

    // BOOLEAN_OP SUBTRACT: center of hole (20+60=80, 20+60=80) is NOT red; corner (20+10=30, 20+10=30) IS red
    const holeCenter = getPixelAt(decoded, 80, 80);
    const bodyCorner = getPixelAt(decoded, 30, 30);
    expect(holeCenter[0]).toBeGreaterThan(220); // near-white background (plus red layout grid tint)
    expect(bodyCorner[0]).toBeGreaterThan(180);
    expect(bodyCorner[1]).toBeLessThan(80);
    expect(bodyCorner[2]).toBeLessThan(80);

    // ALPHA mask: center of ellipse (170+60=230, 20+60=80) is blue; outside corner (170+4=174, 20+4=24) is masked out
    const alphaInside = getPixelAt(decoded, 230, 80);
    const alphaCorner = getPixelAt(decoded, 174, 24);
    expect(alphaInside[2]).toBeGreaterThan(180);
    expect(alphaInside[0]).toBeLessThan(60);
    expect(alphaCorner[0]).toBeGreaterThan(220); // background, not blue

    // LUMINANCE mask: left side (x=325, y=80, white mask) is saturated green (high G-R); right side (x=435, y=80, black mask) is near-white background
    const lumLeft = getPixelAt(decoded, 325, 80);
    const lumRight = getPixelAt(decoded, 435, 80);
    expect(lumLeft[1] - lumLeft[0]).toBeGreaterThan(90);
    expect(lumLeft[0]).toBeLessThan(80);
    expect(lumRight[0]).toBeGreaterThan(215);
    expect(Math.abs(lumRight[1] - lumRight[0])).toBeLessThan(35);

    // GRADIENT_FREEFORM: top-left (pinkish) differs significantly from bottom-right (cyan)
    const ffTopLeft = getPixelAt(decoded, 498, 44);
    const ffBotRight = getPixelAt(decoded, 582, 116);
    expect(ffTopLeft[0]).toBeGreaterThan(ffBotRight[0] + 80);
    expect(ffBotRight[2]).toBeGreaterThan(ffTopLeft[2] + 50);

    // GRADIENT_ANGULAR: top-right quadrant vs bottom quadrant have distinct hues
    const angA = getPixelAt(decoded, 730, 80);
    const angB = getPixelAt(decoded, 670, 100);
    expect(
      Math.abs(angA[0] - angB[0]) +
        Math.abs(angA[1] - angB[1]) +
        Math.abs(angA[2] - angB[2])
    ).toBeGreaterThan(80);

    // DROP_SHADOW: shadow region below/right of effectsRect (x=380, y=272) is darker than background
    const shadowPx = getPixelAt(decoded, 380, 272);
    expect(shadowPx[0]).toBeLessThan(240);

    // Variable-width stroke: count dark ink pixels in middle band (x: 130..170) vs end band (x: 28..42)
    let midStrokeDark = 0;
    for (let y = 195; y <= 245; y += 1) {
      for (let x = 135; x <= 165; x += 1) {
        if (getPixelAt(decoded, x, y)[0] < 90) midStrokeDark += 1;
      }
    }
    expect(midStrokeDark).toBeGreaterThan(80);

    // Curved TextPathBind: count dark glyph pixels in upper half (y: 325..385) and lower half (y: 390..445)
    let curveTextUpper = 0;
    let curveTextLower = 0;
    for (let y = 325; y <= 385; y += 1) {
      for (let x = 50; x <= 210; x += 1) {
        if (getPixelAt(decoded, x, y)[0] < 80) curveTextUpper += 1;
      }
    }
    for (let y = 390; y <= 445; y += 1) {
      for (let x = 210; x <= 380; x += 1) {
        if (getPixelAt(decoded, x, y)[0] < 80) curveTextLower += 1;
      }
    }
    expect(curveTextUpper).toBeGreaterThan(40);
    expect(curveTextLower).toBeGreaterThan(20);

    // VERTICAL_RL Japanese text: dark ink pixels distributed vertically down the right column
    let jpDarkCount = 0;
    for (let y = 180; y <= 490; y += 1) {
      for (let x = 620; x <= 685; x += 1) {
        if (getPixelAt(decoded, x, y)[0] < 80) jpDarkCount += 1;
      }
    }
    expect(jpDarkCount).toBeGreaterThan(80);

    // Toggle showLayoutGrids: false should produce different buffer (without column grid tint)
    const resNoGrid = await backend.captureRegion({
      doc,
      pageId,
      target: 'ARTBOARD',
      nodeId: artboardId,
      format: 'png',
      scale: 1,
      cache,
      fontRegistry,
      showLayoutGrids: false,
    });
    expect(Buffer.compare(res1.buffer, resNoGrid.buffer)).not.toBe(0);
  });

  it('supports OUTLINE masks, GRADIENT_DIAMOND, remaining effects (INNER_SHADOW, GLOW, EDGE_FEATHER/FEATHER, BACKGROUND_BLUR, NOISE), WarpModifier, and BOOLEAN_OP sync fallback', async () => {
    const doc = createEmptyDocument('P1 Extended Parity');
    const pageId = doc.activePageId;
    const page = doc.nodes[pageId] as PageNode;
    page.background = { r: 1, g: 1, b: 1, a: 1 };

    // 1. OUTLINE mask with empty fills on maskNode still masks child cleanly
    const outlineGroup: GroupNode = {
      ...createBaseNodeFields('GROUP', {
        id: 'out_group',
        parentId: pageId,
        childIds: ['out_mask', 'out_child'],
        transform: [1, 0, 0, 1, 20, 20],
        size: { width: 100, height: 100 },
      }),
    };
    const outlineMask: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'out_mask',
        parentId: 'out_group',
        isMask: true,
        maskType: 'OUTLINE',
        size: { width: 100, height: 100 },
        fills: [], // Empty fills! OUTLINE mask must still use ellipse silhouette
      }),
      shapeKind: 'ELLIPSE',
    };
    const outlineChild: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'out_child',
        parentId: 'out_group',
        size: { width: 100, height: 100 },
        fills: [
          {
            id: 'oc_f',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.2, g: 0.2, b: 0.85, a: 1 },
          },
        ],
      }),
      shapeKind: 'RECTANGLE',
    };

    // 2. GRADIENT_DIAMOND
    const diamondNode: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'diamond_rect',
        parentId: pageId,
        transform: [1, 0, 0, 1, 140, 20],
        size: { width: 100, height: 100 },
        fills: [
          {
            id: 'dia_fill',
            type: 'GRADIENT_DIAMOND',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            stops: [
              { position: 0, color: { r: 1, g: 1, b: 0, a: 1 } },
              { position: 1, color: { r: 0.1, g: 0.1, b: 0.8, a: 1 } },
            ],
            handlePositions: [
              { x: 0.5, y: 0.5 },
              { x: 1, y: 0.5 },
              { x: 0.5, y: 1 },
            ],
          },
        ],
      }),
      shapeKind: 'RECTANGLE',
    };

    // 3. INNER_SHADOW + GLOW + FEATHER (alias -> EDGE_FEATHER) + NOISE + BACKGROUND_BLUR
    const backdropRect: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'bg_stripe',
        parentId: pageId,
        transform: [1, 0, 0, 1, 260, 20],
        size: { width: 120, height: 100 },
        fills: [
          {
            id: 'bg_f',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.9, g: 0.2, b: 0.2, a: 1 },
          },
        ],
      }),
      shapeKind: 'RECTANGLE',
    };

    const fxCard: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'fx_card',
        parentId: pageId,
        transform: [1, 0, 0, 1, 270, 30],
        size: { width: 100, height: 80 },
        fills: [
          {
            id: 'fxc_f',
            type: 'SOLID',
            visible: true,
            opacity: 0.6,
            blendMode: 'NORMAL',
            color: { r: 0.95, g: 0.95, b: 0.98, a: 1 },
          },
        ],
        effects: [
          {
            id: 'bg_blur',
            type: 'BACKGROUND_BLUR',
            kind: 'RASTER',
            visible: true,
            radius: 6,
          },
          {
            id: 'in_shad',
            type: 'INNER_SHADOW',
            kind: 'RASTER',
            visible: true,
            color: { r: 0, g: 0, b: 0, a: 0.6 },
            offset: { x: 4, y: 4 },
            radius: 6,
            spread: 0,
            blendMode: 'NORMAL',
          },
          {
            id: 'outer_glow',
            type: 'GLOW',
            kind: 'RASTER',
            visible: true,
            inner: false,
            color: { r: 0.1, g: 0.7, b: 1, a: 0.8 },
            radius: 8,
            intensity: 1,
          },
          {
            id: 'edge_f',
            type: 'FEATHER' as unknown as 'EDGE_FEATHER',
            kind: 'RASTER',
            visible: true,
            radius: 4,
          },
          {
            id: 'noise_fx',
            type: 'NOISE',
            kind: 'RASTER',
            visible: true,
            amount: 0.15,
            monochrome: true,
            seed: 42,
          },
        ],
      }),
      shapeKind: 'RECTANGLE',
    };

    // 4. VECTOR_PATH with WarpModifier (ARC)
    const warpedPath: VectorPathNode = {
      ...createBaseNodeFields('VECTOR_PATH', {
        id: 'warped_vec',
        parentId: pageId,
        transform: [1, 0, 0, 1, 20, 150],
        size: { width: 160, height: 60 },
        fills: [
          {
            id: 'wp_f',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.45, g: 0.15, b: 0.75, a: 1 },
          },
        ],
      }),
      fillRule: 'nonzero',
      network: {
        vertices: [
          { id: 'v0', x: 0, y: 0, handleMirroring: 'NONE' },
          { id: 'v1', x: 160, y: 0, handleMirroring: 'NONE' },
          { id: 'v2', x: 160, y: 60, handleMirroring: 'NONE' },
          { id: 'v3', x: 0, y: 60, handleMirroring: 'NONE' },
        ],
        segments: [
          { id: 's0', start: 'v0', end: 'v1' },
          { id: 's1', start: 'v1', end: 'v2' },
          { id: 's2', start: 'v2', end: 'v3' },
          { id: 's3', start: 'v3', end: 'v0' },
        ],
        regions: [{ fillRule: 'nonzero', loops: [['s0', 's1', 's2', 's3']] }],
      },
      warpModifier: {
        kind: 'ARC',
        cols: 2,
        rows: 2,
        controlPoints: [],
        intensity: 1,
      },
    };

    // 5. BOOLEAN_OP without prewarm (sync fallback)
    const syncBool: BooleanOpNode = {
      ...createBaseNodeFields('BOOLEAN_OP', {
        id: 'sync_bool',
        parentId: pageId,
        childIds: ['sb_a', 'sb_b'],
        transform: [1, 0, 0, 1, 220, 150],
        size: { width: 100, height: 100 },
        fills: [
          {
            id: 'sb_f',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.1, g: 0.55, b: 0.55, a: 1 },
          },
        ],
      }),
      booleanOperation: 'SUBTRACT',
    };
    const sbA: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'sb_a',
        parentId: 'sync_bool',
        size: { width: 100, height: 100 },
      }),
      shapeKind: 'RECTANGLE',
    };
    const sbB: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'sb_b',
        parentId: 'sync_bool',
        transform: [1, 0, 0, 1, 25, 25],
        size: { width: 50, height: 50 },
      }),
      shapeKind: 'RECTANGLE',
    };

    page.childIds = [
      'out_group',
      'diamond_rect',
      'bg_stripe',
      'fx_card',
      'warped_vec',
      'sync_bool',
    ];
    doc.nodes['out_group'] = outlineGroup;
    doc.nodes['out_mask'] = outlineMask;
    doc.nodes['out_child'] = outlineChild;
    doc.nodes['diamond_rect'] = diamondNode;
    doc.nodes['bg_stripe'] = backdropRect;
    doc.nodes['fx_card'] = fxCard;
    doc.nodes['warped_vec'] = warpedPath;
    doc.nodes['sync_bool'] = syncBool;
    doc.nodes['sb_a'] = sbA;
    doc.nodes['sb_b'] = sbB;

    // Test synchronous renderDocumentToContext WITHOUT prewarm first
    const { createCanvas } = await import('@napi-rs/canvas');
    const canvas = createCanvas(420, 280);
    const ctx = canvas.getContext('2d');
    const stats = renderDocumentToContext(ctx, doc, {
      pageId,
      width: 420,
      height: 280,
      background: { r: 1, g: 1, b: 1, a: 1 },
    });
    expect(stats.renderedNodes).toBeGreaterThanOrEqual(6);

    const imgData = ctx.getImageData(0, 0, 420, 280);
    const buf = {
      data: new Uint8Array(
        imgData.data.buffer,
        imgData.data.byteOffset,
        imgData.data.byteLength
      ),
      width: 420,
      height: 280,
    };

    // OUTLINE mask: center (70, 70) is blue, corner (23, 23) is white
    expect(getPixelAt(buf, 70, 70)[2]).toBeGreaterThan(180);
    expect(getPixelAt(buf, 23, 23)[0]).toBeGreaterThan(240);

    // GRADIENT_DIAMOND: center (190, 70) is yellow (high R,G, low B); corner (145, 25) is blue (low R,G, high B)
    const diaCenter = getPixelAt(buf, 190, 70);
    const diaCorner = getPixelAt(buf, 145, 25);
    expect(diaCenter[0]).toBeGreaterThan(200);
    expect(diaCenter[1]).toBeGreaterThan(200);
    expect(diaCenter[2]).toBeLessThan(60);
    expect(diaCorner[2]).toBeGreaterThan(160);
    expect(diaCorner[0]).toBeLessThan(80);

    // Sync BOOLEAN_OP SUBTRACT: center (270, 200) is white hole; edge (230, 160) is teal
    expect(getPixelAt(buf, 270, 200)[0]).toBeGreaterThan(240);
    expect(getPixelAt(buf, 230, 160)[1]).toBeGreaterThan(110);
    expect(getPixelAt(buf, 230, 160)[0]).toBeLessThan(60);

    // Also verify HeadlessCanvasBackend caches diamond paint hash
    const cache = new TransientRenderCache<SceneNode[]>();
    const backend = new HeadlessCanvasBackend();
    const res = await backend.captureRegion({
      doc,
      pageId,
      target: 'VIEWPORT',
      width: 420,
      height: 280,
      camera: { panX: 0, panY: 0, zoom: 1 },
      cache,
    });
    expect(res.mimeType).toBe('image/png');
    const diaPaint = diamondNode.fills[0]!;
    if (diaPaint.type === 'GRADIENT_DIAMOND') {
      expect(
        cache.has('diamond_rect', computeDiamondPaintHash(diaPaint, 100, 100))
      ).toBe(true);
    }
  });

  it('computes interactive gradient and lattice warp handle descriptors in overlays.ts', () => {
    const doc = createEmptyDocument('Overlay Handles Test');
    const pageId = doc.activePageId;

    const gradNode: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'overlay_grad',
        parentId: pageId,
        transform: [1, 0, 0, 1, 100, 50],
        size: { width: 200, height: 100 },
        fills: [
          {
            id: 'g_ang',
            type: 'GRADIENT_ANGULAR',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            stops: [
              { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
              { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } },
            ],
            handlePositions: [
              { x: 0.5, y: 0.5 },
              { x: 1, y: 0.5 },
              { x: 0.5, y: 1 },
            ],
          },
          {
            id: 'g_ff',
            type: 'GRADIENT_FREEFORM',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            mode: 'MESH',
            points: [
              {
                id: 'ptA',
                x: 0.25,
                y: 0.25,
                color: { r: 0, g: 1, b: 0, a: 1 },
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
      }),
      shapeKind: 'RECTANGLE',
    };

    const warpNode: VectorPathNode = {
      ...createBaseNodeFields('VECTOR_PATH', {
        id: 'overlay_warp',
        parentId: pageId,
        transform: [1, 0, 0, 1, 50, 80],
        size: { width: 100, height: 100 },
      }),
      fillRule: 'nonzero',
      network: {
        vertices: [
          { id: 'v0', x: 0, y: 0, handleMirroring: 'NONE' },
          { id: 'v1', x: 100, y: 0, handleMirroring: 'NONE' },
          { id: 'v2', x: 100, y: 100, handleMirroring: 'NONE' },
          { id: 'v3', x: 0, y: 100, handleMirroring: 'NONE' },
        ],
        segments: [
          { id: 's0', start: 'v0', end: 'v1' },
          { id: 's1', start: 'v1', end: 'v2' },
          { id: 's2', start: 'v2', end: 'v3' },
          { id: 's3', start: 'v3', end: 'v0' },
        ],
        regions: [{ fillRule: 'nonzero', loops: [['s0', 's1', 's2', 's3']] }],
      },
      warpModifier: {
        kind: 'FREEFORM_LATTICE',
        cols: 2,
        rows: 1,
        controlPoints: [
          { x: 0, y: 0 },
          { x: 0.5, y: 0.1 },
          { x: 1, y: 0 },
          { x: 0, y: 1 },
          { x: 0.5, y: 0.9 },
          { x: 1, y: 1 },
        ],
        intensity: 1,
      },
    };

    doc.nodes[pageId]!.childIds = ['overlay_grad', 'overlay_warp'];
    doc.nodes['overlay_grad'] = gradNode;
    doc.nodes['overlay_warp'] = warpNode;

    const camera = { panX: 20, panY: 10, zoom: 2 };
    const gradHandles = getInteractiveGradientHandles(gradNode, {
      doc,
      camera,
    });
    // 3 angular + 1 freeform point + 4 mesh vertices = 8 handles
    expect(gradHandles).toHaveLength(8);
    expect(gradHandles[0]!.kind).toBe('GRADIENT_START');
    expect(gradHandles[0]!.local).toEqual({ x: 100, y: 50 });
    expect(gradHandles[0]!.world).toEqual({ x: 200, y: 100 });
    expect(gradHandles[0]!.screen).toEqual({ x: 420, y: 210 });

    const freeformHandle = gradHandles.find((h) => h.kind === 'FREEFORM_POINT');
    expect(freeformHandle?.local).toEqual({ x: 50, y: 25 });
    expect(freeformHandle?.world).toEqual({ x: 150, y: 75 });

    const warpHandles = getLatticeWarpHandles(warpNode, { doc, camera });
    expect(warpHandles).toHaveLength(6); // (2+1)*(1+1)
    expect(warpHandles[1]!.kind).toBe('WARP_POINT');
    expect(warpHandles[1]!.local).toEqual({ x: 50, y: 10 });
    expect(warpHandles[1]!.world).toEqual({ x: 100, y: 90 });
    expect(warpHandles[1]!.screen).toEqual({ x: 220, y: 190 });

    const edges = getLatticeWarpGridEdges(warpNode, { doc, camera });
    // Horizontal: 2 * 2 = 4; Vertical: 3 * 1 = 3 => 7 edges
    expect(edges).toHaveLength(7);
  });

  it('keeps src/index.ts and all browser modules free of Node/N-API/sharp leaks', async () => {
    const browserFiles = [
      'index.ts',
      'viewport.ts',
      'canvas-pass.ts',
      'visual-metrics.ts',
      'overlays.ts',
      'prewarm.ts',
      'cache-keys.ts',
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
