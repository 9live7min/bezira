import * as http from 'node:http';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createBaseNodeFields,
  createEmptyDocument,
  createNodeId,
  DocumentStore,
  type ShapeNode,
  type TextNode,
  type VectorNetwork,
  type VectorPathNode,
} from '../../packages/core-doc/dist/index.js';
import {
  parseIccProfileHeaderAndMatrix,
  softProofRgba,
} from '../../packages/effects/dist/index.js';
import {
  booleanOperateNetworks,
  cleanVectorNetwork,
  getVectorNetworkBounds,
  outlineStrokeToVectorNetwork,
  shapeNodeToVectorNetwork,
  simplifyVectorNetwork,
  svgPathToVectorNetwork,
  transformVectorNetwork,
  translateMatrix,
} from '../../packages/geometry/dist/index.js';
import {
  DEFAULT_MAX_SVG_DEPTH,
  importSvgToNodes,
  sanitizeSvg,
  SvgSanitizeError,
} from '../../packages/io/dist/index.js';
import {
  LocalDocumentBackend,
  VectorDaemonServer,
  executeUseDesign,
} from '../../packages/mcp-server/dist/index.js';
import {
  PluginSandboxHost,
  type PluginManifest,
} from '../../packages/plugin-sdk/dist/index.js';
import {
  FontRegistry,
  isKinsokuNoStart,
  layoutText,
} from '../../packages/typography/dist/index.js';
import { loadMcpSdk, loadWsModule, parseJsonToolText } from '../p3/helpers.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

function makeHttpRequest(opts: {
  hostname: string;
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: opts.hostname,
        port: opts.port,
        method: opts.method,
        path: opts.path,
        headers: opts.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    if (opts.body !== undefined) {
      req.write(opts.body);
    }
    req.end();
  });
}

function makeShape(
  id: string,
  width: number,
  height: number,
  shapeKind: ShapeNode['shapeKind'] = 'RECTANGLE',
  extra: Partial<ShapeNode> = {}
): ShapeNode {
  return {
    ...createBaseNodeFields('SHAPE', {
      id,
      name: id,
      size: { width, height },
      ...extra,
    }),
    shapeKind,
  };
}

function makeTextNode(overrides: Partial<TextNode> = {}): TextNode {
  const rawText = overrides.rawText ?? '';
  return {
    ...createBaseNodeFields('TEXT', {
      size: overrides.size ?? { width: 200, height: 200 },
    }),
    rawText,
    runs: overrides.runs ?? [
      {
        start: 0,
        end: rawText.length,
        fontFamily: 'Inter',
        fontWeight: 400,
        fontStyle: 'normal',
        fontSize: 16,
        lineHeight: { unit: 'AUTO', value: 0 },
        letterSpacing: { unit: 'PIXELS', value: 0 },
      },
    ],
    boxMode: overrides.boxMode ?? 'POINT',
    writingMode: overrides.writingMode ?? 'HORIZONTAL_TB',
    verticalAlign: overrides.verticalAlign ?? 'TOP',
    textAlign: overrides.textAlign ?? 'LEFT',
    ...overrides,
  };
}

function allFiniteNetwork(net: VectorNetwork): boolean {
  return net.vertices.every((v) => Number.isFinite(v.x) && Number.isFinite(v.y)) &&
    net.segments.every(
      (s) =>
        (!s.tangentStart ||
          (Number.isFinite(s.tangentStart.x) && Number.isFinite(s.tangentStart.y))) &&
        (!s.tangentEnd ||
          (Number.isFinite(s.tangentEnd.x) && Number.isFinite(s.tangentEnd.y)))
    );
}

describe('Challenger Gate 2 — Empirical Adversarial Probes', () => {
  // =========================================================================
  // 1. SVG Sanitizer & Import Adversarial Probes
  // =========================================================================
  describe('1. SVG Sanitizer & Import Adversarial Probes', () => {
    it('rejects nested <g> depth > 64 without stack overflow', () => {
      const depth = DEFAULT_MAX_SVG_DEPTH + 10; // 74 > 64
      const openTags = '<g>'.repeat(depth);
      const closeTags = '</g>'.repeat(depth);
      const deepSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">${openTags}<rect width="10" height="10"/>${closeTags}</svg>`;

      expect(() => sanitizeSvg(deepSvg)).toThrowError(SvgSanitizeError);
      try {
        sanitizeSvg(deepSvg);
      } catch (err) {
        expect(err).toBeInstanceOf(SvgSanitizeError);
        expect((err as SvgSanitizeError).code).toBe('MAX_DEPTH_EXCEEDED');
      }
      expect(() => importSvgToNodes(deepSvg)).toThrowError(SvgSanitizeError);
    });

    it('rejects XML entity expansion / billion-laughs payloads', () => {
      const billionLaughs = `<?xml version="1.0"?>
        <!DOCTYPE lolz [
          <!ENTITY lol "lol">
          <!ENTITY lol1 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">
          <!ENTITY lol2 "&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;">
          <!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">
        ]>
        <svg xmlns="http://www.w3.org/2000/svg"><text>&lol3;</text></svg>`;

      expect(() => sanitizeSvg(billionLaughs)).toThrowError(SvgSanitizeError);
      try {
        sanitizeSvg(billionLaughs);
      } catch (err) {
        expect((err as SvgSanitizeError).code).toBe('INVALID_XML');
      }

      // Also probe parameter entity & XXE file inclusion
      const xxeSvg = `<!DOCTYPE svg [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]>
        <svg xmlns="http://www.w3.org/2000/svg"><text>&xxe;</text></svg>`;
      expect(() => sanitizeSvg(xxeSvg)).toThrowError(SvgSanitizeError);
    });

    it('strips xlink:href="javascript:...", obfuscated javascript:, external <image> & <use file:///>', () => {
      const maliciousSvg = `
        <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="200" height="200">
          <a xlink:href="javascript:alert(1)">
            <rect width="40" height="40" fill="#ff0000" />
          </a>
          <a href="&#106;&#97;vascript:alert(2)">
            <rect x="50" width="40" height="40" fill="#00ff00" />
          </a>
          <image href="https://evil.test/x.png" x="0" y="50" width="50" height="50" />
          <image xlink:href="http://evil.test/y.png" x="60" y="50" width="50" height="50" />
          <use href="file:///etc/passwd" />
          <use xlink:href="file:///C:/Windows/win.ini" />
          <rect x="10" y="120" width="30" height="30" fill="url(https://evil.test/evil.svg#g)" style="background:url(javascript:alert(3))" />
        </svg>
      `;

      const report = sanitizeSvg(maliciousSvg);
      expect(report.sanitizedSvg).not.toMatch(/javascript:/i);
      expect(report.sanitizedSvg).not.toContain('https://evil.test');
      expect(report.sanitizedSvg).not.toContain('http://evil.test');
      expect(report.sanitizedSvg).not.toContain('file:///');
      expect(report.stats.blockedUrls).toBeGreaterThanOrEqual(7);

      const imported = importSvgToNodes(maliciousSvg);
      expect(imported.warnings.length).toBeGreaterThan(0);
      const imageNodes = imported.nodes.filter((n) => n.type === 'IMAGE');
      expect(imageNodes.length).toBe(2);
      for (const img of imageNodes) {
        if (img.type === 'IMAGE') {
          expect(img.assetId).toMatch(/^missing-/);
          expect(img.pluginData?.['@vector/io']?.sourceHref).toBeUndefined();
        }
      }
    });

    it('handles malformed SVG path d strings without crashing or producing NaN coordinates', () => {
      const malformedDs = [
        '',
        '   ',
        'not a valid path d string at all',
        'M 0 0 L abc def',
        'M NaN Infinity L 10 20',
        'M 0 0 C 10',
        'Z Z Z',
        'A 0 0 0 0 0 10 10',
        'M 0 0 A 10 10 0 0 0 0 0',
        'M 0 0 Q 10',
        'M 1e309 1e309 L 10 10',
      ];

      for (const d of malformedDs) {
        const escapedD = d.replace(/"/g, '&quot;');
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><path d="${escapedD}" fill="#000"/></svg>`;
        const imported = importSvgToNodes(svg);
        expect(imported.rootFrame).toBeDefined();
        const pathNodes = imported.nodes.filter(
          (n): n is VectorPathNode => n.type === 'VECTOR_PATH'
        );
        expect(pathNodes.length).toBeLessThanOrEqual(1);
        if (pathNodes.length === 0) {
          if (d.trim().length > 0) {
            expect(imported.warnings.length).toBeGreaterThan(0);
          }
          continue;
        }
        const pn = pathNodes[0]!;
        expect(allFiniteNetwork(pn.network)).toBe(true);
        expect(pn.transform.every(Number.isFinite)).toBe(true);
        expect(Number.isFinite(pn.size.width)).toBe(true);
        expect(Number.isFinite(pn.size.height)).toBe(true);
      }
    });
  });

  // =========================================================================
  // 2. Geometry & Boolean Degeneracy Probes
  // =========================================================================
  describe('2. Geometry & Boolean Degeneracy Probes', () => {
    it('coincident identical polygons SUBTRACT yields empty without NaN/crash', async () => {
      const sqA = svgPathToVectorNetwork('M 0 0 L 100 0 L 100 100 L 0 100 Z');
      const sqB = svgPathToVectorNetwork('M 0 0 L 100 0 L 100 100 L 0 100 Z');

      const subRes = await booleanOperateNetworks([sqA, sqB], 'SUBTRACT');
      expect(subRes).toEqual([]);

      const exclRes = await booleanOperateNetworks([sqA, sqB], 'EXCLUDE');
      expect(exclRes).toEqual([]);

      const interRes = await booleanOperateNetworks([sqA, sqB], 'INTERSECT');
      expect(interRes).toHaveLength(1);
      expect(allFiniteNetwork(interRes[0]!)).toBe(true);
      expect(getVectorNetworkBounds(interRes[0]!)).toEqual({
        x: 0,
        y: 0,
        width: 100,
        height: 100,
      });
    });

    it('zero-radius and zero-size rects/ellipses do not produce NaN or crash booleans', async () => {
      const zeroSizeRect = shapeNodeToVectorNetwork(makeShape('zr', 0, 0, 'RECTANGLE'));
      const zeroSizeRounded = shapeNodeToVectorNetwork(
        makeShape('zrr', 0, 0, 'RECTANGLE', { cornerRadii: [12, 12, 12, 12] })
      );
      const zeroRadiusRect = shapeNodeToVectorNetwork(
        makeShape('zrad', 80, 40, 'RECTANGLE', { cornerRadii: [0, 0, 0, 0] })
      );
      const zeroEllipse = shapeNodeToVectorNetwork(makeShape('ze', 0, 0, 'ELLIPSE'));

      for (const net of [zeroSizeRect, zeroSizeRounded, zeroRadiusRect, zeroEllipse]) {
        expect(allFiniteNetwork(net)).toBe(true);
        const b = getVectorNetworkBounds(net);
        expect(Number.isFinite(b.x) && Number.isFinite(b.y)).toBe(true);
        expect(Number.isFinite(b.width) && Number.isFinite(b.height)).toBe(true);
      }

      const normalRect = shapeNodeToVectorNetwork(makeShape('nr', 50, 50, 'RECTANGLE'));
      expect(await booleanOperateNetworks([zeroSizeRect, zeroSizeRounded], 'UNION')).toEqual([]);
      expect(await booleanOperateNetworks([zeroSizeRect, normalRect], 'INTERSECT')).toEqual([]);
      expect(await booleanOperateNetworks([zeroSizeRect, normalRect], 'SUBTRACT')).toEqual([]);
      const unionWithZero = await booleanOperateNetworks([normalRect, zeroSizeRect], 'UNION');
      expect(unionWithZero).toHaveLength(1);
      expect(allFiniteNetwork(unionWithZero[0]!)).toBe(true);
    });

    it('handles self-intersecting bowtie polygons across all boolean ops', async () => {
      const bowtie = svgPathToVectorNetwork('M 0 0 L 100 100 L 100 0 L 0 100 Z');
      const box = svgPathToVectorNetwork('M 25 25 L 75 25 L 75 75 L 25 75 Z');

      for (const op of ['UNION', 'SUBTRACT', 'INTERSECT', 'EXCLUDE', 'DIVIDE'] as const) {
        const res = await booleanOperateNetworks([bowtie, box], op);
        expect(res.length).toBeGreaterThanOrEqual(1);
        for (const net of res) {
          expect(allFiniteNetwork(net)).toBe(true);
        }
      }
    });

    it('strips tiny 1e-8 segments cleanly and survives boolean/simplify/outline', async () => {
      const tinySegNet: VectorNetwork = {
        vertices: [
          { id: 'v0', x: 0, y: 0, handleMirroring: 'NONE' },
          { id: 'v1', x: 1e-8, y: 0, handleMirroring: 'NONE' },
          { id: 'v2', x: 100, y: 0, handleMirroring: 'NONE' },
          { id: 'v3', x: 100, y: 100 + 1e-8, handleMirroring: 'NONE' },
          { id: 'v4', x: 100, y: 100, handleMirroring: 'NONE' },
          { id: 'v5', x: 0, y: 100, handleMirroring: 'NONE' },
        ],
        segments: [
          { id: 's0', start: 'v0', end: 'v1' },
          { id: 's1', start: 'v1', end: 'v2' },
          { id: 's2', start: 'v2', end: 'v3' },
          { id: 's3', start: 'v3', end: 'v4' },
          { id: 's4', start: 'v4', end: 'v5' },
          { id: 's5', start: 'v5', end: 'v0' },
        ],
        regions: [{ fillRule: 'nonzero', loops: [['s0', 's1', 's2', 's3', 's4', 's5']] }],
      };

      const cleaned = cleanVectorNetwork(tinySegNet);
      expect(cleaned.segments).toHaveLength(4);
      expect(allFiniteNetwork(cleaned)).toBe(true);

      const simplified = simplifyVectorNetwork(tinySegNet, 0.01);
      expect(allFiniteNetwork(simplified)).toBe(true);

      const outlined = await outlineStrokeToVectorNetwork(tinySegNet, 4);
      expect(allFiniteNetwork(outlined)).toBe(true);

      // Pure 1e-8 micro-polygon collapses cleanly
      const microPoly: VectorNetwork = {
        vertices: [
          { id: 'm0', x: 0, y: 0, handleMirroring: 'NONE' },
          { id: 'm1', x: 1e-8, y: 0, handleMirroring: 'NONE' },
          { id: 'm2', x: 0, y: 1e-8, handleMirroring: 'NONE' },
        ],
        segments: [
          { id: 'ms0', start: 'm0', end: 'm1' },
          { id: 'ms1', start: 'm1', end: 'm2' },
          { id: 'ms2', start: 'm2', end: 'm0' },
        ],
        regions: [{ fillRule: 'nonzero', loops: [['ms0', 'ms1', 'ms2']] }],
      };
      expect(await booleanOperateNetworks([microPoly], 'UNION')).toEqual([]);
    });

    it('DIVIDE on disjoint vs tangent circles produces exactly 2 non-NaN pieces without spurious fragments', async () => {
      const circleUnit = shapeNodeToVectorNetwork(makeShape('c', 100, 100, 'ELLIPSE'));

      // Disjoint circles: [0..100] and [150..250]
      const c1 = transformVectorNetwork(circleUnit, translateMatrix(0, 0));
      const c2Disjoint = transformVectorNetwork(circleUnit, translateMatrix(150, 0));
      const divDisjoint = await booleanOperateNetworks([c1, c2Disjoint], 'DIVIDE');
      expect(divDisjoint).toHaveLength(2);
      for (const piece of divDisjoint) {
        expect(allFiniteNetwork(piece)).toBe(true);
      }

      // Tangent circles kissing at (100, 50): [0..100] and [100..200]
      const c2Tangent = transformVectorNetwork(circleUnit, translateMatrix(100, 0));
      const divTangent = await booleanOperateNetworks([c1, c2Tangent], 'DIVIDE');
      expect(divTangent).toHaveLength(2);
      for (const piece of divTangent) {
        expect(allFiniteNetwork(piece)).toBe(true);
        const b = getVectorNetworkBounds(piece);
        expect(b.width).toBeCloseTo(100, 1);
        expect(b.height).toBeCloseTo(100, 1);
      }
    });
  });

  // =========================================================================
  // 3. QuickJS `use_design` & Plugin Sandbox Escape Probes
  // =========================================================================
  describe('3. QuickJS use_design & Plugin Sandbox Escape Probes', () => {
    it('blocks sandbox escapes, stack overflow, 200MB ArrayBuffer OOM, and callback throws with 100% rollback in use_design', async () => {
      const backend = new LocalDocumentBackend();
      const baseVersion = backend.getDocumentState().version;
      const baseNodes = Object.keys(backend.getDocumentState().nodes).length;

      // A. Host object escape attempts
      const escapeRes = await executeUseDesign(backend, {
        code: `
          const p1 = typeof globalThis.process;
          const p2 = typeof (Function("return this")()).process;
          const p3 = typeof eval("typeof process === 'undefined' ? undefined : process");
          const p4 = typeof globalThis.require;
          const p5 = typeof globalThis.Buffer;
          ({ p1, p2, p3, p4, p5 });
        `,
      });
      expect(escapeRes.ok).toBe(true);
      if (escapeRes.ok) {
        expect(escapeRes.result).toEqual({
          p1: 'undefined',
          p2: 'undefined',
          p3: 'undefined',
          p4: 'undefined',
          p5: 'undefined',
        });
      }

      // B. Deep recursion stack overflow after partial vec.createShape
      const stackRes = await executeUseDesign(backend, {
        code: `
          vec.createShape({ name: 'ShouldRollbackStack', width: 50, height: 50 });
          function dive(n) { return dive(n + 1) + 1; }
          dive(0);
        `,
      });
      expect(stackRes.ok).toBe(false);
      if (!stackRes.ok) {
        expect(stackRes.rolledBack).toBe(true);
      }
      expect(backend.getDocumentState().version).toBe(baseVersion);
      expect(Object.keys(backend.getDocumentState().nodes).length).toBe(baseNodes);

      // C. 200 MB ArrayBuffer allocation OOM (cap at 64 MB) after partial mutation
      const oomRes = await executeUseDesign(backend, {
        memoryLimitBytes: 64 * 1024 * 1024,
        code: `
          vec.createShape({ name: 'ShouldRollbackOOM', width: 50, height: 50 });
          const ab = new ArrayBuffer(200 * 1024 * 1024);
          ab.byteLength;
        `,
      });
      expect(oomRes.ok).toBe(false);
      if (!oomRes.ok) {
        expect(oomRes.rolledBack).toBe(true);
      }
      expect(backend.getDocumentState().version).toBe(baseVersion);
      expect(Object.keys(backend.getDocumentState().nodes).length).toBe(baseNodes);

      // D. Throwing inside / around vec.* calls -> 100% rollback
      const throwRes = await executeUseDesign(backend, {
        code: `
          const id = vec.createShape({ name: 'ShouldRollbackThrow', width: 30, height: 30 });
          vec.updateNode('non_existent_node_id', { name: 'boom' });
        `,
      });
      expect(throwRes.ok).toBe(false);
      if (!throwRes.ok) {
        expect(throwRes.rolledBack).toBe(true);
        expect(throwRes.error.message).toMatch(/not found/i);
      }
      expect(backend.getDocumentState().version).toBe(baseVersion);
      expect(Object.keys(backend.getDocumentState().nodes).length).toBe(baseNodes);
    });

    it('enforces zero activeRuntimes leaks and 100% rollback on PluginSandboxHost under escape, stack overflow, 200MB OOM, and UI callback throw', async () => {
      const doc = createEmptyDocument('Plugin Escape Probe');
      const store = new DocumentStore(doc);
      const manifest: PluginManifest = {
        id: 'challenger-probe-plugin',
        name: 'Challenger Probe',
        version: '1.0.0',
        apiVersion: '1.0',
        entry: 'dist/index.js',
        permissions: ['doc:read', 'doc:write', 'ui:panel'],
      };

      const host = new PluginSandboxHost({
        manifest,
        store,
        memoryLimitBytes: 32 * 1024 * 1024,
        timeoutMs: 1000,
      });

      const baseVersion = store.getVersion();
      const baseCount = Object.keys(store.getState().nodes).length;

      // 1. Escape probe
      const esc = await host.execute(`
        ({
          proc: typeof globalThis.process,
          fnThisProc: typeof (Function("return this")()).process,
          evalProc: eval("typeof process")
        })
      `);
      expect(esc.ok).toBe(true);
      expect(esc.result).toEqual({
        proc: 'undefined',
        fnThisProc: 'undefined',
        evalProc: 'undefined',
      });
      expect(host.getStats().activeRuntimes).toBe(0);

      // 2. Stack overflow
      const stack = await host.execute(`
        vector.createShape({ name: 'LeakStack', width: 20, height: 20 });
        function f() { return f(); }
        f();
      `);
      expect(stack.ok).toBe(false);
      expect(stack.rolledBack).toBe(true);
      expect(host.getStats().activeRuntimes).toBe(0);
      expect(store.getVersion()).toBe(baseVersion);

      // 3. 200MB OOM
      const oom = await host.execute(`
        vector.createShape({ name: 'LeakOOM', width: 20, height: 20 });
        new ArrayBuffer(200 * 1024 * 1024);
      `);
      expect(oom.ok).toBe(false);
      expect(oom.rolledBack).toBe(true);
      expect(host.getStats().activeRuntimes).toBe(0);
      expect(store.getVersion()).toBe(baseVersion);

      // 4. Throw inside vector.ui.onUiMessage callback
      const uiThrow = await host.execute(
        `
          vector.createShape({ name: 'LeakUiCb', width: 20, height: 20 });
          vector.ui.onUiMessage(function () {
            throw new Error('Callback exploded');
          });
        `,
        {
          uiMessage: {
            channel: 'plugin-ui',
            pluginId: manifest.id,
            type: 'probe',
            timestamp: Date.now(),
          },
        }
      );
      expect(uiThrow.ok).toBe(false);
      expect(uiThrow.rolledBack).toBe(true);
      expect(uiThrow.error?.message).toContain('Callback exploded');
      expect(host.getStats().activeRuntimes).toBe(0);
      expect(store.getVersion()).toBe(baseVersion);
      expect(Object.keys(store.getState().nodes).length).toBe(baseCount);
    });
  });

  // =========================================================================
  // 4. MCP HTTP Security & Concurrency Probes
  // =========================================================================
  describe('4. MCP HTTP Security & Concurrency Probes', () => {
    it('rejects Host: evil.com, missing/wrong Bearer token, and .. path traversal in export_nodes/save_project', async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-chal-sec-'));
      tempDirs.push(tmpDir);
      const allowedDir = path.join(tmpDir, 'allowed');
      await fs.mkdir(allowedDir, { recursive: true });
      const runtimeFile = path.join(tmpDir, 'runtime.json');

      const daemon = new VectorDaemonServer({
        host: '127.0.0.1',
        port: 0,
        requireAuth: true,
        token: 'super-secret-challenger-token',
        runtimeFilePath: runtimeFile,
        allowedOutputDirs: [allowedDir],
      });

      const { Client, StreamableHTTPClientTransport } = await loadMcpSdk();
      let client: InstanceType<typeof Client> | null = null;
      let transport: InstanceType<typeof StreamableHTTPClientTransport> | null = null;

      try {
        const info = await daemon.start();
        const port = daemon.getPort();

        // A. Invalid Host header -> 403
        const evilHostHealth = await makeHttpRequest({
          hostname: '127.0.0.1',
          port,
          method: 'GET',
          path: '/health',
          headers: {
            Host: 'evil.com',
            Authorization: 'Bearer super-secret-challenger-token',
          },
        });
        expect(evilHostHealth.statusCode).toBe(403);

        const evilHostMcp = await makeHttpRequest({
          hostname: '127.0.0.1',
          port,
          method: 'POST',
          path: '/mcp',
          headers: {
            Host: 'evil.com:8080',
            'Content-Type': 'application/json',
            Authorization: 'Bearer super-secret-challenger-token',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
        });
        expect(evilHostMcp.statusCode).toBe(403);

        // WS upgrade with Host: evil.com -> rejected
        const WebSocketCtor = await loadWsModule();
        const wsRejected = await new Promise<boolean>((resolve) => {
          const ws = new WebSocketCtor(info.wsUrl, {
            headers: { Host: 'evil.com' },
          });
          ws.on('error', () => resolve(true));
          ws.on('open', () => {
            ws.close();
            resolve(false);
          });
        });
        expect(wsRejected).toBe(true);

        // B. Missing & wrong Bearer token -> 401
        const missingAuth = await makeHttpRequest({
          hostname: '127.0.0.1',
          port,
          method: 'POST',
          path: '/mcp',
          headers: {
            Host: `127.0.0.1:${port}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
        });
        expect(missingAuth.statusCode).toBe(401);

        const wrongAuth = await makeHttpRequest({
          hostname: '127.0.0.1',
          port,
          method: 'POST',
          path: '/mcp',
          headers: {
            Host: `127.0.0.1:${port}`,
            'Content-Type': 'application/json',
            Authorization: 'Bearer wrong-token',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
        });
        expect(wrongAuth.statusCode).toBe(401);

        const internalNoAuth = await makeHttpRequest({
          hostname: '127.0.0.1',
          port,
          method: 'GET',
          path: '/internal/snapshot',
          headers: { Host: `127.0.0.1:${port}` },
        });
        expect(internalNoAuth.statusCode).toBe(401);

        // C. Connect with valid Bearer token, test .. path traversal in export_nodes & save_project
        transport = new StreamableHTTPClientTransport(new URL(info.httpUrl), {
          requestInit: {
            headers: {
              Authorization: 'Bearer super-secret-challenger-token',
            },
          },
        });
        client = new Client({ name: 'challenger-sec-client', version: '1.0.0' });
        await client.connect(transport);

        const traversalSvg = path.join(allowedDir, '..', 'escaped.svg');
        const exportTraversal = (await client.callTool({
          name: 'export_nodes',
          arguments: {
            outputPath: traversalSvg,
            format: 'SVG',
          },
        })) as any;
        expect(exportTraversal.isError).toBe(true);
        expect(exportTraversal.content[0].text).toMatch(/Security violation|outside allowed/i);

        const traversalProj = path.join(allowedDir, '..', '..', 'escaped.gfxproj');
        const saveTraversal = (await client.callTool({
          name: 'save_project',
          arguments: {
            outputPath: traversalProj,
          },
        })) as any;
        expect(saveTraversal.isError).toBe(true);
        expect(saveTraversal.content[0].text).toMatch(/Security violation|outside allowed/i);

        // Also test Windows system path & UNC path
        const uncExport = (await client.callTool({
          name: 'export_nodes',
          arguments: {
            outputPath: '\\\\127.0.0.1\\c$\\evil.svg',
            format: 'SVG',
          },
        })) as any;
        expect(uncExport.isError).toBe(true);
      } finally {
        if (transport) await transport.close().catch(() => {});
        if (client) await client.close().catch(() => {});
        await daemon.stop();
      }
    });

    it('enforces NODE_LEVEL conflict rejection on same node and clean merge on disjoint nodes', async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-chal-conc-'));
      tempDirs.push(tmpDir);
      const daemon = new VectorDaemonServer({
        host: '127.0.0.1',
        port: 0,
        runtimeFilePath: path.join(tmpDir, 'runtime.json'),
        allowedOutputDirs: [tmpDir],
      });

      const { Client, StreamableHTTPClientTransport } = await loadMcpSdk();
      let clientA: InstanceType<typeof Client> | null = null;
      let clientB: InstanceType<typeof Client> | null = null;
      let transportA: InstanceType<typeof StreamableHTTPClientTransport> | null = null;
      let transportB: InstanceType<typeof StreamableHTTPClientTransport> | null = null;

      try {
        const info = await daemon.start();
        transportA = new StreamableHTTPClientTransport(new URL(info.httpUrl));
        transportB = new StreamableHTTPClientTransport(new URL(info.httpUrl));
        clientA = new Client({ name: 'agent-a', version: '1.0.0' });
        clientB = new Client({ name: 'agent-b', version: '1.0.0' });
        await Promise.all([clientA.connect(transportA), clientB.connect(transportB)]);

        const s1 = parseJsonToolText(
          (await clientA.callTool({
            name: 'create_shape',
            arguments: { shapeKind: 'RECTANGLE', name: 'NodeA', width: 50, height: 50 },
          })) as any
        );
        const s2 = parseJsonToolText(
          (await clientB.callTool({
            name: 'create_shape',
            arguments: { shapeKind: 'ELLIPSE', name: 'NodeB', width: 50, height: 50 },
          })) as any
        );

        const baseVer = parseJsonToolText(
          (await clientA.callTool({ name: 'get_document_version', arguments: {} })) as any
        ).version as number;

        // Disjoint concurrent updates at identical baseVersion -> BOTH succeed under NODE_LEVEL
        const [disjointA, disjointB] = await Promise.all([
          clientA.callTool({
            name: 'update_nodes',
            arguments: {
              updates: [{ nodeId: s1.nodeId, patch: { name: 'NodeA_Updated' } }],
              baseVersion: baseVer,
              conflictPolicy: 'NODE_LEVEL',
            },
          }) as Promise<any>,
          clientB.callTool({
            name: 'update_nodes',
            arguments: {
              updates: [{ nodeId: s2.nodeId, patch: { name: 'NodeB_Updated' } }],
              baseVersion: baseVer,
              conflictPolicy: 'NODE_LEVEL',
            },
          }) as Promise<any>,
        ]);

        expect(disjointA.isError).not.toBe(true);
        expect(disjointB.isError).not.toBe(true);

        const conflictBaseVer = parseJsonToolText(
          (await clientA.callTool({ name: 'get_document_version', arguments: {} })) as any
        ).version as number;

        // Sequential/concurrent conflicting update on the SAME nodeId at same baseVersion -> second must fail
        const win = (await clientA.callTool({
          name: 'update_nodes',
          arguments: {
            updates: [{ nodeId: s1.nodeId, patch: { name: 'NodeA_Winner' } }],
            baseVersion: conflictBaseVer,
            conflictPolicy: 'NODE_LEVEL',
          },
        })) as any;
        expect(win.isError).not.toBe(true);

        const lose = (await clientB.callTool({
          name: 'update_nodes',
          arguments: {
            updates: [{ nodeId: s1.nodeId, patch: { name: 'NodeA_StaleLoser' } }],
            baseVersion: conflictBaseVer,
            conflictPolicy: 'NODE_LEVEL',
          },
        })) as any;
        expect(lose.isError).toBe(true);
        const loseJson = parseJsonToolText(lose);
        expect(loseJson.details.code).toBe('VERSION_CONFLICT');
        expect(loseJson.details.conflictingNodeIds).toContain(s1.nodeId);
        expect(daemon.getDocumentState().nodes[s1.nodeId]!.name).toBe('NodeA_Winner');
      } finally {
        if (transportA) await transportA.close().catch(() => {});
        if (transportB) await transportB.close().catch(() => {});
        if (clientA) await clientA.close().catch(() => {});
        if (clientB) await clientB.close().catch(() => {});
        await daemon.stop();
      }
    });
  });

  // =========================================================================
  // 5. Typography CJK/Kinsoku & Print Edge Cases
  // =========================================================================
  describe('5. Typography CJK/Kinsoku & Print Edge Cases', () => {
    it('handles empty text in HORIZONTAL_TB and VERTICAL_RL across all boxModes without NaN', () => {
      const reg = new FontRegistry();
      for (const writingMode of ['HORIZONTAL_TB', 'VERTICAL_RL'] as const) {
        for (const boxMode of ['POINT', 'AREA_AUTO_HEIGHT', 'AREA_FIXED'] as const) {
          const res = layoutText(
            makeTextNode({ rawText: '', writingMode, boxMode, size: { width: 120, height: 80 } }),
            reg
          );
          expect(res.lines).toEqual([]);
          expect(res.glyphs).toEqual([]);
          expect(Number.isFinite(res.bounds.width)).toBe(true);
          expect(Number.isFinite(res.bounds.height)).toBe(true);
        }
      }
    });

    it('lays out surrogate-pair emoji + CJK + Latin in VERTICAL_RL cleanly without splitting surrogate pairs', () => {
      const reg = new FontRegistry();
      const mixed = '日本語😀ABCテスト🚀';
      const res = layoutText(
        makeTextNode({
          rawText: mixed,
          writingMode: 'VERTICAL_RL',
          boxMode: 'AREA_AUTO_HEIGHT',
          size: { width: 200, height: 140 },
        }),
        reg
      );

      expect(res.glyphs.length).toBeGreaterThan(0);
      const reconstructed = res.glyphs.map((g) => g.unicode).join('');
      expect(reconstructed).toContain('😀');
      expect(reconstructed).toContain('🚀');
      expect(reconstructed).toContain('日');
      expect(reconstructed).toContain('ABC');

      for (const g of res.glyphs) {
        expect(Number.isFinite(g.x)).toBe(true);
        expect(Number.isFinite(g.y)).toBe(true);
        expect(Number.isFinite(g.rotationRad)).toBe(true);
      }
    });

    it('handles kinsoku punctuation chains (。。。。) without infinite loop or line-start orphan when avoidable', () => {
      const reg = new FontRegistry();
      // Case A: CJK + trailing kinsoku chain
      const textA = '東京。。。。大阪';
      const resA = layoutText(
        makeTextNode({
          rawText: textA,
          boxMode: 'AREA_AUTO_HEIGHT',
          size: { width: 64, height: 200 },
          runs: [
            {
              start: 0,
              end: textA.length,
              fontFamily: 'Inter',
              fontWeight: 400,
              fontStyle: 'normal',
              fontSize: 16,
              lineHeight: { unit: 'AUTO', value: 0 },
              letterSpacing: { unit: 'PIXELS', value: 0 },
            },
          ],
        }),
        reg
      );
      expect(resA.lines.length).toBeGreaterThanOrEqual(2);
      expect(resA.glyphs.map((g) => g.unicode).join('')).toBe(textA);

      // Case B: Pure chain of 8 kinsoku characters at narrow width must terminate cleanly
      const pureChain = '。。。。。。。。';
      const resChain = layoutText(
        makeTextNode({
          rawText: pureChain,
          boxMode: 'AREA_AUTO_HEIGHT',
          size: { width: 40, height: 200 },
        }),
        reg
      );
      expect(resChain.lines.length).toBeGreaterThanOrEqual(1);
      expect(resChain.glyphs).toHaveLength(pureChain.length);
      for (const g of resChain.glyphs) {
        expect(Number.isFinite(g.x) && Number.isFinite(g.y)).toBe(true);
        expect(isKinsokuNoStart('。')).toBe(true);
      }
    });

    it('clamps zero, negative, and NaN fontSize safely without producing NaN/negative metrics or collapsed lineHeight', () => {
      const reg = new FontRegistry();
      for (const badSize of [0, -12, -0.5, Number.NaN]) {
        const res = layoutText(
          makeTextNode({
            rawText: 'Test中文',
            runs: [
              {
                start: 0,
                end: 6,
                fontFamily: 'Inter',
                fontWeight: 400,
                fontStyle: 'normal',
                fontSize: badSize,
                lineHeight: { unit: 'AUTO', value: 0 },
                letterSpacing: { unit: 'PERCENT', value: 10 },
              },
            ],
          }),
          reg
        );
        expect(res.glyphs.length).toBeGreaterThan(0);
        expect(Number.isFinite(res.bounds.width)).toBe(true);
        expect(Number.isFinite(res.bounds.height)).toBe(true);
        expect(res.bounds.width).toBeGreaterThan(0);
        expect(res.bounds.height).toBeGreaterThanOrEqual(res.glyphs[0]!.fontSize);
        for (const g of res.glyphs) {
          expect(g.fontSize).toBeGreaterThan(0);
          expect(g.advanceWidth).toBeGreaterThanOrEqual(0);
          expect(Number.isFinite(g.x) && Number.isFinite(g.y)).toBe(true);
          expect(g.x).toBeGreaterThanOrEqual(0);
        }
      }
    });

    it('handles truncated and corrupted ICC profile bytes and truncated softProofRgba buffers safely', () => {
      // Truncated / empty ICC bytes -> null, no throw
      expect(parseIccProfileHeaderAndMatrix(new Uint8Array(0))).toBeNull();
      expect(parseIccProfileHeaderAndMatrix(new Uint8Array(131))).toBeNull();

      // Wrong magic at offset 36
      const badMagic = new Uint8Array(256);
      expect(parseIccProfileHeaderAndMatrix(badMagic)).toBeNull();

      // Corrupted ICC with valid 'acsp' magic, huge tagCount = 0xffffffff, out-of-bounds tag offsets
      const corruptIcc = new Uint8Array(180);
      const view = new DataView(corruptIcc.buffer);
      view.setUint32(0, 9999999, false);
      corruptIcc[36] = 'a'.charCodeAt(0);
      corruptIcc[37] = 'c'.charCodeAt(0);
      corruptIcc[38] = 's'.charCodeAt(0);
      corruptIcc[39] = 'p'.charCodeAt(0);
      view.setUint32(128, 0xffffffff, false); // absurd tagCount
      // Tag 0: desc with bogus huge offset & size
      corruptIcc[132] = 'd'.charCodeAt(0);
      corruptIcc[133] = 'e'.charCodeAt(0);
      corruptIcc[134] = 's'.charCodeAt(0);
      corruptIcc[135] = 'c'.charCodeAt(0);
      view.setUint32(136, 0x7fffffff, false);
      view.setUint32(140, 0x7fffffff, false);

      const parsedCorrupt = parseIccProfileHeaderAndMatrix(corruptIcc);
      expect(parsedCorrupt).not.toBeNull();
      expect(parsedCorrupt?.description).toBeUndefined();
      expect(parsedCorrupt?.rgbToXyzMatrix).toBeUndefined();

      // Truncated / zero / negative dimension softProofRgba
      const shortBuf = new Uint8ClampedArray([255, 0, 0, 255, 0, 255]); // 1.5 pixels for 4x4 image
      const proofShort = softProofRgba(shortBuf, 4, 4);
      expect(proofShort).toBeInstanceOf(Uint8ClampedArray);
      expect(proofShort.length).toBe(4 * 4 * 4);

      const proofZeroDim = softProofRgba(new Uint8ClampedArray(0), 0, -3);
      expect(proofZeroDim.length).toBe(4);

      const proofNaNDim = softProofRgba(new Uint8ClampedArray(4), Number.NaN, Number.POSITIVE_INFINITY);
      expect(proofNaNDim.length).toBe(4);
    });
  });
});
