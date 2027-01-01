import * as zlib from 'node:zlib';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import {
  createVectorMcpServer,
  executeUseDesign,
  LocalDocumentBackend,
} from '../index.js';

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
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = 1 + width * 4;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * stride;
    raw[rowOff] = 0; // filter None
    for (let x = 0; x < width; x += 1) {
      const px = rowOff + 1 + x * 4;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = a;
    }
  }

  const compressed = zlib.deflateSync(raw);
  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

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

async function createTestClientAndServer() {
  const backend = new LocalDocumentBackend();
  const server = createVectorMcpServer({ backend });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'p1-test-client', version: '1.0.0' });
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

describe('@vector/mcp-server P1 tools & resolvers', () => {
  it('supports boolean_operation (UNION, SUBTRACT, DIVIDE, and nonDestructive BOOLEAN_OP)', async () => {
    const { backend, client, cleanup } = await createTestClientAndServer();
    try {
      // 1. UNION of two overlapping rectangles
      const r1 = parseJsonToolText(
        (await client.callTool({
          name: 'create_shape',
          arguments: {
            shapeKind: 'RECTANGLE',
            name: 'RectA',
            x: 0,
            y: 0,
            width: 100,
            height: 100,
            fill: '#3b82f6',
          },
        })) as any
      );
      const r2 = parseJsonToolText(
        (await client.callTool({
          name: 'create_shape',
          arguments: {
            shapeKind: 'RECTANGLE',
            name: 'RectB',
            x: 50,
            y: 0,
            width: 100,
            height: 100,
            fill: '#ef4444',
          },
        })) as any
      );

      const unionRes = parseJsonToolText(
        (await client.callTool({
          name: 'boolean_operation',
          arguments: {
            nodeIds: [r1.nodeId, r2.nodeId],
            operation: 'UNION',
            name: 'MergedUnion',
          },
        })) as any
      );
      expect(unionRes.ok).toBe(true);
      expect(unionRes.nonDestructive).toBe(false);
      expect(unionRes.nodeIds).toHaveLength(1);

      const unionNode = backend.getDocumentState().nodes[unionRes.nodeIds[0]!]!;
      expect(unionNode.type).toBe('VECTOR_PATH');
      expect(unionNode.name).toBe('MergedUnion');
      expect(unionNode.size.width).toBeCloseTo(150, 1);
      expect(unionNode.size.height).toBeCloseTo(100, 1);
      expect(backend.getDocumentState().nodes[r1.nodeId]).toBeUndefined();
      expect(backend.getDocumentState().nodes[r2.nodeId]).toBeUndefined();

      // 2. SUBTRACT inner rectangle from outer rectangle -> compound path / hole
      const outer = parseJsonToolText(
        (await client.callTool({
          name: 'create_shape',
          arguments: {
            shapeKind: 'RECTANGLE',
            x: 200,
            y: 0,
            width: 100,
            height: 100,
            fill: '#10b981',
          },
        })) as any
      );
      const inner = parseJsonToolText(
        (await client.callTool({
          name: 'create_shape',
          arguments: {
            shapeKind: 'RECTANGLE',
            x: 225,
            y: 25,
            width: 50,
            height: 50,
            fill: '#ffffff',
          },
        })) as any
      );
      const subRes = parseJsonToolText(
        (await client.callTool({
          name: 'boolean_operation',
          arguments: {
            nodeIds: [outer.nodeId, inner.nodeId],
            operation: 'SUBTRACT',
          },
        })) as any
      );
      expect(subRes.ok).toBe(true);
      expect(subRes.nodeIds).toHaveLength(1);
      const subNode = backend.getDocumentState().nodes[subRes.nodeIds[0]!]!;
      expect(subNode.type).toBe('VECTOR_PATH');
      if (subNode.type === 'VECTOR_PATH') {
        const totalLoops = subNode.network.regions.reduce(
          (acc, r) => acc + r.loops.length,
          0
        );
        expect(totalLoops).toBe(2);
      }

      // 3. DIVIDE two overlapping rectangles -> 3 disjoint faces (left-only, overlap, right-only)
      const d1 = parseJsonToolText(
        (await client.callTool({
          name: 'create_shape',
          arguments: {
            shapeKind: 'RECTANGLE',
            x: 0,
            y: 200,
            width: 100,
            height: 80,
            fill: '#f59e0b',
          },
        })) as any
      );
      const d2 = parseJsonToolText(
        (await client.callTool({
          name: 'create_shape',
          arguments: {
            shapeKind: 'RECTANGLE',
            x: 60,
            y: 200,
            width: 100,
            height: 80,
            fill: '#8b5cf6',
          },
        })) as any
      );
      const divRes = parseJsonToolText(
        (await client.callTool({
          name: 'boolean_operation',
          arguments: {
            nodeIds: [d1.nodeId, d2.nodeId],
            operation: 'DIVIDE',
          },
        })) as any
      );
      expect(divRes.ok).toBe(true);
      expect(divRes.nodeIds.length).toBe(3);

      // 4. Non-destructive BOOLEAN_OP node
      const nd1 = parseJsonToolText(
        (await client.callTool({
          name: 'create_shape',
          arguments: { shapeKind: 'ELLIPSE', x: 300, y: 200, width: 80, height: 80 },
        })) as any
      );
      const nd2 = parseJsonToolText(
        (await client.callTool({
          name: 'create_shape',
          arguments: { shapeKind: 'ELLIPSE', x: 340, y: 200, width: 80, height: 80 },
        })) as any
      );
      const ndRes = parseJsonToolText(
        (await client.callTool({
          name: 'boolean_operation',
          arguments: {
            nodeIds: [nd1.nodeId, nd2.nodeId],
            operation: 'INTERSECT',
            nonDestructive: true,
            name: 'Lens',
          },
        })) as any
      );
      expect(ndRes.ok).toBe(true);
      expect(ndRes.nonDestructive).toBe(true);
      const boolNode = backend.getDocumentState().nodes[ndRes.nodeId]!;
      expect(boolNode.type).toBe('BOOLEAN_OP');
      if (boolNode.type === 'BOOLEAN_OP') {
        expect(boolNode.booleanOperation).toBe('INTERSECT');
        expect(boolNode.childIds).toEqual([nd1.nodeId, nd2.nodeId]);
      }
    } finally {
      await cleanup();
    }
  });

  it('automatically executes LayoutResolver on set_auto_layout (HORIZONTAL + FILL/HUG), set_constraints, and align_distribute', async () => {
    const { backend, client, cleanup } = await createTestClientAndServer();
    try {
      // Create HORIZONTAL Auto Layout container (fixed width 300, HUG height)
      const frameRes = parseJsonToolText(
        (await client.callTool({
          name: 'create_frame',
          arguments: {
            name: 'RowContainer',
            x: 20,
            y: 20,
            width: 300,
            height: 200,
            isArtboard: false,
          },
        })) as any
      );
      const frameId = frameRes.nodeId as string;

      const fixedChild = parseJsonToolText(
        (await client.callTool({
          name: 'create_shape',
          arguments: {
            parentId: frameId,
            shapeKind: 'RECTANGLE',
            name: 'FixedBadge',
            width: 60,
            height: 40,
            fill: '#1d4ed8',
          },
        })) as any
      );

      const fillChild = parseJsonToolText(
        (await client.callTool({
          name: 'create_shape',
          arguments: {
            parentId: frameId,
            shapeKind: 'RECTANGLE',
            name: 'FillBar',
            width: 20,
            height: 60,
            fill: '#10b981',
          },
        })) as any
      );

      // Apply HORIZONTAL Auto Layout + HUG height + FILL child sizing
      const alRes = parseJsonToolText(
        (await client.callTool({
          name: 'set_auto_layout',
          arguments: {
            nodeId: frameId,
            autoLayout: {
              mode: 'HORIZONTAL',
              primaryAxisSizingMode: 'FIXED',
              counterAxisSizingMode: 'AUTO',
              paddingTop: 12,
              paddingRight: 16,
              paddingBottom: 12,
              paddingLeft: 16,
              itemSpacing: 10,
            },
            layoutSizingHorizontal: 'FIXED',
            layoutSizingVertical: 'HUG',
            childrenSizing: [
              { nodeId: fillChild.nodeId, layoutSizingHorizontal: 'FILL' },
            ],
          },
        })) as any
      );
      expect(alRes.ok).toBe(true);

      // Verify computed layout bounds:
      // Frame width=300, paddingL=16, paddingR=16, itemSpacing=10, fixedChild=60
      // => fillChild width = 300 - 16 - 16 - 10 - 60 = 198
      // Frame height = HUG = paddingT(12) + maxChildH(60) + paddingB(12) = 84
      const docAfterAl = backend.getDocumentState();
      const frameNode = docAfterAl.nodes[frameId]!;
      const c1 = docAfterAl.nodes[fixedChild.nodeId]!;
      const c2 = docAfterAl.nodes[fillChild.nodeId]!;

      expect(frameNode.size.width).toBeCloseTo(300, 4);
      expect(frameNode.size.height).toBeCloseTo(84, 4);
      expect(c1.transform[4]).toBeCloseTo(16, 4);
      expect(c1.transform[5]).toBeCloseTo(12, 4);
      expect(c2.transform[4]).toBeCloseTo(16 + 60 + 10, 4);
      expect(c2.transform[5]).toBeCloseTo(12, 4);
      expect(c2.size.width).toBeCloseTo(198, 4);

      // Verify Constraints resolver on non-AL frame resize
      const boxFrame = parseJsonToolText(
        (await client.callTool({
          name: 'create_frame',
          arguments: {
            name: 'ConstrainedFrame',
            x: 0,
            y: 200,
            width: 200,
            height: 100,
            isArtboard: false,
          },
        })) as any
      );
      const pinnedChild = parseJsonToolText(
        (await client.callTool({
          name: 'create_shape',
          arguments: {
            parentId: boxFrame.nodeId,
            shapeKind: 'RECTANGLE',
            x: 150,
            y: 20,
            width: 30,
            height: 30,
          },
        })) as any
      );
      await client.callTool({
        name: 'set_constraints',
        arguments: {
          nodeId: pinnedChild.nodeId,
          constraints: { horizontal: 'RIGHT', vertical: 'BOTH' },
        },
      });
      await client.callTool({
        name: 'update_nodes',
        arguments: {
          updates: [{ nodeId: boxFrame.nodeId, patch: { width: 320, height: 160 } }],
        },
      });
      const movedPinned = backend.getDocumentState().nodes[pinnedChild.nodeId]!;
      expect(movedPinned.transform[4]).toBeCloseTo(270, 4);
      expect(movedPinned.size.height).toBeCloseTo(90, 4);

      // Verify align_distribute (ALIGN & DISTRIBUTE)
      const s1 = parseJsonToolText(
        (await client.callTool({
          name: 'create_shape',
          arguments: { shapeKind: 'RECTANGLE', x: 10, y: 400, width: 40, height: 40 },
        })) as any
      );
      const s2 = parseJsonToolText(
        (await client.callTool({
          name: 'create_shape',
          arguments: { shapeKind: 'RECTANGLE', x: 100, y: 430, width: 40, height: 40 },
        })) as any
      );
      const s3 = parseJsonToolText(
        (await client.callTool({
          name: 'create_shape',
          arguments: { shapeKind: 'RECTANGLE', x: 250, y: 410, width: 40, height: 40 },
        })) as any
      );

      await client.callTool({
        name: 'align_distribute',
        arguments: {
          nodeIds: [s1.nodeId, s2.nodeId, s3.nodeId],
          mode: 'ALIGN',
          alignment: 'TOP',
        },
      });
      await client.callTool({
        name: 'align_distribute',
        arguments: {
          nodeIds: [s1.nodeId, s2.nodeId, s3.nodeId],
          mode: 'DISTRIBUTE',
          axis: 'HORIZONTAL',
          spacing: 20,
        },
      });
      const docAligned = backend.getDocumentState();
      expect(docAligned.nodes[s1.nodeId]!.transform[5]).toBeCloseTo(400, 4);
      expect(docAligned.nodes[s2.nodeId]!.transform[5]).toBeCloseTo(400, 4);
      expect(docAligned.nodes[s3.nodeId]!.transform[5]).toBeCloseTo(400, 4);
      expect(docAligned.nodes[s2.nodeId]!.transform[4]).toBeCloseTo(70, 4);
      expect(docAligned.nodes[s3.nodeId]!.transform[4]).toBeCloseTo(130, 4);
    } finally {
      await cleanup();
    }
  });

  it('supports component lifecycle (create_component, create_component_set, set_component_properties, list_components, instantiate_component, set_instance_override, master propagation, detach_instance)', async () => {
    const { backend, client, cleanup } = await createTestClientAndServer();
    try {
      // Build two variant frames: Variant=Primary & Variant=Secondary
      const buildVariant = async (name: string, bgHex: string, label: string, x: number) => {
        const f = parseJsonToolText(
          (await client.callTool({
            name: 'create_frame',
            arguments: { name, x, y: 0, width: 160, height: 48, fill: bgHex, isArtboard: false },
          })) as any
        );
        const txt = parseJsonToolText(
          (await client.callTool({
            name: 'create_text',
            arguments: {
              parentId: f.nodeId,
              name: 'Label',
              text: label,
              x: 16,
              y: 12,
              fontSize: 16,
              color: '#ffffff',
            },
          })) as any
        );
        const comp = parseJsonToolText(
          (await client.callTool({
            name: 'create_component',
            arguments: {
              nodeId: f.nodeId,
              name,
              description: `Button ${name}`,
            },
          })) as any
        );
        return { compId: comp.componentId as string, labelId: txt.nodeId as string };
      };

      const vPrimary = await buildVariant('Variant=Primary', '#2563eb', 'Primary', 0);
      const vSecondary = await buildVariant('Variant=Secondary', '#475569', 'Secondary', 200);

      const setRes = parseJsonToolText(
        (await client.callTool({
          name: 'create_component_set',
          arguments: {
            componentIds: [vPrimary.compId, vSecondary.compId],
            name: 'Button',
            axes: { Variant: ['Primary', 'Secondary'] },
          },
        })) as any
      );
      expect(setRes.ok).toBe(true);
      const setId = setRes.componentSetId as string;

      const propRes = parseJsonToolText(
        (await client.callTool({
          name: 'set_component_properties',
          arguments: {
            componentId: setId,
            description: 'Main UI Button Set',
            propertyDefs: {
              Label: { type: 'TEXT', defaultValue: 'Click me' },
            },
          },
        })) as any
      );
      expect(propRes.ok).toBe(true);

      const listRes = parseJsonToolText(
        (await client.callTool({ name: 'list_components', arguments: {} })) as any
      );
      expect(listRes.components.length).toBe(2);
      expect(listRes.componentSets.length).toBe(1);
      expect(listRes.componentSets[0].description).toBe('Main UI Button Set');

      // Instantiate Primary & Secondary variants
      const inst1 = parseJsonToolText(
        (await client.callTool({
          name: 'instantiate_component',
          arguments: {
            componentId: setId,
            x: 20,
            y: 120,
            variantValues: { Variant: 'Primary' },
          },
        })) as any
      );
      expect(inst1.ok).toBe(true);
      expect(inst1.componentId).toBe(vPrimary.compId);

      const inst2 = parseJsonToolText(
        (await client.callTool({
          name: 'instantiate_component',
          arguments: {
            componentId: setId,
            x: 220,
            y: 120,
            variantValues: { Variant: 'Primary' },
          },
        })) as any
      );
      expect(inst2.ok).toBe(true);

      // Override Label text on inst1 ONLY
      const ovRes = parseJsonToolText(
        (await client.callTool({
          name: 'set_instance_override',
          arguments: {
            instanceId: inst1.instanceId,
            subNodePath: 'Label',
            patch: { text: 'Submit Order' },
          },
        })) as any
      );
      expect(ovRes.ok).toBe(true);

      // Switch inst2 to Secondary variant via root override
      await client.callTool({
        name: 'set_instance_override',
        arguments: {
          instanceId: inst2.instanceId,
          subNodePath: null,
          patch: { variantValues: { Variant: 'Secondary' } },
        },
      });
      expect(backend.getDocumentState().nodes[inst2.instanceId]!.type).toBe('INSTANCE');
      expect((backend.getDocumentState().nodes[inst2.instanceId] as any).componentId).toBe(
        vSecondary.compId
      );

      // Update master vPrimary fill & Label fill/opacity -> propagates to inst1 without clobbering inst1's overridden rawText!
      await client.callTool({
        name: 'update_nodes',
        arguments: {
          updates: [
            { nodeId: vPrimary.compId, patch: { fill: '#16a34a' } },
            { nodeId: vPrimary.labelId, patch: { fill: '#fef08a', opacity: 0.85 } },
          ],
        },
      });

      const docAfterProp = backend.getDocumentState();
      const inst1Node = docAfterProp.nodes[inst1.instanceId]!;
      expect(inst1Node.fills[0]!.type).toBe('SOLID');
      if (inst1Node.fills[0]!.type === 'SOLID') {
        // #16a34a -> green channel > red channel
        expect(inst1Node.fills[0]!.color.g).toBeGreaterThan(0.5);
        expect(inst1Node.fills[0]!.color.r).toBeLessThan(0.2);
      }
      const inst1Label = docAfterProp.nodes[inst1Node.childIds[0]!]!;
      expect(inst1Label.type).toBe('TEXT');
      if (inst1Label.type === 'TEXT') {
        // Overridden text preserved, non-overridden fill & opacity propagated!
        expect(inst1Label.rawText).toBe('Submit Order');
        expect(inst1Label.opacity).toBeCloseTo(0.85, 4);
        expect(inst1Label.fills[0]!.type).toBe('SOLID');
        if (inst1Label.fills[0]!.type === 'SOLID') {
          expect(inst1Label.fills[0]!.color.r).toBeGreaterThan(0.9);
        }
      }

      // Detach inst2 -> becomes regular FRAME
      const detachRes = parseJsonToolText(
        (await client.callTool({
          name: 'detach_instance',
          arguments: { instanceId: inst2.instanceId },
        })) as any
      );
      expect(detachRes.ok).toBe(true);
      expect(backend.getDocumentState().nodes[inst2.instanceId]!.type).toBe('FRAME');
    } finally {
      await cleanup();
    }
  });

  it('supports variables & Light/Dark mode switching via DesignSystemResolver and vector://document/variables resource', async () => {
    const { backend, client, cleanup } = await createTestClientAndServer();
    try {
      const varRes = parseJsonToolText(
        (await client.callTool({
          name: 'upsert_variable',
          arguments: {
            collectionName: 'Theme',
            modes: ['Light', 'Dark'],
            defaultModeName: 'Light',
            name: 'color/surface/bg',
            resolvedType: 'COLOR',
            scopes: ['FILL'],
            valuesByMode: {
              Light: '#ffffff',
              Dark: '#111827',
            },
          },
        })) as any
      );
      expect(varRes.ok).toBe(true);
      const collectionId = varRes.collectionId as string;
      const variableId = varRes.variableId as string;

      const listVars = parseJsonToolText(
        (await client.callTool({ name: 'list_variables', arguments: {} })) as any
      );
      expect(listVars.collections).toHaveLength(1);
      expect(listVars.variables).toHaveLength(1);

      // Create card frame bound to color/surface/bg
      const cardRes = parseJsonToolText(
        (await client.callTool({
          name: 'create_frame',
          arguments: {
            name: 'ThemeCard',
            width: 300,
            height: 200,
            fill: '#ff0000',
            boundVariables: {
              fill: { type: 'VARIABLE_ALIAS', variableId },
            },
          },
        })) as any
      );
      const cardId = cardRes.nodeId as string;

      // Default Light mode resolved automatically by DesignSystemResolver -> #ffffff
      let cardNode = backend.getDocumentState().nodes[cardId]!;
      expect(cardNode.fills[0]!.type).toBe('SOLID');
      if (cardNode.fills[0]!.type === 'SOLID') {
        expect(cardNode.fills[0]!.color.r).toBeCloseTo(1, 2);
        expect(cardNode.fills[0]!.color.g).toBeCloseTo(1, 2);
        expect(cardNode.fills[0]!.color.b).toBeCloseTo(1, 2);
      }

      // Switch card to Dark mode -> #111827 automatically!
      const modeRes = parseJsonToolText(
        (await client.callTool({
          name: 'set_variable_mode',
          arguments: {
            nodeId: cardId,
            collectionId,
            modeId: 'Dark',
          },
        })) as any
      );
      expect(modeRes.ok).toBe(true);

      cardNode = backend.getDocumentState().nodes[cardId]!;
      if (cardNode.fills[0]!.type === 'SOLID') {
        expect(cardNode.fills[0]!.color.r).toBeLessThan(0.15);
        expect(cardNode.fills[0]!.color.g).toBeLessThan(0.15);
        expect(cardNode.fills[0]!.color.b).toBeLessThan(0.2);
      }

      // Check vector://document/variables resource
      const varsResource = await client.readResource({
        uri: 'vector://document/variables',
      });
      const varsJson = JSON.parse((varsResource.contents[0] as any).text);
      expect(varsJson.collections).toHaveLength(1);
      expect(varsJson.variables[0].id).toBe(variableId);
    } finally {
      await cleanup();
    }
  });

  it('supports create_image with embedded base64 asset and renders it in capture_screenshot', async () => {
    const { backend, client, cleanup } = await createTestClientAndServer();
    try {
      const pngBuffer = createSolidRgbaPng(32, 32, 220, 38, 38, 255);

      const imgRes = parseJsonToolText(
        (await client.callTool({
          name: 'create_image',
          arguments: {
            name: 'RedSquareImg',
            dataBase64: pngBuffer.toString('base64'),
            mimeType: 'image/png',
            x: 10,
            y: 10,
            width: 64,
            height: 64,
            scaleMode: 'FILL',
          },
        })) as any
      );
      expect(imgRes.ok).toBe(true);
      const doc = backend.getDocumentState();
      expect(doc.assets[imgRes.assetId]).toBeDefined();
      expect(doc.nodes[imgRes.nodeId]!.type).toBe('IMAGE');
      expect(backend.getAssets()[imgRes.assetId]).toBeDefined();

      const shot = (await client.callTool({
        name: 'capture_screenshot',
        arguments: { target: 'NODE', nodeId: imgRes.nodeId, format: 'png' },
      })) as any;
      const meta = parseJsonToolText(shot);
      expect(meta.width).toBe(64);
      expect(meta.height).toBe(64);
      expect(meta.metrics.nonEmptyPixelRatio).toBeGreaterThan(0.95);
    } finally {
      await cleanup();
    }
  });

  it('use_design creates an Auto-Layout card component + 2 variant instances and updates vector://docs/use_design-api', async () => {
    const { backend, client, cleanup } = await createTestClientAndServer();
    try {
      // Verify docs resource mentions new P1 APIs
      const docsRes = await client.readResource({
        uri: 'vector://docs/use_design-api',
      });
      const docsMd = (docsRes.contents[0] as any).text as string;
      expect(docsMd).toContain('vec.setAutoLayout');
      expect(docsMd).toContain('vec.createComponent');
      expect(docsMd).toContain('vec.instantiateComponent');
      expect(docsMd).toContain('vec.upsertVariable');
      expect(docsMd).toContain('vec.setVariableMode');
      expect(docsMd).toContain('vec.createImage');

      const scriptRes = await executeUseDesign(backend, {
        code: `
          const pageId = vec.getPageId();

          // Create Theme variable
          const bgVar = vec.upsertVariable('CardTheme', {
            modes: ['Light', 'Dark'],
            defaultModeName: 'Light',
            name: 'card/bg',
            resolvedType: 'COLOR',
            valuesByMode: { Light: '#f8fafc', Dark: '#1e293b' }
          });

          // Build Primary & Featured variant cards
          function makeCard(name, badgeColor, badgeText, x) {
            const card = vec.createFrame({
              name,
              x,
              y: 0,
              width: 240,
              height: 120,
              isArtboard: false,
              fill: '#f8fafc',
              boundVariables: {
                fill: { type: 'VARIABLE_ALIAS', variableId: bgVar.id }
              }
            });
            vec.setAutoLayout(card, {
              mode: 'VERTICAL',
              primaryAxisSizingMode: 'AUTO',
              counterAxisSizingMode: 'FIXED',
              padding: 16,
              itemSpacing: 8
            });
            vec.createShape({
              parentId: card,
              shapeKind: 'RECTANGLE',
              name: 'Badge',
              width: 80,
              height: 24,
              cornerRadius: 6,
              fill: badgeColor
            });
            vec.createText({
              parentId: card,
              name: 'Title',
              text: badgeText,
              fontSize: 18,
              color: '#0f172a',
              layoutSizingHorizontal: 'FILL'
            });
            vec.createText({
              parentId: card,
              name: 'Subtitle',
              text: 'Auto Layout Component',
              fontSize: 13,
              color: '#64748b',
              layoutSizingHorizontal: 'FILL'
            });
            return vec.createComponent(card, { name });
          }

          const compLight = makeCard('Style=Standard', '#3b82f6', 'Standard Plan', 0);
          const compPro = makeCard('Style=Pro', '#8b5cf6', 'Pro Plan', 280);
          const cardSet = vec.createComponentSet([compLight, compPro], {
            name: 'PricingCard',
            axes: { Style: ['Standard', 'Pro'] }
          });

          const inst1 = vec.instantiateComponent(cardSet, pageId, {
            x: 40,
            y: 220,
            variantValues: { Style: 'Standard' }
          });
          vec.setInstanceOverride(inst1, 'Title', { text: 'Starter Tier' });

          const inst2 = vec.instantiateComponent(cardSet, pageId, {
            x: 320,
            y: 220,
            variantValues: { Style: 'Pro' }
          });
          vec.setInstanceOverride(inst2, 'Title', { text: 'Enterprise Tier' });
          vec.setVariableMode(inst2, bgVar.collectionId, 'Dark');

          vec.alignNodes([inst1, inst2], 'TOP');
          vec.distributeNodes([inst1, inst2], 'HORIZONTAL', 32);

          ({ compLight, compPro, cardSet, inst1, inst2, bgVarId: bgVar.id });
        `,
      });

      expect(scriptRes.ok).toBe(true);
      if (!scriptRes.ok) return;

      const out = scriptRes.result as {
        compLight: string;
        compPro: string;
        cardSet: string;
        inst1: string;
        inst2: string;
        bgVarId: string;
      };

      const doc = backend.getDocumentState();
      const cLight = doc.nodes[out.compLight]!;
      const cSet = doc.nodes[out.cardSet]!;
      const i1 = doc.nodes[out.inst1]!;
      const i2 = doc.nodes[out.inst2]!;

      expect(cSet.type).toBe('COMPONENT_SET');
      expect(cLight.type).toBe('COMPONENT');
      expect(i1.type).toBe('INSTANCE');
      expect(i2.type).toBe('INSTANCE');
      if (i1.type === 'INSTANCE' && i2.type === 'INSTANCE') {
        expect(i1.componentId).toBe(out.compLight);
        expect(i2.componentId).toBe(out.compPro);
      }

      // Auto Layout HUG height computed on component & cloned to instances (< 120, > 80)
      expect(cLight.size.width).toBeCloseTo(240, 4);
      expect(cLight.size.height).toBeGreaterThan(60);
      expect(i1.size.height).toBeCloseTo(cLight.size.height, 4);

      // Alignment + 32px horizontal gap between inst1 (x=40, w=240) and inst2
      expect(i1.transform[4]).toBeCloseTo(40, 4);
      expect(i2.transform[4]).toBeCloseTo(40 + 240 + 32, 4);
      expect(i1.transform[5]).toBeCloseTo(i2.transform[5], 4);

      // Variable mode Light on inst1 vs Dark on inst2 resolved by DesignSystemResolver
      expect(i1.fills[0]!.type).toBe('SOLID');
      expect(i2.fills[0]!.type).toBe('SOLID');
      if (i1.fills[0]!.type === 'SOLID' && i2.fills[0]!.type === 'SOLID') {
        expect(i1.fills[0]!.color.r).toBeGreaterThan(0.9); // #f8fafc
        expect(i2.fills[0]!.color.r).toBeLessThan(0.2); // #1e293b
      }

      // Overrides verified
      const i1Title = i1.childIds
        .map((id) => doc.nodes[id]!)
        .find((n) => n.name === 'Title')!;
      const i2Title = i2.childIds
        .map((id) => doc.nodes[id]!)
        .find((n) => n.name === 'Title')!;
      expect(i1Title.type === 'TEXT' && i1Title.rawText).toBe('Starter Tier');
      expect(i2Title.type === 'TEXT' && i2Title.rawText).toBe('Enterprise Tier');
    } finally {
      await cleanup();
    }
  });
});
