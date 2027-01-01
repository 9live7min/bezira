import * as fs from 'node:fs/promises';
import * as path from 'node:path';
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
} from '../../packages/core-doc/dist/index.js';
import { svgPathToVectorNetwork } from '../../packages/geometry/dist/index.js';
import {
  exportNodesToSvg,
  exportToFigmaBridgeBundle,
  FIGMA_BRIDGE_FORMAT,
  importFromFigmaBridgeBundle,
  importPdfVectorPrototype,
  importSvgToNodes,
  insertSvgIntoStore,
  sanitizeSvg,
} from '../../packages/io/dist/index.js';
import { exportNodesToFormat } from '../../packages/io/dist/node-export.js';
import { MONOREPO_ROOT } from './helpers.js';

describe('Test I — Lossless SVG I/O, Security Sanitizer, Figma Interop & PDF Research', () => {
  it('performs lossless SVG roundtrip across nested groups, transforms, gradients, masks, compound paths, and text while blocking XSS & external URLs', () => {
    const complexSvg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="320" height="240" viewBox="0 0 320 240">
        <defs>
          <linearGradient id="grad1" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stop-color="#2563eb"/>
            <stop offset="100%" stop-color="#ec4899"/>
          </linearGradient>
          <clipPath id="clipCircle">
            <circle cx="240" cy="70" r="40"/>
          </clipPath>
        </defs>
        <g id="LayerGroup" transform="translate(10, 15)">
          <rect x="0" y="0" width="120" height="80" fill="url(#grad1)" rx="8"/>
          <path d="M 10 100 L 110 100 L 110 190 L 10 190 Z M 35 125 L 85 125 L 85 165 L 35 165 Z" fill="#10b981" fill-rule="evenodd"/>
          <text x="140" y="40" font-size="20" fill="#111827">SVG Lossless</text>
        </g>
        <rect x="190" y="20" width="100" height="100" fill="#f59e0b" clip-path="url(#clipCircle)"/>
      </svg>
    `;

    const imported = importSvgToNodes(complexSvg, { name: 'ComplexSvg' });
    expect(imported.nodes.length).toBeGreaterThanOrEqual(5);
    expect(imported.nodes.some((n) => n.type === 'GROUP')).toBe(true);
    expect(
      imported.nodes.some(
        (n) =>
          n.type === 'SHAPE' &&
          n.fills.some((f) => f.type === 'GRADIENT_LINEAR')
      )
    ).toBe(true);
    expect(
      imported.nodes.some(
        (n) =>
          n.type === 'VECTOR_PATH' &&
          n.fillRule === 'evenodd' &&
          n.network.regions[0]?.loops.length === 2
      )
    ).toBe(true);
    expect(
      imported.nodes.some(
        (n) => n.type === 'TEXT' && n.rawText.includes('SVG Lossless')
      )
    ).toBe(true);

    const store = new DocumentStore(createEmptyDocument('SVG Export Roundtrip'));
    const pageId = store.getState().activePageId;
    const { txResult } = insertSvgIntoStore(store, pageId, complexSvg);
    expect(txResult.ok).toBe(true);
    const reExported = exportNodesToSvg(store.getState());
    expect(reExported).toContain('<linearGradient');
    expect(reExported).toContain('fill-rule="evenodd"');
    expect(reExported).toContain('SVG Lossless');

    // XSS & External URL blocking
    const maliciousSvg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" onload="alert(1)">
        <script>alert('xss')</script>
        <image href="https://evil.example.com/tracker.png" width="50" height="50"/>
        <use href="http://evil.example.com/sprite.svg#icon"/>
        <a href="javascript:alert(2)"><rect x="10" y="10" width="40" height="40" onclick="steal()" fill="#3b82f6"/></a>
      </svg>
    `;
    const sanitized = sanitizeSvg(maliciousSvg, { allowExternalUrls: false });
    expect(sanitized.sanitizedSvg).not.toContain('<script');
    expect(sanitized.sanitizedSvg).not.toContain('onload');
    expect(sanitized.sanitizedSvg).not.toContain('onclick');
    expect(sanitized.sanitizedSvg).not.toContain('javascript:');
    expect(sanitized.sanitizedSvg).not.toContain('https://evil.example.com');
    expect(sanitized.sanitizedSvg).not.toContain('http://evil.example.com');
    expect(sanitized.warnings.length).toBeGreaterThan(0);
  });

  it('roundtrips Figma Bridge bundle, validates figma-plugin artifacts, and extracts vectors/text from exported PDF via importPdfVectorPrototype', async () => {
    const doc = createEmptyDocument('Figma + PDF Interop');
    const store = new DocumentStore(doc);
    const pageId = doc.activePageId;

    const artboard: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: 'art_i',
        name: 'InteropBoard',
        parentId: pageId,
        size: { width: 400, height: 280 },
      }),
      clipContent: true,
      layoutGrids: [],
      isArtboard: true,
      autoLayout: {
        mode: 'HORIZONTAL',
        primaryAxisSizingMode: 'FIXED',
        counterAxisSizingMode: 'FIXED',
        primaryAxisAlignItems: 'MIN',
        counterAxisAlignItems: 'CENTER',
        paddingTop: 16,
        paddingRight: 16,
        paddingBottom: 16,
        paddingLeft: 16,
        itemSpacing: 12,
        counterAxisSpacing: 8,
        strokesIncludedInLayout: false,
      },
    };
    const comp: ComponentNode = {
      ...createBaseNodeFields('COMPONENT', {
        id: 'comp_i',
        name: 'PillButton',
        parentId: 'art_i',
        size: { width: 100, height: 40 },
        fills: [
          {
            id: 'cf',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.2, g: 0.5, b: 0.95, a: 1 },
          },
        ],
      }),
      componentKey: 'pill-btn',
      description: 'Button',
      propertyDefs: {},
      clipContent: false,
    };
    const rect: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'rect_i',
        name: 'PillBg',
        parentId: 'comp_i',
        size: { width: 100, height: 40 },
        fills: [
          {
            id: 'rf',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.2, g: 0.5, b: 0.95, a: 1 },
          },
        ],
      }),
      shapeKind: 'RECTANGLE',
    };
    const inst: InstanceNode = {
      ...createBaseNodeFields('INSTANCE', {
        id: 'inst_i',
        name: 'PillInstance',
        parentId: 'art_i',
        size: { width: 100, height: 40 },
      }),
      componentId: 'comp_i',
      overrides: {},
    };
    const curve: VectorPathNode = {
      ...createBaseNodeFields('VECTOR_PATH', {
        id: 'path_i',
        name: 'WaveShape',
        parentId: 'art_i',
        transform: [1, 0, 0, 1, 20, 140],
        size: { width: 160, height: 50 },
        fills: [
          {
            id: 'pf',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.1, g: 0.75, b: 0.45, a: 1 },
          },
        ],
      }),
      network: svgPathToVectorNetwork('M 0 25 C 50 -10 110 60 160 25 L 160 50 L 0 50 Z'),
      fillRule: 'nonzero',
    };
    const txt: TextNode = {
      ...createBaseNodeFields('TEXT', {
        id: 'txt_i',
        name: 'Headline',
        parentId: 'art_i',
        transform: [1, 0, 0, 1, 20, 210],
        size: { width: 220, height: 28 },
        fills: [
          {
            id: 'tf',
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.1, g: 0.1, b: 0.15, a: 1 },
          },
        ],
      }),
      rawText: 'Figma & PDF Bridge',
      runs: [
        {
          start: 0,
          end: 18,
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

    store.dispatch({
      txId: 'setup_i',
      actor: 'human',
      label: 'Setup Figma & PDF test doc',
      ops: [
        {
          op: 'set_variable_collection',
          collection: {
            id: 'col_i',
            name: 'Brand',
            modes: [{ modeId: 'm1', name: 'Default' }],
            defaultModeId: 'm1',
          },
        },
        {
          op: 'set_variable',
          variable: {
            id: 'v_i',
            collectionId: 'col_i',
            name: 'brand/accent',
            resolvedType: 'COLOR',
            scopes: ['FILL'],
            valuesByMode: { m1: { r: 0.2, g: 0.5, b: 0.95, a: 1 } },
          },
        },
        { op: 'create_node', parentId: pageId, node: artboard },
        { op: 'create_node', parentId: 'art_i', node: comp },
        { op: 'create_node', parentId: 'comp_i', node: rect },
        { op: 'create_node', parentId: 'art_i', node: inst },
        { op: 'create_node', parentId: 'art_i', node: curve },
        { op: 'create_node', parentId: 'art_i', node: txt },
      ],
    });

    // 1. Figma Bridge bundle roundtrip
    const bundle = exportToFigmaBridgeBundle(store.getState());
    expect(bundle.format).toBe(FIGMA_BRIDGE_FORMAT);
    expect(bundle.autoLayouts['art_i']?.autoLayout.mode).toBe('HORIZONTAL');
    const reimported = importFromFigmaBridgeBundle(JSON.stringify(bundle));
    expect(reimported.variables).toHaveLength(1);
    expect(reimported.nodes.some((n) => n.type === 'COMPONENT' && n.name === 'PillButton')).toBe(true);
    expect(reimported.nodes.some((n) => n.type === 'INSTANCE' && n.name === 'PillInstance')).toBe(true);

    // 2. Companion figma-plugin artifact verification
    const pluginDir = path.join(MONOREPO_ROOT, 'packages', 'io', 'figma-plugin');
    const manifest = JSON.parse(
      await fs.readFile(path.join(pluginDir, 'manifest.json'), 'utf8')
    ) as { name: string; main: string; ui: string };
    expect(manifest.name).toBe('Vector Studio Bridge');
    expect(await fs.readFile(path.join(pluginDir, 'code.ts'), 'utf8')).toContain(
      'figma.createNodeFromSvg'
    );
    expect(await fs.readFile(path.join(pluginDir, 'ui.html'), 'utf8')).toContain(
      'import-bundle'
    );
    expect(await fs.readFile(path.join(pluginDir, 'README.md'), 'utf8')).toContain(
      '.fig'
    );

    // 3. PDF export -> importPdfVectorPrototype vector & text extraction
    const pdfRes = await exportNodesToFormat(store.getState(), { format: 'PDF' });
    expect(pdfRes.mimeType).toBe('application/pdf');
    expect(pdfRes.bytes.byteLength).toBeGreaterThan(200);

    const pdfImported = await importPdfVectorPrototype(pdfRes.bytes, {
      name: 'PdfExtracted',
    });
    expect(pdfImported.report.importedPages).toBe(1);
    expect(pdfImported.report.importedPaths).toBeGreaterThanOrEqual(2);
    expect(pdfImported.report.importedTexts).toBeGreaterThanOrEqual(1);
    expect(
      pdfImported.nodes.some(
        (n) => n.type === 'TEXT' && n.rawText.includes('Figma')
      )
    ).toBe(true);
  });
});
