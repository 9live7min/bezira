import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { expect, test } from '@playwright/test';
import { VectorDaemonServer } from '../../packages/mcp-server/dist/index.js';
import { MONOREPO_ROOT, loadViteModule } from '../p0/helpers.js';

test.describe('Test A — Full Human UI Design Flow (Multi-page, Transform, Rename, Undo/Redo, .gfxproj Save/Reopen)', () => {
  test('executes end-to-end human design workflow with zero console/page errors', async ({
    page,
  }) => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-p4-test-a-'));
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

      const canvas = page.getByTestId('infinite-canvas');
      await expect(canvas).toBeVisible();
      await expect(page.getByTestId('badge-daemon-status')).toContainText(
        /MCP Live|MCP 实时同步/,
        { timeout: 10_000 }
      );

      const leftDock = page.getByTestId('left-dock');
      const box = await canvas.boundingBox();
      expect(box).not.toBeNull();

      // 1. Multi-page: add Page 2
      await page.getByTestId('btn-add-page').click();
      await expect(leftDock).toContainText('Page 2');

      // 2. Draw Frame, Rectangle, and Text on Page 2
      await page.getByTestId('tool-frame').click();
      await page.mouse.move(box!.x + 80, box!.y + 80);
      await page.mouse.down();
      await page.mouse.move(box!.x + 420, box!.y + 340, { steps: 5 });
      await page.mouse.up();

      await page.getByTestId('tool-rectangle').click();
      await page.mouse.move(box!.x + 120, box!.y + 120);
      await page.mouse.down();
      await page.mouse.move(box!.x + 240, box!.y + 220, { steps: 5 });
      await page.mouse.up();

      await page.getByTestId('tool-text').click();
      await page.mouse.click(box!.x + 280, box!.y + 160);

      const layerRows = leftDock.locator('[data-testid^="layer-row-"]');
      await expect(layerRows).toHaveCount(3);

      // 3. Select Rectangle -> adjust Skew X, transformOrigin pivot, X/Width, and Repeat Last Transform
      const rectRow = leftDock
        .locator('[data-testid^="layer-row-"]', { hasText: /Rectangle/i })
        .first();
      await rectRow.click();

      const skewInput = page.locator('input[aria-label="Skew X"]');
      await expect(skewInput).toBeVisible();
      await skewInput.click();
      await skewInput.fill('15');
      await skewInput.press('Enter');
      await expect(skewInput).toHaveValue(/15/);

      const pivotDots = page.getByTestId('right-dock').locator('.vec-pivot-dot');
      expect(await pivotDots.count()).toBe(9);
      await pivotDots.first().click();
      await expect(pivotDots.first()).toHaveClass(/is-active/);

      const xInput = page.locator('input[aria-label="X"]');
      const beforeX = Number(await xInput.inputValue());
      await xInput.click();
      await xInput.fill(String(beforeX + 25));
      await xInput.press('Enter');

      const repeatBtn = page.getByTestId('btn-repeat-transform');
      await expect(repeatBtn).toBeEnabled();
      await repeatBtn.click();
      await expect(layerRows).toHaveCount(4);
      const afterRepeatX = Number(await xInput.inputValue());
      expect(afterRepeatX).toBeGreaterThan(beforeX + 25);

      // 4. Rename layer via double click in LeftDock
      await rectRow.dblclick();
      const renameInput = leftDock.locator('input.vec-input').last();
      await expect(renameInput).toBeVisible();
      await renameInput.fill('Renamed Hero Box');
      await renameInput.press('Enter');
      await expect(leftDock).toContainText('Renamed Hero Box');

      // 5. Undo & Redo
      await page.getByTestId('btn-undo').click();
      await expect(leftDock).not.toContainText('Renamed Hero Box');
      await page.getByTestId('btn-redo').click();
      await expect(leftDock).toContainText('Renamed Hero Box');

      // 6. Save .gfxproj via File menu -> verify non-empty downloaded bytes -> New Document -> Reopen .gfxproj
      await page.getByTestId('menu-file-btn').click();
      const downloadPromise = page.waitForEvent('download');
      await page
        .locator('.vec-dropdown-item', { hasText: /Save \.gfxproj|保存 \.gfxproj/i })
        .click();
      const download = await downloadPromise;
      const savedPath = path.join(tmpDir, download.suggestedFilename() || 'test-a.gfxproj');
      await download.saveAs(savedPath);
      const stat = await fs.stat(savedPath);
      expect(stat.size).toBeGreaterThan(200);

      // Clear workspace by creating a new document
      await page.getByTestId('menu-file-btn').click();
      await page
        .locator('.vec-dropdown-item', { hasText: /New Document|新建文档/i })
        .click();
      await expect(leftDock.locator('[data-testid^="layer-row-"]')).toHaveCount(0);

      // Reopen saved .gfxproj via File -> Open Project
      await page.getByTestId('menu-file-btn').click();
      const fileChooserPromise = page.waitForEvent('filechooser');
      await page
        .locator('.vec-dropdown-item', { hasText: /Open \.gfxproj|打开 \.gfxproj/i })
        .click();
      const chooser = await fileChooserPromise;
      await chooser.setFiles(savedPath);

      await expect(leftDock).toContainText('Page 2');
      await expect(leftDock).toContainText('Renamed Hero Box');
      await expect(leftDock.locator('[data-testid^="layer-row-"]')).toHaveCount(4);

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
