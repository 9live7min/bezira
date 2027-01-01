import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { VectorDaemonServer } from '../../packages/mcp-server/dist/index.js';
import {
  MONOREPO_ROOT,
  loadViteModule,
  resolveElectronExecutable,
} from '../p0/helpers.js';

interface MockOpenAiServer {
  baseUrl: string;
  requestLog: Array<{ method: string; url: string; body?: unknown }>;
  close: () => Promise<void>;
}

async function startMockOpenAiServer(): Promise<MockOpenAiServer> {
  const requestLog: MockOpenAiServer['requestLog'] = [];

  const server = http.createServer(async (req, res) => {
    const method = req.method ?? 'GET';
    const reqUrl = req.url ?? '/';

    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const rawBody = Buffer.concat(chunks).toString('utf8');
    let parsedBody: unknown = undefined;
    if (rawBody) {
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        parsedBody = rawBody;
      }
    }
    requestLog.push({ method, url: reqUrl, body: parsedBody });

    res.setHeader('Content-Type', 'application/json');

    if (method === 'GET' && reqUrl.endsWith('/models')) {
      res.statusCode = 200;
      res.end(
        JSON.stringify({
          object: 'list',
          data: [{ id: 'mock-gpt', object: 'model' }],
        })
      );
      return;
    }

    if (method === 'POST' && reqUrl.endsWith('/chat/completions')) {
      const bodyObj = (parsedBody ?? {}) as {
        messages?: Array<{
          role?: string;
          content?: string | Array<{ type?: string; text?: string }>;
        }>;
      };
      const messages = Array.isArray(bodyObj.messages) ? bodyObj.messages : [];
      const hasToolResponse = messages.some((m) => m.role === 'tool');

      if (!hasToolResponse) {
        const flatText = messages
          .map((m) => {
            if (typeof m.content === 'string') return m.content;
            if (Array.isArray(m.content)) {
              return m.content
                .map((p) => (typeof p?.text === 'string' ? p.text : ''))
                .join('\n');
            }
            return '';
          })
          .join('\n');

        let targetNodeId = '';
        const selectedNodesMatch = flatText.match(
          /Selected Nodes:\s*(\[[^\n]+\])/
        );
        if (selectedNodesMatch?.[1]) {
          try {
            const arr = JSON.parse(selectedNodesMatch[1]) as Array<{
              id?: string;
            }>;
            if (arr[0]?.id) targetNodeId = arr[0].id;
          } catch {
            // fallback below
          }
        }
        if (!targetNodeId) {
          const fallbackMatch = flatText.match(
            /"selectedNodes"\s*:\s*\[\s*\{\s*"id"\s*:\s*"([^"]+)"/
          );
          if (fallbackMatch?.[1]) targetNodeId = fallbackMatch[1];
        }

        res.statusCode = 200;
        res.end(
          JSON.stringify({
            id: 'chatcmpl_mock_1',
            object: 'chat.completion',
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_mock_update_1',
                      type: 'function',
                      function: {
                        name: 'update_nodes',
                        arguments: JSON.stringify({
                          scopeNodeId: targetNodeId,
                          label: 'Mock AI Corner Update',
                          updates: [
                            {
                              nodeId: targetNodeId,
                              patch: {
                                name: 'AI Updated Rect',
                                cornerRadius: 16,
                              },
                            },
                          ],
                        }),
                      },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          })
        );
        return;
      }

      res.statusCode = 200;
      res.end(
        JSON.stringify({
          id: 'chatcmpl_mock_2',
          object: 'chat.completion',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: '已将选中矩形重命名为 AI Updated Rect 并设置圆角 16px。',
              },
              finish_reason: 'stop',
            },
          ],
        })
      );
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'Not found' }));
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requestLog,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

test.describe('Milestone D — AI Synergy Engine, Pins, Compact MCP & Frameless Desktop E2E', () => {
  test('Web UI defaults (zh-CN + light), responsive titlebar/topbar, AI Sidebar, Pins CRUD + undo/redo, copy context, Settings & Compact MCP', async ({
    browser,
  }) => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-p5-web-'));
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

      // 1. Default zh-CN + light theme
      await expect(page.getByTestId('menu-file-btn')).toContainText('文件');
      const initialTheme = await page.evaluate(() =>
        document.documentElement.getAttribute('data-theme')
      );
      expect(initialTheme).toBe('light');

      // 2. Zero horizontal overflow on .vec-titlebar & .vec-topbar at 1440x900 and 1024x680
      const checkNoHeaderOverflow = async () => {
        return page.evaluate(() => {
          const titlebar = document.querySelector('.vec-titlebar');
          const topbar = document.querySelector('.vec-topbar');
          return {
            titlebarOk:
              Boolean(titlebar) &&
              titlebar!.scrollWidth <= titlebar!.clientWidth + 1,
            topbarOk:
              Boolean(topbar) &&
              topbar!.scrollWidth <= topbar!.clientWidth + 1,
          };
        });
      };

      expect(await checkNoHeaderOverflow()).toEqual({
        titlebarOk: true,
        topbarOk: true,
      });

      await page.setViewportSize({ width: 1024, height: 680 });
      await expect(page.getByTestId('menu-file-btn')).toBeVisible();
      expect(await checkNoHeaderOverflow()).toEqual({
        titlebarOk: true,
        topbarOk: true,
      });
      await page.setViewportSize({ width: 1440, height: 900 });

      // 3. Toggle AI Sidebar open/close & keep .vec-workspace > .vec-resizer === 2
      const aiSidebar = page.getByTestId('ai-sidebar');
      await expect(aiSidebar).toBeHidden();

      await page.getByTestId('btn-toggle-ai-sidebar').click();
      await expect(aiSidebar).toBeVisible();
      expect(
        await page.locator('.vec-workspace > .vec-resizer').count()
      ).toBe(2);

      await page.getByTestId('btn-toggle-ai-sidebar').click();
      await expect(aiSidebar).toBeHidden();
      await page.getByTestId('btn-toggle-ai-sidebar').click();
      await expect(aiSidebar).toBeVisible();

      // 4. Create & select Rectangle -> @Rectangle chip + scopeLock & preview toggles
      await page.getByTestId('tool-rectangle').click();
      const canvas = page.getByTestId('infinite-canvas');
      const box = await canvas.boundingBox();
      expect(box).not.toBeNull();

      await page.mouse.move(box!.x + 140, box!.y + 120);
      await page.mouse.down();
      await page.mouse.move(box!.x + 280, box!.y + 220, { steps: 6 });
      await page.mouse.up();

      await expect(page.locator('[data-testid^="layer-row-"]')).toHaveCount(1);
      await expect(page.getByTestId('ai-context-chips')).toContainText(
        '@Rectangle'
      );

      const composerOpts = aiSidebar.locator(
        '.vec-ai-composer-opts input[type="checkbox"]'
      );
      await expect(composerOpts).toHaveCount(2);
      await expect(composerOpts.nth(0)).toBeChecked();
      await expect(composerOpts.nth(1)).toBeChecked();

      // 5. Right-click -> "复制选区上下文" copies structured JSON
      await page.mouse.click(box!.x + 210, box!.y + 170, { button: 'right' });
      const ctxMenu = page.getByTestId('context-menu');
      await expect(ctxMenu).toBeVisible();
      await page.getByTestId('ctx-copy-selection-context').click();
      await expect(page.getByTestId('vec-toast')).toContainText(
        '已复制结构化选区上下文'
      );

      const copiedText = await page.evaluate(() =>
        navigator.clipboard.readText()
      );
      const copiedJson = JSON.parse(copiedText) as {
        docId: string;
        version: number;
        selectedNodes: Array<{ name: string }>;
        parents: unknown[];
        siblingsSummary: unknown[];
      };
      expect(copiedJson.docId).toBeTruthy();
      expect(typeof copiedJson.version).toBe('number');
      expect(copiedJson.selectedNodes.length).toBe(1);
      expect(copiedJson.selectedNodes[0]!.name).toBe('Rectangle');
      expect(Array.isArray(copiedJson.parents)).toBe(true);
      expect(Array.isArray(copiedJson.siblingsSummary)).toBe(true);

      // 6. Right-click -> "添加 AI 批注便签" -> canvas pin badge + Pins tab filter/resolve/delete + undo/redo
      await page.mouse.click(box!.x + 210, box!.y + 170, { button: 'right' });
      await expect(ctxMenu).toBeVisible();
      await page.getByTestId('ctx-add-ai-annotation').click();

      const popover = page.getByTestId('ai-annotation-create-popover');
      await expect(popover).toBeVisible();
      await page
        .getByTestId('input-ai-annotation-prompt')
        .fill('将圆角调整为 12px 并对齐网格');
      await page.getByTestId('btn-save-ai-annotation').click();
      await expect(popover).toBeHidden();

      const canvasPins = page.locator('[data-testid^="canvas-ai-pin-"]');
      await expect(canvasPins).toHaveCount(1);

      await page.getByTestId('ai-tab-pins').click();
      const pinCards = aiSidebar.locator('[data-testid^="ai-pin-card-"]');
      await expect(pinCards).toHaveCount(1);
      await expect(pinCards.first()).toContainText('将圆角调整为 12px 并对齐网格');
      await expect(pinCards.first()).toContainText('待处理');

      const pinFilterButtons = aiSidebar.locator(
        '.vec-ai-pins-body .vec-segmented button'
      );
      await pinFilterButtons.nth(2).click(); // 已解决
      await expect(pinCards).toHaveCount(0);

      await pinFilterButtons.nth(1).click(); // 未处理
      await expect(pinCards).toHaveCount(1);

      await pinCards.first().getByRole('button', { name: '标记解决' }).click();
      await expect(pinCards).toHaveCount(0); // filtered by 未处理

      await pinFilterButtons.nth(2).click(); // 已解决
      await expect(pinCards).toHaveCount(1);
      await expect(pinCards.first()).toContainText('已解决');

      await pinFilterButtons.nth(0).click(); // 全部
      await pinCards.first().locator('button[title="删除"]').click();
      await expect(pinCards).toHaveCount(0);
      await expect(canvasPins).toHaveCount(0);

      // Undo restores deleted pin; Redo deletes again
      await page.getByTestId('btn-undo').click();
      await expect(pinCards).toHaveCount(1);
      await expect(canvasPins).toHaveCount(1);

      await page.getByTestId('btn-redo').click();
      await expect(pinCards).toHaveCount(0);
      await expect(canvasPins).toHaveCount(0);

      // 7. Settings tab: displays all engines & tests missing API key without external network
      await page.getByTestId('ai-tab-settings').click();
      await expect(page.getByTestId('ai-engine-card-agy')).toContainText(
        'Antigravity CLI (agy)'
      );
      await expect(page.getByTestId('ai-engine-card-codex')).toContainText(
        'Codex CLI'
      );
      await expect(page.getByTestId('ai-engine-card-claude')).toContainText(
        'Claude Code CLI'
      );
      await expect(
        page.getByTestId('ai-engine-card-openai-compatible')
      ).toBeVisible();
      await expect(page.getByTestId('ai-engine-card-ollama')).toBeVisible();

      await page.getByTestId('ai-engine-card-openai-compatible').click();
      await page.getByTestId('ai-test-connection').click();
      await expect(
        page.getByTestId('ai-test-connection-result')
      ).toBeVisible();

      // 8. McpManagerModal displays Compact Profile instructions
      await page.getByTestId('btn-open-mcp-manager').click();
      const mcpModal = page.getByTestId('mcp-manager-modal');
      await expect(mcpModal).toBeVisible();
      const compactCard = page.getByTestId('mcp-compact-profile-card');
      await expect(compactCard).toContainText('--profile compact');
      await expect(compactCard).toContainText('VECTOR_MCP_PROFILE=compact');

      await page.getByTestId('chk-mcp-compact-profile').click();
      await expect(mcpModal).toContainText('?profile=compact');

      await mcpModal.locator('button[aria-label="关闭"]').click();
      await expect(mcpModal).toBeHidden();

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

  test('Electron Desktop: frameless titlebar, theme overlay, aiDetectClis, and Ctrl+I QuickAiPromptBar with mock OpenAI tool-call -> [一键撤回] & [保留]', async () => {
    const electronExe = resolveElectronExecutable();
    expect(existsSync(electronExe)).toBe(true);

    const desktopMainJs = path.join(
      MONOREPO_ROOT,
      'apps',
      'desktop',
      'dist',
      'main.js'
    );
    expect(existsSync(desktopMainJs)).toBe(true);

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-p5-electron-'));
    const tempLocalAppData = path.join(tmpDir, 'local-appdata');
    const tempAppData = path.join(tmpDir, 'appdata');
    const runtimeFile = path.join(tmpDir, 'runtime.json');
    await fs.mkdir(tempLocalAppData, { recursive: true });
    await fs.mkdir(tempAppData, { recursive: true });

    const mockServer = await startMockOpenAiServer();

    const electronApp = await electron.launch({
      executablePath: electronExe,
      args: [desktopMainJs],
      env: {
        ...process.env,
        LOCALAPPDATA: tempLocalAppData,
        APPDATA: tempAppData,
        VECTOR_RUNTIME_FILE: runtimeFile,
        VECTOR_DAEMON_PORT: '0',
        VECTOR_TEST_AUTO_CLOSE: '1',
      },
    });

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    try {
      const win = await electronApp.firstWindow();
      win.on('console', (msg) => {
        if (msg.type() === 'error') {
          consoleErrors.push(msg.text());
        }
      });
      win.on('pageerror', (err) => {
        pageErrors.push(err.message);
      });

      await win.waitForLoadState('domcontentloaded');
      await expect(win.getByTestId('infinite-canvas')).toBeVisible({
        timeout: 15_000,
      });
      await expect(win.getByTestId('badge-daemon-status')).toContainText(
        /MCP Live|MCP 实时同步/,
        { timeout: 10_000 }
      );

      // 1. Frameless titlebar layout & zero horizontal overflow
      const titlebar = win.getByTestId('vec-titlebar');
      await expect(titlebar).toHaveClass(/is-electron/);
      const noOverflow = await win.evaluate(() => {
        const tb = document.querySelector('.vec-titlebar');
        const bar = document.querySelector('.vec-topbar');
        return (
          Boolean(tb) &&
          tb!.scrollWidth <= tb!.clientWidth + 1 &&
          Boolean(bar) &&
          bar!.scrollWidth <= bar!.clientWidth + 1
        );
      });
      expect(noOverflow).toBe(true);

      // 2. Verify window.vectorElectron exposes AI & window control APIs + aiDetectClis()
      const apiReport = await win.evaluate(async () => {
        const api = (
          window as unknown as {
            vectorElectron?: Record<string, unknown>;
          }
        ).vectorElectron;
        if (!api) return { hasBridge: false, missing: ['vectorElectron'], clis: [] };
        const required = [
          'windowControl',
          'setTitleBarTheme',
          'onWindowMaximizedChanged',
          'aiGetConfig',
          'aiSaveConfig',
          'aiDetectClis',
          'aiTestConnection',
          'aiRunPrompt',
          'aiAbortRun',
          'onAiEvent',
        ];
        const missing = required.filter((k) => typeof api[k] !== 'function');
        const detectFn = api.aiDetectClis as () => Promise<
          Array<{
            id: string;
            displayName: string;
            installed: boolean;
            installCommand: string;
          }>
        >;
        const clis = typeof detectFn === 'function' ? await detectFn() : [];
        const setThemeFn = api.setTitleBarTheme as (
          theme: 'light' | 'dark'
        ) => Promise<boolean>;
        const themeDarkOk = await setThemeFn('dark');
        const themeLightOk = await setThemeFn('light');
        return {
          hasBridge: true,
          missing,
          clis,
          themeDarkOk,
          themeLightOk,
        };
      });

      expect(apiReport.hasBridge).toBe(true);
      expect(apiReport.missing).toEqual([]);
      expect(apiReport.themeDarkOk).toBe(true);
      expect(apiReport.themeLightOk).toBe(true);
      expect(apiReport.clis.map((c) => c.id)).toEqual(['agy', 'codex', 'claude']);
      for (const cli of apiReport.clis) {
        expect(typeof cli.installed).toBe('boolean');
        expect(cli.installCommand.length).toBeGreaterThan(0);
      }

      // Toggle UI theme dark -> light via button
      await win.getByTestId('btn-toggle-theme').click();
      expect(
        await win.evaluate(() =>
          document.documentElement.getAttribute('data-theme')
        )
      ).toBe('dark');
      await win.getByTestId('btn-toggle-theme').click();
      expect(
        await win.evaluate(() =>
          document.documentElement.getAttribute('data-theme')
        )
      ).toBe('light');

      // 3. Configure openai-compatible engine to point at local mock HTTP server & verify Test Connection
      await win.getByTestId('btn-toggle-ai-sidebar').click();
      const aiSidebar = win.getByTestId('ai-sidebar');
      await expect(aiSidebar).toBeVisible();
      await win.getByTestId('ai-tab-settings').click();
      await expect(win.getByTestId('ai-save-config')).toBeVisible({
        timeout: 10_000,
      });
      const openaiCard = win.getByTestId('ai-engine-card-openai-compatible');
      await openaiCard.click();
      await expect(openaiCard).toHaveClass(/is-active/);

      const providerInputs = aiSidebar.locator('input.vec-input');
      await expect(providerInputs).toHaveCount(3);
      await providerInputs.nth(0).fill(mockServer.baseUrl);
      await providerInputs.nth(1).fill('test-mock-api-key');
      await providerInputs.nth(2).fill('mock-gpt');

      await win.getByTestId('ai-save-config').click();
      await win.getByTestId('ai-test-connection').click();
      await expect(win.getByTestId('ai-test-connection-result')).toContainText(
        '连接成功',
        { timeout: 10_000 }
      );
      await win.getByTestId('btn-toggle-ai-sidebar').click();
      await expect(aiSidebar).toBeHidden();

      // 4. Draw & select a Rectangle on canvas
      await win.getByTestId('tool-rectangle').click();
      const canvas = win.getByTestId('infinite-canvas');
      const box = await canvas.boundingBox();
      expect(box).not.toBeNull();
      await win.mouse.move(box!.x + 140, box!.y + 120);
      await win.mouse.down();
      await win.mouse.move(box!.x + 280, box!.y + 220, { steps: 6 });
      await win.mouse.up();

      const layerRows = win.locator('[data-testid^="layer-row-"]');
      await expect(layerRows).toHaveCount(1);
      await expect(layerRows.first()).toContainText('Rectangle');

      // 5. Press Ctrl+I -> execute instruction -> tool call updates node -> [一键撤回] reverts cleanly
      await win.keyboard.press('Control+i');
      const quickBar = win.getByTestId('quick-ai-prompt-bar');
      await expect(quickBar).toBeVisible();
      await win.getByTestId('quick-ai-input').fill('将矩形圆角设为 16 并重命名');
      await win.getByTestId('quick-ai-input').press('Enter');

      await expect(layerRows.first()).toContainText('AI Updated Rect', {
        timeout: 15_000,
      });
      await expect(win.getByTestId('quick-ai-undo')).toBeVisible({
        timeout: 10_000,
      });
      await expect(win.getByTestId('quick-ai-keep')).toBeVisible();

      await win.getByTestId('quick-ai-undo').click();
      await expect(quickBar).toBeHidden();
      await expect(layerRows.first()).toContainText('Rectangle', {
        timeout: 10_000,
      });

      // 6. Press Ctrl+I again -> execute -> [保留] accepts cleanly
      await win.keyboard.press('Control+i');
      await expect(quickBar).toBeVisible();
      await win.getByTestId('quick-ai-input').fill('再次将矩形圆角设为 16');
      await win.getByTestId('quick-ai-input').press('Enter');

      await expect(layerRows.first()).toContainText('AI Updated Rect', {
        timeout: 15_000,
      });
      await expect(win.getByTestId('quick-ai-keep')).toBeVisible({
        timeout: 10_000,
      });
      await win.getByTestId('quick-ai-keep').click();
      await expect(quickBar).toBeHidden();
      await expect(layerRows.first()).toContainText('AI Updated Rect');

      expect(
        mockServer.requestLog.some(
          (r) => r.method === 'POST' && r.url.endsWith('/chat/completions')
        )
      ).toBe(true);
      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await electronApp.close().catch(() => {});
      await mockServer.close().catch(() => {});
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });
});
