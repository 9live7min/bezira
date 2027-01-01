import fs from 'node:fs/promises';
import {
  createBaseNodeFields,
  createEmptyDocument,
  TransientRenderCache,
  type DocumentState,
  type PageNode,
  type SceneNode,
  type TextNode,
  type VectorPathNode,
} from '@vector/core-doc';
import { FontRegistry } from '@vector/typography';
import { describe, expect, it } from 'vitest';
import {
  computeTextLayoutCacheNodeId,
  computeTextLayoutHash,
  renderDocumentToContext,
} from '../index.js';

function makeTextNode(
  id: string,
  parentId: string,
  rawText: string,
  overrides: Partial<TextNode> = {}
): TextNode {
  return {
    ...createBaseNodeFields('TEXT', {
      id,
      name: id,
      parentId,
      transform: [1, 0, 0, 1, 20, 40],
      size: { width: 220, height: 60 },
      fills: [
        {
          id: `${id}_fill`,
          type: 'SOLID',
          visible: true,
          opacity: 1,
          blendMode: 'NORMAL',
          color: { r: 0.1, g: 0.12, b: 0.18, a: 1 },
        },
      ],
      ...overrides,
    }),
    rawText,
    runs: overrides.runs ?? [
      {
        start: 0,
        end: rawText.length,
        fontFamily: 'Arial',
        fontWeight: 600,
        fontStyle: 'normal',
        fontSize: 18,
        lineHeight: { unit: 'AUTO', value: 0 },
        letterSpacing: { unit: 'PIXELS', value: 0 },
      },
    ],
    boxMode: overrides.boxMode ?? 'AREA_FIXED',
    writingMode: overrides.writingMode ?? 'HORIZONTAL_TB',
    verticalAlign: overrides.verticalAlign ?? 'TOP',
    textAlign: overrides.textAlign ?? 'LEFT',
    ...(overrides.pathBind ? { pathBind: overrides.pathBind } : {}),
    ...(overrides.experimental ? { experimental: overrides.experimental } : {}),
  };
}

describe('@vector/renderer text layout caching', () => {
  it('computes deterministic text layout hashes and invalidates on text, fontSize, size, typography, experimental, fontRegistry, and pathBind changes', async () => {
    const doc = createEmptyDocument('Text Layout Hash Test');
    const pageId = doc.activePageId;
    const page = doc.nodes[pageId] as PageNode;

    const pathNode: VectorPathNode = {
      ...createBaseNodeFields('VECTOR_PATH', {
        id: 'curve_1',
        parentId: pageId,
        transform: [1, 0, 0, 1, 10, 80],
        size: { width: 200, height: 40 },
      }),
      fillRule: 'nonzero',
      network: {
        vertices: [
          { id: 'v0', x: 0, y: 20, handleMirroring: 'NONE' },
          { id: 'v1', x: 200, y: 20, handleMirroring: 'NONE' },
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

    const textNode = makeTextNode('txt_1', pageId, 'Hello Vector');
    doc.nodes[pathNode.id] = pathNode;
    doc.nodes[textNode.id] = textNode;
    page.childIds = [pathNode.id, textNode.id];

    const emptyReg = new FontRegistry();
    const baseHash = computeTextLayoutHash(textNode, doc, emptyReg);
    expect(computeTextLayoutHash(textNode, doc, emptyReg)).toBe(baseHash);

    // Text content change invalidates hash
    const changedText: TextNode = { ...textNode, rawText: 'Hello Studio' };
    expect(computeTextLayoutHash(changedText, doc, emptyReg)).not.toBe(baseHash);

    // fontSize change invalidates hash
    const changedFontSize: TextNode = {
      ...textNode,
      runs: [{ ...textNode.runs[0]!, fontSize: 28 }],
    };
    expect(computeTextLayoutHash(changedFontSize, doc, emptyReg)).not.toBe(
      baseHash
    );

    // size change invalidates hash
    const changedSize: TextNode = {
      ...textNode,
      size: { width: 320, height: 60 },
    };
    expect(computeTextLayoutHash(changedSize, doc, emptyReg)).not.toBe(baseHash);

    // writingMode / alignment change invalidates hash
    const changedAlign: TextNode = { ...textNode, textAlign: 'CENTER' };
    expect(computeTextLayoutHash(changedAlign, doc, emptyReg)).not.toBe(
      baseHash
    );
    const changedWriting: TextNode = {
      ...textNode,
      writingMode: 'VERTICAL_RL',
    };
    expect(computeTextLayoutHash(changedWriting, doc, emptyReg)).not.toBe(
      baseHash
    );

    // experimental typography change invalidates hash (and param key order is deterministic)
    const expA: TextNode = {
      ...textNode,
      experimental: {
        mode: 'wave',
        seed: 7,
        params: { amplitude: 20, wavelength: 120 },
      },
    };
    const expASameKeysReordered: TextNode = {
      ...textNode,
      experimental: {
        mode: 'wave',
        seed: 7,
        params: { wavelength: 120, amplitude: 20 },
      },
    };
    const expB: TextNode = {
      ...textNode,
      experimental: {
        mode: 'wave',
        seed: 7,
        params: { amplitude: 32, wavelength: 120 },
      },
    };
    const expHashA = computeTextLayoutHash(expA, doc, emptyReg);
    expect(expHashA).not.toBe(baseHash);
    expect(computeTextLayoutHash(expASameKeysReordered, doc, emptyReg)).toBe(
      expHashA
    );
    expect(computeTextLayoutHash(expB, doc, emptyReg)).not.toBe(expHashA);

    // pathBind hash reflects referenced path geometry and relative transform
    const boundText: TextNode = {
      ...textNode,
      pathBind: { pathNodeId: pathNode.id, startOffset: 0, align: 'LEFT' },
    };
    doc.nodes[textNode.id] = boundText;
    const boundHash1 = computeTextLayoutHash(boundText, doc, emptyReg);
    expect(boundHash1).not.toBe(baseHash);

    // Moving path relative to text invalidates hash
    doc.nodes[pathNode.id] = {
      ...pathNode,
      transform: [1, 0, 0, 1, 50, 80],
    };
    const boundHashMoved = computeTextLayoutHash(boundText, doc, emptyReg);
    expect(boundHashMoved).not.toBe(boundHash1);

    // Modifying referenced path vertices invalidates hash
    doc.nodes[pathNode.id] = {
      ...pathNode,
      network: {
        ...pathNode.network,
        vertices: [
          { id: 'v0', x: 0, y: 20, handleMirroring: 'NONE' },
          { id: 'v1', x: 260, y: 20, handleMirroring: 'NONE' },
        ],
      },
    };
    const boundHashEdited = computeTextLayoutHash(boundText, doc, emptyReg);
    expect(boundHashEdited).not.toBe(boundHash1);

    // FontRegistry state change invalidates hash if a Windows system font is available
    const loadedReg = new FontRegistry();
    try {
      await fs.access('C:\\Windows\\Fonts\\arial.ttf');
      await loadedReg.loadFontFile('C:\\Windows\\Fonts\\arial.ttf', 'Arial');
      expect(computeTextLayoutHash(textNode, doc, loadedReg)).not.toBe(baseHash);
    } catch {
      // Optional system font not present
    }
  });

  it('hits cached TextLayoutResult across repeated pan/zoom frames and invalidates on text, fontSize, size, or experimental changes', async () => {
    const doc: DocumentState = createEmptyDocument('Text Cache Render Test');
    const pageId = doc.activePageId;
    const page = doc.nodes[pageId] as PageNode;
    page.background = { r: 1, g: 1, b: 1, a: 1 };

    const textNode = makeTextNode('txt_cached', pageId, 'Typography Cache');
    doc.nodes[textNode.id] = textNode;
    page.childIds = [textNode.id];

    const fontRegistry = new FontRegistry();
    try {
      await fs.access('C:\\Windows\\Fonts\\arial.ttf');
      await fontRegistry.loadFontFile('C:\\Windows\\Fonts\\arial.ttf', 'Arial');
    } catch {
      // Metric fallback still exercises layout caching
    }

    const { createCanvas } = await import('@napi-rs/canvas');
    const canvas = createCanvas(400, 200);
    const ctx = canvas.getContext('2d');
    const cache = new TransientRenderCache<SceneNode[]>();

    // Seed an unrelated cache entry under raw node.id to verify zero namespace collision
    cache.set(textNode.id, 'other', []);

    const cacheNodeId = computeTextLayoutCacheNodeId(textNode.id);
    const initialHash = computeTextLayoutHash(textNode, doc, fontRegistry);

    // Frame 1: cold cache -> 1 miss for text layout
    renderDocumentToContext(ctx, doc, {
      pageId,
      width: 400,
      height: 200,
      camera: { panX: 0, panY: 0, zoom: 1 },
      cache,
      fontRegistry,
    });
    expect(cache.has(cacheNodeId, initialHash)).toBe(true);
    expect(cache.has(textNode.id, 'other')).toBe(true);

    const statsAfterFrame1 = cache.stats();
    expect(statsAfterFrame1.misses).toBe(1);
    expect(statsAfterFrame1.hits).toBe(0);

    // Frames 2..4: panning & zooming -> cache hits every frame, 0 additional misses
    const cameras = [
      { panX: 15, panY: -10, zoom: 1.25 },
      { panX: -5, panY: 20, zoom: 0.85 },
      { panX: 0, panY: 0, zoom: 1 },
    ];
    for (const camera of cameras) {
      renderDocumentToContext(ctx, doc, {
        pageId,
        width: 400,
        height: 200,
        camera,
        cache,
        fontRegistry,
      });
    }

    const statsAfterPanZoom = cache.stats();
    expect(statsAfterPanZoom.misses).toBe(1);
    expect(statsAfterPanZoom.hits).toBe(3);

    // Pixel parity between cached frame 4 (at pan=0,zoom=1) and a brand-new cold cache
    const cachedPixels = new Uint8Array(
      ctx.getImageData(0, 0, 400, 200).data
    );
    const coldCanvas = createCanvas(400, 200);
    const coldCtx = coldCanvas.getContext('2d');
    renderDocumentToContext(coldCtx, doc, {
      pageId,
      width: 400,
      height: 200,
      camera: { panX: 0, panY: 0, zoom: 1 },
      cache: new TransientRenderCache<SceneNode[]>(),
      fontRegistry,
    });
    const coldPixels = new Uint8Array(
      coldCtx.getImageData(0, 0, 400, 200).data
    );
    expect(cachedPixels).toEqual(coldPixels);

    // 1. Mutate rawText -> cache miss & new hash stored
    const updatedText: TextNode = { ...textNode, rawText: 'Updated Label' };
    doc.nodes[textNode.id] = updatedText;
    const textHash = computeTextLayoutHash(updatedText, doc, fontRegistry);
    expect(textHash).not.toBe(initialHash);
    renderDocumentToContext(ctx, doc, {
      pageId,
      width: 400,
      height: 200,
      camera: { panX: 0, panY: 0, zoom: 1 },
      cache,
      fontRegistry,
    });
    expect(cache.has(cacheNodeId, textHash)).toBe(true);
    expect(cache.stats().misses).toBe(2);

    // 2. Mutate fontSize -> cache miss & new hash stored
    const updatedFontSize: TextNode = {
      ...updatedText,
      runs: [{ ...updatedText.runs[0]!, fontSize: 30 }],
    };
    doc.nodes[textNode.id] = updatedFontSize;
    const fontSizeHash = computeTextLayoutHash(
      updatedFontSize,
      doc,
      fontRegistry
    );
    renderDocumentToContext(ctx, doc, {
      pageId,
      width: 400,
      height: 200,
      camera: { panX: 0, panY: 0, zoom: 1 },
      cache,
      fontRegistry,
    });
    expect(cache.has(cacheNodeId, fontSizeHash)).toBe(true);
    expect(cache.stats().misses).toBe(3);

    // 3. Mutate size -> cache miss & new hash stored
    const updatedSize: TextNode = {
      ...updatedFontSize,
      size: { width: 340, height: 90 },
    };
    doc.nodes[textNode.id] = updatedSize;
    const sizeHash = computeTextLayoutHash(updatedSize, doc, fontRegistry);
    renderDocumentToContext(ctx, doc, {
      pageId,
      width: 400,
      height: 200,
      camera: { panX: 0, panY: 0, zoom: 1 },
      cache,
      fontRegistry,
    });
    expect(cache.has(cacheNodeId, sizeHash)).toBe(true);
    expect(cache.stats().misses).toBe(4);

    // 4. Mutate experimental typography -> cache miss & new hash stored
    const updatedExp: TextNode = {
      ...updatedSize,
      experimental: {
        mode: 'wave',
        seed: 9,
        params: { amplitude: 18, wavelength: 140 },
      },
    };
    doc.nodes[textNode.id] = updatedExp;
    const expHash = computeTextLayoutHash(updatedExp, doc, fontRegistry);
    renderDocumentToContext(ctx, doc, {
      pageId,
      width: 400,
      height: 200,
      camera: { panX: 0, panY: 0, zoom: 1 },
      cache,
      fontRegistry,
    });
    expect(cache.has(cacheNodeId, expHash)).toBe(true);
    expect(cache.stats().misses).toBe(5);

    // Re-rendering with same experimental spec hits cache
    renderDocumentToContext(ctx, doc, {
      pageId,
      width: 400,
      height: 200,
      camera: { panX: 12, panY: 8, zoom: 1.1 },
      cache,
      fontRegistry,
    });
    expect(cache.stats().misses).toBe(5);
    expect(cache.stats().hits).toBe(4);
  });
});
