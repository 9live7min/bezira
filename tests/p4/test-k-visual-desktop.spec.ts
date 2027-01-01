import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { VectorDaemonServer } from '../../packages/mcp-server/dist/index.js';
import {
  MONOREPO_ROOT,
  loadViteModule,
  resolveElectronExecutable,
} from '../p0/helpers.js';

const SCREENSHOT_DIR =
  process.env.VECTOR_E2E_SCREENSHOT_DIR ?? path.join(os.tmpdir(), 'vector-e2e-screenshots');
const P4_WEB_SCREENSHOT_PATH = path.join(SCREENSHOT_DIR, 'p4_web_screenshot.png');
const P4_DESKTOP_SCREENSHOT_PATH = path.join(
  SCREENSHOT_DIR,
  'p4_desktop_screenshot.png'
);

test.describe('Test K — Visual Desktop, 20 Templates Gallery, Soft-Proof, Theme/Locale & Dock Resize', () => {
  test('loads all 20 templates, opens 01-swiss-grid.gfxproj, toggles Soft-Proof/Theme/Locale, resizes docks, and saves screenshot with zero errors', async ({
    page,
  }) => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-p4-test-k-web-'));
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

      // 1. Open Templates (24) gallery -> verify all 24 templates & thumbnails load -> open 01-swiss-grid.gfxproj
      await page.getByTestId('btn-open-templates').click();
      const galleryModal = page.getByTestId('template-gallery-modal');
      await expect(galleryModal).toBeVisible();

      const templateCards = galleryModal.locator('[data-testid^="template-card-"]');
      await expect(templateCards).toHaveCount(24, { timeout: 10_000 });
      const firstThumb = galleryModal.locator('img').first();
      await expect(firstThumb).toBeVisible();
      await expect
        .poll(() =>
          firstThumb.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)
        )
        .toBe(true);
      await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, 'p4_templates_gallery.png'),
        fullPage: true,
      });

      await page.getByTestId('btn-open-template-01-swiss-grid').click();
      await expect(galleryModal).toBeHidden();

      const leftDock = page.getByTestId('left-dock');
      await expect(leftDock.locator('[data-testid^="layer-row-"]').first()).toBeVisible();
      expect(
        await leftDock.locator('[data-testid^="layer-row-"]').count()
      ).toBeGreaterThanOrEqual(5);

      // 2. Toggle Soft-Proof
      const softProofBtn = page.getByTestId('btn-toggle-soft-proof');
      await expect(softProofBtn).not.toHaveClass(/is-active/);
      await softProofBtn.click();
      await expect(softProofBtn).toHaveClass(/is-active/);

      // 3. Toggle Dark/Light theme
      const initialTheme = await page.evaluate(() =>
        document.documentElement.getAttribute('data-theme')
      );
      await page.getByTestId('btn-toggle-theme').click();
      const toggledTheme = await page.evaluate(() =>
        document.documentElement.getAttribute('data-theme')
      );
      expect(toggledTheme).not.toBe(initialTheme);
      // Restore back to initial dark theme for crisp visual presentation
      await page.getByTestId('btn-toggle-theme').click();

      // 4. Switch zh-CN / en-US locale
      const localeBtn = page.getByTestId('btn-toggle-locale');
      const initialLocaleLabel = await localeBtn.innerText();
      await localeBtn.click();
      const switchedLocaleLabel = await localeBtn.innerText();
      expect(switchedLocaleLabel).not.toBe(initialLocaleLabel);
      if (initialLocaleLabel.trim() === '中') {
        await expect(page.getByTestId('menu-file-btn')).toContainText('文件');
        await expect(page.getByTestId('right-dock')).toContainText('总油墨覆盖率');
        await expect(page.getByTestId('right-dock')).toContainText('色彩空间转换与 WCAG');
        await page.screenshot({
          path: path.join(SCREENSHOT_DIR, 'p4_web_zh_cn_screenshot.png'),
          fullPage: true,
        });
      } else {
        await expect(page.getByTestId('menu-file-btn')).toContainText('File');
      }
      await localeBtn.click();

      // 5. Resize LeftDock and RightDock panels via .vec-resizer handles
      const rightDock = page.getByTestId('right-dock');
      const leftBoxBefore = await leftDock.boundingBox();
      const rightBoxBefore = await rightDock.boundingBox();
      expect(leftBoxBefore).not.toBeNull();
      expect(rightBoxBefore).not.toBeNull();

      const resizers = page.locator('.vec-workspace > .vec-resizer');
      expect(await resizers.count()).toBe(2);

      const leftResizerBox = await resizers.nth(0).boundingBox();
      expect(leftResizerBox).not.toBeNull();
      await page.mouse.move(
        leftResizerBox!.x + leftResizerBox!.width / 2,
        leftResizerBox!.y + leftResizerBox!.height / 2
      );
      await page.mouse.down();
      await page.mouse.move(
        leftResizerBox!.x + leftResizerBox!.width / 2 + 48,
        leftResizerBox!.y + leftResizerBox!.height / 2,
        { steps: 4 }
      );
      await page.mouse.up();

      const leftBoxAfter = await leftDock.boundingBox();
      expect(leftBoxAfter!.width).toBeGreaterThan(leftBoxBefore!.width + 20);

      const rightResizerBox = await resizers.nth(1).boundingBox();
      expect(rightResizerBox).not.toBeNull();
      await page.mouse.move(
        rightResizerBox!.x + rightResizerBox!.width / 2,
        rightResizerBox!.y + rightResizerBox!.height / 2
      );
      await page.mouse.down();
      await page.mouse.move(
        rightResizerBox!.x + rightResizerBox!.width / 2 - 48,
        rightResizerBox!.y + rightResizerBox!.height / 2,
        { steps: 4 }
      );
      await page.mouse.up();

      const rightBoxAfter = await rightDock.boundingBox();
      expect(rightBoxAfter!.width).toBeGreaterThan(rightBoxBefore!.width + 20);

      await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({ path: P4_WEB_SCREENSHOT_PATH, fullPage: true });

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

  test('Electron desktop app launches live window with built-in plugins & healthy daemon and captures screenshot', async () => {
    const electronExe = resolveElectronExecutable();
    expect(existsSync(electronExe)).toBe(true);

    const desktopMainJs = path.join(MONOREPO_ROOT, 'apps', 'desktop', 'dist', 'main.js');
    expect(existsSync(desktopMainJs)).toBe(true);

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-p4-electron-'));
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
      await expect(win.getByTestId('badge-daemon-status')).toContainText(
        /MCP Live|MCP 实时同步/,
        { timeout: 10_000 }
      );

      // Verify Electron preload IPC exposes healthy daemon & all 5 built-in plugins
      const bridgeChecks = await win.evaluate(async () => {
        const api = (window as unknown as {
          vectorElectron?: {
            getDaemonConnection?: () => Promise<{ wsUrl?: string; httpUrl?: string }>;
            pluginsList?: () => Promise<Array<{ manifest: { id: string } }>>;
          };
        }).vectorElectron;
        if (!api) return { hasBridge: false, pluginIds: [] as string[], hasDaemonUrl: false };
        const [daemonInfo, plugins] = await Promise.all([
          api.getDaemonConnection ? api.getDaemonConnection() : Promise.resolve(null),
          api.pluginsList ? api.pluginsList() : Promise.resolve([]),
        ]);
        return {
          hasBridge: true,
          hasDaemonUrl: Boolean(daemonInfo?.httpUrl && daemonInfo?.wsUrl),
          pluginIds: plugins.map((p) => p.manifest.id),
        };
      });

      expect(bridgeChecks.hasBridge).toBe(true);
      expect(bridgeChecks.hasDaemonUrl).toBe(true);
      expect(bridgeChecks.pluginIds).toEqual(
        expect.arrayContaining([
          'vector.geometric-composer',
          'vector.experimental-type-lab',
          'vector.palette-extractor',
          'vector.batch-layer-ops',
          'vector.svg-batch-bridge',
        ])
      );

      // Verify templates fetch & thumbnails work natively inside Electron (vector-app:// protocol)
      await win.getByTestId('btn-open-templates').click();
      const gallery = win.getByTestId('template-gallery-modal');
      await expect(gallery).toBeVisible();
      await expect(gallery.locator('[data-testid^="template-card-"]')).toHaveCount(24, {
        timeout: 10_000,
      });
      await win.getByTestId('btn-open-template-01-swiss-grid').click();
      await expect(gallery).toBeHidden();
      await expect(
        win.getByTestId('left-dock').locator('[data-testid^="layer-row-"]').first()
      ).toBeVisible();

      await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
      await win.screenshot({ path: P4_DESKTOP_SCREENSHOT_PATH });
      expect(pageErrors).toEqual([]);
    } finally {
      await electronApp.close();
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });
});
