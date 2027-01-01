import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { VectorDaemonServer } from '../../packages/mcp-server/dist/index.js';
import { MONOREPO_ROOT, loadViteModule } from '../p0/helpers.js';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mP8z8BQzwAEjDAGACfXA/0q8F8AAAAASUVORK5CYII=';

async function maybeSaveScreenshot(page: Page, filename: string): Promise<void> {
  const dir = process.env.VECTOR_E2E_SCREENSHOT_DIR?.trim();
  if (!dir) return;
  await fs.mkdir(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, filename) });
}

test.describe('M11 — ArtboardRef, Stitch Wizard, Layer Reparenting, Canvas UX & AI Synergy E2E', () => {
  test('exercises Layer Tree 3-zone drop, canvas auto-reparent, Alt redlines, I eyedropper, Ctrl+V image paste, Context Menu, ArtboardRef, Stitch Wizard, Export Modal & streamlined menus', async ({
    browser,
  }) => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-m11-e2e-'));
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

    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    const page = await context.newPage();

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
        preview: { host: '127.0.0.1', port: 0 },
      });

      const baseUrl =
        previewServer.resolvedUrls?.local[0] ??
        previewServer.resolvedUrls?.network[0] ??
        'http://127.0.0.1:4173/';
      const targetUrl = `${baseUrl}?ws=${encodeURIComponent(info.wsUrl)}&token=${encodeURIComponent(info.token)}&docId=${encodeURIComponent(info.activeDocId)}`;

      await page.goto(targetUrl, { waitUntil: 'networkidle' });
      await expect(page.getByTestId('infinite-canvas')).toBeVisible();
      await expect(page.getByTestId('badge-daemon-status')).toContainText(
        /MCP Live|MCP 实时同步/,
        { timeout: 10_000 }
      );

      const canvas = page.getByTestId('infinite-canvas');
      const box = await canvas.boundingBox();
      expect(box).not.toBeNull();

      // 1. Create an Artboard (画板) and an external Rectangle outside it
      await page.getByTestId('tool-frame').click();
      await page.mouse.move(box!.x + 80, box!.y + 80);
      await page.mouse.down();
      await page.mouse.move(box!.x + 360, box!.y + 320, { steps: 6 });
      await page.mouse.up();

      await page.getByTestId('tool-rectangle').click();
      await page.mouse.move(box!.x + 430, box!.y + 130);
      await page.mouse.down();
      await page.mouse.move(box!.x + 510, box!.y + 200, { steps: 6 });
      await page.mouse.up();

      const layerRows = page.locator('[data-testid^="layer-row-"]');
      await expect(layerRows).toHaveCount(2);

      const artboardRowInitial = page
        .locator('[data-testid^="layer-row-"]', { hasText: '画板' })
        .first();
      const rectRowInitial = page
        .locator('[data-testid^="layer-row-"]', { hasText: 'Rectangle' })
        .first();
      const artboardTestId = await artboardRowInitial.getAttribute('data-testid');
      const rectTestId = await rectRowInitial.getAttribute('data-testid');
      expect(artboardTestId).toBeTruthy();
      expect(rectTestId).toBeTruthy();

      const artboardRow = page.getByTestId(artboardTestId!);
      const rectRow = page.getByTestId(rectTestId!);

      // Both start at depth 0 (padding-left: 6px)
      expect(
        await rectRow.evaluate((el) => getComputedStyle(el).paddingLeft)
      ).toBe('6px');

      // 2. Layer Tree 3-zone drop indicator (before / after / inside) + drop hint + atomic reparenting
      await page.evaluate(
        ({ srcTid }) => {
          const src = document.querySelector(`[data-testid="${srcTid}"]`)!;
          const dt = new DataTransfer();
          (window as unknown as { __m11Dt?: DataTransfer }).__m11Dt = dt;
          src.dispatchEvent(
            new DragEvent('dragstart', {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
            })
          );
        },
        { srcTid: rectTestId! }
      );
      await page.waitForTimeout(30);

      await page.evaluate(
        ({ dstTid }) => {
          const dst = document.querySelector(`[data-testid="${dstTid}"]`)!;
          const dt = (window as unknown as { __m11Dt?: DataTransfer }).__m11Dt;
          const rect = dst.getBoundingClientRect();
          dst.dispatchEvent(
            new DragEvent('dragover', {
              bubbles: true,
              cancelable: true,
              clientX: rect.left + 40,
              clientY: rect.top + rect.height * 0.1,
              dataTransfer: dt,
            })
          );
        },
        { dstTid: artboardTestId! }
      );
      await expect(artboardRow.locator('.vec-tree-drop-line.is-before')).toBeVisible();
      await expect(page.getByTestId('layers-drop-hint')).toContainText('上方');

      await page.evaluate(
        ({ dstTid }) => {
          const dst = document.querySelector(`[data-testid="${dstTid}"]`)!;
          const dt = (window as unknown as { __m11Dt?: DataTransfer }).__m11Dt;
          const rect = dst.getBoundingClientRect();
          dst.dispatchEvent(
            new DragEvent('dragover', {
              bubbles: true,
              cancelable: true,
              clientX: rect.left + 40,
              clientY: rect.top + rect.height * 0.9,
              dataTransfer: dt,
            })
          );
        },
        { dstTid: artboardTestId! }
      );
      await expect(artboardRow.locator('.vec-tree-drop-line.is-after')).toBeVisible();
      await expect(page.getByTestId('layers-drop-hint')).toContainText('下方');

      await page.evaluate(
        ({ dstTid }) => {
          const dst = document.querySelector(`[data-testid="${dstTid}"]`)!;
          const dt = (window as unknown as { __m11Dt?: DataTransfer }).__m11Dt;
          const rect = dst.getBoundingClientRect();
          dst.dispatchEvent(
            new DragEvent('dragover', {
              bubbles: true,
              cancelable: true,
              clientX: rect.left + 40,
              clientY: rect.top + rect.height * 0.5,
              dataTransfer: dt,
            })
          );
        },
        { dstTid: artboardTestId! }
      );
      await expect(artboardRow).toHaveClass(/is-drop-inside/);
      await expect(page.getByTestId('layers-drop-hint')).toContainText('放入「');

      await page.evaluate(
        ({ srcTid, dstTid }) => {
          const src = document.querySelector(`[data-testid="${srcTid}"]`)!;
          const dst = document.querySelector(`[data-testid="${dstTid}"]`)!;
          const dt = (window as unknown as { __m11Dt?: DataTransfer }).__m11Dt;
          const rect = dst.getBoundingClientRect();
          dst.dispatchEvent(
            new DragEvent('drop', {
              bubbles: true,
              cancelable: true,
              clientX: rect.left + 40,
              clientY: rect.top + rect.height * 0.5,
              dataTransfer: dt,
            })
          );
          src.dispatchEvent(
            new DragEvent('dragend', { bubbles: true, cancelable: true })
          );
          delete (window as unknown as { __m11Dt?: DataTransfer }).__m11Dt;
        },
        { srcTid: rectTestId!, dstTid: artboardTestId! }
      );

      // Rectangle is now nested inside 画板 (depth 1 -> padding-left: 18px)
      await expect
        .poll(async () =>
          rectRow.evaluate((el) => getComputedStyle(el).paddingLeft)
        )
        .toBe('18px');

      // Undo Layer Tree reparent -> Rectangle returns to top-level (6px) outside 画板 at (470, 165)
      await page.getByTestId('btn-undo').click();
      await expect
        .poll(async () =>
          rectRow.evaluate((el) => getComputedStyle(el).paddingLeft)
        )
        .toBe('6px');

      // 3. Canvas auto-reparenting: drag top-level Rectangle from (470, 165) into 画板 center (220, 200)
      await page.mouse.move(box!.x + 470, box!.y + 165);
      await page.mouse.down();
      await page.mouse.move(box!.x + 220, box!.y + 200, { steps: 8 });
      await page.mouse.up();
      await expect
        .poll(async () =>
          rectRow.evaluate((el) => getComputedStyle(el).paddingLeft)
        )
        .toBe('18px');

      // 4. Alt redlines hover over enclosing artboard while child rectangle is selected
      await rectRow.click();
      await page.keyboard.down('Alt');
      await page.mouse.move(box!.x + 120, box!.y + 120, { steps: 4 });
      await page.keyboard.up('Alt');

      // 5. I Eyedropper shortcut -> samples color and returns to SELECT + shows hex toast
      await page.keyboard.press('i');
      await expect(page.getByTestId('tool-eyedropper')).toHaveClass(/is-active/);
      await page.mouse.click(box!.x + 220, box!.y + 200);
      await expect(page.getByTestId('tool-select')).toHaveClass(/is-active/);
      await expect(page.getByTestId('vec-toast')).toContainText(/^#[0-9A-F]{6}$/i);

      // 6. Ctrl+V / simulated ClipboardEvent image paste creates an IMAGE layer
      await page.evaluate(async (pngB64) => {
        const bin = atob(pngB64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) {
          bytes[i] = bin.charCodeAt(i);
        }
        const file = new File([bytes], 'pasted-e2e.png', {
          type: 'image/png',
        });
        const dt = new DataTransfer();
        dt.items.add(file);
        const ev = new ClipboardEvent('paste', {
          clipboardData: dt,
          bubbles: true,
          cancelable: true,
        });
        window.dispatchEvent(ev);
      }, TINY_PNG_BASE64);

      await expect(layerRows).toHaveCount(3, { timeout: 10_000 });
      await expect(
        page.locator('[data-testid^="layer-row-"]', { hasText: 'pasted-e2e' })
      ).toBeVisible();

      // 7. Context menu actions: ctx-copy-as-png, ctx-copy-as-svg, ctx-create-artboard-ref, ArtboardRefInspector, ctx-jump-source-artboard, ctx-detach-artboard-ref
      await artboardRow.click({ button: 'right' });
      await expect(page.getByTestId('context-menu')).toBeVisible();
      await page.getByTestId('ctx-copy-as-png').click();
      await expect(page.getByTestId('vec-toast')).toContainText('PNG');

      await artboardRow.click({ button: 'right' });
      await page.getByTestId('ctx-copy-as-svg').click();
      await expect(page.getByTestId('vec-toast')).toContainText('SVG');
      const copiedSvg = await page.evaluate(() =>
        navigator.clipboard.readText()
      );
      expect(copiedSvg).toContain('<svg');

      await artboardRow.click({ button: 'right' });
      await page.getByTestId('ctx-create-artboard-ref').click();
      await expect(page.getByTestId('artboard-ref-inspector')).toBeVisible();
      await page
        .getByTestId('select-artboard-ref-scale-mode')
        .selectOption('COVER');
      await expect(
        page.getByTestId('select-artboard-ref-scale-mode')
      ).toHaveValue('COVER');

      const refRow = page
        .locator('[data-testid^="layer-row-"]', { hasText: '引用' })
        .first();
      await expect(refRow).toBeVisible();

      // Jump to source selects source artboard (ArtboardRefInspector closes)
      await refRow.click({ button: 'right' });
      await page.getByTestId('ctx-jump-source-artboard').click();
      await expect(page.getByTestId('artboard-ref-inspector')).toBeHidden();
      await expect(artboardRow).toHaveClass(/is-selected/);

      // Detach to editable copy replaces ARTBOARD_REF with detached copy
      await refRow.click({ button: 'right' });
      await page.getByTestId('ctx-detach-artboard-ref').click();
      await expect(
        page.locator('[data-testid^="layer-row-"]', { hasText: '副本' })
      ).toBeVisible();

      // 8. Stitch Artboard Wizard across 2 tabs (with helper page '引用源画板')
      await page.locator('.vec-tab-add-btn').click();
      await expect(page.locator('.vec-doc-tab')).toHaveCount(2);
      await page.getByTestId('tool-frame').click();
      await page.mouse.move(box!.x + 120, box!.y + 120);
      await page.mouse.down();
      await page.mouse.move(box!.x + 320, box!.y + 320, { steps: 5 });
      await page.mouse.up();
      await expect(layerRows).toHaveCount(1);

      // Switch back to Tab 1 and open Stitch Modal from File menu
      await page.locator('.vec-doc-tab').nth(0).click();
      await page.getByTestId('menu-file-btn').click();
      await page.getByTestId('menu-stitch-artboard').click();
      const stitchModal = page.getByTestId('stitch-artboard-modal');
      await expect(stitchModal).toBeVisible();

      const availButtons = stitchModal.locator('[data-testid^="stitch-avail-"]');
      const availCount = await availButtons.count();
      expect(availCount).toBeGreaterThanOrEqual(2);
      // Select external tab artboard (last item) so cross-tab helper page triggers
      await availButtons.last().click();
      await expect(stitchModal).toContainText('引用源画板');

      await page.getByTestId('stitch-layout-grid').click();
      await page.getByTestId('stitch-name-input').fill('中文拼接总览');
      await page.getByTestId('btn-create-stitched-artboard').click();
      await expect(stitchModal).toBeHidden();

      // Helper page '引用源画板' created in Pages list & stitched artboard selected
      await expect(page.getByTestId('left-dock')).toContainText('引用源画板');
      await expect(
        page.locator('[data-testid^="layer-row-"]', { hasText: '中文拼接总览' })
      ).toBeVisible();

      // 9. Default Chinese export filename in ExportModal
      await page.getByTestId('btn-open-export-modal-selection').click();
      const exportModal = page.getByTestId('export-modal');
      await expect(exportModal).toBeVisible();
      await expect(page.getByTestId('export-filename-input')).toHaveValue(
        '中文拼接总览'
      );
      await expect(page.getByTestId('export-filename-preview')).toContainText(
        '中文拼接总览.pdf'
      );
      await exportModal.locator('button[aria-label="关闭"]').click();
      await expect(exportModal).toBeHidden();

      // 10. Streamlined export menus (SoftProofCompactBanner, ExportQuickSection, TopBar File menu)
      // Deselect via clicking empty canvas area far right
      await page.mouse.click(box!.x + box!.width - 20, box!.y + 20);
      await expect(page.getByTestId('soft-proof-compact-banner')).toBeVisible();
      await expect(page.getByTestId('soft-proof-details-card')).toBeHidden();
      await page.getByTestId('btn-toggle-softproof-details').click();
      await expect(page.getByTestId('soft-proof-details-card')).toBeVisible();

      await expect(page.getByTestId('export-quick-section')).toBeVisible();
      await expect(page.getByTestId('btn-quick-export-png')).toBeVisible();
      await expect(page.getByTestId('btn-quick-export-svg')).toBeVisible();
      await expect(page.getByTestId('btn-quick-stitch-artboard')).toBeVisible();

      await page.getByTestId('menu-file-btn').click();
      await expect(page.getByTestId('menu-collect-assets')).toBeVisible();
      await expect(page.getByTestId('menu-export-html')).toBeHidden();
      await page.getByTestId('menu-code-tokens-group').click();
      await expect(page.getByTestId('menu-export-html')).toBeVisible();
      await expect(page.getByTestId('menu-export-css')).toBeVisible();
      await page.keyboard.press('Escape');

      await maybeSaveScreenshot(page, 'm11-artboard-ref-ux.png');

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close().catch(() => {});
      if (previewServer) {
        await new Promise<void>((resolve) =>
          previewServer!.httpServer.close(() => resolve())
        ).catch(() => {});
      }
      await daemon.stop().catch(() => {});
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  test('exercises Ctrl+I Quick AI from focused input (Scope Lock default OFF) & AI Sidebar Markdown XSS safety, collapsed tool trace, and Style Reference Lock', async ({
    browser,
  }) => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-m11-ai-'));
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

    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();

    // Provide a lightweight vectorElectron AI stub so web E2E verifies Quick AI & AI Sidebar UI contracts
    await page.addInitScript(() => {
      const listeners = new Set<(ev: unknown) => void>();
      let capturedPrompt = '';
      (window as unknown as { __capturedAiPrompt?: () => string }).__capturedAiPrompt =
        () => capturedPrompt;
      (window as unknown as { vectorElectron?: Record<string, unknown> }).vectorElectron = {
        aiGetConfig: async () => ({
          activeEngine: 'openai-compatible',
          cliModelOverrides: { agy: '', codex: '', claude: '' },
          providers: {
            'openai-compatible': {
              baseUrl: 'https://api.example.com/v1',
              apiKey: 'sk-mock',
              model: 'mock-model',
            },
            gemini: { baseUrl: '', apiKey: '', model: '' },
            anthropic: { baseUrl: '', apiKey: '', model: '' },
            ollama: { baseUrl: 'http://127.0.0.1:11434/v1', apiKey: '', model: 'llama3' },
          },
        }),
        aiSaveConfig: async () => ({
          activeEngine: 'openai-compatible',
          cliModelOverrides: { agy: '', codex: '', claude: '' },
          providers: {
            'openai-compatible': {
              baseUrl: 'https://api.example.com/v1',
              apiKey: 'sk-mock',
              model: 'mock-model',
            },
            gemini: { baseUrl: '', apiKey: '', model: '' },
            anthropic: { baseUrl: '', apiKey: '', model: '' },
            ollama: { baseUrl: 'http://127.0.0.1:11434/v1', apiKey: '', model: 'llama3' },
          },
        }),
        aiDetectClis: async () => [],
        aiAbortRun: async () => true,
        onAiEvent: (cb: (ev: unknown) => void) => {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
        aiRunPrompt: async (req: {
          runId?: string;
          sessionId: string;
          prompt: string;
        }) => {
          const runId = req.runId || 'mock_run';
          capturedPrompt = req.prompt;
          setTimeout(() => {
            for (const l of listeners) {
              l({
                runId,
                sessionId: req.sessionId,
                type: 'started',
                engine: 'openai-compatible',
                timestamp: new Date().toISOString(),
              });
              l({
                runId,
                sessionId: req.sessionId,
                type: 'tool_call',
                callId: 'call_1',
                toolName: 'vector:get_document_info',
                argsSummary: '{}',
              });
              l({
                runId,
                sessionId: req.sessionId,
                type: 'tool_result',
                callId: 'call_1',
                toolName: 'vector:get_document_info',
                ok: true,
                summary: '{"ok":true}',
              });
              l({
                runId,
                sessionId: req.sessionId,
                type: 'text',
                delta:
                  '# 设计建议\n\n已分析 **视觉层级** 与 *色彩对比度*。<script>window.__xssExecuted=true</script>\n\n[恶意链接](javascript:alert(1))\n\n```json\n{"radius": 12}\n```',
              });
              l({
                runId,
                sessionId: req.sessionId,
                type: 'done',
                txIds: [],
              });
            }
          }, 20);
          return { ok: true, runId };
        },
      };
    });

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
        preview: { host: '127.0.0.1', port: 0 },
      });

      const baseUrl =
        previewServer.resolvedUrls?.local[0] ??
        previewServer.resolvedUrls?.network[0] ??
        'http://127.0.0.1:4173/';
      const targetUrl = `${baseUrl}?ws=${encodeURIComponent(info.wsUrl)}&token=${encodeURIComponent(info.token)}&docId=${encodeURIComponent(info.activeDocId)}`;

      await page.goto(targetUrl, { waitUntil: 'networkidle' });
      await expect(page.getByTestId('infinite-canvas')).toBeVisible();

      // Create an Artboard so Style Reference Lock has a selectable artboard
      const canvas = page.getByTestId('infinite-canvas');
      const box = await canvas.boundingBox();
      expect(box).not.toBeNull();
      await page.getByTestId('tool-frame').click();
      await page.mouse.move(box!.x + 100, box!.y + 100);
      await page.mouse.down();
      await page.mouse.move(box!.x + 360, box!.y + 300, { steps: 5 });
      await page.mouse.up();

      // 1. Focus an <input> element (layer search) and press Ctrl+I -> QuickAiPromptBar MUST still open!
      const searchInput = page.getByTestId('input-layer-search');
      await searchInput.focus();
      await page.keyboard.press('Control+i');

      const quickBar = page.getByTestId('quick-ai-prompt-bar');
      await expect(quickBar).toBeVisible();

      // Scope Lock defaults to OFF (unlocked / is-muted)
      const scopeToggle = page.getByTestId('quick-ai-scope-toggle');
      await expect(scopeToggle).toHaveClass(/is-muted/);
      await expect(scopeToggle).toContainText('智能作用域');

      // Handoff to AI Sidebar
      await page.getByTestId('quick-ai-input').fill('按风格参考优化排版');
      await page.getByTestId('quick-ai-continue-sidebar').click();
      await expect(quickBar).toBeHidden();

      const aiSidebar = page.getByTestId('ai-sidebar');
      await expect(aiSidebar).toBeVisible();
      await expect(page.getByTestId('ai-chat-input')).toHaveValue(
        '按风格参考优化排版'
      );

      // 2. Style Reference Lock selection -> chip shown + injected into prompt
      const styleSelect = page.getByTestId('ai-style-ref-select');
      const artboardOptVal = await styleSelect
        .locator('option')
        .nth(1)
        .getAttribute('value');
      expect(artboardOptVal).toBeTruthy();
      await styleSelect.selectOption(artboardOptVal!);
      await expect(page.getByTestId('ai-style-ref-chip')).toBeVisible();

      // Send prompt and verify collapsed tool trace + safe MarkdownText rendering
      await page.getByTestId('ai-chat-send').click();

      const mdBlock = page.getByTestId('markdown-text').first();
      await expect(mdBlock).toBeVisible({ timeout: 10_000 });
      await expect(mdBlock).toContainText('设计建议');
      await expect(mdBlock.locator('strong')).toContainText('视觉层级');
      await expect(mdBlock.locator('em')).toContainText('色彩对比度');
      await expect(page.getByTestId('markdown-copy-code')).toBeVisible();

      // XSS safety: zero <script> tags, zero javascript: links, no __xssExecuted
      const xssCheck = await page.evaluate(() => ({
        scriptInSidebar: document.querySelectorAll(
          '[data-testid="ai-sidebar"] script'
        ).length,
        jsHref: document.querySelectorAll(
          '[data-testid="ai-sidebar"] a[href^="javascript:"]'
        ).length,
        xssRan: Boolean(
          (window as unknown as { __xssExecuted?: boolean }).__xssExecuted
        ),
        promptHadStyleRef:
          (
            window as unknown as { __capturedAiPrompt?: () => string }
          ).__capturedAiPrompt?.().includes('[Vector Style Reference]') ?? false,
      }));
      expect(xssCheck).toEqual({
        scriptInSidebar: 0,
        jsHref: 0,
        xssRan: false,
        promptHadStyleRef: true,
      });

      // Tool trace starts collapsed (no .vec-ai-tool-badge visible until toggle clicked)
      const toolToggle = aiSidebar
        .locator('[data-testid^="ai-tools-toggle-"]')
        .first();
      await expect(toolToggle).toBeVisible();
      await expect(aiSidebar.locator('.vec-ai-tool-badge')).toHaveCount(0);
      await toolToggle.click();
      await expect(aiSidebar.locator('.vec-ai-tool-badge')).toHaveCount(1);

      // Clear Style Reference Lock chip
      await page.getByTestId('ai-style-ref-clear').click();
      await expect(page.getByTestId('ai-style-ref-chip')).toBeHidden();

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close().catch(() => {});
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
