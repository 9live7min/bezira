import * as fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { VectorDaemonServer } from '../../packages/mcp-server/dist/index.js';
import {
  MONOREPO_ROOT,
  loadMcpSdkClient,
  loadViteModule,
  parseJsonToolText,
  resolveElectronExecutable,
} from './helpers.js';

const SCREENSHOT_DIR =
  process.env.VECTOR_E2E_SCREENSHOT_DIR ?? path.join(os.tmpdir(), 'vector-e2e-screenshots');
const WEB_SCREENSHOT_PATH = path.join(SCREENSHOT_DIR, 'p0_web_screenshot.png');
const DESKTOP_SCREENSHOT_PATH = path.join(
  SCREENSHOT_DIR,
  'p0_desktop_screenshot.png'
);

test.describe('Milestone P0 — Web & Desktop E2E Live Collaboration', () => {
  test('Web UI connects to live daemon, supports human drawing + math inspector + undo/redo, syncs external MCP use_design, and captures live screenshot', async ({
    page,
  }) => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-p0-web-'));
    const runtimeFile = path.join(tmpDir, 'runtime.json');
    const daemon = new VectorDaemonServer({
      host: '127.0.0.1',
      port: 0,
      runtimeFilePath: runtimeFile,
      writeDiscoveryFile: false,
      allowedOutputDirs: [tmpDir],
      guiScreenshotTimeoutMs: 3000,
    });

    const { Client, StreamableHTTPClientTransport } = await loadMcpSdkClient();
    const vite = await loadViteModule();

    let previewServer: Awaited<ReturnType<typeof vite.preview>> | null = null;
    let mcpClient: InstanceType<typeof Client> | null = null;
    let transport: InstanceType<typeof StreamableHTTPClientTransport> | null = null;

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });

    try {
      const info = await daemon.start();
      previewServer = await vite.preview({
        root: path.join(MONOREPO_ROOT, 'apps', 'web'),
        configFile: path.join(MONOREPO_ROOT, 'apps', 'web', 'vite.config.ts'),
        preview: {
          host: '127.0.0.1',
          port: 0,
        },
      });

      const resolvedUrls = previewServer.resolvedUrls;
      const baseUrl =
        resolvedUrls?.local[0] ?? resolvedUrls?.network[0] ?? 'http://127.0.0.1:4173/';
      const targetUrl = `${baseUrl}?ws=${encodeURIComponent(info.wsUrl)}&token=${encodeURIComponent(info.token)}&docId=${encodeURIComponent(info.activeDocId)}`;

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(targetUrl, { waitUntil: 'networkidle' });

      await expect(page.getByTestId('infinite-canvas')).toBeVisible();
      await expect(page.getByTestId('left-dock')).toBeVisible();
      await expect(page.getByTestId('right-dock')).toBeVisible();

      // Verify daemon WS connection badge transitions to connected
      await expect(page.getByTestId('badge-daemon-status')).toContainText(
        /MCP Live|MCP 实时同步/,
        { timeout: 10_000 }
      );

      // Human selects Rectangle tool and draws on canvas
      await page.getByTestId('tool-rectangle').click();
      const canvas = page.getByTestId('infinite-canvas');
      const box = await canvas.boundingBox();
      expect(box).not.toBeNull();

      await page.mouse.move(box!.x + 140, box!.y + 120);
      await page.mouse.down();
      await page.mouse.move(box!.x + 280, box!.y + 220, { steps: 6 });
      await page.mouse.up();

      // Verify Layer Tree shows the newly drawn element
      const layerRows = page.locator('[data-testid^="layer-row-"]');
      await expect(layerRows).toHaveCount(1);
      await expect(layerRows.first()).toContainText('Rectangle');

      // Use inspector math expression `100+24*2` -> 148
      const widthInput = page.locator('input[aria-label="Width"]');
      await expect(widthInput).toBeVisible();
      await widthInput.click();
      await widthInput.fill('100+24*2');
      await widthInput.press('Enter');
      await expect(widthInput).toHaveValue('148');

      // Test Undo & Redo via UI buttons
      await page.getByTestId('btn-undo').click();
      await expect(widthInput).not.toHaveValue('148');

      await page.getByTestId('btn-redo').click();
      await expect(widthInput).toHaveValue('148');

      // External MCP Client connects to the SAME daemon and invokes use_design
      transport = new StreamableHTTPClientTransport(new URL(info.httpUrl));
      mcpClient = new Client({ name: 'p0-e2e-mcp-client', version: '1.0.0' });
      await mcpClient.connect(transport);

      const designRes = parseJsonToolText(
        (await mcpClient.callTool({
          name: 'use_design',
          arguments: {
            label: 'MCP Poster Injection',
            code: `
              const poster = vec.createFrame({
                name: 'MCP Poster Frame',
                x: 340,
                y: 40,
                width: 420,
                height: 540,
                isArtboard: true,
                fill: '#1e1b4b'
              });
              vec.createShape({
                parentId: poster,
                shapeKind: 'ELLIPSE',
                name: 'MCP Sun',
                x: 130,
                y: 60,
                width: 160,
                height: 160,
                fill: '#f59e0b'
              });
              vec.createText({
                parentId: poster,
                name: 'MCP Poster Title',
                text: 'AI + HUMAN LIVE',
                x: 48,
                y: 280,
                fontSize: 32,
                color: '#f8fafc'
              });
              ({ poster });
            `,
          },
        })) as any
      );
      expect(designRes.ok).toBe(true);

      // Verify Web UI Layer Tree receives the external MCP changes in real time
      await expect(page.getByTestId('left-dock')).toContainText(
        'MCP Poster Frame',
        { timeout: 10_000 }
      );
      await expect(page.getByTestId('left-dock')).toContainText(
        'MCP Poster Title',
        { timeout: 10_000 }
      );

      // Call capture_screenshot via MCP while browser is connected
      const shotRes = (await mcpClient.callTool({
        name: 'capture_screenshot',
        arguments: {
          target: 'VIEWPORT',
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

      // Save full-page Web UI screenshot
      await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({ path: WEB_SCREENSHOT_PATH, fullPage: true });

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      if (transport) {
        await transport.close().catch(() => {});
      }
      if (mcpClient) {
        await mcpClient.close().catch(() => {});
      }
      if (previewServer) {
        await previewServer.close();
      }
      await daemon.stop();
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  test('Electron desktop app launches cleanly and renders main window', async () => {
    const electronExe = resolveElectronExecutable();
    expect(existsSync(electronExe)).toBe(true);

    const desktopMainJs = path.join(MONOREPO_ROOT, 'apps', 'desktop', 'dist', 'main.js');
    expect(existsSync(desktopMainJs)).toBe(true);

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-p0-electron-'));
    const runtimeFile = path.join(tmpDir, 'runtime.json');

    const electronApp = await electron.launch({
      executablePath: electronExe,
      args: [desktopMainJs],
      env: {
        ...process.env,
        VECTOR_RUNTIME_FILE: runtimeFile,
      },
    });

    try {
      const win = await electronApp.firstWindow();
      const pageErrors: string[] = [];
      win.on('pageerror', (err) => pageErrors.push(err.message));

      await win.waitForLoadState('domcontentloaded');
      await expect(win.getByTestId('infinite-canvas')).toBeVisible({
        timeout: 15_000,
      });
      await expect(win.getByTestId('left-dock')).toBeVisible();
      await expect(win.getByTestId('right-dock')).toBeVisible();

      // Verify Electron window connected to its embedded daemon via preload IPC
      await expect(win.getByTestId('badge-daemon-status')).toContainText(
        /MCP Live|MCP 实时同步/,
        { timeout: 10_000 }
      );

      await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
      await win.screenshot({ path: DESKTOP_SCREENSHOT_PATH });
      expect(pageErrors).toEqual([]);
    } finally {
      await electronApp.close();
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });
});
