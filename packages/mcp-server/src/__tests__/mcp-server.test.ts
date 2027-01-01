import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ReadBuffer, serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import {
  AuditLogger,
  DaemonClientProxy,
  VectorDaemonServer,
  createVectorMcpServer,
  discoverLiveRuntime,
  executeUseDesign,
  LocalDocumentBackend,
  type WsClientToDaemonMessage,
  type WsDaemonToClientMessage,
} from '../index.js';

function createStreamClientTransport(
  inputToServer: PassThrough,
  outputFromServer: PassThrough
): Transport {
  const readBuffer = new ReadBuffer();
  const transport: Transport = {
    async start() {
      outputFromServer.on('data', (chunk: Buffer) => {
        readBuffer.append(chunk);
        let msg: JSONRPCMessage | null;
        while ((msg = readBuffer.readMessage()) !== null) {
          transport.onmessage?.(msg);
        }
      });
      outputFromServer.on('error', (err) => transport.onerror?.(err));
      outputFromServer.on('close', () => transport.onclose?.());
    },
    async send(message: JSONRPCMessage) {
      inputToServer.write(serializeMessage(message));
    },
    async close() {
      inputToServer.end();
      outputFromServer.end();
      transport.onclose?.();
    },
  };
  return transport;
}

function parseJsonToolText(res: { content: Array<{ type: string; text?: string }> }): any {
  const textBlock = res.content.find((c) => c.type === 'text');
  if (!textBlock || !textBlock.text) {
    throw new Error('Expected text content block in tool result.');
  }
  return JSON.parse(textBlock.text);
}

describe('@vector/mcp-server', () => {
  it('supports StreamableHTTPServerTransport (POST/GET/DELETE /mcp), runtime.json discovery, tool execution, pagination, and Host checks', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-mcp-http-'));
    const runtimeFile = path.join(tmpDir, 'runtime.json');
    const prevEnv = process.env.VECTOR_RUNTIME_FILE;
    process.env.VECTOR_RUNTIME_FILE = runtimeFile;

    const daemon = new VectorDaemonServer({
      port: 0,
      host: '127.0.0.1',
      runtimeFilePath: runtimeFile,
      allowedOutputDirs: [tmpDir],
    });

    try {
      const info = await daemon.start();
      expect(info.pid).toBe(process.pid);
      expect(info.httpUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
      expect(info.wsUrl).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/ws$/);

      const discovered = await discoverLiveRuntime();
      expect(discovered).not.toBeNull();
      expect(discovered!.token).toBe(info.token);

      // Verify Host header DNS-rebinding protection rejects non-loopback Host
      const evilStatus = await new Promise<number>((resolve, reject) => {
        const parsed = new URL(info.httpUrl);
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port: Number(parsed.port),
            path: parsed.pathname,
            method: 'POST',
            headers: {
              Host: 'evil.example.com',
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
      expect(evilStatus).toBe(403);

      // Connect real MCP SDK Client via StreamableHTTPClientTransport
      const transport = new StreamableHTTPClientTransport(new URL(info.httpUrl));
      const client = new Client({ name: 'test-http-client', version: '1.0.0' });
      await client.connect(transport);

      expect(transport.sessionId).toBeTruthy();

      const toolsList = await client.listTools();
      const toolNames = toolsList.tools.map((t) => t.name);
      expect(toolNames).toEqual(
        expect.arrayContaining([
          'get_document_info',
          'list_pages',
          'set_active_page',
          'get_selection',
          'set_selection',
          'get_node',
          'query_nodes',
          'get_bounds',
          'list_fonts',
          'create_frame',
          'create_shape',
          'create_path',
          'create_text',
          'import_svg',
          'update_nodes',
          'move_nodes',
          'reorder_nodes',
          'duplicate_nodes',
          'delete_nodes',
          'group_nodes',
          'ungroup_nodes',
          'apply_style',
          'capture_screenshot',
          'inspect_visual_metrics',
          'export_nodes',
          'save_project',
          'begin_transaction',
          'commit_transaction',
          'rollback_transaction',
          'undo',
          'redo',
          'get_history',
          'get_document_version',
          'use_design',
        ])
      );

      // Create artboard + shape + text
      const frameRes = parseJsonToolText(
        (await client.callTool({
          name: 'create_frame',
          arguments: {
            name: 'Poster Artboard',
            x: 0,
            y: 0,
            width: 400,
            height: 300,
            isArtboard: true,
            fill: '#ffffff',
          },
        })) as any
      );
      expect(frameRes.ok).toBe(true);
      const artboardId = frameRes.nodeId as string;

      const shapeRes = parseJsonToolText(
        (await client.callTool({
          name: 'create_shape',
          arguments: {
            parentId: artboardId,
            shapeKind: 'RECTANGLE',
            name: 'Accent Box',
            x: 24,
            y: 24,
            width: 120,
            height: 80,
            fill: '#1d4ed8',
            cornerRadius: 8,
          },
        })) as any
      );
      expect(shapeRes.ok).toBe(true);

      const textRes = parseJsonToolText(
        (await client.callTool({
          name: 'create_text',
          arguments: {
            parentId: artboardId,
            name: 'Headline',
            text: 'VECTOR STUDIO',
            x: 24,
            y: 140,
            fontSize: 28,
            color: '#111827',
          },
        })) as any
      );
      expect(textRes.ok).toBe(true);

      // Capture real PNG screenshot
      const shotRes = (await client.callTool({
        name: 'capture_screenshot',
        arguments: {
          target: 'ARTBOARD',
          nodeId: artboardId,
          format: 'png',
          scale: 1,
        },
      })) as any;

      const imgBlock = shotRes.content.find((c: any) => c.type === 'image');
      expect(imgBlock).toBeDefined();
      expect(imgBlock.mimeType).toBe('image/png');
      const pngBytes = Buffer.from(imgBlock.data, 'base64');
      expect(pngBytes.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));

      const shotMeta = parseJsonToolText(shotRes);
      expect(shotMeta.width).toBe(400);
      expect(shotMeta.height).toBe(300);
      expect(shotMeta.metrics.nonEmptyPixelRatio).toBeGreaterThan(0.9);
      expect(shotMeta.metrics.dominantColors.length).toBeGreaterThan(0);

      // Inspect visual metrics
      const metricsRes = parseJsonToolText(
        (await client.callTool({
          name: 'inspect_visual_metrics',
          arguments: { target: 'ARTBOARD', nodeId: artboardId },
        })) as any
      );
      expect(metricsRes.metrics.textReadabilityContrast.length).toBe(1);
      expect(metricsRes.metrics.minTextContrastRatio).toBeGreaterThan(7);

      // query_nodes pagination
      const page1 = parseJsonToolText(
        (await client.callTool({
          name: 'query_nodes',
          arguments: {
            parentId: artboardId,
            limit: 1,
            fields: ['name', 'type'],
          },
        })) as any
      );
      expect(page1.items.length).toBe(1);
      expect(page1.totalMatched).toBe(2);
      expect(page1.hasMore).toBe(true);
      expect(page1.nextCursor).toBe('1');
      expect(Object.keys(page1.items[0]).sort()).toEqual(['id', 'name', 'type']);

      const page2 = parseJsonToolText(
        (await client.callTool({
          name: 'query_nodes',
          arguments: {
            parentId: artboardId,
            cursor: page1.nextCursor,
            limit: 1,
            fields: ['name', 'type'],
          },
        })) as any
      );
      expect(page2.items.length).toBe(1);
      expect(page2.hasMore).toBe(false);
      expect(page2.items[0].id).not.toBe(page1.items[0].id);

      // Resources & Prompts
      const resources = await client.listResources();
      expect(resources.resources.map((r) => r.uri)).toEqual(
        expect.arrayContaining([
          'vector://document/summary',
          'vector://document/selection',
          'vector://document/history',
          'vector://docs/use_design-api',
        ])
      );
      const summaryResource = await client.readResource({
        uri: 'vector://document/summary',
      });
      const summaryJson = JSON.parse((summaryResource.contents[0] as any).text);
      expect(summaryJson.nodeCount).toBeGreaterThanOrEqual(5);

      const prompts = await client.listPrompts();
      expect(prompts.prompts.map((p) => p.name)).toEqual(
        expect.arrayContaining([
          'design-poster-workflow',
          'ui-screen-autolayout',
          'visual-critique-iterate',
        ])
      );
      const promptRes = await client.getPrompt({
        name: 'design-poster-workflow',
        arguments: { topic: 'Bauhaus' },
      });
      expect(promptRes.messages[0]?.content).toBeTruthy();

      // Terminate session via DELETE /mcp
      const terminatedSid = transport.sessionId!;
      await transport.terminateSession();
      await client.close();

      // Subsequent request with terminated session ID should return 404
      const postAfterDelete = await fetch(info.httpUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'mcp-session-id': terminatedSid,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'tools/list' }),
      });
      expect(postAfterDelete.status).toBe(404);
    } finally {
      await daemon.stop();
      if (prevEnv === undefined) {
        delete process.env.VECTOR_RUNTIME_FILE;
      } else {
        process.env.VECTOR_RUNTIME_FILE = prevEnv;
      }
      // Verify runtime.json removed on graceful stop
      await expect(fs.stat(runtimeFile)).rejects.toThrow();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('works over InMemoryTransport and StdioServerTransport, including security allowlist & editing tools', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-mcp-stdio-'));
    const backend = new LocalDocumentBackend();

    // 1. Test InMemoryTransport
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createVectorMcpServer({
      backend,
      allowedOutputDirs: [tmpDir],
    });
    const client = new Client({ name: 'inmem-client', version: '1.0.0' });

    await server.connect(serverTransport);
    await client.connect(clientTransport);

    // import_svg + group/ungroup + duplicate + reorder + undo/redo + staged transaction
    const svgRes = parseJsonToolText(
      (await client.callTool({
        name: 'import_svg',
        arguments: {
          svg: '<svg width="200" height="200" xmlns="http://www.w3.org/2000/svg"><rect x="10" y="10" width="50" height="50" fill="#ff0000"/><circle cx="120" cy="60" r="30" fill="#00ff00"/></svg>',
          name: 'ImportedGroup',
        },
      })) as any
    );
    expect(svgRes.ok).toBe(true);
    expect(svgRes.importedCount).toBe(3);

    const children = parseJsonToolText(
      (await client.callTool({
        name: 'query_nodes',
        arguments: { parentId: svgRes.rootFrameId },
      })) as any
    );
    expect(children.items.length).toBe(2);
    const ids = children.items.map((n: any) => n.id);

    const grp = parseJsonToolText(
      (await client.callTool({
        name: 'group_nodes',
        arguments: { nodeIds: ids, name: 'TwoShapes' },
      })) as any
    );
    expect(grp.ok).toBe(true);

    const ungrp = parseJsonToolText(
      (await client.callTool({
        name: 'ungroup_nodes',
        arguments: { groupId: grp.groupId },
      })) as any
    );
    expect(ungrp.ok).toBe(true);
    expect(ungrp.promotedNodeIds).toEqual(ids);

    // Path allowlist check blocks writing outside tmpDir
    const blockedExport = (await client.callTool({
      name: 'export_nodes',
      arguments: {
        outputPath: path.join(os.homedir(), '..', 'blocked-evil.png'),
        format: 'PNG',
      },
    })) as any;
    expect(blockedExport.isError).toBe(true);

    // Valid export_nodes and save_project inside allowed tmpDir
    const svgOutPath = path.join(tmpDir, 'out.svg');
    const expRes = parseJsonToolText(
      (await client.callTool({
        name: 'export_nodes',
        arguments: { outputPath: svgOutPath, format: 'SVG' },
      })) as any
    );
    expect(expRes.ok).toBe(true);
    const svgContent = await fs.readFile(svgOutPath, 'utf8');
    expect(svgContent).toContain('<svg');

    const projPath = path.join(tmpDir, 'project.gfxproj');
    const saveRes = parseJsonToolText(
      (await client.callTool({
        name: 'save_project',
        arguments: { outputPath: projPath },
      })) as any
    );
    expect(saveRes.ok).toBe(true);
    const stat = await fs.stat(projPath);
    expect(stat.size).toBeGreaterThan(100);

    await client.close();
    await server.close();

    // 2. Test StdioServerTransport over streams
    const toServer = new PassThrough();
    const fromServer = new PassThrough();
    const stdioServerTransport = new StdioServerTransport(toServer, fromServer);
    const stdioClientTransport = createStreamClientTransport(toServer, fromServer);

    const stdioServer = createVectorMcpServer({
      backend,
      allowedOutputDirs: [tmpDir],
    });
    const stdioClient = new Client({ name: 'stdio-client', version: '1.0.0' });

    await stdioServer.connect(stdioServerTransport);
    await stdioClient.connect(stdioClientTransport);

    const docInfo = parseJsonToolText(
      (await stdioClient.callTool({ name: 'get_document_info', arguments: {} })) as any
    );
    expect(docInfo.id).toBe(backend.getActiveDocId());
    expect(docInfo.version).toBeGreaterThan(0);

    await stdioClient.close();
    await stdioServer.close();
    await backend.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('bridges DaemonClientProxy to live VectorDaemonServer over WS RPC and routes capture_screenshot to GUI when attached', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-mcp-proxy-'));
    const runtimeFile = path.join(tmpDir, 'runtime.json');

    const daemon = new VectorDaemonServer({
      port: 0,
      host: '127.0.0.1',
      runtimeFilePath: runtimeFile,
      guiScreenshotTimeoutMs: 1000,
    });

    const info = await daemon.start();
    const proxy = new DaemonClientProxy({ runtimeFilePath: runtimeFile });
    let guiConnection: WebSocket | undefined;

    try {
      const connected = await proxy.connect();
      expect(connected).toBe(true);
      expect(proxy.isLiveDaemonConnected()).toBe(true);
      expect(proxy.getActiveDocId()).toBe(info.activeDocId);

      // Mutate via proxy MCP server -> updates live daemon store
      const proxyMcp = createVectorMcpServer({ backend: proxy });
      const [cTrans, sTrans] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'proxy-client', version: '1.0.0' });
      await proxyMcp.connect(sTrans);
      await client.connect(cTrans);

      const created = parseJsonToolText(
        (await client.callTool({
          name: 'create_shape',
          arguments: {
            shapeKind: 'ELLIPSE',
            name: 'LiveCircle',
            x: 50,
            y: 50,
            width: 100,
            height: 100,
            fill: '#ef4444',
          },
        })) as any
      );
      expect(created.ok).toBe(true);

      // Verify live daemon has the node
      const daemonDoc = daemon.getDocumentState();
      expect(daemonDoc.nodes[created.nodeId]).toBeDefined();
      expect(daemonDoc.nodes[created.nodeId]!.name).toBe('LiveCircle');

      // Attach mock GUI WebSocket client
      let guiReceivedScreenshotRequest = false;
      const { default: sharp } = await import('sharp');
      const fakePngBase64 = (await sharp({
        create: { width: 16, height: 16, channels: 4, background: '#ff0000' },
      }).png().toBuffer()).toString('base64');
      const guiWs = guiConnection = new WebSocket(info.wsUrl);

      await new Promise<void>((resolve, reject) => {
        guiWs.on('open', () => {
          guiWs.send(
            JSON.stringify({
              type: 'auth',
              token: info.token,
              clientKind: 'gui',
            } satisfies WsClientToDaemonMessage)
          );
        });
        guiWs.on('message', (raw) => {
          const msg = JSON.parse(raw.toString('utf8')) as WsDaemonToClientMessage;
          if (msg.type === 'snapshot') {
            resolve();
          } else if (msg.type === 'screenshot_request') {
            guiReceivedScreenshotRequest = true;
            guiWs.send(
              JSON.stringify({
                type: 'screenshot_response',
                requestId: msg.requestId,
                ok: true,
                dataBase64: fakePngBase64,
                mimeType: 'image/png',
                width: 16,
                height: 16,
                bounds: { x: 0, y: 0, width: 320, height: 240 },
              } satisfies WsClientToDaemonMessage)
            );
          }
        });
        guiWs.on('error', reject);
      });

      const guiShot = (await client.callTool({
        name: 'capture_screenshot',
        arguments: { target: 'VIEWPORT', format: 'png' },
      })) as any;
      expect(guiReceivedScreenshotRequest).toBe(true);
      const guiImg = guiShot.content.find((c: any) => c.type === 'image');
      expect(guiImg.data).toBe(fakePngBase64);
      const capture = await daemon.captureScreenshot({ target: 'VIEWPORT' });
      expect(capture.width).toBe(16);
      expect(capture.metrics.pixelCoverageRatio).toBe(1);
      expect(capture.metrics.nonEmptyPixelRatio).toBe(1);
      expect(capture.metrics.dominantColors[0]?.color.r).toBe(1);
      const sized = parseJsonToolText((await client.callTool({
        name: 'inspect_visual_metrics',
        arguments: { target: 'PAGE', width: 80, height: 60, background: 'transparent' },
      })) as any);
      expect(sized.width).toBe(80);
      expect(sized.height).toBe(60);
      expect(sized.metrics.nonEmptyPixelRatio).toBeGreaterThan(0);

      // Disconnect GUI -> capture_screenshot falls back to HeadlessCanvasBackend seamlessly
      guiWs.close();
      await new Promise((r) => setTimeout(r, 50));

      const headlessShot = (await client.callTool({
        name: 'capture_screenshot',
        arguments: { target: 'PAGE', format: 'png' },
      })) as any;
      const headlessImg = headlessShot.content.find((c: any) => c.type === 'image');
      expect(headlessImg.mimeType).toBe('image/png');
      expect(headlessImg.data.length).toBeGreaterThan(fakePngBase64.length);

      await client.close();
      await proxyMcp.close();
    } finally {
      guiConnection?.terminate();
      await proxy.close();
      await daemon.stop();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('use_design QuickJS sandbox: batch 500 nodes, STRICT/NODE_LEVEL conflicts, error line+rollback, timeout isolation, and no host leaks', async () => {
    const backend = new LocalDocumentBackend();

    // 1. Sandbox isolation check
    const isolationRes = await executeUseDesign(backend, {
      code: `
        vec.log(typeof process, typeof require, typeof global, typeof fetch);
        if (typeof process !== 'undefined' || typeof require !== 'undefined') {
          throw new Error('Host leaked into sandbox!');
        }
      `,
    });
    expect(isolationRes.ok).toBe(true);
    expect(isolationRes.logs).toEqual(['undefined undefined undefined undefined']);

    // 2. Batch creation of 500 nodes in single atomic transaction
    const batchRes = await executeUseDesign(backend, {
      code: `
        const frameId = vec.createFrame({ name: 'Grid500', width: 2000, height: 2000, isArtboard: true });
        for (let i = 0; i < 499; i++) {
          const x = (i % 25) * 70;
          const y = Math.floor(i / 25) * 70;
          vec.createShape({
            parentId: frameId,
            shapeKind: 'RECTANGLE',
            name: 'Cell_' + i,
            x,
            y,
            width: 50,
            height: 50,
            fill: '#3b82f6'
          });
        }
        const found = vec.queryNodes({ parentId: frameId, limit: 10 });
        vec.log('queried=' + found.length);
      `,
    });
    expect(batchRes.ok).toBe(true);
    if (batchRes.ok) {
      expect(batchRes.opCount).toBe(500);
      expect(batchRes.createdNodeIds.length).toBe(500);
      expect(batchRes.logs).toContain('queried=10');
    }
    const versionAfterBatch = backend.getDocumentState().version;
    const nodeCountAfterBatch = Object.keys(backend.getDocumentState().nodes).length;

    // 3. Syntax error -> line number + 100% rollback
    const syntaxErrRes = await executeUseDesign(backend, {
      code: `
        vec.createShape({ shapeKind: 'RECTANGLE', width: 10, height: 10 });
        const broken = ;
      `,
    });
    expect(syntaxErrRes.ok).toBe(false);
    if (!syntaxErrRes.ok) {
      expect(syntaxErrRes.rolledBack).toBe(true);
      expect(syntaxErrRes.error.code).toBe('SANDBOX_SYNTAX_ERROR');
      expect(syntaxErrRes.error.line).toBeGreaterThanOrEqual(2);
    }
    expect(backend.getDocumentState().version).toBe(versionAfterBatch);
    expect(Object.keys(backend.getDocumentState().nodes).length).toBe(nodeCountAfterBatch);

    // 4. Runtime error after partial mutations -> line number + 100% rollback
    const runtimeErrRes = await executeUseDesign(backend, {
      code: `
        vec.createShape({ name: 'ShouldRollBack1', width: 10, height: 10 });
        vec.createShape({ name: 'ShouldRollBack2', width: 10, height: 10 });
        nonExistentFunctionCall();
      `,
    });
    expect(runtimeErrRes.ok).toBe(false);
    if (!runtimeErrRes.ok) {
      expect(runtimeErrRes.rolledBack).toBe(true);
      expect(runtimeErrRes.error.code).toBe('SANDBOX_RUNTIME_ERROR');
      expect(runtimeErrRes.error.line).toBe(4);
    }
    expect(backend.getDocumentState().version).toBe(versionAfterBatch);
    expect(Object.keys(backend.getDocumentState().nodes).length).toBe(nodeCountAfterBatch);

    // 5. Infinite loop interrupted by timeout without crashing or leaking
    const timeoutRes = await executeUseDesign(backend, {
      timeoutMs: 120,
      code: `
        vec.createShape({ name: 'BeforeInfiniteLoop', width: 20, height: 20 });
        while (true) {}
      `,
    });
    expect(timeoutRes.ok).toBe(false);
    if (!timeoutRes.ok) {
      expect(timeoutRes.rolledBack).toBe(true);
      expect(timeoutRes.error.code).toBe('SANDBOX_TIMEOUT');
    }
    expect(backend.getDocumentState().version).toBe(versionAfterBatch);

    // 6. Conflict policies: STRICT and NODE_LEVEL
    const createTwoRes = await executeUseDesign(backend, {
      code: `
        const a = vec.createShape({ name: 'NodeA', width: 40, height: 40 });
        const b = vec.createShape({ name: 'NodeB', width: 40, height: 40 });
        ({ a, b });
      `,
    });
    expect(createTwoRes.ok).toBe(true);
    if (!createTwoRes.ok) return;
    const { a, b } = createTwoRes.result as { a: string; b: string };
    const baseV = createTwoRes.version;

    // Advance doc by modifying NodeA
    const modARes = await executeUseDesign(backend, {
      baseVersion: baseV,
      conflictPolicy: 'STRICT',
      code: `vec.updateNode(${JSON.stringify(a)}, { x: 100 });`,
    });
    expect(modARes.ok).toBe(true);

    // Stale STRICT touching NodeB fails
    const strictFail = await executeUseDesign(backend, {
      baseVersion: baseV,
      conflictPolicy: 'STRICT',
      code: `vec.updateNode(${JSON.stringify(b)}, { x: 200 });`,
    });
    expect(strictFail.ok).toBe(false);
    if (!strictFail.ok) {
      expect(strictFail.error.code).toBe('VERSION_CONFLICT');
    }

    // Stale NODE_LEVEL touching NodeA fails with conflictingNodeIds
    const nodeLevelFail = await executeUseDesign(backend, {
      baseVersion: baseV,
      conflictPolicy: 'NODE_LEVEL',
      code: `vec.updateNode(${JSON.stringify(a)}, { y: 50 });`,
    });
    expect(nodeLevelFail.ok).toBe(false);
    if (!nodeLevelFail.ok) {
      expect(nodeLevelFail.error.code).toBe('VERSION_CONFLICT');
      expect(nodeLevelFail.error.conflictingNodeIds).toContain(a);
    }

    // Stale NODE_LEVEL touching disjoint NodeB succeeds!
    const nodeLevelOk = await executeUseDesign(backend, {
      baseVersion: baseV,
      conflictPolicy: 'NODE_LEVEL',
      code: `vec.updateNode(${JSON.stringify(b)}, { x: 200 });`,
    });
    expect(nodeLevelOk.ok).toBe(true);

    // 7. AuditLogger redacts Bearer tokens
    const audit = new AuditLogger();
    const rec = audit.record({
      actor: 'mcp',
      tool: 'test',
      durationMs: 12,
      ok: false,
      error: 'Auth failed with Bearer secret_token_12345',
    });
    expect(rec.error).toBe('Auth failed with Bearer [REDACTED]');

    await backend.close();
  });

  it('covers remaining P0 tools (transactions, undo/redo, create_path, reorder, duplicate, apply_style, bounds, dryRun, and Bearer auth)', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-mcp-extra-'));
    const runtimeFile = path.join(tmpDir, 'runtime.json');
    const daemon = new VectorDaemonServer({
      port: 0,
      host: '127.0.0.1',
      requireAuth: true,
      runtimeFilePath: runtimeFile,
    });

    try {
      const info = await daemon.start();

      // Unauthenticated HTTP request must fail with 401 when requireAuth=true
      const unauthRes = await fetch(info.httpUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(unauthRes.status).toBe(401);

      // Authenticated MCP client
      const transport = new StreamableHTTPClientTransport(new URL(info.httpUrl), {
        requestInit: {
          headers: { Authorization: `Bearer ${info.token}` },
        },
      });
      const client = new Client({ name: 'auth-client', version: '1.0.0' });
      await client.connect(transport);

      // Staged transaction: begin -> create -> rollback discards without changing doc
      const begin1 = parseJsonToolText(
        (await client.callTool({
          name: 'begin_transaction',
          arguments: { label: 'Staged Discard' },
        })) as any
      );
      await client.callTool({
        name: 'create_path',
        arguments: {
          txId: begin1.txId,
          svgPath: 'M 0 0 L 100 0 L 50 80 Z',
          name: 'Triangle',
          fill: '#10b981',
        },
      });
      const rb1 = parseJsonToolText(
        (await client.callTool({
          name: 'rollback_transaction',
          arguments: { txId: begin1.txId },
        })) as any
      );
      expect(rb1.ok).toBe(true);
      expect(rb1.staged).toBe(true);
      expect(daemon.getDocumentState().version).toBe(0);

      // Staged transaction commit
      const begin2 = parseJsonToolText(
        (await client.callTool({
          name: 'begin_transaction',
          arguments: { label: 'Staged Commit' },
        })) as any
      );
      const tri = parseJsonToolText(
        (await client.callTool({
          name: 'create_path',
          arguments: {
            txId: begin2.txId,
            svgPath: 'M 0 0 L 100 0 L 50 80 Z',
            name: 'Triangle',
            fill: '#10b981',
          },
        })) as any
      );
      const commit2 = parseJsonToolText(
        (await client.callTool({
          name: 'commit_transaction',
          arguments: { txId: begin2.txId },
        })) as any
      );
      expect(commit2.ok).toBe(true);
      expect(commit2.version).toBe(1);

      // Duplicate, reorder, apply_style, selection, bounds, undo/redo, history
      const dup = parseJsonToolText(
        (await client.callTool({
          name: 'duplicate_nodes',
          arguments: { nodeIds: [tri.nodeId], offsetX: 30, offsetY: 40 },
        })) as any
      );
      expect(dup.ok).toBe(true);
      const dupId = dup.duplicatedNodeIds[0] as string;

      const styled = parseJsonToolText(
        (await client.callTool({
          name: 'apply_style',
          arguments: {
            nodeIds: [dupId],
            fill: '#f59e0b',
            stroke: { color: '#111827', weight: 3 },
            opacity: 0.9,
          },
        })) as any
      );
      expect(styled.ok).toBe(true);

      const reordered = parseJsonToolText(
        (await client.callTool({
          name: 'reorder_nodes',
          arguments: { nodeIds: [tri.nodeId], action: 'BRING_TO_FRONT' },
        })) as any
      );
      expect(reordered.ok).toBe(true);

      await client.callTool({
        name: 'set_selection',
        arguments: { nodeIds: [tri.nodeId, dupId] },
      });
      const sel = parseJsonToolText(
        (await client.callTool({ name: 'get_selection', arguments: {} })) as any
      );
      expect(sel.nodeIds).toEqual([tri.nodeId, dupId]);

      const bounds = parseJsonToolText(
        (await client.callTool({
          name: 'get_bounds',
          arguments: { nodeIds: [tri.nodeId, dupId] },
        })) as any
      );
      expect(bounds.union.width).toBeGreaterThanOrEqual(130);

      const verBeforeUndo = parseJsonToolText(
        (await client.callTool({ name: 'get_document_version', arguments: {} })) as any
      );
      const undoRes = parseJsonToolText(
        (await client.callTool({ name: 'undo', arguments: { steps: 1 } })) as any
      );
      expect(undoRes.ok).toBe(true);
      expect(undoRes.version).toBe(verBeforeUndo.version + 1);

      const redoRes = parseJsonToolText(
        (await client.callTool({ name: 'redo', arguments: { steps: 1 } })) as any
      );
      expect(redoRes.ok).toBe(true);

      const historyRes = parseJsonToolText(
        (await client.callTool({ name: 'get_history', arguments: { limit: 10 } })) as any
      );
      expect(historyRes.entries.length).toBeGreaterThanOrEqual(4);

      const fontsRes = parseJsonToolText(
        (await client.callTool({ name: 'list_fonts', arguments: { limit: 10 } })) as any
      );
      expect(Array.isArray(fontsRes.fonts)).toBe(true);

      // dryRun use_design does not mutate version
      const dryRes = parseJsonToolText(
        (await client.callTool({
          name: 'use_design',
          arguments: {
            dryRun: true,
            code: `vec.createShape({ shapeKind: 'STAR', pointCount: 5, width: 60, height: 60 });`,
          },
        })) as any
      );
      expect(dryRes.ok).toBe(true);
      expect(dryRes.dryRun).toBe(true);
      expect(dryRes.opCount).toBe(1);
      expect(daemon.getDocumentState().version).toBe(redoRes.version);

      await transport.terminateSession();
      await client.close();
    } finally {
      await daemon.stop();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
