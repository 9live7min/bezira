import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { VectorDaemonServer } from '../../packages/mcp-server/dist/index.js';
import { loadMcpSdk, parseJsonToolText } from './helpers.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('Test C — use_design 1,000+ Node Batch Script & QuickJS Sandbox Isolation', () => {
  it('executes 1,006-node batch in single use_design call, syncs + renders PNG screenshot, enforces error rollback, timeout/memory/opLimit caps, host isolation, and repeated .dispose() stability', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-test-c-'));
    tempDirs.push(tmpDir);
    const runtimeFile = path.join(tmpDir, 'runtime.json');

    const daemon = new VectorDaemonServer({
      host: '127.0.0.1',
      port: 0,
      runtimeFilePath: runtimeFile,
      allowedOutputDirs: [tmpDir],
    });

    const { Client, StreamableHTTPClientTransport } = await loadMcpSdk();
    let client: InstanceType<typeof Client> | null = null;
    let transport: InstanceType<typeof StreamableHTTPClientTransport> | null = null;

    try {
      const info = await daemon.start();
      transport = new StreamableHTTPClientTransport(new URL(info.httpUrl));
      client = new Client({ name: 'test-c-client', version: '1.0.0' });
      await client.connect(transport);

      // 1. Single use_design call creating 1,006 nodes (1 Frame + 1,000 Shapes + 5 Texts)
      const t0 = performance.now();
      const batchRes = parseJsonToolText(
        (await client.callTool({
          name: 'use_design',
          arguments: {
            label: 'Batch 1006 Nodes',
            maxOps: 2000,
            timeoutMs: 15000,
            code: `
              const board = vec.createFrame({
                name: 'Board1000',
                x: 0,
                y: 0,
                width: 1200,
                height: 900,
                isArtboard: true,
                fill: '#0f172a'
              });
              for (let i = 0; i < 1000; i++) {
                const col = i % 40;
                const row = Math.floor(i / 40);
                vec.createShape({
                  parentId: board,
                  shapeKind: i % 2 === 0 ? 'RECTANGLE' : 'ELLIPSE',
                  name: 'Cell_' + i,
                  x: 20 + col * 28,
                  y: 60 + row * 32,
                  width: 22,
                  height: 22,
                  fill: i % 3 === 0 ? '#38bdf8' : i % 3 === 1 ? '#f472b6' : '#34d399'
                });
              }
              for (let t = 0; t < 5; t++) {
                vec.createText({
                  parentId: board,
                  name: 'Label_' + t,
                  text: 'RowGroup ' + t,
                  x: 20 + t * 220,
                  y: 16,
                  fontSize: 18,
                  color: '#f8fafc'
                });
              }
              ({ board });
            `,
          },
        })) as any
      );
      const elapsedMs = performance.now() - t0;

      expect(batchRes.ok).toBe(true);
      expect(batchRes.opCount).toBe(1006);
      expect(batchRes.createdNodeIds).toHaveLength(1006);
      expect(elapsedMs).toBeLessThan(15_000);

      const boardId = batchRes.result.board as string;
      const docInfo = parseJsonToolText(
        (await client.callTool({ name: 'get_document_info', arguments: {} })) as any
      );
      expect(docInfo.nodeCount).toBeGreaterThanOrEqual(1008); // root + page + 1006

      // Render real PNG screenshot of the 1,006-node artboard
      const shot = (await client.callTool({
        name: 'capture_screenshot',
        arguments: {
          target: 'ARTBOARD',
          nodeId: boardId,
          format: 'png',
          scale: 0.5,
        },
      })) as any;
      const imgBlock = shot.content.find((c: any) => c.type === 'image');
      expect(imgBlock).toBeDefined();
      const pngBytes = Buffer.from(imgBlock.data, 'base64');
      expect(pngBytes.subarray(0, 8)).toEqual(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      );

      const versionStable = daemon.getDocumentState().version;
      const nodeCountStable = Object.keys(daemon.getDocumentState().nodes).length;

      // 2. Syntax error -> exact line + 100% atomic rollback
      const syntaxErr = parseJsonToolText(
        (await client.callTool({
          name: 'use_design',
          arguments: {
            code: `
              vec.createShape({ name: 'LeakedSyntax', width: 20, height: 20 });
              const x = ;
            `,
          },
        })) as any
      );
      expect(syntaxErr.ok).toBe(false);
      expect(syntaxErr.rolledBack).toBe(true);
      expect(syntaxErr.error.code).toBe('SANDBOX_SYNTAX_ERROR');
      expect(syntaxErr.error.line).toBeGreaterThanOrEqual(2);
      expect(daemon.getDocumentState().version).toBe(versionStable);
      expect(Object.keys(daemon.getDocumentState().nodes).length).toBe(nodeCountStable);

      // 3. Runtime error after partial ops -> exact line + 100% atomic rollback
      const runtimeErr = parseJsonToolText(
        (await client.callTool({
          name: 'use_design',
          arguments: {
            code: `
              vec.createShape({ name: 'LeakedRuntime1', width: 20, height: 20 });
              vec.createShape({ name: 'LeakedRuntime2', width: 20, height: 20 });
              missingHostFn();
            `,
          },
        })) as any
      );
      expect(runtimeErr.ok).toBe(false);
      expect(runtimeErr.rolledBack).toBe(true);
      expect(runtimeErr.error.code).toBe('SANDBOX_RUNTIME_ERROR');
      expect(runtimeErr.error.line).toBe(4);
      expect(daemon.getDocumentState().version).toBe(versionStable);
      expect(Object.keys(daemon.getDocumentState().nodes).length).toBe(nodeCountStable);

      // 4. Infinite loop timeout kill -> rolled back
      const timeoutRes = parseJsonToolText(
        (await client.callTool({
          name: 'use_design',
          arguments: {
            timeoutMs: 120,
            code: `
              vec.createShape({ name: 'LeakedLoop', width: 20, height: 20 });
              while (true) {}
            `,
          },
        })) as any
      );
      expect(timeoutRes.ok).toBe(false);
      expect(timeoutRes.rolledBack).toBe(true);
      expect(timeoutRes.error.code).toBe('SANDBOX_TIMEOUT');
      expect(daemon.getDocumentState().version).toBe(versionStable);

      // 5. Memory limit cap (4 MB) -> rolled back cleanly
      const oomRes = parseJsonToolText(
        (await client.callTool({
          name: 'use_design',
          arguments: {
            memoryMb: 4,
            code: `
              vec.createShape({ name: 'LeakedOOM', width: 20, height: 20 });
              const arr = [];
              for (let i = 0; i < 500000; i++) {
                arr.push('alloc_chunk_' + i + '_0123456789abcdef');
              }
            `,
          },
        })) as any
      );
      expect(oomRes.ok).toBe(false);
      expect(oomRes.rolledBack).toBe(true);
      expect(daemon.getDocumentState().version).toBe(versionStable);

      // 6. opLimit cap -> rolled back cleanly
      const opLimitRes = parseJsonToolText(
        (await client.callTool({
          name: 'use_design',
          arguments: {
            opLimit: 5,
            code: `
              for (let i = 0; i < 10; i++) {
                vec.createShape({ name: 'OverLimit_' + i, width: 10, height: 10 });
              }
            `,
          },
        })) as any
      );
      expect(opLimitRes.ok).toBe(false);
      expect(opLimitRes.rolledBack).toBe(true);
      expect(opLimitRes.error.message).toMatch(/Operation limit/i);
      expect(daemon.getDocumentState().version).toBe(versionStable);

      // 7. Host isolation check (process, require, fs, Buffer inaccessible)
      const isoRes = parseJsonToolText(
        (await client.callTool({
          name: 'use_design',
          arguments: {
            dryRun: true,
            code: `
              ({
                processType: typeof process,
                requireType: typeof require,
                fetchType: typeof globalThis.fetch,
                bufferType: typeof globalThis.Buffer
              });
            `,
          },
        })) as any
      );
      expect(isoRes.ok).toBe(true);
      expect(isoRes.result).toEqual({
        processType: 'undefined',
        requireType: 'undefined',
        fetchType: 'undefined',
        bufferType: 'undefined',
      });

      // 8. Repeated execution stability (15 consecutive QuickJS VM create/dispose cycles)
      for (let run = 0; run < 15; run += 1) {
        const rep = parseJsonToolText(
          (await client.callTool({
            name: 'use_design',
            arguments: {
              dryRun: true,
              code: `
                let s = 0;
                for (let j = 0; j < 200; j++) s += j;
                s;
              `,
            },
          })) as any
        );
        expect(rep.ok).toBe(true);
        expect(rep.result).toBe(19900);
      }
    } finally {
      if (transport) await transport.close().catch(() => {});
      if (client) await client.close().catch(() => {});
      await daemon.stop();
    }
  }, 30_000);
});
