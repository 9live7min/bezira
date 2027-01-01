import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createBaseNodeFields,
  createEmptyDocument,
  createNodeId,
  DocumentStore,
  validateDocumentState,
  type FrameNode,
  type ImageNode,
  type ShapeNode,
} from '../../packages/core-doc/dist/index.js';
import {
  createManualSnapshot,
  GFXPROJ_FORMAT_VERSION,
  loadGfxProjFromBytes,
  migrateProjectFormat,
  packageProjectAssets,
  restoreSnapshotToStore,
  sha256Hex,
} from '../../packages/storage/dist/index.js';
import {
  AutoBackupStore,
  loadGfxProjFile,
  saveGfxProjFile,
  WalRecoveryStore,
} from '../../packages/storage/dist/node-fs.js';
import {
  DaemonClientProxy,
  VectorDaemonServer,
} from '../../packages/mcp-server/dist/index.js';
import { MONOREPO_ROOT } from '../p3/helpers.js';

const storageRequire = createRequire(
  path.join(MONOREPO_ROOT, 'packages', 'storage', 'package.json')
);
const { strToU8, zipSync } = storageRequire('fflate') as typeof import('fflate');

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('Test J — Project Reliability, Migration, WAL Crash Recovery, Backups & Daemon Fallback', () => {
  it('roundtrips .gfxproj with packaged assets and migrates legacy 0.9.0 format to 1.0.0', async () => {
    const dir = await makeTempDir('vector-test-j-pkg-');
    const doc = createEmptyDocument('Test J Packaging');
    const pageId = doc.activePageId;
    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);

    const imgNode: ImageNode = {
      ...createBaseNodeFields('IMAGE', {
        id: 'img_j1',
        parentId: pageId,
        name: 'Hero Photo',
        size: { width: 320, height: 240 },
      }),
      assetId: 'asset_hero',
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
    doc.nodes[pageId]!.childIds.push(imgNode.id);
    doc.nodes[imgNode.id] = imgNode;
    doc.assets.asset_hero = {
      id: 'asset_hero',
      mimeType: 'image/png',
      sha256: '0'.repeat(64),
      storage: 'EXTERNAL',
      pathOrArchiveKey: 'C:/external/hero.png',
      fileName: 'hero.png',
    };

    const packaged = packageProjectAssets(
      doc,
      { asset_hero: fakePng },
      { embedExternal: true, pruneUnused: true }
    );
    expect(packaged.packagedAssetIds).toEqual(['asset_hero']);
    expect(packaged.document.assets.asset_hero?.storage).toBe('EMBEDDED');
    expect(packaged.document.assets.asset_hero?.sha256).toBe(sha256Hex(fakePng));

    const projPath = path.join(dir, 'packaged.gfxproj');
    await saveGfxProjFile(projPath, packaged.document, {
      assets: packaged.assets,
    });
    const loaded = await loadGfxProjFile(projPath);
    expect(loaded.document.nodes.img_j1?.name).toBe('Hero Photo');
    expect(loaded.assets.asset_hero).toEqual(fakePng);

    // 0.9.0 -> 1.0.0 migration both direct and via loadGfxProjFromBytes
    const rawManifest: Record<string, unknown> = {
      formatVersion: '0.9.0',
      docId: 'doc_090',
      title: 'Legacy 0.9 Doc',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
      activePageId: 'page_1',
    };
    const rawDocument: Record<string, unknown> = {
      id: 'doc_090',
      formatVersion: '0.9.0',
      version: 2,
      activePageId: 'page_1',
      pageIds: ['page_1'],
      nodes: {
        doc_090: {
          id: 'doc_090',
          type: 'DOCUMENT',
          name: 'Legacy 0.9 Doc',
          parentId: null,
          childIds: ['page_1'],
          formatVersion: '0.9.0',
          version: 2,
          activePageId: 'page_1',
          pageIds: ['page_1'],
        },
        page_1: {
          id: 'page_1',
          type: 'PAGE',
          name: 'Page 1',
          parentId: 'doc_090',
          childIds: ['frame_1'],
        },
        frame_1: {
          id: 'frame_1',
          type: 'FRAME',
          name: 'Legacy Frame',
          parentId: 'page_1',
          childIds: ['rect_1'],
          x: 24,
          y: 48,
          size: { width: 300, height: 180 },
          autoLayout: { mode: 'HORIZONTAL', itemSpacing: 8 },
        },
        rect_1: {
          id: 'rect_1',
          type: 'SHAPE',
          shapeKind: 'RECTANGLE',
          name: 'Legacy Child',
          parentId: 'frame_1',
          childIds: [],
          layoutGrow: 1,
          layoutAlign: 'STRETCH',
          size: { width: 80, height: 40 },
        },
      },
      metadata: {
        title: 'Legacy 0.9 Doc',
        units: 'px',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z',
      },
    };

    const migrated = migrateProjectFormat(rawManifest, rawDocument);
    expect(migrated.migratedFrom).toBe('0.9.0');
    expect(migrated.manifest.formatVersion).toBe(GFXPROJ_FORMAT_VERSION);
    expect(validateDocumentState(migrated.document).success).toBe(true);
    expect((migrated.document.nodes.frame_1 as FrameNode).transform).toEqual([
      1, 0, 0, 1, 24, 48,
    ]);
    expect(
      (migrated.document.nodes.rect_1 as ShapeNode).layoutSizingHorizontal
    ).toBe('FILL');

    const docBytes = strToU8(JSON.stringify(rawDocument));
    rawManifest.sha256 = sha256Hex(docBytes);
    const legacyZip = zipSync({
      'manifest.json': strToU8(JSON.stringify(rawManifest)),
      'document.json': docBytes,
    });
    const loadedLegacy = loadGfxProjFromBytes(legacyZip);
    expect(loadedLegacy.migratedFrom).toBe('0.9.0');
    expect(loadedLegacy.document.formatVersion).toBe('1.0.0');
  });

  it('recovers valid transactions from WAL while discarding corrupted truncated tail NDJSON line', async () => {
    const dir = await makeTempDir('vector-test-j-wal-');
    const wal = new WalRecoveryStore(dir);
    const doc = createEmptyDocument('WAL Crash');
    const store = new DocumentStore(doc);
    const pageId = doc.activePageId;

    const r1: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: createNodeId(),
        parentId: pageId,
        name: 'WalRect1',
        size: { width: 100, height: 60 },
      }),
      shapeKind: 'RECTANGLE',
    };
    const r2: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: createNodeId(),
        parentId: pageId,
        name: 'WalRect2',
        size: { width: 80, height: 80 },
      }),
      shapeKind: 'ELLIPSE',
    };

    const tx1 = {
      txId: createNodeId(),
      actor: 'human' as const,
      label: 'Create WalRect1',
      ops: [{ op: 'create_node' as const, parentId: pageId, node: r1 }],
    };
    const tx2 = {
      txId: createNodeId(),
      actor: 'mcp' as const,
      label: 'Create WalRect2',
      ops: [{ op: 'create_node' as const, parentId: pageId, node: r2 }],
    };

    await wal.appendTransaction(doc.id, tx1);
    await wal.appendTransaction(doc.id, tx2);

    // Simulate power loss mid-write: append truncated/corrupted NDJSON tail line
    await fs.appendFile(
      wal.getWalPath(doc.id),
      '{"txId":"corrupt_partial","actor":"human","ops":[{"op":"create_node"',
      'utf8'
    );

    const replay = await wal.replay(doc.id);
    expect(replay.discardedTrailingLine).toBe(true);
    expect(replay.transactions).toHaveLength(2);

    for (const tx of replay.transactions) {
      expect(store.dispatch(tx).ok).toBe(true);
    }
    expect(store.getNode(r1.id)?.name).toBe('WalRect1');
    expect(store.getNode(r2.id)?.name).toBe('WalRect2');

    await wal.clear(doc.id);
    const afterClear = await wal.replay(doc.id);
    expect(afterClear.transactions).toHaveLength(0);
    expect(afterClear.discardedTrailingLine).toBe(false);
  });

  it('rotates AutoBackupStore backups (maxBackups) and restores manual snapshots with Undo', async () => {
    const dir = await makeTempDir('vector-test-j-backup-');
    const backups = new AutoBackupStore({ backupDir: dir, maxBackups: 3 });

    const store = new DocumentStore(createEmptyDocument('Backup + Snap'));
    const docId = store.getState().id;
    const pageId = store.getState().activePageId;

    // Create 5 backups -> only newest 3 kept
    for (let i = 1; i <= 5; i += 1) {
      store.dispatch({
        txId: `tx_bk_${i}`,
        actor: 'human',
        label: `Backup Step ${i}`,
        ops: [{ op: 'set_metadata', patch: { title: `Title v${i}` } }],
      });
      await backups.createBackup(store.getState(), {
        timestamp: new Date(Date.UTC(2026, 11, 30, 15, 0, i)),
      });
    }

    const listed = await backups.listBackups(docId);
    expect(listed).toHaveLength(3);
    const restoredBackup = await backups.restoreBackup(listed[0]!.backupPath);
    expect(restoredBackup.document.metadata.title).toBe('Title v5');

    // Manual snapshot + destructive change + restore + undo
    const keepShape: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'snap_keep',
        parentId: pageId,
        name: 'Snapshot Keep',
      }),
      shapeKind: 'RECTANGLE',
    };
    store.dispatch({
      txId: createNodeId(),
      actor: 'human',
      label: 'Add Keep Shape',
      ops: [{ op: 'create_node', parentId: pageId, node: keepShape }],
    });
    const snap = createManualSnapshot(store.getState(), 'Clean Milestone');

    store.dispatch({
      txId: createNodeId(),
      actor: 'mcp',
      label: 'Delete Keep Shape',
      ops: [{ op: 'delete_node', nodeId: keepShape.id }],
    });
    expect(store.getNode(keepShape.id)).toBeUndefined();

    const restoreRes = restoreSnapshotToStore(store, snap);
    expect(restoreRes.ok).toBe(true);
    expect(store.getNode(keepShape.id)?.name).toBe('Snapshot Keep');

    expect(store.undo().ok).toBe(true);
    expect(store.getNode(keepShape.id)).toBeUndefined();
    expect(store.redo().ok).toBe(true);
    expect(store.getNode(keepShape.id)?.name).toBe('Snapshot Keep');
  });

  it('gracefully falls back DaemonClientProxy to local store when daemon disconnects mid-session', async () => {
    const dir = await makeTempDir('vector-test-j-proxy-');
    const runtimeFile = path.join(dir, 'runtime.json');
    const daemon = new VectorDaemonServer({
      host: '127.0.0.1',
      port: 0,
      runtimeFilePath: runtimeFile,
      writeDiscoveryFile: true,
      allowedOutputDirs: [dir],
    });
    const proxy = new DaemonClientProxy({
      runtimeFilePath: runtimeFile,
      connectTimeoutMs: 2000,
      rpcTimeoutMs: 2000,
    });

    try {
      await daemon.start();
      const connected = await proxy.connect();
      expect(connected).toBe(true);
      expect(proxy.isLiveDaemonConnected()).toBe(true);

      const docId = proxy.getActiveDocId();
      const pageId = proxy.getDocumentState(docId).activePageId;

      const node1: ShapeNode = {
        ...createBaseNodeFields('SHAPE', {
          id: 'proxy_n1',
          parentId: pageId,
          name: 'Online Shape',
          size: { width: 100, height: 100 },
        }),
        shapeKind: 'RECTANGLE',
      };
      const onlineRes = await proxy.dispatch({
        txId: createNodeId(),
        actor: 'mcp',
        label: 'Online Create',
        ops: [{ op: 'create_node', parentId: pageId, node: node1 }],
      });
      expect(onlineRes.ok).toBe(true);
      expect(daemon.getDocumentState(docId).nodes.proxy_n1).toBeDefined();

      // Kill daemon abruptly mid-session
      await daemon.stop();
      // Give WS close event a moment to propagate
      await new Promise((r) => setTimeout(r, 100));
      expect(proxy.isLiveDaemonConnected()).toBe(false);

      // Proxy must continue operating locally without crashing
      const node2: ShapeNode = {
        ...createBaseNodeFields('SHAPE', {
          id: 'proxy_n2',
          parentId: pageId,
          name: 'Offline Fallback Shape',
          size: { width: 90, height: 90 },
        }),
        shapeKind: 'ELLIPSE',
      };
      const fallbackRes = await proxy.dispatch({
        txId: createNodeId(),
        actor: 'mcp',
        label: 'Offline Local Fallback Create',
        ops: [{ op: 'create_node', parentId: pageId, node: node2 }],
      });
      expect(fallbackRes.ok).toBe(true);
      expect(proxy.getDocumentState(docId).nodes.proxy_n1).toBeDefined();
      expect(proxy.getDocumentState(docId).nodes.proxy_n2).toBeDefined();

      const undoFallback = await proxy.undo(docId);
      expect(undoFallback.ok).toBe(true);
      expect(proxy.getDocumentState(docId).nodes.proxy_n2).toBeUndefined();
    } finally {
      proxy.close();
      await daemon.stop().catch(() => {});
    }
  });
});
