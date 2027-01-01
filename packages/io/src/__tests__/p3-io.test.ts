import { describe, expect, it } from 'vitest';
import {
  createBaseNodeFields,
  createEmptyDocument,
  createNodeId,
  DocumentStore,
  type ComponentNode,
  type FrameNode,
  type InstanceNode,
  type ShapeNode,
  type TextNode,
  type VectorPathNode,
} from '@vector/core-doc';
import { svgPathToVectorNetwork } from '@vector/geometry';
import {
  exportNodesToHtml,
  exportToFigmaBridgeBundle,
  FIGMA_BRIDGE_FORMAT,
  importFromFigmaBridgeBundle,
  importPdfVectorPrototype,
  insertFigmaBridgeIntoStore,
} from '../index.js';
import { exportNodesToFormat } from '../node-export.js';

async function loadNodeFsPath() {
  const fsMod = (await import(/* @vite-ignore */ 'node:' + 'fs')) as {
    readFileSync(p: string, enc: string): string;
  };
  const pathMod = (await import(/* @vite-ignore */ 'node:' + 'path')) as {
    dirname(p: string): string;
    resolve(...parts: string[]): string;
    join(...parts: string[]): string;
  };
  const urlMod = (await import(/* @vite-ignore */ 'node:' + 'url')) as {
    fileURLToPath(u: string): string;
  };
  return { fsMod, pathMod, urlMod };
}

function decodeUtf8(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const b0 = bytes[i]!;
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && i + 1 < bytes.length) {
      const b1 = bytes[++i]!;
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0 && i + 2 < bytes.length) {
      const b1 = bytes[++i]!;
      const b2 = bytes[++i]!;
      out += String.fromCharCode(
        ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f)
      );
    } else if ((b0 & 0xf8) === 0xf0 && i + 3 < bytes.length) {
      const b1 = bytes[++i]!;
      const b2 = bytes[++i]!;
      const b3 = bytes[++i]!;
      const cp =
        ((b0 & 0x07) << 18) |
        ((b1 & 0x3f) << 12) |
        ((b2 & 0x3f) << 6) |
        (b3 & 0x3f);
      out += String.fromCodePoint(cp);
    }
  }
  return out;
}

function createBridgeSampleDoc() {
  const doc = createEmptyDocument('P3 Sample Project');
  const store = new DocumentStore(doc);
  const pageId = doc.activePageId;

  const artboard: FrameNode = {
    ...createBaseNodeFields('FRAME', {
      id: 'art_main',
      name: 'LandingCard',
      parentId: pageId,
      size: { width: 480, height: 320 },
      fills: [
        {
          id: 'bg_fill',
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

  const stackFrame: FrameNode = {
    ...createBaseNodeFields('FRAME', {
      id: 'al_stack',
      name: 'HeaderRow',
      parentId: 'art_main',
      transform: [1, 0, 0, 1, 24, 24],
      size: { width: 432, height: 64 },
      constraints: { horizontal: 'BOTH', vertical: 'TOP' },
      layoutSizingHorizontal: 'FILL',
      layoutSizingVertical: 'HUG',
      fills: [
        {
          id: 'hdr_fill',
          type: 'SOLID',
          visible: true,
          opacity: 1,
          blendMode: 'NORMAL',
          color: { r: 0.95, g: 0.97, b: 1, a: 1 },
        },
      ],
      effects: [
        {
          id: 'hdr_shadow',
          type: 'DROP_SHADOW',
          kind: 'RASTER',
          visible: true,
          color: { r: 0, g: 0, b: 0, a: 0.2 },
          offset: { x: 0, y: 4 },
          radius: 10,
          spread: 0,
          blendMode: 'NORMAL',
          rasterDpi: 144,
        },
      ],
    }),
    clipContent: false,
    layoutGrids: [],
    isArtboard: false,
    autoLayout: {
      mode: 'HORIZONTAL',
      primaryAxisSizingMode: 'FIXED',
      counterAxisSizingMode: 'AUTO',
      primaryAxisAlignItems: 'SPACE_BETWEEN',
      counterAxisAlignItems: 'CENTER',
      paddingTop: 12,
      paddingRight: 16,
      paddingBottom: 12,
      paddingLeft: 16,
      itemSpacing: 12,
      counterAxisSpacing: 8,
      strokesIncludedInLayout: false,
    },
  };

  const badgeComp: ComponentNode = {
    ...createBaseNodeFields('COMPONENT', {
      id: 'comp_badge',
      name: 'StatusBadge',
      parentId: 'al_stack',
      size: { width: 80, height: 28 },
      fills: [
        {
          id: 'badge_fill',
          type: 'SOLID',
          visible: true,
          opacity: 1,
          blendMode: 'NORMAL',
          color: { r: 0.23, g: 0.51, b: 0.96, a: 1 },
        },
      ],
    }),
    componentKey: 'status-badge',
    description: 'Status pill',
    propertyDefs: {},
    clipContent: false,
  };

  const badgeRect: ShapeNode = {
    ...createBaseNodeFields('SHAPE', {
      id: 'badge_bg',
      name: 'BadgeBg',
      parentId: 'comp_badge',
      size: { width: 80, height: 28 },
      fills: [
        {
          id: 'badge_rect_fill',
          type: 'SOLID',
          visible: true,
          opacity: 1,
          blendMode: 'NORMAL',
          color: { r: 0.23, g: 0.51, b: 0.96, a: 1 },
        },
      ],
    }),
    shapeKind: 'RECTANGLE',
    cornerRadii: [14, 14, 14, 14],
  };

  const titleText: TextNode = {
    ...createBaseNodeFields('TEXT', {
      id: 'hdr_title',
      name: 'HeaderTitle',
      parentId: 'al_stack',
      transform: [1, 0, 0, 1, 16, 18],
      size: { width: 160, height: 24 },
      fills: [
        {
          id: 'txt_fill',
          type: 'SOLID',
          visible: true,
          opacity: 1,
          blendMode: 'NORMAL',
          color: { r: 0.06, g: 0.09, b: 0.16, a: 1 },
        },
      ],
    }),
    rawText: 'Vector Studio',
    runs: [
      {
        start: 0,
        end: 13,
        fontFamily: 'Inter',
        fontWeight: 600,
        fontStyle: 'normal',
        fontSize: 18,
        lineHeight: { unit: 'AUTO', value: 0 },
        letterSpacing: { unit: 'PIXELS', value: 0 },
      },
    ],
    boxMode: 'POINT',
    writingMode: 'HORIZONTAL_TB',
    verticalAlign: 'TOP',
    textAlign: 'LEFT',
  };

  const badgeInst: InstanceNode = {
    ...createBaseNodeFields('INSTANCE', {
      id: 'inst_badge',
      name: 'StatusBadgeInstance',
      parentId: 'art_main',
      transform: [1, 0, 0, 1, 24, 112],
      size: { width: 80, height: 28 },
    }),
    componentId: 'comp_badge',
    overrides: {},
  };

  const instRect: ShapeNode = {
    ...createBaseNodeFields('SHAPE', {
      id: 'inst_bg',
      name: 'InstBg',
      parentId: 'inst_badge',
      size: { width: 80, height: 28 },
      fills: [
        {
          id: 'inst_rect_fill',
          type: 'SOLID',
          visible: true,
          opacity: 1,
          blendMode: 'NORMAL',
          color: { r: 0.06, g: 0.72, b: 0.5, a: 1 },
        },
      ],
    }),
    shapeKind: 'RECTANGLE',
    cornerRadii: [14, 14, 14, 14],
  };

  store.dispatch({
    txId: 'setup_p3_doc',
    actor: 'system',
    label: 'Setup P3 sample document',
    ops: [
      {
        op: 'set_variable_collection',
        collection: {
          id: 'col_brand',
          name: 'Brand',
          modes: [{ modeId: 'm_default', name: 'Default' }],
          defaultModeId: 'm_default',
        },
      },
      {
        op: 'set_variable',
        variable: {
          id: 'var_primary',
          collectionId: 'col_brand',
          name: 'color/brand/primary',
          resolvedType: 'COLOR',
          scopes: ['FILL'],
          valuesByMode: {
            m_default: { r: 0.231, g: 0.51, b: 0.965, a: 1 },
          },
        },
      },
      {
        op: 'set_variable',
        variable: {
          id: 'var_space',
          collectionId: 'col_brand',
          name: 'spacing/card',
          resolvedType: 'FLOAT',
          scopes: ['GAP'],
          valuesByMode: { m_default: 16 },
        },
      },
      { op: 'create_node', parentId: pageId, node: artboard },
      { op: 'create_node', parentId: 'art_main', node: stackFrame },
      { op: 'create_node', parentId: 'al_stack', node: badgeComp },
      { op: 'create_node', parentId: 'comp_badge', node: badgeRect },
      { op: 'create_node', parentId: 'al_stack', node: titleText },
      { op: 'create_node', parentId: 'art_main', node: badgeInst },
      { op: 'create_node', parentId: 'inst_badge', node: instRect },
    ],
  });

  return store.getState();
}

describe('@vector/io P3 exports, Figma bridge, and PDF import', () => {
  it('browser-safe entrypoints in P3 modules contain zero Node-only imports', async () => {
    const { fsMod, pathMod, urlMod } = await loadNodeFsPath();
    const metaUrl = (import.meta as unknown as { url: string }).url;
    const srcDir = pathMod.resolve(pathMod.dirname(urlMod.fileURLToPath(metaUrl)), '..');
    for (const file of ['index.ts', 'html-export.ts', 'figma-bridge.ts', 'pdf-import.ts']) {
      const content = fsMod.readFileSync(pathMod.join(srcDir, file), 'utf8');
      expect(content).not.toMatch(/from\s+['"]node:/);
      expect(content).not.toMatch(/from\s+['"]@vector\/renderer\/headless['"]/);
      expect(content).not.toMatch(/from\s+['"]@napi-rs\/canvas['"]/);
      expect(content).not.toMatch(/from\s+['"]sharp['"]/);
    }
  });

  it('exports clean semantic HTML5 document embedding SVG and CSS design variable tokens', async () => {
    const doc = createBridgeSampleDoc();

    const html = exportNodesToHtml(doc, undefined, {
      title: 'Design System Preview',
      includeCssVars: true,
    });
    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('<title>Design System Preview</title>');
    expect(html).toContain('<style id="vector-design-tokens">');
    expect(html).toContain('--color-brand-primary:');
    expect(html).toContain('--spacing-card: 16px;');
    expect(html).toContain('<svg');
    expect(html).toContain('Vector Studio');
    expect(html).toContain('</html>');

    const htmlNoVars = exportNodesToHtml(doc, undefined, {
      includeCssVars: false,
    });
    expect(htmlNoVars).not.toContain('id="vector-design-tokens"');
    expect(htmlNoVars).toContain('<svg');

    const nodeHtml = await exportNodesToFormat(doc, { format: 'HTML' });
    expect(nodeHtml.mimeType).toBe('text/html');
    const decoded = decodeUtf8(nodeHtml.bytes);
    expect(decoded).toContain('<!DOCTYPE html>');
    expect(decoded).toContain('--spacing-card: 16px;');
  });

  it('roundtrips VectorFigmaBridgeBundle preserving Auto Layout, Constraints, Components, and Variables', async () => {
    const doc = createBridgeSampleDoc();
    const bundle = exportToFigmaBridgeBundle(doc);

    expect(bundle.format).toBe(FIGMA_BRIDGE_FORMAT);
    expect(bundle.svg).toContain('<svg');
    expect(bundle.autoLayouts['al_stack']).toBeDefined();
    expect(bundle.autoLayouts['al_stack']?.autoLayout.mode).toBe('HORIZONTAL');
    expect(bundle.autoLayouts['al_stack']?.autoLayout.itemSpacing).toBe(12);
    expect(bundle.variables.collections.length).toBe(1);
    expect(bundle.variables.items.length).toBe(2);
    expect(
      bundle.compatibilityNotes.some((n) => n.includes('.fig'))
    ).toBe(true);
    expect(
      bundle.compatibilityNotes.some((n) => n.includes('rasterDpi'))
    ).toBe(true);

    // Import back via JSON serialization
    const imported = importFromFigmaBridgeBundle(JSON.stringify(bundle));
    expect(imported.variableCollections.length).toBe(1);
    expect(imported.variables.length).toBe(2);

    const restoredHeader = imported.nodes.find(
      (n): n is FrameNode => n.name === 'HeaderRow'
    )!;
    expect(restoredHeader).toBeDefined();
    expect(restoredHeader.type).toBe('FRAME');
    expect(restoredHeader.autoLayout?.mode).toBe('HORIZONTAL');
    expect(restoredHeader.autoLayout?.paddingLeft).toBe(16);
    expect(restoredHeader.autoLayout?.itemSpacing).toBe(12);
    expect(restoredHeader.constraints).toEqual({
      horizontal: 'BOTH',
      vertical: 'TOP',
    });
    expect(restoredHeader.layoutSizingHorizontal).toBe('FILL');
    expect(restoredHeader.layoutSizingVertical).toBe('HUG');

    const restoredComp = imported.nodes.find(
      (n): n is ComponentNode => n.name === 'StatusBadge'
    )!;
    expect(restoredComp).toBeDefined();
    expect(restoredComp.type).toBe('COMPONENT');
    expect(restoredComp.componentKey).toBe('status-badge');

    const restoredInst = imported.nodes.find(
      (n): n is InstanceNode => n.name === 'StatusBadgeInstance'
    )!;
    expect(restoredInst).toBeDefined();
    expect(restoredInst.type).toBe('INSTANCE');
    expect(restoredInst.componentId).toBe(restoredComp.id);

    // Insert into a fresh DocumentStore cleanly
    const dstStore = new DocumentStore(createEmptyDocument('Figma Import Target'));
    const { txResult } = insertFigmaBridgeIntoStore(
      dstStore,
      dstStore.getState().activePageId,
      bundle
    );
    expect(txResult.ok).toBe(true);
    expect(Object.keys(dstStore.getState().variables).length).toBe(2);

    // Also test node-export FIGMA_BRIDGE format
    const exportedFormat = await exportNodesToFormat(doc, {
      format: 'FIGMA_BRIDGE',
    });
    expect(exportedFormat.mimeType).toBe('application/json');
    const parsedBundle = JSON.parse(decodeUtf8(exportedFormat.bytes));
    expect(parsedBundle.format).toBe(FIGMA_BRIDGE_FORMAT);
  });

  it('ships complete companion Figma Plugin manifest, code.ts, ui.html, and README.md', async () => {
    const { fsMod, pathMod, urlMod } = await loadNodeFsPath();
    const metaUrl = (import.meta as unknown as { url: string }).url;
    const pluginDir = pathMod.resolve(
      pathMod.dirname(urlMod.fileURLToPath(metaUrl)),
      '../../figma-plugin'
    );

    const manifestRaw = fsMod.readFileSync(
      pathMod.join(pluginDir, 'manifest.json'),
      'utf8'
    );
    const manifest = JSON.parse(manifestRaw) as {
      name: string;
      api: string;
      main: string;
      ui: string;
    };
    expect(manifest.name).toBe('Vector Studio Bridge');
    expect(manifest.api).toBe('1.0.0');
    expect(manifest.main).toBe('code.js');
    expect(manifest.ui).toBe('ui.html');

    const codeTs = fsMod.readFileSync(pathMod.join(pluginDir, 'code.ts'), 'utf8');
    expect(codeTs).toContain('figma.createNodeFromSvg');
    expect(codeTs).toContain('figma.createFrame');
    expect(codeTs).toContain('layoutMode');
    expect(codeTs).toContain('figma.ui.postMessage');
    expect(codeTs).toContain('@vector/figma-bridge/v1');

    const uiHtml = fsMod.readFileSync(pathMod.join(pluginDir, 'ui.html'), 'utf8');
    expect(uiHtml).toContain('import-bundle');
    expect(uiHtml).toContain('export-bundle');

    const readme = fsMod.readFileSync(pathMod.join(pluginDir, 'README.md'), 'utf8');
    expect(readme).toContain('.fig');
  });

  it('exports vector PDF via pdf-lib and re-imports vector paths + text via pdfjs-dist prototype', async () => {
    const doc = createEmptyDocument('PDF Roundtrip Prototype');
    const store = new DocumentStore(doc);
    const pageId = doc.activePageId;

    const artboard: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: 'pdf_art',
        name: 'PdfArtboard',
        parentId: pageId,
        size: { width: 320, height: 240 },
      }),
      clipContent: true,
      layoutGrids: [],
      isArtboard: true,
    };

    const card: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'pdf_rect',
        name: 'BlueCard',
        parentId: 'pdf_art',
        transform: [1, 0, 0, 1, 20, 20],
        size: { width: 140, height: 80 },
        fills: [
          {
            id: 'f_blue',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.2, g: 0.45, b: 0.9, a: 1 },
          },
        ],
        strokes: [
          {
            id: 's_dark',
            visible: true,
            paints: [
              {
                id: 'p_dark',
                type: 'SOLID',
                visible: true,
                opacity: 1,
                blendMode: 'NORMAL',
                color: { r: 0.1, g: 0.1, b: 0.15, a: 1 },
              },
            ],
            weight: 2,
            align: 'CENTER',
            cap: 'ROUND',
            join: 'MITER',
            miterLimit: 4,
            dashPattern: [],
            dashOffset: 0,
          },
        ],
      }),
      shapeKind: 'RECTANGLE',
    };

    const curve: VectorPathNode = {
      ...createBaseNodeFields('VECTOR_PATH', {
        id: 'pdf_curve',
        name: 'GreenWave',
        parentId: 'pdf_art',
        transform: [1, 0, 0, 1, 20, 120],
        size: { width: 180, height: 50 },
        fills: [
          {
            id: 'f_green',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.08, g: 0.7, b: 0.45, a: 1 },
          },
        ],
      }),
      network: svgPathToVectorNetwork('M 0 25 C 60 -10 120 60 180 25 L 180 50 L 0 50 Z'),
      fillRule: 'nonzero',
    };

    const label: TextNode = {
      ...createBaseNodeFields('TEXT', {
        id: 'pdf_text',
        name: 'PdfHeadline',
        parentId: 'pdf_art',
        transform: [1, 0, 0, 1, 24, 195],
        size: { width: 200, height: 24 },
        fills: [
          {
            id: 'f_txt',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.05, g: 0.05, b: 0.08, a: 1 },
          },
        ],
      }),
      rawText: 'PDF Vector Import',
      runs: [
        {
          start: 0,
          end: 17,
          fontFamily: 'Inter',
          fontWeight: 400,
          fontStyle: 'normal',
          fontSize: 18,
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
      txId: 'setup_pdf_doc',
      actor: 'system',
      label: 'Create vector PDF scene',
      ops: [
        { op: 'create_node', parentId: pageId, node: artboard },
        { op: 'create_node', parentId: 'pdf_art', node: card },
        { op: 'create_node', parentId: 'pdf_art', node: curve },
        { op: 'create_node', parentId: 'pdf_art', node: label },
      ],
    });

    const exportedPdf = await exportNodesToFormat(store.getState(), {
      format: 'PDF',
    });
    expect(exportedPdf.mimeType).toBe('application/pdf');
    expect(exportedPdf.bytes.byteLength).toBeGreaterThan(200);

    const pdfImport = await importPdfVectorPrototype(exportedPdf.bytes, {
      name: 'Reimported PDF',
    });
    expect(pdfImport.rootFrame.type).toBe('FRAME');
    expect(pdfImport.rootFrame.size.width).toBeCloseTo(320, 1);
    expect(pdfImport.rootFrame.size.height).toBeCloseTo(240, 1);
    expect(pdfImport.report.pageCount).toBe(1);
    expect(pdfImport.report.importedPages).toBe(1);
    expect(pdfImport.report.importedPaths).toBeGreaterThanOrEqual(2);
    expect(pdfImport.report.importedTexts).toBeGreaterThanOrEqual(1);
    expect(pdfImport.report.scopeNotes.length).toBeGreaterThan(0);

    const importedPaths = pdfImport.nodes.filter(
      (n): n is VectorPathNode => n.type === 'VECTOR_PATH'
    );
    expect(importedPaths.length).toBeGreaterThanOrEqual(2);
    expect(
      importedPaths.some(
        (p) =>
          p.fills.length > 0 &&
          p.fills[0]?.type === 'SOLID' &&
          p.fills[0].color.b > 0.8
      )
    ).toBe(true);

    const importedTexts = pdfImport.nodes.filter(
      (n): n is TextNode => n.type === 'TEXT'
    );
    expect(
      importedTexts.some((t) => t.rawText.includes('PDF Vector Import'))
    ).toBe(true);
  });
});
