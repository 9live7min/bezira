import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  VectorDaemonServer,
  type WsClientToDaemonMessage,
  type WsDaemonToClientMessage,
} from '../../packages/mcp-server/dist/index.js';
import { loadGfxProjFile } from '../../packages/storage/dist/node-fs.js';
import {
  loadMcpSdkClient,
  loadWsModule,
  parseJsonToolText,
} from './helpers.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('Milestone P0 — AI + Human Live Loop (Real Daemon, MCP StreamableHTTP, WS, QuickJS, Storage, Export)', () => {
  it('executes full live MCP + WS + use_design + screenshot + export + .gfxproj + undo workflow', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-p0-live-'));
    tempDirs.push(tmpDir);
    const runtimeFile = path.join(tmpDir, 'runtime.json');
    const prevRuntimeEnv = process.env.VECTOR_RUNTIME_FILE;
    process.env.VECTOR_RUNTIME_FILE = runtimeFile;

    const daemon = new VectorDaemonServer({
      host: '127.0.0.1',
      port: 0,
      runtimeFilePath: runtimeFile,
      allowedOutputDirs: [tmpDir],
      guiScreenshotTimeoutMs: 400,
    });

    const { Client, StreamableHTTPClientTransport } = await loadMcpSdkClient();
    const WebSocket = await loadWsModule();

    let mcpClient: InstanceType<typeof Client> | null = null;
    let transport: InstanceType<typeof StreamableHTTPClientTransport> | null = null;
    let ws: InstanceType<typeof WebSocket> | null = null;

    try {
      const info = await daemon.start();
      expect(info.wsUrl).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/ws$/);
      expect(info.httpUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);

      // 1. Connect real WS GUI subscriber
      const receivedWsMessages: WsDaemonToClientMessage[] = [];
      const wsUrlWithToken = `${info.wsUrl}?token=${encodeURIComponent(info.token)}`;
      ws = new WebSocket(wsUrlWithToken);

      await new Promise<void>((resolve, reject) => {
        ws!.on('open', () => {
          ws!.send(
            JSON.stringify({
              type: 'auth',
              token: info.token,
              clientKind: 'gui',
            } satisfies WsClientToDaemonMessage)
          );
        });
        ws!.on('message', (raw) => {
          const msg = JSON.parse(raw.toString('utf8')) as WsDaemonToClientMessage;
          receivedWsMessages.push(msg);
          if (msg.type === 'snapshot') {
            resolve();
          }
        });
        ws!.on('error', reject);
      });

      expect(receivedWsMessages.some((m) => m.type === 'snapshot')).toBe(true);

      // 2. Connect real MCP Client over StreamableHTTPClientTransport
      transport = new StreamableHTTPClientTransport(new URL(info.httpUrl));
      mcpClient = new Client({ name: 'p0-acceptance-client', version: '1.0.0' });
      await mcpClient.connect(transport);

      // 3. create_frame + create_shape + create_text
      const frameRes = parseJsonToolText(
        (await mcpClient.callTool({
          name: 'create_frame',
          arguments: {
            name: 'P0 Main Artboard',
            x: 0,
            y: 0,
            width: 800,
            height: 600,
            isArtboard: true,
            fill: '#0f172a',
          },
        })) as any
      );
      expect(frameRes.ok).toBe(true);
      const artboardId = frameRes.nodeId as string;

      const shapeRes = parseJsonToolText(
        (await mcpClient.callTool({
          name: 'create_shape',
          arguments: {
            parentId: artboardId,
            shapeKind: 'RECTANGLE',
            name: 'Hero Accent',
            x: 48,
            y: 48,
            width: 240,
            height: 120,
            fill: '#2563eb',
            cornerRadius: 12,
          },
        })) as any
      );
      expect(shapeRes.ok).toBe(true);

      const textRes = parseJsonToolText(
        (await mcpClient.callTool({
          name: 'create_text',
          arguments: {
            parentId: artboardId,
            name: 'Hero Headline',
            text: 'VECTOR P0 LIVE',
            x: 48,
            y: 200,
            fontSize: 36,
            color: '#f8fafc',
          },
        })) as any
      );
      expect(textRes.ok).toBe(true);

      // 4. use_design: batch create 20 elements inside a dedicated container frame
      const batchRes = parseJsonToolText(
        (await mcpClient.callTool({
          name: 'use_design',
          arguments: {
            label: 'Batch 20 Poster Grid',
            code: `
              const gridFrame = vec.createFrame({
                parentId: ${JSON.stringify(artboardId)},
                name: 'BatchGrid20',
                x: 48,
                y: 280,
                width: 704,
                height: 260,
                fill: '#1e293b'
              });
              for (let i = 0; i < 18; i++) {
                const col = i % 6;
                const row = Math.floor(i / 6);
                vec.createShape({
                  parentId: gridFrame,
                  shapeKind: i % 2 === 0 ? 'RECTANGLE' : 'ELLIPSE',
                  name: 'BatchItem_' + i,
                  x: 16 + col * 112,
                  y: 16 + row * 78,
                  width: 96,
                  height: 62,
                  fill: i % 2 === 0 ? '#38bdf8' : '#f472b6'
                });
              }
              vec.createText({
                parentId: gridFrame,
                name: 'BatchCaption',
                text: '20-Element Batch Verified',
                x: 16,
                y: 230,
                fontSize: 16,
                color: '#e2e8f0'
              });
              ({ gridFrame });
            `,
          },
        })) as any
      );
      expect(batchRes.ok).toBe(true);
      expect(batchRes.opCount).toBe(20);
      expect(batchRes.createdNodeIds).toHaveLength(20);

      // Wait briefly for WS tx_applied delivery
      await new Promise((r) => setTimeout(r, 50));
      const txEventsBeforeUndo = receivedWsMessages.filter(
        (m): m is Extract<WsDaemonToClientMessage, { type: 'tx_applied' }> =>
          m.type === 'tx_applied'
      );
      expect(txEventsBeforeUndo.length).toBeGreaterThanOrEqual(4);
      const lastBatchWsEvent = txEventsBeforeUndo[txEventsBeforeUndo.length - 1]!;
      expect(lastBatchWsEvent.result.ok).toBe(true);
      if (lastBatchWsEvent.result.ok) {
        expect(lastBatchWsEvent.result.createdNodeIds).toHaveLength(20);
      }

      // 5. capture_screenshot + inspect_visual_metrics (real PNG magic bytes)
      const shotRes = (await mcpClient.callTool({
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
      expect(pngBytes.subarray(0, 8)).toEqual(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      );

      const shotMeta = parseJsonToolText(shotRes);
      expect(shotMeta.width).toBe(800);
      expect(shotMeta.height).toBe(600);
      expect(shotMeta.metrics.nonEmptyPixelRatio).toBeGreaterThan(0.9);

      const metricsRes = parseJsonToolText(
        (await mcpClient.callTool({
          name: 'inspect_visual_metrics',
          arguments: { target: 'ARTBOARD', nodeId: artboardId },
        })) as any
      );
      expect(metricsRes.metrics.dominantColors.length).toBeGreaterThan(0);
      expect(metricsRes.metrics.textReadabilityContrast.length).toBeGreaterThanOrEqual(1);

      // 6. export_nodes (SVG & PNG)
      const svgOutPath = path.join(tmpDir, 'p0-artboard.svg');
      const svgExportRes = parseJsonToolText(
        (await mcpClient.callTool({
          name: 'export_nodes',
          arguments: {
            outputPath: svgOutPath,
            format: 'SVG',
            nodeIds: [artboardId],
          },
        })) as any
      );
      expect(svgExportRes.ok).toBe(true);
      const svgContent = await fs.readFile(svgOutPath, 'utf8');
      expect(svgContent).toContain('<svg');
      expect(svgContent).toContain('VECTOR P0 LIVE');

      const pngOutPath = path.join(tmpDir, 'p0-artboard.png');
      const pngExportRes = parseJsonToolText(
        (await mcpClient.callTool({
          name: 'export_nodes',
          arguments: {
            outputPath: pngOutPath,
            format: 'PNG',
            nodeIds: [artboardId],
            scale: 1,
          },
        })) as any
      );
      expect(pngExportRes.ok).toBe(true);
      const exportedPng = await fs.readFile(pngOutPath);
      expect(exportedPng.subarray(0, 4)).toEqual(
        Buffer.from([0x89, 0x50, 0x4e, 0x47])
      );

      // 7. save_project (.gfxproj) and reload via @vector/storage/node
      const projPath = path.join(tmpDir, 'p0-live.gfxproj');
      const saveRes = parseJsonToolText(
        (await mcpClient.callTool({
          name: 'save_project',
          arguments: { outputPath: projPath },
        })) as any
      );
      expect(saveRes.ok).toBe(true);

      const reloaded = await loadGfxProjFile(projPath);
      expect(reloaded.document.id).toBe(info.activeDocId);
      expect(reloaded.document.version).toBe(saveRes.version);
      expect(reloaded.document.nodes[artboardId]?.name).toBe('P0 Main Artboard');
      expect(reloaded.document.nodes[batchRes.createdNodeIds[0]]?.name).toBe(
        'BatchGrid20'
      );

      // 8. undo via MCP -> verify WS sync event delivered and batch nodes removed
      const wsCountBeforeUndo = txEventsBeforeUndo.length;
      const undoRes = parseJsonToolText(
        (await mcpClient.callTool({
          name: 'undo',
          arguments: { steps: 1 },
        })) as any
      );
      expect(undoRes.ok).toBe(true);
      expect(undoRes.undoneCount).toBe(1);

      await new Promise((r) => setTimeout(r, 50));
      const txEventsAfterUndo = receivedWsMessages.filter(
        (m): m is Extract<WsDaemonToClientMessage, { type: 'tx_applied' }> =>
          m.type === 'tx_applied'
      );
      expect(txEventsAfterUndo.length).toBe(wsCountBeforeUndo + 1);
      const undoWsEvent = txEventsAfterUndo[txEventsAfterUndo.length - 1]!;
      expect(undoWsEvent.version).toBe(undoRes.version);
      if (undoWsEvent.result.ok) {
        expect(undoWsEvent.result.deletedNodeIds).toEqual(
          expect.arrayContaining(batchRes.createdNodeIds)
        );
      }
      expect(
        daemon.getDocumentState().nodes[batchRes.createdNodeIds[0]]
      ).toBeUndefined();
    } finally {
      if (ws && ws.readyState <= 1) {
        ws.close();
      }
      if (transport) {
        await transport.close().catch(() => {});
      }
      if (mcpClient) {
        await mcpClient.close().catch(() => {});
      }
      await daemon.stop();
      if (prevRuntimeEnv === undefined) {
        delete process.env.VECTOR_RUNTIME_FILE;
      } else {
        process.env.VECTOR_RUNTIME_FILE = prevRuntimeEnv;
      }
    }
  }, 20_000);
});
