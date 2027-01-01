import { describe, expect, it } from 'vitest';
import {
  createEmptyDocument,
  createNodeId,
  DocumentStore,
  type FrameNode,
  type GroupNode,
  type ShapeNode,
  type TextNode,
  type VectorPathNode,
} from '@vector/core-doc';
import {
  createSvgImportOps,
  DEFAULT_MAX_SVG_DEPTH,
  exportCssVariables,
  exportDesignTokensJson,
  exportNodesToSvg,
  importSvgToNodes,
  insertSvgIntoStore,
  sanitizeSvg,
  SvgSanitizeError,
} from '../index.js';
import { exportNodesToFormat } from '../node-export.js';

function bytesToAscii(bytes: Uint8Array, start = 0, end = bytes.length): string {
  let out = '';
  for (let i = start; i < end; i += 1) {
    out += String.fromCharCode(bytes[i]!);
  }
  return out;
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

describe('@vector/io browser safety', () => {
  it('browser entrypoint src/index.ts has zero Node-only or headless imports', async () => {
    const fsMod = await import(/* @vite-ignore */ 'node:' + 'fs');
    const pathMod = await import(/* @vite-ignore */ 'node:' + 'path');
    const urlMod = await import(/* @vite-ignore */ 'node:' + 'url');
    const metaUrl = (import.meta as unknown as { url: string }).url;
    const testDir = pathMod.dirname(urlMod.fileURLToPath(metaUrl));
    const srcDir = pathMod.resolve(testDir, '..');
    const browserFiles = [
      'index.ts',
      'svg-sanitizer.ts',
      'svg-import.ts',
      'svg-export.ts',
      'tokens-export.ts',
    ];
    for (const file of browserFiles) {
      const content: string = fsMod.readFileSync(pathMod.join(srcDir, file), 'utf8');
      expect(content).not.toMatch(/from\s+['"]node:/);
      expect(content).not.toMatch(/from\s+['"]@vector\/renderer\/headless['"]/);
      expect(content).not.toMatch(/from\s+['"]@napi-rs\/canvas['"]/);
      expect(content).not.toMatch(/from\s+['"]sharp['"]/);
      expect(content).not.toMatch(/from\s+['"]svgo['"]/); // must use svgo/browser
    }
  });
});

describe('SVG sanitizer', () => {
  it('strips <script>, <foreignObject>, on* attributes, and javascript: URIs', () => {
    const dirtySvg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" onload="alert(1)">
        <script>alert('xss')</script>
        <foreignObject width="100" height="100"><div>html</div></foreignObject>
        <g onclick="evil()" onmouseover="track()">
          <a href="javascript:alert(2)">
            <rect x="10" y="10" width="80" height="40" fill="#3b82f6"/>
          </a>
          <a href="java&#x09;script:alert(3)">
            <circle cx="50" cy="120" r="20" fill="#ef4444"/>
          </a>
        </g>
      </svg>
    `;

    const report = sanitizeSvg(dirtySvg);
    expect(report.sanitizedSvg).not.toContain('<script');
    expect(report.sanitizedSvg).not.toContain('<foreignObject');
    expect(report.sanitizedSvg).not.toContain('onload=');
    expect(report.sanitizedSvg).not.toContain('onclick=');
    expect(report.sanitizedSvg).not.toContain('onmouseover=');
    expect(report.sanitizedSvg).not.toContain('javascript:');
    expect(report.sanitizedSvg).toContain('<rect');
    expect(report.sanitizedSvg).toContain('<circle');
    expect(report.stats.strippedElements).toBeGreaterThanOrEqual(2);
    expect(report.stats.strippedAttributes).toBeGreaterThanOrEqual(5);
    expect(report.stats.blockedUrls).toBeGreaterThanOrEqual(2);
    expect(report.warnings.length).toBeGreaterThan(0);
  });

  it('blocks external http(s): and file: URLs in <image> and <use> by default', () => {
    const svgWithExternal = `
      <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="200" height="200">
        <defs><rect id="localBox" width="20" height="20" fill="#10b981"/></defs>
        <image href="https://evil.example.com/pixel.png" width="100" height="100"/>
        <image xlink:href="file:///C:/Windows/System32/test.png" width="50" height="50"/>
        <use href="https://evil.example.com/sprite.svg#icon"/>
        <use href="#localBox" x="10" y="10"/>
      </svg>
    `;

    const blockedReport = sanitizeSvg(svgWithExternal);
    expect(blockedReport.sanitizedSvg).not.toContain('https://evil.example.com');
    expect(blockedReport.sanitizedSvg).not.toContain('file:///');
    expect(blockedReport.sanitizedSvg).toContain('href="#localBox"');
    expect(blockedReport.stats.blockedUrls).toBe(3);
    expect(
      blockedReport.warnings.filter((w) => w.code === 'BLOCKED_EXTERNAL_URL').length
    ).toBe(3);

    const allowedReport = sanitizeSvg(svgWithExternal, {
      allowExternalUrls: true,
    });
    expect(allowedReport.sanitizedSvg).toContain('https://evil.example.com/pixel.png');
    expect(allowedReport.stats.blockedUrls).toBe(0);
  });

  it('rejects excessive XML nesting depth > 64', () => {
    const depth = DEFAULT_MAX_SVG_DEPTH + 2;
    const open = '<g>'.repeat(depth);
    const close = '</g>'.repeat(depth);
    const deepSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">${open}<rect width="5" height="5"/>${close}</svg>`;

    let caught: unknown;
    try {
      sanitizeSvg(deepSvg);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(SvgSanitizeError);
    expect((caught as SvgSanitizeError).code).toBe('MAX_DEPTH_EXCEEDED');
  });

  it('rejects payload exceeding maxBytes and malformed XML', () => {
    const smallSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="5" height="5"/></svg>`;
    expect(() => sanitizeSvg(smallSvg, { maxBytes: 20 })).toThrowError(
      SvgSanitizeError
    );

    expect(() =>
      sanitizeSvg('<svg><rect></svg>')
    ).toThrowError(SvgSanitizeError);
  });
});

describe('Lossless SVG import/export roundtrip', () => {
  it('roundtrips nested <g transform>, <path>, <rect rx>, <circle>, <linearGradient>, <text>, and <clipPath>', () => {
    const inputSvg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300">
        <defs>
          <linearGradient id="heroGrad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#ff0080"/>
            <stop offset="100%" stop-color="#7928ca"/>
          </linearGradient>
          <clipPath id="clipArea">
            <rect x="0" y="0" width="360" height="260"/>
          </clipPath>
        </defs>
        <g id="clippedLayer" clip-path="url(#clipArea)" transform="translate(20, 20)">
          <g id="transformedGroup" transform="translate(10, 15) rotate(15)">
            <rect id="card" x="0" y="0" width="120" height="80" rx="12" fill="url(#heroGrad)" opacity="0.9"/>
            <circle id="badge" cx="150" cy="40" r="24" fill="#ef4444" stroke="#111827" stroke-width="2"/>
          </g>
          <path id="curve" d="M 10 120 C 50 80 110 160 160 120 L 200 150 Z" fill="#10b981" fill-rule="evenodd" stroke="#0f172a" stroke-width="3" stroke-dasharray="6 3" stroke-linecap="round" stroke-linejoin="bevel"/>
          <text id="headline" x="16" y="210" font-family="Inter" font-size="22" font-weight="700" fill="#1e293b">Vector <tspan fill="#e11d48">Studio</tspan></text>
        </g>
      </svg>
    `;

    // 1. Import SVG & insert into DocumentStore
    const doc = createEmptyDocument('SVG Roundtrip Test');
    const store = new DocumentStore(doc);
    const { result: imported1, txResult } = insertSvgIntoStore(
      store,
      doc.activePageId,
      inputSvg
    );
    expect(txResult.ok).toBe(true);
    expect(imported1.rootFrame.type).toBe('FRAME');
    expect(imported1.rootFrame.size).toEqual({ width: 400, height: 300 });
    expect(imported1.nodes.length).toBe(7); // rootFrame + clippedLayer(FRAME) + transformedGroup(GROUP) + card(RECTANGLE) + badge(ELLIPSE) + curve(VECTOR_PATH) + headline(TEXT)

    const state = store.getState();
    const storedRoot = state.nodes[imported1.rootFrame.id] as FrameNode;
    expect(storedRoot.childIds.length).toBe(1);

    const clippedLayer = state.nodes[storedRoot.childIds[0]!] as FrameNode;
    expect(clippedLayer.type).toBe('FRAME');
    expect(clippedLayer.clipContent).toBe(true);
    expect(clippedLayer.size).toEqual({ width: 360, height: 260 });
    expect(clippedLayer.transform[4]).toBeCloseTo(20, 4);
    expect(clippedLayer.transform[5]).toBeCloseTo(20, 4);

    const transformedGroup = state.nodes[clippedLayer.childIds[0]!] as GroupNode;
    expect(transformedGroup.type).toBe('GROUP');
    const rad = (15 * Math.PI) / 180;
    expect(transformedGroup.transform[0]).toBeCloseTo(Math.cos(rad), 4);
    expect(transformedGroup.transform[1]).toBeCloseTo(Math.sin(rad), 4);
    expect(transformedGroup.transform[4]).toBeCloseTo(10, 4);
    expect(transformedGroup.transform[5]).toBeCloseTo(15, 4);

    const card = state.nodes[transformedGroup.childIds[0]!] as ShapeNode;
    expect(card.type).toBe('SHAPE');
    expect(card.shapeKind).toBe('RECTANGLE');
    expect(card.cornerRadii).toEqual([12, 12, 12, 12]);
    expect(card.opacity).toBeCloseTo(0.9, 4);
    expect(card.fills[0]?.type).toBe('GRADIENT_LINEAR');
    if (card.fills[0]?.type === 'GRADIENT_LINEAR') {
      expect(card.fills[0].stops.length).toBe(2);
    }

    const badge = state.nodes[transformedGroup.childIds[1]!] as ShapeNode;
    expect(badge.type).toBe('SHAPE');
    expect(badge.shapeKind).toBe('ELLIPSE');
    expect(badge.size).toEqual({ width: 48, height: 48 });

    const curve = state.nodes[clippedLayer.childIds[1]!] as VectorPathNode;
    expect(curve.type).toBe('VECTOR_PATH');
    expect(curve.fillRule).toBe('evenodd');
    expect(curve.strokes[0]?.dashPattern).toEqual([6, 3]);
    expect(curve.strokes[0]?.cap).toBe('ROUND');
    expect(curve.strokes[0]?.join).toBe('BEVEL');

    const headline = state.nodes[clippedLayer.childIds[2]!] as TextNode;
    expect(headline.type).toBe('TEXT');
    expect(headline.rawText).toBe('Vector Studio');
    expect(headline.runs.length).toBe(2);

    // 3. Export back to SVG
    const exportedSvg = exportNodesToSvg(state);
    expect(exportedSvg).toContain('<linearGradient');
    expect(exportedSvg).toContain('<clipPath');
    expect(exportedSvg).toContain('<text');
    expect(exportedSvg).toContain('Vector');
    expect(exportedSvg).toContain('Studio');

    // Also test svgo optimization pass
    const optimizedSvg = exportNodesToSvg(state, undefined, { optimize: true });
    expect(optimizedSvg).toContain('<linearGradient');
    expect(optimizedSvg).toContain('<clipPath');
    expect(optimizedSvg).toContain('<text');

    // 4. Re-import exported SVG and verify lossless parity
    const imported2 = importSvgToNodes(exportedSvg);
    expect(imported2.nodes.length).toBe(imported1.nodes.length);

    const byType1 = imported1.nodes.map((n) => n.type);
    const byType2 = imported2.nodes.map((n) => n.type);
    expect(byType2).toEqual(byType1);

    const clipped2 = imported2.nodes.find(
      (n): n is FrameNode => n.type === 'FRAME' && !n.isArtboard
    )!;
    expect(clipped2.clipContent).toBe(true);
    expect(clipped2.transform[4]).toBeCloseTo(20, 2);
    expect(clipped2.transform[5]).toBeCloseTo(20, 2);

    const group2 = imported2.nodes.find((n): n is GroupNode => n.type === 'GROUP')!;
    expect(group2.transform[0]).toBeCloseTo(Math.cos(rad), 3);
    expect(group2.transform[1]).toBeCloseTo(Math.sin(rad), 3);

    const rect2 = imported2.nodes.find(
      (n): n is ShapeNode => n.type === 'SHAPE' && n.shapeKind === 'RECTANGLE'
    )!;
    expect(rect2.cornerRadii).toEqual([12, 12, 12, 12]);
    expect(rect2.fills[0]?.type).toBe('GRADIENT_LINEAR');

    const text2 = imported2.nodes.find((n): n is TextNode => n.type === 'TEXT')!;
    expect(text2.rawText).toBe('Vector Studio');
    expect(text2.runs[0]?.fontSize).toBe(22);
    expect(text2.runs[0]?.fontWeight).toBe(700);
  });

  it('imports and roundtrips radialGradient, polygon, polyline, line, ellipse, CSS style rules, and non-rect clipPath', () => {
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="300" height="200">
        <defs>
          <style>.accent { fill: #f59e0b; stroke: #78350f; stroke-width: 2; }</style>
          <radialGradient id="rg" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stop-color="#ffffff"/>
            <stop offset="100%" stop-color="#2563eb"/>
          </radialGradient>
          <clipPath id="circleClip">
            <circle cx="50" cy="50" r="40"/>
          </clipPath>
          <rect id="reusable" width="20" height="20" fill="#22c55e"/>
        </defs>
        <ellipse cx="100" cy="60" rx="50" ry="25" fill="url(#rg)"/>
        <polygon class="accent" points="10,120 50,180 90,120"/>
        <polyline points="120,120 150,160 180,120" fill="none" stroke="#0f172a" stroke-width="2"/>
        <line x1="200" y1="20" x2="280" y2="80" stroke="#dc2626" stroke-width="3"/>
        <g clip-path="url(#circleClip)">
          <rect x="0" y="0" width="100" height="100" fill="#6366f1"/>
        </g>
        <use href="#reusable" x="220" y="140"/>
      </svg>
    `;

    const doc = createEmptyDocument('Extended SVG');
    const store = new DocumentStore(doc);
    const { result, txResult } = insertSvgIntoStore(store, doc.activePageId, svg);
    expect(txResult.ok).toBe(true);
    expect(result.warnings).toEqual([]);

    const exported = exportNodesToSvg(store.getState());
    expect(exported).toContain('<radialGradient');
    expect(exported).toContain('<clipPath');
    expect(exported).toContain('<ellipse');
    expect(exported).toContain('<line');

    const reimported = importSvgToNodes(exported);
    expect(reimported.nodes.length).toBe(result.nodes.length);
  });
});

describe('Tokens export', () => {
  it('exports CSS custom properties and W3C design tokens JSON', () => {
    const doc = createEmptyDocument('Tokens Test');
    const store = new DocumentStore(doc);

    store.dispatch({
      txId: 'add_tokens',
      actor: 'system',
      label: 'Add design tokens',
      ops: [
        {
          op: 'set_variable_collection',
          collection: {
            id: 'col_theme',
            name: 'Theme',
            modes: [
              { modeId: 'light', name: 'Light' },
              { modeId: 'dark', name: 'Dark' },
            ],
            defaultModeId: 'light',
          },
        },
        {
          op: 'set_variable',
          variable: {
            id: 'var_bg',
            collectionId: 'col_theme',
            name: 'color/bg/primary',
            resolvedType: 'COLOR',
            scopes: ['FILL'],
            valuesByMode: {
              light: { r: 1, g: 1, b: 1, a: 1 },
              dark: { r: 0.08, g: 0.09, b: 0.12, a: 1 },
            },
          },
        },
        {
          op: 'set_variable',
          variable: {
            id: 'var_gap',
            collectionId: 'col_theme',
            name: 'spacing/md',
            resolvedType: 'FLOAT',
            scopes: ['GAP'],
            valuesByMode: {
              light: 16,
              dark: 16,
            },
          },
        },
      ],
    });

    const css = exportCssVariables(store.getState());
    expect(css).toContain('--color-bg-primary: #ffffff;');
    expect(css).toContain('--spacing-md: 16px;');

    const darkCss = exportCssVariables(store.getState(), { modeId: 'dark' });
    expect(darkCss).toContain('--color-bg-primary: #14171f;');

    const tokens = exportDesignTokensJson(store.getState()) as {
      color: { bg: { primary: { $type: string; $value: string; $extensions?: unknown } } };
      spacing: { md: { $type: string; $value: string } };
    };
    expect(tokens.color.bg.primary.$type).toBe('color');
    expect(tokens.color.bg.primary.$value).toBe('#ffffff');
    expect(tokens.color.bg.primary.$extensions).toBeDefined();
    expect(tokens.spacing.md.$type).toBe('dimension');
    expect(tokens.spacing.md.$value).toBe('16px');
  });
});

describe('@vector/io/node multi-format export', () => {
  function createSampleVectorDoc() {
    const doc = createEmptyDocument('Export Sample');
    const store = new DocumentStore(doc);
    const frameId = createNodeId();
    const rectId = createNodeId();
    const textId = createNodeId();

    const res = store.dispatch({
      txId: 'build_sample',
      actor: 'system',
      label: 'Create sample scene',
      ops: [
        {
          op: 'create_node',
          parentId: doc.activePageId,
          node: {
            id: frameId,
            type: 'FRAME',
            name: 'Artboard 1',
            parentId: doc.activePageId,
            childIds: [],
            visible: true,
            locked: false,
            opacity: 1,
            blendMode: 'NORMAL',
            transform: [1, 0, 0, 1, 0, 0],
            transformOrigin: { x: 0.5, y: 0.5 },
            size: { width: 320, height: 240 },
            constraints: { horizontal: 'LEFT', vertical: 'TOP' },
            layoutSizingHorizontal: 'FIXED',
            layoutSizingVertical: 'FIXED',
            fills: [
              {
                id: 'bg',
                type: 'SOLID',
                visible: true,
                opacity: 1,
                blendMode: 'NORMAL',
                color: { r: 0.98, g: 0.98, b: 0.99, a: 1 },
              },
            ],
            strokes: [],
            effects: [],
            clipContent: true,
            layoutGrids: [],
            isArtboard: true,
          },
        },
        {
          op: 'create_node',
          parentId: frameId,
          node: {
            id: rectId,
            type: 'SHAPE',
            name: 'Hero Card',
            parentId: frameId,
            childIds: [],
            visible: true,
            locked: false,
            opacity: 1,
            blendMode: 'NORMAL',
            transform: [1, 0, 0, 1, 32, 32],
            transformOrigin: { x: 0.5, y: 0.5 },
            size: { width: 160, height: 100 },
            constraints: { horizontal: 'LEFT', vertical: 'TOP' },
            layoutSizingHorizontal: 'FIXED',
            layoutSizingVertical: 'FIXED',
            fills: [
              {
                id: 'fill1',
                type: 'SOLID',
                visible: true,
                opacity: 1,
                blendMode: 'NORMAL',
                color: { r: 0.23, g: 0.51, b: 0.96, a: 1 },
              },
            ],
            strokes: [],
            effects: [],
            shapeKind: 'RECTANGLE',
            cornerRadii: [12, 12, 12, 12],
          },
        },
        {
          op: 'create_node',
          parentId: frameId,
          node: {
            id: textId,
            type: 'TEXT',
            name: 'Title',
            parentId: frameId,
            childIds: [],
            visible: true,
            locked: false,
            opacity: 1,
            blendMode: 'NORMAL',
            transform: [1, 0, 0, 1, 32, 160],
            transformOrigin: { x: 0.5, y: 0.5 },
            size: { width: 220, height: 32 },
            constraints: { horizontal: 'LEFT', vertical: 'TOP' },
            layoutSizingHorizontal: 'FIXED',
            layoutSizingVertical: 'FIXED',
            fills: [
              {
                id: 'tfill',
                type: 'SOLID',
                visible: true,
                opacity: 1,
                blendMode: 'NORMAL',
                color: { r: 0.09, g: 0.11, b: 0.15, a: 1 },
              },
            ],
            strokes: [],
            effects: [],
            rawText: 'Vector Export',
            runs: [
              {
                start: 0,
                end: 13,
                fontFamily: 'Inter',
                fontWeight: 600,
                fontStyle: 'normal',
                fontSize: 20,
                lineHeight: { unit: 'AUTO', value: 0 },
                letterSpacing: { unit: 'PIXELS', value: 0 },
              },
            ],
            boxMode: 'POINT',
            writingMode: 'HORIZONTAL_TB',
            verticalAlign: 'TOP',
            textAlign: 'LEFT',
          },
        },
      ],
    });
    expect(res.ok).toBe(true);
    return store.getState();
  }

  it('exports valid PNG, JPEG, WEBP, PDF, and SVG binaries', async () => {
    const state = createSampleVectorDoc();

    const png = await exportNodesToFormat(state, { format: 'PNG', scale: 1 });
    expect(png.mimeType).toBe('image/png');
    expect(png.bytes.byteLength).toBeGreaterThan(100);
    // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
    expect(Array.from(png.bytes.slice(0, 8))).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);

    const jpeg = await exportNodesToFormat(state, {
      format: 'JPEG',
      quality: 85,
    });
    expect(jpeg.mimeType).toBe('image/jpeg');
    expect(jpeg.bytes.byteLength).toBeGreaterThan(100);
    // JPEG SOI magic bytes: FF D8 FF
    expect(Array.from(jpeg.bytes.slice(0, 3))).toEqual([0xff, 0xd8, 0xff]);

    const webp = await exportNodesToFormat(state, { format: 'WEBP' });
    expect(webp.mimeType).toBe('image/webp');
    expect(webp.bytes.byteLength).toBeGreaterThan(50);
    // RIFF....WEBP
    expect(bytesToAscii(webp.bytes, 0, 4)).toBe('RIFF');
    expect(bytesToAscii(webp.bytes, 8, 12)).toBe('WEBP');

    const pdf = await exportNodesToFormat(state, { format: 'PDF' });
    expect(pdf.mimeType).toBe('application/pdf');
    expect(pdf.bytes.byteLength).toBeGreaterThan(200);
    expect(bytesToAscii(pdf.bytes, 0, 5)).toBe('%PDF-');

    const svg = await exportNodesToFormat(state, { format: 'SVG' });
    expect(svg.mimeType).toBe('image/svg+xml');
    const svgText = decodeUtf8(svg.bytes);
    expect(svgText).toContain('<svg');
    expect(svgText).toContain('Vector Export');

    const jsonOut = await exportNodesToFormat(state, { format: 'JSON' });
    expect(jsonOut.mimeType).toBe('application/json');
    expect(decodeUtf8(jsonOut.bytes)).toContain('Export Sample');

    const cssOut = await exportNodesToFormat(state, { format: 'CSS' });
    expect(cssOut.mimeType).toBe('text/css');

    const tokensOut = await exportNodesToFormat(state, {
      format: 'DESIGN_TOKENS',
    });
    expect(tokensOut.mimeType).toBe('application/json');

    // Selective nodeIds PNG export
    const page = state.nodes[state.activePageId]!;
    const artboard = state.nodes[page.childIds[0]!]!;
    const rectId = artboard.childIds[0]!;
    const nodePng = await exportNodesToFormat(state, {
      format: 'PNG',
      nodeIds: [rectId],
      scale: 2,
    });
    expect(Array.from(nodePng.bytes.slice(0, 8))).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
  });

  it('exports PDF with raster fallback cleanly when gradients/effects are present', async () => {
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="200" height="120">
        <defs>
          <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stop-color="#06b6d4"/>
            <stop offset="100%" stop-color="#3b82f6"/>
          </linearGradient>
        </defs>
        <rect x="10" y="10" width="180" height="100" rx="16" fill="url(#g)"/>
      </svg>
    `;
    const doc = createEmptyDocument('Gradient PDF');
    const store = new DocumentStore(doc);
    insertSvgIntoStore(store, doc.activePageId, svg);

    const pdf = await exportNodesToFormat(store.getState(), { format: 'PDF' });
    expect(pdf.mimeType).toBe('application/pdf');
    expect(bytesToAscii(pdf.bytes, 0, 5)).toBe('%PDF-');
    expect(pdf.warnings.length).toBeGreaterThan(0);
  });
});
