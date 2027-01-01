import * as http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import {
  createBaseNodeFields,
  createEmptyDocument,
  type FrameNode,
  type ShapeNode,
} from '@vector/core-doc';
import {
  COMPACT_PROFILE_TOOLS,
  createInProcessMcpToolClient,
  createVectorMcpServer,
  executeUseDesign,
  LocalDocumentBackend,
  parseProfileFromArgv,
  resolveMcpProfile,
  VectorDaemonServer,
  type InProcessCallToolResult,
} from '../index.js';

function parseJsonToolText<T = Record<string, unknown>>(
  res: CallToolResult | InProcessCallToolResult
): T {
  const textBlock = res.content.find((c) => c.type === 'text');
  if (!textBlock || textBlock.type !== 'text') {
    throw new Error('Expected text content block in tool result.');
  }
  return JSON.parse(textBlock.text) as T;
}

function makeRect(
  id: string,
  parentId: string,
  x: number,
  y: number,
  w = 120,
  h = 80,
  name = id
): ShapeNode {
  return {
    ...createBaseNodeFields('SHAPE', {
      id,
      parentId,
      name,
      transform: [1, 0, 0, 1, x, y],
      size: { width: w, height: h },
      fills: [
        {
          id: `fill_${id}`,
          type: 'SOLID',
          visible: true,
          opacity: 1,
          blendMode: 'NORMAL',
          color: { r: 0.2, g: 0.45, b: 0.9, a: 1 },
        },
      ],
    }),
    shapeKind: 'RECTANGLE',
  };
}

function makeFrame(
  id: string,
  parentId: string,
  x: number,
  y: number,
  w = 400,
  h = 300,
  name = id
): FrameNode {
  return {
    ...createBaseNodeFields('FRAME', {
      id,
      parentId,
      name,
      transform: [1, 0, 0, 1, x, y],
      size: { width: w, height: h },
      fills: [
        {
          id: `fill_${id}`,
          type: 'SOLID',
          visible: true,
          opacity: 1,
          blendMode: 'NORMAL',
          color: { r: 0.96, g: 0.97, b: 0.99, a: 1 },
        },
      ],
    }),
    clipContent: true,
    layoutGrids: [],
    isArtboard: false,
  };
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

describe('P5 Synergy MCP: Profiles & In-Process Client', () => {
  it('resolves profile priority (CLI --profile > VECTOR_MCP_PROFILE > full) and validates values', () => {
    expect(resolveMcpProfile({ envProfile: '' })).toBe('full');
    expect(resolveMcpProfile({ envProfile: 'compact' })).toBe('compact');
    expect(
      resolveMcpProfile({ cliProfile: 'full', envProfile: 'compact' })
    ).toBe('full');
    expect(
      resolveMcpProfile({ cliProfile: 'compact', envProfile: 'full' })
    ).toBe('compact');

    expect(parseProfileFromArgv(['--file', 'a.gfxproj', '--profile', 'compact'])).toBe(
      'compact'
    );
    expect(parseProfileFromArgv(['--profile=full'])).toBe('full');
    expect(() => parseProfileFromArgv(['--profile'])).toThrow();
    expect(() => resolveMcpProfile({ cliProfile: 'minimal' })).toThrow();
  });

  it('exposes exact 78 tools in full mode and exact 16 tools in compact mode', async () => {
    const backend = new LocalDocumentBackend();
    cleanups.push(() => backend.close());

    // Full profile
    const fullServer = createVectorMcpServer({ backend, profile: 'full' });
    const fullClient = new Client({ name: 'test-full', version: '1.0.0' });
    const [fullCt, fullSt] = InMemoryTransport.createLinkedPair();
    await fullServer.connect(fullSt);
    await fullClient.connect(fullCt);
    cleanups.push(async () => {
      await fullClient.close();
      await fullServer.close();
    });

    const fullList = await fullClient.listTools();
    expect(fullList.tools).toHaveLength(78);
    expect(fullList.tools.map((t) => t.name)).toEqual(
      expect.arrayContaining([
        'get_selection_context',
        'list_ai_annotations',
        'create_ai_annotation',
        'resolve_ai_annotation',
        'delete_ai_annotation',
        'create_artboard_ref',
        'create_stitched_artboard',
      ])
    );

    // Compact profile via createInProcessMcpToolClient
    const compactClient = await createInProcessMcpToolClient(backend, {
      profile: 'compact',
    });
    cleanups.push(() => compactClient.close());

    const compactTools = await compactClient.listTools();
    expect(compactTools).toHaveLength(16);
    expect(compactTools.map((t) => t.name).sort()).toEqual(
      [...COMPACT_PROFILE_TOOLS].sort()
    );

    const docRes = await compactClient.callTool('get_document_info', {});
    expect(docRes.isError).toBeFalsy();
    expect(parseJsonToolText(docRes).id).toBe(backend.getActiveDocId());

    // Calling a non-compact tool in compact mode must return tool-not-found error
    const blockedRes = await compactClient.callTool('create_frame', {
      name: 'Blocked',
    });
    expect(blockedRes.isError).toBe(true);
    expect(
      blockedRes.content[0]?.type === 'text' ? blockedRes.content[0].text : ''
    ).toMatch(/not found/i);
  });

  it('supports ?profile=compact|full on VectorDaemonServer HTTP /mcp initialize', async () => {
    const daemon = new VectorDaemonServer({
      host: '127.0.0.1',
      port: 0,
      writeDiscoveryFile: false,
    });
    const info = await daemon.start();
    cleanups.push(() => daemon.stop());

    // ?profile=compact
    const compactTransport = new StreamableHTTPClientTransport(
      new URL(`${info.httpUrl}?profile=compact`)
    );
    const compactClient = new Client({ name: 'http-compact', version: '1.0.0' });
    await compactClient.connect(compactTransport);
    cleanups.push(() => compactClient.close());

    const compactTools = await compactClient.listTools();
    expect(compactTools.tools.map((t) => t.name).sort()).toEqual(
      [...COMPACT_PROFILE_TOOLS].sort()
    );

    // Default (full)
    const fullTransport = new StreamableHTTPClientTransport(new URL(info.httpUrl));
    const fullClient = new Client({ name: 'http-full', version: '1.0.0' });
    await fullClient.connect(fullTransport);
    cleanups.push(() => fullClient.close());

    const fullTools = await fullClient.listTools();
    expect(fullTools.tools).toHaveLength(78);

    // Invalid profile returns HTTP 400
    const status = await new Promise<number>((resolve, reject) => {
      const url = new URL(`${info.httpUrl}?profile=invalid_mode`);
      const req = http.request(
        {
          hostname: url.hostname,
          port: url.port,
          path: url.pathname + url.search,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
        },
        (res) => resolve(res.statusCode ?? 0)
      );
      req.on('error', reject);
      req.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'bad', version: '1.0.0' },
          },
        })
      );
      req.end();
    });
    expect(status).toBe(400);
  });
});

describe('P5 Synergy MCP: get_selection_context & bounds cropping', () => {
  it('returns context, deduplicated parents, capped siblingsSummary (60), annotations, and WebP preview', async () => {
    const backend = new LocalDocumentBackend();
    cleanups.push(() => backend.close());
    const doc = backend.getDocumentState();
    const pageId = doc.activePageId;

    const frame = makeFrame('parent_frame', pageId, 40, 60, 2400, 1200, 'Main Card');
    frame.autoLayout = {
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
      counterAxisSpacing: 0,
      strokesIncludedInLayout: false,
    };

    const ops: Array<{ op: 'create_node'; parentId: string; node: FrameNode | ShapeNode }> = [
      { op: 'create_node', parentId: pageId, node: frame },
    ];
    for (let i = 0; i < 80; i += 1) {
      ops.push({
        op: 'create_node',
        parentId: frame.id,
        node: makeRect(`child_${i}`, frame.id, i * 24, 20, 20, 20, `Item ${i}`),
      });
    }

    const tx = await backend.dispatch({
      txId: 'tx_setup_ctx',
      actor: 'human',
      label: 'Setup 80 children',
      ops,
    });
    expect(tx.ok).toBe(true);

    // Attach annotations on selected child_40, parent_frame, and unrelated child_0
    await backend.dispatch({
      txId: 'tx_setup_pins',
      actor: 'human',
      label: 'Add pins',
      ops: [
        {
          op: 'set_metadata',
          patch: {
            aiAnnotations: [
              {
                id: 'ann_child',
                nodeId: 'child_40',
                pageId,
                prompt: 'Make item 40 accent blue',
                status: 'open',
                author: 'human',
                createdAt: '2027-01-01T00:00:00.000Z',
                updatedAt: '2027-01-01T00:00:00.000Z',
              },
              {
                id: 'ann_parent',
                nodeId: 'parent_frame',
                pageId,
                prompt: 'Increase frame gap',
                status: 'open',
                author: 'human',
                createdAt: '2027-01-01T00:00:00.000Z',
                updatedAt: '2027-01-01T00:00:00.000Z',
              },
              {
                id: 'ann_unrelated',
                nodeId: 'child_0',
                pageId,
                prompt: 'Unrelated item 0',
                status: 'open',
                author: 'human',
                createdAt: '2027-01-01T00:00:00.000Z',
                updatedAt: '2027-01-01T00:00:00.000Z',
              },
            ],
          },
        },
      ],
    });

    await backend.setSelection(['child_40', 'child_41']);

    const client = await createInProcessMcpToolClient(backend, { profile: 'compact' });
    cleanups.push(() => client.close());

    // 1. Active selection with WebP preview
    const res1 = await client.callTool('get_selection_context', {
      includePreview: true,
      previewFormat: 'webp',
      previewMaxSize: 512,
      padding: 16,
    });
    expect(res1.isError).toBeFalsy();
    const imgBlock = res1.content.find((c) => c.type === 'image');
    expect(imgBlock).toBeDefined();
    if (imgBlock && imgBlock.type === 'image') {
      expect(imgBlock.mimeType).toBe('image/webp');
      const buf = Buffer.from(imgBlock.data, 'base64');
      expect(buf.subarray(0, 4).toString('ascii')).toBe('RIFF');
    }

    const payload1 = parseJsonToolText<{
      docId: string;
      selectionSource: string;
      missingNodeIds: string[];
      selectionBounds: { x: number; y: number; width: number; height: number } | null;
      selectedNodes: Array<{ id: string; worldBounds: { x: number } }>;
      parents: Array<{ id: string; childCount: number; autoLayout?: { mode: string } }>;
      siblingsSummary: Array<{ id: string; indexInParent: number }>;
      totalSiblingsCount: number;
      aiAnnotations: Array<{ id: string }>;
      preview?: { width: number; height: number; mimeType: string };
    }>(res1);

    expect(payload1.docId).toBe(doc.id);
    expect(payload1.selectionSource).toBe('active_selection');
    expect(payload1.missingNodeIds).toEqual([]);
    expect(payload1.selectedNodes.map((n) => n.id)).toEqual(['child_40', 'child_41']);
    expect(payload1.selectionBounds).not.toBeNull();
    // Parents deduplicated to 1
    expect(payload1.parents).toHaveLength(1);
    expect(payload1.parents[0]!.id).toBe('parent_frame');
    expect(payload1.parents[0]!.childCount).toBe(80);
    expect(payload1.parents[0]!.autoLayout?.mode).toBe('HORIZONTAL');
    // Siblings capped at 60 out of 78 non-selected siblings, prioritizing neighbors around 40/41
    expect(payload1.totalSiblingsCount).toBe(78);
    expect(payload1.siblingsSummary).toHaveLength(60);
    expect(payload1.siblingsSummary.some((s) => s.id === 'child_39')).toBe(true);
    expect(payload1.siblingsSummary.some((s) => s.id === 'child_42')).toBe(true);
    expect(payload1.siblingsSummary.some((s) => s.id === 'child_0')).toBe(false);
    // Related AI annotations include child_40 and parent_frame, excluding unrelated child_0
    expect(payload1.aiAnnotations.map((a) => a.id).sort()).toEqual([
      'ann_child',
      'ann_parent',
    ]);
    expect(payload1.preview?.mimeType).toBe('image/webp');
    expect(Math.max(payload1.preview!.width, payload1.preview!.height)).toBeLessThanOrEqual(512);

    // 2. Explicit nodeIds with missing node & long-edge previewMaxSize clamping
    const res2 = await client.callTool('get_selection_context', {
      nodeIds: ['parent_frame', 'non_existent_node'],
      includePreview: true,
      previewFormat: 'png',
      previewMaxSize: 400,
    });
    const payload2 = parseJsonToolText<typeof payload1>(res2);
    expect(payload2.selectionSource).toBe('explicit');
    expect(payload2.missingNodeIds).toEqual(['non_existent_node']);
    expect(payload2.preview!.width).toBe(400);
    expect(payload2.preview!.height).toBeLessThanOrEqual(400);

    // 3. Empty selection skips preview image
    await backend.setSelection([]);
    const res3 = await client.callTool('get_selection_context', {
      includePreview: true,
    });
    expect(res3.content.some((c) => c.type === 'image')).toBe(false);
    const payload3 = parseJsonToolText<typeof payload1>(res3);
    expect(payload3.selectionBounds).toBeNull();
    expect(payload3.selectedNodes).toEqual([]);
  });

  it('bypasses GUI screenshot forwarding when captureScreenshot is called with bounds', async () => {
    const daemon = new VectorDaemonServer({
      host: '127.0.0.1',
      port: 0,
      writeDiscoveryFile: false,
      guiScreenshotTimeoutMs: 500,
    });
    const info = await daemon.start();
    cleanups.push(() => daemon.stop());

    const pageId = daemon.getDocumentState().activePageId;
    await daemon.dispatch({
      txId: 'tx_rect',
      actor: 'human',
      label: 'Add rect',
      ops: [{ op: 'create_node', parentId: pageId, node: makeRect('r1', pageId, 50, 50, 200, 120) }],
    });

    // Connect fake GUI client that fails if it ever receives screenshot_request
    let guiReceivedScreenshotReq = false;
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(info.wsUrl);
      cleanups.push(
        () =>
          new Promise<void>((r) => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.once('close', () => r());
              ws.close();
            } else {
              r();
            }
          })
      );
      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'auth', token: info.token, clientKind: 'gui' }));
      });
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8')) as { type: string };
        if (msg.type === 'snapshot') resolve();
        if (msg.type === 'screenshot_request') guiReceivedScreenshotReq = true;
      });
      ws.on('error', reject);
    });

    expect(daemon.hasConnectedGui()).toBe(true);
    const shot = await daemon.captureScreenshot({
      target: 'VIEWPORT',
      bounds: { x: 40, y: 40, width: 220, height: 140 },
      format: 'webp',
      previewMaxSize: 512,
    });
    expect(guiReceivedScreenshotReq).toBe(false);
    expect(shot.mimeType).toBe('image/webp');
    expect(shot.width).toBe(220);
    expect(shot.height).toBe(140);
  });
});

describe('P5 Synergy MCP: scopeNodeId atomic rollback & returnPreview', () => {
  it('enforces scopeNodeId on update_nodes and returns cropped preview when returnPreview=true', async () => {
    const backend = new LocalDocumentBackend();
    cleanups.push(() => backend.close());
    const doc = backend.getDocumentState();
    const pageId = doc.activePageId;

    const cardA = makeFrame('card_a', pageId, 0, 0, 300, 200, 'Card A');
    const childA = makeRect('child_a', 'card_a', 20, 20, 100, 60, 'Child A');
    const outsideB = makeRect('outside_b', pageId, 500, 0, 100, 60, 'Outside B');

    await backend.dispatch({
      txId: 'tx_scope_init',
      actor: 'human',
      label: 'Init cards',
      ops: [
        { op: 'create_node', parentId: pageId, node: cardA },
        { op: 'create_node', parentId: 'card_a', node: childA },
        { op: 'create_node', parentId: pageId, node: outsideB },
      ],
    });

    const client = await createInProcessMcpToolClient(backend, { profile: 'compact' });
    cleanups.push(() => client.close());

    const verBefore = backend.getDocumentState().version;

    // 1. Out-of-scope update must be atomically rejected BEFORE commit (including mixed in+out updates)
    const badRes = await client.callTool('update_nodes', {
      scopeNodeId: 'card_a',
      updates: [
        { nodeId: 'child_a', patch: { name: 'Should Not Commit' } },
        { nodeId: 'outside_b', patch: { name: 'Out of Scope' } },
      ],
    });
    expect(badRes.isError).toBe(true);
    const badJson = parseJsonToolText<{
      ok: boolean;
      rolledBack: boolean;
      error: { code: string; violatingNodeIds: string[] };
    }>(badRes);
    expect(badJson.ok).toBe(false);
    expect(badJson.rolledBack).toBe(true);
    expect(badJson.error.code).toBe('SCOPE_VIOLATION');
    expect(badJson.error.violatingNodeIds).toEqual(['outside_b']);
    expect(backend.getDocumentState().version).toBe(verBefore);
    expect(backend.getDocumentState().nodes.child_a?.name).toBe('Child A');
    expect(backend.getDocumentState().nodes.outside_b?.name).toBe('Outside B');

    // 2. Missing scopeNodeId rejected with SCOPE_NODE_NOT_FOUND
    const missingScopeRes = await client.callTool('update_nodes', {
      scopeNodeId: 'missing_scope',
      updates: [{ nodeId: 'child_a', patch: { name: 'Nope' } }],
    });
    expect(missingScopeRes.isError).toBe(true);
    expect(parseJsonToolText<{ error: { code: string } }>(missingScopeRes).error.code).toBe(
      'SCOPE_NODE_NOT_FOUND'
    );

    // 3. In-scope update with returnPreview=true succeeds and attaches WebP image
    const goodRes = await client.callTool('update_nodes', {
      scopeNodeId: 'card_a',
      returnPreview: true,
      previewFormat: 'webp',
      updates: [{ nodeId: 'child_a', patch: { name: 'Updated Child A', opacity: 0.75 } }],
    });
    expect(goodRes.isError).toBeFalsy();
    expect(goodRes.content.some((c) => c.type === 'image')).toBe(true);
    const goodJson = parseJsonToolText<{
      ok: boolean;
      version: number;
      preview?: { width: number; height: number; mimeType: string };
    }>(goodRes);
    expect(goodJson.ok).toBe(true);
    expect(goodJson.version).toBe(verBefore + 1);
    expect(goodJson.preview?.mimeType).toBe('image/webp');
    expect(backend.getDocumentState().nodes.child_a?.name).toBe('Updated Child A');
  });

  it('enforces scopeNodeId containment in use_design (including Auto Layout outer parent & structural ops)', async () => {
    const backend = new LocalDocumentBackend();
    cleanups.push(() => backend.close());
    const pageId = backend.getDocumentState().activePageId;

    const outer = makeFrame('outer', pageId, 0, 0, 600, 300, 'Outer AL');
    outer.autoLayout = {
      mode: 'HORIZONTAL',
      primaryAxisSizingMode: 'FIXED',
      counterAxisSizingMode: 'FIXED',
      primaryAxisAlignItems: 'MIN',
      counterAxisAlignItems: 'MIN',
      paddingTop: 16,
      paddingRight: 16,
      paddingBottom: 16,
      paddingLeft: 16,
      itemSpacing: 16,
      counterAxisSpacing: 0,
      strokesIncludedInLayout: false,
    };

    const scopedBox = makeFrame('scoped_box', 'outer', 16, 16, 150, 100, 'Scoped Box');
    const siblingBox = makeRect('sibling_box', 'outer', 182, 16, 120, 100, 'Sibling Box');

    await backend.dispatch({
      txId: 'tx_al_init',
      actor: 'human',
      label: 'Setup outer AL',
      ops: [
        { op: 'create_node', parentId: pageId, node: outer },
        { op: 'create_node', parentId: 'outer', node: scopedBox },
        { op: 'create_node', parentId: 'outer', node: siblingBox },
      ],
    });

    const ver0 = backend.getDocumentState().version;

    // 1. Out-of-scope update inside use_design -> rejected atomically
    const outRes = await executeUseDesign(backend, {
      scopeNodeId: 'scoped_box',
      code: `
        vec.createShape({ parentId: 'scoped_box', name: 'Inner', width: 40, height: 40 });
        vec.updateNode('sibling_box', { name: 'Hacked Sibling' });
      `,
    });
    expect(outRes.ok).toBe(false);
    if (!outRes.ok) {
      expect(outRes.rolledBack).toBe(true);
      expect(outRes.error.code).toBe('SCOPE_VIOLATION');
      expect(outRes.error.violatingNodeIds).toContain('sibling_box');
    }
    expect(backend.getDocumentState().version).toBe(ver0);
    expect(backend.getDocumentState().nodes.scoped_box?.childIds).toEqual([]);

    // 2. Structural escape ops targeting scopeNodeId itself (deleteNode, groupNodes, createComponent, upsertVariable) -> rejected
    for (const badCode of [
      `vec.deleteNode('scoped_box');`,
      `vec.groupNodes(['scoped_box'], 'Escaped');`,
      `vec.createComponent('scoped_box', { name: 'Comp' });`,
      `vec.upsertVariable('Theme', { name: 'bg', resolvedType: 'COLOR', valuesByMode: { Light: '#ffffff' } });`,
    ]) {
      const r = await executeUseDesign(backend, {
        scopeNodeId: 'scoped_box',
        code: badCode,
      });
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.rolledBack).toBe(true);
        expect(r.error.code).toBe('SCOPE_VIOLATION');
      }
      expect(backend.getDocumentState().version).toBe(ver0);
    }

    // 3. Modifying scopeNodeId's Auto Layout inside an Auto Layout parent succeeds!
    // Sandbox skips writing sibling ops so scope check passes, and LayoutResolver on commit updates sibling position.
    const okRes = await executeUseDesign(backend, {
      scopeNodeId: 'scoped_box',
      code: `
        vec.setAutoLayout('scoped_box', {
          mode: 'VERTICAL',
          primaryAxisSizingMode: 'AUTO',
          counterAxisSizingMode: 'AUTO',
          padding: 20,
          itemSpacing: 10,
        });
        vec.createShape({ parentId: 'scoped_box', name: 'Inner A', width: 220, height: 60 });
        vec.createShape({ parentId: 'scoped_box', name: 'Inner B', width: 220, height: 60 });
      `,
    });
    expect(okRes.ok).toBe(true);
    const docAfter = backend.getDocumentState();
    // Scoped box hugged to 220 + 40 = 260 wide; outer Auto Layout shifted sibling_box from x=182 to 16 + 260 + 16 = 292
    expect(docAfter.nodes.scoped_box?.size.width).toBe(260);
    expect(docAfter.nodes.sibling_box?.transform[4]).toBe(292);

    // 4. Calling use_design MCP tool with returnPreview=true attaches image block
    const client = await createInProcessMcpToolClient(backend, { profile: 'compact' });
    cleanups.push(() => client.close());
    const toolRes = await client.callTool('use_design', {
      scopeNodeId: 'scoped_box',
      returnPreview: true,
      previewFormat: 'png',
      code: `vec.createShape({ parentId: 'scoped_box', name: 'Inner C', width: 100, height: 30, fill: '#ef4444' });`,
    });
    expect(toolRes.isError).toBeFalsy();
    expect(toolRes.content.some((c) => c.type === 'image')).toBe(true);
    const toolJson = parseJsonToolText<{ ok: boolean; preview?: { mimeType: string } }>(
      toolRes
    );
    expect(toolJson.ok).toBe(true);
    expect(toolJson.preview?.mimeType).toBe('image/png');
  });
});

describe('P5 Synergy MCP: AI Annotations Lifecycle & Deleted Node Resilience', () => {
  it('supports create, list, resolve, reopen, delete, undo/redo, and deleted target nodes', async () => {
    const backend = new LocalDocumentBackend();
    cleanups.push(() => backend.close());
    const pageId = backend.getDocumentState().activePageId;

    await backend.dispatch({
      txId: 'tx_ann_nodes',
      actor: 'human',
      label: 'Add target rect',
      ops: [
        { op: 'create_node', parentId: pageId, node: makeRect('btn_1', pageId, 20, 20, 140, 44, 'Primary CTA') },
      ],
    });

    const fullClient = await createInProcessMcpToolClient(backend, { profile: 'full' });
    cleanups.push(() => fullClient.close());
    const compactClient = await createInProcessMcpToolClient(backend, { profile: 'compact' });
    cleanups.push(() => compactClient.close());

    // Cannot create on PAGE or missing node
    const badPagePin = await fullClient.callTool('create_ai_annotation', {
      nodeId: pageId,
      prompt: 'Invalid on page',
    });
    expect(badPagePin.isError).toBe(true);

    // Create pin via full tool
    const created = parseJsonToolText<{
      ok: boolean;
      annotation: { id: string; nodeId: string; status: string };
    }>(
      await fullClient.callTool('create_ai_annotation', {
        nodeId: 'btn_1',
        prompt: 'Increase border radius to 12px',
        author: 'human',
        anchorOffset: { x: 1, y: 0 },
      })
    );
    expect(created.ok).toBe(true);
    const pinId = created.annotation.id;

    // List via compact tool
    const listed1 = parseJsonToolText<{
      total: number;
      openCount: number;
      resolvedCount: number;
      annotations: Array<{ id: string; nodeExists: boolean; nodeName?: string; worldBounds?: { width: number } }>;
    }>(await compactClient.callTool('list_ai_annotations', {}));
    expect(listed1.total).toBe(1);
    expect(listed1.openCount).toBe(1);
    expect(listed1.resolvedCount).toBe(0);
    expect(listed1.annotations[0]!.nodeExists).toBe(true);
    expect(listed1.annotations[0]!.nodeName).toBe('Primary CTA');
    expect(listed1.annotations[0]!.worldBounds?.width).toBe(140);

    // Resolve via compact tool
    const resolved = parseJsonToolText<{
      ok: boolean;
      annotation: { status: string; resolvedBy?: string; resolutionNote?: string };
    }>(
      await compactClient.callTool('resolve_ai_annotation', {
        annotationId: pinId,
        status: 'resolved',
        resolvedBy: 'agy',
        resolutionNote: 'Applied cornerRadii [12,12,12,12]',
      })
    );
    expect(resolved.ok).toBe(true);
    expect(resolved.annotation.status).toBe('resolved');
    expect(resolved.annotation.resolvedBy).toBe('agy');

    // Filter by status=open returns 0, status=resolved returns 1
    const listedOpen = parseJsonToolText<typeof listed1>(
      await compactClient.callTool('list_ai_annotations', { status: 'open' })
    );
    expect(listedOpen.total).toBe(0);
    expect(listedOpen.resolvedCount).toBe(1);

    // Delete target node btn_1 and ensure list_ai_annotations handles nodeExists: false gracefully
    await compactClient.callTool('delete_nodes', { nodeIds: ['btn_1'] });
    const listedAfterNodeDelete = parseJsonToolText<typeof listed1>(
      await compactClient.callTool('list_ai_annotations', {})
    );
    expect(listedAfterNodeDelete.total).toBe(1);
    expect(listedAfterNodeDelete.annotations[0]!.nodeExists).toBe(false);
    expect(listedAfterNodeDelete.annotations[0]!.nodeName).toBeUndefined();

    // Delete annotation -> stores empty array []
    const delRes = parseJsonToolText<{ ok: boolean; annotationId: string }>(
      await fullClient.callTool('delete_ai_annotation', { annotationId: pinId })
    );
    expect(delRes.ok).toBe(true);
    expect(backend.getDocumentState().metadata.aiAnnotations).toEqual([]);

    // Undo delete_ai_annotation restores the annotation
    await compactClient.callTool('undo', { steps: 1 });
    expect(backend.getDocumentState().metadata.aiAnnotations).toHaveLength(1);
  });
});
