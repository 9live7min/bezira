import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { expect, test } from '@playwright/test';
import { VectorDaemonServer } from '../../packages/mcp-server/dist/index.js';
import {
  MONOREPO_ROOT,
  loadMcpSdkClient,
  loadViteModule,
  parseJsonToolText,
} from '../p0/helpers.js';

const SCREENSHOT_DIR =
  process.env.VECTOR_E2E_SCREENSHOT_DIR ?? path.join(os.tmpdir(), 'vector-e2e-screenshots');
const P1_WEB_SCREENSHOT_PATH = path.join(SCREENSHOT_DIR, 'p1_web_screenshot.png');

test.describe('Milestone P1 — Web UI Pro Vector, Auto Layout, Design System & Shortcuts E2E', () => {
  test('executes Boolean UNION, HORIZONTAL Auto Layout, Component & Variable Light/Dark mode, Shortcuts modal, and captures screenshot with zero errors', async ({
    page,
  }) => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-p1-web-'));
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
      await expect(page.getByTestId('badge-daemon-status')).toContainText(
        /MCP Live|MCP 实时同步/,
        { timeout: 10_000 }
      );

      const canvas = page.getByTestId('infinite-canvas');
      const box = await canvas.boundingBox();
      expect(box).not.toBeNull();

      // 1. Draw 2 overlapping shapes (Rectangle + Ellipse) and trigger Boolean UNION from UI
      await page.getByTestId('tool-rectangle').click();
      await page.mouse.move(box!.x + 120, box!.y + 120);
      await page.mouse.down();
      await page.mouse.move(box!.x + 230, box!.y + 220, { steps: 5 });
      await page.mouse.up();

      await page.getByTestId('tool-ellipse').click();
      await page.mouse.move(box!.x + 175, box!.y + 150);
      await page.mouse.down();
      await page.mouse.move(box!.x + 285, box!.y + 250, { steps: 5 });
      await page.mouse.up();

      const layerRows = page.locator('[data-testid^="layer-row-"]');
      await expect(layerRows).toHaveCount(2);

      // Multi-select both shapes via Shift+click in Layer Tree
      await layerRows.nth(0).click();
      await layerRows.nth(1).click({ modifiers: ['Shift'] });

      const vectorPanel = page.getByTestId('vector-edit-panel');
      await expect(vectorPanel).toBeVisible();
      await vectorPanel.getByRole('button', { name: /Union|并集/ }).click();

      // Verify BOOLEAN_OP node created with Flatten button visible
      await expect(page.getByTestId('left-dock')).toContainText(/Union|BOOLEAN/i);
      await expect(
        vectorPanel.getByRole('button', { name: /Flatten|扁平化/ })
      ).toBeVisible();

      // 2. Create Frame -> enable Auto Layout (HORIZONTAL) -> add 2 children -> verify layout updates positions
      await page.getByTestId('tool-frame').click();
      await page.mouse.move(box!.x + 420, box!.y + 100);
      await page.mouse.down();
      await page.mouse.move(box!.x + 760, box!.y + 260, { steps: 5 });
      await page.mouse.up();

      const alPanel = page.getByTestId('auto-layout-panel');
      await expect(alPanel).toBeVisible();
      await page.getByTestId('btn-enable-autolayout').click();
      await expect(
        alPanel.getByRole('button', { name: /Horizontal|水平/ })
      ).toHaveClass(/is-active/);

      // Connect MCP client to query the Frame ID and add 2 child shapes into it
      transport = new StreamableHTTPClientTransport(new URL(info.httpUrl));
      mcpClient = new Client({ name: 'p1-e2e-mcp-client', version: '1.0.0' });
      await mcpClient.connect(transport);

      const frameQuery = parseJsonToolText(
        (await mcpClient.callTool({
          name: 'query_nodes',
          arguments: { type: 'FRAME' },
        })) as any
      );
      expect(frameQuery.items.length).toBeGreaterThanOrEqual(1);
      const frameId = frameQuery.items[0].id as string;

      const c1 = parseJsonToolText(
        (await mcpClient.callTool({
          name: 'create_shape',
          arguments: {
            parentId: frameId,
            shapeKind: 'RECTANGLE',
            name: 'AL_Child_1',
            x: 0,
            y: 0,
            width: 80,
            height: 60,
            fill: '#38bdf8',
          },
        })) as any
      );
      const c2 = parseJsonToolText(
        (await mcpClient.callTool({
          name: 'create_shape',
          arguments: {
            parentId: frameId,
            shapeKind: 'RECTANGLE',
            name: 'AL_Child_2',
            x: 0,
            y: 0,
            width: 90,
            height: 60,
            fill: '#f472b6',
          },
        })) as any
      );
      expect(c1.ok).toBe(true);
      expect(c2.ok).toBe(true);

      // Wait for both children to sync to Layer Tree and verify Auto Layout positions in UI Inspector
      await expect(page.getByTestId('left-dock')).toContainText('AL_Child_1', {
        timeout: 10_000,
      });
      await expect(page.getByTestId('left-dock')).toContainText('AL_Child_2', {
        timeout: 10_000,
      });

      // Default Auto Layout has paddingLeft=12, paddingTop=12, itemSpacing=8 => child 2 is at x = 12 + 80 + 8 = 100
      await page.getByTestId(`layer-row-${c2.nodeId}`).click();
      await expect(page.locator('input[aria-label="X"]')).toHaveValue('100');
      await expect(page.locator('input[aria-label="Y"]')).toHaveValue('12');

      // 3. Open Assets / Design System tab -> create Component + Variable & toggle Light/Dark mode
      await page.getByTestId(`layer-row-${frameId}`).click();
      await page.getByTestId('tab-left-assets').click();
      const dsAssets = page.getByTestId('design-system-assets');
      await expect(dsAssets).toBeVisible();

      await page.getByTestId('btn-create-component').click();
      await expect(dsAssets.locator('[data-testid^="btn-instantiate-"]')).toHaveCount(1);

      await page.getByTestId('btn-add-variable').click();
      await expect(dsAssets).toContainText('color/primary');

      const modeSelect = dsAssets.locator('select').first();
      await modeSelect.selectOption('mode_dark');
      await expect(modeSelect).toHaveValue('mode_dark');
      await modeSelect.selectOption('mode_light');
      await expect(modeSelect).toHaveValue('mode_light');

      // 4. Open Shortcuts modal -> search shortcut -> close
      await page.getByTestId('btn-shortcuts-modal').click();
      const shortcutsModal = page.getByTestId('shortcuts-modal');
      await expect(shortcutsModal).toBeVisible();

      const shortcutSearch = shortcutsModal.locator('input').first();
      await shortcutSearch.fill('Pen');
      await expect(shortcutsModal).toContainText(/Pen|钢笔/);
      await shortcutsModal.locator('.vec-panel-header button').last().click();
      await expect(shortcutsModal).toBeHidden();

      // Switch back to Layers tab for clean full-page P1 screenshot
      await page.getByTestId('tab-left-layers').click();
      await expect(page.getByTestId('left-dock')).toContainText('AL_Child_1');

      await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({ path: P1_WEB_SCREENSHOT_PATH, fullPage: true });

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
});
