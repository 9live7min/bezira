import * as zlib from 'node:zlib';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import {
  createVectorMcpServer,
  executeUseDesign,
  LocalDocumentBackend,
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

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, crcInput, crcBuf]);
}

function createSolidRgbaPng(
  width: number,
  height: number,
  r: number,
  g: number,
  b: number,
  a = 255
): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = 1 + width * 4;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * stride;
    raw[rowOff] = 0;
    for (let x = 0; x < width; x += 1) {
      const px = rowOff + 1 + x * 4;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = a;
    }
  }
  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', zlib.deflateSync(raw)),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

async function createTestClientAndServer() {
  const backend = new LocalDocumentBackend();
  const server = createVectorMcpServer({ backend });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'p2-test-client', version: '1.0.0' });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return {
    backend,
    server,
    client,
    async cleanup() {
      await client.close();
      await server.close();
      await backend.close();
    },
  };
}

describe('@vector/mcp-server P2 tools, prewarming & use_design', () => {
  it('list_generators returns 25 geometry, 10 gradient, flowField, 13 print textures, and 12 experimental typography modes', async () => {
    const { client, cleanup } = await createTestClientAndServer();
    try {
      const res = parseJsonToolText(
        (await client.callTool({ name: 'list_generators', arguments: {} })) as any
      );
      expect(res.geometryGenerators).toHaveLength(25);
      expect(res.gradientGenerators).toHaveLength(10);
      expect(res.flowGenerators.map((g: any) => g.type)).toContain('flowField');
      expect(res.printTextures).toHaveLength(13);
      expect(res.experimentalTypeModes).toHaveLength(12);
      expect(res.nodeGraphTemplates.length).toBeGreaterThanOrEqual(4);
    } finally {
      await cleanup();
    }
  });

  it('creates procedural layers (voronoi + flowField), prewarms and renders real PNG pixels, updates params, and converts to editable paths', async () => {
    const { backend, client, cleanup } = await createTestClientAndServer();
    try {
      // 1. Voronoi procedural layer
      const vorRes = parseJsonToolText(
        (await client.callTool({
          name: 'create_procedural_layer',
          arguments: {
            name: 'Voronoi Cells',
            generatorType: 'voronoi',
            seed: 42,
            x: 20,
            y: 20,
            width: 320,
            height: 240,
            lockSeed: true,
            params: { sites: 20, relaxations: 1, filled: true, inset: 0.08 },
          },
        })) as any
      );
      expect(vorRes.ok).toBe(true);
      expect(vorRes.generatorType).toBe('voronoi');
      expect(vorRes.outputSummary.count).toBeGreaterThanOrEqual(15);

      // 2. FlowField procedural layer
      const flowRes = parseJsonToolText(
        (await client.callTool({
          name: 'create_procedural_layer',
          arguments: {
            name: 'Curl Streamlines',
            generatorType: 'flowField',
            seed: 99,
            x: 360,
            y: 20,
            width: 320,
            height: 240,
            lockSeed: true,
            params: { fieldType: 'CURL', count: 80, steps: 32, strokeWeight: 2 },
          },
        })) as any
      );
      expect(flowRes.ok).toBe(true);
      expect(flowRes.outputSummary.count).toBeGreaterThan(10);

      // 3. Render real PNG screenshot via prewarmed HeadlessCanvasBackend
      const shot = (await client.callTool({
        name: 'capture_screenshot',
        arguments: {
          target: 'NODE',
          nodeId: vorRes.nodeId,
          format: 'png',
          background: '#0f172a',
        },
      })) as any;
      const imgBlock = shot.content.find((c: any) => c.type === 'image');
      expect(imgBlock).toBeDefined();
      const pngBytes = Buffer.from(imgBlock.data, 'base64');
      expect(pngBytes.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));

      const shotMeta = parseJsonToolText(shot);
      expect(shotMeta.width).toBe(320);
      expect(shotMeta.height).toBe(240);
      expect(shotMeta.metrics.nonEmptyPixelRatio).toBeGreaterThan(0.5);
      expect(shotMeta.metrics.dominantColors.length).toBeGreaterThan(1);

      // Also verify flowField renders non-empty pixels on transparent background
      const flowShot = (await client.callTool({
        name: 'capture_screenshot',
        arguments: {
          target: 'NODE',
          nodeId: flowRes.nodeId,
          format: 'png',
          background: 'transparent',
        },
      })) as any;
      const flowMeta = parseJsonToolText(flowShot);
      expect(flowMeta.metrics.nonEmptyPixelRatio).toBeGreaterThan(0.02);

      // 4. update_procedural_params updates seed & params
      const updRes = parseJsonToolText(
        (await client.callTool({
          name: 'update_procedural_params',
          arguments: {
            nodeId: vorRes.nodeId,
            seed: 77,
            params: { sites: 30 },
          },
        })) as any
      );
      expect(updRes.ok).toBe(true);
      expect(updRes.seed).toBe(77);
      expect(updRes.params.sites).toBe(30);
      expect(updRes.outputSummary.count).toBeGreaterThanOrEqual(25);

      // 5. convert_procedural_to_paths materializes editable GROUP + VECTOR_PATHs
      const convRes = parseJsonToolText(
        (await client.callTool({
          name: 'convert_procedural_to_paths',
          arguments: {
            nodeId: vorRes.nodeId,
            keepGeneratorInstance: false,
            groupName: 'Editable Voronoi',
          },
        })) as any
      );
      expect(convRes.ok).toBe(true);
      expect(convRes.count).toBeGreaterThanOrEqual(25);
      const doc = backend.getDocumentState();
      expect(doc.nodes[vorRes.nodeId]).toBeUndefined();
      const groupNode = doc.nodes[convRes.groupId]!;
      expect(groupNode.type).toBe('GROUP');
      expect(groupNode.name).toBe('Editable Voronoi');
      expect(groupNode.childIds.length).toBe(convRes.count);
    } finally {
      await cleanup();
    }
  });

  it('creates node_graph from named template, prewarms screenshot, converts to paths, and runs run_exploration_batch with insertIndex', async () => {
    const { backend, client, cleanup } = await createTestClientAndServer();
    try {
      // 1. create_node_graph from template
      const ngRes = parseJsonToolText(
        (await client.callTool({
          name: 'create_node_graph',
          arguments: {
            template: 'Radial Kinetic Ring',
            x: 0,
            y: 0,
            seed: 555,
            exposedParams: { ringCount: 12, ringRadius: 140 },
          },
        })) as any
      );
      expect(ngRes.ok).toBe(true);
      expect(ngRes.outputSummary.count).toBe(12);

      const ngShot = (await client.callTool({
        name: 'capture_screenshot',
        arguments: {
          target: 'NODE',
          nodeId: ngRes.nodeId,
          format: 'png',
          background: 'transparent',
        },
      })) as any;
      const ngMeta = parseJsonToolText(ngShot);
      expect(ngMeta.metrics.nonEmptyPixelRatio).toBeGreaterThan(0.03);

      // 2. run_exploration_batch with insertIndex
      const expRes = parseJsonToolText(
        (await client.callTool({
          name: 'run_exploration_batch',
          arguments: {
            generatorType: 'phyllotaxis',
            baseParams: { count: 60 },
            width: 300,
            height: 300,
            ranges: [{ key: 'count', min: 40, max: 90 }],
            seedStart: 100,
            count: 4,
            mode: 'LATIN_HYPERCUBE',
            insertIndex: 2,
            x: 520,
            y: 0,
          },
        })) as any
      );
      expect(expRes.ok).toBe(true);
      expect(expRes.recipe.count).toBe(4);
      expect(expRes.variations).toHaveLength(4);
      expect(expRes.insertedNodeId).toBeTruthy();

      const doc = backend.getDocumentState();
      const inserted = doc.nodes[expRes.insertedNodeId]!;
      expect(inserted.type).toBe('PROCEDURAL');
      if (inserted.type === 'PROCEDURAL') {
        expect(inserted.generatorType).toBe('phyllotaxis');
        expect(inserted.seed).toBe(102);
      }

      // 3. convert_procedural_to_paths works on NODE_GRAPH too
      const convNg = parseJsonToolText(
        (await client.callTool({
          name: 'convert_procedural_to_paths',
          arguments: {
            nodeId: ngRes.nodeId,
            keepGeneratorInstance: true,
          },
        })) as any
      );
      expect(convNg.ok).toBe(true);
      expect(convNg.count).toBe(12);
      expect(backend.getDocumentState().nodes[ngRes.nodeId]).toBeDefined();
    } finally {
      await cleanup();
    }
  });

  it('supports update_image_adjustments and set_print_textures on IMAGE and vector nodes', async () => {
    const { backend, client, cleanup } = await createTestClientAndServer();
    try {
      const pngBuffer = createSolidRgbaPng(48, 48, 59, 130, 246, 255);
      const imgRes = parseJsonToolText(
        (await client.callTool({
          name: 'create_image',
          arguments: {
            name: 'PhotoLayer',
            dataBase64: pngBuffer.toString('base64'),
            mimeType: 'image/png',
            width: 120,
            height: 120,
          },
        })) as any
      );

      const adjRes = parseJsonToolText(
        (await client.callTool({
          name: 'update_image_adjustments',
          arguments: {
            nodeId: imgRes.nodeId,
            adjustments: {
              exposure: 0.35,
              contrast: 0.2,
              grayscale: true,
              levels: { black: 0.05 },
            },
          },
        })) as any
      );
      expect(adjRes.ok).toBe(true);
      expect(adjRes.adjustments.exposure).toBeCloseTo(0.35, 5);
      expect(adjRes.adjustments.grayscale).toBe(true);
      expect(adjRes.adjustments.levels.black).toBeCloseTo(0.05, 5);

      const texRes = parseJsonToolText(
        (await client.callTool({
          name: 'set_print_textures',
          arguments: {
            nodeId: imgRes.nodeId,
            printTextures: [
              { kind: 'halftone', scale: 2, density: 0.65, intensity: 0.8, angle: 45 },
              { kind: 'paper', intensity: 0.4 },
            ],
          },
        })) as any
      );
      expect(texRes.ok).toBe(true);
      expect(texRes.printTextures).toHaveLength(2);
      const imgNode = backend.getDocumentState().nodes[imgRes.nodeId]!;
      expect(imgNode.type === 'IMAGE' && imgNode.printTextures).toHaveLength(2);

      // Non-image node stores printTextures under pluginData.__printTextures
      const rectRes = parseJsonToolText(
        (await client.callTool({
          name: 'create_shape',
          arguments: { shapeKind: 'RECTANGLE', width: 100, height: 100, fill: '#f59e0b' },
        })) as any
      );
      await client.callTool({
        name: 'set_print_textures',
        arguments: {
          nodeId: rectRes.nodeId,
          printTextures: [{ kind: 'screenprint', density: 0.5, intensity: 0.7 }],
        },
      });
      const rectNode = backend.getDocumentState().nodes[rectRes.nodeId]!;
      const rectTex = rectNode.pluginData?.__printTextures as
        | { layers: Array<{ kind: string }> }
        | undefined;
      expect(Array.isArray(rectTex?.layers)).toBe(true);
      expect(rectTex!.layers[0]!.kind).toBe('screenprint');
    } finally {
      await cleanup();
    }
  });

  it('use_design creates procedural + node graph + experimental typography + print textures and docs reflect P2 bindings', async () => {
    const { backend, client, cleanup } = await createTestClientAndServer();
    try {
      const docsRes = await client.readResource({
        uri: 'vector://docs/use_design-api',
      });
      const docsMd = (docsRes.contents[0] as any).text as string;
      expect(docsMd).toContain('vec.createProcedural');
      expect(docsMd).toContain('vec.createNodeGraph');
      expect(docsMd).toContain('vec.convertToEditableLayers');
      expect(docsMd).toContain('vec.setExperimentalTypography');
      expect(docsMd).toContain('vec.setPrintTextures');

      const scriptRes = await executeUseDesign(backend, {
        code: `
          const pageId = vec.getPageId();
          const artboardId = vec.createFrame({
            parentId: pageId,
            name: 'Generative Poster',
            width: 600,
            height: 800,
            isArtboard: true,
            fill: '#0f172a'
          });

          const procId = vec.createProcedural({
            parentId: artboardId,
            name: 'Bg Rings',
            generatorType: 'concentricRings',
            seed: 303,
            x: 60,
            y: 60,
            width: 480,
            height: 480,
            params: { rings: 10, dashed: true }
          });

          const editableGroupId = vec.convertToEditableLayers(procId, false);

          const ngId = vec.createNodeGraph({
            parentId: artboardId,
            template: 'Swiss Noise Grid',
            x: 60,
            y: 260,
            width: 480,
            height: 480,
            seed: 1968
          });

          const titleId = vec.createText({
            parentId: artboardId,
            name: 'Experimental Title',
            text: 'KINETIC TYPE',
            x: 60,
            y: 120,
            fontSize: 48,
            color: '#f8fafc'
          });
          vec.setExperimentalTypography(titleId, {
            mode: 'wave',
            seed: 42,
            params: { amplitude: 20, frequency: 0.04, rotateToTangent: true }
          });

          vec.setPrintTextures(artboardId, [
            { kind: 'paper', intensity: 0.35 },
            { kind: 'filmGrain', intensity: 0.25 }
          ]);

          ({ artboardId, editableGroupId, ngId, titleId });
        `,
      });

      expect(scriptRes.ok).toBe(true);
      if (!scriptRes.ok) return;

      const out = scriptRes.result as {
        artboardId: string;
        editableGroupId: string;
        ngId: string;
        titleId: string;
      };

      const doc = backend.getDocumentState();
      const artboard = doc.nodes[out.artboardId]!;
      const group = doc.nodes[out.editableGroupId]!;
      const ng = doc.nodes[out.ngId]!;
      const title = doc.nodes[out.titleId]!;

      expect(group.type).toBe('GROUP');
      expect(group.childIds.length).toBeGreaterThanOrEqual(8);
      expect(ng.type).toBe('NODE_GRAPH');
      expect(title.type).toBe('TEXT');
      if (title.type === 'TEXT') {
        expect(title.experimental?.mode).toBe('wave');
        expect(title.experimental?.seed).toBe(42);
      }
      const artTex = artboard.pluginData?.__printTextures as
        | { layers: Array<{ kind: string }> }
        | undefined;
      expect(Array.isArray(artTex?.layers)).toBe(true);
      expect(artTex!.layers.length).toBe(2);
    } finally {
      await cleanup();
    }
  });
});
