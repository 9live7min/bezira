import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  CallToolResultSchema,
  ResourceUpdatedNotificationSchema,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';
import {
  createBaseNodeFields,
  createEmptyDocument,
  type ArtboardRefNode,
  type FrameNode,
  type ShapeNode,
} from '@vector/core-doc';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import {
  createInProcessMcpToolClient,
  createVectorMcpServer,
  DaemonClientProxy,
  executeUseDesign,
  LocalDocumentBackend,
  VectorDaemonServer,
  type InProcessCallToolResult,
  type WsClientToDaemonMessage,
  type WsDaemonToClientMessage,
} from '../index.js';

function parseJsonToolText<T = Record<string, unknown>>(res: unknown): T {
  const blocks =
    typeof res === 'object' &&
    res !== null &&
    Array.isArray((res as { content?: unknown }).content)
      ? ((res as { content: unknown[] }).content)
      : [];
  const textBlock = blocks.find(
    (c): c is { type: 'text'; text: string } =>
      typeof c === 'object' &&
      c !== null &&
      (c as { type?: unknown }).type === 'text' &&
      typeof (c as { text?: unknown }).text === 'string'
  );
  if (!textBlock) {
    throw new Error('Expected text content block in tool result.');
  }
  return JSON.parse(textBlock.text) as T;
}

function makeArtboard(
  id: string,
  parentId: string,
  x: number,
  y: number,
  w: number,
  h: number,
  name: string,
  color = { r: 0.94, g: 0.96, b: 1, a: 1 }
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
          color,
        },
      ],
    }),
    clipContent: true,
    layoutGrids: [],
    isArtboard: true,
  };
}

function makeRect(
  id: string,
  parentId: string,
  x: number,
  y: number,
  w: number,
  h: number,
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

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

describe('T4 ArtboardRef MCP tools & use_design sandbox API', () => {
  it('creates ARTBOARD_REF via create_artboard_ref and filters via query_nodes', async () => {
    const backend = new LocalDocumentBackend();
    cleanups.push(() => backend.close());
    const pageId = backend.getDocumentState().activePageId;

    await backend.dispatch({
      txId: 'tx_init_ref',
      actor: 'human',
      label: 'Init source artboard',
      ops: [
        {
          op: 'create_node',
          parentId: pageId,
          node: makeArtboard('ab_src', pageId, 0, 0, 400, 300, 'Hero Screen'),
        },
        {
          op: 'create_node',
          parentId: 'ab_src',
          node: makeRect('hero_rect', 'ab_src', 24, 24, 160, 90, 'Hero Card'),
        },
      ],
    });

    const client = await createInProcessMcpToolClient(backend, { profile: 'full' });
    cleanups.push(() => client.close());

    const res = await client.callTool('create_artboard_ref', {
      sourceNodeId: 'ab_src',
      x: 500,
      y: 40,
      width: 200,
      height: 150,
      scaleMode: 'COVER',
      cornerRadius: 16,
      clipContent: true,
      modeOverrides: { col_theme: 'mode_dark' },
    });
    expect(res.isError).toBeFalsy();

    const payload = parseJsonToolText<{
      ok: boolean;
      nodeId: string;
      sourceNodeId: string;
      parentId: string;
      width: number;
      height: number;
      scaleMode: string;
    }>(res);
    expect(payload.ok).toBe(true);
    expect(payload.sourceNodeId).toBe('ab_src');
    expect(payload.parentId).toBe(pageId);
    expect(payload.width).toBe(200);
    expect(payload.height).toBe(150);
    expect(payload.scaleMode).toBe('COVER');

    const refNode = backend.getDocumentState().nodes[payload.nodeId] as ArtboardRefNode;
    expect(refNode.type).toBe('ARTBOARD_REF');
    expect(refNode.name).toBe('Hero Screen Ref');
    expect(refNode.transform).toEqual([1, 0, 0, 1, 500, 40]);
    expect(refNode.cornerRadii).toEqual([16, 16, 16, 16]);
    expect(refNode.modeOverrides).toEqual({ col_theme: 'mode_dark' });

    const queried = parseJsonToolText<{
      items: Array<{ id: string; type: string; sourceNodeId: string }>;
      totalMatched: number;
    }>(
      await client.callTool('query_nodes', {
        type: 'ARTBOARD_REF',
      })
    );
    expect(queried.totalMatched).toBe(1);
    expect(queried.items[0]!.id).toBe(payload.nodeId);
    expect(queried.items[0]!.sourceNodeId).toBe('ab_src');
  });

  it('creates stitched artboards in VERTICAL, HORIZONTAL, and GRID layouts with title bar & fitWidth/fitHeight', async () => {
    const backend = new LocalDocumentBackend();
    cleanups.push(() => backend.close());
    const pageId = backend.getDocumentState().activePageId;

    await backend.dispatch({
      txId: 'tx_init_stitch',
      actor: 'human',
      label: 'Create source artboards',
      ops: [
        {
          op: 'create_node',
          parentId: pageId,
          node: makeArtboard('ab_1', pageId, 0, 0, 400, 800, 'Screen 1'),
        },
        {
          op: 'create_node',
          parentId: pageId,
          node: makeArtboard('ab_2', pageId, 440, 0, 200, 400, 'Screen 2'),
        },
        {
          op: 'create_node',
          parentId: pageId,
          node: makeArtboard('ab_3', pageId, 680, 0, 300, 600, 'Screen 3'),
        },
      ],
    });

    const client = await createInProcessMcpToolClient(backend, { profile: 'full' });
    cleanups.push(() => client.close());

    // 1. VERTICAL with fitWidth & showTitleBar & non-overlapping default placement
    const vRes = parseJsonToolText<{
      ok: boolean;
      artboardId: string;
      refNodeIds: string[];
      titleNodeId?: string;
      width: number;
      height: number;
    }>(
      await client.callTool('create_stitched_artboard', {
        sourceNodeIds: ['ab_1', 'ab_2'],
        name: 'Mobile Showcase',
        layout: 'VERTICAL',
        fitWidth: 200,
        gap: 20,
        padding: 30,
        align: 'CENTER',
        showTitleBar: true,
        titleFontSize: 24,
        itemCornerRadius: 12,
      })
    );
    expect(vRes.ok).toBe(true);
    expect(vRes.refNodeIds).toHaveLength(2);
    expect(vRes.titleNodeId).toBeDefined();

    const doc1 = backend.getDocumentState();
    const vArtboard = doc1.nodes[vRes.artboardId] as FrameNode;
    expect(vArtboard.isArtboard).toBe(true);
    expect(vArtboard.clipContent).toBe(true);
    // Placed to the right of ab_3 (680 + 300 = 980 -> +80 = 1060)
    expect(vArtboard.transform[4]).toBeGreaterThanOrEqual(980);
    // Both items scaled proportionally to width=200 => height=400 each
    const vRef0 = doc1.nodes[vRes.refNodeIds[0]!] as ArtboardRefNode;
    const vRef1 = doc1.nodes[vRes.refNodeIds[1]!] as ArtboardRefNode;
    expect(vRef0.size).toEqual({ width: 200, height: 400 });
    expect(vRef1.size).toEqual({ width: 200, height: 400 });
    expect(vRef0.cornerRadii).toEqual([12, 12, 12, 12]);
    expect(vRef1.transform[5]).toBe(vRef0.transform[5] + 400 + 20);

    // 2. HORIZONTAL with fitHeight
    const hRes = parseJsonToolText<{
      ok: boolean;
      artboardId: string;
      refNodeIds: string[];
      width: number;
      height: number;
    }>(
      await client.callTool('create_stitched_artboard', {
        sourceNodeIds: ['ab_1', 'ab_2'],
        layout: 'HORIZONTAL',
        fitHeight: 400,
        gap: 24,
        padding: 20,
        x: 0,
        y: 1000,
      })
    );
    expect(hRes.ok).toBe(true);
    expect(hRes.height).toBe(440); // 20 + 400 + 20
    expect(hRes.width).toBe(464); // 20 + 200 + 24 + 200 + 20

    // 3. GRID with 2 columns
    const gRes = parseJsonToolText<{
      ok: boolean;
      artboardId: string;
      refNodeIds: string[];
      width: number;
      height: number;
    }>(
      await client.callTool('create_stitched_artboard', {
        sourceNodeIds: ['ab_1', 'ab_2', 'ab_3'],
        layout: 'GRID',
        columns: 2,
        fitWidth: 100,
        gap: 10,
        padding: 20,
        x: 600,
        y: 1000,
      })
    );
    expect(gRes.ok).toBe(true);
    expect(gRes.refNodeIds).toHaveLength(3);
    // Width = 20 + 100 + 10 + 100 + 20 = 250
    // Row 0 height = max(200, 200) = 200, Row 1 height = 200 => Total height = 20 + 200 + 10 + 200 + 20 = 450
    expect(gRes.width).toBe(250);
    expect(gRes.height).toBe(450);
  });

  it('supports vec.createArtboardRef & vec.createStitchedArtboard in use_design with dryRun, scopeNodeId, and maxOps rollback', async () => {
    const backend = new LocalDocumentBackend();
    cleanups.push(() => backend.close());
    const pageId = backend.getDocumentState().activePageId;

    await backend.dispatch({
      txId: 'tx_sandbox_init',
      actor: 'human',
      label: 'Init sandbox nodes',
      ops: [
        {
          op: 'create_node',
          parentId: pageId,
          node: makeArtboard('ab_a', pageId, 0, 0, 300, 200, 'Alpha'),
        },
        {
          op: 'create_node',
          parentId: pageId,
          node: makeArtboard('ab_b', pageId, 340, 0, 300, 200, 'Beta'),
        },
        {
          op: 'create_node',
          parentId: pageId,
          node: makeArtboard('scope_box', pageId, 0, 300, 800, 600, 'Scope Box'),
        },
      ],
    });

    const ver0 = backend.getDocumentState().version;

    // 1. dryRun plans ops without mutating document
    const dryRes = await executeUseDesign(backend, {
      dryRun: true,
      code: `
        const refId = vec.createArtboardRef({
          parentId: 'scope_box',
          sourceNodeId: 'ab_a',
          x: 20,
          y: 20,
          scaleMode: 'STRETCH',
        });
        const stitched = vec.createStitchedArtboard({
          parentId: 'scope_box',
          sourceNodeIds: ['ab_a', 'ab_b'],
          layout: 'HORIZONTAL',
          gap: 16,
          padding: 16,
        });
        return { refId, stitched };
      `,
    });
    expect(dryRes.ok).toBe(true);
    if (dryRes.ok) {
      expect(dryRes.dryRun).toBe(true);
      expect(dryRes.plannedOps).toHaveLength(4); // 1 ref + 1 stitched frame + 2 child refs
    }
    expect(backend.getDocumentState().version).toBe(ver0);

    // 2. scopeNodeId violation rolls back atomically
    const outScope = await executeUseDesign(backend, {
      scopeNodeId: 'scope_box',
      code: `
        vec.createArtboardRef({
          parentId: 'scope_box',
          sourceNodeId: 'ab_a',
        });
        vec.createArtboardRef({
          sourceNodeId: 'ab_b',
        });
      `,
    });
    expect(outScope.ok).toBe(false);
    if (!outScope.ok) {
      expect(outScope.rolledBack).toBe(true);
      expect(outScope.error.code).toBe('SCOPE_VIOLATION');
    }
    expect(backend.getDocumentState().version).toBe(ver0);
    expect(backend.getDocumentState().nodes.scope_box?.childIds).toEqual([]);

    // 3. maxOps overflow rolls back atomically
    const maxOpsRes = await executeUseDesign(backend, {
      maxOps: 2,
      code: `
        vec.createStitchedArtboard({
          parentId: 'scope_box',
          sourceNodeIds: ['ab_a', 'ab_b'],
        });
      `,
    });
    expect(maxOpsRes.ok).toBe(false);
    if (!maxOpsRes.ok) {
      expect(maxOpsRes.rolledBack).toBe(true);
      expect(maxOpsRes.error.message).toMatch(/Operation limit exceeded/i);
    }
    expect(backend.getDocumentState().version).toBe(ver0);

    // 4. Valid scoped execution commits cleanly
    const okRes = await executeUseDesign(backend, {
      scopeNodeId: 'scope_box',
      code: `
        const refId = vec.createArtboardRef({
          parentId: 'scope_box',
          sourceNodeId: 'ab_a',
          x: 10,
          y: 10,
          cornerRadius: 8,
        });
        const stitched = vec.createStitchedArtboard({
          parentId: 'scope_box',
          sourceNodeIds: ['ab_a', 'ab_b'],
          layout: 'VERTICAL',
          gap: 20,
          padding: 20,
          x: 340,
          y: 10,
        });
        return { refId, stitched };
      `,
    });
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      const val = okRes.result as {
        refId: string;
        stitched: { artboardId: string; refNodeIds: string[]; width: number; height: number };
      };
      const docAfter = backend.getDocumentState();
      expect(docAfter.nodes[val.refId]?.type).toBe('ARTBOARD_REF');
      expect(docAfter.nodes[val.stitched.artboardId]?.type).toBe('FRAME');
      expect(val.stitched.refNodeIds).toHaveLength(2);
      expect(val.stitched.width).toBe(340); // 20 + 300 + 20
      expect(val.stitched.height).toBe(460); // 20 + 200 + 20 + 200 + 20
    }
  });

  it('rejects invalid sources and direct/transitive ARTBOARD_REF cycles without mutating doc', async () => {
    const backend = new LocalDocumentBackend();
    cleanups.push(() => backend.close());
    const doc = backend.getDocumentState();
    const pageId = doc.activePageId;

    await backend.dispatch({
      txId: 'tx_cycle_setup',
      actor: 'human',
      label: 'Setup cycle test nodes',
      ops: [
        {
          op: 'create_node',
          parentId: pageId,
          node: makeArtboard('frame_a', pageId, 0, 0, 400, 300, 'Frame A'),
        },
        {
          op: 'create_node',
          parentId: 'frame_a',
          node: makeArtboard('frame_a_child', 'frame_a', 20, 20, 180, 120, 'Nested Frame'),
        },
        {
          op: 'create_node',
          parentId: 'frame_a',
          node: makeRect('leaf_rect', 'frame_a', 220, 20, 80, 80, 'Leaf Rect'),
        },
        {
          op: 'create_node',
          parentId: pageId,
          node: makeArtboard('frame_b', pageId, 500, 0, 400, 300, 'Frame B'),
        },
      ],
    });

    const client = await createInProcessMcpToolClient(backend, { profile: 'full' });
    cleanups.push(() => client.close());

    // Create Ref inside Frame A pointing to Frame B (valid)
    const validRef = await client.callTool('create_artboard_ref', {
      parentId: 'frame_a',
      sourceNodeId: 'frame_b',
    });
    expect(validRef.isError).toBeFalsy();

    const verBeforeRejects = backend.getDocumentState().version;

    // 1. Missing source node
    const missingSrc = await client.callTool('create_artboard_ref', {
      sourceNodeId: 'does_not_exist',
    });
    expect(missingSrc.isError).toBe(true);

    // 2. DOCUMENT / PAGE source rejected
    const docSrc = await client.callTool('create_artboard_ref', {
      sourceNodeId: doc.id,
    });
    expect(docSrc.isError).toBe(true);

    const pageSrc = await client.callTool('create_artboard_ref', {
      sourceNodeId: pageId,
    });
    expect(pageSrc.isError).toBe(true);

    // 3. Direct self-cycle: placing ref inside frame_a pointing to frame_a
    const selfCycle = await client.callTool('create_artboard_ref', {
      parentId: 'frame_a',
      sourceNodeId: 'frame_a',
    });
    expect(selfCycle.isError).toBe(true);

    // 4. Ancestor cycle: placing ref inside frame_a_child pointing to frame_a
    const ancestorCycle = await client.callTool('create_artboard_ref', {
      parentId: 'frame_a_child',
      sourceNodeId: 'frame_a',
    });
    expect(ancestorCycle.isError).toBe(true);

    // 5. Transitive cycle: frame_a already has ref -> frame_b; placing ref -> frame_a inside frame_b must fail
    const transitiveCycle = await client.callTool('create_artboard_ref', {
      parentId: 'frame_b',
      sourceNodeId: 'frame_a',
    });
    expect(transitiveCycle.isError).toBe(true);

    // 6. Non-container parent rejected
    const nonContainerParent = await client.callTool('create_artboard_ref', {
      parentId: 'leaf_rect',
      sourceNodeId: 'frame_b',
    });
    expect(nonContainerParent.isError).toBe(true);

    // 7. create_stitched_artboard rejects empty sourceNodeIds & invalid source
    const emptyStitch = await client.callTool('create_stitched_artboard', {
      sourceNodeIds: [],
    });
    expect(emptyStitch.isError).toBe(true);

    const invalidStitchSrc = await client.callTool('create_stitched_artboard', {
      sourceNodeIds: ['frame_a', 'missing_src'],
    });
    expect(invalidStitchSrc.isError).toBe(true);

    // Document version untouched across all rejections
    expect(backend.getDocumentState().version).toBe(verBeforeRejects);
  });

  it('propagates live sync updates/notifications and supports begin_transaction / rollback_transaction', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vector-abref-sync-'));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const runtimeFilePath = join(dir, 'runtime.json');

    const initialDoc = createEmptyDocument('Live ArtboardRef');
    const pageId = initialDoc.activePageId;
    const daemon = new VectorDaemonServer({
      runtimeFilePath,
      initialDoc,
    });
    const info = await daemon.start();
    cleanups.push(() => daemon.stop());

    await daemon.dispatch({
      txId: 'tx_live_seed',
      actor: 'human',
      label: 'Seed live artboards',
      ops: [
        {
          op: 'create_node',
          parentId: pageId,
          node: makeArtboard('live_ab1', pageId, 0, 0, 320, 240, 'Live A'),
        },
        {
          op: 'create_node',
          parentId: pageId,
          node: makeArtboard('live_ab2', pageId, 360, 0, 320, 240, 'Live B'),
        },
      ],
    });

    const gui = new WebSocket(info.wsUrl);
    const wsMessages: WsDaemonToClientMessage[] = [];
    gui.on('message', (raw) => {
      wsMessages.push(JSON.parse(raw.toString('utf8')) as WsDaemonToClientMessage);
    });
    const sendWs = (msg: WsClientToDaemonMessage) => gui.send(JSON.stringify(msg));
    await once(gui, 'open');
    sendWs({ type: 'auth', clientKind: 'gui', token: info.token });
    cleanups.push(async () => {
      gui.terminate();
    });
    await vi.waitFor(() => expect(daemon.hasConnectedGui()).toBe(true));

    const proxy = new DaemonClientProxy({ runtimeFilePath });
    expect(await proxy.connect()).toBe(true);
    cleanups.push(() => proxy.close());

    const server = createVectorMcpServer({ backend: proxy, profile: 'full' });
    const client = new Client({ name: 'abref-live-test', version: '1.0.0' });
    const resourceUpdates: string[] = [];
    client.setNotificationHandler(ResourceUpdatedNotificationSchema, (notif) => {
      resourceUpdates.push(notif.params.uri);
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await server.connect(st);
    await client.connect(ct);
    cleanups.push(async () => {
      await client.close();
      await server.close();
    });

    await client.callTool({
      name: 'subscribe_changes',
      arguments: { enableNotifications: true },
    });

    // 1. Staged transaction rollback leaves daemon & proxy untouched
    const beginRes = parseJsonToolText<{ ok: boolean; txId: string }>(
      await client.callTool(
        { name: 'begin_transaction', arguments: { label: 'Staged Ref' } },
        CallToolResultSchema
      )
    );
    expect(beginRes.ok).toBe(true);

    const stagedRef = parseJsonToolText<{ ok: boolean; nodeId: string }>(
      await client.callTool(
        {
          name: 'create_artboard_ref',
          arguments: { txId: beginRes.txId, sourceNodeId: 'live_ab1', x: 800, y: 0 },
        },
        CallToolResultSchema
      )
    );
    expect(stagedRef.ok).toBe(true);
    expect(daemon.getDocumentState().nodes[stagedRef.nodeId]).toBeUndefined();

    const stagedRollback = parseJsonToolText<{ ok: boolean; rolledBack: boolean; staged: boolean }>(
      await client.callTool(
        {
          name: 'rollback_transaction',
          arguments: { txId: beginRes.txId },
        },
        CallToolResultSchema
      )
    );
    expect(stagedRollback).toMatchObject({ ok: true, rolledBack: true, staged: true });
    expect(daemon.getDocumentState().nodes[stagedRef.nodeId]).toBeUndefined();

    // 2. Live committed create_stitched_artboard syncs across daemon, proxy, GUI WS, and MCP notifications
    const verBeforeCommit = daemon.getDocumentState().version;
    const stitched = parseJsonToolText<{
      ok: boolean;
      artboardId: string;
      refNodeIds: string[];
      txId: string;
      version: number;
    }>(
      await client.callTool(
        {
          name: 'create_stitched_artboard',
          arguments: {
            sourceNodeIds: ['live_ab1', 'live_ab2'],
            name: 'Live Stitched',
            layout: 'HORIZONTAL',
            gap: 32,
            padding: 24,
          },
        },
        CallToolResultSchema
      )
    );
    expect(stitched.ok).toBe(true);
    expect(daemon.getDocumentState().nodes[stitched.artboardId]?.type).toBe('FRAME');
    for (const rid of stitched.refNodeIds) {
      expect(daemon.getDocumentState().nodes[rid]?.type).toBe('ARTBOARD_REF');
    }

    await vi.waitFor(() => {
      expect(proxy.getDocumentState().nodes[stitched.artboardId]).toBeDefined();
      expect(
        wsMessages.some(
          (m) =>
            m.type === 'tx_applied' &&
            m.result.ok &&
            m.result.createdNodeIds.includes(stitched.artboardId)
        )
      ).toBe(true);
      expect(resourceUpdates).toContain('vector://document/summary');
    });

    // 3. Committed transaction rollback selectively undoes create_stitched_artboard
    const commitRollback = parseJsonToolText<{ ok: boolean; rolledBack: boolean; staged: boolean }>(
      await client.callTool(
        {
          name: 'rollback_transaction',
          arguments: { txId: stitched.txId },
        },
        CallToolResultSchema
      )
    );
    expect(commitRollback).toMatchObject({ ok: true, rolledBack: true, staged: false });
    expect(daemon.getDocumentState().nodes[stitched.artboardId]).toBeUndefined();
    for (const rid of stitched.refNodeIds) {
      expect(daemon.getDocumentState().nodes[rid]).toBeUndefined();
    }
    await vi.waitFor(() => {
      expect(proxy.getDocumentState().nodes[stitched.artboardId]).toBeUndefined();
      expect(daemon.getDocumentState().version).toBeGreaterThan(verBeforeCommit);
    });
  });
});
