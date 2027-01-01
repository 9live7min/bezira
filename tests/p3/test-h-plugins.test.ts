import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createEmptyDocument,
  DocumentStore,
} from '../../packages/core-doc/dist/index.js';
import {
  assertCompatibleManifest,
  PluginManager,
  PluginSandboxHost,
} from '../../packages/plugin-sdk/dist/index.js';
import { MONOREPO_ROOT } from './helpers.js';

const PLUGINS_DIR = path.join(MONOREPO_ROOT, 'plugins');

describe('Test H — Plugin Lifecycle, Permissions & QuickJS Sandbox Security', () => {
  it('enforces PERMISSION_DENIED on undeclared doc:write/export/storage/ui and isolates QuickJS globals + infinite loops', async () => {
    const store = new DocumentStore(createEmptyDocument('Plugin Security Test'));
    const initialVer = store.getVersion();

    const manager = new PluginManager({ store });
    manager.installFromManifest(
      {
        id: 'test.readonly',
        name: 'ReadOnly',
        version: '1.0.0',
        apiVersion: '1.0',
        description: 'Read only plugin',
        author: 'Test',
        entry: 'dist/index.js',
        permissions: ['doc:read'],
      },
      `
        var __VectorPluginModule = {
          run: function(cmd) {
            if (cmd === 'write') return vector.createShape({ width: 40, height: 40 });
            if (cmd === 'export') return vector.requestExport({ format: 'SVG' });
            if (cmd === 'storage') return vector.storage.set('a', 'b');
            if (cmd === 'ui') return vector.ui.postMessage('hi', {});
            return vector.getDocInfo();
          }
        };
      `
    );

    const readRes = await manager.runPluginCommand('test.readonly', 'info');
    expect(readRes.ok).toBe(true);

    for (const cmd of ['write', 'export', 'storage', 'ui']) {
      const denied = await manager.runPluginCommand('test.readonly', cmd);
      expect(denied.ok).toBe(false);
      if (!denied.ok) {
        expect(denied.error.code).toBe('PERMISSION_DENIED');
      }
    }
    expect(store.getVersion()).toBe(initialVer);

    // QuickJS isolation & timeout cleanup
    const host = new PluginSandboxHost({
      manifest: assertCompatibleManifest({
        id: 'test.iso',
        name: 'Isolation',
        version: '1.0.0',
        apiVersion: '1.0',
        description: 'Isolation test',
        author: 'Test',
        entry: 'dist/index.js',
        permissions: ['doc:read', 'doc:write'],
      }),
      store,
      timeoutMs: 120,
    });

    const envProbe = await host.execute(`
      var __VectorPluginModule = {
        run: function() {
          return {
            hasProcess: typeof process !== 'undefined',
            hasRequire: typeof require !== 'undefined',
            hasFetch: typeof globalThis.fetch !== 'undefined',
            hasBuffer: typeof globalThis.Buffer !== 'undefined'
          };
        }
      };
    `);
    expect(envProbe.ok).toBe(true);
    if (envProbe.ok) {
      expect(envProbe.result).toEqual({
        hasProcess: false,
        hasRequire: false,
        hasFetch: false,
        hasBuffer: false,
      });
    }

    const loopKill = await host.execute(`
      vector.createShape({ name: 'ShouldRollBack', width: 20, height: 20 });
      while (true) {}
    `);
    expect(loopKill.ok).toBe(false);
    if (!loopKill.ok) {
      expect(loopKill.error.code).toBe('SANDBOX_TIMEOUT');
    }
    expect(store.getVersion()).toBe(initialVer);
    expect(host.getStats().activeRuntimes).toBe(0);
  });

  it('installs, runs, undoes, enables/disables, and uninstalls all 5 built-in plugins (plugins/*)', async () => {
    const store = new DocumentStore(createEmptyDocument('All 5 Plugins Test'));
    const pageId = store.getState().activePageId;
    const manager = new PluginManager({ store });

    const pluginDirs = [
      'geometric-composer',
      'experimental-type-lab',
      'palette-extractor',
      'batch-layer-ops',
      'svg-batch-bridge',
    ];

    for (const dir of pluginDirs) {
      const rec = manager.installFromDirectory(path.join(PLUGINS_DIR, dir));
      expect(rec.enabled).toBe(true);
    }
    expect(manager.listPlugins()).toHaveLength(5);

    // 1. geometric-composer
    const geo = await manager.runPluginCommand(
      'vector.geometric-composer',
      'radial-star',
      { count: 5, size: 280 }
    );
    expect(geo.ok).toBe(true);
    expect(store.getHistory().at(-1)?.tx.actor).toBe('plugin');
    expect(store.undo().ok).toBe(true);
    expect(store.getNode(pageId)!.childIds).toHaveLength(0);
    expect(store.redo().ok).toBe(true);
    expect(store.getNode(pageId)!.childIds).toHaveLength(1);

    // 2. experimental-type-lab
    const typeRes = await manager.runPluginCommand(
      'vector.experimental-type-lab',
      'wave',
      { text: 'TEST', fontSize: 28 }
    );
    expect(typeRes.ok).toBe(true);

    // 3. palette-extractor
    manager.setSelection([]);
    const pal = await manager.runPluginCommand('vector.palette-extractor', 'extract', {
      maxColors: 5,
    });
    expect(pal.ok).toBe(true);
    if (pal.ok) {
      expect((pal.result as { swatchCount: number }).swatchCount).toBeGreaterThanOrEqual(3);
    }

    // 4. batch-layer-ops
    if (geo.ok) {
      const geoFrameId = (geo.result as { frameId: string }).frameId;
      const children = store.getNode(geoFrameId)!.childIds.slice(0, 3);
      manager.setSelection(children);
      const batch = await manager.runPluginCommand(
        'vector.batch-layer-ops',
        'rename',
        { prefix: 'P3-', suffix: '-OK' }
      );
      expect(batch.ok).toBe(true);
      for (const cid of children) {
        expect(store.getNode(cid)?.name).toMatch(/^P3-.*-OK$/);
      }
      expect(store.undo().ok).toBe(true);
    }

    // 5. svg-batch-bridge
    const svgRes = await manager.runPluginCommand(
      'vector.svg-batch-bridge',
      'import-snippets',
      {
        snippets: [
          { name: 'Hex', d: 'M 25 0 L 50 15 L 50 35 L 25 50 L 0 35 L 0 15 Z', fill: '#3b82f6', x: 0, y: 0 },
        ],
      }
    );
    expect(svgRes.ok).toBe(true);

    // Disable -> blocked, Enable -> runs, Uninstall -> empty
    manager.disable('vector.geometric-composer');
    const disabled = await manager.runPluginCommand('vector.geometric-composer', 'grid');
    expect(disabled.ok).toBe(false);
    if (!disabled.ok) expect(disabled.error.code).toBe('PLUGIN_DISABLED');

    manager.enable('vector.geometric-composer');
    const enabled = await manager.runPluginCommand('vector.geometric-composer', 'grid', { count: 3 });
    expect(enabled.ok).toBe(true);

    for (const p of manager.listPlugins().map((x) => x.manifest.id)) {
      expect(manager.uninstall(p)).toBe(true);
    }
    expect(manager.listPlugins()).toHaveLength(0);
  });
});
