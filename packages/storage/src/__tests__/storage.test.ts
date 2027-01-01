import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createBaseNodeFields,
  createEmptyDocument,
  DocumentStore,
  type ComponentNode,
  type FrameNode,
  type ImageNode,
  type InstanceNode,
  type NodeGraphNode,
  type ProceduralNode,
  type ShapeNode,
  type TextNode,
  type VectorPathNode,
} from '@vector/core-doc';
import {
  CLIPBOARD_BUNDLE_FORMAT,
  GFXPROJ_FORMAT_VERSION,
  GfxProjError,
  loadGfxProjFromBytes,
  pasteClipboardBundle,
  saveGfxProjToBytes,
  serializeClipboardBundle,
  sha256Hex,
  type ProjectSnapshot,
} from '../index.js';
import {
  getDefaultRecentDocsPath,
  loadGfxProjFile,
  RecentDocsStore,
  saveGfxProjFile,
  WalRecoveryStore,
} from '../node-fs.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-storage-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

function makeShape(id: string, parentId: string, name = 'Rect'): ShapeNode {
  return {
    ...createBaseNodeFields('SHAPE', {
      id,
      parentId,
      name,
      size: { width: 120, height: 80 },
      transform: [1, 0, 0, 1, 10, 20],
      fills: [
        {
          id: 'fill_1',
          type: 'SOLID',
          visible: true,
          opacity: 1,
          blendMode: 'NORMAL',
          color: { r: 0.2, g: 0.4, b: 0.9, a: 1 },
        },
      ],
    }),
    shapeKind: 'RECTANGLE',
    cornerRadii: [6, 6, 6, 6],
  };
}

describe('@vector/storage sha256 & browser safety', () => {
  it('computes standard SHA-256 digests matching Node crypto', () => {
    expect(sha256Hex(new Uint8Array(0))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    );
    expect(sha256Hex(strToU8('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );

    const sample = new Uint8Array(1024);
    for (let i = 0; i < sample.length; i += 1) {
      sample[i] = (i * 31) & 0xff;
    }
    const expected = createHash('sha256').update(sample).digest('hex');
    expect(sha256Hex(sample)).toBe(expected);
  });

  it('keeps browser entrypoints free of node:* imports', async () => {
    const distDir = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../dist'
    );
    for (const file of ['index.js', 'gfxproj.js', 'clipboard.js', 'sha256.js']) {
      const content = await fs.readFile(path.join(distDir, file), 'utf8');
      expect(content).not.toMatch(/['"]node:/);
    }
  });
});

describe('@vector/storage .gfxproj ZIP roundtrip & validation', () => {
  it('roundtrips document, manifest, embedded/external assets, history, snapshots, pluginData, and thumbnailPng', () => {
    const store = new DocumentStore(createEmptyDocument('Poster Spec'));
    const doc = store.getState();
    const pageId = doc.activePageId;

    const frame: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: 'frame_main',
        parentId: pageId,
        name: 'Artboard 1',
        size: { width: 800, height: 1200 },
      }),
      clipContent: true,
      layoutGrids: [],
      isArtboard: true,
    };

    const textNode: TextNode = {
      ...createBaseNodeFields('TEXT', {
        id: 'text_title',
        parentId: frame.id,
        name: 'Headline',
        size: { width: 400, height: 80 },
      }),
      rawText: 'Vector Studio',
      runs: [
        {
          start: 0,
          end: 6,
          fontFamily: 'Inter',
          fontWeight: 700,
          fontStyle: 'normal',
          fontSize: 48,
          lineHeight: { unit: 'AUTO', value: 0 },
          letterSpacing: { unit: 'PIXELS', value: 0 },
        },
        {
          start: 7,
          end: 13,
          fontFamily: 'Noto Sans SC',
          fontWeight: 400,
          fontStyle: 'italic',
          fontSize: 36,
          lineHeight: { unit: 'PERCENT', value: 120 },
          letterSpacing: { unit: 'PIXELS', value: 1 },
        },
      ],
      boxMode: 'AREA_AUTO_HEIGHT',
      writingMode: 'HORIZONTAL_TB',
      verticalAlign: 'TOP',
      textAlign: 'LEFT',
    };

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    const assetSha = sha256Hex(pngBytes);

    const imageNode: ImageNode = {
      ...createBaseNodeFields('IMAGE', {
        id: 'img_hero',
        parentId: frame.id,
        name: 'Hero Photo',
        size: { width: 300, height: 200 },
      }),
      assetId: 'asset_png_1',
      scaleMode: 'FILL',
      adjustments: {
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
      },
      printTextures: [],
    };

    const txRes = store.dispatch({
      txId: 'tx_setup',
      actor: 'human',
      label: 'Add artboard content',
      ops: [
        {
          op: 'set_asset',
          asset: {
            id: 'asset_png_1',
            mimeType: 'image/png',
            sha256: assetSha,
            width: 300,
            height: 200,
            storage: 'EMBEDDED',
            pathOrArchiveKey: 'assets/asset_png_1.png',
            fileName: 'hero.png',
          },
        },
        {
          op: 'set_asset',
          asset: {
            id: 'asset_ext_1',
            mimeType: 'image/jpeg',
            sha256: 'a'.repeat(64),
            storage: 'EXTERNAL',
            pathOrArchiveKey: 'C:/Assets/linked.jpg',
            fileName: 'linked.jpg',
          },
        },
        { op: 'create_node', parentId: pageId, node: frame },
        { op: 'create_node', parentId: frame.id, node: textNode },
        { op: 'create_node', parentId: frame.id, node: imageNode },
      ],
    });
    expect(txRes.ok).toBe(true);

    const snapshot: ProjectSnapshot = {
      id: 'snap_1',
      label: 'Initial layout',
      version: store.getVersion(),
      createdAt: '2026-12-30T12:00:00.000Z',
      document: store.getState(),
    };

    const thumbPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 8, 7]);
    const zipBytes = saveGfxProjToBytes(store.getState(), {
      history: [...store.getHistory()],
      snapshots: [snapshot],
      assets: { asset_png_1: pngBytes },
      pluginData: { 'palette-extractor': { swatches: ['#112233'] } },
      thumbnailPng: thumbPng,
    });

    const loaded = loadGfxProjFromBytes(zipBytes);
    expect(loaded.manifest.formatVersion).toBe(GFXPROJ_FORMAT_VERSION);
    expect(loaded.manifest.docId).toBe(store.getState().id);
    expect(loaded.manifest.title).toBe('Poster Spec');
    expect(loaded.manifest.activePageId).toBe(pageId);
    expect(loaded.manifest.embeddedAssets).toHaveLength(1);
    expect(loaded.manifest.externalAssets).toHaveLength(1);
    expect(loaded.manifest.fontInventory).toEqual([
      { fontFamily: 'Inter', fontWeights: [700], fontStyles: ['normal'] },
      { fontFamily: 'Noto Sans SC', fontWeights: [400], fontStyles: ['italic'] },
    ]);
    expect(loaded.manifest.sha256).toMatch(/^[0-9a-f]{64}$/);

    expect(loaded.document).toEqual(store.getState());
    expect(loaded.history).toHaveLength(1);
    expect(loaded.history[0].tx.txId).toBe('tx_setup');
    expect(loaded.snapshots).toHaveLength(1);
    expect(loaded.snapshots[0].id).toBe('snap_1');
    expect(loaded.assets.asset_png_1).toEqual(pngBytes);
    expect(loaded.pluginData['palette-extractor']).toEqual({
      swatches: ['#112233'],
    });
    expect(loaded.thumbnailPng).toEqual(thumbPng);
  });

  it('never persists transient procedural or node-graph caches into document.json', () => {
    const doc = createEmptyDocument('Procedural Hygiene');
    const pageId = doc.activePageId;

    const procNode: ProceduralNode & Record<string, unknown> = {
      ...createBaseNodeFields('PROCEDURAL', {
        id: 'proc_1',
        parentId: pageId,
        name: 'Spiral Gen',
        childIds: ['transient_gen_child'],
      }),
      generatorType: 'spiral',
      seed: 42,
      params: { turns: 5 },
      lockSeed: true,
      transientCache: { heavy: new Array(100).fill(1) },
      cachedNodes: [{ id: 'transient_gen_child' }],
    };

    const graphNode: NodeGraphNode & Record<string, unknown> = {
      ...createBaseNodeFields('NODE_GRAPH', {
        id: 'ng_1',
        parentId: pageId,
        name: 'Graph Gen',
        childIds: ['transient_ng_child'],
      }),
      graph: { nodes: [], edges: [] },
      exposedParams: { count: 12 },
      seed: 99,
      _cache: { evaluated: true },
      evaluatedOutput: [1, 2, 3],
    };

    const transientChild1 = makeShape('transient_gen_child', 'proc_1', 'Temp1');
    const transientChild2 = makeShape('transient_ng_child', 'ng_1', 'Temp2');

    const boolNode = {
      ...createBaseNodeFields('BOOLEAN_OP', {
        id: 'bool_1',
        parentId: pageId,
        name: 'Union',
        childIds: ['op_a', 'op_b'],
      }),
      booleanOperation: 'UNION' as const,
      cachedGeometry: { pathD: 'M0 0L10 10Z' },
    };
    const opA = makeShape('op_a', 'bool_1', 'Op A');
    const opB = makeShape('op_b', 'bool_1', 'Op B');

    doc.nodes[pageId].childIds.push('proc_1', 'ng_1', 'bool_1');
    doc.nodes.proc_1 = procNode;
    doc.nodes.ng_1 = graphNode;
    doc.nodes.bool_1 = boolNode;
    doc.nodes.transient_gen_child = transientChild1;
    doc.nodes.transient_ng_child = transientChild2;
    doc.nodes.op_a = opA;
    doc.nodes.op_b = opB;

    const bytes = saveGfxProjToBytes(doc);
    const unzipped = unzipSync(bytes);
    const docJson = JSON.parse(strFromU8(unzipped['document.json']));

    expect(docJson.nodes.proc_1.childIds).toEqual([]);
    expect(docJson.nodes.proc_1.transientCache).toBeUndefined();
    expect(docJson.nodes.proc_1.cachedNodes).toBeUndefined();
    expect(docJson.nodes.ng_1.childIds).toEqual([]);
    expect(docJson.nodes.ng_1._cache).toBeUndefined();
    expect(docJson.nodes.ng_1.evaluatedOutput).toBeUndefined();
    expect(docJson.nodes.transient_gen_child).toBeUndefined();
    expect(docJson.nodes.transient_ng_child).toBeUndefined();

    // BOOLEAN_OP retains real operand children, only transient cache stripped
    expect(docJson.nodes.bool_1.childIds).toEqual(['op_a', 'op_b']);
    expect(docJson.nodes.bool_1.cachedGeometry).toBeUndefined();
    expect(docJson.nodes.op_a).toBeDefined();
  });

  it('rejects malformed archives, checksum mismatches, and Zod-invalid documents', () => {
    // 1. Corrupt non-ZIP bytes
    expect(() => loadGfxProjFromBytes(new Uint8Array([1, 2, 3, 4]))).toThrowError(
      GfxProjError
    );

    // 2. Missing manifest.json
    const missingManifest = zipSync({ 'document.json': strToU8('{}') });
    expect(() => loadGfxProjFromBytes(missingManifest)).toThrowError(
      /manifest\.json/
    );

    // 3. Tampered document.json causing SHA-256 mismatch
    const validDoc = createEmptyDocument('Integrity Test');
    const validZip = unzipSync(saveGfxProjToBytes(validDoc));
    const tamperedDocBytes = strToU8(
      strFromU8(validZip['document.json']).replace('Integrity Test', 'Hacked')
    );
    const tamperedZip = zipSync({
      ...validZip,
      'document.json': tamperedDocBytes,
    });
    expect(() => loadGfxProjFromBytes(tamperedZip)).toThrowError(
      /Integrity check failed/
    );

    // 4. Malformed document.json with valid matching sha256 -> Zod rejection
    const badDoc = {
      ...validDoc,
      nodes: {
        ...validDoc.nodes,
        bad_node: {
          id: 'bad_node',
          type: 'SHAPE',
          // missing required fields & invalid opacity
          opacity: 99,
        },
      },
    };
    const badDocBytes = strToU8(JSON.stringify(badDoc));
    const manifestObj = JSON.parse(strFromU8(validZip['manifest.json']));
    manifestObj.sha256 = sha256Hex(badDocBytes);
    const badZip = zipSync({
      'manifest.json': strToU8(JSON.stringify(manifestObj)),
      'document.json': badDocBytes,
    });
    expect(() => loadGfxProjFromBytes(badZip)).toThrowError(
      /Invalid document\.json schema/
    );

    // 5. Unsupported formatVersion
    const badVersionManifest = { ...manifestObj, formatVersion: '9.9.9' };
    const badVerZip = zipSync({
      'manifest.json': strToU8(JSON.stringify(badVersionManifest)),
      'document.json': badDocBytes,
    });
    expect(() => loadGfxProjFromBytes(badVerZip)).toThrowError(
      /Unsupported \.gfxproj formatVersion/
    );

    // 6. Malformed oplog line
    const goodBytes = unzipSync(saveGfxProjToBytes(validDoc));
    const badOplogZip = zipSync({
      ...goodBytes,
      'history/oplog.ndjson': strToU8('{"tx":{"txId":"bad"}}\n'),
    });
    expect(() => loadGfxProjFromBytes(badOplogZip)).toThrowError(
      /history\/oplog\.ndjson/
    );

    // 7. Path traversal entry
    const traversalZip = zipSync({
      ...goodBytes,
      'assets/../../evil.txt': strToU8('nope'),
    });
    expect(() => loadGfxProjFromBytes(traversalZip)).toThrowError(/Unsafe/);
  });
});

describe('@vector/storage/node atomic disk I/O, RecentDocsStore & WAL', () => {
  it('performs atomic save/load in temp dir with zero leftover .tmp files', async () => {
    const dir = await makeTempDir();
    const filePath = path.join(dir, 'nested', 'project.gfxproj');

    const doc1 = createEmptyDocument('Save V1');
    await saveGfxProjFile(filePath, doc1);

    const doc2 = createEmptyDocument('Save V2');
    await saveGfxProjFile(filePath, doc2);

    const loaded = await loadGfxProjFile(filePath);
    expect(loaded.document.id).toBe(doc2.id);
    expect(loaded.document.metadata.title).toBe('Save V2');

    const entries = await fs.readdir(path.dirname(filePath));
    expect(entries).toEqual(['project.gfxproj']);
  });

  it('manages RecentDocsStore deduplication, ordering, maxEntries, remove & clear', async () => {
    const dir = await makeTempDir();
    const storePath = path.join(dir, 'recent.json');
    const recent = new RecentDocsStore({ filePath: storePath, maxEntries: 3 });

    expect(getDefaultRecentDocsPath()).toMatch(/Vector[\\/]recent\.json$/);
    expect(await recent.list()).toEqual([]);

    await recent.add({
      filePath: path.join(dir, 'a.gfxproj'),
      docId: 'doc_a',
      title: 'Doc A',
      openedAt: '2026-12-30T10:00:00.000Z',
    });
    await recent.add({
      filePath: path.join(dir, 'b.gfxproj'),
      docId: 'doc_b',
      title: 'Doc B',
      openedAt: '2026-12-30T10:01:00.000Z',
    });
    await recent.add({
      filePath: path.join(dir, 'c.gfxproj'),
      docId: 'doc_c',
      title: 'Doc C',
      openedAt: '2026-12-30T10:02:00.000Z',
    });
    // Re-open Doc A (should move to top without duplicating)
    await recent.add({
      filePath: path.join(dir, 'a.gfxproj'),
      docId: 'doc_a',
      title: 'Doc A Renamed',
      openedAt: '2026-12-30T10:03:00.000Z',
    });

    let list = await recent.list();
    expect(list.map((e) => e.docId)).toEqual(['doc_a', 'doc_c', 'doc_b']);
    expect(list[0].title).toBe('Doc A Renamed');

    // Adding a 4th item evicts the oldest ('doc_b')
    await recent.add({
      filePath: path.join(dir, 'd.gfxproj'),
      docId: 'doc_d',
      title: 'Doc D',
    });
    list = await recent.list();
    expect(list.map((e) => e.docId)).toEqual(['doc_d', 'doc_a', 'doc_c']);

    await recent.remove(path.join(dir, 'a.gfxproj'));
    list = await recent.list();
    expect(list.map((e) => e.docId)).toEqual(['doc_d', 'doc_c']);

    await recent.clear();
    expect(await recent.list()).toEqual([]);
  });

  it('recovers WAL transactions and discards corrupted trailing crash line', async () => {
    const dir = await makeTempDir();
    const wal = new WalRecoveryStore(dir);
    const docId = 'doc_wal_1';

    await wal.appendTransaction(docId, {
      txId: 'tx_1',
      actor: 'human',
      label: 'Op 1',
      ops: [],
    });
    await wal.appendTransaction(docId, {
      txId: 'tx_2',
      actor: 'mcp',
      label: 'Op 2',
      ops: [],
    });

    // Simulate crash leaving partial JSON on trailing line
    await fs.writeFile(
      wal.getWalPath(docId),
      `${await fs.readFile(wal.getWalPath(docId), 'utf8')}{"txId":"tx_3","actor":"hum`,
      'utf8'
    );

    const recovered = await wal.replay(docId);
    expect(recovered.discardedTrailingLine).toBe(true);
    expect(recovered.transactions.map((t) => t.txId)).toEqual(['tx_1', 'tx_2']);

    await wal.clear(docId);
    const afterClear = await wal.replay(docId);
    expect(afterClear.transactions).toEqual([]);
    expect(afterClear.discardedTrailingLine).toBe(false);
  });
});

describe('@vector/storage cross-document clipboard (@vector/clipboard/v1)', () => {
  it('serializes subtree + transitive refs and remaps all IDs cleanly across documents', () => {
    const srcStore = new DocumentStore(createEmptyDocument('Source Doc'));
    const srcPageId = srcStore.getState().activePageId;

    // Master component residing on source page outside copied frame
    const masterComp: ComponentNode = {
      ...createBaseNodeFields('COMPONENT', {
        id: 'comp_btn',
        parentId: srcPageId,
        name: 'Primary Button',
        size: { width: 160, height: 48 },
      }),
      componentKey: 'btn.primary.v1',
      description: 'Primary CTA button',
      propertyDefs: {
        label: { type: 'TEXT', defaultValue: 'Submit' },
      },
    };
    const compBg = makeShape('comp_bg', 'comp_btn', 'Button BG');
    compBg.fillStyleId = 'style_accent';
    compBg.boundVariables = {
      width: { type: 'VARIABLE_ALIAS', variableId: 'var_btn_width' },
    };

    // Frame to copy
    const frame: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: 'src_frame',
        parentId: srcPageId,
        name: 'Card Frame',
        transform: [1, 0, 0, 1, 50, 60],
        size: { width: 400, height: 300 },
      }),
      clipContent: true,
      layoutGrids: [],
      isArtboard: false,
      modeOverrides: { col_theme: 'mode_dark' },
    };

    const vecPath: VectorPathNode = {
      ...createBaseNodeFields('VECTOR_PATH', {
        id: 'src_path',
        parentId: 'src_frame',
        name: 'Curve',
      }),
      network: {
        vertices: [
          { id: 'v1', x: 0, y: 0, handleMirroring: 'NONE' },
          { id: 'v2', x: 100, y: 0, handleMirroring: 'NONE' },
        ],
        segments: [{ id: 's1', start: 'v1', end: 'v2' }],
        regions: [],
      },
      fillRule: 'nonzero',
    };

    const pathText: TextNode = {
      ...createBaseNodeFields('TEXT', {
        id: 'src_text',
        parentId: 'src_frame',
        name: 'Curved Label',
      }),
      rawText: 'Hello',
      runs: [
        {
          start: 0,
          end: 5,
          fontFamily: 'Inter',
          fontWeight: 600,
          fontStyle: 'normal',
          fontSize: 16,
          lineHeight: { unit: 'AUTO', value: 0 },
          letterSpacing: { unit: 'PIXELS', value: 0 },
        },
      ],
      boxMode: 'POINT',
      writingMode: 'HORIZONTAL_TB',
      verticalAlign: 'TOP',
      textAlign: 'LEFT',
      pathBind: {
        pathNodeId: 'src_path',
        startOffset: 0.1,
        align: 'CENTER',
      },
    };

    const imgBytes = new Uint8Array([10, 20, 30, 40]);
    const imgNode: ImageNode = {
      ...createBaseNodeFields('IMAGE', {
        id: 'src_img',
        parentId: 'src_frame',
        name: 'Badge Icon',
      }),
      assetId: 'asset_badge',
      scaleMode: 'FIT',
      adjustments: {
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
      },
      printTextures: [],
    };

    const instanceNode: InstanceNode = {
      ...createBaseNodeFields('INSTANCE', {
        id: 'src_inst',
        parentId: 'src_frame',
        name: 'Button Instance',
      }),
      componentId: 'comp_btn',
      overrides: {
        comp_bg: { opacity: 0.85 },
      },
    };

    const setupRes = srcStore.dispatch({
      txId: 'tx_src',
      actor: 'human',
      label: 'Populate source doc',
      ops: [
        {
          op: 'set_variable_collection',
          collection: {
            id: 'col_theme',
            name: 'Theme',
            modes: [
              { modeId: 'mode_light', name: 'Light' },
              { modeId: 'mode_dark', name: 'Dark' },
            ],
            defaultModeId: 'mode_light',
          },
        },
        {
          op: 'set_variable',
          variable: {
            id: 'var_base_color',
            collectionId: 'col_theme',
            name: 'color/base',
            resolvedType: 'COLOR',
            scopes: ['FILL'],
            valuesByMode: {
              mode_light: { r: 0.1, g: 0.3, b: 0.9, a: 1 },
              mode_dark: { r: 0.3, g: 0.6, b: 1.0, a: 1 },
            },
          },
        },
        {
          op: 'set_variable',
          variable: {
            id: 'var_semantic_color',
            collectionId: 'col_theme',
            name: 'color/accent',
            resolvedType: 'COLOR',
            scopes: ['FILL'],
            valuesByMode: {
              mode_light: { type: 'VARIABLE_ALIAS', variableId: 'var_base_color' },
              mode_dark: { type: 'VARIABLE_ALIAS', variableId: 'var_base_color' },
            },
          },
        },
        {
          op: 'set_variable',
          variable: {
            id: 'var_btn_width',
            collectionId: 'col_theme',
            name: 'size/buttonWidth',
            resolvedType: 'FLOAT',
            scopes: ['WIDTH_HEIGHT'],
            valuesByMode: { mode_light: 160, mode_dark: 180 },
          },
        },
        {
          op: 'set_style',
          style: {
            id: 'style_accent',
            name: 'Accent Fill',
            styleType: 'PAINT',
            value: [
              {
                id: 'p_accent',
                type: 'SOLID',
                visible: true,
                opacity: 1,
                blendMode: 'NORMAL',
                color: { r: 0.1, g: 0.3, b: 0.9, a: 1 },
                boundVariableId: 'var_semantic_color',
              },
            ],
          },
        },
        {
          op: 'set_asset',
          asset: {
            id: 'asset_badge',
            mimeType: 'image/png',
            sha256: sha256Hex(imgBytes),
            storage: 'EMBEDDED',
            pathOrArchiveKey: 'assets/asset_badge.png',
            fileName: 'badge.png',
          },
        },
        { op: 'create_node', parentId: srcPageId, node: masterComp },
        { op: 'create_node', parentId: 'comp_btn', node: compBg },
        { op: 'create_node', parentId: srcPageId, node: frame },
        { op: 'create_node', parentId: 'src_frame', node: vecPath },
        { op: 'create_node', parentId: 'src_frame', node: pathText },
        { op: 'create_node', parentId: 'src_frame', node: imgNode },
        { op: 'create_node', parentId: 'src_frame', node: instanceNode },
      ],
    });
    expect(setupRes.ok).toBe(true);

    // Serialize frame + redundant descendant id (should deduplicate rootNodeIds)
    const bundle = serializeClipboardBundle(
      srcStore.getState(),
      ['src_frame', 'src_text'],
      { assetBytes: { asset_badge: imgBytes } }
    );
    expect(bundle.format).toBe(CLIPBOARD_BUNDLE_FORMAT);
    expect(bundle.rootNodeIds).toEqual(['src_frame']);
    expect(Object.keys(bundle.components)).toEqual(['comp_btn']);
    expect(Object.keys(bundle.assets)).toEqual(['asset_badge']);
    expect(Object.keys(bundle.styles)).toEqual(['style_accent']);
    expect(Object.keys(bundle.variables).sort()).toEqual([
      'var_base_color',
      'var_btn_width',
      'var_semantic_color',
    ]);
    expect(Object.keys(bundle.variableCollections)).toEqual(['col_theme']);

    // Prepare a target document that ALREADY has colliding IDs with DIFFERENT definitions
    const dstStore = new DocumentStore(createEmptyDocument('Target Doc'));
    const dstPageId = dstStore.getState().activePageId;
    dstStore.dispatch({
      txId: 'tx_dst_collision',
      actor: 'human',
      label: 'Create colliding resource IDs in target',
      ops: [
        {
          op: 'set_style',
          style: {
            id: 'style_accent',
            name: 'Different Existing Style',
            styleType: 'PAINT',
            value: [],
          },
        },
        {
          op: 'set_variable_collection',
          collection: {
            id: 'col_theme',
            name: 'Different Collection',
            modes: [{ modeId: 'm1', name: 'M1' }],
            defaultModeId: 'm1',
          },
        },
        {
          op: 'set_asset',
          asset: {
            id: 'asset_badge',
            mimeType: 'image/png',
            sha256: 'f'.repeat(64),
            storage: 'EMBEDDED',
            pathOrArchiveKey: 'assets/existing.png',
            fileName: 'existing.png',
          },
        },
      ],
    });

    const pasteRes = pasteClipboardBundle(
      dstStore,
      bundle,
      dstPageId,
      { x: 100, y: 50 }
    );
    expect(pasteRes.ok).toBe(true);
    expect(pasteRes.pastedRootIds).toHaveLength(1);
    expect(pasteRes.importedComponentIds).toHaveLength(1);

    const dstDoc = dstStore.getState();
    const newFrameId = pasteRes.pastedRootIds[0];
    expect(newFrameId).not.toBe('src_frame');

    const newFrame = dstDoc.nodes[newFrameId] as FrameNode;
    expect(newFrame.type).toBe('FRAME');
    expect(newFrame.parentId).toBe(dstPageId);
    // Offset applied to root frame only
    expect(newFrame.transform[4]).toBe(150);
    expect(newFrame.transform[5]).toBe(110);

    // Colliding IDs were cleanly remapped without overwriting target's existing entries
    expect(dstDoc.styles.style_accent.name).toBe('Different Existing Style');
    expect(dstDoc.variableCollections.col_theme.name).toBe('Different Collection');
    expect(dstDoc.assets.asset_badge.fileName).toBe('existing.png');

    const newColId = pasteRes.collectionIdMap.col_theme;
    expect(newColId).not.toBe('col_theme');
    expect(newFrame.modeOverrides?.[newColId]).toBe('mode_dark');

    // Verify all child refs inside pasted frame
    expect(newFrame.childIds).toHaveLength(4);
    const newPathId = pasteRes.idMap.src_path;
    const newTextId = pasteRes.idMap.src_text;
    const newImgId = pasteRes.idMap.src_img;
    const newInstId = pasteRes.idMap.src_inst;

    const newText = dstDoc.nodes[newTextId] as TextNode;
    expect(newText.pathBind?.pathNodeId).toBe(newPathId);
    expect(dstDoc.nodes[newPathId]).toBeDefined();

    const newImg = dstDoc.nodes[newImgId] as ImageNode;
    const newAssetId = pasteRes.assetIdMap.asset_badge;
    expect(newAssetId).not.toBe('asset_badge');
    expect(newImg.assetId).toBe(newAssetId);
    expect(dstDoc.assets[newAssetId].fileName).toBe('badge.png');
    expect(pasteRes.importedAssetBytes[newAssetId]).toEqual(imgBytes);

    const newInst = dstDoc.nodes[newInstId] as InstanceNode;
    const newCompId = pasteRes.componentIdMap.comp_btn;
    const newCompBgId = pasteRes.idMap.comp_bg;
    expect(newCompId).not.toBe('comp_btn');
    expect(newInst.componentId).toBe(newCompId);
    expect(dstDoc.nodes[newCompId]?.type).toBe('COMPONENT');
    expect(dstDoc.componentIds).toContain(newCompId);
    expect(newInst.overrides[newCompBgId]).toEqual({ opacity: 0.85 });

    const newCompBg = dstDoc.nodes[newCompBgId] as ShapeNode;
    const newStyleId = pasteRes.styleIdMap.style_accent;
    expect(newStyleId).not.toBe('style_accent');
    expect(newCompBg.fillStyleId).toBe(newStyleId);
    expect(dstDoc.styles[newStyleId].name).toBe('Accent Fill');

    // Verify VariableAlias chain inside remapped style & variables
    const newSemanticVarId = pasteRes.variableIdMap.var_semantic_color;
    const newBaseVarId = pasteRes.variableIdMap.var_base_color;
    const semanticVar = dstDoc.variables[newSemanticVarId];
    expect(semanticVar.collectionId).toBe(newColId);
    expect(semanticVar.valuesByMode.mode_light).toEqual({
      type: 'VARIABLE_ALIAS',
      variableId: newBaseVarId,
    });

    // Undo & redo paste cleanly
    const undoRes = dstStore.undo();
    expect(undoRes.ok).toBe(true);
    expect(dstStore.getState().nodes[newFrameId]).toBeUndefined();
    expect(dstStore.getState().nodes[newCompId]).toBeUndefined();

    const redoRes = dstStore.redo();
    expect(redoRes.ok).toBe(true);
    expect(dstStore.getState().nodes[newFrameId]).toBeDefined();
    expect(dstStore.getState().nodes[newCompId]).toBeDefined();
  });
});

describe('@vector/storage .gfxproj aiAnnotations roundtrip', () => {
  it('roundtrips documents both without and with metadata.aiAnnotations cleanly', () => {
    // 1. Legacy/default document without aiAnnotations
    const storeWithout = new DocumentStore(createEmptyDocument('No Pins'));
    const bytesWithout = saveGfxProjToBytes(storeWithout.getState());
    const loadedWithout = loadGfxProjFromBytes(bytesWithout);
    expect(loadedWithout.document.metadata.aiAnnotations).toBeUndefined();
    expect(loadedWithout.document).toEqual(storeWithout.getState());

    // 2. Document with populated aiAnnotations
    const storeWith = new DocumentStore(createEmptyDocument('With Pins'));
    const pageId = storeWith.getState().activePageId;
    const rect = makeShape('rect_pin', pageId, 'CTA Button');
    const pinOpen = {
      id: 'pin_open_1',
      nodeId: 'rect_pin',
      pageId,
      prompt: 'Increase contrast and padding',
      status: 'open' as const,
      author: 'human' as const,
      anchorOffset: { x: 1, y: 0 },
      createdAt: '2027-01-01T00:00:00.000Z',
      updatedAt: '2027-01-01T00:00:00.000Z',
    };
    const pinResolved = {
      id: 'pin_res_2',
      nodeId: 'rect_pin',
      pageId,
      prompt: 'Round corners to 12px',
      status: 'resolved' as const,
      author: 'mcp' as const,
      createdAt: '2027-01-01T00:00:00.000Z',
      updatedAt: '2027-01-01T00:05:00.000Z',
      resolvedAt: '2027-01-01T00:05:00.000Z',
      resolvedBy: 'mcp',
      resolutionNote: 'Updated cornerRadii',
      txId: 'tx_fix',
    };
    const tx = storeWith.dispatch({
      txId: 'tx_pins',
      actor: 'human',
      label: 'Add shape and pins',
      ops: [
        { op: 'create_node', parentId: pageId, node: rect },
        { op: 'set_metadata', patch: { aiAnnotations: [pinOpen, pinResolved] } },
      ],
    });
    expect(tx.ok).toBe(true);

    const bytesWith = saveGfxProjToBytes(storeWith.getState());
    const loadedWith = loadGfxProjFromBytes(bytesWith);
    expect(loadedWith.document).toEqual(storeWith.getState());
    expect(loadedWith.document.metadata.aiAnnotations).toEqual([pinOpen, pinResolved]);

    // 3. Document with empty aiAnnotations: []
    const storeEmpty = new DocumentStore(createEmptyDocument('Empty Pins'));
    storeEmpty.dispatch({
      txId: 'tx_empty_pins',
      actor: 'human',
      label: 'Clear pins',
      ops: [{ op: 'set_metadata', patch: { aiAnnotations: [] } }],
    });
    const loadedEmpty = loadGfxProjFromBytes(saveGfxProjToBytes(storeEmpty.getState()));
    expect(loadedEmpty.document.metadata.aiAnnotations).toEqual([]);
  });
});
