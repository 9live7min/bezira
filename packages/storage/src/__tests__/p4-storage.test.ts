import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { strToU8, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createBaseNodeFields,
  createEmptyDocument,
  DocumentStore,
  validateDocumentState,
  type FrameNode,
  type ImageNode,
  type ShapeNode,
} from '@vector/core-doc';
import {
  createManualSnapshot,
  GFXPROJ_FORMAT_VERSION,
  GfxProjError,
  loadGfxProjFromBytes,
  migrateProjectFormat,
  packageProjectAssets,
  restoreSnapshotToStore,
  sha256Hex,
} from '../index.js';
import {
  AutoBackupStore,
  loadGfxProjFile,
  saveGfxProjFile,
  WalRecoveryStore,
} from '../node-fs.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-p4-storage-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

function makeLegacy090Project() {
  const rawManifest: Record<string, unknown> = {
    formatVersion: '0.9.0',
    docId: 'doc_legacy_1',
    title: 'Legacy 0.9 Poster',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    activePageId: 'page_1',
  };

  // Intentionally omit variableCollections, styles, assets, componentIds,
  // transformOrigin, layoutSizingHorizontal/Vertical, and use legacy x/y & layoutGrow.
  const rawDocument: Record<string, unknown> = {
    id: 'doc_legacy_1',
    formatVersion: '0.9.0',
    version: 3,
    activePageId: 'page_1',
    pageIds: ['page_1'],
    nodes: {
      doc_legacy_1: {
        id: 'doc_legacy_1',
        type: 'DOCUMENT',
        name: 'Legacy 0.9 Poster',
        parentId: null,
        childIds: ['page_1'],
        formatVersion: '0.9.0',
        version: 3,
        activePageId: 'page_1',
        pageIds: ['page_1'],
      },
      page_1: {
        id: 'page_1',
        type: 'PAGE',
        name: 'Page 1',
        parentId: 'doc_legacy_1',
        childIds: ['frame_1'],
      },
      frame_1: {
        id: 'frame_1',
        type: 'FRAME',
        name: 'AutoLayout Card',
        parentId: 'page_1',
        childIds: ['rect_1'],
        x: 40,
        y: 80,
        size: { width: 320, height: 200 },
        autoLayout: {
          mode: 'HORIZONTAL',
          itemSpacing: 12,
        },
      },
      rect_1: {
        id: 'rect_1',
        type: 'SHAPE',
        shapeKind: 'RECTANGLE',
        name: 'Flexible Child',
        parentId: 'frame_1',
        childIds: [],
        layoutGrow: 1,
        layoutAlign: 'STRETCH',
        size: { width: 100, height: 60 },
      },
    },
    metadata: {
      title: 'Legacy 0.9 Poster',
      units: 'px',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    },
  };

  return { rawManifest, rawDocument };
}

describe('@vector/storage P4 migration & browser safety', () => {
  it('keeps migration module free of node:* imports', async () => {
    const distDir = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../dist'
    );
    const migrationJs = await fs.readFile(
      path.join(distDir, 'migration.js'),
      'utf8'
    );
    expect(migrationJs).not.toMatch(/['"]node:/);
  });

  it('migrates legacy 0.9.0 project format to 1.0.0 and passes Zod validation', () => {
    const { rawManifest, rawDocument } = makeLegacy090Project();
    const migrated = migrateProjectFormat(rawManifest, rawDocument);

    expect(migrated.migratedFrom).toBe('0.9.0');
    expect(migrated.manifest.formatVersion).toBe(GFXPROJ_FORMAT_VERSION);
    expect(migrated.document.formatVersion).toBe(GFXPROJ_FORMAT_VERSION);
    expect(migrated.notes.length).toBeGreaterThan(0);

    const zodResult = validateDocumentState(migrated.document);
    expect(zodResult.success).toBe(true);

    expect(migrated.document.styles).toEqual({});
    expect(migrated.document.variableCollections).toEqual({});
    expect(migrated.document.variables).toEqual({});
    expect(migrated.document.assets).toEqual({});

    const frame = migrated.document.nodes.frame_1 as FrameNode;
    expect(frame.transform).toEqual([1, 0, 0, 1, 40, 80]);
    expect(frame.transformOrigin).toEqual({ x: 0.5, y: 0.5 });
    expect(frame.autoLayout?.mode).toBe('HORIZONTAL');
    expect(frame.autoLayout?.itemSpacing).toBe(12);

    const rect = migrated.document.nodes.rect_1 as ShapeNode;
    expect(rect.layoutSizingHorizontal).toBe('FILL');
    expect(rect.layoutSizingVertical).toBe('FILL');
    expect(rect.transformOrigin).toEqual({ x: 0.5, y: 0.5 });
  });

  it('integrates 0.9.x migration seamlessly inside loadGfxProjFromBytes', () => {
    const { rawManifest, rawDocument } = makeLegacy090Project();
    const docBytes = strToU8(JSON.stringify(rawDocument));
    rawManifest.sha256 = sha256Hex(docBytes);

    const legacyZip = zipSync({
      'manifest.json': strToU8(JSON.stringify(rawManifest)),
      'document.json': docBytes,
    });

    const loaded = loadGfxProjFromBytes(legacyZip);
    expect(loaded.migratedFrom).toBe('0.9.0');
    expect(loaded.migrationNotes?.length).toBeGreaterThan(0);
    expect(loaded.manifest.formatVersion).toBe('1.0.0');
    expect(loaded.document.formatVersion).toBe('1.0.0');
    expect(loaded.document.nodes.rect_1.layoutSizingHorizontal).toBe('FILL');

    // Tampered legacy archive still fails checksum check
    const tamperedZip = zipSync({
      'manifest.json': strToU8(JSON.stringify(rawManifest)),
      'document.json': strToU8(
        JSON.stringify({ ...rawDocument, version: 999 })
      ),
    });
    expect(() => loadGfxProjFromBytes(tamperedZip)).toThrowError(GfxProjError);
  });
});

describe('@vector/storage P4 snapshots & asset packaging', () => {
  it('creates manual snapshots and restores atomically with full undo/redo recoverability', () => {
    const store = new DocumentStore(createEmptyDocument('Snapshot Doc'));
    const page1 = store.getState().activePageId;

    const rect1: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'rect_v1',
        parentId: page1,
        name: 'V1 Rect',
        size: { width: 150, height: 90 },
      }),
      shapeKind: 'RECTANGLE',
    };

    store.dispatch({
      txId: 'tx_v1',
      actor: 'human',
      label: 'Create V1 rect',
      ops: [
        { op: 'create_node', parentId: page1, node: rect1 },
        {
          op: 'set_style',
          style: {
            id: 'style_v1',
            name: 'Brand Blue',
            styleType: 'PAINT',
            value: [],
          },
        },
      ],
    });

    const snap = createManualSnapshot(store.getState(), 'Before Experiment', {
      author: 'alice',
      createdAt: '2026-12-30T14:00:00.000Z',
    });
    expect(snap.author).toBe('alice');
    expect(snap.label).toBe('Before Experiment');
    expect(snap.document.nodes.rect_v1).toBeDefined();

    // Mutate document extensively after snapshot (add page 2, delete rect_v1, add rect_v2)
    store.dispatch({
      txId: 'tx_v2',
      actor: 'mcp',
      label: 'Mutate after snapshot',
      ops: [
        { op: 'delete_node', nodeId: 'rect_v1' },
        { op: 'delete_style', styleId: 'style_v1' },
        {
          op: 'create_node',
          parentId: store.getState().id,
          node: {
            ...createBaseNodeFields('PAGE', {
              id: 'page_2',
              parentId: store.getState().id,
              name: 'Page 2',
              blendMode: 'PASS_THROUGH',
              size: { width: 0, height: 0 },
            }),
            guides: [],
            layoutGridVisible: true,
            background: { r: 0.2, g: 0.2, b: 0.2, a: 1 },
          },
        },
        {
          op: 'update_node',
          nodeId: store.getState().id,
          patch: { activePageId: 'page_2' },
        },
        {
          op: 'create_node',
          parentId: 'page_2',
          node: {
            ...createBaseNodeFields('SHAPE', {
              id: 'rect_v2',
              parentId: 'page_2',
              name: 'V2 Rect',
            }),
            shapeKind: 'ELLIPSE',
          },
        },
        {
          op: 'set_metadata',
          patch: { title: 'Mutated Title' },
        },
      ],
    });

    expect(store.getState().activePageId).toBe('page_2');
    expect(store.getState().nodes.rect_v1).toBeUndefined();
    expect(store.getState().nodes.rect_v2).toBeDefined();

    // Restore snapshot atomically via transaction
    const restoreRes = restoreSnapshotToStore(store, snap);
    expect(restoreRes.ok).toBe(true);
    expect(store.getState().activePageId).toBe(page1);
    expect(store.getState().pageIds).toEqual([page1]);
    expect(store.getState().nodes.rect_v1).toBeDefined();
    expect(store.getState().nodes.rect_v2).toBeUndefined();
    expect(store.getState().nodes.page_2).toBeUndefined();
    expect(store.getState().styles.style_v1).toBeDefined();
    expect(store.getState().metadata.title).toBe('Snapshot Doc');

    // Snapshot restore itself is undoable / recoverable
    const undoRes = store.undo();
    expect(undoRes.ok).toBe(true);
    expect(store.getState().activePageId).toBe('page_2');
    expect(store.getState().nodes.rect_v1).toBeUndefined();
    expect(store.getState().nodes.rect_v2).toBeDefined();
    expect(store.getState().metadata.title).toBe('Mutated Title');

    const redoRes = store.redo();
    expect(redoRes.ok).toBe(true);
    expect(store.getState().activePageId).toBe(page1);
    expect(store.getState().nodes.rect_v1).toBeDefined();
  });

  it('packages project assets and embeds external assets when requested', () => {
    const doc = createEmptyDocument('Asset Pkg');
    const pageId = doc.activePageId;
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 11, 22, 33]);

    const imgNode: ImageNode = {
      ...createBaseNodeFields('IMAGE', {
        id: 'img_ext',
        parentId: pageId,
        name: 'Linked Photo',
      }),
      assetId: 'asset_ext',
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
    doc.nodes[pageId].childIds.push('img_ext');
    doc.nodes.img_ext = imgNode;
    doc.assets.asset_ext = {
      id: 'asset_ext',
      mimeType: 'image/png',
      sha256: '0'.repeat(64),
      storage: 'EXTERNAL',
      pathOrArchiveKey: 'C:/photos/linked.png',
      fileName: 'linked.png',
    };
    doc.assets.asset_missing = {
      id: 'asset_missing',
      mimeType: 'image/jpeg',
      sha256: '1'.repeat(64),
      storage: 'EXTERNAL',
      pathOrArchiveKey: 'C:/photos/missing.jpg',
      fileName: 'missing.jpg',
    };

    const packaged = packageProjectAssets(
      doc,
      { asset_ext: pngBytes },
      { embedExternal: true, pruneUnused: false }
    );

    expect(packaged.packagedAssetIds).toEqual(['asset_ext']);
    expect(packaged.missingExternalAssetIds).toEqual(['asset_missing']);
    expect(packaged.unreferencedAssetIds).toEqual(['asset_missing']);
    expect(packaged.document.assets.asset_ext.storage).toBe('EMBEDDED');
    expect(packaged.document.assets.asset_ext.sha256).toBe(sha256Hex(pngBytes));
    expect(packaged.document.assets.asset_ext.pathOrArchiveKey).toBe(
      'assets/asset_ext.png'
    );
    expect(packaged.assets.asset_ext).toEqual(pngBytes);
  });
});

describe('@vector/storage/node AutoBackupStore & WAL crash fallback', () => {
  it('rotates backups beyond maxBackups and restores latest backup', async () => {
    const dir = await makeTempDir();
    const backups = new AutoBackupStore({ backupDir: dir, maxBackups: 3 });

    const store = new DocumentStore(createEmptyDocument('Backup Test'));
    const docId = store.getState().id;

    for (let i = 1; i <= 5; i += 1) {
      store.dispatch({
        txId: `tx_b_${i}`,
        actor: 'human',
        label: `Version ${i}`,
        ops: [
          {
            op: 'set_metadata',
            patch: { title: `Backup Title ${i}` },
          },
        ],
      });
      await backups.createBackup(store.getState(), {
        timestamp: new Date(Date.UTC(2026, 11, 30, 14, 0, i)),
      });
    }

    const listed = await backups.listBackups(docId);
    expect(listed).toHaveLength(3);
    expect(listed[0].fileName).toMatch(/^backup-2026-12-30T14-00-05/);
    expect(listed[2].fileName).toMatch(/^backup-2026-12-30T14-00-03/);

    const restored = await backups.restoreBackup(listed[0].backupPath);
    expect(restored.document.metadata.title).toBe('Backup Title 5');
    expect(restored.document.version).toBe(5);
  });

  it('recovers from corrupt primary .gfxproj via AutoBackupStore fallback + WAL replay', async () => {
    const dir = await makeTempDir();
    const projectPath = path.join(dir, 'poster.gfxproj');
    const backups = new AutoBackupStore({
      backupDir: path.join(dir, 'backups'),
      maxBackups: 5,
    });
    const wal = new WalRecoveryStore(path.join(dir, 'recovery'));

    const store = new DocumentStore(createEmptyDocument('Crash Safe Poster'));
    const pageId = store.getState().activePageId;

    // v1 saved cleanly to primary file and auto-backup
    const tx1 = {
      txId: 'tx_1',
      actor: 'human' as const,
      label: 'Create base frame',
      ops: [
        {
          op: 'create_node' as const,
          parentId: pageId,
          node: {
            ...createBaseNodeFields('SHAPE', {
              id: 'shape_base',
              parentId: pageId,
              name: 'Base',
            }),
            shapeKind: 'RECTANGLE' as const,
          },
        },
      ],
    };
    expect(store.dispatch(tx1).ok).toBe(true);
    await saveGfxProjFile(projectPath, store.getState());
    await backups.createBackup(store.getState());

    // Subsequent edits logged to WAL before crash
    const tx2 = {
      txId: 'tx_2',
      actor: 'mcp' as const,
      label: 'Add overlay shape',
      ops: [
        {
          op: 'create_node' as const,
          parentId: pageId,
          node: {
            ...createBaseNodeFields('SHAPE', {
              id: 'shape_wal_1',
              parentId: pageId,
              name: 'WAL Shape 1',
            }),
            shapeKind: 'ELLIPSE' as const,
          },
        },
      ],
    };
    expect(store.dispatch(tx2).ok).toBe(true);
    await wal.appendTransaction(store.getState().id, tx2);

    const tx3 = {
      txId: 'tx_3',
      actor: 'human' as const,
      label: 'Rename doc',
      ops: [
        {
          op: 'set_metadata' as const,
          patch: { title: 'Recovered Poster V3' },
        },
      ],
    };
    expect(store.dispatch(tx3).ok).toBe(true);
    await wal.appendTransaction(store.getState().id, tx3);

    // Simulate crash: primary file is truncated/corrupted, and WAL has partial trailing line
    await fs.writeFile(projectPath, new Uint8Array([0x50, 0x4b, 0x00, 0xff]));
    await fs.writeFile(
      wal.getWalPath(store.getState().id),
      `${await fs.readFile(wal.getWalPath(store.getState().id), 'utf8')}{"txId":"tx_4_corrupt"`,
      'utf8'
    );

    // Recovery flow: primary load fails -> fallback to latest AutoBackup -> replay WAL
    await expect(loadGfxProjFile(projectPath)).rejects.toThrowError(GfxProjError);

    const docBackups = await backups.listBackups(store.getState().id);
    expect(docBackups).toHaveLength(1);
    const baseState = await backups.restoreBackup(docBackups[0].backupPath);
    const recoveredStore = new DocumentStore(baseState.document);

    const walReplay = await wal.replay(store.getState().id);
    expect(walReplay.discardedTrailingLine).toBe(true);
    expect(walReplay.transactions.map((t) => t.txId)).toEqual(['tx_2', 'tx_3']);

    for (const tx of walReplay.transactions) {
      const res = recoveredStore.dispatch(tx);
      expect(res.ok).toBe(true);
    }

    expect(recoveredStore.getState().nodes.shape_base).toBeDefined();
    expect(recoveredStore.getState().nodes.shape_wal_1).toBeDefined();
    expect(recoveredStore.getState().metadata.title).toBe('Recovered Poster V3');
    expect(recoveredStore.getVersion()).toBe(3);
  });
});
