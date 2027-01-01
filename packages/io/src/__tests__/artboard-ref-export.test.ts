import {
  createBaseNodeFields,
  createEmptyDocument,
  type ArtboardRefNode,
  type BooleanOpNode,
  type ColorRGBA,
  type FrameNode,
  type PageNode,
  type ShapeNode,
  type TextNode,
} from '@vector/core-doc';
import { defaultFontRegistry } from '@vector/typography';
import { decodePDFRawStream, PDFDocument, PDFName, PDFNumber, PDFRawStream } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import {
  exportNodesToSvg,
  exportNodesToSvgWithReportAsync,
} from '../svg-export.js';
import {
  createFilteredDocForNodeIds,
  exportNodesToFormat,
  sceneNeedsRasterPdfFallback,
} from '../node-export.js';

const decoder = new (globalThis as unknown as {
  TextDecoder: new () => { decode(bytes: Uint8Array): string };
}).TextDecoder();

function solidPaint(
  id: string,
  color: ColorRGBA,
  boundVariableId?: string
) {
  return {
    id,
    type: 'SOLID' as const,
    visible: true,
    opacity: 1,
    blendMode: 'NORMAL' as const,
    color,
    ...(boundVariableId ? { boundVariableId } : {}),
  };
}

function readPngHeader(bytes: Uint8Array): { width: number; height: number } {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // PNG signature (8) + IHDR length (4) + "IHDR" (4) => width at 16, height at 20
  return {
    width: dv.getUint32(16, false),
    height: dv.getUint32(20, false),
  };
}

async function decodePngRgba(bytes: Uint8Array): Promise<{
  width: number;
  height: number;
  data: Uint8Array;
}> {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 8;
  let width = 0;
  let height = 0;
  let colorType = 6;
  const idatChunks: Uint8Array[] = [];

  while (pos + 8 <= bytes.length) {
    const len = dv.getUint32(pos, false);
    const type = String.fromCharCode(
      bytes[pos + 4]!,
      bytes[pos + 5]!,
      bytes[pos + 6]!,
      bytes[pos + 7]!
    );
    const chunkStart = pos + 8;
    const chunkEnd = chunkStart + len;
    if (type === 'IHDR') {
      width = dv.getUint32(chunkStart, false);
      height = dv.getUint32(chunkStart + 4, false);
      colorType = bytes[chunkStart + 9]!;
    } else if (type === 'IDAT') {
      idatChunks.push(bytes.subarray(chunkStart, chunkEnd));
    } else if (type === 'IEND') {
      break;
    }
    pos = chunkEnd + 4;
  }

  const totalLen = idatChunks.reduce((acc, c) => acc + c.length, 0);
  const compressed = new Uint8Array(totalLen);
  let off = 0;
  for (const c of idatChunks) {
    compressed.set(c, off);
    off += c.length;
  }
  const dsCtor = (
    globalThis as unknown as {
      DecompressionStream: new (format: string) => unknown;
      Response: new (body: unknown) => { arrayBuffer(): Promise<ArrayBuffer> };
      Blob: new (parts: Uint8Array[]) => {
        stream(): { pipeThrough(t: unknown): unknown };
      };
    }
  );
  const ab = await new dsCtor.Response(
    new dsCtor.Blob([compressed]).stream().pipeThrough(new dsCtor.DecompressionStream('deflate'))
  ).arrayBuffer();
  const raw = new Uint8Array(ab);
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 4;
  const stride = width * bpp;
  const out = new Uint8Array(width * height * 4);
  const prevRow = new Uint8Array(stride);
  const currRow = new Uint8Array(stride);

  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };

  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart]!;
    for (let i = 0; i < stride; i += 1) {
      const x = raw[rowStart + 1 + i]!;
      const a = i >= bpp ? currRow[i - bpp]! : 0;
      const b = prevRow[i]!;
      const c = i >= bpp ? prevRow[i - bpp]! : 0;
      let val = x;
      if (filter === 1) val = (x + a) & 0xff;
      else if (filter === 2) val = (x + b) & 0xff;
      else if (filter === 3) val = (x + Math.floor((a + b) / 2)) & 0xff;
      else if (filter === 4) val = (x + paeth(a, b, c)) & 0xff;
      currRow[i] = val;
    }
    for (let x = 0; x < width; x += 1) {
      const dst = (y * width + x) * 4;
      const src = x * bpp;
      out[dst] = currRow[src]!;
      out[dst + 1] = currRow[src + 1]!;
      out[dst + 2] = currRow[src + 2]!;
      out[dst + 3] = bpp === 4 ? currRow[src + 3]! : 255;
    }
    prevRow.set(currRow);
  }
  return { width, height, data: out };
}

function makeLinearGradientPaint(id: string, c0: ColorRGBA, c1: ColorRGBA) {
  return {
    id,
    type: 'GRADIENT_LINEAR' as const,
    visible: true,
    opacity: 1,
    blendMode: 'NORMAL' as const,
    stops: [
      { position: 0, color: c0 },
      { position: 1, color: c1 },
    ],
    handlePositions: [
      { x: 0, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ] as [
      { x: number; y: number },
      { x: number; y: number },
      { x: number; y: number },
    ],
  };
}

describe('@vector/io T3 ARTBOARD_REF Export & 16384px/64M Budget', () => {
  it('expands ARTBOARD_REF to inline <g> with isolated <defs> IDs across multiple refs to the same source', async () => {
    const doc = createEmptyDocument('Multi-Ref SVG');
    const pageId = doc.activePageId;
    const page = doc.nodes[pageId] as PageNode;

    const srcId = 'ab_src';
    const rectId = 'rect_grad';
    const shadowId = 'rect_shadow';
    const refAId = 'ref_a';
    const refBId = 'ref_b';

    const gradRect: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: rectId,
        name: 'GradientBox',
        parentId: srcId,
        transform: [1, 0, 0, 1, 10, 10],
        size: { width: 100, height: 80 },
        fills: [
          makeLinearGradientPaint(
            'g_src',
            { r: 0.9, g: 0.1, b: 0.2, a: 1 },
            { r: 0.1, g: 0.2, b: 0.9, a: 1 }
          ),
        ],
      }),
      shapeKind: 'RECTANGLE',
    };

    const shadowRect: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: shadowId,
        name: 'ShadowBox',
        parentId: srcId,
        transform: [1, 0, 0, 1, 20, 20],
        size: { width: 60, height: 40 },
        fills: [solidPaint('s_fill', { r: 1, g: 1, b: 1, a: 1 })],
        effects: [
          {
            id: 'ds_1',
            type: 'DROP_SHADOW',
            kind: 'RASTER',
            visible: true,
            radius: 4,
            offset: { x: 0, y: 2 },
            spread: 0,
            blendMode: 'NORMAL',
            color: { r: 0, g: 0, b: 0, a: 0.4 },
          },
        ],
      }),
      shapeKind: 'RECTANGLE',
    };

    const sourceAb: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: srcId,
        name: 'CardSource',
        parentId: pageId,
        childIds: [rectId, shadowId],
        transform: [1, 0, 0, 1, 0, 0],
        size: { width: 120, height: 100 },
        fills: [solidPaint('ab_bg', { r: 0.95, g: 0.96, b: 0.98, a: 1 })],
      }),
      clipContent: true,
      layoutGrids: [],
      isArtboard: true,
    };

    const refA: ArtboardRefNode = {
      ...createBaseNodeFields('ARTBOARD_REF', {
        id: refAId,
        name: 'RefA',
        parentId: pageId,
        transform: [1, 0, 0, 1, 200, 0],
        size: { width: 240, height: 200 },
        fills: [solidPaint('refa_bg', { r: 0.1, g: 0.1, b: 0.1, a: 1 })],
        strokes: [
          {
            id: 'refa_stroke',
            visible: true,
            weight: 2,
            align: 'CENTER',
            cap: 'NONE',
            join: 'MITER',
            miterLimit: 4,
            dashPattern: [],
            dashOffset: 0,
            paints: [solidPaint('refa_st_p', { r: 0, g: 0.5, b: 1, a: 1 })],
          },
        ],
      }),
      type: 'ARTBOARD_REF',
      sourceNodeId: srcId,
      scaleMode: 'CONTAIN',
      cornerRadii: [12, 12, 12, 12],
      clipContent: true,
    };

    const refB: ArtboardRefNode = {
      ...createBaseNodeFields('ARTBOARD_REF', {
        id: refBId,
        name: 'RefB',
        parentId: pageId,
        transform: [1, 0, 0, 1, 500, 0],
        size: { width: 180, height: 100 },
      }),
      type: 'ARTBOARD_REF',
      sourceNodeId: srcId,
      scaleMode: 'STRETCH',
      clipContent: true,
    };

    doc.nodes[rectId] = gradRect;
    doc.nodes[shadowId] = shadowRect;
    doc.nodes[srcId] = sourceAb;
    doc.nodes[refAId] = refA;
    doc.nodes[refBId] = refB;
    page.childIds = [srcId, refAId, refBId];

    const { svg, warnings } = await exportNodesToSvgWithReportAsync(
      doc,
      [refAId, refBId],
      { includeBackground: false }
    );

    // Every XML id="..." attribute across the ENTIRE exported SVG (defs + body) must be unique
    const allSvgIds = Array.from(svg.matchAll(/\bid="([^"]+)"/g)).map(
      (m) => m[1]!
    );
    expect(allSvgIds.length).toBeGreaterThanOrEqual(12);
    expect(new Set(allSvgIds).size).toBe(allSvgIds.length);

    // Every <defs> id must be globally unique (no duplicate IDs across RefA & RefB)
    const defsMatch = svg.match(/<defs>([\s\S]*?)<\/defs>/);
    expect(defsMatch).toBeTruthy();
    const defIds = Array.from(defsMatch![1]!.matchAll(/\bid="([^"]+)"/g)).map(
      (m) => m[1]!
    );
    expect(defIds.length).toBeGreaterThanOrEqual(6);
    expect(new Set(defIds).size).toBe(defIds.length);

    // Full-page export (source + RefA + RefB) must also have zero duplicate XML id attributes
    const fullPageSvgRes = await exportNodesToSvgWithReportAsync(doc, undefined, {
      includeBackground: false,
    });
    const fullPageIds = Array.from(
      fullPageSvgRes.svg.matchAll(/\bid="([^"]+)"/g)
    ).map((m) => m[1]!);
    expect(fullPageIds).toContain('CardSource');
    expect(fullPageIds).toContain('GradientBox');
    expect(new Set(fullPageIds).size).toBe(fullPageIds.length);

    // Both refs should reference their own namespaced linearGradient & filter defs
    const linGradIds = defIds.filter((id) => id.includes('linGrad_'));
    const filterIds = defIds.filter((id) => id.includes('filter_'));
    expect(linGradIds.length).toBe(2);
    expect(filterIds.length).toBe(2);
    expect(linGradIds[0]).not.toBe(linGradIds[1]);
    expect(filterIds[0]).not.toBe(filterIds[1]);

    // Every url(#...) reference in the SVG must resolve to a defined id
    const urlRefs = Array.from(svg.matchAll(/url\(#([^)]+)\)/g)).map(
      (m) => m[1]!
    );
    expect(urlRefs.length).toBeGreaterThan(0);
    for (const ref of urlRefs) {
      expect(defIds).toContain(ref);
    }

    // Should contain RefA rounded clip, STRETCH transform, and drop-shadow warning from sourceNodeId
    expect(svg).toContain('rx="12"');
    expect(svg).toContain('scale(1.5, 1)');
    expect(warnings.some((w) => w.includes('DROP_SHADOW'))).toBe(true);
  });

  it('propagates modeOverrides in both preResolveAsyncGeometry (BOOLEAN_OP) and renderNodeToSvg with strict precedence', async () => {
    const doc = createEmptyDocument('ModeOverrides SVG');
    const pageId = doc.activePageId;
    const page = doc.nodes[pageId] as PageNode;

    doc.variableCollections = {
      theme_col: {
        id: 'theme_col',
        name: 'Theme',
        modes: [
          { modeId: 'm_light', name: 'Light' },
          { modeId: 'm_dark', name: 'Dark' },
          { modeId: 'm_brand', name: 'Brand' },
        ],
        defaultModeId: 'm_light',
      },
    };

    doc.variables = {
      v_fill: {
        id: 'v_fill',
        name: 'Surface',
        collectionId: 'theme_col',
        resolvedType: 'COLOR',
        scopes: ['ALL'],
        valuesByMode: {
          m_light: { r: 0.9, g: 0.9, b: 0.9, a: 1 },
          m_dark: { r: 0.1, g: 0.1, b: 0.2, a: 1 },
          m_brand: { r: 0.2, g: 0.7, b: 0.3, a: 1 },
        },
      },
      v_op_width: {
        id: 'v_op_width',
        name: 'OpWidth',
        collectionId: 'theme_col',
        resolvedType: 'FLOAT',
        scopes: ['ALL'],
        valuesByMode: {
          m_light: 40,
          m_dark: 120,
          m_brand: 80,
        },
      },
      v_label: {
        id: 'v_label',
        name: 'Label',
        collectionId: 'theme_col',
        resolvedType: 'STRING',
        scopes: ['ALL'],
        valuesByMode: {
          m_light: 'LIGHT',
          m_dark: 'DARK',
          m_brand: 'BRAND',
        },
      },
      v_radius: {
        id: 'v_radius',
        name: 'Corner',
        collectionId: 'theme_col',
        resolvedType: 'FLOAT',
        scopes: ['ALL'],
        valuesByMode: {
          m_light: 2,
          m_dark: 16,
          m_brand: 8,
        },
      },
    };

    const srcId = 'src_var_ab';
    const cardId = 'card_shape';
    const textId = 'card_text';
    const boolId = 'bool_shape';
    const opAId = 'bool_op_a';
    const opBId = 'bool_op_b';

    const cardShape: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: cardId,
        name: 'Card',
        parentId: srcId,
        size: { width: 160, height: 100 },
        fills: [
          solidPaint('cf', { r: 0.9, g: 0.9, b: 0.9, a: 1 }, 'v_fill'),
        ],
        boundVariables: {
          cornerRadius: { type: 'VARIABLE_ALIAS', variableId: 'v_radius' },
        },
      }),
      shapeKind: 'RECTANGLE',
      cornerRadii: [2, 2, 2, 2],
    };

    const textNode: TextNode = {
      ...createBaseNodeFields('TEXT', {
        id: textId,
        name: 'ModeLabel',
        parentId: srcId,
        transform: [1, 0, 0, 1, 10, 20],
        size: { width: 140, height: 30 },
        fills: [solidPaint('tf', { r: 0, g: 0, b: 0, a: 1 })],
        boundVariables: {
          rawText: { type: 'VARIABLE_ALIAS', variableId: 'v_label' },
        },
      }),
      rawText: 'LIGHT',
      runs: [
        {
          start: 0,
          end: 5,
          fontFamily: 'Inter',
          fontSize: 16,
          fontWeight: 400,
          fontStyle: 'normal',
          lineHeight: { unit: 'AUTO', value: 0 },
          letterSpacing: { unit: 'PIXELS', value: 0 },
        },
      ],
      boxMode: 'AREA_FIXED',
      writingMode: 'HORIZONTAL_TB',
      verticalAlign: 'TOP',
      textAlign: 'LEFT',
    };

    const opA: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: opAId,
        name: 'OpA',
        parentId: boolId,
        transform: [1, 0, 0, 1, 0, 0],
        size: { width: 40, height: 40 },
        fills: [solidPaint('opa_f', { r: 0.5, g: 0.5, b: 0.5, a: 1 })],
        boundVariables: {
          width: { type: 'VARIABLE_ALIAS', variableId: 'v_op_width' },
        },
      }),
      shapeKind: 'RECTANGLE',
    };

    const opB: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: opBId,
        name: 'OpB',
        parentId: boolId,
        transform: [1, 0, 0, 1, 20, 10],
        size: { width: 60, height: 40 },
        fills: [solidPaint('opb_f', { r: 0.5, g: 0.5, b: 0.5, a: 1 })],
      }),
      shapeKind: 'RECTANGLE',
    };

    const boolNode: BooleanOpNode = {
      ...createBaseNodeFields('BOOLEAN_OP', {
        id: boolId,
        name: 'BoolUnion',
        parentId: srcId,
        childIds: [opAId, opBId],
        transform: [1, 0, 0, 1, 10, 50],
        size: { width: 140, height: 50 },
        fills: [
          solidPaint('bf', { r: 0.9, g: 0.9, b: 0.9, a: 1 }, 'v_fill'),
        ],
      }),
      booleanOperation: 'UNION',
    };

    // Source artboard has Light mode, Ref is nested inside a Dark container frame,
    // and Ref itself overrides to Brand (tests source < refAncestors < refNode.modeOverrides),
    // while a sibling ref inherits Dark from the container frame!
    const sourceAb: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: srcId,
        name: 'SourceVarAb',
        parentId: pageId,
        childIds: [cardId, textId, boolId],
        size: { width: 160, height: 110 },
      }),
      clipContent: true,
      layoutGrids: [],
      isArtboard: true,
      modeOverrides: { theme_col: 'm_light' },
    };

    const darkContainerId = 'dark_container';
    const refInheritDarkId = 'ref_inherit_dark';
    const refOverrideBrandId = 'ref_override_brand';

    const refInheritDark: ArtboardRefNode = {
      ...createBaseNodeFields('ARTBOARD_REF', {
        id: refInheritDarkId,
        name: 'RefDark',
        parentId: darkContainerId,
        transform: [1, 0, 0, 1, 0, 0],
        size: { width: 160, height: 110 },
      }),
      type: 'ARTBOARD_REF',
      sourceNodeId: srcId,
      scaleMode: 'CONTAIN',
      clipContent: true,
    };

    const refOverrideBrand: ArtboardRefNode = {
      ...createBaseNodeFields('ARTBOARD_REF', {
        id: refOverrideBrandId,
        name: 'RefBrand',
        parentId: darkContainerId,
        transform: [1, 0, 0, 1, 200, 0],
        size: { width: 160, height: 110 },
      }),
      type: 'ARTBOARD_REF',
      sourceNodeId: srcId,
      scaleMode: 'CONTAIN',
      clipContent: true,
      modeOverrides: { theme_col: 'm_brand' },
    };

    const darkContainer: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: darkContainerId,
        name: 'DarkWrapper',
        parentId: pageId,
        childIds: [refInheritDarkId, refOverrideBrandId],
        transform: [1, 0, 0, 1, 300, 0],
        size: { width: 400, height: 140 },
      }),
      clipContent: false,
      layoutGrids: [],
      isArtboard: false,
      modeOverrides: { theme_col: 'm_dark' },
    };

    doc.nodes[cardId] = cardShape;
    doc.nodes[textId] = textNode;
    doc.nodes[opAId] = opA;
    doc.nodes[opBId] = opB;
    doc.nodes[boolId] = boolNode;
    doc.nodes[srcId] = sourceAb;
    doc.nodes[refInheritDarkId] = refInheritDark;
    doc.nodes[refOverrideBrandId] = refOverrideBrand;
    doc.nodes[darkContainerId] = darkContainer;
    page.childIds = [srcId, darkContainerId];

    const { svg } = await exportNodesToSvgWithReportAsync(doc, [darkContainerId]);

    // RefDark inherits m_dark from DarkWrapper (fill #1a1a33, radius 16, text DARK, bool width 120)
    expect(svg).toContain('#1a1a33');
    expect(svg).toContain('rx="16"');
    expect(svg).toContain('>DARK<');
    expect(svg).toContain('120');

    // RefBrand overrides to m_brand (fill #33b34d, radius 8, text BRAND, bool width 80)
    expect(svg).toContain('#33b34d');
    expect(svg).toContain('rx="8"');
    expect(svg).toContain('>BRAND<');
    expect(svg).toContain('80');
  });

  it('guards against cycles, missing sources, and depth >= 4 in SVG export without throwing', async () => {
    const doc = createEmptyDocument('SVG Cycle & Depth Guard');
    const pageId = doc.activePageId;
    const page = doc.nodes[pageId] as PageNode;

    // Mutual cycle A <-> B
    const cycA: ArtboardRefNode = {
      ...createBaseNodeFields('ARTBOARD_REF', {
        id: 'cyc_a',
        name: 'CycleA',
        parentId: pageId,
        size: { width: 100, height: 100 },
      }),
      type: 'ARTBOARD_REF',
      sourceNodeId: 'cyc_b',
      scaleMode: 'CONTAIN',
      clipContent: true,
    };
    const cycB: ArtboardRefNode = {
      ...createBaseNodeFields('ARTBOARD_REF', {
        id: 'cyc_b',
        name: 'CycleB',
        parentId: pageId,
        transform: [1, 0, 0, 1, 120, 0],
        size: { width: 100, height: 100 },
      }),
      type: 'ARTBOARD_REF',
      sourceNodeId: 'cyc_a',
      scaleMode: 'CONTAIN',
      clipContent: true,
    };

    // Missing source ref
    const missingRef: ArtboardRefNode = {
      ...createBaseNodeFields('ARTBOARD_REF', {
        id: 'ref_missing',
        name: 'MissingRef',
        parentId: pageId,
        transform: [1, 0, 0, 1, 240, 0],
        size: { width: 100, height: 100 },
      }),
      type: 'ARTBOARD_REF',
      sourceNodeId: 'does_not_exist',
      scaleMode: 'CONTAIN',
      clipContent: true,
    };

    // Chain of depth 5: d0 -> d1 -> d2 -> d3 -> d4 -> leaf_box
    const leafBox: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'leaf_box',
        name: 'DeepLeaf',
        parentId: pageId,
        size: { width: 50, height: 50 },
        fills: [solidPaint('lf', { r: 0, g: 0.8, b: 0, a: 1 })],
      }),
      shapeKind: 'RECTANGLE',
    };
    const chainIds = ['d0', 'd1', 'd2', 'd3', 'd4'];
    for (let i = 0; i < chainIds.length; i += 1) {
      const target = i === chainIds.length - 1 ? 'leaf_box' : chainIds[i + 1]!;
      doc.nodes[chainIds[i]!] = {
        ...createBaseNodeFields('ARTBOARD_REF', {
          id: chainIds[i]!,
          name: `Depth${i}`,
          parentId: pageId,
          size: { width: 100, height: 100 },
        }),
        type: 'ARTBOARD_REF',
        sourceNodeId: target,
        scaleMode: 'CONTAIN',
        clipContent: true,
      };
    }

    doc.nodes['cyc_a'] = cycA;
    doc.nodes['cyc_b'] = cycB;
    doc.nodes['ref_missing'] = missingRef;
    doc.nodes['leaf_box'] = leafBox;
    page.childIds = ['cyc_a', 'cyc_b', 'ref_missing', 'd0'];

    const syncSvg = exportNodesToSvg(doc, ['cyc_a', 'ref_missing', 'd0']);
    expect(syncSvg).toContain('data-artboard-ref-error="cycle"');
    expect(syncSvg).toContain('data-artboard-ref-error="missing"');
    expect(syncSvg).not.toContain('id="DeepLeaf"');

    const asyncRes = await exportNodesToSvgWithReportAsync(doc, [
      'cyc_a',
      'ref_missing',
      'd0',
    ]);
    expect(asyncRes.svg).toContain('data-artboard-ref-error="cycle"');
    expect(asyncRes.svg).toContain('data-artboard-ref-error="missing"');
    expect(asyncRes.svg).not.toContain('id="DeepLeaf"');
  });

  it('createFilteredDocForNodeIds includes sourceNodeId subtree without adding source to page.childIds', async () => {
    const doc = createEmptyDocument('Filtered Doc Test');
    const page1Id = doc.activePageId;
    const page1 = doc.nodes[page1Id] as PageNode;

    const helperPageId = 'page_helper';
    const helperPage: PageNode = {
      ...createBaseNodeFields('PAGE', {
        id: helperPageId,
        name: '引用源画板',
        parentId: doc.id,
        childIds: ['src_ab'],
      }),
      type: 'PAGE',
      background: { r: 1, g: 1, b: 1, a: 1 },
      guides: [],
      layoutGridVisible: false,
    };

    const innerRect: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'src_inner',
        name: 'SrcInner',
        parentId: 'src_ab',
        transform: [1, 0, 0, 1, 10, 10],
        size: { width: 80, height: 80 },
        fills: [solidPaint('f1', { r: 0.9, g: 0.2, b: 0.2, a: 1 })],
      }),
      shapeKind: 'RECTANGLE',
    };

    const srcAb: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: 'src_ab',
        name: 'ExternalSource',
        parentId: helperPageId,
        childIds: ['src_inner'],
        size: { width: 100, height: 100 },
        fills: [solidPaint('f_bg', { r: 0.95, g: 0.95, b: 0.95, a: 1 })],
      }),
      clipContent: true,
      layoutGrids: [],
      isArtboard: true,
    };

    const refNode: ArtboardRefNode = {
      ...createBaseNodeFields('ARTBOARD_REF', {
        id: 'ref_main',
        name: 'RefMain',
        parentId: 'stitched_ab',
        transform: [1, 0, 0, 1, 10, 10],
        size: { width: 100, height: 100 },
      }),
      type: 'ARTBOARD_REF',
      sourceNodeId: 'src_ab',
      scaleMode: 'CONTAIN',
      clipContent: true,
    };

    const stitchedAb: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: 'stitched_ab',
        name: 'StitchedBoard',
        parentId: page1Id,
        childIds: ['ref_main'],
        transform: [1, 0, 0, 1, 50, 50],
        size: { width: 120, height: 120 },
      }),
      clipContent: true,
      layoutGrids: [],
      isArtboard: true,
    };

    const otherRect: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'other_rect',
        name: 'OtherRect',
        parentId: page1Id,
        transform: [1, 0, 0, 1, 200, 50],
        size: { width: 40, height: 40 },
        fills: [solidPaint('f2', { r: 0.2, g: 0.2, b: 0.9, a: 1 })],
      }),
      shapeKind: 'RECTANGLE',
    };

    doc.nodes[helperPageId] = helperPage;
    doc.nodes['src_inner'] = innerRect;
    doc.nodes['src_ab'] = srcAb;
    doc.nodes['ref_main'] = refNode;
    doc.nodes['stitched_ab'] = stitchedAb;
    doc.nodes['other_rect'] = otherRect;
    page1.childIds = ['stitched_ab', 'other_rect'];

    const filtered = createFilteredDocForNodeIds(doc, page1Id, ['stitched_ab']);
    expect((filtered.nodes[page1Id] as PageNode).childIds).toEqual(['stitched_ab']);
    expect(filtered.nodes['ref_main']).toBeDefined();
    expect(filtered.nodes['src_ab']).toBeDefined();
    expect(filtered.nodes['src_inner']).toBeDefined();
    expect(filtered.nodes[helperPageId]).toBeDefined();
    expect(filtered.nodes['other_rect']).toBeUndefined();

    // Multi-node PNG export selecting stitched_ab + other_rect renders red pixels from src_inner
    const pngRes = await exportNodesToFormat(doc, {
      format: 'PNG',
      pageId: page1Id,
      nodeIds: ['stitched_ab', 'other_rect'],
      scale: 1,
    });
    const decoded = await decodePngRgba(pngRes.bytes);
    expect(decoded.width).toBeGreaterThanOrEqual(190);
    // Sample inside stitched_ab -> ref_main -> src_inner (around x=40, y=40)
    const pxIdx = (40 * decoded.width + 40) * 4;
    expect(decoded.data[pxIdx]!).toBeGreaterThan(200);
    expect(decoded.data[pxIdx + 1]!).toBeLessThan(80);
  });

  it('sceneNeedsRasterPdfFallback returns true for ARTBOARD_REF and PDF export embeds non-blank raster image', async () => {
    const doc = createEmptyDocument('PDF Raster Fallback');
    const pageId = doc.activePageId;
    const page = doc.nodes[pageId] as PageNode;

    const srcShape: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'src_shape',
        name: 'RedSquare',
        parentId: 'src_ab',
        transform: [1, 0, 0, 1, 10, 10],
        size: { width: 80, height: 80 },
        fills: [solidPaint('sf', { r: 0.9, g: 0.1, b: 0.1, a: 1 })],
      }),
      shapeKind: 'RECTANGLE',
    };

    const srcAb: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: 'src_ab',
        name: 'SourceAb',
        parentId: pageId,
        childIds: ['src_shape'],
        size: { width: 100, height: 100 },
        fills: [solidPaint('sab', { r: 1, g: 1, b: 1, a: 1 })],
      }),
      clipContent: false,
      layoutGrids: [],
      isArtboard: true,
    };

    const refNode: ArtboardRefNode = {
      ...createBaseNodeFields('ARTBOARD_REF', {
        id: 'ref_pdf',
        name: 'RefPdf',
        parentId: pageId,
        transform: [1, 0, 0, 1, 140, 0],
        size: { width: 100, height: 100 },
      }),
      type: 'ARTBOARD_REF',
      sourceNodeId: 'src_ab',
      scaleMode: 'CONTAIN',
      clipContent: false,
    };

    doc.nodes['src_shape'] = srcShape;
    doc.nodes['src_ab'] = srcAb;
    doc.nodes['ref_pdf'] = refNode;
    page.childIds = ['src_ab', 'ref_pdf'];

    expect(
      sceneNeedsRasterPdfFallback(doc, ['ref_pdf'], defaultFontRegistry)
    ).toBe(true);

    const pdfRes = await exportNodesToFormat(doc, {
      format: 'PDF',
      pageId,
      nodeIds: ['ref_pdf'],
      includeBackground: true,
    });
    expect(pdfRes.warnings.join(' ')).toContain('raster');

    const pdf = await PDFDocument.load(pdfRes.bytes);
    const images = pdf.context.enumerateIndirectObjects().flatMap(([, obj]) =>
      obj instanceof PDFRawStream &&
      obj.dict.get(PDFName.of('Subtype')) === PDFName.of('Image')
        ? [obj]
        : []
    );
    expect(images.length).toBeGreaterThan(0);
    const pixels = decodePDFRawStream(images[0]!).decode();
    expect(pixels.some((v) => v !== pixels[0])).toBe(true);
  });

  it('supports tall exports up to 16384px in PNG and PDF raster fallback and enforces 64_000_000 pixel budget', async () => {
    const doc = createEmptyDocument('Tall Export Budget');
    const pageId = doc.activePageId;
    const page = doc.nodes[pageId] as PageNode;

    // 1) Tall 1200 x 14000 artboard (16,800,000 px <= 64_000_000, height <= 16384)
    const tallBar: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'tall_bar',
        name: 'TallBar',
        parentId: 'tall_ab',
        transform: [1, 0, 0, 1, 100, 13000],
        size: { width: 1000, height: 800 },
        fills: [solidPaint('tb', { r: 0.1, g: 0.4, b: 0.9, a: 1 })],
      }),
      shapeKind: 'RECTANGLE',
    };

    const tallAb: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: 'tall_ab',
        name: 'TallBoard',
        parentId: pageId,
        childIds: ['tall_bar'],
        size: { width: 1200, height: 14000 },
        fills: [solidPaint('tab', { r: 1, g: 1, b: 1, a: 1 })],
      }),
      clipContent: true,
      layoutGrids: [],
      isArtboard: true,
    };

    // 2) Oversized 10000 x 10000 artboard -> clamped to 8000 x 8000 (64,000,000 px)
    const bigAb: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: 'big_ab',
        name: 'BigBoard',
        parentId: pageId,
        transform: [1, 0, 0, 1, 2000, 0],
        size: { width: 10000, height: 10000 },
        fills: [solidPaint('bab', { r: 0.95, g: 0.95, b: 0.95, a: 1 })],
      }),
      clipContent: true,
      layoutGrids: [],
      isArtboard: true,
    };

    // 3) Tall PDF fallback with ARTBOARD_REF inside 1200 x 14000
    const refInTall: ArtboardRefNode = {
      ...createBaseNodeFields('ARTBOARD_REF', {
        id: 'ref_in_tall',
        name: 'RefInTall',
        parentId: 'tall_ref_ab',
        transform: [1, 0, 0, 1, 100, 100],
        size: { width: 1000, height: 1000 },
      }),
      type: 'ARTBOARD_REF',
      sourceNodeId: 'tall_bar',
      scaleMode: 'CONTAIN',
      clipContent: true,
    };
    const tallRefAb: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: 'tall_ref_ab',
        name: 'TallRefBoard',
        parentId: pageId,
        childIds: ['ref_in_tall'],
        transform: [1, 0, 0, 1, 14000, 0],
        size: { width: 1200, height: 14000 },
        fills: [solidPaint('trab', { r: 1, g: 1, b: 1, a: 1 })],
      }),
      clipContent: true,
      layoutGrids: [],
      isArtboard: true,
    };

    doc.nodes['tall_bar'] = tallBar;
    doc.nodes['tall_ab'] = tallAb;
    doc.nodes['big_ab'] = bigAb;
    doc.nodes['ref_in_tall'] = refInTall;
    doc.nodes['tall_ref_ab'] = tallRefAb;
    page.childIds = ['tall_ab', 'big_ab', 'tall_ref_ab'];

    const tallPng = await exportNodesToFormat(doc, {
      format: 'PNG',
      pageId,
      nodeIds: ['tall_ab'],
      scale: 1,
    });
    const tallMeta = readPngHeader(tallPng.bytes);
    expect(tallMeta.width).toBe(1200);
    expect(tallMeta.height).toBe(14000);

    const bigPng = await exportNodesToFormat(doc, {
      format: 'PNG',
      pageId,
      nodeIds: ['big_ab'],
      scale: 1,
    });
    const bigMeta = readPngHeader(bigPng.bytes);
    expect(bigMeta.width).toBe(8000);
    expect(bigMeta.height).toBe(8000);
    expect(bigMeta.width * bigMeta.height).toBeLessThanOrEqual(64_000_000);

    const tallPdf = await exportNodesToFormat(doc, {
      format: 'PDF',
      pageId,
      nodeIds: ['tall_ref_ab'],
      scale: 2,
      dpi: 144,
      includeBackground: true,
    });
    const pdf = await PDFDocument.load(tallPdf.bytes);
    const images = pdf.context.enumerateIndirectObjects().flatMap(([, obj]) =>
      obj instanceof PDFRawStream &&
      obj.dict.get(PDFName.of('Subtype')) === PDFName.of('Image')
        ? [obj]
        : []
    );
    expect(images.length).toBeGreaterThan(0);
    const imgW = images[0]!.dict.lookup(PDFName.of('Width'), PDFNumber).asNumber();
    const imgH = images[0]!.dict.lookup(PDFName.of('Height'), PDFNumber).asNumber();
    // Previously clamped to 6144; now reaches up to 16384 preserving 1200:14000 aspect ratio
    expect(imgH).toBeGreaterThan(8192);
    expect(imgH).toBeLessThanOrEqual(16384);
    expect(imgW * imgH).toBeLessThanOrEqual(64_000_000);
  });
});
