import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  ClientDetectionResult,
  ClientRegistrationPreview,
  ClientRegistrationResult,
  ClientRevertResult,
  McpPresetProfile,
  McpServerConfig,
  McpServerHealth,
} from '@vector/mcp-client/node';
import {
  BUILTIN_PLUGIN_DIRS,
  DESKTOP_IPC_CHANNELS,
  createDesktopDaemonServer,
  createDesktopMcpClientManager,
  createDesktopPluginManager,
  registerDesktopIpcHandlers,
  toDaemonConnectionPayload,
  type DesktopCallToolResult,
  type DesktopPluginExecutionSummary,
  type DesktopPluginRecord,
  type McpClientStatePayload,
} from '../index.js';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(testDir, '..', '..');

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('@vector/desktop P3 MCP Client & Plugin Sandbox Host', () => {
  it('exposes all P3 IPC channels in preload.cjs and packages plugins in electron-builder.yml', async () => {
    const preloadSource = await fs.readFile(
      path.join(desktopRoot, 'dist', 'preload.cjs'),
      'utf8'
    );

    const expectedMethods = [
      'mcpClientListPresets',
      'mcpClientGetState',
      'mcpClientUpsertServer',
      'mcpClientRemoveServer',
      'mcpClientConnect',
      'mcpClientDisconnect',
      'mcpClientCallTool',
      'mcpClientDetectClients',
      'mcpClientPreviewRegistration',
      'mcpClientApplyRegistration',
      'mcpClientRevertRegistration',
      'pluginsList',
      'pluginsRun',
      'pluginsSetEnabled',
      'pluginsUninstall',
      'pluginsInstallFromDir',
    ];
    for (const method of expectedMethods) {
      expect(preloadSource).toContain(method);
    }

    const yml = await fs.readFile(path.join(desktopRoot, 'electron-builder.yml'), 'utf8');
    expect(yml).toContain('**/plugins/*/dist/**');
    expect(yml).toContain('**/plugins/*/vector-plugin.json');
    expect(yml).toContain('**/plugins/*/ui/**');
  });

  it('auto-installs all 5 built-in plugins wired to live VectorDaemonServer store and executes them via IPC', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-desktop-p3-plugins-'));
    tempDirs.push(tmpDir);

    const daemon = createDesktopDaemonServer({
      port: 0,
      runtimeFilePath: path.join(tmpDir, 'runtime.json'),
      writeDiscoveryFile: false,
    });
    const runtimeInfo = await daemon.start();
    const mcpClientManager = createDesktopMcpClientManager();
    const pluginManager = createDesktopPluginManager(daemon);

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

      const pickerDir = path.resolve(desktopRoot, '..', '..', 'plugins', 'geometric-composer');
      const mockDialog = {
        showOpenDialog: async () => ({ canceled: false, filePaths: [pickerDir] }),
        showSaveDialog: async () => ({ canceled: true, filePath: '' }),
      };

      registerDesktopIpcHandlers({
        ipcMain: mockIpcMain as never,
        dialog: mockDialog as never,
        getDaemonInfo: () => toDaemonConnectionPayload(runtimeInfo),
        mcpClientManager,
        pluginManager,
      });

      const listed = (await handlers.get(DESKTOP_IPC_CHANNELS.PLUGINS_LIST)!(
        {}
      )) as DesktopPluginRecord[];
      expect(listed.length).toBe(BUILTIN_PLUGIN_DIRS.length);
      expect(listed.map((p) => p.manifest.id).sort()).toEqual([
        'vector.batch-layer-ops',
        'vector.experimental-type-lab',
        'vector.geometric-composer',
        'vector.palette-extractor',
        'vector.svg-batch-bridge',
      ]);
      for (const rec of listed) {
        expect(typeof rec.uiHtml).toBe('string');
        expect(Array.isArray(rec.errorLog)).toBe(true);
      }

      const store = daemon.getStore();
      const initialVersion = store.getVersion();

      const runs: Array<{ pluginId: string; command: string; payload?: unknown }> = [
        { pluginId: 'vector.geometric-composer', command: 'rings', payload: { count: 4 } },
        { pluginId: 'vector.experimental-type-lab', command: 'wave', payload: { text: 'VECTOR' } },
        { pluginId: 'vector.palette-extractor', command: 'extract', payload: {} },
        { pluginId: 'vector.batch-layer-ops', command: 'rename', payload: { prefix: 'P3_' } },
        { pluginId: 'vector.svg-batch-bridge', command: 'prepare-export', payload: {} },
      ];

      for (const run of runs) {
        const res = (await handlers.get(DESKTOP_IPC_CHANNELS.PLUGINS_RUN)!(
          {},
          run.pluginId,
          run.command,
          run.payload
        )) as DesktopPluginExecutionSummary;
        expect(res.ok).toBe(true);
      }

      expect(store.getVersion()).toBeGreaterThan(initialVersion);

      // Disable -> run blocked -> re-enable (returns boolean matching ElectronPlatformBridge)
      const disabledResult = (await handlers.get(DESKTOP_IPC_CHANNELS.PLUGINS_SET_ENABLED)!(
        {},
        'vector.geometric-composer',
        false
      )) as boolean;
      expect(disabledResult).toBe(false);

      const blockedRun = (await handlers.get(DESKTOP_IPC_CHANNELS.PLUGINS_RUN)!(
        {},
        'vector.geometric-composer',
        'rings',
        {}
      )) as DesktopPluginExecutionSummary;
      expect(blockedRun.ok).toBe(false);
      expect(blockedRun.createdNodeIds).toEqual([]);
      expect(blockedRun.opCount).toBe(0);
      if (!blockedRun.ok) {
        expect(blockedRun.error.code).toBe('PLUGIN_DISABLED');
      }

      const enabledResult = (await handlers.get(DESKTOP_IPC_CHANNELS.PLUGINS_SET_ENABLED)!(
        {},
        'vector.geometric-composer',
        true
      )) as boolean;
      expect(enabledResult).toBe(true);

      // Uninstall & re-install via native folder picker fallback (no dirPath arg)
      const uninstalled = await handlers.get(DESKTOP_IPC_CHANNELS.PLUGINS_UNINSTALL)!(
        {},
        'vector.geometric-composer'
      );
      expect(uninstalled).toBe(true);

      const installedFromPicker = (await handlers.get(DESKTOP_IPC_CHANNELS.PLUGINS_INSTALL_DIR)!(
        {}
      )) as DesktopPluginRecord | null;
      expect(installedFromPicker?.manifest.id).toBe('vector.geometric-composer');
    } finally {
      await mcpClientManager.disconnectAll().catch(() => {});
      await daemon.stop();
    }
  });

  it('supports McpClientManager presets, live HTTP connect/callTool, PlatformBridge state snapshot, detectClients, and apply/revert registration', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-desktop-p3-mcp-'));
    tempDirs.push(tmpDir);

    const daemon = createDesktopDaemonServer({
      port: 0,
      runtimeFilePath: path.join(tmpDir, 'runtime.json'),
      writeDiscoveryFile: false,
    });
    const runtimeInfo = await daemon.start();
    const mcpClientManager = createDesktopMcpClientManager();
    const pluginManager = createDesktopPluginManager(daemon, { autoInstallBuiltins: false });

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
      const mockDialog = {
        showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
        showSaveDialog: async () => ({ canceled: true, filePath: '' }),
      };

      registerDesktopIpcHandlers({
        ipcMain: mockIpcMain as never,
        dialog: mockDialog as never,
        getDaemonInfo: () => toDaemonConnectionPayload(runtimeInfo),
        mcpClientManager,
        pluginManager,
      });

      const presets = (await handlers.get(DESKTOP_IPC_CHANNELS.MCP_CLIENT_LIST_PRESETS)!(
        {}
      )) as McpPresetProfile[];
      expect(presets.length).toBeGreaterThanOrEqual(4);
      expect(presets.some((p) => p.presetId === 'vector-local-stdio')).toBe(true);

      // Upsert returns McpServerConfig directly matching PlatformBridge
      const upserted = (await handlers.get(DESKTOP_IPC_CHANNELS.MCP_CLIENT_UPSERT_SERVER)!(
        {},
        {
          id: 'live-local-http',
          name: 'Live Local HTTP',
          transport: 'streamable_http',
          url: runtimeInfo.httpUrl,
          enabled: true,
        }
      )) as McpServerConfig;
      expect(upserted.id).toBe('live-local-http');
      expect(upserted.transport).toBe('streamable_http');

      const connected = (await handlers.get(DESKTOP_IPC_CHANNELS.MCP_CLIENT_CONNECT)!(
        {},
        'live-local-http'
      )) as McpServerHealth;
      expect(connected.status).toBe('connected');
      expect(connected.toolCount).toBeGreaterThan(0);

      // get-state returns McpClientStateSnapshot:
      // { servers, health: Record<id, McpServerHealth>, toolsByServer, resourcesByServer, auditLog }
      const state = (await handlers.get(DESKTOP_IPC_CHANNELS.MCP_CLIENT_GET_STATE)!(
        {}
      )) as McpClientStatePayload;
      expect(state.servers.length).toBe(1);
      expect(state.health['live-local-http']?.status).toBe('connected');
      expect(Array.isArray(state.toolsByServer['live-local-http'])).toBe(true);
      expect(state.toolsByServer['live-local-http']!.length).toBeGreaterThan(0);
      expect(Array.isArray(state.resourcesByServer['live-local-http'])).toBe(true);
      expect(state.auditLog.length).toBeGreaterThan(0);

      const toolRes = (await handlers.get(DESKTOP_IPC_CHANNELS.MCP_CLIENT_CALL_TOOL)!(
        {},
        'live-local-http',
        'get_document_info',
        {}
      )) as DesktopCallToolResult;
      expect(toolRes.ok).toBe(true);
      expect(toolRes.isError).toBe(false);
      expect(typeof toolRes.durationMs).toBe('number');
      expect(toolRes.content.length).toBeGreaterThan(0);

      // Error tool call returns structured { ok: false, isError: true, durationMs, error }
      const badToolRes = (await handlers.get(DESKTOP_IPC_CHANNELS.MCP_CLIENT_CALL_TOOL)!(
        {},
        'missing-server',
        'get_document_info',
        {}
      )) as DesktopCallToolResult;
      expect(badToolRes.ok).toBe(false);
      expect(badToolRes.isError).toBe(true);
      expect(typeof badToolRes.durationMs).toBe('number');
      expect(typeof badToolRes.error).toBe('string');

      const disconnected = (await handlers.get(DESKTOP_IPC_CHANNELS.MCP_CLIENT_DISCONNECT)!(
        {},
        'live-local-http'
      )) as McpServerHealth;
      expect(disconnected.status).toBe('disconnected');

      const afterDisconnectState = (await handlers.get(
        DESKTOP_IPC_CHANNELS.MCP_CLIENT_GET_STATE
      )!({})) as McpClientStatePayload;
      expect(afterDisconnectState.toolsByServer['live-local-http']).toBeUndefined();

      const removed = await handlers.get(DESKTOP_IPC_CHANNELS.MCP_CLIENT_REMOVE_SERVER)!(
        {},
        'live-local-http'
      );
      expect(removed).toBe(true);

      // Client detection & safe preview -> apply (confirmed: false/true) -> 1-arg revert(clientId)
      const fakeHome = path.join(tmpDir, 'home');
      const fakeAppData = path.join(tmpDir, 'appdata');
      const fakeLocalAppData = path.join(tmpDir, 'localappdata');
      const claudeDir = path.join(fakeAppData, 'Claude');
      await fs.mkdir(claudeDir, { recursive: true });
      const claudeConfigPath = path.join(claudeDir, 'claude_desktop_config.json');
      await fs.writeFile(
        claudeConfigPath,
        JSON.stringify({ mcpServers: { existing: { command: 'echo', args: ['hi'] } } }, null, 2),
        'utf8'
      );

      const pathOverrides = {
        platform: 'win32' as const,
        homeDir: fakeHome,
        appDataDir: fakeAppData,
        localAppDataDir: fakeLocalAppData,
        pathEntries: [],
      };

      const detected = (await handlers.get(DESKTOP_IPC_CHANNELS.MCP_CLIENT_DETECT_CLIENTS)!(
        {},
        pathOverrides
      )) as ClientDetectionResult[];
      expect(detected.length).toBe(5);
      const claude = detected.find((d) => d.clientId === 'claude-desktop');
      expect(claude?.installed).toBe(true);
      expect(claude?.existingServerNames).toContain('existing');

      const regEntry = {
        serverKey: 'vector',
        transport: 'streamable_http' as const,
        url: runtimeInfo.httpUrl,
      };

      const preview = (await handlers.get(DESKTOP_IPC_CHANNELS.MCP_CLIENT_PREVIEW_REG)!(
        {},
        'claude-desktop',
        regEntry,
        pathOverrides
      )) as ClientRegistrationPreview;
      expect(preview.valid).toBe(true);
      expect(preview.preservedServers).toContain('existing');

      // Boolean confirmed=false returns applied:false without throwing
      const unconfirmed = (await handlers.get(DESKTOP_IPC_CHANNELS.MCP_CLIENT_APPLY_REG)!(
        {},
        'claude-desktop',
        regEntry,
        false
      )) as ClientRegistrationResult & { error?: string };
      expect(unconfirmed.applied).toBe(false);
      expect(unconfirmed.error).toBeTruthy();

      const applied = (await handlers.get(DESKTOP_IPC_CHANNELS.MCP_CLIENT_APPLY_REG)!(
        {},
        'claude-desktop',
        regEntry,
        { ...pathOverrides, confirmed: true }
      )) as ClientRegistrationResult;
      expect(applied.applied).toBe(true);
      expect(applied.backupPath).toBeTruthy();

      // 1-arg revert using clientId recorded by apply-reg (ElectronPlatformBridge contract)
      const revertedByClientId = (await handlers.get(
        DESKTOP_IPC_CHANNELS.MCP_CLIENT_REVERT_REG
      )!({}, 'claude-desktop')) as ClientRevertResult;
      expect(revertedByClientId.reverted).toBe(true);
      expect(revertedByClientId.targetPath).toBe(claudeConfigPath);
    } finally {
      await mcpClientManager.disconnectAll().catch(() => {});
      await daemon.stop();
    }
  });
});
