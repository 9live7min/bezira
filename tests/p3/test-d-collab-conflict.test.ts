import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  VectorDaemonServer,
  type WsClientToDaemonMessage,
  type WsDaemonToClientMessage,
} from '../../packages/mcp-server/dist/index.js';
import { loadMcpSdk, loadWsModule, parseJsonToolText } from './helpers.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('Test D — Human + AI Collaboration, Version Conflicts & Selective Rollback', () => {
  it('merges disjoint NODE_LEVEL edits, rejects overlapping STRICT/NODE_LEVEL conflicts, inspects visual metrics, and selectively rolls back via undoTransaction', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-test-d-'));
    tempDirs.push(tmpDir);
    const runtimeFile = path.join(tmpDir, 'runtime.json');

    const daemon = new VectorDaemonServer({
      host: '127.0.0.1',
      port: 0,
      runtimeFilePath: runtimeFile,
      allowedOutputDirs: [tmpDir],
      guiScreenshotTimeoutMs: 300,
    });

    const { Client, StreamableHTTPClientTransport } = await loadMcpSdk();
    const WebSocket = await loadWsModule();

    let client: InstanceType<typeof Client> | null = null;
    let transport: InstanceType<typeof StreamableHTTPClientTransport> | null = null;
    let ws: InstanceType<typeof WebSocket> | null = null;

    try {
      const info = await daemon.start();
      const wsEvents: WsDaemonToClientMessage[] = [];

      ws = new WebSocket(info.wsUrl);
      await new Promise<void>((resolve, reject) => {
        ws!.on('open', () => {
          ws!.send(
            JSON.stringify({
              type: 'auth',
              token: info.token,
              clientKind: 'mcp-proxy',
            } satisfies WsClientToDaemonMessage)
          );
        });
        ws!.on('message', (raw) => {
          const msg = JSON.parse(raw.toString('utf8')) as WsDaemonToClientMessage;
          wsEvents.push(msg);
          if (msg.type === 'snapshot') resolve();
        });
        ws!.on('error', reject);
      });

      transport = new StreamableHTTPClientTransport(new URL(info.httpUrl));
      client = new Client({ name: 'test-d-ai-client', version: '1.0.0' });
      await client.connect(transport);

      // Setup Artboard + NodeA + NodeB via AI
      const setup = parseJsonToolText(
        (await client.callTool({
          name: 'use_design',
          arguments: {
            label: 'Setup Collab Nodes',
            code: `
              const frame = vec.createFrame({ name: 'CollabBoard', width: 400, height: 300, isArtboard: true, fill: '#ffffff' });
              const nodeA = vec.createShape({ parentId: frame, shapeKind: 'RECTANGLE', name: 'NodeA', x: 20, y: 40, width: 100, height: 80, fill: '#2563eb' });
              const nodeB = vec.createShape({ parentId: frame, shapeKind: 'ELLIPSE', name: 'NodeB', x: 200, y: 40, width: 100, height: 80, fill: '#10b981' });
              ({ frame, nodeA, nodeB });
            `,
          },
        })) as any
      );
      expect(setup.ok).toBe(true);
      const { frame: frameId, nodeA, nodeB } = setup.result as {
        frame: string;
        nodeA: string;
        nodeB: string;
      };
      const baseV = setup.version as number;

      // 1. Human modifies NodeA via WS with baseVersion = baseV
      const reqId1 = 'human_tx_1';
      const humanAck1 = new Promise<Extract<WsDaemonToClientMessage, { type: 'tx_applied' }>>(
        (resolve) => {
          const onMsg = (raw: any) => {
            const m = JSON.parse(raw.toString('utf8')) as WsDaemonToClientMessage;
            if (m.type === 'tx_applied' && m.requestId === reqId1) {
              ws!.off('message', onMsg);
              resolve(m);
            }
          };
          ws!.on('message', onMsg);
        }
      );
      ws.send(
        JSON.stringify({
          type: 'dispatch_tx',
          requestId: reqId1,
          docId: info.activeDocId,
          tx: {
            txId: 'human_move_a',
            actor: 'human',
            label: 'Human moves NodeA',
            baseVersion: baseV,
            conflictPolicy: 'NODE_LEVEL',
            ops: [
              {
                op: 'update_node',
                nodeId: nodeA,
                patch: { transform: [1, 0, 0, 1, 60, 40] },
              },
            ],
          },
        } satisfies WsClientToDaemonMessage)
      );
      const ack1 = await humanAck1;
      expect(ack1.result.ok).toBe(true);

      // 2. AI concurrently modifies disjoint NodeB with stale baseVersion = baseV under NODE_LEVEL -> merges cleanly!
      const disjointRes = parseJsonToolText(
        (await client.callTool({
          name: 'update_nodes',
          arguments: {
            baseVersion: baseV,
            conflictPolicy: 'NODE_LEVEL',
            updates: [{ nodeId: nodeB, patch: { x: 240 } }],
          },
        })) as any
      );
      expect(disjointRes.ok).toBe(true);
      expect(daemon.getDocumentState().nodes[nodeA]!.transform[4]).toBe(60);
      expect(daemon.getDocumentState().nodes[nodeB]!.transform[4]).toBe(240);

      // 3. Stale STRICT conflict on NodeB fails
      const strictConflict = (await client.callTool({
        name: 'update_nodes',
        arguments: {
          baseVersion: baseV,
          conflictPolicy: 'STRICT',
          updates: [{ nodeId: nodeB, patch: { y: 120 } }],
        },
      })) as any;
      expect(strictConflict.isError).toBe(true);
      const strictBody = parseJsonToolText(strictConflict);
      expect(strictBody.details.code).toBe('VERSION_CONFLICT');

      // 4. Stale NODE_LEVEL conflict on overlapping NodeA fails with conflictingNodeIds
      const nodeConflict = (await client.callTool({
        name: 'update_nodes',
        arguments: {
          baseVersion: baseV,
          conflictPolicy: 'NODE_LEVEL',
          updates: [{ nodeId: nodeA, patch: { x: 999 } }],
        },
      })) as any;
      expect(nodeConflict.isError).toBe(true);
      const nodeConflictBody = parseJsonToolText(nodeConflict);
      expect(nodeConflictBody.details.code).toBe('VERSION_CONFLICT');
      expect(nodeConflictBody.details.conflictingNodeIds).toContain(nodeA);
      // Integrity preserved: NodeA remains at x=60
      expect(daemon.getDocumentState().nodes[nodeA]!.transform[4]).toBe(60);

      // 5. AI inspects canvas visually via capture_screenshot + inspect_visual_metrics
      const shot = (await client.callTool({
        name: 'capture_screenshot',
        arguments: { target: 'ARTBOARD', nodeId: frameId, format: 'png' },
      })) as any;
      const imgBlock = shot.content.find((c: any) => c.type === 'image');
      expect(Buffer.from(imgBlock.data, 'base64').subarray(0, 4)).toEqual(
        Buffer.from([0x89, 0x50, 0x4e, 0x47])
      );

      const metrics = parseJsonToolText(
        (await client.callTool({
          name: 'inspect_visual_metrics',
          arguments: { target: 'ARTBOARD', nodeId: frameId },
        })) as any
      );
      expect(metrics.metrics.nonEmptyPixelRatio).toBeGreaterThan(0.9);

      // 6. AI performs an edit on NodeB, then selectively rolls back THAT transaction while keeping Human's NodeA edit
      const latestVer = daemon.getDocumentState().version;
      const aiEdit = parseJsonToolText(
        (await client.callTool({
          name: 'update_nodes',
          arguments: {
            baseVersion: latestVer,
            updates: [{ nodeId: nodeB, patch: { y: 180 } }],
          },
        })) as any
      );
      expect(aiEdit.ok).toBe(true);
      expect(daemon.getDocumentState().nodes[nodeB]!.transform[5]).toBe(180);

      const rollbackRes = parseJsonToolText(
        (await client.callTool({
          name: 'rollback_transaction',
          arguments: { txId: aiEdit.txId },
        })) as any
      );
      expect(rollbackRes.ok).toBe(true);
      expect(rollbackRes.rolledBack).toBe(true);

      await new Promise((r) => setTimeout(r, 40));
      // NodeB reverted to y=40 while Human's NodeA edit at x=60 remains intact
      expect(daemon.getDocumentState().nodes[nodeB]!.transform[5]).toBe(40);
      expect(daemon.getDocumentState().nodes[nodeA]!.transform[4]).toBe(60);
      expect(wsEvents.some((e) => e.type === 'tx_applied')).toBe(true);
    } finally {
      if (ws && ws.readyState <= 1) ws.close();
      if (transport) await transport.close().catch(() => {});
      if (client) await client.close().catch(() => {});
      await daemon.stop();
    }
  }, 20_000);
});
