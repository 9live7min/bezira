import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { expect, test } from '@playwright/test';
import { VectorDaemonServer } from '../../packages/mcp-server/dist/index.js';
import { MONOREPO_ROOT, loadViteModule } from '../p0/helpers.js';

const SCREENSHOT_DIR =
  process.env.VECTOR_E2E_SCREENSHOT_DIR ?? path.join(os.tmpdir(), 'vector-e2e-screenshots');
const P3_WEB_SCREENSHOT_PATH = path.join(SCREENSHOT_DIR, 'p3_web_screenshot.png');

test.describe('Milestone P3 — MCP Manager, Plugin Manager & AI Review E2E', () => {
  test('exercises MCP Manager (Local/Client/Auto-Config Diff), Plugin Manager (geometric-composer & palette-extractor), and AI Review selective Undo AI Tx with zero console/page errors', async ({
    page,
  }) => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-p3-web-'));
    const runtimeFile = path.join(tmpDir, 'runtime.json');
    const daemon = new VectorDaemonServer({
      host: '127.0.0.1',
      port: 0,
      runtimeFilePath: runtimeFile,
      writeDiscoveryFile: false,
      allowedOutputDirs: [tmpDir],
      guiScreenshotTimeoutMs: 3000,
    });

    const vite = await loadViteModule();
    let previewServer: Awaited<ReturnType<typeof vite.preview>> | null = null;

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

      const leftDock = page.getByTestId('left-dock');
      const initialLayerRows = await leftDock
        .locator('[data-testid^="layer-row-"]')
        .count();

      // 1. Open MCP Manager modal -> Local Server -> Client Manager -> Client Auto-Config Diff -> Close
      await page.getByTestId('btn-open-mcp-manager').click();
      const mcpModal = page.getByTestId('mcp-manager-modal');
      await expect(mcpModal).toBeVisible();
      await expect(mcpModal).toContainText('http://127.0.0.1');

      await page.getByTestId('mcp-tab-client').click();
      const firstPreset = mcpModal.locator('[data-testid^="btn-preset-"]').first();
      await expect(firstPreset).toBeVisible();
      await firstPreset.click();
      await expect(mcpModal).toContainText(/streamable_http|stdio/i);

      await page.getByTestId('mcp-tab-autoconfig').click();
      const antigravityCard = mcpModal.locator(
        '[data-testid="autoconfig-client-google-antigravity"]'
      );
      if ((await antigravityCard.count()) > 0) {
        await antigravityCard.click();
      }
      await page.getByTestId('btn-autoconfig-preview').click();
      const diffPreview = page.getByTestId('autoconfig-diff-preview');
      await expect(diffPreview).toBeVisible();
      await expect(diffPreview).toContainText(/vector|mcpServers|---|\+\+\+/i);

      const codexCard = mcpModal.locator('[data-testid*="codex"]').first();
      if ((await codexCard.count()) > 0) {
        await codexCard.click();
        await page.getByTestId('btn-autoconfig-preview').click();
        await expect(diffPreview).toBeVisible();
        await expect(diffPreview).toContainText(/vector|---|\+\+\+/i);
      }

      await mcpModal.locator('.vec-panel-header button').click();
      await expect(mcpModal).toBeHidden();

      // 2. Open Plugin Manager modal -> run vector.geometric-composer & vector.palette-extractor -> Close
      await page.getByTestId('btn-open-plugin-manager').click();
      const pluginModal = page.getByTestId('plugin-manager-modal');
      await expect(pluginModal).toBeVisible();

      await page.getByTestId('btn-run-plugin-vector.geometric-composer').click();
      const runOutput = page.getByTestId('plugin-run-output');
      await expect(runOutput).toBeVisible();
      await expect(runOutput).toContainText('"ok": true');
      await expect(runOutput).toContainText('vector.geometric-composer');

      await page.getByTestId('btn-run-plugin-vector.palette-extractor').click();
      await expect(runOutput).toContainText('vector.palette-extractor');
      await expect(runOutput).toContainText('"ok": true');

      await pluginModal.locator('.vec-panel-header button').click();
      await expect(pluginModal).toBeHidden();

      const afterPluginsLayerRows = await leftDock
        .locator('[data-testid^="layer-row-"]')
        .count();
      expect(afterPluginsLayerRows).toBeGreaterThan(initialLayerRows);

      // 3. Open AI Review drawer -> verify plugin transactions -> selective Undo AI Tx -> verify node reverts
      await page.getByTestId('btn-open-ai-review').click();
      const aiDrawer = page.getByTestId('ai-review-drawer');
      await expect(aiDrawer).toBeVisible();

      const txCards = aiDrawer.locator('[data-testid^="ai-tx-"]');
      expect(await txCards.count()).toBeGreaterThanOrEqual(2);

      // Click selective Undo AI Tx specifically on the non-top Geometric Composer transaction
      const geoTxCard = aiDrawer
        .locator('[data-testid^="ai-tx-"]', { hasText: /Geometric|Composer/i })
        .first();
      await expect(geoTxCard).toBeVisible();
      const undoBtn = geoTxCard.locator('[data-testid^="btn-undo-ai-"]');
      await expect(undoBtn).toBeVisible();
      await undoBtn.click();

      await expect(geoTxCard).toContainText(/Rolled Back|已回滚/i);

      const afterUndoLayerRows = await leftDock
        .locator('[data-testid^="layer-row-"]')
        .count();
      expect(afterUndoLayerRows).toBeLessThan(afterPluginsLayerRows);

      await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({ path: P3_WEB_SCREENSHOT_PATH, fullPage: true });

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      if (previewServer) {
        await new Promise<void>((resolve) =>
          previewServer!.httpServer.close(() => resolve())
        ).catch(() => {});
      }
      await daemon.stop().catch(() => {});
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });
});
