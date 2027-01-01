import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createEmptyDocument, DocumentStore } from '@vector/core-doc';
import { importFromFigmaBridgeBundle } from '@vector/io';
import { saveGfxProjFile } from '@vector/storage/node';
import { expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import {
  createVectorMcpServer, DaemonClientProxy, LocalDocumentBackend,
  VectorDaemonServer, buildShapeNode, executeUseDesign, normalizeStrokesInput,
  type WsDaemonToClientMessage, type WsClientToDaemonMessage,
} from '../index.js';

it('synchronizes sessions, assets, activity and selective undo across authenticated clients', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vector-sync-'));
  const runtimeFilePath = join(dir, 'runtime.json');
  const daemon = new VectorDaemonServer({ runtimeFilePath });
  const proxy = new DaemonClientProxy({ runtimeFilePath });
  const other = new DaemonClientProxy({ runtimeFilePath });
  const doc = createEmptyDocument('Synced');
  const previousStore = new DocumentStore(doc);
  daemon.addDocument(previousStore, { makeActive: false });
  const info = await daemon.start();
  const gui = new WebSocket(info.wsUrl);
  const messages: WsDaemonToClientMessage[] = [];
  gui.on('message', (raw) => messages.push(JSON.parse(raw.toString())));
  const send = (msg: WsClientToDaemonMessage) => gui.send(JSON.stringify(msg));
  try {
    await once(gui, 'open');
    send({ type: 'auth', clientKind: 'gui', token: info.token });
    await vi.waitFor(() => expect(daemon.hasConnectedGui()).toBe(true));
    expect(daemon.isLiveDaemonConnected()).toBe(true);
    expect(await proxy.connect()).toBe(true);
    send({ type: 'sync_document', requestId: 'sync', doc, selection: [doc.id, doc.activePageId],
      assetsBase64: { alpha: 'AQID' }, filePath: 'sample.gfxproj' });
    await vi.waitFor(() => expect(proxy.getActiveDocId()).toBe(doc.id));
    expect(proxy.getSelection()).toEqual([]);
    expect(proxy.getAssets().alpha).toEqual(Uint8Array.of(1, 2, 3));
    expect(await other.connect()).toBe(true);
    await vi.waitFor(() => expect(other.listOpenDocs()).toHaveLength(2));
    expect(other.getAssets().alpha).toEqual(Uint8Array.of(1, 2, 3));
    const shape = buildShapeNode({ parentId: doc.activePageId });
    const create = { txId: 'insert', actor: 'mcp' as const, label: 'Insert',
      ops: [{ op: 'create_node' as const, parentId: doc.activePageId, node: shape }] };
    previousStore.dispatch(create);
    expect(daemon.getChangesSince(0)).toEqual([]);
    expect((await proxy.dispatch(create)).ok).toBe(true);
    await proxy.setSelection([doc.id, doc.activePageId, shape.id]);
    expect(proxy.getSelection()).toEqual([shape.id]);
    await proxy.setAssetBytes('beta', Uint8Array.of(7, 8));
    await vi.waitFor(() => expect(other.getAssets().beta).toEqual(Uint8Array.of(7, 8)));
    expect(daemon.getAssets().beta).toEqual(Uint8Array.of(7, 8));
    daemon.setAssetBytes('gamma', Uint8Array.of(9));
    await vi.waitFor(() => expect(proxy.getAssets().gamma).toEqual(Uint8Array.of(9)));
    expect((await proxy.dispatch({ txId: 'rename', label: 'Rename', actor: 'mcp',
      ops: [{ op: 'set_metadata', patch: { title: 'Renamed' } }] })).ok).toBe(true);
    expect((await proxy.undoTransaction('insert')).ok).toBe(true);
    expect(daemon.getHistory().find((entry) => entry.tx.txId === 'insert')?.rolledBack).toBe(true);
    expect(proxy.getSelection()).toEqual([]);
    expect(proxy.getDocumentState().metadata.title).toBe('Renamed');
    expect((await proxy.undoTransaction('insert')).ok).toBe(false);
    const created = await proxy.addDocument(createEmptyDocument('Third'), { makeActive: false });
    expect(daemon.listOpenDocs()).toHaveLength(3);
    expect(proxy.getActiveDocId()).toBe(doc.id);
    send({ type: 'close_document', docId: created.docId });
    await vi.waitFor(() => expect(proxy.listOpenDocs()).toHaveLength(2));
    await proxy.setActiveDocId(info.activeDocId);
    await vi.waitFor(() => expect(other.getActiveDocId()).toBe(info.activeDocId));
    send({ type: 'set_active_doc', docId: doc.id, requestId: 'activate' });
    await vi.waitFor(() => expect(proxy.getActiveDocId()).toBe(doc.id));
    send({ type: 'close_document', docId: doc.id, requestId: 'close' });
    await vi.waitFor(() => expect(proxy.listOpenDocs()).toHaveLength(1));
    expect(proxy.getActiveDocId()).toBe(info.activeDocId);
    await vi.waitFor(() => expect(messages).toContainEqual(expect.objectContaining({ type: 'active_doc_changed', requestId: 'close' })));
    expect(JSON.parse(await readFile(runtimeFilePath, 'utf8')).openDocs).toHaveLength(1);
    expect(messages.some((msg) => msg.type === 'snapshot' && msg.reason === 'doc_synced' && msg.docId === doc.id)).toBe(false);
    expect(messages.some((msg) => msg.type === 'asset_synced' && msg.assetId === 'beta')).toBe(true);
  } finally {
    gui.terminate();
    await proxy.close();
    await other.close();
    await daemon.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

it('discovers capabilities and edits staged nodes with cumulative patches and safe booleans', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vector-tools-'));
  const backend = new LocalDocumentBackend();
  const server = createVectorMcpServer({ backend, allowedOutputDirs: [dir] });
  const client = new Client({ name: 'test', version: '1' });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  await client.connect(c);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as Array<{ text: string }>)[0]!.text;
    if (result.isError) throw new Error(text);
    return JSON.parse(text);
  };
  try {
    await call('subscribe_changes', { enableNotifications: true });
    expect((await call('subscribe_changes', { enableNotifications: false })).resourceUris).toEqual([]);
    const catalog = await call('list_node_graph_catalog');
    expect(catalog.count).toBe(36);
    expect(catalog.nodeGraphCatalog.every((entry: any) => entry.inputs && entry.outputs && entry.defaultInputs)).toBe(true);
    const generators = await call('list_generators');
    expect(generators.nodeGraphNodeCount).toBe(36);
    expect(generators.experimentalTypeSchemas).toHaveLength(12);
    const resource = await client.readResource({ uri: 'vector://catalog/capabilities' });
    const content = resource.contents[0]!;
    if (!('text' in content)) throw new Error('Expected a JSON catalog.');
    expect(JSON.parse(content.text).nodeGraphCatalog).toHaveLength(36);
    const { docId } = await call('create_document', { title: 'Draft', makeActive: false });
    expect((await call('list_documents')).documents).toHaveLength(2);
    await call('set_active_document', { docId });
    const page = await call('create_page', { name: 'Extra', makeActive: true });
    await call('delete_page', { pageId: page.pageId });
    const { txId } = await call('begin_transaction');
    const frame = await call('create_frame', { txId, width: 300, height: 300 });
    const profile = [{ offset: 0, widthFactor: 0.5 }, { offset: 1, widthFactor: 2 }];
    const a = await call('create_shape', { txId, parentId: frame.nodeId, stroke: { widthProfile: profile } });
    await call('update_nodes', { txId, updates: [
      { nodeId: a.nodeId, patch: { x: 15 } }, { nodeId: a.nodeId, patch: { y: 20 } },
    ] });
    const staged = await call('get_node', { txId, nodeId: a.nodeId });
    expect(staged.transform.slice(4)).toEqual([15, 20]);
    expect(staged.strokes[0].widthProfile).toEqual(profile);
    expect(backend.getDocumentState().nodes[a.nodeId]).toBeUndefined();
    await call('set_layout_grids', { txId, frameId: frame.nodeId, grids: [{ pattern: 'GRID', sectionSize: 8 }] });
    await call('set_mask', { txId, nodeId: a.nodeId, isMask: true, maskType: 'LUMINANCE' });
    await call('commit_transaction', { txId });
    await call('set_mask', { nodeId: a.nodeId, isMask: false });
    const b = await call('create_shape', { parentId: frame.nodeId, x: 200 });
    const label = await call('create_text', { parentId: frame.nodeId, text: 'Keep' });
    await call('set_experimental_typography', { nodeId: label.nodeId, mode: 'wave' });
    await call('set_experimental_typography', { nodeId: label.nodeId, mode: null });
    const nodeIds = [label.nodeId, a.nodeId, b.nodeId];
    await expect(call('boolean_operation', { nodeIds, operation: 'INTERSECT' })).rejects.toThrow(/empty geometry/);
    expect(nodeIds.every((id) => backend.getDocumentState().nodes[id])).toBe(true);
    await call('boolean_operation', { nodeIds, operation: 'UNION' });
    expect(backend.getDocumentState().nodes[label.nodeId]).toBeDefined();
    expect(backend.getDocumentState().nodes[a.nodeId]).toBeUndefined();
    const rect = await call('create_shape');
    await call('edit_path', { nodeId: rect.nodeId, operation: 'REVERSE' });
    expect(backend.getDocumentState().nodes[rect.nodeId]?.type).toBe('VECTOR_PATH');
    const outputPath = join(dir, 'bridge.json');
    await call('export_nodes', { format: 'FIGMA_BRIDGE', outputPath });
    const bridge = await readFile(outputPath, 'utf8');
    expect(JSON.parse(bridge)).toMatchObject({ format: '@vector/figma-bridge/v1', svg: expect.any(String), autoLayouts: {}, variables: {} });
    expect(importFromFigmaBridgeBundle(bridge).nodes.length).toBeGreaterThan(0);
    const image = await call('create_image', { dataBase64: 'AQID', width: 12, height: 10, mimeType: 'image/png' });
    expect((await call('list_assets')).assets).toMatchObject([
      { id: image.assetId, hasBytes: true, width: 12, height: 10, mimeType: 'image/png', sha256: expect.any(String) },
    ]);
    const filePath = join(dir, 'saved.gfxproj');
    await saveGfxProjFile(filePath, backend.getDocumentState(), { assets: backend.getAssets() });
    expect((await call('open_document', { filePath })).docId).toBe(docId);
    expect((await call('get_document_info')).openDocs).toHaveLength(2);
    expect((await call('list_assets')).assets[0].hasBytes).toBe(true);
    expect(backend.getAssets()[image.assetId]).toEqual(Uint8Array.of(1, 2, 3));
    expect((await call('list_styles')).styles).toEqual([]);
    const conflict = await call('begin_transaction', { conflictPolicy: 'STRICT' });
    await call('create_shape', { txId: conflict.txId });
    await call('create_shape');
    await expect(call('commit_transaction', { txId: conflict.txId })).rejects.toThrow();
    expect((await call('rollback_transaction', { txId: conflict.txId })).staged).toBe(true);
  } finally {
    await client.close();
    await server.close();
    await backend.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('clones stroke profiles and validates dry-run operations without committing', async () => {
  const widthProfile = [{ offset: 0, widthFactor: 1 }];
  const [stroke] = normalizeStrokesInput([{ widthProfile }]);
  widthProfile[0]!.widthFactor = 5;
  expect(stroke!.widthProfile![0]!.widthFactor).toBe(1);
  const backend = new LocalDocumentBackend();
  try {
    const run = await executeUseDesign(backend, {
      dryRun: true, code: `const p = vec.createPage('Draft');
        const f = vec.createFrame({ parentId: p, width: 100, height: 100 });
        vec.setLayoutGrids(f, [{pattern:'COLUMNS', sectionSize:10}]);
        vec.setMask(f, true, 'OUTLINE');
        [vec.listVariables(), vec.listStyles(), vec.listAssets()];`,
    });
    expect(run).toMatchObject({ ok: true, opCount: 4, plannedOps: expect.any(Array), result: [[], [], []] });
    const conflict = await executeUseDesign(backend, { dryRun: true, baseVersion: 10, conflictPolicy: 'STRICT',
      code: 'vec.createShape({ width: 100, height: 100 })' });
    expect(conflict).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
    expect(backend.getDocumentState().version).toBe(0);
  } finally {
    await backend.close();
  }
});

it('auto-reconnects DaemonClientProxy to late-starting and restarted VectorDaemonServer on MCP tool calls', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vector-reconnect-'));
  const runtimeFilePath = join(dir, 'runtime.json');
  const proxy = new DaemonClientProxy({ runtimeFilePath, reconnectCooldownMs: 0 });
  const server = createVectorMcpServer({ backend: proxy });
  const client = new Client({ name: 'reconnect-test', version: '1' });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  await client.connect(c);

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as Array<{ text: string }>)[0]!.text;
    if (result.isError) throw new Error(text);
    return JSON.parse(text);
  };

  let daemon1: VectorDaemonServer | null = null;
  let daemon2: VectorDaemonServer | null = null;

  try {
    // 1. Before any daemon starts, proxy stays offline in local fallback mode
    expect(await proxy.connect()).toBe(false);
    expect(proxy.isLiveDaemonConnected()).toBe(false);

    // 2. Desktop daemon starts later (like opening Vector.exe while agy server is already running)
    daemon1 = new VectorDaemonServer({
      runtimeFilePath,
      initialDoc: createEmptyDocument('Live Canvas 1'),
    });
    await daemon1.start();

    const info1 = await call('get_document_info');
    expect(proxy.isLiveDaemonConnected()).toBe(true);
    expect(info1.title).toBe('Live Canvas 1');

    const created1 = await call('create_frame', {
      name: 'Artboard 16:9',
      width: 1920,
      height: 1080,
      isArtboard: true,
    });
    expect(daemon1.getDocumentState().nodes[created1.nodeId]?.name).toBe('Artboard 16:9');

    // 3. Desktop daemon restarts (new session & token in runtime.json)
    await daemon1.stop();
    daemon1 = null;
    await vi.waitFor(() => expect(proxy.isLiveDaemonConnected()).toBe(false));

    daemon2 = new VectorDaemonServer({
      runtimeFilePath,
      initialDoc: createEmptyDocument('Live Canvas 2'),
    });
    await daemon2.start();

    const info2 = await call('get_document_info');
    expect(proxy.isLiveDaemonConnected()).toBe(true);
    expect(info2.title).toBe('Live Canvas 2');

    const created2 = await call('create_frame', {
      name: 'Reconnected Frame',
      width: 1280,
      height: 720,
      isArtboard: true,
    });
    expect(daemon2.getDocumentState().nodes[created2.nodeId]?.name).toBe('Reconnected Frame');
  } finally {
    await client.close();
    await server.close();
    await proxy.close();
    if (daemon1) await daemon1.stop();
    if (daemon2) await daemon2.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

it('normalizes shorthand gradients, effects, fontWeight strings, aliases in use_design and auto-scans fonts in list_fonts', async () => {
  const backend = new LocalDocumentBackend();
  const server = createVectorMcpServer({ backend });
  const client = new Client({ name: 'forgiving-test', version: '1' });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  await client.connect(c);

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as Array<{ text: string }>)[0]!.text;
    if (result.isError) throw new Error(text);
    return JSON.parse(text);
  };

  try {
    const fontsRes = await call('list_fonts', { limit: 20 });
    expect(fontsRes.totalInstalledFamilies).toBeGreaterThan(0);
    expect(Array.isArray(fontsRes.recommendedCjk)).toBe(true);
    expect(Array.isArray(fontsRes.recommendedLatin)).toBe(true);

    const scriptRes = await call('use_design', {
      code: `
        const ab = vec.createArtboard({
          name: 'Poster 16:9',
          width: 1920,
          height: 1080,
          fill: {
            type: 'GRADIENT_LINEAR',
            angle: 135,
            stops: [
              { position: 0, color: '#0f172a' },
              { offset: 1, color: '#1e3a8a' }
            ]
          }
        });
        const card = vec.createRect({
          parentId: ab,
          x: 80,
          y: 80,
          width: 600,
          height: 300,
          radius: 24,
          fill: { type: 'SOLID', color: '#ffffff', opacity: 0.9 },
          effects: [{ type: 'DROP_SHADOW', color: 'rgba(0,0,0,0.4)', offset: { x: 0, y: 12 }, radius: 24 }]
        });
        const ring = vec.createEllipse({
          parentId: ab,
          x: 900,
          y: 120,
          width: 240,
          height: 240,
          fill: 'none',
          stroke: { color: '#38bdf8', weight: 4 }
        });
        const title = vec.createText({
          parentId: card,
          content: '未到达 UNARRIVED',
          x: 40,
          y: 60,
          fontSize: 64,
          fontWeight: 'bold',
          color: '#0f172a'
        });
        vec.setEffects(ring, [{ type: 'GLOW', color: '#38bdf8', radius: 18 }]);
        ({ ab, card, ring, title });
      `,
    });

    expect(scriptRes.ok).toBe(true);
    expect(scriptRes.createdNodeIds).toHaveLength(4);
    const doc = backend.getDocumentState();
    const abNode = doc.nodes[scriptRes.result.ab]!;
    expect(abNode.fills[0]?.type).toBe('GRADIENT_LINEAR');
    const cardNode = doc.nodes[scriptRes.result.card]!;
    expect(cardNode.effects[0]?.type).toBe('DROP_SHADOW');
    const titleNode = doc.nodes[scriptRes.result.title]!;
    expect(titleNode.type === 'TEXT' && titleNode.runs[0]?.fontWeight).toBe(700);

    // Top-level `return` statement and CIRCLE/RECT aliases must succeed cleanly on first try
    const topReturnRes = await call('use_design', {
      code: `
        const sq = vec.createRectangle({ x: 0, y: 0, width: 400, height: 400, fill: '#D91E36' });
        const dot = vec.createCircle({ x: 100, y: 100, width: 200, height: 200, fill: '#FACC15' });
        return { sq, dot };
      `,
    });
    expect(topReturnRes.ok).toBe(true);
    expect(topReturnRes.createdNodeIds).toHaveLength(2);
    expect(topReturnRes.result).toEqual({
      sq: topReturnRes.createdNodeIds[0],
      dot: topReturnRes.createdNodeIds[1],
    });

    // query_nodes must accept PCRE/Python inline flags like `(?i)` and JS slash literals like `/.../gi`
    const pcreQuery = await call('query_nodes', {
      nameRegex: '(?i)(POSTER|RECTANGLE|ELLIPSE)',
    });
    expect(pcreQuery.items.length).toBeGreaterThanOrEqual(3);

    const slashQuery = await call('query_nodes', {
      nameRegex: '/poster|ellipse/gi',
    });
    expect(slashQuery.items.length).toBeGreaterThanOrEqual(2);
  } finally {
    await client.close();
    await server.close();
    await backend.close();
  }
});
