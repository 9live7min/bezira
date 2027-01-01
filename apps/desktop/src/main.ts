import * as crypto from 'node:crypto';
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type {
  BrowserWindow as ElectronBrowserWindow,
  BrowserWindowConstructorOptions,
  Dialog,
  FileFilter,
  IpcMain,
  IpcMainInvokeEvent,
} from 'electron';
import {
  createEmptyDocument,
  DocumentStore,
  type DocumentState,
  type NodeId,
  type Transaction,
} from '@vector/core-doc';
import {
  exportNodesToFormat,
  type ExportFormat,
  type PdfPrintOptions,
} from '@vector/io/node';
import {
  AutoBackupStore,
  getVectorAppDataDir,
  RecentDocsStore,
  WalRecoveryStore,
  type RecentDocEntry,
} from '@vector/storage/node';
import {
  McpClientManager,
  applyClientRegistration,
  detectLocalClients,
  listMcpPresets,
  previewClientRegistration,
  revertClientRegistration,
  type ClientDetectionResult,
  type ClientPathOverrides,
  type ClientRegistrationApplyOptions,
  type ClientRegistrationEntry,
  type ClientRegistrationPreview,
  type ClientRegistrationResult,
  type ClientRevertResult,
  type ExternalMcpClientId,
  type McpCallAuditEntry,
  type McpCallToolResult,
  type McpPresetProfile,
  type McpResourceInfo,
  type McpServerConfig,
  type McpServerHealth,
  type McpToolInfo,
} from '@vector/mcp-client/node';
import {
  VectorDaemonServer,
  type McpBackend,
  type RuntimeDiscoveryInfo,
  type VectorDaemonServerOptions,
} from '@vector/mcp-server';
import {
  PluginManager,
  type PluginErrorLogEntry,
  type PluginExecutionResult,
  type PluginManagerOptions,
  type PluginRecord,
} from '@vector/plugin-sdk';
import type { FontRegistry } from '@vector/typography';
import {
  AiSynergyHost,
  type AiCliDetectionInfo,
  type AiHostConfig,
  type AiRunPromptRequest,
  type AiStreamEvent,
  type AiTestConnectionResult,
  type DeepPartial,
} from './ai-host.js';
import { resolveUnpackedAssetPath } from './assets.js';

export const DESKTOP_IPC_CHANNELS = {
  OPEN_PROJECT: 'vector:open-project',
  OPEN_PROJECT_BY_PATH: 'vector:open-project-by-path',
  SAVE_PROJECT: 'vector:save-project',
  SAVE_PROJECT_TO_PATH: 'vector:save-project-to-path',
  IMPORT_SVG: 'vector:import-svg',
  IMPORT_IMAGE: 'vector:import-image',
  IMPORT_PDF: 'vector:import-pdf',
  IMPORT_JSON: 'vector:import-json',
  EXPORT_FILE: 'vector:export-file',
  EXPORT_FORMAT: 'vector:export-format',
  LIST_FONTS: 'vector:list-fonts',
  GET_DAEMON: 'vector:get-daemon',

  // P4: Recent Docs & WAL Crash Recovery IPC
  GET_RECENT_DOCS: 'vector:recent-docs:list',
  CLEAR_RECENT_DOCS: 'vector:recent-docs:clear',
  WAL_APPEND_TX: 'vector:recovery:wal-append',
  WAL_CLEAR: 'vector:recovery:wal-clear',
  BACKUP_CREATE: 'vector:recovery:backup-create',
  RECOVERY_CHECK: 'vector:recovery:check',
  RECOVERY_RESTORE: 'vector:recovery:restore',
  RECOVERY_DISCARD: 'vector:recovery:discard',

  // P3: MCP Client IPC
  MCP_CLIENT_LIST_PRESETS: 'vector:mcp-client:list-presets',
  MCP_CLIENT_GET_STATE: 'vector:mcp-client:get-state',
  MCP_CLIENT_UPSERT_SERVER: 'vector:mcp-client:upsert-server',
  MCP_CLIENT_REMOVE_SERVER: 'vector:mcp-client:remove-server',
  MCP_CLIENT_CONNECT: 'vector:mcp-client:connect',
  MCP_CLIENT_DISCONNECT: 'vector:mcp-client:disconnect',
  MCP_CLIENT_CALL_TOOL: 'vector:mcp-client:call-tool',
  MCP_CLIENT_DETECT_CLIENTS: 'vector:mcp-client:detect-clients',
  MCP_CLIENT_PREVIEW_REG: 'vector:mcp-client:preview-reg',
  MCP_CLIENT_APPLY_REG: 'vector:mcp-client:apply-reg',
  MCP_CLIENT_REVERT_REG: 'vector:mcp-client:revert-reg',

  // P3: Plugin Sandbox IPC
  PLUGINS_LIST: 'vector:plugins:list',
  PLUGINS_RUN: 'vector:plugins:run',
  PLUGINS_SET_ENABLED: 'vector:plugins:set-enabled',
  PLUGINS_UNINSTALL: 'vector:plugins:uninstall',
  PLUGINS_INSTALL_DIR: 'vector:plugins:install-dir',

  // P5: Frameless Window & Multi-Engine AI Synergy Host IPC
  WINDOW_CONTROL: 'vector:window:control',
  WINDOW_SET_TITLEBAR_THEME: 'vector:window:set-titlebar-theme',
  AI_GET_CONFIG: 'vector:ai:get-config',
  AI_SAVE_CONFIG: 'vector:ai:save-config',
  AI_DETECT_CLIS: 'vector:ai:detect-clis',
  AI_TEST_CONNECTION: 'vector:ai:test-connection',
  AI_RUN_PROMPT: 'vector:ai:run-prompt',
  AI_ABORT_RUN: 'vector:ai:abort-run',

  // T5: Native Clipboard IPC
  CLIPBOARD_WRITE_IMAGE: 'vector:clipboard:write-image',
  CLIPBOARD_WRITE_TEXT: 'vector:clipboard:write-text',
} as const;

export const DESKTOP_EVENT_CHANNELS = {
  AI_EVENT: 'vector:ai:event',
  WINDOW_MAXIMIZED_CHANGED: 'vector:window:maximized-changed',
} as const;

export type DesktopWindowControlAction =
  | 'minimize'
  | 'maximize'
  | 'close'
  | 'isMaximized';

export type DesktopTitleBarTheme = 'light' | 'dark';

export const BUILTIN_PLUGIN_DIRS = [
  'geometric-composer',
  'experimental-type-lab',
  'palette-extractor',
  'batch-layer-ops',
  'svg-batch-bridge',
] as const;

export interface DaemonConnectionPayload {
  wsUrl: string;
  httpUrl?: string;
  token?: string;
  activeDocId?: string;
  stdioScriptPath?: string;
}

export interface OpenedBinaryFilePayload {
  fileName: string;
  filePath?: string;
  mimeType?: string;
  bytes: Uint8Array;
}

export interface OpenedTextFilePayload {
  fileName: string;
  filePath?: string;
  content: string;
}

export interface SaveProjectResultPayload {
  ok: boolean;
  filePath?: string;
}

export interface ExportFormatRequestPayload {
  doc: DocumentState;
  fileName: string;
  format: ExportFormat;
  pageId?: NodeId;
  nodeIds?: NodeId[];
  scale?: number;
  dpi?: number;
  quality?: number;
  transparent?: boolean;
  includeBackground?: boolean;
  optimizeSvg?: boolean;
  assetsBase64?: Record<string, string>;
  printOptions?: PdfPrintOptions;
}

export interface ExportFormatResultPayload {
  ok: boolean;
  filePath?: string;
  mimeType?: string;
  warnings: string[];
  error?: string;
}

export interface RecoveryCandidatePayload {
  docId: string;
  title: string;
  walTxCount: number;
  hasBackup: boolean;
  updatedAt: string;
}

export interface RecoveryRestorePayload {
  ok: boolean;
  document?: DocumentState;
  assetsBase64?: Record<string, string>;
  replayedCount?: number;
  error?: string;
}

export interface DesktopWindowTarget {
  type: 'url' | 'file';
  target: string;
}

export interface McpClientStatePayload {
  servers: McpServerConfig[];
  health: Record<string, McpServerHealth>;
  toolsByServer: Record<string, McpToolInfo[]>;
  resourcesByServer: Record<string, McpResourceInfo[]>;
  auditLog: McpCallAuditEntry[];
}

export interface DesktopCallToolResult extends McpCallToolResult {
  ok: boolean;
  isError: boolean;
  durationMs: number;
  error?: string;
}

export interface DesktopPluginRecord extends PluginRecord {
  uiHtml?: string;
  errorLog: PluginErrorLogEntry[];
}

export type DesktopPluginExecutionSummary =
  | Extract<PluginExecutionResult, { ok: true }>
  | (Extract<PluginExecutionResult, { ok: false }> & {
      createdNodeIds: string[];
      modifiedNodeIds: string[];
      deletedNodeIds: string[];
      opCount: number;
    });

export interface DesktopNativeImageLike {
  isEmpty?: () => boolean;
  toPNG?: () => Buffer;
}

export interface DesktopClipboardApi {
  writeImage?: (image: DesktopNativeImageLike) => void | Promise<void>;
  write?: (data: Electron.ClipboardItem[]) => Promise<void>;
  writeText: (text: string) => void | Promise<void>;
}

export interface DesktopNativeImageApi {
  createFromBuffer: (buffer: Buffer) => DesktopNativeImageLike;
}

export interface DesktopIpcDeps {
  ipcMain: Pick<IpcMain, 'handle' | 'removeHandler'>;
  dialog: Pick<Dialog, 'showOpenDialog' | 'showSaveDialog'>;
  clipboard?: DesktopClipboardApi;
  ClipboardItem?: typeof import('electron').ClipboardItem;
  nativeImage?: DesktopNativeImageApi;
  getWindow?: () => ElectronBrowserWindow | null;
  getDaemonInfo: () => DaemonConnectionPayload | null;
  getDaemonRuntimeInfo?: () => RuntimeDiscoveryInfo | null;
  getMcpBackend?: () => McpBackend | null;
  aiHost?: AiSynergyHost;
  loadFontRegistry?: () => Promise<Pick<FontRegistry, 'scanWindowsSystemFonts' | 'listAvailableFonts'>>;
  mcpClientManager?: McpClientManager;
  pluginManager?: PluginManager;
  store?: DocumentStore;
  recentDocsStore?: RecentDocsStore;
  walRecoveryStore?: WalRecoveryStore;
  autoBackupStore?: AutoBackupStore;
  recoveryDir?: string;
}

const DEFAULT_FALLBACK_FONTS = [
  'Inter',
  'Segoe UI',
  'Microsoft YaHei',
  'SimHei',
  'Arial',
  'Consolas',
  'Times New Roman',
  'Georgia',
];

function getCurrentDir(): string {
  return path.dirname(fileURLToPath(import.meta.url));
}

export async function atomicWriteFile(
  targetPath: string,
  data: Uint8Array | string
): Promise<void> {
  const resolved = path.resolve(targetPath);
  const dir = path.dirname(resolved);
  await fs.mkdir(dir, { recursive: true });

  const suffix = `${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const tmpPath = `${resolved}.${suffix}`;

  try {
    if (typeof data === 'string') {
      await fs.writeFile(tmpPath, data, 'utf8');
    } else {
      await fs.writeFile(tmpPath, data);
    }
    await fs.rename(tmpPath, resolved);
  } catch (err) {
    try {
      await fs.unlink(tmpPath);
    } catch {
      // Ignore temp cleanup errors
    }
    throw err;
  }
}

export async function loadDefaultFontRegistry(): Promise<FontRegistry> {
  try {
    const mod = (await import('@vector/typography')) as typeof import('@vector/typography');
    return mod.defaultFontRegistry;
  } catch {
    const req = createRequire(import.meta.url);
    try {
      const mcpEntry = req.resolve('@vector/mcp-server');
      const mcpReq = createRequire(mcpEntry);
      const typographyPath = mcpReq.resolve('@vector/typography');
      const mod = (await import(pathToFileURL(typographyPath).href)) as typeof import('@vector/typography');
      return mod.defaultFontRegistry;
    } catch {
      const fallbackPath = resolveUnpackedAssetPath('packages/typography/dist/index.js');
      const mod = (await import(pathToFileURL(fallbackPath).href)) as typeof import('@vector/typography');
      return mod.defaultFontRegistry;
    }
  }
}

export function buildExportFilters(fileName: string, mimeType: string): FileFilter[] {
  const extFromName = path.extname(fileName).replace(/^\./, '').toLowerCase();
  const mimeMap: Record<string, { name: string; extensions: string[] }> = {
    'image/svg+xml': { name: 'SVG Image', extensions: ['svg'] },
    'image/png': { name: 'PNG Image', extensions: ['png'] },
    'image/jpeg': { name: 'JPEG Image', extensions: ['jpg', 'jpeg'] },
    'image/webp': { name: 'WebP Image', extensions: ['webp'] },
    'application/pdf': { name: 'PDF Document', extensions: ['pdf'] },
    'application/json': { name: 'JSON File', extensions: ['json'] },
    'text/css': { name: 'CSS Stylesheet', extensions: ['css'] },
    'text/html': { name: 'HTML Document', extensions: ['html', 'htm'] },
  };

  const filters: FileFilter[] = [];
  const normalizedMime = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  const mapped = mimeMap[normalizedMime];
  if (mapped) {
    filters.push(mapped);
  } else if (extFromName) {
    filters.push({
      name: `${extFromName.toUpperCase()} File`,
      extensions: [extFromName],
    });
  }
  filters.push({ name: 'All Files', extensions: ['*'] });
  return filters;
}

export function resolveDesktopWindowTarget(
  env: Record<string, string | undefined> = process.env,
  assetOptions?: Parameters<typeof resolveUnpackedAssetPath>[1]
): DesktopWindowTarget {
  const devUrl = env.VECTOR_DEV_URL?.trim();
  if (devUrl) {
    return { type: 'url', target: devUrl };
  }

  const existsFn = assetOptions?.existsSync ?? fsSync.existsSync;
  const packagedResourcesIndex = resolveUnpackedAssetPath(
    'web/index.html',
    assetOptions
  );
  if (existsFn(packagedResourcesIndex)) {
    return { type: 'file', target: packagedResourcesIndex };
  }

  const unpackedWebIndex = resolveUnpackedAssetPath(
    'apps/web/dist-web/index.html',
    assetOptions
  );
  return { type: 'file', target: unpackedWebIndex };
}

export function getTitleBarOverlayOptions(
  theme: DesktopTitleBarTheme = 'light'
): { color: string; symbolColor: string; height: number } {
  if (theme === 'dark') {
    return {
      color: '#212228',
      symbolColor: '#f1f3f7',
      height: 38,
    };
  }
  return {
    color: '#ffffff',
    symbolColor: '#111827',
    height: 38,
  };
}

export function createDesktopWindowOptions(
  preloadPath: string = path.join(getCurrentDir(), 'preload.cjs'),
  assetOptions?: Parameters<typeof resolveUnpackedAssetPath>[1]
): BrowserWindowConstructorOptions {
  const iconPath = resolveUnpackedAssetPath('build/icon.png', assetOptions);
  const existsFn = assetOptions?.existsSync ?? fsSync.existsSync;
  return {
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    title: 'Bezira',
    backgroundColor: '#e8ebf0',
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: getTitleBarOverlayOptions('light'),
    ...(existsFn(iconPath) ? { icon: iconPath } : {}),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  };
}

export function parseConfiguredDaemonPort(
  env: Record<string, string | undefined> = process.env
): number {
  const raw = env.VECTOR_DAEMON_PORT?.trim();
  if (!raw) return 0;
  const parsed = Number(raw);
  if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535) {
    return parsed;
  }
  return 0;
}

export function createDesktopDaemonServer(
  options: VectorDaemonServerOptions = {},
  env: Record<string, string | undefined> = process.env
): VectorDaemonServer {
  return new VectorDaemonServer({
    host: '127.0.0.1',
    port: options.port ?? parseConfiguredDaemonPort(env),
    writeDiscoveryFile: options.writeDiscoveryFile ?? true,
    ...options,
  });
}

export function toDaemonConnectionPayload(
  info: RuntimeDiscoveryInfo | null
): DaemonConnectionPayload | null {
  if (!info) return null;
  return {
    wsUrl: info.wsUrl,
    httpUrl: info.httpUrl,
    token: info.token,
    activeDocId: info.activeDocId,
    stdioScriptPath: resolveUnpackedAssetPath('packages/mcp-server/dist/cli-stdio.js'),
  };
}

export function createDesktopMcpClientManager(): McpClientManager {
  return new McpClientManager({
    clientName: 'vector-desktop-mcp-client',
    clientVersion: '0.1.0',
  });
}

export function installBuiltinPlugins(
  pluginManager: PluginManager,
  pluginDirs: readonly string[] = BUILTIN_PLUGIN_DIRS
): PluginRecord[] {
  const installed: PluginRecord[] = [];
  for (const dirName of pluginDirs) {
    const resolvedDir = resolveUnpackedAssetPath(`plugins/${dirName}`);
    const manifestPath = path.join(resolvedDir, 'vector-plugin.json');
    if (!fsSync.existsSync(manifestPath)) {
      continue;
    }
    try {
      const record = pluginManager.installFromDirectory(resolvedDir);
      installed.push(record);
    } catch (err) {
      console.warn(`[vector-desktop] Failed to install built-in plugin "${dirName}":`, err);
    }
  }
  return installed;
}

export function createDesktopPluginManager(
  daemon: VectorDaemonServer | null,
  options: Partial<Omit<PluginManagerOptions, 'store'>> & {
    store?: DocumentStore;
    autoInstallBuiltins?: boolean;
  } = {}
): PluginManager {
  const fallbackStore =
    options.store ?? new DocumentStore(createEmptyDocument());

  let fallbackSelection: string[] = [];

  const pluginManager = new PluginManager({
    store: fallbackStore,
    getStore:
      options.getStore ??
      (() => (daemon ? daemon.getStore() : fallbackStore)),
    getSelection:
      options.getSelection ??
      (() => (daemon ? daemon.getSelection() : [...fallbackSelection])),
    setSelection:
      options.setSelection ??
      ((ids) => {
        if (daemon) {
          void daemon.setSelection(ids).catch(() => {});
        } else {
          fallbackSelection = [...ids];
        }
      }),
    onExport: options.onExport,
    defaultTimeoutMs: options.defaultTimeoutMs,
    defaultMemoryLimitBytes: options.defaultMemoryLimitBytes,
    defaultMaxStackSizeBytes: options.defaultMaxStackSizeBytes,
    defaultMaxOps: options.defaultMaxOps,
  });

  if (options.autoInstallBuiltins !== false) {
    installBuiltinPlugins(pluginManager);
  }

  return pluginManager;
}

function resolveStdioConfigPaths(config: McpServerConfig): McpServerConfig {
  if (config.transport !== 'stdio' || !Array.isArray(config.args)) {
    return config;
  }
  const normalizedArgs = config.args.map((arg) => {
    if (arg === 'packages/mcp-server/dist/cli-stdio.js') {
      return resolveUnpackedAssetPath(arg);
    }
    return arg;
  });
  return {
    ...config,
    args: normalizedArgs,
  };
}

export function registerDesktopIpcHandlers(deps: DesktopIpcDeps): void {
  const { ipcMain, dialog, getWindow, getDaemonInfo } = deps;
  const fontLoader = deps.loadFontRegistry ?? loadDefaultFontRegistry;
  const mcpClientManager = deps.mcpClientManager ?? createDesktopMcpClientManager();
  const pluginManager =
    deps.pluginManager ??
    new PluginManager({
      store: deps.store ?? new DocumentStore(createEmptyDocument()),
    });

  const recentDocsStore = deps.recentDocsStore ?? new RecentDocsStore();
  const recoveryDir =
    deps.recoveryDir ?? path.join(getVectorAppDataDir(), 'recovery');
  const walRecoveryStore =
    deps.walRecoveryStore ?? new WalRecoveryStore(recoveryDir);
  const autoBackupStore = deps.autoBackupStore ?? new AutoBackupStore();
  const aiHost =
    deps.aiHost ??
    new AiSynergyHost({
      getBackend: deps.getMcpBackend,
      getDaemonInfo:
        deps.getDaemonRuntimeInfo ??
        (() => {
          const info = getDaemonInfo();
          if (!info || !info.httpUrl) return null;
          return {
            pid: process.pid,
            wsUrl: info.wsUrl,
            httpUrl: info.httpUrl,
            token: info.token ?? '',
            activeDocId: info.activeDocId ?? '',
            openDocs: [],
            updatedAt: new Date().toISOString(),
          };
        }),
      getStdioScriptPath: () =>
        resolveUnpackedAssetPath('packages/mcp-server/dist/cli-stdio.js'),
      emitEvent: (event: AiStreamEvent) => {
        const win = getWindow?.() ?? null;
        if (
          win &&
          !(typeof win.isDestroyed === 'function' && win.isDestroyed()) &&
          win.webContents &&
          typeof win.webContents.send === 'function'
        ) {
          win.webContents.send(DESKTOP_EVENT_CHANNELS.AI_EVENT, event);
        }
      },
    });

  const toolsByServer = new Map<string, McpToolInfo[]>();
  const resourcesByServer = new Map<string, McpResourceInfo[]>();
  const lastBackupByClient = new Map<
    ExternalMcpClientId,
    { backupPath?: string; targetPath: string }
  >();

  const toPluginRecordWithUi = (rec: PluginRecord): DesktopPluginRecord => {
    const uiHtml = pluginManager.getPluginUiHtml(rec.manifest.id);
    const errorLog = [...pluginManager.getPluginErrors(rec.manifest.id)];
    return {
      ...rec,
      ...(uiHtml !== undefined ? { uiHtml } : {}),
      errorLog,
    };
  };

  const channels = Object.values(DESKTOP_IPC_CHANNELS);
  for (const ch of channels) {
    ipcMain.removeHandler(ch);
  }

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.OPEN_PROJECT,
    async (): Promise<OpenedBinaryFilePayload | null> => {
      const win = getWindow?.() ?? null;
      const openOptions = {
        title: 'Open Bezira Project',
        filters: [
          { name: 'Bezira Project', extensions: ['gfxproj'] },
          { name: 'All Files', extensions: ['*'] },
        ],
        properties: ['openFile'] as Array<'openFile'>,
      };
      const result = win
        ? await dialog.showOpenDialog(win, openOptions)
        : await dialog.showOpenDialog(openOptions);

      if (result.canceled || result.filePaths.length === 0) {
        return null;
      }

      const filePath = result.filePaths[0]!;
      const bytes = new Uint8Array(await fs.readFile(filePath));
      const fileName = path.basename(filePath);
      void recentDocsStore
        .add({
          filePath,
          docId: fileName,
          title: fileName.replace(/\.gfxproj$/i, ''),
        })
        .catch(() => {});
      return {
        fileName,
        filePath,
        bytes,
      };
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.OPEN_PROJECT_BY_PATH,
    async (
      _event: IpcMainInvokeEvent,
      filePath: string
    ): Promise<OpenedBinaryFilePayload | null> => {
      if (!filePath || typeof filePath !== 'string') return null;
      const resolved = path.resolve(filePath);
      const bytes = new Uint8Array(await fs.readFile(resolved));
      const fileName = path.basename(resolved);
      void recentDocsStore
        .add({
          filePath: resolved,
          docId: fileName,
          title: fileName.replace(/\.gfxproj$/i, ''),
        })
        .catch(() => {});
      return {
        fileName,
        filePath: resolved,
        bytes,
      };
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.SAVE_PROJECT,
    async (
      _event: IpcMainInvokeEvent,
      fileName: string,
      bytes: Uint8Array
    ): Promise<boolean> => {
      const win = getWindow?.() ?? null;
      const baseName = path.basename(fileName || 'vector-project.gfxproj');
      const defaultPath = baseName.toLowerCase().endsWith('.gfxproj')
        ? baseName
        : `${baseName}.gfxproj`;

      const saveOptions = {
        title: 'Save Bezira Project',
        defaultPath,
        filters: [
          { name: 'Bezira Project', extensions: ['gfxproj'] },
          { name: 'All Files', extensions: ['*'] },
        ],
      };

      const result = win
        ? await dialog.showSaveDialog(win, saveOptions)
        : await dialog.showSaveDialog(saveOptions);

      if (result.canceled || !result.filePath) {
        return false;
      }

      const payload = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      await atomicWriteFile(result.filePath, payload);
      const savedName = path.basename(result.filePath);
      void recentDocsStore
        .add({
          filePath: result.filePath,
          docId: savedName,
          title: savedName.replace(/\.gfxproj$/i, ''),
        })
        .catch(() => {});
      return true;
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.SAVE_PROJECT_TO_PATH,
    async (
      _event: IpcMainInvokeEvent,
      fileName: string,
      bytes: Uint8Array,
      existingPath?: string
    ): Promise<SaveProjectResultPayload> => {
      const payload = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      let targetPath =
        typeof existingPath === 'string' && existingPath.trim().length > 0
          ? path.resolve(existingPath)
          : '';

      if (!targetPath) {
        const win = getWindow?.() ?? null;
        const baseName = path.basename(fileName || 'vector-project.gfxproj');
        const defaultPath = baseName.toLowerCase().endsWith('.gfxproj')
          ? baseName
          : `${baseName}.gfxproj`;
        const saveOptions = {
          title: 'Save Bezira Project',
          defaultPath,
          filters: [
            { name: 'Bezira Project', extensions: ['gfxproj'] },
            { name: 'All Files', extensions: ['*'] },
          ],
        };
        const result = win
          ? await dialog.showSaveDialog(win, saveOptions)
          : await dialog.showSaveDialog(saveOptions);
        if (result.canceled || !result.filePath) {
          return { ok: false };
        }
        targetPath = result.filePath;
      }

      await atomicWriteFile(targetPath, payload);
      const savedName = path.basename(targetPath);
      void recentDocsStore
        .add({
          filePath: targetPath,
          docId: savedName,
          title: savedName.replace(/\.gfxproj$/i, ''),
        })
        .catch(() => {});
      return { ok: true, filePath: targetPath };
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.IMPORT_SVG,
    async (): Promise<OpenedTextFilePayload | null> => {
      const win = getWindow?.() ?? null;
      const openOptions = {
        title: 'Import SVG File',
        filters: [
          { name: 'SVG Files', extensions: ['svg'] },
          { name: 'All Files', extensions: ['*'] },
        ],
        properties: ['openFile'] as Array<'openFile'>,
      };
      const result = win
        ? await dialog.showOpenDialog(win, openOptions)
        : await dialog.showOpenDialog(openOptions);

      if (result.canceled || result.filePaths.length === 0) {
        return null;
      }

      const filePath = result.filePaths[0]!;
      const content = await fs.readFile(filePath, 'utf8');
      return {
        fileName: path.basename(filePath),
        filePath,
        content,
      };
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.IMPORT_IMAGE,
    async (): Promise<OpenedBinaryFilePayload | null> => {
      const win = getWindow?.() ?? null;
      const openOptions = {
        title: 'Import Image',
        filters: [
          { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] },
          { name: 'All Files', extensions: ['*'] },
        ],
        properties: ['openFile'] as Array<'openFile'>,
      };
      const result = win
        ? await dialog.showOpenDialog(win, openOptions)
        : await dialog.showOpenDialog(openOptions);

      if (result.canceled || result.filePaths.length === 0) {
        return null;
      }

      const filePath = result.filePaths[0]!;
      const ext = path.extname(filePath).toLowerCase();
      const mimeType =
        ext === '.jpg' || ext === '.jpeg'
          ? 'image/jpeg'
          : ext === '.webp'
            ? 'image/webp'
            : ext === '.gif'
              ? 'image/gif'
              : 'image/png';
      const bytes = new Uint8Array(await fs.readFile(filePath));
      return {
        fileName: path.basename(filePath),
        filePath,
        mimeType,
        bytes,
      };
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.IMPORT_PDF,
    async (): Promise<OpenedBinaryFilePayload | null> => {
      const win = getWindow?.() ?? null;
      const openOptions = {
        title: 'Import PDF File',
        filters: [
          { name: 'PDF Documents', extensions: ['pdf'] },
          { name: 'All Files', extensions: ['*'] },
        ],
        properties: ['openFile'] as Array<'openFile'>,
      };
      const result = win
        ? await dialog.showOpenDialog(win, openOptions)
        : await dialog.showOpenDialog(openOptions);

      if (result.canceled || result.filePaths.length === 0) {
        return null;
      }

      const filePath = result.filePaths[0]!;
      const bytes = new Uint8Array(await fs.readFile(filePath));
      return {
        fileName: path.basename(filePath),
        filePath,
        mimeType: 'application/pdf',
        bytes,
      };
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.IMPORT_JSON,
    async (): Promise<OpenedTextFilePayload | null> => {
      const win = getWindow?.() ?? null;
      const openOptions = {
        title: 'Import JSON File',
        filters: [
          { name: 'JSON Files', extensions: ['json'] },
          { name: 'All Files', extensions: ['*'] },
        ],
        properties: ['openFile'] as Array<'openFile'>,
      };
      const result = win
        ? await dialog.showOpenDialog(win, openOptions)
        : await dialog.showOpenDialog(openOptions);

      if (result.canceled || result.filePaths.length === 0) {
        return null;
      }

      const filePath = result.filePaths[0]!;
      const content = await fs.readFile(filePath, 'utf8');
      return {
        fileName: path.basename(filePath),
        filePath,
        content,
      };
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.EXPORT_FILE,
    async (
      _event: IpcMainInvokeEvent,
      fileName: string,
      data: Uint8Array | string,
      mimeType: string
    ): Promise<boolean> => {
      const win = getWindow?.() ?? null;
      const safeName = path.basename(fileName || 'export');
      const saveOptions = {
        title: 'Export File',
        defaultPath: safeName,
        filters: buildExportFilters(safeName, mimeType || 'application/octet-stream'),
      };

      const result = win
        ? await dialog.showSaveDialog(win, saveOptions)
        : await dialog.showSaveDialog(saveOptions);

      if (result.canceled || !result.filePath) {
        return false;
      }

      const payload =
        typeof data === 'string'
          ? data
          : data instanceof Uint8Array
            ? data
            : new Uint8Array(data);
      await atomicWriteFile(result.filePath, payload);
      return true;
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.EXPORT_FORMAT,
    async (
      _event: IpcMainInvokeEvent,
      req: ExportFormatRequestPayload
    ): Promise<ExportFormatResultPayload> => {
      try {
        const assets: Record<string, Uint8Array> = {};
        if (req.assetsBase64) {
          for (const [assetId, b64] of Object.entries(req.assetsBase64)) {
            if (typeof b64 === 'string' && b64.length > 0) {
              assets[assetId] = new Uint8Array(Buffer.from(b64, 'base64'));
            }
          }
        }
        // Lazily load any system fonts referenced by TEXT nodes so headless PNG/PDF/SVG
        // exports render the exact installed font rather than falling back to default metrics.
        try {
          const registry = await fontLoader();
          const usedFamilies = new Set<string>();
          for (const n of Object.values(req.doc.nodes)) {
            if (n.type === 'TEXT') {
              for (const r of n.runs) {
                if (r.fontFamily) usedFamilies.add(r.fontFamily);
              }
            }
          }
          if (usedFamilies.size > 0 && 'ensureFamilyLoaded' in registry && typeof registry.ensureFamilyLoaded === 'function') {
            for (const fam of usedFamilies) {
              await registry.ensureFamilyLoaded(fam).catch(() => {});
            }
          }
        } catch {
          // Non-fatal: continue export with fallback metrics if font scan fails
        }
        const exported = await exportNodesToFormat(req.doc, {
          format: req.format,
          ...(req.pageId ? { pageId: req.pageId } : {}),
          ...(req.nodeIds && req.nodeIds.length > 0 ? { nodeIds: req.nodeIds } : {}),
          ...(req.scale !== undefined ? { scale: req.scale } : {}),
          ...(req.dpi !== undefined ? { dpi: req.dpi } : {}),
          ...(req.quality !== undefined ? { quality: req.quality } : {}),
          ...(req.transparent !== undefined ? { transparent: req.transparent } : {}),
          ...(req.includeBackground !== undefined
            ? { includeBackground: req.includeBackground }
            : {}),
          ...(req.optimizeSvg !== undefined ? { optimizeSvg: req.optimizeSvg } : {}),
          ...(Object.keys(assets).length > 0 ? { assets } : {}),
          ...(req.printOptions ? { printOptions: req.printOptions } : {}),
        });

        const win = getWindow?.() ?? null;
        const safeName = path.basename(req.fileName || `export.${req.format.toLowerCase()}`);
        const saveOptions = {
          title: `Export ${req.format}`,
          defaultPath: safeName,
          filters: buildExportFilters(safeName, exported.mimeType),
        };
        const result = win
          ? await dialog.showSaveDialog(win, saveOptions)
          : await dialog.showSaveDialog(saveOptions);

        if (result.canceled || !result.filePath) {
          return { ok: false, warnings: exported.warnings };
        }

        await atomicWriteFile(result.filePath, exported.bytes);
        return {
          ok: true,
          filePath: result.filePath,
          mimeType: exported.mimeType,
          warnings: exported.warnings,
        };
      } catch (err) {
        return {
          ok: false,
          warnings: [],
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }
  );

  // P4: Recent Docs & WAL Crash Recovery IPC handlers
  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.GET_RECENT_DOCS,
    async (): Promise<RecentDocEntry[]> => {
      try {
        return await recentDocsStore.list();
      } catch {
        return [];
      }
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.CLEAR_RECENT_DOCS,
    async (): Promise<boolean> => {
      try {
        await recentDocsStore.clear();
        return true;
      } catch {
        return false;
      }
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.WAL_APPEND_TX,
    async (
      _event: IpcMainInvokeEvent,
      docId: string,
      tx: Transaction
    ): Promise<boolean> => {
      try {
        if (!docId || !tx) return false;
        await walRecoveryStore.appendTransaction(docId, tx);
        return true;
      } catch {
        return false;
      }
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.WAL_CLEAR,
    async (_event: IpcMainInvokeEvent, docId: string): Promise<boolean> => {
      try {
        if (!docId) return false;
        await walRecoveryStore.clear(docId);
        return true;
      } catch {
        return false;
      }
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.BACKUP_CREATE,
    async (
      _event: IpcMainInvokeEvent,
      doc: DocumentState,
      assetsBase64?: Record<string, string>
    ): Promise<boolean> => {
      try {
        if (!doc || !doc.id) return false;
        const assets: Record<string, Uint8Array> = {};
        if (assetsBase64) {
          for (const [k, v] of Object.entries(assetsBase64)) {
            if (typeof v === 'string' && v.length > 0) {
              assets[k] = new Uint8Array(Buffer.from(v, 'base64'));
            }
          }
        }
        await autoBackupStore.createBackup(doc, {
          ...(Object.keys(assets).length > 0 ? { assets } : {}),
        });
        return true;
      } catch {
        return false;
      }
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.RECOVERY_CHECK,
    async (): Promise<RecoveryCandidatePayload[]> => {
      try {
        let entries: string[] = [];
        try {
          entries = await fs.readdir(recoveryDir);
        } catch {
          return [];
        }
        const candidates: RecoveryCandidatePayload[] = [];
        for (const name of entries) {
          if (!name.endsWith('.wal.ndjson')) continue;
          const docId = name.replace(/\.wal\.ndjson$/, '');
          const replay = await walRecoveryStore.replay(docId).catch(() => ({
            transactions: [],
            discardedTrailingLine: false,
          }));
          if (replay.transactions.length === 0) continue;
          const backups = await autoBackupStore.listBackups(docId).catch(() => []);
          const walPath = walRecoveryStore.getWalPath(docId);
          const st = await fs.stat(walPath).catch(() => null);
          candidates.push({
            docId,
            title: docId,
            walTxCount: replay.transactions.length,
            hasBackup: backups.length > 0,
            updatedAt: st ? st.mtime.toISOString() : new Date().toISOString(),
          });
        }
        return candidates.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      } catch {
        return [];
      }
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.RECOVERY_RESTORE,
    async (
      _event: IpcMainInvokeEvent,
      docId: string
    ): Promise<RecoveryRestorePayload> => {
      try {
        const backups = await autoBackupStore.listBackups(docId).catch(() => []);
        let baseDoc: DocumentState = createEmptyDocument('Recovered Document');
        const assetsBase64: Record<string, string> = {};
        if (backups.length > 0) {
          const loaded = await autoBackupStore.restoreBackup(backups[0]!.backupPath);
          baseDoc = loaded.document;
          for (const [aid, bytes] of Object.entries(loaded.assets)) {
            assetsBase64[aid] = Buffer.from(bytes).toString('base64');
          }
        }
        const store = new DocumentStore(baseDoc);
        const replay = await walRecoveryStore.replay(docId);
        let replayedCount = 0;
        for (const tx of replay.transactions) {
          const res = store.dispatch({ ...tx, conflictPolicy: 'FORCE' });
          if (res.ok) replayedCount += 1;
        }
        await walRecoveryStore.clear(docId).catch(() => {});
        return {
          ok: true,
          document: store.getState(),
          assetsBase64,
          replayedCount,
        };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.RECOVERY_DISCARD,
    async (_event: IpcMainInvokeEvent, docId: string): Promise<boolean> => {
      try {
        await walRecoveryStore.clear(docId);
        return true;
      } catch {
        return false;
      }
    }
  );

  ipcMain.handle(DESKTOP_IPC_CHANNELS.LIST_FONTS, async (): Promise<string[]> => {
    const families = new Set<string>();
    const rawExtRe = /\.(ttf|otf|ttc|woff2?)$/i;
    try {
      const registry = await fontLoader();
      const scanned = await registry.scanWindowsSystemFonts({ load: false });
      for (const item of scanned) {
        const realFamily = (item.familyName ?? item.familyGuess).trim();
        if (realFamily && !realFamily.startsWith('@') && !rawExtRe.test(realFamily)) {
          families.add(realFamily);
        }
      }
      for (const avail of registry.listAvailableFonts()) {
        const clean = avail.family.trim();
        if (clean && !clean.startsWith('@') && !rawExtRe.test(clean)) {
          families.add(clean);
        }
      }
    } catch {
      // Fall back to curated defaults if scanning fails
    }
    if (families.size === 0) {
      for (const def of DEFAULT_FALLBACK_FONTS) {
        families.add(def);
      }
    }
    return Array.from(families).sort((a, b) => a.localeCompare(b));
  });

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.GET_DAEMON,
    async (): Promise<DaemonConnectionPayload | null> => {
      return getDaemonInfo();
    }
  );

  // P3: MCP Client Host IPC handlers
  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.MCP_CLIENT_LIST_PRESETS,
    async (): Promise<McpPresetProfile[]> => {
      return listMcpPresets();
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.MCP_CLIENT_GET_STATE,
    async (): Promise<McpClientStatePayload> => {
      const healthMap: Record<string, McpServerHealth> = {};
      for (const h of mcpClientManager.listHealth()) {
        healthMap[h.serverId] = h;
      }

      const toolsRecord: Record<string, McpToolInfo[]> = {};
      for (const [sid, tools] of toolsByServer.entries()) {
        toolsRecord[sid] = tools;
      }

      const resourcesRecord: Record<string, McpResourceInfo[]> = {};
      for (const [sid, resources] of resourcesByServer.entries()) {
        resourcesRecord[sid] = resources;
      }

      return {
        servers: mcpClientManager.listServers(),
        health: healthMap,
        toolsByServer: toolsRecord,
        resourcesByServer: resourcesRecord,
        auditLog: mcpClientManager.getAuditHistory(100),
      };
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.MCP_CLIENT_UPSERT_SERVER,
    async (
      _event: IpcMainInvokeEvent,
      rawConfig: McpServerConfig
    ): Promise<McpServerConfig> => {
      const normalized = resolveStdioConfigPaths(rawConfig);
      const existing = mcpClientManager.getServer(normalized.id);
      return existing
        ? mcpClientManager.updateServer(normalized.id, normalized)
        : mcpClientManager.addServer(normalized);
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.MCP_CLIENT_REMOVE_SERVER,
    async (_event: IpcMainInvokeEvent, serverId: string): Promise<boolean> => {
      toolsByServer.delete(serverId);
      resourcesByServer.delete(serverId);
      return mcpClientManager.removeServer(serverId);
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.MCP_CLIENT_CONNECT,
    async (_event: IpcMainInvokeEvent, serverId: string): Promise<McpServerHealth> => {
      const health = await mcpClientManager.connect(serverId);
      if (health.status === 'connected') {
        const [tools, resources] = await Promise.all([
          mcpClientManager.listTools(serverId).catch(() => [] as McpToolInfo[]),
          mcpClientManager.listResources(serverId).catch(() => [] as McpResourceInfo[]),
        ]);
        toolsByServer.set(serverId, tools);
        resourcesByServer.set(serverId, resources);
      } else {
        toolsByServer.delete(serverId);
        resourcesByServer.delete(serverId);
      }
      return health;
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.MCP_CLIENT_DISCONNECT,
    async (_event: IpcMainInvokeEvent, serverId: string): Promise<McpServerHealth> => {
      toolsByServer.delete(serverId);
      resourcesByServer.delete(serverId);
      return mcpClientManager.disconnect(serverId);
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.MCP_CLIENT_CALL_TOOL,
    async (
      _event: IpcMainInvokeEvent,
      serverId: string,
      toolName: string,
      args?: Record<string, unknown>
    ): Promise<DesktopCallToolResult> => {
      const started = Date.now();
      try {
        const res = await mcpClientManager.callTool(serverId, toolName, args ?? {});
        const durationMs = Date.now() - started;
        const isError = Boolean(res.isError);
        return {
          ok: !isError,
          content: res.content,
          ...(res.structuredContent
            ? { structuredContent: res.structuredContent }
            : {}),
          isError,
          durationMs,
        };
      } catch (err) {
        const durationMs = Date.now() - started;
        const message = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          content: [{ type: 'text', text: message }],
          isError: true,
          durationMs,
          error: message,
        };
      }
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.MCP_CLIENT_DETECT_CLIENTS,
    async (
      _event: IpcMainInvokeEvent,
      overrides?: ClientPathOverrides
    ): Promise<ClientDetectionResult[]> => {
      return detectLocalClients(overrides);
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.MCP_CLIENT_PREVIEW_REG,
    async (
      _event: IpcMainInvokeEvent,
      clientId: ExternalMcpClientId,
      entry?: ClientRegistrationEntry,
      overrides?: ClientPathOverrides
    ): Promise<ClientRegistrationPreview> => {
      const effectiveEntry: ClientRegistrationEntry = entry ?? {
        serverKey: 'vector',
        transport: 'stdio',
        command: 'node',
        args: [resolveUnpackedAssetPath('packages/mcp-server/dist/cli-stdio.js')],
      };
      return previewClientRegistration(clientId, effectiveEntry, overrides);
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.MCP_CLIENT_APPLY_REG,
    async (
      _event: IpcMainInvokeEvent,
      clientId: ExternalMcpClientId,
      entry: ClientRegistrationEntry,
      confirmedOrOpts: boolean | ClientRegistrationApplyOptions
    ): Promise<ClientRegistrationResult & { error?: string }> => {
      const normalizedOpts: ClientRegistrationApplyOptions =
        typeof confirmedOrOpts === 'boolean'
          ? { confirmed: confirmedOrOpts }
          : confirmedOrOpts ?? { confirmed: false };

      if (normalizedOpts.confirmed !== true) {
        const preview = await previewClientRegistration(
          clientId,
          entry,
          normalizedOpts
        );
        return {
          applied: false,
          clientId,
          targetPath: preview.targetPath,
          existedBefore: preview.existedBefore,
          preservedServers: preview.preservedServers,
          unifiedDiff: preview.unifiedDiff,
          validated: preview.valid,
          error:
            'Explicit user confirmation (confirmed: true) is required before modifying client MCP configuration.',
        };
      }

      const applied = await applyClientRegistration(clientId, entry, normalizedOpts);
      if (applied.applied) {
        lastBackupByClient.set(clientId, {
          ...(applied.backupPath ? { backupPath: applied.backupPath } : {}),
          targetPath: applied.targetPath,
        });
      }
      return applied;
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.MCP_CLIENT_REVERT_REG,
    async (
      _event: IpcMainInvokeEvent,
      clientIdOrBackupPath: string,
      targetPath?: string
    ): Promise<ClientRevertResult & { error?: string }> => {
      if (typeof targetPath === 'string' && targetPath.length > 0) {
        return revertClientRegistration(clientIdOrBackupPath, targetPath);
      }

      const recorded = lastBackupByClient.get(
        clientIdOrBackupPath as ExternalMcpClientId
      );
      if (!recorded || !recorded.backupPath) {
        return {
          reverted: false,
          targetPath: recorded?.targetPath ?? '',
          backupPath: '',
          restoredBytes: 0,
          error:
            'No backup recorded for this client in the current session.',
        };
      }
      return revertClientRegistration(recorded.backupPath, recorded.targetPath);
    }
  );

  // P3: Plugin Sandbox Host IPC handlers
  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.PLUGINS_LIST,
    async (): Promise<DesktopPluginRecord[]> => {
      return pluginManager.listPlugins().map(toPluginRecordWithUi);
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.PLUGINS_RUN,
    async (
      _event: IpcMainInvokeEvent,
      pluginId: string,
      command?: string,
      payload?: unknown
    ): Promise<DesktopPluginExecutionSummary> => {
      const res = await pluginManager.runPluginCommand(
        pluginId,
        command ?? 'default',
        payload ?? {}
      );
      if (res.ok) {
        return res;
      }
      return {
        ...res,
        createdNodeIds: [],
        modifiedNodeIds: [],
        deletedNodeIds: [],
        opCount: 0,
      };
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.PLUGINS_SET_ENABLED,
    async (
      _event: IpcMainInvokeEvent,
      pluginId: string,
      enabled: boolean
    ): Promise<boolean> => {
      const rec = enabled
        ? pluginManager.enable(pluginId)
        : pluginManager.disable(pluginId);
      return rec.enabled;
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.PLUGINS_UNINSTALL,
    async (_event: IpcMainInvokeEvent, pluginId: string): Promise<boolean> => {
      return pluginManager.uninstall(pluginId);
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.PLUGINS_INSTALL_DIR,
    async (
      _event: IpcMainInvokeEvent,
      dirPath?: string
    ): Promise<DesktopPluginRecord | null> => {
      let targetDir = typeof dirPath === 'string' ? dirPath.trim() : '';
      if (!targetDir) {
        const win = getWindow?.() ?? null;
        const openOptions = {
          title: 'Install Vector Plugin Directory',
          properties: ['openDirectory'] as Array<'openDirectory'>,
        };
        const result = win
          ? await dialog.showOpenDialog(win, openOptions)
          : await dialog.showOpenDialog(openOptions);
        if (result.canceled || result.filePaths.length === 0) {
          return null;
        }
        targetDir = result.filePaths[0]!;
      }
      return toPluginRecordWithUi(pluginManager.installFromDirectory(targetDir));
    }
  );

  // P5: Frameless Window Controls & TitleBar Overlay Theme
  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.WINDOW_CONTROL,
    async (
      _event: IpcMainInvokeEvent,
      action: DesktopWindowControlAction
    ): Promise<boolean> => {
      const win = getWindow?.() ?? null;
      if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) {
        return false;
      }
      switch (action) {
        case 'minimize':
          win.minimize();
          return true;
        case 'maximize': {
          const wasMaximized =
            typeof win.isMaximized === 'function' ? win.isMaximized() : false;
          if (wasMaximized) {
            win.unmaximize();
          } else {
            win.maximize();
          }
          return typeof win.isMaximized === 'function'
            ? Boolean(win.isMaximized())
            : !wasMaximized;
        }
        case 'close':
          win.close();
          return true;
        case 'isMaximized':
          return typeof win.isMaximized === 'function'
            ? Boolean(win.isMaximized())
            : false;
        default:
          return false;
      }
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.WINDOW_SET_TITLEBAR_THEME,
    async (
      _event: IpcMainInvokeEvent,
      theme: DesktopTitleBarTheme
    ): Promise<boolean> => {
      const win = getWindow?.() ?? null;
      if (
        !win ||
        (typeof win.isDestroyed === 'function' && win.isDestroyed()) ||
        typeof win.setTitleBarOverlay !== 'function'
      ) {
        return false;
      }
      win.setTitleBarOverlay(
        getTitleBarOverlayOptions(theme === 'dark' ? 'dark' : 'light')
      );
      return true;
    }
  );

  // P5: Multi-Engine AI Synergy Host IPC handlers
  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.AI_GET_CONFIG,
    async (): Promise<AiHostConfig> => {
      return aiHost.getConfig();
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.AI_SAVE_CONFIG,
    async (
      _event: IpcMainInvokeEvent,
      patch: DeepPartial<AiHostConfig>
    ): Promise<AiHostConfig> => {
      return aiHost.saveConfig(patch);
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.AI_DETECT_CLIS,
    async (): Promise<AiCliDetectionInfo[]> => {
      return aiHost.detectClis();
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.AI_TEST_CONNECTION,
    async (
      _event: IpcMainInvokeEvent,
      configOverride?: DeepPartial<AiHostConfig>
    ): Promise<AiTestConnectionResult> => {
      return aiHost.testConnection(configOverride);
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.AI_RUN_PROMPT,
    async (
      _event: IpcMainInvokeEvent,
      request: AiRunPromptRequest
    ): Promise<{ ok: boolean; runId: string; error?: string }> => {
      return aiHost.runPrompt(request);
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.AI_ABORT_RUN,
    async (_event: IpcMainInvokeEvent, runId: string): Promise<boolean> => {
      return aiHost.abortRun(runId);
    }
  );

  // T5: Native Clipboard IPC handlers
  const resolveClipboardApis = async (): Promise<{
    clipboard?: DesktopClipboardApi;
    ClipboardItemCtor?: typeof import('electron').ClipboardItem;
    nativeImage?: DesktopNativeImageApi;
  }> => {
    if (deps.clipboard && deps.nativeImage) {
      return {
        clipboard: deps.clipboard,
        ClipboardItemCtor: deps.ClipboardItem,
        nativeImage: deps.nativeImage,
      };
    }
    try {
      const electronMod = await importElectronMain();
      return {
        clipboard: deps.clipboard ?? electronMod.clipboard,
        ClipboardItemCtor: deps.ClipboardItem ?? electronMod.ClipboardItem,
        nativeImage: deps.nativeImage ?? electronMod.nativeImage,
      };
    } catch {
      return {
        clipboard: deps.clipboard,
        ClipboardItemCtor: deps.ClipboardItem,
        nativeImage: deps.nativeImage,
      };
    }
  };

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.CLIPBOARD_WRITE_IMAGE,
    async (
      _event: IpcMainInvokeEvent,
      bytes: unknown
    ): Promise<boolean> => {
      try {
        let buf: Buffer | null = null;
        if (Buffer.isBuffer(bytes)) {
          buf = bytes.byteLength > 0 ? bytes : null;
        } else if (bytes instanceof Uint8Array) {
          buf =
            bytes.byteLength > 0
              ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
              : null;
        } else if (ArrayBuffer.isView(bytes)) {
          buf =
            bytes.byteLength > 0
              ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
              : null;
        } else if (bytes instanceof ArrayBuffer) {
          buf = bytes.byteLength > 0 ? Buffer.from(bytes) : null;
        } else if (
          Array.isArray(bytes) &&
          bytes.length > 0 &&
          bytes.every((v): v is number => typeof v === 'number' && Number.isFinite(v))
        ) {
          buf = Buffer.from(bytes);
        }
        if (!buf) {
          return false;
        }
        const {
          clipboard: cb,
          ClipboardItemCtor,
          nativeImage: ni,
        } = await resolveClipboardApis();
        if (!cb || !ni) {
          return false;
        }
        const image = ni.createFromBuffer(buf);
        if (!image || (typeof image.isEmpty === 'function' && image.isEmpty())) {
          return false;
        }
        if (typeof cb.writeImage === 'function') {
          await Promise.resolve(cb.writeImage(image));
          return true;
        }
        if (typeof cb.write === 'function' && ClipboardItemCtor) {
          const pngSource =
            typeof image.toPNG === 'function' ? image.toPNG() : buf;
          const pngCopy = new Uint8Array(pngSource.byteLength);
          pngCopy.set(pngSource);
          const blob = new Blob([pngCopy], { type: 'image/png' });
          await cb.write([new ClipboardItemCtor({ 'image/png': blob })]);
          return true;
        }
        return false;
      } catch {
        return false;
      }
    }
  );

  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.CLIPBOARD_WRITE_TEXT,
    async (_event: IpcMainInvokeEvent, text: unknown): Promise<boolean> => {
      try {
        if (typeof text !== 'string') {
          return false;
        }
        const { clipboard: cb } = await resolveClipboardApis();
        if (!cb) {
          return false;
        }
        await Promise.resolve(cb.writeText(text));
        return true;
      } catch {
        return false;
      }
    }
  );
}

interface ElectronModuleExports {
  app: typeof import('electron').app;
  BrowserWindow: typeof import('electron').BrowserWindow;
  clipboard?: typeof import('electron').clipboard;
  ClipboardItem?: typeof import('electron').ClipboardItem;
  dialog: typeof import('electron').dialog;
  ipcMain: typeof import('electron').ipcMain;
  Menu?: typeof import('electron').Menu;
  nativeImage?: typeof import('electron').nativeImage;
  net?: typeof import('electron').net;
  protocol?: typeof import('electron').protocol;
}

const VECTOR_APP_SCHEME = 'vector-app';
let vectorAppProtocolRegistered = false;

async function importElectronMain(): Promise<ElectronModuleExports> {
  const mod = (await import('electron')) as unknown as ElectronModuleExports & {
    default?: ElectronModuleExports;
  };
  if (mod.app && mod.BrowserWindow) {
    return mod;
  }
  if (mod.default && mod.default.app) {
    return mod.default;
  }
  throw new Error('Electron main APIs are unavailable outside an Electron process.');
}

export async function startElectronApp(): Promise<{
  daemon: VectorDaemonServer | null;
  mcpClientManager: McpClientManager;
  pluginManager: PluginManager;
  window: ElectronBrowserWindow;
}> {
  const {
    app,
    BrowserWindow,
    clipboard,
    ClipboardItem,
    dialog,
    ipcMain,
    Menu,
    nativeImage,
    net,
    protocol,
  } = await importElectronMain();

  if (
    protocol &&
    typeof protocol.registerSchemesAsPrivileged === 'function' &&
    !app.isReady()
  ) {
    protocol.registerSchemesAsPrivileged([
      {
        scheme: VECTOR_APP_SCHEME,
        privileges: {
          standard: true,
          secure: true,
          supportFetchAPI: true,
          corsEnabled: true,
          stream: true,
        },
      },
    ]);
  }

  let daemon: VectorDaemonServer | null = null;
  let daemonInfo: RuntimeDiscoveryInfo | null = null;
  let mainWindow: ElectronBrowserWindow | null = null;
  let isQuitting = false;
  const mcpClientManager = createDesktopMcpClientManager();
  let pluginManager: PluginManager | null = null;

  const shutdownServices = async () => {
    await mcpClientManager.disconnectAll().catch(() => {});
    // Clear WAL files on clean exit so normal shutdown does not trigger crash recovery banner
    try {
      const recoveryDir = path.join(getVectorAppDataDir(), 'recovery');
      const entries = await fs.readdir(recoveryDir).catch(() => [] as string[]);
      for (const name of entries) {
        if (name.endsWith('.wal.ndjson')) {
          await fs.unlink(path.join(recoveryDir, name)).catch(() => {});
        }
      }
    } catch {
      // Ignore cleanup errors
    }
    if (daemon) {
      const current = daemon;
      daemon = null;
      daemonInfo = null;
      await current.stop();
    }
  };

  app.on('before-quit', (event) => {
    if (isQuitting) {
      return;
    }
    event.preventDefault();
    isQuitting = true;
    void shutdownServices()
      .catch(() => {})
      .finally(() => {
        app.quit();
      });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  await app.whenReady();
  if (Menu && typeof Menu.setApplicationMenu === 'function') {
    Menu.setApplicationMenu(null);
  }

  const initialTarget = resolveDesktopWindowTarget();
  const canUseAppProtocol =
    initialTarget.type === 'file' &&
    Boolean(protocol && typeof protocol.handle === 'function' && net && typeof net.fetch === 'function');

  if (canUseAppProtocol && protocol && net && !vectorAppProtocolRegistered) {
    const webRoot = path.resolve(path.dirname(initialTarget.target));
    const webRootPrefix = webRoot.endsWith(path.sep) ? webRoot : `${webRoot}${path.sep}`;
    protocol.handle(VECTOR_APP_SCHEME, (request) => {
      const reqUrl = new URL(request.url);
      let decodedPath = decodeURIComponent(reqUrl.pathname || '/index.html');
      if (decodedPath === '/' || !decodedPath) {
        decodedPath = '/index.html';
      }
      const relPath = decodedPath.replace(/^\/+/, '');
      const candidate = path.resolve(webRoot, relPath);
      if (candidate !== webRoot && !candidate.startsWith(webRootPrefix)) {
        return new Response('Forbidden', { status: 403 });
      }
      if (!fsSync.existsSync(candidate) || fsSync.statSync(candidate).isDirectory()) {
        return new Response('Not Found', { status: 404 });
      }
      return net.fetch(pathToFileURL(candidate).href);
    });
    vectorAppProtocolRegistered = true;
  }

  if (process.env.VECTOR_DISABLE_DAEMON !== '1') {
    const preferredPort = process.env.VECTOR_DAEMON_PORT?.trim()
      ? parseConfiguredDaemonPort()
      : 43110;
    try {
      daemon = createDesktopDaemonServer({ port: preferredPort });
      daemonInfo = await daemon.start();
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      if (preferredPort !== 0 && (code === 'EADDRINUSE' || code === 'EACCES')) {
        daemon = createDesktopDaemonServer({ port: 0 });
        daemonInfo = await daemon.start();
      } else {
        throw err;
      }
    }
  }

  pluginManager = createDesktopPluginManager(daemon);

  const createMainWindow = async (): Promise<ElectronBrowserWindow> => {
    const win = new BrowserWindow(createDesktopWindowOptions());
    mainWindow = win;
    try {
      win.webContents.setZoomFactor(1);
      void win.webContents.setVisualZoomLevelLimits(1, 1);
    } catch {
      // Ignore in test harnesses without full webContents zoom API
    }
    win.on('maximize', () => {
      if (!win.isDestroyed()) {
        win.webContents.send(
          DESKTOP_EVENT_CHANNELS.WINDOW_MAXIMIZED_CHANGED,
          true
        );
      }
    });
    win.on('unmaximize', () => {
      if (!win.isDestroyed()) {
        win.webContents.send(
          DESKTOP_EVENT_CHANNELS.WINDOW_MAXIMIZED_CHANGED,
          false
        );
      }
    });
    win.on('closed', () => {
      if (mainWindow === win) {
        mainWindow = null;
      }
    });
    win.webContents.on(
      'did-fail-load',
      (_event, errorCode, errorDescription, validatedURL) => {
        console.error(
          `[vector-desktop] Window failed to load (${errorCode}): ${errorDescription} [${validatedURL}]`
        );
      }
    );
    win.webContents.on('will-prevent-unload', (ev) => {
      if (isQuitting || process.env.VECTOR_TEST_AUTO_CLOSE === '1') {
        ev.preventDefault();
        return;
      }
      const choice = dialog.showMessageBoxSync(win, {
        type: 'question',
        buttons: ['关闭窗口 / Close Window', '取消 / Cancel'],
        defaultId: 1,
        cancelId: 1,
        title: 'Bezira',
        message: '当前文档有未保存的修改 / Unsaved Changes',
        detail: '关闭前请确认是否已保存 .gfxproj 项目文件。确认直接关闭窗口吗？',
      });
      if (choice === 0) {
        ev.preventDefault();
      }
    });

    const target = resolveDesktopWindowTarget();
    if (target.type === 'url') {
      await win.loadURL(target.target);
    } else if (vectorAppProtocolRegistered) {
      await win.loadURL(`${VECTOR_APP_SCHEME}://local/index.html`);
    } else {
      await win.loadFile(target.target);
    }
    return win;
  };

  registerDesktopIpcHandlers({
    ipcMain,
    dialog,
    clipboard,
    ClipboardItem,
    nativeImage,
    getWindow: () => BrowserWindow.getFocusedWindow() ?? mainWindow,
    getDaemonInfo: () => toDaemonConnectionPayload(daemonInfo),
    getDaemonRuntimeInfo: () => daemonInfo,
    getMcpBackend: () => daemon,
    mcpClientManager,
    pluginManager,
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createMainWindow();
    }
  });

  const createdWindow = await createMainWindow();
  return {
    daemon,
    mcpClientManager,
    pluginManager,
    window: createdWindow,
  };
}

const isRunningInsideElectron =
  Boolean((process.versions as Record<string, string | undefined>)?.electron) &&
  process.env.ELECTRON_RUN_AS_NODE !== '1';

if (isRunningInsideElectron && process.env.VECTOR_TEST_NO_AUTOSTART !== '1') {
  void startElectronApp().catch((err) => {
    console.error('[vector-desktop] Fatal startup error:', err);
  });
}
