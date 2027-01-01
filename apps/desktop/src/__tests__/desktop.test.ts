import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DESKTOP_EVENT_CHANNELS,
  DESKTOP_IPC_CHANNELS,
  atomicWriteFile,
  createDesktopDaemonServer,
  createDesktopWindowOptions,
  getTitleBarOverlayOptions,
  registerDesktopIpcHandlers,
  resolveDesktopWindowTarget,
  resolveUnpackedAssetPath,
  toDaemonConnectionPayload,
} from '../index.js';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(testDir, '..', '..');
const monorepoRoot = path.resolve(desktopRoot, '..', '..');

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('@vector/desktop shell', () => {
  it('resolves monorepo dev assets cleanly via resolveUnpackedAssetPath', () => {
    const webIndex = resolveUnpackedAssetPath('apps/web/dist-web/index.html');
    expect(webIndex).toBe(path.join(monorepoRoot, 'apps', 'web', 'dist-web', 'index.html'));

    const mcpPkg = resolveUnpackedAssetPath('packages/mcp-server/package.json');
    expect(mcpPkg).toBe(path.join(monorepoRoot, 'packages', 'mcp-server', 'package.json'));
  });

  it('resolves packaged Electron assets via process.resourcesPath / app.asar.unpacked', () => {
    const fakeResources = path.join('C:', 'Program Files', 'Vector', 'resources');
    const expectedUnpacked = path.join(
      fakeResources,
      'app.asar.unpacked',
      'packages',
      'mcp-server',
      'dist',
      'cli-stdio.js'
    );

    const resolved = resolveUnpackedAssetPath('packages/mcp-server/dist/cli-stdio.js', {
      isPackaged: true,
      resourcesPath: fakeResources,
      existsSync: (candidate) => candidate === expectedUnpacked,
    });
    expect(resolved).toBe(expectedUnpacked);

    const fallbackUnpacked = resolveUnpackedAssetPath('node_modules/@napi-rs/canvas/index.js', {
      isPackaged: true,
      resourcesPath: fakeResources,
      existsSync: () => false,
    });
    expect(fallbackUnpacked).toBe(
      path.join(fakeResources, 'app.asar.unpacked', 'node_modules', '@napi-rs', 'canvas', 'index.js')
    );
  });

  it('builds dist/main.js and dist/preload.cjs artifacts matching PlatformBridge preload API', async () => {
    const distMainPath = path.join(desktopRoot, 'dist', 'main.js');
    const distPreloadPath = path.join(desktopRoot, 'dist', 'preload.cjs');

    const mainStat = await fs.stat(distMainPath);
    const preloadStat = await fs.stat(distPreloadPath);
    expect(mainStat.isFile()).toBe(true);
    expect(preloadStat.isFile()).toBe(true);

    const preloadSource = await fs.readFile(distPreloadPath, 'utf8');
    expect(preloadSource).toContain("contextBridge.exposeInMainWorld('vectorElectron'");
    expect(preloadSource).toContain("ipcRenderer.invoke('vector:open-project')");
    expect(preloadSource).toContain("ipcRenderer.invoke('vector:save-project'");
    expect(preloadSource).toContain("ipcRenderer.invoke('vector:import-svg')");
    expect(preloadSource).toContain("ipcRenderer.invoke('vector:export-file'");
    expect(preloadSource).toContain("ipcRenderer.invoke('vector:list-fonts')");
    expect(preloadSource).toContain("ipcRenderer.invoke('vector:get-daemon')");

    // P5 Frameless window & multi-engine AI preload bindings
    const p5Methods = [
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
    for (const method of p5Methods) {
      expect(preloadSource).toContain(method);
    }
    expect(preloadSource).toContain("ipcRenderer.invoke('vector:window:control'");
    expect(preloadSource).toContain("ipcRenderer.invoke('vector:window:set-titlebar-theme'");
    expect(preloadSource).toContain("ipcRenderer.invoke('vector:ai:get-config'");
    expect(preloadSource).toContain("ipcRenderer.invoke('vector:ai:save-config'");
    expect(preloadSource).toContain("ipcRenderer.invoke('vector:ai:detect-clis'");
    expect(preloadSource).toContain("ipcRenderer.invoke('vector:ai:test-connection'");
    expect(preloadSource).toContain("ipcRenderer.invoke('vector:ai:run-prompt'");
    expect(preloadSource).toContain("ipcRenderer.invoke('vector:ai:abort-run'");
    expect(preloadSource).toContain("ipcRenderer.on('vector:ai:event'");
    expect(preloadSource).toContain("ipcRenderer.on('vector:window:maximized-changed'");

    // T5 Native Clipboard preload bindings & full IPC channel parity
    expect(preloadSource).toContain('clipboardWriteImage');
    expect(preloadSource).toContain('clipboardWriteText');
    expect(preloadSource).toContain("ipcRenderer.invoke('vector:clipboard:write-image'");
    expect(preloadSource).toContain("ipcRenderer.invoke('vector:clipboard:write-text'");
    for (const channel of Object.values(DESKTOP_IPC_CHANNELS)) {
      expect(preloadSource).toContain(channel);
    }
  });

  it('includes mandatory appId, productName, brand icons, Windows targets, and asarUnpack rules in electron-builder.yml', async () => {
    const ymlPath = path.join(desktopRoot, 'electron-builder.yml');
    const yml = await fs.readFile(ymlPath, 'utf8');

    expect(yml).toContain('appId: com.bezira.studio');
    expect(yml).toContain('productName: Bezira');
    expect(yml).toContain('asar: true');
    expect(yml).toContain('nsis');
    expect(yml).toContain('portable');
    expect(yml).toContain('icon: build/icon.ico');
    expect(yml).toContain('installerIcon: build/icon.ico');
    expect(yml).toContain('uninstallerIcon: build/icon.ico');
    expect(yml).toContain('from: build/icon.png');
    expect(yml).toContain('to: build/icon.png');

    // Verify generated 256x256 PNG and multi-size ICO assets on disk
    const pngBytes = await fs.readFile(path.join(desktopRoot, 'build', 'icon.png'));
    expect(Array.from(pngBytes.subarray(0, 8))).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
    expect(pngBytes.readUInt32BE(16)).toBe(256);
    expect(pngBytes.readUInt32BE(20)).toBe(256);

    const icoBytes = await fs.readFile(path.join(desktopRoot, 'build', 'icon.ico'));
    expect(icoBytes.readUInt16LE(0)).toBe(0);
    expect(icoBytes.readUInt16LE(2)).toBe(1);
    const frameCount = icoBytes.readUInt16LE(4);
    expect(frameCount).toBe(7);
    const sizes: number[] = [];
    for (let i = 0; i < frameCount; i += 1) {
      const w = icoBytes.readUInt8(6 + i * 16);
      sizes.push(w === 0 ? 256 : w);
    }
    expect(sizes).toEqual([16, 24, 32, 48, 64, 128, 256]);

    const requiredUnpackRules = [
      '**/*.node',
      '**/*.wasm',
      '**/packages/mcp-server/dist/**',
      '**/node_modules/@napi-rs/**',
      '**/node_modules/sharp/**',
      '**/node_modules/pathkit-wasm/**',
      '**/node_modules/quickjs-emscripten/**',
    ];
    for (const rule of requiredUnpackRules) {
      expect(yml).toContain(rule);
    }
  });

  it('registers all 6 IPC handlers and performs atomic file I/O, font scan, and daemon info lookup', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-desktop-test-'));
    tempDirs.push(tmpDir);

    const sampleProjectPath = path.join(tmpDir, 'sample.gfxproj');
    const sampleSvgPath = path.join(tmpDir, 'sample.svg');
    const savedProjectPath = path.join(tmpDir, 'saved.gfxproj');
    const exportedPngPath = path.join(tmpDir, 'exported.png');
    await fs.writeFile(sampleProjectPath, new Uint8Array([0x50, 0x4b, 0x03, 0x04]));
    await fs.writeFile(sampleSvgPath, '<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8');

    const runtimeFile = path.join(tmpDir, 'runtime.json');
    const daemon = createDesktopDaemonServer({
      port: 0,
      runtimeFilePath: runtimeFile,
      writeDiscoveryFile: true,
    });
    const runtimeInfo = await daemon.start();

    try {
      const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();
      const mockIpcMain = {
        handle: (channel: string, listener: (...args: unknown[]) => Promise<unknown>) => {
          handlers.set(channel, listener);
        },
        removeHandler: (channel: string) => {
          handlers.delete(channel);
        },
      };

      const openQueue = [
        { canceled: false, filePaths: [sampleProjectPath] },
        { canceled: false, filePaths: [sampleSvgPath] },
      ];
      const saveQueue = [
        { canceled: false, filePath: savedProjectPath },
        { canceled: false, filePath: exportedPngPath },
      ];

      const mockDialog = {
        showOpenDialog: async () => openQueue.shift() ?? { canceled: true, filePaths: [] },
        showSaveDialog: async () => saveQueue.shift() ?? { canceled: true, filePath: '' },
      };

      registerDesktopIpcHandlers({
        ipcMain: mockIpcMain as never,
        dialog: mockDialog as never,
        getDaemonInfo: () => toDaemonConnectionPayload(runtimeInfo),
      });

      expect(Array.from(handlers.keys()).sort()).toEqual(
        Object.values(DESKTOP_IPC_CHANNELS).sort()
      );

      const openedProj = (await handlers.get(DESKTOP_IPC_CHANNELS.OPEN_PROJECT)!({})) as {
        fileName: string;
        bytes: Uint8Array;
      };
      expect(openedProj.fileName).toBe('sample.gfxproj');
      expect(Array.from(openedProj.bytes)).toEqual([0x50, 0x4b, 0x03, 0x04]);

      const savedOk = await handlers.get(DESKTOP_IPC_CHANNELS.SAVE_PROJECT)!(
        {},
        'saved',
        new Uint8Array([1, 2, 3])
      );
      expect(savedOk).toBe(true);
      expect(Array.from(await fs.readFile(savedProjectPath))).toEqual([1, 2, 3]);

      const openedSvg = (await handlers.get(DESKTOP_IPC_CHANNELS.IMPORT_SVG)!({})) as {
        fileName: string;
        content: string;
      };
      expect(openedSvg.fileName).toBe('sample.svg');
      expect(openedSvg.content).toContain('<svg');

      const exportedOk = await handlers.get(DESKTOP_IPC_CHANNELS.EXPORT_FILE)!(
        {},
        'exported.png',
        new Uint8Array([9, 8, 7]),
        'image/png'
      );
      expect(exportedOk).toBe(true);
      expect(Array.from(await fs.readFile(exportedPngPath))).toEqual([9, 8, 7]);

      const fonts = (await handlers.get(DESKTOP_IPC_CHANNELS.LIST_FONTS)!({})) as string[];
      expect(Array.isArray(fonts)).toBe(true);
      expect(fonts.length).toBeGreaterThan(0);

      const daemonPayload = (await handlers.get(DESKTOP_IPC_CHANNELS.GET_DAEMON)!({})) as {
        wsUrl: string;
        httpUrl?: string;
        token?: string;
        activeDocId?: string;
      };
      expect(daemonPayload.wsUrl).toBe(runtimeInfo.wsUrl);
      expect(daemonPayload.httpUrl).toBe(runtimeInfo.httpUrl);
      expect(daemonPayload.token).toBe(runtimeInfo.token);
      expect(daemonPayload.activeDocId).toBe(runtimeInfo.activeDocId);

      // Verify atomicWriteFile overwrites cleanly without leaving .tmp files
      const atomicPath = path.join(tmpDir, 'atomic.txt');
      await atomicWriteFile(atomicPath, 'v1');
      await atomicWriteFile(atomicPath, 'v2');
      expect(await fs.readFile(atomicPath, 'utf8')).toBe('v2');
      const dirEntries = await fs.readdir(tmpDir);
      expect(dirEntries.some((name) => name.endsWith('.tmp'))).toBe(false);
    } finally {
      await daemon.stop();
    }
  });

  it('configures frameless commercial BrowserWindow defaults and resolves dev vs packaged web target', () => {
    const winOpts = createDesktopWindowOptions();
    expect(winOpts.width).toBe(1440);
    expect(winOpts.height).toBe(900);
    expect(winOpts.minWidth).toBe(1024);
    expect(winOpts.minHeight).toBe(680);
    expect(winOpts.titleBarStyle).toBe('hidden');
    expect(winOpts.titleBarOverlay).toEqual(getTitleBarOverlayOptions('light'));
    expect(getTitleBarOverlayOptions('light')).toEqual({
      color: '#ffffff',
      symbolColor: '#111827',
      height: 38,
    });
    expect(getTitleBarOverlayOptions('dark')).toEqual({
      color: '#212228',
      symbolColor: '#f1f3f7',
      height: 38,
    });
    expect(winOpts.icon).toBe(path.join(desktopRoot, 'build', 'icon.png'));
    expect(winOpts.webPreferences?.contextIsolation).toBe(true);
    expect(winOpts.webPreferences?.nodeIntegration).toBe(false);
    expect(winOpts.webPreferences?.sandbox).toBe(false);
    expect(winOpts.webPreferences?.preload).toMatch(/preload\.cjs$/);

    // Packaged mode resolves icon from <resourcesPath>/build/icon.png when present
    const fakePackResources = path.join('C:', 'Vector', 'resources');
    const packagedIcon = path.join(fakePackResources, 'build', 'icon.png');
    const packagedWinOpts = createDesktopWindowOptions(undefined, {
      isPackaged: true,
      resourcesPath: fakePackResources,
      existsSync: (p) => p === packagedIcon,
    });
    expect(packagedWinOpts.icon).toBe(packagedIcon);

    const missingIconOpts = createDesktopWindowOptions(undefined, {
      isPackaged: true,
      resourcesPath: fakePackResources,
      existsSync: () => false,
    });
    expect(missingIconOpts.icon).toBeUndefined();

    expect(DESKTOP_EVENT_CHANNELS.AI_EVENT).toBe('vector:ai:event');
    expect(DESKTOP_EVENT_CHANNELS.WINDOW_MAXIMIZED_CHANGED).toBe(
      'vector:window:maximized-changed'
    );

    const devTarget = resolveDesktopWindowTarget({
      VECTOR_DEV_URL: 'http://127.0.0.1:5173',
    });
    expect(devTarget).toEqual({ type: 'url', target: 'http://127.0.0.1:5173' });

    const prodTarget = resolveDesktopWindowTarget({});
    expect(prodTarget.type).toBe('file');
    expect(prodTarget.target).toMatch(/index\.html$/);

    // Regression: packaged extraResources places web bundle at resources/web/index.html
    // (outside app.asar.unpacked), which must take precedence over non-existent app.asar.unpacked fallback
    const fakeResources = path.join('C:', 'Vector', 'resources');
    const packagedWebHtml = path.join(fakeResources, 'web', 'index.html');
    const packagedTarget = resolveDesktopWindowTarget(
      {},
      {
        isPackaged: true,
        resourcesPath: fakeResources,
        existsSync: (p) => p === packagedWebHtml,
      }
    );
    expect(packagedTarget).toEqual({ type: 'file', target: packagedWebHtml });
  });

  it('supports recent docs, WAL crash recovery replay, native image import, and multi-format export IPC', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-desktop-p4-'));
    tempDirs.push(tmpDir);

    const recoveryDir = path.join(tmpDir, 'recovery');
    const backupDir = path.join(tmpDir, 'backups');
    const recentPath = path.join(tmpDir, 'recent.json');
    const imgPath = path.join(tmpDir, 'photo.png');
    const savedDirectPath = path.join(tmpDir, 'direct.gfxproj');
    const exportedSvgPath = path.join(tmpDir, 'formatted.svg');
    await fs.writeFile(imgPath, new Uint8Array([0x89, 0x50, 0x4e, 0x47]));

    const { RecentDocsStore, WalRecoveryStore, AutoBackupStore } = await import(
      '@vector/storage/node'
    );
    const { createBaseNodeFields, createEmptyDocument, createNodeId } =
      await import('@vector/core-doc');

    const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();
    const mockIpcMain = {
      handle: (channel: string, listener: (...args: unknown[]) => Promise<unknown>) => {
        handlers.set(channel, listener);
      },
      removeHandler: (channel: string) => {
        handlers.delete(channel);
      },
    };
    const mockDialog = {
      showOpenDialog: async () => ({ canceled: false, filePaths: [imgPath] }),
      showSaveDialog: async () => ({ canceled: false, filePath: exportedSvgPath }),
    };

    registerDesktopIpcHandlers({
      ipcMain: mockIpcMain as never,
      dialog: mockDialog as never,
      getDaemonInfo: () => null,
      recentDocsStore: new RecentDocsStore(recentPath),
      recoveryDir,
      walRecoveryStore: new WalRecoveryStore(recoveryDir),
      autoBackupStore: new AutoBackupStore(backupDir),
    });

    // 1. Direct save-to-path + recent docs list
    const directRes = (await handlers.get(DESKTOP_IPC_CHANNELS.SAVE_PROJECT_TO_PATH)!(
      {},
      'direct.gfxproj',
      new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
      savedDirectPath
    )) as { ok: boolean; filePath?: string };
    expect(directRes.ok).toBe(true);
    expect(directRes.filePath).toBe(path.resolve(savedDirectPath));
    // Allow async recent docs write to flush
    await new Promise((r) => setTimeout(r, 40));
    const recent = (await handlers.get(DESKTOP_IPC_CHANNELS.GET_RECENT_DOCS)!({})) as Array<{
      filePath: string;
    }>;
    expect(recent.some((item) => item.filePath === path.resolve(savedDirectPath))).toBe(true);

    // 2. Native image import
    const imgPayload = (await handlers.get(DESKTOP_IPC_CHANNELS.IMPORT_IMAGE)!({})) as {
      fileName: string;
      mimeType?: string;
      bytes: Uint8Array;
    };
    expect(imgPayload.fileName).toBe('photo.png');
    expect(imgPayload.mimeType).toBe('image/png');
    expect(imgPayload.bytes.byteLength).toBe(4);

    // 3. WAL + AutoBackup crash recovery roundtrip
    const doc = createEmptyDocument('Crash Test');
    const backupOk = await handlers.get(DESKTOP_IPC_CHANNELS.BACKUP_CREATE)!({}, doc);
    expect(backupOk).toBe(true);

    const rectId = createNodeId();
    const tx = {
      txId: 'tx_crash_1',
      actor: 'human',
      label: 'Add Unsaved Rect',
      ops: [
        {
          op: 'create_node',
          parentId: doc.activePageId,
          node: {
            ...createBaseNodeFields('SHAPE', {
              id: rectId,
              name: 'Recovered Rect',
              parentId: doc.activePageId,
              transform: [1, 0, 0, 1, 10, 20],
              size: { width: 100, height: 80 },
            }),
            shapeKind: 'RECTANGLE',
          },
        },
      ],
    };
    expect(await handlers.get(DESKTOP_IPC_CHANNELS.WAL_APPEND_TX)!({}, doc.id, tx)).toBe(true);

    const candidates = (await handlers.get(DESKTOP_IPC_CHANNELS.RECOVERY_CHECK)!({})) as Array<{
      docId: string;
      walTxCount: number;
      hasBackup: boolean;
    }>;
    expect(candidates.some((c) => c.docId === doc.id && c.walTxCount === 1 && c.hasBackup)).toBe(true);

    const restored = (await handlers.get(DESKTOP_IPC_CHANNELS.RECOVERY_RESTORE)!({}, doc.id)) as {
      ok: boolean;
      document?: { nodes: Record<string, unknown> };
      replayedCount?: number;
    };
    expect(restored.ok).toBe(true);
    expect(restored.replayedCount).toBe(1);
    expect(restored.document?.nodes[rectId]).toBeDefined();

    // 4. Multi-format export IPC (SVG)
    const expRes = (await handlers.get(DESKTOP_IPC_CHANNELS.EXPORT_FORMAT)!(
      {},
      {
        doc: restored.document,
        fileName: 'formatted.svg',
        format: 'SVG',
      }
    )) as { ok: boolean; filePath?: string; warnings: string[] };
    expect(expRes.ok).toBe(true);
    expect(expRes.filePath).toBe(exportedSvgPath);
    const svgText = await fs.readFile(exportedSvgPath, 'utf8');
    expect(svgText).toContain('<svg');
  });

  it('supports frameless window control and titleBarOverlay theme IPC handlers safely', async () => {
    const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();
    const mockIpcMain = {
      handle: (channel: string, listener: (...args: unknown[]) => Promise<unknown>) => {
        handlers.set(channel, listener);
      },
      removeHandler: (channel: string) => {
        handlers.delete(channel);
      },
    };
    const mockDialog = {
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
      showSaveDialog: async () => ({ canceled: true, filePath: '' }),
    };

    let maximized = false;
    let minimizedCount = 0;
    let closedCount = 0;
    let destroyed = false;
    const overlayCalls: Array<{ color: string; symbolColor: string; height: number }> = [];

    const mockWindow = {
      minimize: () => {
        minimizedCount += 1;
      },
      maximize: () => {
        maximized = true;
      },
      unmaximize: () => {
        maximized = false;
      },
      close: () => {
        closedCount += 1;
      },
      isMaximized: () => maximized,
      isDestroyed: () => destroyed,
      setTitleBarOverlay: (opts: { color: string; symbolColor: string; height: number }) => {
        overlayCalls.push(opts);
      },
    };

    registerDesktopIpcHandlers({
      ipcMain: mockIpcMain as never,
      dialog: mockDialog as never,
      getWindow: () => (destroyed ? null : (mockWindow as never)),
      getDaemonInfo: () => null,
    });

    expect(
      await handlers.get(DESKTOP_IPC_CHANNELS.WINDOW_CONTROL)!({}, 'isMaximized')
    ).toBe(false);
    expect(
      await handlers.get(DESKTOP_IPC_CHANNELS.WINDOW_CONTROL)!({}, 'maximize')
    ).toBe(true);
    expect(
      await handlers.get(DESKTOP_IPC_CHANNELS.WINDOW_CONTROL)!({}, 'isMaximized')
    ).toBe(true);
    expect(
      await handlers.get(DESKTOP_IPC_CHANNELS.WINDOW_CONTROL)!({}, 'maximize')
    ).toBe(false);
    expect(
      await handlers.get(DESKTOP_IPC_CHANNELS.WINDOW_CONTROL)!({}, 'minimize')
    ).toBe(true);
    expect(minimizedCount).toBe(1);
    expect(
      await handlers.get(DESKTOP_IPC_CHANNELS.WINDOW_CONTROL)!({}, 'close')
    ).toBe(true);
    expect(closedCount).toBe(1);

    expect(
      await handlers.get(DESKTOP_IPC_CHANNELS.WINDOW_SET_TITLEBAR_THEME)!({}, 'dark')
    ).toBe(true);
    expect(
      await handlers.get(DESKTOP_IPC_CHANNELS.WINDOW_SET_TITLEBAR_THEME)!({}, 'light')
    ).toBe(true);
    expect(overlayCalls).toEqual([
      { color: '#212228', symbolColor: '#f1f3f7', height: 38 },
      { color: '#ffffff', symbolColor: '#111827', height: 38 },
    ]);

    destroyed = true;
    expect(
      await handlers.get(DESKTOP_IPC_CHANNELS.WINDOW_CONTROL)!({}, 'minimize')
    ).toBe(false);
    expect(
      await handlers.get(DESKTOP_IPC_CHANNELS.WINDOW_SET_TITLEBAR_THEME)!({}, 'dark')
    ).toBe(false);
  });

  it('supports clipboard image and text IPC handlers with input validation', async () => {
    const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();
    const mockIpcMain = {
      handle: (channel: string, listener: (...args: unknown[]) => Promise<unknown>) => {
        handlers.set(channel, listener);
      },
      removeHandler: (channel: string) => {
        handlers.delete(channel);
      },
    };
    const mockDialog = {
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
      showSaveDialog: async () => ({ canceled: true, filePath: '' }),
    };

    const writtenImages: unknown[] = [];
    const writtenTexts: string[] = [];
    let forceEmptyImage = false;

    const mockClipboard = {
      writeImage: (img: unknown) => {
        writtenImages.push(img);
      },
      writeText: (text: string) => {
        writtenTexts.push(text);
      },
    };
    const mockNativeImage = {
      createFromBuffer: (buf: Buffer) => ({
        byteLength: buf.byteLength,
        isEmpty: () => forceEmptyImage,
      }),
    };

    registerDesktopIpcHandlers({
      ipcMain: mockIpcMain as never,
      dialog: mockDialog as never,
      clipboard: mockClipboard as never,
      nativeImage: mockNativeImage as never,
      getDaemonInfo: () => null,
    });

    const writeImageHandler = handlers.get(DESKTOP_IPC_CHANNELS.CLIPBOARD_WRITE_IMAGE)!;
    const writeTextHandler = handlers.get(DESKTOP_IPC_CHANNELS.CLIPBOARD_WRITE_TEXT)!;

    // Valid PNG bytes succeed
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(await writeImageHandler({}, pngBytes)).toBe(true);
    expect(writtenImages).toHaveLength(1);
    expect((writtenImages[0] as { byteLength: number }).byteLength).toBe(8);

    // Invalid / empty byte inputs fail cleanly
    expect(await writeImageHandler({}, new Uint8Array(0))).toBe(false);
    expect(await writeImageHandler({}, null)).toBe(false);
    expect(await writeImageHandler({}, 'not-bytes')).toBe(false);

    // Empty decoded nativeImage fails cleanly
    forceEmptyImage = true;
    expect(await writeImageHandler({}, pngBytes)).toBe(false);
    expect(writtenImages).toHaveLength(1);

    // Valid text succeeds, non-string fails
    expect(await writeTextHandler({}, '<svg xmlns="http://www.w3.org/2000/svg"/>')).toBe(true);
    expect(writtenTexts).toEqual(['<svg xmlns="http://www.w3.org/2000/svg"/>']);
    expect(await writeTextHandler({}, 12345)).toBe(false);
    expect(await writeTextHandler({}, null)).toBe(false);

    // Electron 45 W3C clipboard.write([new ClipboardItem(...)]) path
    const w3cItems: unknown[] = [];
    class FakeClipboardItem {
      readonly items: Record<string, unknown>;
      constructor(items: Record<string, unknown>) {
        this.items = items;
      }
    }
    registerDesktopIpcHandlers({
      ipcMain: mockIpcMain as never,
      dialog: mockDialog as never,
      clipboard: {
        write: async (items: unknown[]) => {
          w3cItems.push(...items);
        },
        writeText: async (text: string) => {
          writtenTexts.push(text);
        },
      } as never,
      ClipboardItem: FakeClipboardItem as never,
      nativeImage: {
        createFromBuffer: (buf: Buffer) => ({
          isEmpty: () => false,
          toPNG: () => buf,
        }),
      },
      getDaemonInfo: () => null,
    });
    const w3cWriteImage = handlers.get(DESKTOP_IPC_CHANNELS.CLIPBOARD_WRITE_IMAGE)!;
    const w3cWriteText = handlers.get(DESKTOP_IPC_CHANNELS.CLIPBOARD_WRITE_TEXT)!;
    expect(await w3cWriteImage({}, pngBytes)).toBe(true);
    expect(w3cItems).toHaveLength(1);
    expect((w3cItems[0] as FakeClipboardItem).items['image/png']).toBeInstanceOf(Blob);
    expect(await w3cWriteText({}, 'electron-45-text')).toBe(true);
    expect(writtenTexts).toContain('electron-45-text');
  });
});
