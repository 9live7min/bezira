import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createEmptyDocument, DocumentStore } from '@vector/core-doc';
import {
  API_COMPATIBILITY_VERSION,
  assertCompatibleManifest,
  buildPlugin,
  createIframeUiBridge,
  devWatchPlugin,
  packPlugin,
  PLUGIN_IFRAME_SANDBOX,
  PluginManager,
  PluginSandboxHost,
  unpackPlugin,
  validatePluginManifest,
} from '../index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const PLUGINS_DIR = path.join(REPO_ROOT, 'plugins');

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createStoreWithSampleArtboard(): {
  store: DocumentStore;
  pageId: string;
} {
  const store = new DocumentStore(createEmptyDocument('Plugin Test Doc'));
  const doc = store.getState();
  return { store, pageId: doc.activePageId };
}

it('uses the active store for every plugin command, including custom timeouts', async () => {
  const first = new DocumentStore(createEmptyDocument('First'));
  const second = new DocumentStore(createEmptyDocument('Second'));
  let active = first;
  const manager = new PluginManager({ getStore: () => active });
  manager.installFromManifest({
    id: 'test.active-store', name: 'Active store', version: '1.0.0',
    description: 'Creates a rectangle', author: 'Test',
    apiVersion: '1.0', entry: 'dist/index.js', permissions: ['doc:read', 'doc:write'],
  }, `var __VectorPluginModule = { run: function() {
    vector.createShape({ shapeKind: "RECTANGLE", width: 50, height: 50 });
  }};`);
  expect((await manager.runPluginCommand('test.active-store')).ok).toBe(true);
  active = second;
  expect((await manager.runPluginCommand('test.active-store')).ok).toBe(true);
  expect((await manager.runPluginCommand('test.active-store', 'default', {}, { timeoutMs: 1000 })).ok).toBe(true);
  expect(first.getVersion()).toBe(1);
  expect(second.getVersion()).toBe(2);
  expect(() => new PluginManager({})).toThrow(/store or getStore/);
});

describe('@vector/plugin-sdk manifest validation & API compatibility', () => {
  it('validates a well-formed manifest with apiVersion 1.0', () => {
    const res = validatePluginManifest({
      id: 'acme.grid-helper',
      name: 'Grid Helper',
      version: '1.2.3',
      apiVersion: API_COMPATIBILITY_VERSION,
      description: 'Creates layout grids.',
      author: 'Acme',
      entry: 'dist/index.js',
      ui: 'ui/index.html',
      permissions: ['doc:read', 'doc:write'],
      icon: 'icon.svg',
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.manifest.id).toBe('acme.grid-helper');
      expect(res.manifest.apiVersion).toBe('1.0');
    }
  });

  it('rejects incompatible apiVersion with API_INCOMPATIBLE', () => {
    const res = validatePluginManifest({
      id: 'acme.future-plugin',
      name: 'Future Plugin',
      version: '1.0.0',
      apiVersion: '2.0',
      description: 'Requires v2',
      author: 'Acme',
      entry: 'dist/index.js',
      permissions: ['doc:read'],
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('API_INCOMPATIBLE');
    }
    expect(() =>
      assertCompatibleManifest({
        id: 'acme.future-plugin',
        name: 'Future Plugin',
        version: '1.0.0',
        apiVersion: '2.0',
        description: 'Requires v2',
        author: 'Acme',
        entry: 'dist/index.js',
        permissions: ['doc:read'],
      })
    ).toThrow(/API_INCOMPATIBLE/);
  });

  it('rejects invalid semver, invalid permissions, and duplicate permissions', () => {
    const badSemver = validatePluginManifest({
      id: 'acme.bad',
      name: 'Bad',
      version: 'latest',
      apiVersion: '1.0',
      description: 'Bad version',
      author: 'Acme',
      entry: 'dist/index.js',
      permissions: ['doc:read'],
    });
    expect(badSemver.ok).toBe(false);

    const dupPerms = validatePluginManifest({
      id: 'acme.dup',
      name: 'Dup',
      version: '1.0.0',
      apiVersion: '1.0',
      description: 'Duplicate perms',
      author: 'Acme',
      entry: 'dist/index.js',
      permissions: ['doc:read', 'doc:read'],
    });
    expect(dupPerms.ok).toBe(false);
  });
});

describe('@vector/plugin-sdk permission enforcement & QuickJS sandbox isolation', () => {
  it('blocks write, storage, export, and ui calls for read-only plugin with PERMISSION_DENIED and leaves DocumentStore untouched', async () => {
    const { store } = createStoreWithSampleArtboard();
    const initialVersion = store.getVersion();
    const initialNodeCount = Object.keys(store.getState().nodes).length;

    const manager = new PluginManager({ store });
    manager.installFromManifest(
      {
        id: 'test.readonly',
        name: 'Read Only Plugin',
        version: '1.0.0',
        apiVersion: '1.0',
        description: 'Only reads doc',
        author: 'Test',
        entry: 'dist/index.js',
        permissions: ['doc:read'],
      },
      `
        var info = vector.getDocInfo();
        if (command === 'try-write') {
          vector.createShape({ shapeKind: 'RECTANGLE', width: 50, height: 50 });
        }
        var __VectorPluginModule = {
          run: function(cmd) {
            if (cmd === 'try-shape') {
              return vector.createShape({ shapeKind: 'RECTANGLE', width: 50, height: 50 });
            }
            if (cmd === 'try-export') {
              return vector.requestExport({ format: 'SVG' });
            }
            if (cmd === 'try-storage') {
              return vector.storage.set('k', 'v');
            }
            if (cmd === 'try-ui') {
              return vector.ui.postMessage('hello', {});
            }
            return info;
          }
        };
      `.replace('if (command ===', 'if (false &&')
    );

    const readOk = await manager.runPluginCommand('test.readonly', 'read');
    expect(readOk.ok).toBe(true);
    if (readOk.ok) {
      expect((readOk.result as { title: string }).title).toBe('Plugin Test Doc');
    }

    for (const cmd of ['try-shape', 'try-export', 'try-storage', 'try-ui']) {
      const res = await manager.runPluginCommand('test.readonly', cmd);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe('PERMISSION_DENIED');
        expect(res.error.message).toMatch(/PERMISSION_DENIED/);
      }
    }

    // Also verify throwOnError throws PERMISSION_DENIED directly
    await expect(
      manager.runPluginCommand('test.readonly', 'try-shape', {}, { throwOnError: true })
    ).rejects.toThrow(/PERMISSION_DENIED/);

    expect(store.getVersion()).toBe(initialVersion);
    expect(Object.keys(store.getState().nodes).length).toBe(initialNodeCount);
    expect(manager.getPluginErrors('test.readonly').length).toBe(5);
    expect(manager.getSandboxStats('test.readonly').activeRuntimes).toBe(0);
    expect(manager.getSandboxStats('test.readonly').totalDisposed).toBe(6);
  });

  it('isolates QuickJS globals (no process/require/fetch) and kills infinite loops via timeout with full dispose cleanup', async () => {
    const { store } = createStoreWithSampleArtboard();
    const manifest = assertCompatibleManifest({
      id: 'test.isolation',
      name: 'Isolation Probe',
      version: '1.0.0',
      apiVersion: '1.0',
      description: 'Checks sandbox boundaries',
      author: 'Test',
      entry: 'dist/index.js',
      permissions: ['doc:read', 'doc:write'],
    });

    const host = new PluginSandboxHost({
      manifest,
      store,
      timeoutMs: 120,
      memoryLimitBytes: 32 * 1024 * 1024,
      maxStackSizeBytes: 512 * 1024,
    });

    const probeRes = await host.execute(`
      var __VectorPluginModule = {
        run: function() {
          return {
            hasProcess: typeof process !== 'undefined',
            hasRequire: typeof require !== 'undefined',
            hasFetch: typeof globalThis.fetch !== 'undefined',
            hasXMLHttpRequest: typeof globalThis.XMLHttpRequest !== 'undefined',
            hasWebSocket: typeof globalThis.WebSocket !== 'undefined',
            hasBuffer: typeof globalThis.Buffer !== 'undefined'
          };
        }
      };
    `);

    expect(probeRes.ok).toBe(true);
    if (probeRes.ok) {
      expect(probeRes.result).toEqual({
        hasProcess: false,
        hasRequire: false,
        hasFetch: false,
        hasXMLHttpRequest: false,
        hasWebSocket: false,
        hasBuffer: false,
      });
    }

    const loopRes = await host.execute(`
      vector.createShape({ name: 'ShouldRollBack', width: 40, height: 40 });
      while (true) {}
    `);
    expect(loopRes.ok).toBe(false);
    if (!loopRes.ok) {
      expect(loopRes.error.code).toBe('SANDBOX_TIMEOUT');
    }

    // Store untouched on timeout and runtime/context cleanly disposed
    expect(store.getVersion()).toBe(0);
    expect(host.getStats()).toEqual({ activeRuntimes: 0, totalDisposed: 2 });
  });

  it('catches deep recursion stack overflow and 200MB OOM without crashing or leaking activeRuntimes', async () => {
    const { store } = createStoreWithSampleArtboard();
    const manifest = assertCompatibleManifest({
      id: 'test.crash-bounds',
      name: 'Crash Bounds',
      version: '1.0.0',
      apiVersion: '1.0',
      description: 'Tests stack overflow and OOM containment',
      author: 'Test',
      entry: 'dist/index.js',
      permissions: ['doc:read', 'doc:write'],
    });

    const host = new PluginSandboxHost({
      manifest,
      store,
      timeoutMs: 1000,
      memoryLimitBytes: 32 * 1024 * 1024,
      maxStackSizeBytes: 512 * 1024, // clamped to 256KB
    });

    const recursionRes = await host.execute(`
      function recurse(n) { return recurse(n + 1); }
      recurse(0);
    `);
    expect(recursionRes.ok).toBe(false);
    if (!recursionRes.ok) {
      expect(recursionRes.error.message.toLowerCase()).toContain('stack');
    }
    expect(host.getStats().activeRuntimes).toBe(0);

    const oomRes = await host.execute(`
      new ArrayBuffer(200 * 1024 * 1024);
    `);
    expect(oomRes.ok).toBe(false);
    if (!oomRes.ok) {
      expect(oomRes.error.code).toBe('SANDBOX_OOM');
    }
    expect(store.getVersion()).toBe(0);
    expect(host.getStats()).toEqual({ activeRuntimes: 0, totalDisposed: 2 });
  });
});

describe('@vector/plugin-sdk 2-hop iframe UI bridge & CLI build/pack/watch', () => {
  it('routes messages across 2-hop iframe bridge <-> Host Gateway <-> QuickJS VM and blocks cross-plugin spoofing', async () => {
    const { store } = createStoreWithSampleArtboard();
    const manager = new PluginManager({ store });
    manager.installFromDirectory(path.join(PLUGINS_DIR, 'geometric-composer'));

    const outboundToIframe: unknown[] = [];
    const bridge = manager.createUiBridge('vector.geometric-composer', {
      postMessage(msg, targetOrigin) {
        outboundToIframe.push({ msg, targetOrigin });
      },
    });

    expect(bridge.sandboxAttribute).toBe(PLUGIN_IFRAME_SANDBOX);
    const rawHtml = manager.getPluginUiHtml('vector.geometric-composer')!;
    const srcDoc = bridge.buildSrcDocHtml(rawHtml);
    expect(srcDoc).toContain('Content-Security-Policy');
    expect(srcDoc).toContain('window.vectorUi');

    // Spoofed pluginId must be rejected
    expect(() =>
      bridge.handleIframeMessage({
        channel: 'plugin-ui',
        pluginId: 'evil.other-plugin',
        type: 'compose',
      })
    ).toThrow(/PERMISSION_DENIED/);

    // Valid UI message triggers QuickJS onUiMessage -> DocumentStore mutation -> vector.ui.postMessage -> iframe target
    bridge.handleIframeMessage({
      channel: 'plugin-ui',
      pluginId: 'vector.geometric-composer',
      type: 'compose',
      requestId: 'req-1',
      payload: { mode: 'rings', count: 4, size: 240 },
    });

    // Wait briefly for async promise delivery inside handleIframeMessage listener
    await new Promise((r) => setTimeout(r, 80));

    expect(store.getVersion()).toBeGreaterThan(0);
    expect(outboundToIframe.length).toBe(1);
    const delivered = outboundToIframe[0] as {
      msg: { type: string; requestId: string; payload: { createdCount: number } };
      targetOrigin: string;
    };
    expect(delivered.targetOrigin).toBe('*');
    expect(delivered.msg.type).toBe('composed');
    expect(delivered.msg.requestId).toBe('req-1');
    expect(delivered.msg.payload.createdCount).toBe(5);

    bridge.dispose();
  });

  it('builds, packs (.vplugin), unpacks, and hot-watches a plugin with vector-plugin CLI helpers', async () => {
    const tmp = makeTempDir('vector-cli-test-');
    const pluginDir = path.join(tmp, 'sample-plugin');
    fs.mkdirSync(path.join(pluginDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(pluginDir, 'ui'), { recursive: true });

    fs.writeFileSync(
      path.join(pluginDir, 'vector-plugin.json'),
      JSON.stringify(
        {
          id: 'test.cli-sample',
          name: 'CLI Sample',
          version: '1.0.0',
          apiVersion: '1.0',
          description: 'Built via CLI',
          author: 'Test',
          entry: 'dist/index.js',
          ui: 'ui/index.html',
          permissions: ['doc:read', 'doc:write'],
        },
        null,
        2
      )
    );
    fs.writeFileSync(
      path.join(pluginDir, 'ui', 'index.html'),
      '<html><body>Sample UI</body></html>'
    );
    fs.writeFileSync(
      path.join(pluginDir, 'src', 'index.ts'),
      `
        declare const vector: any;
        export function run(cmd: string, payload: { label?: string }) {
          return vector.createShape({
            shapeKind: 'RECTANGLE',
            name: payload?.label ?? 'CLI Rect',
            width: 80,
            height: 40
          });
        }
      `
    );

    const buildRes = await buildPlugin(pluginDir);
    expect(fs.existsSync(buildRes.entryOut)).toBe(true);

    const outVplugin = path.join(tmp, 'cli-sample.vplugin');
    const packRes = await packPlugin(pluginDir, outVplugin);
    expect(packRes.filesCount).toBe(3);
    expect(fs.existsSync(outVplugin)).toBe(true);

    const unpackedDir = path.join(tmp, 'unpacked');
    const archive = unpackPlugin(outVplugin, unpackedDir);
    expect(archive.manifest.id).toBe('test.cli-sample');

    const { store } = createStoreWithSampleArtboard();
    const manager = new PluginManager({ store });
    manager.installFromDirectory(unpackedDir);
    const execRes = await manager.runPluginCommand('test.cli-sample', 'default', {
      label: 'From Archive',
    });
    expect(execRes.ok).toBe(true);
    if (execRes.ok) {
      expect(store.getNode(execRes.createdNodeIds[0]!)?.name).toBe('From Archive');
    }

    // Watch rebuild test
    const watchEvents: string[] = [];
    const watcher = await devWatchPlugin(pluginDir, (res) => {
      if (!(res instanceof Error)) {
        watchEvents.push(res.manifest.id);
      }
    });
    expect(watchEvents.length).toBe(1);
    watcher.close();
  });
});

describe('All 5 real plugins (plugins/*) lifecycle: install, run, undo, redo, reload, disable, uninstall', () => {
  it('installs, runs, undoes, redoes, reloads, disables, and uninstalls all 5 real plugins against DocumentStore', async () => {
    const { store, pageId } = createStoreWithSampleArtboard();
    const manager = new PluginManager({ store });

    const pluginNames = [
      'geometric-composer',
      'experimental-type-lab',
      'palette-extractor',
      'batch-layer-ops',
      'svg-batch-bridge',
    ];

    for (const dirName of pluginNames) {
      const rec = manager.installFromDirectory(path.join(PLUGINS_DIR, dirName));
      expect(rec.enabled).toBe(true);
      expect(rec.hasUi).toBe(true);
      expect(typeof rec.uiHtml).toBe('string');
      expect(rec.uiHtml!.length).toBeGreaterThan(0);
    }
    expect(manager.listPlugins().length).toBe(5);
    expect(manager.getPlugin('vector.geometric-composer')?.uiHtml).toContain(
      'Geometric Composer'
    );

    // 1. Geometric Composer (radial-star, rings, grid)
    const geoRes = await manager.runPluginCommand(
      'vector.geometric-composer',
      'radial-star',
      { count: 5, size: 300 }
    );
    expect(geoRes.ok).toBe(true);
    if (!geoRes.ok) throw new Error(geoRes.error.message);
    expect(geoRes.createdNodeIds.length).toBe(8); // 1 frame + 1 star + 5 dots + 1 spokes path
    expect(store.getHistory().at(-1)?.tx.actor).toBe('plugin');
    expect(store.getHistory().at(-1)?.tx.actorDetail).toBe('vector.geometric-composer');

    // Undo & Redo geometric composition
    const geoUndo = store.undo();
    expect(geoUndo.ok).toBe(true);
    expect(store.getNode(pageId)?.childIds.length).toBe(0);
    const geoRedo = store.redo();
    expect(geoRedo.ok).toBe(true);
    expect(store.getNode(pageId)?.childIds.length).toBe(1);

    // 2. Experimental Type Lab (wave)
    const typeRes = await manager.runPluginCommand(
      'vector.experimental-type-lab',
      'wave',
      { text: 'WAVE', fontSize: 32 }
    );
    expect(typeRes.ok).toBe(true);
    if (!typeRes.ok) throw new Error(typeRes.error.message);
    expect(typeRes.createdNodeIds.length).toBe(5); // 1 frame + 4 letter nodes
    expect(store.undo().ok).toBe(true);
    expect(store.redo().ok).toBe(true);

    // 3. Palette Extractor (analyzes colors created by geometric-composer & type-lab!)
    manager.setSelection([]); // scan full active page
    const palRes = await manager.runPluginCommand('vector.palette-extractor', 'extract', {
      maxColors: 6,
    });
    expect(palRes.ok).toBe(true);
    if (!palRes.ok) throw new Error(palRes.error.message);
    const palData = palRes.result as {
      frameId: string;
      swatchCount: number;
      swatches: Array<{ hex: string; oklch: string }>;
    };
    expect(palData.swatchCount).toBeGreaterThanOrEqual(4);
    expect(palData.swatches[0]!.oklch).toMatch(/^oklch\(/);
    const palFrame = store.getNode(palData.frameId);
    expect(palFrame?.name).toBe('Extracted Palette');
    expect(store.undo().ok).toBe(true);
    expect(store.getNode(palData.frameId)).toBeUndefined();

    // 4. Batch Layer Ops (create 3 shapes, select them, batch rename & number & opacity & align)
    const geoFrameId = (geoRes.result as { frameId: string }).frameId;
    const geoFrameChildren = store.getNode(geoFrameId)!.childIds.slice(0, 3);
    manager.setSelection(geoFrameChildren);

    const batchRenameRes = await manager.runPluginCommand(
      'vector.batch-layer-ops',
      'rename',
      { prefix: 'Geo-', suffix: '-Item' }
    );
    expect(batchRenameRes.ok).toBe(true);
    for (const cid of geoFrameChildren) {
      expect(store.getNode(cid)?.name).toMatch(/^Geo-.*-Item$/);
    }

    const batchAlignRes = await manager.runPluginCommand(
      'vector.batch-layer-ops',
      'align',
      { align: 'LEFT' }
    );
    expect(batchAlignRes.ok).toBe(true);
    const xs = geoFrameChildren.map((cid) => store.getNode(cid)!.transform[4]);
    expect(new Set(xs).size).toBe(1);

    expect(store.undo().ok).toBe(true); // undo align
    expect(store.undo().ok).toBe(true); // undo rename

    // 5. SVG Batch Bridge (import-snippets + prepare-export)
    const svgImportRes = await manager.runPluginCommand(
      'vector.svg-batch-bridge',
      'import-snippets',
      {
        snippets: [
          {
            name: 'Triangle',
            d: 'M 0 50 L 25 0 L 50 50 Z',
            fill: '#10B981',
            x: 10,
            y: 10,
          },
        ],
      }
    );
    expect(svgImportRes.ok).toBe(true);
    if (!svgImportRes.ok) throw new Error(svgImportRes.error.message);
    const importResult = svgImportRes.result as {
      frameId: string;
      importedCount: number;
      createdNodeIds: string[];
    };
    expect(importResult.importedCount).toBe(1);
    const importedPath = store.getNode(importResult.createdNodeIds[0]!);
    expect(importedPath?.type).toBe('VECTOR_PATH');

    manager.setSelection([importResult.frameId]);
    const svgExportRes = await manager.runPluginCommand(
      'vector.svg-batch-bridge',
      'prepare-export'
    );
    expect(svgExportRes.ok).toBe(true);
    if (!svgExportRes.ok) throw new Error(svgExportRes.error.message);
    const exportPayload = svgExportRes.result as {
      exportResult: { ok: boolean; format: string; content: string };
    };
    expect(exportPayload.exportResult.ok).toBe(true);
    expect(exportPayload.exportResult.format).toBe('SVG');
    expect(exportPayload.exportResult.content).toContain('<svg');
    expect(exportPayload.exportResult.content).toContain('<path');

    // Undo SVG export normalization & import
    expect(store.undo().ok).toBe(true);
    expect(store.undo().ok).toBe(true);
    expect(store.getNode(importResult.frameId)).toBeUndefined();

    // Hot reload hook + disable + enable + uninstall
    const reloadedIds: string[] = [];
    const unsubReload = manager.onReload((pid) => reloadedIds.push(pid));
    manager.reloadPlugin('vector.geometric-composer');
    expect(reloadedIds).toEqual(['vector.geometric-composer']);
    unsubReload();

    manager.disable('vector.geometric-composer');
    const disabledRun = await manager.runPluginCommand(
      'vector.geometric-composer',
      'grid'
    );
    expect(disabledRun.ok).toBe(false);
    if (!disabledRun.ok) {
      expect(disabledRun.error.code).toBe('PLUGIN_DISABLED');
    }

    manager.enable('vector.geometric-composer');
    const reenabledRun = await manager.runPluginCommand(
      'vector.geometric-composer',
      'grid',
      { count: 3 }
    );
    expect(reenabledRun.ok).toBe(true);

    for (const pid of manager.listPlugins().map((p) => p.manifest.id)) {
      expect(manager.uninstall(pid)).toBe(true);
    }
    expect(manager.listPlugins().length).toBe(0);
  });
});
