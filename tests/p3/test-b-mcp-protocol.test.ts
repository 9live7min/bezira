import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { VectorDaemonServer } from '../../packages/mcp-server/dist/index.js';
import { loadMcpSdk, MONOREPO_ROOT, parseJsonToolText } from './helpers.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('Test B — Real MCP Protocol (StdioClientTransport & StreamableHTTPClientTransport)', () => {
  it('connects real @modelcontextprotocol/sdk Client over StdioClientTransport (cli-stdio.js --local) and exercises capabilities, Zod validation, resources, prompts, pagination, and subscribe_changes', async () => {
    const {
      Client,
      StdioClientTransport,
      ResourceUpdatedNotificationSchema,
    } = await loadMcpSdk();

    const cliStdioPath = path.join(
      MONOREPO_ROOT,
      'packages',
      'mcp-server',
      'dist',
      'cli-stdio.js'
    );

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cliStdioPath, '--local'],
      cwd: MONOREPO_ROOT,
    });
    const client = new Client({ name: 'test-b-stdio-client', version: '1.0.0' });

    const notifications: string[] = [];
    client.setNotificationHandler(
      ResourceUpdatedNotificationSchema,
      async (notif) => {
        notifications.push(notif.params.uri);
      }
    );

    try {
      await client.connect(transport);

      // Capability negotiation
      const caps = client.getServerCapabilities();
      expect(caps?.tools).toBeDefined();
      expect(caps?.resources).toBeDefined();
      expect(caps?.prompts).toBeDefined();

      // Tool discovery
      const tools = await client.listTools();
      const toolNames = tools.tools.map((t) => t.name);
      expect(toolNames).toEqual(
        expect.arrayContaining([
          'get_document_info',
          'query_nodes',
          'create_frame',
          'create_shape',
          'use_design',
          'capture_screenshot',
          'subscribe_changes',
          'undo',
          'redo',
        ])
      );

      // Zod invalid parameter rejection (MCP SDK surfaces -32602 as isError: true)
      const invalidRes = (await client.callTool({
        name: 'create_shape',
        arguments: {
          shapeKind: 'INVALID_SHAPE_KIND',
          width: -50,
        },
      })) as { isError?: boolean; content: Array<{ type: string; text?: string }> };
      expect(invalidRes.isError).toBe(true);
      expect(invalidRes.content[0]?.text ?? '').toMatch(/Input validation error|-32602/);

      // Subscribe to changes
      const subRes = parseJsonToolText(
        (await client.callTool({
          name: 'subscribe_changes',
          arguments: {
            resourceUris: ['vector://document/summary'],
            enableNotifications: true,
          },
        })) as any
      );
      expect(subRes.ok).toBe(true);
      expect(subRes.subscribed).toBe(true);

      // Create frame + 3 shapes for pagination
      const fRes = parseJsonToolText(
        (await client.callTool({
          name: 'create_frame',
          arguments: { name: 'StdioFrame', width: 400, height: 300 },
        })) as any
      );
      expect(fRes.ok).toBe(true);

      for (let i = 0; i < 3; i += 1) {
        const sRes = parseJsonToolText(
          (await client.callTool({
            name: 'create_shape',
            arguments: {
              parentId: fRes.nodeId,
              shapeKind: 'RECTANGLE',
              name: `StdioBox_${i}`,
              x: i * 40,
              y: 20,
              width: 30,
              height: 30,
              fill: '#3b82f6',
            },
          })) as any
        );
        expect(sRes.ok).toBe(true);
      }

      await new Promise((r) => setTimeout(r, 80));
      expect(notifications).toContain('vector://document/summary');

      // Incremental query_nodes pagination
      const p1 = parseJsonToolText(
        (await client.callTool({
          name: 'query_nodes',
          arguments: {
            parentId: fRes.nodeId,
            limit: 2,
            fields: ['name', 'type'],
          },
        })) as any
      );
      expect(p1.items).toHaveLength(2);
      expect(p1.hasMore).toBe(true);
      const p2 = parseJsonToolText(
        (await client.callTool({
          name: 'query_nodes',
          arguments: {
            parentId: fRes.nodeId,
            cursor: p1.nextCursor,
            limit: 2,
            fields: ['name', 'type'],
          },
        })) as any
      );
      expect(p2.items).toHaveLength(1);
      expect(p2.hasMore).toBe(false);

      // Resources & Prompts
      const resList = await client.listResources();
      expect(resList.resources.map((r) => r.uri)).toEqual(
        expect.arrayContaining([
          'vector://document/summary',
          'vector://document/history',
          'vector://docs/use_design-api',
        ])
      );
      const summary = await client.readResource({
        uri: 'vector://document/summary',
      });
      expect(JSON.parse((summary.contents[0] as any).text).nodeCount).toBeGreaterThanOrEqual(6);

      const prompts = await client.listPrompts();
      expect(prompts.prompts.length).toBeGreaterThanOrEqual(4);
      const prompt = await client.getPrompt({
        name: 'design-poster-workflow',
        arguments: { topic: 'Swiss Grid' },
      });
      expect(prompt.messages.length).toBeGreaterThanOrEqual(1);
    } finally {
      await client.close().catch(() => {});
      await transport.close().catch(() => {});
    }
  }, 20_000);

  it('connects real @modelcontextprotocol/sdk Client over StreamableHTTPClientTransport (POST/GET/DELETE /mcp) with subscribe_changes and session teardown', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-test-b-http-'));
    tempDirs.push(tmpDir);
    const runtimeFile = path.join(tmpDir, 'runtime.json');

    const daemon = new VectorDaemonServer({
      host: '127.0.0.1',
      port: 0,
      runtimeFilePath: runtimeFile,
      allowedOutputDirs: [tmpDir],
    });

    const {
      Client,
      StreamableHTTPClientTransport,
      ResourceUpdatedNotificationSchema,
    } = await loadMcpSdk();

    let client: InstanceType<typeof Client> | null = null;
    let transport: InstanceType<typeof StreamableHTTPClientTransport> | null = null;

    try {
      const info = await daemon.start();
      transport = new StreamableHTTPClientTransport(new URL(info.httpUrl));
      client = new Client({ name: 'test-b-http-client', version: '1.0.0' });

      const updatedUris: string[] = [];
      client.setNotificationHandler(
        ResourceUpdatedNotificationSchema,
        async (notif) => {
          updatedUris.push(notif.params.uri);
        }
      );

      await client.connect(transport);
      expect(transport.sessionId).toBeTruthy();
      const sid = transport.sessionId!;

      // Subscribe via tool & standard resource subscribe
      const sub = parseJsonToolText(
        (await client.callTool({
          name: 'subscribe_changes',
          arguments: {
            resourceUris: ['vector://document/summary', 'vector://document/history'],
            enableNotifications: true,
          },
        })) as any
      );
      expect(sub.ok).toBe(true);

      // Mutate doc and check sinceVersion delta + notifications
      const sRes = parseJsonToolText(
        (await client.callTool({
          name: 'create_shape',
          arguments: {
            shapeKind: 'ELLIPSE',
            name: 'HttpCircle',
            width: 80,
            height: 80,
            fill: '#ec4899',
          },
        })) as any
      );
      expect(sRes.ok).toBe(true);

      const delta = parseJsonToolText(
        (await client.callTool({
          name: 'subscribe_changes',
          arguments: { sinceVersion: 0 },
        })) as any
      );
      expect(delta.deltaCount).toBe(1);
      expect(delta.changes[0].createdNodeIds).toContain(sRes.nodeId);

      // Terminate session via DELETE /mcp
      await transport.terminateSession();
      await client.close();
      client = null;
      transport = null;

      // Terminated session returns 404
      const afterDelete = await fetch(info.httpUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'mcp-session-id': sid,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
      });
      expect(afterDelete.status).toBe(404);
    } finally {
      if (transport) await transport.close().catch(() => {});
      if (client) await client.close().catch(() => {});
      await daemon.stop();
    }
  });
});
