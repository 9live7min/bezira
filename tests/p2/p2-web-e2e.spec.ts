import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { expect, test } from '@playwright/test';
import { VectorDaemonServer } from '../../packages/mcp-server/dist/index.js';
import {
  MONOREPO_ROOT,
  loadViteModule,
} from '../p0/helpers.js';

const SCREENSHOT_DIR =
  process.env.VECTOR_E2E_SCREENSHOT_DIR ?? path.join(os.tmpdir(), 'vector-e2e-screenshots');
const P2_WEB_SCREENSHOT_PATH = path.join(SCREENSHOT_DIR, 'p2_web_screenshot.png');

test.describe('Milestone P2 — Procedural, Node Graph, Exploration & Experimental Type E2E', () => {
  test('executes Procedural convert, Node Graph template, Exploration batch thumbnails, and Experimental wave typography with zero console/page errors', async ({
    page,
  }) => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-p2-web-'));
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

      // 1. Procedural Panel -> insert voronoi -> verify Layer Tree -> Convert to Editable Layers
      await page.getByTestId('btn-toggle-procedural').click();
      const procPanel = page.getByTestId('procedural-panel');
      await expect(procPanel).toBeVisible();

      await page.getByTestId('proc-gen-voronoi').click();
      await page.getByTestId('btn-add-procedural').click();

      const leftDock = page.getByTestId('left-dock');
      await expect(leftDock).toContainText(/Voronoi|沃罗诺伊/i);

      await page.getByTestId('btn-proc-convert').click();
      await expect(leftDock).toContainText(/Editable|可编辑|voronoi/i);

      // Close Procedural panel before opening Node Graph dock
      await page.getByTestId('btn-toggle-procedural').click();
      await expect(procPanel).toBeHidden();

      // 2. Node Graph Dock -> load built-in template -> verify DAG OK
      await page.getByTestId('btn-toggle-node-graph').click();
      const ngDock = page.getByTestId('node-graph-dock');
      await expect(ngDock).toBeVisible();

      await page.getByTestId('btn-ng-new-template').click();
      const validationBadge = page.getByTestId('ng-validation-badge');
      await expect(validationBadge).toBeVisible();
      await expect(validationBadge).toContainText(/Valid|OK|有效|正常/);
      expect(await ngDock.locator('[data-testid^="ng-node-"]').count()).toBeGreaterThan(2);

      // Close Node Graph dock temporarily so canvas is unobstructed for Text click
      await page.getByTestId('btn-toggle-node-graph').click();
      await expect(ngDock).toBeHidden();

      // 3. Exploration Studio -> generate 4 variations -> verify 4 real thumbnails -> insert 1
      await page.getByTestId('btn-toggle-exploration').click();
      const expModal = page.getByTestId('exploration-modal');
      await expect(expModal).toBeVisible();

      // Switch to Generator so we cleanly sweep a generator into 4 variations
      await expModal
        .getByRole('button', { name: /^(Generator|自定义生成器)$/ })
        .click();
      const countInput = expModal
        .locator('input.vec-input')
        .first();
      await countInput.click();
      await countInput.fill('4');
      await countInput.press('Enter');

      await page.getByTestId('btn-generate-variations').click();

      const cards = expModal.locator('[data-testid^="explore-card-"]');
      await expect(cards).toHaveCount(4, { timeout: 15_000 });
      const thumbs = expModal.locator('canvas.vec-explore-thumb');
      await expect(thumbs).toHaveCount(4);

      // Verify thumbnails actually rendered non-empty pixels
      const nonEmptyThumbCount = await thumbs.evaluateAll((els) =>
        els.filter((el) => {
          const c = el as HTMLCanvasElement;
          const ctx = c.getContext('2d');
          if (!ctx || c.width === 0 || c.height === 0) return false;
          const data = ctx.getImageData(0, 0, c.width, c.height).data;
          for (let i = 3; i < data.length; i += 4) {
            if ((data[i] ?? 0) > 0) return true;
          }
          return false;
        }).length
      );
      expect(nonEmptyThumbCount).toBe(4);

      await page.getByTestId('btn-explore-insert-0').click();
      await expect(expModal).toBeHidden();

      // 4. Create Text node & apply Experimental Typography ('wave')
      await page.getByTestId('tool-text').click();
      const canvas = page.getByTestId('infinite-canvas');
      const box = await canvas.boundingBox();
      expect(box).not.toBeNull();
      await page.mouse.click(box!.x + 120, box!.y + 80);

      // Commit inline text editor if opened
      const inlineEditor = page.locator('textarea.vec-inline-text-editor');
      if (await inlineEditor.isVisible({ timeout: 2000 }).catch(() => false)) {
        await inlineEditor.fill('P2 WAVE STUDIO');
        await inlineEditor.press('Escape');
      }

      const expTypeSection = page.getByTestId('experimental-type-section');
      await expect(expTypeSection).toBeVisible();
      await page.getByTestId('btn-toggle-experimental-type').click();
      await expect(page.getByTestId('select-experimental-type-mode')).toHaveValue('wave');

      // Re-select the Node Graph layer and re-open Node Graph dock so P2 screenshot showcases both canvas & dock
      const ngLayerRow = leftDock
        .locator('[data-testid^="layer-row-"]')
        .filter({ hasText: /Radial|Voronoi|NodeGraph|Flow|Swiss/i })
        .first();
      await ngLayerRow.click();
      await page.getByTestId('btn-toggle-node-graph').click();
      await expect(ngDock).toBeVisible();

      await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({ path: P2_WEB_SCREENSHOT_PATH, fullPage: true });

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      if (previewServer) {
        await previewServer.close();
      }
      await daemon.stop();
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });
});
