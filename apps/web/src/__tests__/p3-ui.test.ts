import { describe, expect, it } from 'vitest';
import type { TextNode } from '@vector/core-doc';
import { getAiReviewEntries } from '../panels/ai-review/AiReviewBar.js';
import { WebDaemonPlatformBridge } from '../platform/PlatformBridge.js';
import { buildCreateShapeOp, useEditorStore } from '../store/editor-store.js';

describe('P3 PlatformBridge MCP Client & Auto-Config Fallback', () => {
  it('lists presets, manages servers, records audit logs, and generates JSON/TOML auto-config diffs', async () => {
    const bridge = new WebDaemonPlatformBridge();

    const presets = await bridge.mcpClientListPresets();
    expect(presets.map((p) => p.presetId)).toContain('figma-mcp-remote');
    expect(presets.map((p) => p.presetId)).toContain('blender-mcp');
    expect(presets.map((p) => p.presetId)).toContain('filesystem-mcp');

    // Upsert stdio preset & verify truthful browser-mode error + audit log
    await bridge.mcpClientUpsertServer({
      id: 'test-stdio',
      name: 'Test Stdio',
      transport: 'stdio',
      command: 'node',
      args: ['server.js'],
      enabled: true,
    });
    const health = await bridge.mcpClientConnect('test-stdio');
    expect(health.status).toBe('error');
    expect(health.lastError).toMatch(/Desktop required/i);

    const snap = await bridge.mcpClientGetState();
    expect(snap.servers.some((s) => s.id === 'test-stdio')).toBe(true);
    expect(snap.auditLog.length).toBeGreaterThan(0);

    await bridge.mcpClientRemoveServer('test-stdio');
    expect(
      (await bridge.mcpClientGetState()).servers.some((s) => s.id === 'test-stdio')
    ).toBe(false);

    // Client detection & preview diff
    const clients = await bridge.mcpClientDetectClients();
    expect(clients.map((c) => c.clientId)).toEqual([
      'google-antigravity',
      'openai-codex',
      'claude-code',
      'claude-desktop',
      'cursor',
    ]);

    const codexPreview = await bridge.mcpClientPreviewRegistration('openai-codex', {
      transport: 'stdio',
      command: 'node',
      args: ['packages/mcp-server/dist/cli-stdio.js'],
    });
    expect(codexPreview.format).toBe('toml');
    expect(codexPreview.unifiedDiff).toContain('[mcp_servers.vector]');

    const unconfirmed = await bridge.mcpClientApplyRegistration(
      'openai-codex',
      { transport: 'stdio', command: 'node' },
      false
    );
    expect(unconfirmed.applied).toBe(false);
    expect(unconfirmed.error).toMatch(/confirmation/i);
  });
});

describe('P3 Plugins, AI Review Selective Rollback & I/O', () => {
  it('runs all 5 builtin browser-mode plugins and supports enable/install/uninstall', async () => {
    const store = useEditorStore.getState();
    const tabId = store.newDocument('P3 Plugins');
    const plugins = await store.platformBridge.pluginsList();
    expect(plugins.map((p) => p.manifest.id)).toEqual([
      'vector.geometric-composer',
      'vector.experimental-type-lab',
      'vector.palette-extractor',
      'vector.batch-layer-ops',
      'vector.svg-batch-bridge',
    ]);

    // 1. geometric-composer
    const geoRes = await store.runPlugin('vector.geometric-composer', 'rings');
    expect(geoRes.ok).toBe(true);
    expect(geoRes.createdNodeIds.length).toBeGreaterThan(1);

    // 2. experimental-type-lab
    const typeRes = await store.runPlugin('vector.experimental-type-lab', 'wave');
    expect(typeRes.ok).toBe(true);
    const createdTextId = typeRes.createdNodeIds[0]!;
    const textNode = useEditorStore
      .getState()
      .getActiveTab()
      .store.getNode(createdTextId) as TextNode;
    expect(textNode.experimental?.mode).toBe('wave');

    // 3. palette-extractor
    const palRes = await store.runPlugin('vector.palette-extractor', 'extract');
    expect(palRes.ok).toBe(true);
    expect(palRes.createdNodeIds.length).toBeGreaterThan(1);

    // 4. batch-layer-ops
    const pageId = useEditorStore.getState().getActiveTab().activePageId;
    const shapeA = buildCreateShapeOp(pageId, 'RECTANGLE', 20, 20, 60, 60, 'Box');
    store.dispatchTx([shapeA.op], 'Human Add Box');
    store.setSelection([shapeA.nodeId]);
    const batchRes = await store.runPlugin('vector.batch-layer-ops', 'rename', {
      prefix: 'P3_',
    });
    expect(batchRes.ok).toBe(true);
    expect(
      useEditorStore
        .getState()
        .getActiveTab()
        .store.getNode(shapeA.nodeId)?.name
    ).toBe('P3_Box');

    // 5. svg-batch-bridge
    const svgRes = await store.runPlugin(
      'vector.svg-batch-bridge',
      'prepare-export'
    );
    expect(svgRes.ok).toBe(true);
    expect(svgRes.exports?.[0]?.format).toBe('SVG');
    expect(svgRes.exports?.[0]?.content).toContain('<svg');

    // Disable & custom manifest install/uninstall
    await store.platformBridge.pluginsSetEnabled('vector.geometric-composer', false);
    const disabledRes = await store.runPlugin('vector.geometric-composer', 'rings');
    expect(disabledRes.ok).toBe(false);
    await store.platformBridge.pluginsSetEnabled('vector.geometric-composer', true);

    const installed = await store.platformBridge.pluginsInstallFromDir(
      JSON.stringify({
        id: 'custom.demo',
        name: 'Custom Demo',
        version: '0.1.0',
      })
    );
    expect(installed.manifest.id).toBe('custom.demo');
    const customRun = await store.runPlugin('custom.demo');
    expect(customRun.ok).toBe(true);
    expect(await store.platformBridge.pluginsUninstall('custom.demo')).toBe(true);

    store.closeTab(tabId);
  });

  it('filters AI/plugin transactions for AI Review Bar and performs selective rollback', () => {
    const store = useEditorStore.getState();
    const tabId = store.newDocument('P3 AI Review');
    const pageId = store.getActiveTab().activePageId;

    const humanBox = buildCreateShapeOp(pageId, 'RECTANGLE', 10, 10, 50, 50, 'Human');
    const mcpBox = buildCreateShapeOp(pageId, 'ELLIPSE', 120, 10, 70, 70, 'AI Circle');
    const laterBox = buildCreateShapeOp(pageId, 'STAR', 240, 10, 60, 60, 'Later Human');

    store.dispatchTx([humanBox.op], 'Human Create');
    const mcpRes = store.dispatchTx([mcpBox.op], 'MCP Create Circle', 'mcp');
    expect(mcpRes.ok).toBe(true);
    store.dispatchTx([laterBox.op], 'Later Human Create', 'human');

    const tab = useEditorStore.getState().getActiveTab();
    const reviewEntries = getAiReviewEntries(tab.store.getHistory());
    expect(reviewEntries.map((e) => e.tx.actor)).toEqual(['mcp']);
    expect(reviewEntries[0]!.tx.txId).toBe(mcpRes.txId);

    // Selectively undo the MCP tx even though a later human tx sits on top (non-conflicting node)
    const rollbackRes = store.undoTransactionById(mcpRes.txId);
    expect(rollbackRes.ok).toBe(true);
    expect(
      useEditorStore.getState().getActiveTab().store.getNode(mcpBox.nodeId)
    ).toBeUndefined();
    expect(
      useEditorStore.getState().getActiveTab().store.getNode(laterBox.nodeId)
    ).toBeDefined();

    // Toggle AI Review drawer state
    store.setShowMcpManagerModal(true);
    store.setShowPluginManagerModal(true);
    store.setShowAiReviewDrawer(true);
    expect(useEditorStore.getState().showMcpManagerModal).toBe(true);
    expect(useEditorStore.getState().showPluginManagerModal).toBe(true);
    expect(useEditorStore.getState().showAiReviewDrawer).toBe(true);
    store.setShowMcpManagerModal(false);
    store.setShowPluginManagerModal(false);
    store.setShowAiReviewDrawer(false);

    store.closeTab(tabId);
  });

  it('exports HTML, CSS Variables, DTCG Tokens, and roundtrips Figma Bridge Bundle', async () => {
    const store = useEditorStore.getState();
    const tabId = store.newDocument('P3 IO Exports');
    const pageId = store.getActiveTab().activePageId;

    store.upsertVariableCollection({
      id: 'col_sys',
      name: 'System',
      modes: [{ modeId: 'm_def', name: 'Default' }],
      defaultModeId: 'm_def',
    });
    store.upsertVariable({
      id: 'v_brand',
      collectionId: 'col_sys',
      name: 'color/brand',
      resolvedType: 'COLOR',
      scopes: ['FILL'],
      valuesByMode: { m_def: { r: 0.2, g: 0.5, b: 0.95, a: 1 } },
    });

    const box = buildCreateShapeOp(pageId, 'RECTANGLE', 30, 40, 120, 80, 'Hero Card');
    store.dispatchTx([box.op], 'Create Hero Card');

    const html = await store.exportHtml(false);
    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('<svg');
    expect(html).toContain('--color-brand');

    const css = await store.exportCssVars();
    expect(css).toContain(':root');
    expect(css).toContain('--color-brand:');

    const dtcg = await store.exportDesignTokensFile();
    expect(dtcg).toBeTypeOf('object');

    const bundle = await store.exportFigmaBridgeBundle(false);
    expect(bundle.format).toBe('@vector/figma-bridge/v1');
    expect(bundle.svg).toContain('<svg');
    expect(bundle.nodes.some((n) => n.name === 'Hero Card')).toBe(true);

    // Import Figma Bridge Bundle into a clean tab
    const tabB = store.newDocument('Figma Target');
    const ok = store.importFigmaBridgeJson(JSON.stringify(bundle));
    expect(ok).toBe(true);
    const docB = useEditorStore.getState().getActiveTab().store.getState();
    expect(
      Object.values(docB.nodes).some((n) => n.name === 'Hero Card')
    ).toBe(true);

    store.closeTab(tabB);
    store.closeTab(tabId);
  });
});
