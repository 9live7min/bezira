import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ResourceUpdatedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';
import {
  AuditLogger,
  createVectorMcpServer,
  executeUseDesign,
  LocalDocumentBackend,
  redactSecrets,
  sanitizeAuditObject,
  VectorDaemonServer,
} from '../index.js';

function parseJsonToolText(res: {
  content: Array<{ type: string; text?: string }>;
  isError?: boolean;
}): any {
  if (res.isError) {
    const errText = res.content.find((c) => c.type === 'text')?.text ?? 'Unknown MCP error';
    throw new Error(`MCP tool returned error: ${errText}`);
  }
  const textBlock = res.content.find((c) => c.type === 'text');
  if (!textBlock || !textBlock.text) {
    throw new Error('Expected text content block in tool result.');
  }
  return JSON.parse(textBlock.text);
}

describe('@vector/mcp-server P3 subscriptions, exports, cookbooks & security', () => {
  it('supports subscribe_changes, SyncBus -> sendResourceUpdated notifications, sinceVersion deltas, get_history, and undo/redo', async () => {
    const backend = new LocalDocumentBackend();
    const server = createVectorMcpServer({ backend });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'p3-sub-client', version: '1.0.0' });

    const receivedUpdatedUris: string[] = [];
    client.setNotificationHandler(ResourceUpdatedNotificationSchema, async (notif) => {
      receivedUpdatedUris.push(notif.params.uri);
    });

    await server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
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
      expect(subRes.currentVersion).toBe(0);
      const v0 = subRes.currentVersion as number;

      // Also test standard MCP resources/subscribe on vector://document/variables
      await client.subscribeResource({ uri: 'vector://document/variables' });

      // Perform edits (human/AI)
      const s1 = parseJsonToolText(
        (await client.callTool({
          name: 'create_shape',
          arguments: {
            shapeKind: 'RECTANGLE',
            name: 'DeltaRect1',
            x: 10,
            y: 10,
            width: 80,
            height: 80,
            fill: '#3b82f6',
          },
        })) as any
      );
      const s2 = parseJsonToolText(
        (await client.callTool({
          name: 'create_shape',
          arguments: {
            shapeKind: 'ELLIPSE',
            name: 'DeltaCircle2',
            x: 120,
            y: 10,
            width: 80,
            height: 80,
            fill: '#10b981',
          },
        })) as any
      );
      await client.callTool({
        name: 'update_nodes',
        arguments: {
          updates: [{ nodeId: s1.nodeId, patch: { x: 40 } }],
        },
      });

      // Allow notification microtasks to flush
      await new Promise((r) => setTimeout(r, 30));
      expect(receivedUpdatedUris).toContain('vector://document/summary');
      expect(receivedUpdatedUris).toContain('vector://document/variables');

      // Inspect incremental deltas via get_document_version(sinceVersion)
      const verRes = parseJsonToolText(
        (await client.callTool({
          name: 'get_document_version',
          arguments: { sinceVersion: v0 },
        })) as any
      );
      expect(verRes.version).toBe(3);
      expect(verRes.hasChanges).toBe(true);
      expect(verRes.deltaCount).toBe(3);

      // Inspect incremental deltas via subscribe_changes(sinceVersion)
      const deltaRes = parseJsonToolText(
        (await client.callTool({
          name: 'subscribe_changes',
          arguments: { sinceVersion: 1 },
        })) as any
      );
      expect(deltaRes.deltaCount).toBe(2);
      expect(deltaRes.changes[0].createdNodeIds).toContain(s2.nodeId);
      expect(deltaRes.changes[1].modifiedNodeIds).toContain(s1.nodeId);

      // Inspect incremental deltas via query_nodes(sinceVersion)
      const qDelta = parseJsonToolText(
        (await client.callTool({
          name: 'query_nodes',
          arguments: { sinceVersion: 1 },
        })) as any
      );
      const qIds = qDelta.items.map((n: any) => n.id);
      expect(qIds).toContain(s1.nodeId);
      expect(qIds).toContain(s2.nodeId);
      expect(qDelta.sinceVersion).toBe(1);
      expect(qDelta.currentVersion).toBe(3);

      // get_history + undo + redo
      const hist = parseJsonToolText(
        (await client.callTool({ name: 'get_history', arguments: { limit: 10 } })) as any
      );
      expect(hist.entries).toHaveLength(3);

      await client.callTool({ name: 'undo', arguments: { steps: 1 } });
      expect(backend.getDocumentState().nodes[s1.nodeId]!.transform[4]).toBe(10);

      await client.callTool({ name: 'redo', arguments: { steps: 1 } });
      expect(backend.getDocumentState().nodes[s1.nodeId]!.transform[4]).toBe(40);
    } finally {
      await client.close();
      await server.close();
      await backend.close();
    }
  });

  it('supports export_nodes (HTML & FIGMA_BRIDGE), 4 MCP prompts, and runs all 3 use_design cookbook scripts from vector://docs/use_design-api', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-mcp-p3-'));
    const backend = new LocalDocumentBackend();
    const server = createVectorMcpServer({
      backend,
      allowedOutputDirs: [tmpDir],
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'p3-cookbook-client', version: '1.0.0' });

    await server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      // 1. Verify all 4 prompts
      const prompts = await client.listPrompts();
      expect(prompts.prompts.map((p) => p.name)).toEqual(
        expect.arrayContaining([
          'design-poster-workflow',
          'ui-screen-autolayout',
          'procedural-pattern-gen',
          'visual-critique-iterate',
        ])
      );
      const procPrompt = await client.getPrompt({
        name: 'procedural-pattern-gen',
        arguments: { style: 'flowField' },
      });
      expect(procPrompt.messages[0]?.content).toBeTruthy();

      // 2. Extract and execute all 3 cookbook scripts from vector://docs/use_design-api
      const docsRes = await client.readResource({
        uri: 'vector://docs/use_design-api',
      });
      const docsMd = (docsRes.contents[0] as any).text as string;
      const codeBlocks = Array.from(docsMd.matchAll(/```js\r?\n([\s\S]*?)```/g)).map(
        (m) => m[1]!
      );
      expect(codeBlocks.length).toBe(3);

      for (const [idx, script] of codeBlocks.entries()) {
        const res = await executeUseDesign(backend, {
          code: script,
          label: `Cookbook ${idx + 1}`,
        });
        expect(res.ok).toBe(true);
      }

      // 3. Export HTML & FIGMA_BRIDGE
      const htmlPath = path.join(tmpDir, 'export.html');
      const htmlRes = parseJsonToolText(
        (await client.callTool({
          name: 'export_nodes',
          arguments: { outputPath: htmlPath, format: 'HTML' },
        })) as any
      );
      expect(htmlRes.ok).toBe(true);
      expect(htmlRes.mimeType).toBe('text/html');
      const htmlText = await fs.readFile(htmlPath, 'utf8');
      expect(htmlText).toContain('<!DOCTYPE html>');
      expect(htmlText).toContain('<svg');

      const figmaPath = path.join(tmpDir, 'export.figma.json');
      const figmaRes = parseJsonToolText(
        (await client.callTool({
          name: 'export_nodes',
          arguments: { outputPath: figmaPath, format: 'FIGMA_BRIDGE' },
        })) as any
      );
      expect(figmaRes.ok).toBe(true);
      expect(figmaRes.mimeType).toBe('application/json');
      const figmaJson = JSON.parse(await fs.readFile(figmaPath, 'utf8'));
      expect(figmaJson.schema).toBe('@vector/figma-bridge/v1');
      expect(figmaJson.nodes.length).toBeGreaterThan(5);
      expect(Object.keys(figmaJson.variables).length).toBeGreaterThanOrEqual(1);
    } finally {
      await client.close();
      await server.close();
      await backend.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('enforces security policies: .. path traversal jail, non-loopback Host rejection, allowRemote+auth enforcement, use_design opLimit/memoryMb, and AuditLogger secret/base64 redaction', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-mcp-sec-'));
    const runtimeFile = path.join(tmpDir, 'runtime.json');

    // 1. Non-loopback bind without allowRemote: true must throw
    expect(
      () =>
        new VectorDaemonServer({
          host: '0.0.0.0',
          port: 0,
          writeDiscoveryFile: false,
        })
    ).toThrow(/allowRemote/);

    // 2. allowRemote: true with requireAuth: false must throw
    expect(
      () =>
        new VectorDaemonServer({
          host: '0.0.0.0',
          port: 0,
          allowRemote: true,
          requireAuth: false,
          writeDiscoveryFile: false,
        })
    ).toThrow(/Bearer authentication/);

    const audit = new AuditLogger();
    const daemon = new VectorDaemonServer({
      port: 0,
      host: '127.0.0.1',
      requireAuth: true,
      allowedOutputDirs: [tmpDir],
      runtimeFilePath: runtimeFile,
      auditLogger: audit,
    });

    try {
      const info = await daemon.start();

      // 3. Unauthorized Bearer token rejected with 401
      const unauthStatus = await fetch(info.httpUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer wrong_token_value',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }).then((r) => r.status);
      expect(unauthStatus).toBe(401);

      // 4. Remote non-loopback Host header rejected with 403
      const evilHostStatus = await new Promise<number>((resolve, reject) => {
        const parsed = new URL(info.httpUrl);
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port: Number(parsed.port),
            path: parsed.pathname,
            method: 'POST',
            headers: {
              Host: 'attacker.example.org:43110',
              Authorization: `Bearer ${info.token}`,
              'Content-Type': 'application/json',
              'Content-Length': '2',
            },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          }
        );
        req.on('error', reject);
        req.write('{}');
        req.end();
      });
      expect(evilHostStatus).toBe(403);

      // 5. Path traversal (..) outside allowedOutputDirs blocked
      const server = createVectorMcpServer({
        backend: daemon,
        auditLogger: audit,
        allowedOutputDirs: [tmpDir],
      });
      const [cTrans, sTrans] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'sec-client', version: '1.0.0' });
      await server.connect(sTrans);
      await client.connect(cTrans);

      const traversalExport = (await client.callTool({
        name: 'export_nodes',
        arguments: {
          outputPath: path.join(tmpDir, '..', 'escaped-secret.svg'),
          format: 'SVG',
        },
      })) as any;
      expect(traversalExport.isError).toBe(true);
      expect(traversalExport.content[0].text).toContain('Security violation');

      const traversalSave = (await client.callTool({
        name: 'save_project',
        arguments: {
          outputPath: path.join(tmpDir, '..', '..', 'escaped.gfxproj'),
        },
      })) as any;
      expect(traversalSave.isError).toBe(true);

      // 6. use_design opLimit & memoryMb enforcement
      const opLimitCall = (await client.callTool({
        name: 'use_design',
        arguments: {
          opLimit: 5,
          memoryMb: 16,
          code: `
            for (let i = 0; i < 10; i++) {
              vec.createShape({ width: 10, height: 10 });
            }
          `,
        },
      })) as any;
      expect(opLimitCall.isError).toBe(true);
      const opErrJson = JSON.parse(opLimitCall.content[0].text);
      expect(opErrJson.rolledBack).toBe(true);
      expect(opErrJson.error.message).toContain('maxOps=5');

      // 7. AuditLogger & redactSecrets strip tokens, auth headers, and base64 blobs
      const fakeBase64 = 'A'.repeat(160);
      const redacted = redactSecrets(
        `Authorization: Bearer my_secret_jwt_123 Cookie: session=abc data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAA raw=${fakeBase64}`
      );
      expect(redacted).not.toContain('my_secret_jwt_123');
      expect(redacted).not.toContain('session=abc');
      expect(redacted).not.toContain('iVBORw0KGgoAAAANSUhEUgAA');
      expect(redacted).not.toContain(fakeBase64);
      expect(redacted).toContain('[REDACTED]');
      expect(redacted).toContain('[REDACTED_BASE64');

      const sanitizedObj = sanitizeAuditObject({
        token: 'secret-tok',
        dataBase64: fakeBase64,
        nested: { authorization: 'Bearer xyz123' },
      });
      expect(sanitizedObj.token).toBe('[REDACTED]');
      expect(sanitizedObj.dataBase64).toContain('[REDACTED_BASE64');
      expect(sanitizedObj.nested.authorization).toBe('[REDACTED]');

      // Verify audit log entries recorded sanitized summaries
      audit.record({
        actor: 'mcp',
        tool: 'create_image',
        durationMs: 5,
        ok: true,
        summary: JSON.stringify({ dataBase64: fakeBase64, token: 'abc123' }),
      });
      const latestAudit = audit.list(1)[0]!;
      expect(latestAudit.summary).not.toContain(fakeBase64);
      expect(latestAudit.summary).not.toContain('abc123');

      await client.close();
      await server.close();
    } finally {
      await daemon.stop();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
