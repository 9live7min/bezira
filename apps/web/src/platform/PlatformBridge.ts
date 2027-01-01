import {
  cloneDocument,
  createBaseNodeFields,
  createNodeId,
  type ColorRGBA,
  type DocOp,
  type DocumentState,
  type DocumentStore,
  type FrameNode,
  type GroupNode,
  type NodeId,
  type SceneNode,
  type ShapeNode,
  type TextNode,
  type Transaction,
  type TransactionResult,
} from '@vector/core-doc';
import { rgbaToHex, rgbaToOklch } from '@vector/effects';
import {
  exportCssVariables,
  exportDesignTokensJson,
  exportNodesToHtml,
  exportNodesToSvg,
  exportToFigmaBridgeBundle,
  insertSvgIntoStore,
} from '@vector/io';

export interface OpenedBinaryFile {
  fileName: string;
  filePath?: string;
  mimeType?: string;
  bytes: Uint8Array;
}

export interface OpenedTextFile {
  fileName: string;
  filePath?: string;
  content: string;
}

export interface SaveProjectResult {
  ok: boolean;
  filePath?: string;
}

export interface RecentDocEntry {
  filePath: string;
  docId: string;
  title: string;
  openedAt: string;
  updatedAt?: string;
}

export type ExportFormatKind =
  | 'SVG'
  | 'PNG'
  | 'JPEG'
  | 'WEBP'
  | 'PDF'
  | 'HTML'
  | 'FIGMA_BRIDGE'
  | 'JSON'
  | 'DESIGN_TOKENS'
  | 'CSS';

export interface PdfPrintExportOptions {
  unit?: 'px' | 'mm' | 'pt' | 'in';
  dpi?: number;
  bleedMm?: number;
  cropMarks?: boolean;
  registrationMarks?: boolean;
  pageInfoBar?: boolean;
  softProofCmyk?: boolean;
  totalInkLimit?: number;
}

export interface ExportFormatRequest {
  doc: DocumentState;
  fileName: string;
  format: ExportFormatKind;
  pageId?: NodeId;
  nodeIds?: NodeId[];
  scale?: number;
  dpi?: number;
  quality?: number;
  transparent?: boolean;
  includeBackground?: boolean;
  optimizeSvg?: boolean;
  assetsBase64?: Record<string, string>;
  printOptions?: PdfPrintExportOptions;
}

export interface ExportFormatResult {
  ok: boolean;
  filePath?: string;
  mimeType?: string;
  warnings: string[];
  error?: string;
}

export interface RecoveryCandidate {
  docId: string;
  title: string;
  walTxCount: number;
  hasBackup: boolean;
  updatedAt: string;
}

export interface RecoveryRestoreResult {
  ok: boolean;
  document?: DocumentState;
  assetsBase64?: Record<string, string>;
  replayedCount?: number;
  error?: string;
}

export interface DaemonConnectionInfo {
  wsUrl: string;
  httpUrl?: string;
  token?: string;
  activeDocId?: string;
  stdioScriptPath?: string;
}

// ==================== P3 MCP Client & Auto-Config Types ====================

export type McpTransportKind = 'stdio' | 'streamable_http';

export interface McpServerConfig {
  id: string;
  name: string;
  transport: McpTransportKind;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  bearerToken?: string;
  enabled: boolean;
  allowedTools?: string[];
  blockedTools?: string[];
  description?: string;
  presetId?: string;
  timeoutMs?: number;
}

export interface McpPresetProfile {
  presetId: string;
  name: string;
  category: 'vector' | 'design' | '3d' | 'filesystem';
  description: string;
  compatibilityNote: string;
  requiresExternalSetup: boolean;
  defaultConfig: Omit<McpServerConfig, 'id'>;
}

export type McpConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'disabled'
  | 'error';

export interface McpToolInfo {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  allowed: boolean;
  blockReason?: string;
}

export interface McpResourceInfo {
  uri: string;
  name: string;
  title?: string;
  description?: string;
  mimeType?: string;
}

export interface McpCallToolResult {
  content: Array<Record<string, unknown>>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface McpServerHealth {
  serverId: string;
  name: string;
  transport: McpTransportKind;
  enabled: boolean;
  status: McpConnectionStatus;
  latencyMs?: number;
  lastCheckedAt?: string;
  connectedAt?: string;
  lastError?: string;
  serverInfo?: { name: string; version: string };
  toolCount: number;
  resourceCount: number;
}

export interface McpCallAuditEntry {
  id: string;
  timestamp: string;
  serverId: string;
  serverName: string;
  action:
    | 'connect'
    | 'disconnect'
    | 'ping'
    | 'list_tools'
    | 'list_resources'
    | 'read_resource'
    | 'call_tool';
  toolName?: string;
  resourceUri?: string;
  args?: unknown;
  ok: boolean;
  deniedByPolicy?: boolean;
  durationMs: number;
  summary?: string;
  error?: string;
}

export interface McpClientStateSnapshot {
  servers: McpServerConfig[];
  health: Record<string, McpServerHealth>;
  toolsByServer: Record<string, McpToolInfo[]>;
  resourcesByServer: Record<string, McpResourceInfo[]>;
  auditLog: McpCallAuditEntry[];
}

export type ExternalMcpClientId =
  | 'google-antigravity'
  | 'openai-codex'
  | 'claude-code'
  | 'claude-desktop'
  | 'cursor';

export interface ClientDetectionResult {
  clientId: ExternalMcpClientId;
  displayName: string;
  format: 'json' | 'toml';
  configPath: string;
  installed: boolean;
  binaryFound: boolean;
  configDirExists: boolean;
  configExists: boolean;
  vectorRegistered: boolean;
  existingServerNames: string[];
  verificationStatus: 'verified_format' | 'detected_unverified' | 'not_installed';
  notes: string;
}

export interface ClientRegistrationEntry {
  serverKey?: string;
  transport: 'stdio' | 'streamable_http';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  enabled?: boolean;
}

export interface ClientRegistrationPreview {
  clientId: ExternalMcpClientId;
  displayName: string;
  format: 'json' | 'toml';
  targetPath: string;
  serverKey: string;
  existedBefore: boolean;
  preservedServers: string[];
  beforeContent: string;
  afterContent: string;
  unifiedDiff: string;
  valid: boolean;
  validationErrors: string[];
}

export interface ClientRegistrationResult {
  applied: boolean;
  clientId: ExternalMcpClientId;
  targetPath: string;
  backupPath?: string;
  existedBefore: boolean;
  preservedServers: string[];
  unifiedDiff: string;
  validated: boolean;
  error?: string;
}

export interface ClientRevertResult {
  reverted: boolean;
  targetPath: string;
  backupPath: string;
  restoredBytes: number;
  error?: string;
}

// ==================== P3 Plugin Manager Types ====================

export type PluginPermission =
  | 'doc:read'
  | 'doc:write'
  | 'export'
  | 'ui:panel'
  | 'storage:local';

export interface PluginCommandSpec {
  id: string;
  title: string;
}

export interface PluginManifestSummary {
  id: string;
  name: string;
  version: string;
  apiVersion: string;
  description?: string;
  author?: string;
  permissions: PluginPermission[];
  commands?: PluginCommandSpec[];
  ui?: {
    entry?: string;
    title?: string;
    width?: number;
    height?: number;
  };
}

export interface BrowserPluginRecord {
  manifest: PluginManifestSummary;
  enabled: boolean;
  pluginDir?: string;
  hasUi: boolean;
  permissions: readonly PluginPermission[];
  installedAt: string;
  lastRunAt?: string;
  errorCount: number;
  uiHtml?: string;
  errorLog?: Array<{
    timestamp: string;
    command?: string;
    code: string;
    message: string;
  }>;
}

export interface PluginExecutionSummary {
  ok: boolean;
  pluginId: string;
  txId?: string;
  version?: number;
  createdNodeIds: NodeId[];
  modifiedNodeIds: NodeId[];
  deletedNodeIds: NodeId[];
  opCount: number;
  durationMs: number;
  logs: string[];
  exports?: Array<{
    format: string;
    mimeType: string;
    content: string;
    nodeCount: number;
  }>;
  error?: {
    code: string;
    message: string;
  };
}

export interface PluginDocRuntimeContext {
  store: DocumentStore;
  getSelection: () => NodeId[];
  setSelection: (ids: NodeId[]) => void;
  exportSvg?: (nodeIds?: NodeId[]) => string;
}

// ==================== P5 Frameless Window & Multi-Engine AI Host Types ====================

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends Array<infer U>
    ? Array<U>
    : T[K] extends object
      ? DeepPartial<T[K]>
      : T[K];
};

export type AiEngineKind =
  | 'agy'
  | 'codex'
  | 'claude'
  | 'openai-compatible'
  | 'gemini'
  | 'anthropic'
  | 'ollama';

export interface AiProviderProfileConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface AiHostConfig {
  activeEngine: AiEngineKind;
  cliModelOverrides: Partial<Record<'agy' | 'codex' | 'claude', string>>;
  providers: {
    'openai-compatible': AiProviderProfileConfig;
    gemini: AiProviderProfileConfig;
    anthropic: AiProviderProfileConfig;
    ollama: AiProviderProfileConfig;
  };
  updatedAt: string;
}

export interface AiCliDetectionInfo {
  id: 'agy' | 'codex' | 'claude';
  displayName: string;
  installed: boolean;
  binaryPath?: string;
  version?: string;
  installCommand: string;
  notes: string;
}

export interface AiTestConnectionResult {
  ok: boolean;
  engine: AiEngineKind;
  message: string;
  latencyMs?: number;
  details?: string;
}

export interface AiImageAttachment {
  name: string;
  mimeType: string;
  dataBase64: string;
}

export interface AiRunPromptRequest {
  runId?: string;
  sessionId: string;
  docId?: string;
  prompt: string;
  engine?: AiEngineKind;
  continueSession?: boolean;
  conversationId?: string;
  selectedNodeIds?: string[];
  scopeNodeId?: string;
  includeSelectionContext?: boolean;
  previewImageBase64?: string;
  previewMimeType?: string;
  attachments?: AiImageAttachment[];
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
}

export type AiStreamEvent =
  | {
      runId: string;
      sessionId: string;
      type: 'started';
      engine: AiEngineKind;
      timestamp: string;
    }
  | { runId: string; sessionId: string; type: 'thinking'; delta: string }
  | { runId: string; sessionId: string; type: 'text'; delta: string }
  | {
      runId: string;
      sessionId: string;
      type: 'tool_call';
      callId: string;
      toolName: string;
      argsSummary?: string;
    }
  | {
      runId: string;
      sessionId: string;
      type: 'tool_result';
      callId: string;
      toolName: string;
      ok: boolean;
      summary?: string;
      txId?: string;
    }
  | {
      runId: string;
      sessionId: string;
      type: 'done';
      finalText: string;
      conversationId?: string;
      txIds: string[];
      aborted?: boolean;
    }
  | {
      runId: string;
      sessionId: string;
      type: 'error';
      message: string;
      code?: string;
      txIds?: string[];
      conversationId?: string;
    };

// ==================== PlatformBridge Interfaces ====================

export interface PlatformBridge {
  readonly kind: 'electron' | 'web';
  openProjectFile(): Promise<OpenedBinaryFile | null>;
  openProjectByPath(filePath: string): Promise<OpenedBinaryFile | null>;
  saveProjectFile(fileName: string, bytes: Uint8Array): Promise<boolean>;
  saveProjectFileToPath(
    fileName: string,
    bytes: Uint8Array,
    existingPath?: string
  ): Promise<SaveProjectResult>;
  importSvgFile(): Promise<OpenedTextFile | null>;
  importImageFile(): Promise<OpenedBinaryFile | null>;
  importPdfFile(): Promise<OpenedBinaryFile | null>;
  importJsonFile(): Promise<OpenedTextFile | null>;
  exportFile(
    fileName: string,
    data: Uint8Array | string,
    mimeType: string
  ): Promise<boolean>;
  exportFormattedFile(req: ExportFormatRequest): Promise<ExportFormatResult>;
  listSystemFonts(): Promise<string[]>;
  getDaemonConnection(): Promise<DaemonConnectionInfo | null>;

  // P4 Recent Docs & WAL Crash Recovery
  getRecentDocs(): Promise<RecentDocEntry[]>;
  clearRecentDocs(): Promise<boolean>;
  walAppendTx(docId: string, tx: Transaction): Promise<boolean>;
  walClear(docId: string): Promise<boolean>;
  createAutoBackup(
    doc: DocumentState,
    assetsBase64?: Record<string, string>
  ): Promise<boolean>;
  checkRecovery(): Promise<RecoveryCandidate[]>;
  restoreRecovery(docId: string): Promise<RecoveryRestoreResult>;
  discardRecovery(docId: string): Promise<boolean>;

  // P3 MCP Client Manager
  mcpClientListPresets(): Promise<McpPresetProfile[]>;
  mcpClientGetState(): Promise<McpClientStateSnapshot>;
  mcpClientUpsertServer(config: McpServerConfig): Promise<McpServerConfig>;
  mcpClientRemoveServer(serverId: string): Promise<boolean>;
  mcpClientConnect(serverId: string): Promise<McpServerHealth>;
  mcpClientDisconnect(serverId: string): Promise<McpServerHealth>;
  mcpClientCallTool(
    serverId: string,
    toolName: string,
    args?: Record<string, unknown>
  ): Promise<McpCallToolResult>;

  // P3 Client Auto-Config
  mcpClientDetectClients(): Promise<ClientDetectionResult[]>;
  mcpClientPreviewRegistration(
    clientId: ExternalMcpClientId,
    entry: ClientRegistrationEntry
  ): Promise<ClientRegistrationPreview>;
  mcpClientApplyRegistration(
    clientId: ExternalMcpClientId,
    entry: ClientRegistrationEntry,
    confirmed: boolean
  ): Promise<ClientRegistrationResult>;
  mcpClientRevertRegistration(
    clientId: ExternalMcpClientId
  ): Promise<ClientRevertResult>;

  // P3 Plugin Manager
  pluginsList(): Promise<BrowserPluginRecord[]>;
  pluginsRun(
    pluginId: string,
    command?: string,
    payload?: unknown,
    docContext?: PluginDocRuntimeContext
  ): Promise<PluginExecutionSummary>;
  pluginsSetEnabled(pluginId: string, enabled: boolean): Promise<boolean>;
  pluginsUninstall(pluginId: string): Promise<boolean>;
  pluginsInstallFromDir(manifestOrDir: string): Promise<BrowserPluginRecord>;

  // P5 Frameless Window & Multi-Engine AI Host
  windowControl(
    action: 'minimize' | 'maximize' | 'close' | 'isMaximized'
  ): Promise<boolean>;
  setTitleBarTheme(theme: 'light' | 'dark'): Promise<boolean>;
  aiGetConfig(): Promise<AiHostConfig>;
  aiSaveConfig(patch: DeepPartial<AiHostConfig>): Promise<AiHostConfig>;
  aiDetectClis(): Promise<AiCliDetectionInfo[]>;
  aiTestConnection(
    configOverride?: DeepPartial<AiHostConfig>
  ): Promise<AiTestConnectionResult>;
  aiRunPrompt(
    request: AiRunPromptRequest
  ): Promise<{ ok: boolean; runId: string; error?: string }>;
  aiAbortRun(runId: string): Promise<boolean>;
  onAiEvent(listener: (event: AiStreamEvent) => void): () => void;
  onWindowMaximizedChanged(listener: (maximized: boolean) => void): () => void;

  // T5 Native Clipboard
  copyImageToClipboard(pngBytes: Uint8Array): Promise<boolean>;
  copyTextToClipboard(text: string): Promise<boolean>;
}

export interface VectorElectronPreloadApi {
  openProjectFile?: () => Promise<OpenedBinaryFile | null>;
  openProjectByPath?: (filePath: string) => Promise<OpenedBinaryFile | null>;
  saveProjectFile?: (fileName: string, bytes: Uint8Array) => Promise<boolean>;
  saveProjectFileToPath?: (
    fileName: string,
    bytes: Uint8Array,
    existingPath?: string
  ) => Promise<SaveProjectResult>;
  importSvgFile?: () => Promise<OpenedTextFile | null>;
  importImageFile?: () => Promise<OpenedBinaryFile | null>;
  importPdfFile?: () => Promise<OpenedBinaryFile | null>;
  importJsonFile?: () => Promise<OpenedTextFile | null>;
  exportFile?: (
    fileName: string,
    data: Uint8Array | string,
    mimeType: string
  ) => Promise<boolean>;
  exportFormattedFile?: (req: ExportFormatRequest) => Promise<ExportFormatResult>;
  listSystemFonts?: () => Promise<string[]>;
  getDaemonConnection?: () => Promise<DaemonConnectionInfo | null>;

  getRecentDocs?: () => Promise<RecentDocEntry[]>;
  clearRecentDocs?: () => Promise<boolean>;
  walAppendTx?: (docId: string, tx: Transaction) => Promise<boolean>;
  walClear?: (docId: string) => Promise<boolean>;
  createAutoBackup?: (
    doc: DocumentState,
    assetsBase64?: Record<string, string>
  ) => Promise<boolean>;
  checkRecovery?: () => Promise<RecoveryCandidate[]>;
  restoreRecovery?: (docId: string) => Promise<RecoveryRestoreResult>;
  discardRecovery?: (docId: string) => Promise<boolean>;

  mcpClientListPresets?: () => Promise<McpPresetProfile[]>;
  mcpClientGetState?: () => Promise<McpClientStateSnapshot>;
  mcpClientUpsertServer?: (config: McpServerConfig) => Promise<McpServerConfig>;
  mcpClientRemoveServer?: (serverId: string) => Promise<boolean>;
  mcpClientConnect?: (serverId: string) => Promise<McpServerHealth>;
  mcpClientDisconnect?: (serverId: string) => Promise<McpServerHealth>;
  mcpClientCallTool?: (
    serverId: string,
    toolName: string,
    args?: Record<string, unknown>
  ) => Promise<McpCallToolResult>;
  mcpClientDetectClients?: () => Promise<ClientDetectionResult[]>;
  mcpClientPreviewRegistration?: (
    clientId: ExternalMcpClientId,
    entry: ClientRegistrationEntry
  ) => Promise<ClientRegistrationPreview>;
  mcpClientApplyRegistration?: (
    clientId: ExternalMcpClientId,
    entry: ClientRegistrationEntry,
    confirmed: boolean
  ) => Promise<ClientRegistrationResult>;
  mcpClientRevertRegistration?: (
    clientId: ExternalMcpClientId
  ) => Promise<ClientRevertResult>;

  pluginsList?: () => Promise<BrowserPluginRecord[]>;
  pluginsRun?: (
    pluginId: string,
    command?: string,
    payload?: unknown
  ) => Promise<PluginExecutionSummary>;
  pluginsSetEnabled?: (pluginId: string, enabled: boolean) => Promise<boolean>;
  pluginsUninstall?: (pluginId: string) => Promise<boolean>;
  pluginsInstallFromDir?: (dirPath: string) => Promise<BrowserPluginRecord>;

  windowControl?: (
    action: 'minimize' | 'maximize' | 'close' | 'isMaximized'
  ) => Promise<boolean>;
  setTitleBarTheme?: (theme: 'light' | 'dark') => Promise<boolean>;
  aiGetConfig?: () => Promise<AiHostConfig>;
  aiSaveConfig?: (patch: DeepPartial<AiHostConfig>) => Promise<AiHostConfig>;
  aiDetectClis?: () => Promise<AiCliDetectionInfo[]>;
  aiTestConnection?: (
    configOverride?: DeepPartial<AiHostConfig>
  ) => Promise<AiTestConnectionResult>;
  aiRunPrompt?: (
    request: AiRunPromptRequest
  ) => Promise<{ ok: boolean; runId: string; error?: string }>;
  aiAbortRun?: (runId: string) => Promise<boolean>;
  onAiEvent?: (listener: (event: AiStreamEvent) => void) => () => void;
  onWindowMaximizedChanged?: (
    listener: (maximized: boolean) => void
  ) => () => void;

  clipboardWriteImage?: (bytes: Uint8Array) => Promise<boolean>;
  clipboardWriteText?: (text: string) => Promise<boolean>;
}

declare global {
  interface Window {
    vectorElectron?: VectorElectronPreloadApi;
  }
}

const DEFAULT_WEB_FONT_LIST = [
  'Inter',
  'Segoe UI',
  'Microsoft YaHei',
  'SimHei',
  'Arial',
  'Helvetica',
  'Noto Sans SC',
  'Noto Sans JP',
  'Source Han Sans',
  'Consolas',
  'Times New Roman',
  'Georgia',
];

const BUILTIN_WEB_MCP_PRESETS: readonly McpPresetProfile[] = [
  {
    presetId: 'vector-local-stdio',
    name: 'Vector Local MCP (stdio)',
    category: 'vector',
    description:
      'Connects to Vector Studio local MCP Server over stdio (Electron Desktop / CLI).',
    compatibilityNote:
      'Desktop/Node required for stdio child_process transport.',
    requiresExternalSetup: false,
    defaultConfig: {
      name: 'Vector Local MCP (stdio)',
      transport: 'stdio',
      command: 'node',
      args: ['packages/mcp-server/dist/cli-stdio.js'],
      enabled: true,
      presetId: 'vector-local-stdio',
    },
  },
  {
    presetId: 'vector-local-http',
    name: 'Vector Local MCP (Streamable HTTP)',
    category: 'vector',
    description:
      'Connects to Vector Studio Streamable HTTP MCP daemon on loopback 127.0.0.1:43110/mcp.',
    compatibilityNote:
      'Works directly from browser or Desktop when Vector MCP Daemon is running.',
    requiresExternalSetup: false,
    defaultConfig: {
      name: 'Vector Local MCP (Streamable HTTP)',
      transport: 'streamable_http',
      url: 'http://127.0.0.1:43110/mcp',
      enabled: true,
      presetId: 'vector-local-http',
    },
  },
  {
    presetId: 'figma-mcp-remote',
    name: 'Figma MCP (Official Remote)',
    category: 'design',
    description:
      'Official Figma remote MCP endpoint (https://mcp.figma.com/mcp) with Figma OAuth/token.',
    compatibilityNote: 'Requires Figma account auth / bearer token.',
    requiresExternalSetup: true,
    defaultConfig: {
      name: 'Figma MCP (Remote)',
      transport: 'streamable_http',
      url: 'https://mcp.figma.com/mcp',
      enabled: false,
      presetId: 'figma-mcp-remote',
    },
  },
  {
    presetId: 'figma-mcp-desktop-local',
    name: 'Figma Desktop MCP (Local Dev Mode)',
    category: 'design',
    description:
      'Connects to Figma Desktop local Dev Mode MCP Server on http://127.0.0.1:3845/mcp.',
    compatibilityNote: 'Requires Figma Desktop with Dev Mode MCP enabled.',
    requiresExternalSetup: true,
    defaultConfig: {
      name: 'Figma Desktop MCP (Local)',
      transport: 'streamable_http',
      url: 'http://127.0.0.1:3845/mcp',
      enabled: false,
      presetId: 'figma-mcp-desktop-local',
    },
  },
  {
    presetId: 'blender-mcp',
    name: 'Blender MCP',
    category: '3d',
    description:
      'Community Blender MCP bridge over stdio (uvx blender-mcp) for 3D workflows.',
    compatibilityNote: 'Desktop required for stdio process execution.',
    requiresExternalSetup: true,
    defaultConfig: {
      name: 'Blender MCP',
      transport: 'stdio',
      command: 'uvx',
      args: ['blender-mcp'],
      enabled: false,
      presetId: 'blender-mcp',
    },
  },
  {
    presetId: 'filesystem-mcp',
    name: 'Filesystem MCP',
    category: 'filesystem',
    description:
      'Scoped local filesystem access via @modelcontextprotocol/server-filesystem.',
    compatibilityNote: 'Desktop required for local stdio process & filesystem access.',
    requiresExternalSetup: true,
    defaultConfig: {
      name: 'Filesystem MCP',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
      enabled: false,
      presetId: 'filesystem-mcp',
    },
  },
];

const EXTERNAL_CLIENT_SPECS: ReadonlyArray<{
  clientId: ExternalMcpClientId;
  displayName: string;
  format: 'json' | 'toml';
  configPath: string;
}> = [
  {
    clientId: 'google-antigravity',
    displayName: 'Google Antigravity',
    format: 'json',
    configPath: '~/.gemini/config/mcp_config.json',
  },
  {
    clientId: 'openai-codex',
    displayName: 'OpenAI Codex',
    format: 'toml',
    configPath: '~/.codex/config.toml',
  },
  {
    clientId: 'claude-code',
    displayName: 'Claude Code',
    format: 'json',
    configPath: '~/.claude.json',
  },
  {
    clientId: 'claude-desktop',
    displayName: 'Claude Desktop',
    format: 'json',
    configPath: '~/AppData/Roaming/Claude/claude_desktop_config.json',
  },
  {
    clientId: 'cursor',
    displayName: 'Cursor',
    format: 'json',
    configPath: '~/.cursor/mcp.json',
  },
];

function buildPluginIframeHtml(manifest: PluginManifestSummary): string {
  const cmds = (manifest.commands ?? [])
    .map(
      (c) =>
        `<span style="display:inline-block;padding:2px 6px;border:1px solid #334155;border-radius:3px;font-size:10px;margin:2px;">${c.title}</span>`
    )
    .join('');
  return `<!doctype html><html><body style="margin:0;padding:10px;background:#111827;color:#e5e7eb;font-family:Inter,sans-serif;font-size:11px;">
    <div style="font-weight:600;margin-bottom:4px;">${manifest.name} <span style="opacity:.6;">v${manifest.version}</span></div>
    <div style="color:#9ca3af;margin-bottom:8px;">${manifest.description ?? ''}</div>
    <div style="margin-bottom:6px;">${cmds}</div>
    <div style="font-size:10px;color:#60a5fa;">Sandboxed Plugin UI Preview (${manifest.id})</div>
  </body></html>`;
}

const BUILTIN_BROWSER_PLUGINS: readonly PluginManifestSummary[] = [
  {
    id: 'vector.geometric-composer',
    name: 'Geometric Composer',
    version: '1.0.0',
    apiVersion: '1.0',
    description:
      'Generates customizable modular geometric compositions (concentric rings, modular grids, and radial star bursts).',
    author: 'Vector Studio',
    permissions: ['doc:read', 'doc:write', 'ui:panel', 'storage:local'],
    commands: [
      { id: 'rings', title: 'Concentric Rings' },
      { id: 'grid', title: 'Modular Grid' },
      { id: 'radial-star', title: 'Radial Star' },
    ],
    ui: { entry: 'ui/index.html', title: 'Geometric Composer', width: 320, height: 380 },
  },
  {
    id: 'vector.experimental-type-lab',
    name: 'Experimental Type Lab',
    version: '1.0.0',
    apiVersion: '1.0',
    description:
      'Generates wave, radial, and staggered experimental typography layouts.',
    author: 'Vector Studio',
    permissions: ['doc:read', 'doc:write', 'ui:panel'],
    commands: [
      { id: 'wave', title: 'Wave Typography' },
      { id: 'radial', title: 'Radial Type Ring' },
      { id: 'stagger', title: 'Staggered Cascade' },
    ],
    ui: { entry: 'ui/index.html', title: 'Experimental Type Lab', width: 320, height: 360 },
  },
  {
    id: 'vector.palette-extractor',
    name: 'Palette Extractor',
    version: '1.0.0',
    apiVersion: '1.0',
    description:
      'Analyzes fills and strokes of selected nodes or active page and generates an organized swatch bar with OKLCH labels.',
    author: 'Vector Studio',
    permissions: ['doc:read', 'doc:write', 'ui:panel', 'storage:local'],
    commands: [{ id: 'extract', title: 'Extract Palette Swatches' }],
    ui: { entry: 'ui/index.html', title: 'Palette Extractor', width: 340, height: 360 },
  },
  {
    id: 'vector.batch-layer-ops',
    name: 'Batch Layer Ops',
    version: '1.0.0',
    apiVersion: '1.0',
    description:
      'Batch rename (prefix/suffix/regex), sequential numbering, lock/unlock, opacity, and align operations.',
    author: 'Vector Studio',
    permissions: ['doc:read', 'doc:write', 'ui:panel'],
    commands: [
      { id: 'rename', title: 'Batch Rename' },
      { id: 'number', title: 'Sequential Numbering' },
      { id: 'lock', title: 'Batch Lock / Unlock' },
      { id: 'opacity', title: 'Batch Opacity' },
      { id: 'align', title: 'Batch Align' },
    ],
    ui: { entry: 'ui/index.html', title: 'Batch Layer Ops', width: 320, height: 400 },
  },
  {
    id: 'vector.svg-batch-bridge',
    name: 'SVG Batch Bridge',
    version: '1.0.0',
    apiVersion: '1.0',
    description:
      'Normalizes nodes into SVG-ready export frames and imports structured SVG path snippets.',
    author: 'Vector Studio',
    permissions: ['doc:read', 'doc:write', 'export', 'ui:panel'],
    commands: [
      { id: 'prepare-export', title: 'Prepare & Export SVG' },
      { id: 'import-snippets', title: 'Import Path Snippets' },
    ],
    ui: { entry: 'ui/index.html', title: 'SVG Batch Bridge', width: 340, height: 380 },
  },
];

function formatClientConfigSnippet(
  format: 'json' | 'toml',
  entry: ClientRegistrationEntry
): { content: string; serverKey: string } {
  const serverKey = entry.serverKey?.trim() || 'vector';
  if (format === 'toml') {
    const lines: string[] = [`[mcp_servers.${serverKey}]`];
    if (entry.transport === 'streamable_http' && entry.url) {
      lines.push(`url = ${JSON.stringify(entry.url)}`);
    } else {
      lines.push(`command = ${JSON.stringify(entry.command || 'node')}`);
      const args = entry.args ?? ['packages/mcp-server/dist/cli-stdio.js'];
      lines.push(`args = [${args.map((a) => JSON.stringify(a)).join(', ')}]`);
    }
    lines.push(`enabled = ${entry.enabled !== false}`);
    return { content: `${lines.join('\n')}\n`, serverKey };
  }

  const serverBody: Record<string, unknown> =
    entry.transport === 'streamable_http' && entry.url
      ? {
          url: entry.url,
          ...(entry.headers ? { headers: entry.headers } : {}),
        }
      : {
          command: entry.command || 'node',
          args: entry.args ?? ['packages/mcp-server/dist/cli-stdio.js'],
          ...(entry.env ? { env: entry.env } : {}),
        };
  const doc = {
    mcpServers: {
      [serverKey]: serverBody,
    },
  };
  return { content: `${JSON.stringify(doc, null, 2)}\n`, serverKey };
}

function buildUnifiedDiff(
  targetPath: string,
  beforeContent: string,
  afterContent: string
): string {
  const beforeLines = beforeContent ? beforeContent.trimEnd().split('\n') : [];
  const afterLines = afterContent.trimEnd().split('\n');
  const out = [
    `--- ${targetPath}`,
    `+++ ${targetPath}`,
    `@@ -1,${beforeLines.length} +1,${afterLines.length} @@`,
  ];
  for (const line of beforeLines) out.push(`-${line}`);
  for (const line of afterLines) out.push(`+${line}`);
  return out.join('\n');
}

function pickFileViaInput(accept: string): Promise<File | null> {
  if (typeof document === 'undefined') {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.style.display = 'none';

    let settled = false;
    const cleanup = () => {
      input.remove();
    };

    input.addEventListener('change', () => {
      if (settled) return;
      settled = true;
      const file = input.files?.[0] ?? null;
      cleanup();
      resolve(file);
    });

    input.addEventListener('cancel', () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(null);
    });

    const onWindowFocus = () => {
      setTimeout(() => {
        if (!settled) {
          settled = true;
          cleanup();
          resolve(null);
        }
      }, 350);
    };
    window.addEventListener('focus', onWindowFocus, { once: true });

    document.body.appendChild(input);
    input.click();
  });
}

function triggerBrowserDownload(
  fileName: string,
  data: Uint8Array | string,
  mimeType: string
): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined') {
    return false;
  }

  let part: BlobPart;
  if (typeof data === 'string') {
    part = data;
  } else {
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    part = copy.buffer;
  }

  const blob = new Blob([part], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

const WEB_AI_CONFIG_STORAGE_KEY = 'vector_web_ai_config_v1';

function createDefaultAiHostConfig(): AiHostConfig {
  return {
    activeEngine: 'agy',
    cliModelOverrides: {},
    providers: {
      'openai-compatible': {
        baseUrl: 'https://api.openai.com/v1',
        apiKey: '',
        model: 'gpt-4o-mini',
      },
      gemini: {
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        apiKey: '',
        model: 'gemini-2.5-flash',
      },
      anthropic: {
        baseUrl: 'https://api.anthropic.com/v1',
        apiKey: '',
        model: 'claude-3-5-sonnet-latest',
      },
      ollama: {
        baseUrl: 'http://127.0.0.1:11434/v1',
        apiKey: '',
        model: 'qwen2.5:14b',
      },
    },
    updatedAt: new Date().toISOString(),
  };
}

function mergeAiHostConfig(
  base: AiHostConfig,
  patch?: DeepPartial<AiHostConfig>
): AiHostConfig {
  if (!patch) return cloneDocument(base);
  const next: AiHostConfig = {
    activeEngine: patch.activeEngine ?? base.activeEngine,
    cliModelOverrides: {
      ...base.cliModelOverrides,
      ...(patch.cliModelOverrides ?? {}),
    },
    providers: {
      'openai-compatible': {
        ...base.providers['openai-compatible'],
        ...(patch.providers?.['openai-compatible'] ?? {}),
      },
      gemini: {
        ...base.providers.gemini,
        ...(patch.providers?.gemini ?? {}),
      },
      anthropic: {
        ...base.providers.anthropic,
        ...(patch.providers?.anthropic ?? {}),
      },
      ollama: {
        ...base.providers.ollama,
        ...(patch.providers?.ollama ?? {}),
      },
    },
    updatedAt: new Date().toISOString(),
  };
  return next;
}

export class WebDaemonPlatformBridge implements PlatformBridge {
  readonly kind = 'web' as const;

  private readonly mcpServers = new Map<string, McpServerConfig>();
  private readonly mcpHealth = new Map<string, McpServerHealth>();
  private readonly mcpTools = new Map<string, McpToolInfo[]>();
  private readonly mcpResources = new Map<string, McpResourceInfo[]>();
  private readonly mcpSessions = new Map<string, string>();
  private readonly mcpAudit: McpCallAuditEntry[] = [];
  private readonly mcpBackups = new Map<ExternalMcpClientId, string>();
  private readonly browserPlugins = new Map<string, BrowserPluginRecord>();
  private readonly aiListeners = new Set<(event: AiStreamEvent) => void>();
  private readonly activeWebRuns = new Set<string>();
  private webAiConfig: AiHostConfig = createDefaultAiHostConfig();

  constructor() {
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        const saved = window.localStorage.getItem(WEB_AI_CONFIG_STORAGE_KEY);
        if (saved) {
          this.webAiConfig = mergeAiHostConfig(
            this.webAiConfig,
            JSON.parse(saved) as DeepPartial<AiHostConfig>
          );
        }
      } catch {
        // Ignore invalid localStorage payload
      }
    }
    // Seed default Vector Local Streamable HTTP server
    const defaultHttp = BUILTIN_WEB_MCP_PRESETS[1]!;
    const initCfg: McpServerConfig = {
      id: defaultHttp.presetId,
      ...defaultHttp.defaultConfig,
    };
    this.mcpServers.set(initCfg.id, initCfg);
    this.mcpHealth.set(initCfg.id, {
      serverId: initCfg.id,
      name: initCfg.name,
      transport: initCfg.transport,
      enabled: initCfg.enabled,
      status: 'disconnected',
      toolCount: 0,
      resourceCount: 0,
    });

    // Seed all 5 builtin plugins
    const now = new Date().toISOString();
    for (const manifest of BUILTIN_BROWSER_PLUGINS) {
      this.browserPlugins.set(manifest.id, {
        manifest,
        enabled: true,
        hasUi: Boolean(manifest.ui?.entry),
        permissions: [...manifest.permissions],
        installedAt: now,
        errorCount: 0,
        uiHtml: buildPluginIframeHtml(manifest),
        errorLog: [],
      });
    }
  }

  private pushAudit(entry: Omit<McpCallAuditEntry, 'id' | 'timestamp'>): void {
    this.mcpAudit.unshift({
      ...entry,
      id: `audit_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
    });
    if (this.mcpAudit.length > 100) {
      this.mcpAudit.length = 100;
    }
  }

  private async jsonRpcPost(
    cfg: McpServerConfig,
    method: string,
    params: Record<string, unknown> = {},
    isNotification = false
  ): Promise<Record<string, unknown>> {
    if (!cfg.url) throw new Error('Streamable HTTP URL is missing.');
    if (typeof fetch === 'undefined') {
      throw new Error('fetch API is unavailable in this environment.');
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(cfg.headers ?? {}),
    };
    if (cfg.bearerToken) {
      headers.Authorization = `Bearer ${cfg.bearerToken}`;
    }
    const sessionId = this.mcpSessions.get(cfg.id);
    if (sessionId) {
      headers['mcp-session-id'] = sessionId;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.timeoutMs ?? 4000);
    try {
      const bodyPayload: Record<string, unknown> = isNotification
        ? { jsonrpc: '2.0', method, params }
        : { jsonrpc: '2.0', id: Date.now(), method, params };
      const res = await fetch(cfg.url, {
        method: 'POST',
        headers,
        body: JSON.stringify(bodyPayload),
        signal: controller.signal,
      });
      const returnedSessionId = res.headers?.get('mcp-session-id');
      if (returnedSessionId) {
        this.mcpSessions.set(cfg.id, returnedSessionId);
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      if (isNotification || res.status === 202) {
        return {};
      }
      const text = await res.text();
      // Handle either direct JSON or SSE data: line
      const trimmed = text.trim();
      if (trimmed.includes('data:')) {
        const lines = trimmed
          .split(/\r?\n/)
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trim())
          .filter(Boolean);
        const last = lines[lines.length - 1] ?? '{}';
        return JSON.parse(last) as Record<string, unknown>;
      }
      return (trimmed ? JSON.parse(trimmed) : {}) as Record<string, unknown>;
    } finally {
      clearTimeout(timer);
    }
  }

  async openProjectFile(): Promise<OpenedBinaryFile | null> {
    const file = await pickFileViaInput('.gfxproj,application/zip');
    if (!file) return null;
    const buffer = await file.arrayBuffer();
    return {
      fileName: file.name,
      bytes: new Uint8Array(buffer),
    };
  }

  async openProjectByPath(_filePath: string): Promise<OpenedBinaryFile | null> {
    return null;
  }

  async saveProjectFile(fileName: string, bytes: Uint8Array): Promise<boolean> {
    const normalizedName = fileName.toLowerCase().endsWith('.gfxproj')
      ? fileName
      : `${fileName}.gfxproj`;
    return triggerBrowserDownload(normalizedName, bytes, 'application/zip');
  }

  async saveProjectFileToPath(
    fileName: string,
    bytes: Uint8Array,
    _existingPath?: string
  ): Promise<SaveProjectResult> {
    const ok = await this.saveProjectFile(fileName, bytes);
    return { ok };
  }

  async importSvgFile(): Promise<OpenedTextFile | null> {
    const file = await pickFileViaInput('.svg,image/svg+xml');
    if (!file) return null;
    const content = await file.text();
    return {
      fileName: file.name,
      content,
    };
  }

  async importImageFile(): Promise<OpenedBinaryFile | null> {
    const file = await pickFileViaInput(
      'image/png,image/jpeg,image/webp,image/gif,.png,.jpg,.jpeg,.webp,.gif'
    );
    if (!file) return null;
    const buffer = await file.arrayBuffer();
    return {
      fileName: file.name,
      mimeType: file.type || 'image/png',
      bytes: new Uint8Array(buffer),
    };
  }

  async importPdfFile(): Promise<OpenedBinaryFile | null> {
    const file = await pickFileViaInput('.pdf,application/pdf');
    if (!file) return null;
    const buffer = await file.arrayBuffer();
    return {
      fileName: file.name,
      bytes: new Uint8Array(buffer),
    };
  }

  async importJsonFile(): Promise<OpenedTextFile | null> {
    const file = await pickFileViaInput('.json,application/json');
    if (!file) return null;
    const content = await file.text();
    return {
      fileName: file.name,
      content,
    };
  }

  async exportFile(
    fileName: string,
    data: Uint8Array | string,
    mimeType: string
  ): Promise<boolean> {
    return triggerBrowserDownload(fileName, data, mimeType);
  }

  async exportFormattedFile(
    req: ExportFormatRequest
  ): Promise<ExportFormatResult> {
    try {
      const assets: Record<string, Uint8Array> = {};
      if (req.assetsBase64) {
        for (const [k, b64] of Object.entries(req.assetsBase64)) {
          const bin = atob(b64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
          assets[k] = bytes;
        }
      }
      if (req.format === 'SVG') {
        const svg = exportNodesToSvg(req.doc, req.nodeIds, {
          pageId: req.pageId,
          includeBackground: req.includeBackground ?? !req.transparent,
          ...(Object.keys(assets).length > 0 ? { assets } : {}),
        });
        const ok = await this.exportFile(
          req.fileName,
          svg,
          'image/svg+xml;charset=utf-8'
        );
        return { ok, mimeType: 'image/svg+xml', warnings: [] };
      }
      if (req.format === 'HTML') {
        const html = exportNodesToHtml(req.doc, req.nodeIds, {
          pageId: req.pageId,
          title: req.doc.metadata.title,
          includeBackground: req.includeBackground ?? !req.transparent,
          includeCssVars: true,
        });
        const ok = await this.exportFile(
          req.fileName,
          html,
          'text/html;charset=utf-8'
        );
        return { ok, mimeType: 'text/html', warnings: [] };
      }
      if (req.format === 'CSS') {
        const css = exportCssVariables(req.doc);
        const ok = await this.exportFile(
          req.fileName,
          css,
          'text/css;charset=utf-8'
        );
        return { ok, mimeType: 'text/css', warnings: [] };
      }
      if (req.format === 'DESIGN_TOKENS') {
        const json = JSON.stringify(exportDesignTokensJson(req.doc), null, 2);
        const ok = await this.exportFile(
          req.fileName,
          json,
          'application/json;charset=utf-8'
        );
        return { ok, mimeType: 'application/json', warnings: [] };
      }
      if (req.format === 'FIGMA_BRIDGE') {
        const bundle = exportToFigmaBridgeBundle(req.doc, req.nodeIds, {
          pageId: req.pageId,
          includeBackground: req.includeBackground ?? !req.transparent,
        });
        const ok = await this.exportFile(
          req.fileName,
          JSON.stringify(bundle, null, 2),
          'application/json;charset=utf-8'
        );
        return {
          ok,
          mimeType: 'application/json',
          warnings: bundle.compatibilityNotes,
        };
      }
      if (req.format === 'JSON') {
        const ok = await this.exportFile(
          req.fileName,
          JSON.stringify(req.doc, null, 2),
          'application/json;charset=utf-8'
        );
        return { ok, mimeType: 'application/json', warnings: [] };
      }
      return {
        ok: false,
        warnings: [],
        error:
          'PDF print export requires Vector Desktop (Node.js PDF engine). Launch Vector Desktop for PDF with bleed/crop marks.',
      };
    } catch (err) {
      return {
        ok: false,
        warnings: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async getRecentDocs(): Promise<RecentDocEntry[]> {
    return [];
  }

  async clearRecentDocs(): Promise<boolean> {
    return true;
  }

  async walAppendTx(_docId: string, _tx: Transaction): Promise<boolean> {
    return false;
  }

  async walClear(_docId: string): Promise<boolean> {
    return false;
  }

  async createAutoBackup(
    _doc: DocumentState,
    _assetsBase64?: Record<string, string>
  ): Promise<boolean> {
    return false;
  }

  async checkRecovery(): Promise<RecoveryCandidate[]> {
    return [];
  }

  async restoreRecovery(_docId: string): Promise<RecoveryRestoreResult> {
    return { ok: false, error: 'Crash recovery requires Vector Desktop.' };
  }

  async discardRecovery(_docId: string): Promise<boolean> {
    return false;
  }

  async listSystemFonts(): Promise<string[]> {
    const fonts = new Set<string>(DEFAULT_WEB_FONT_LIST);
    if (typeof document !== 'undefined' && document.fonts) {
      for (const face of document.fonts) {
        const clean = face.family.replace(/^['"]|['"]$/g, '').trim();
        if (clean) fonts.add(clean);
      }
    }
    return Array.from(fonts).sort((a, b) => a.localeCompare(b));
  }

  async getDaemonConnection(): Promise<DaemonConnectionInfo | null> {
    if (typeof window === 'undefined') {
      return null;
    }

    try {
      const params = new URLSearchParams(window.location.search);
      const wsParam = params.get('ws');
      const tokenParam = params.get('token') ?? undefined;
      if (wsParam && (wsParam.startsWith('ws://') || wsParam.startsWith('wss://'))) {
        return {
          wsUrl: wsParam,
          ...(tokenParam ? { token: tokenParam } : {}),
        };
      }
    } catch {
      // Ignore malformed location URL
    }

    if (typeof fetch === 'undefined') {
      return null;
    }

    const candidates = ['/runtime', 'http://127.0.0.1:43110/runtime'];
    for (const url of candidates) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 800);
      try {
        const res = await fetch(url, {
          method: 'GET',
          signal: controller.signal,
        });
        if (!res.ok) continue;
        const json = (await res.json()) as Partial<DaemonConnectionInfo>;
        if (json && typeof json.wsUrl === 'string' && json.wsUrl.length > 0) {
          return {
            wsUrl: json.wsUrl,
            ...(typeof json.httpUrl === 'string' ? { httpUrl: json.httpUrl } : {}),
            ...(typeof json.token === 'string' ? { token: json.token } : {}),
            ...(typeof json.activeDocId === 'string'
              ? { activeDocId: json.activeDocId }
              : {}),
          };
        }
      } catch {
        // Daemon not running on this endpoint
      } finally {
        clearTimeout(timer);
      }
    }

    return null;
  }

  // ==================== MCP Client Fallback ====================

  async mcpClientListPresets(): Promise<McpPresetProfile[]> {
    return BUILTIN_WEB_MCP_PRESETS.map((p) => cloneDocument(p));
  }

  async mcpClientGetState(): Promise<McpClientStateSnapshot> {
    const health: Record<string, McpServerHealth> = {};
    for (const [id, h] of this.mcpHealth.entries()) health[id] = { ...h };
    const toolsByServer: Record<string, McpToolInfo[]> = {};
    for (const [id, list] of this.mcpTools.entries()) toolsByServer[id] = [...list];
    const resourcesByServer: Record<string, McpResourceInfo[]> = {};
    for (const [id, list] of this.mcpResources.entries()) {
      resourcesByServer[id] = [...list];
    }
    return {
      servers: Array.from(this.mcpServers.values()).map((s) => cloneDocument(s)),
      health,
      toolsByServer,
      resourcesByServer,
      auditLog: [...this.mcpAudit],
    };
  }

  async mcpClientUpsertServer(config: McpServerConfig): Promise<McpServerConfig> {
    const copy = cloneDocument(config);
    this.mcpServers.set(copy.id, copy);
    const prev = this.mcpHealth.get(copy.id);
    this.mcpHealth.set(copy.id, {
      serverId: copy.id,
      name: copy.name,
      transport: copy.transport,
      enabled: copy.enabled,
      status: copy.enabled ? prev?.status ?? 'disconnected' : 'disabled',
      toolCount: prev?.toolCount ?? 0,
      resourceCount: prev?.resourceCount ?? 0,
      ...(prev?.lastError ? { lastError: prev.lastError } : {}),
    });
    return cloneDocument(copy);
  }

  async mcpClientRemoveServer(serverId: string): Promise<boolean> {
    const existed = this.mcpServers.delete(serverId);
    this.mcpHealth.delete(serverId);
    this.mcpTools.delete(serverId);
    this.mcpResources.delete(serverId);
    this.mcpSessions.delete(serverId);
    return existed;
  }

  async mcpClientConnect(serverId: string): Promise<McpServerHealth> {
    const cfg = this.mcpServers.get(serverId);
    if (!cfg) {
      throw new Error(`MCP server "${serverId}" not found.`);
    }
    const start = Date.now();
    if (!cfg.enabled) {
      const h: McpServerHealth = {
        serverId,
        name: cfg.name,
        transport: cfg.transport,
        enabled: false,
        status: 'disabled',
        toolCount: 0,
        resourceCount: 0,
      };
      this.mcpHealth.set(serverId, h);
      return h;
    }

    if (cfg.transport === 'stdio') {
      const msg =
        'Desktop required for local stdio MCP servers. In Web mode, use Streamable HTTP or launch Vector Desktop.';
      const h: McpServerHealth = {
        serverId,
        name: cfg.name,
        transport: cfg.transport,
        enabled: true,
        status: 'error',
        lastCheckedAt: new Date().toISOString(),
        lastError: msg,
        toolCount: 0,
        resourceCount: 0,
      };
      this.mcpHealth.set(serverId, h);
      this.pushAudit({
        serverId,
        serverName: cfg.name,
        action: 'connect',
        ok: false,
        durationMs: Date.now() - start,
        error: msg,
      });
      return h;
    }

    try {
      this.mcpSessions.delete(serverId);
      const initRes = await this.jsonRpcPost(cfg, 'initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'vector-web', version: '0.1.0' },
      });
      await this.jsonRpcPost(cfg, 'notifications/initialized', {}, true).catch(
        () => {}
      );
      const resultObj = (initRes.result ?? {}) as {
        serverInfo?: { name: string; version: string };
      };
      let tools: McpToolInfo[] = [];
      let resources: McpResourceInfo[] = [];
      try {
        const tRes = await this.jsonRpcPost(cfg, 'tools/list', {});
        const rawTools =
          ((tRes.result as { tools?: Array<Record<string, unknown>> })?.tools ??
            []);
        tools = rawTools.map((t) => {
          const name = String(t.name ?? '');
          const blocked = cfg.blockedTools?.includes(name) ?? false;
          const allowed =
            !blocked &&
            (cfg.allowedTools === undefined || cfg.allowedTools.includes(name));
          return {
            name,
            title: typeof t.title === 'string' ? t.title : undefined,
            description:
              typeof t.description === 'string' ? t.description : undefined,
            inputSchema:
              (t.inputSchema as Record<string, unknown>) ?? { type: 'object' },
            allowed,
            ...(allowed ? {} : { blockReason: 'Denied by server tool policy' }),
          };
        });
      } catch {
        // Optional tools/list
      }
      try {
        const rRes = await this.jsonRpcPost(cfg, 'resources/list', {});
        const rawResources =
          ((
            rRes.result as { resources?: Array<Record<string, unknown>> }
          )?.resources ?? []);
        resources = rawResources.map((r) => ({
          uri: String(r.uri ?? ''),
          name: String(r.name ?? r.uri ?? ''),
          description:
            typeof r.description === 'string' ? r.description : undefined,
          mimeType: typeof r.mimeType === 'string' ? r.mimeType : undefined,
        }));
      } catch {
        // Optional resources/list
      }

      this.mcpTools.set(serverId, tools);
      this.mcpResources.set(serverId, resources);
      const latencyMs = Date.now() - start;
      const h: McpServerHealth = {
        serverId,
        name: cfg.name,
        transport: cfg.transport,
        enabled: true,
        status: 'connected',
        latencyMs,
        lastCheckedAt: new Date().toISOString(),
        connectedAt: new Date().toISOString(),
        serverInfo: resultObj.serverInfo,
        toolCount: tools.length,
        resourceCount: resources.length,
      };
      this.mcpHealth.set(serverId, h);
      this.pushAudit({
        serverId,
        serverName: cfg.name,
        action: 'connect',
        ok: true,
        durationMs: latencyMs,
        summary: `Connected (${tools.length} tools, ${resources.length} resources)`,
      });
      return h;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const latencyMs = Date.now() - start;
      const h: McpServerHealth = {
        serverId,
        name: cfg.name,
        transport: cfg.transport,
        enabled: true,
        status: 'error',
        latencyMs,
        lastCheckedAt: new Date().toISOString(),
        lastError: msg,
        toolCount: 0,
        resourceCount: 0,
      };
      this.mcpHealth.set(serverId, h);
      this.pushAudit({
        serverId,
        serverName: cfg.name,
        action: 'connect',
        ok: false,
        durationMs: latencyMs,
        error: msg,
      });
      return h;
    }
  }

  async mcpClientDisconnect(serverId: string): Promise<McpServerHealth> {
    const cfg = this.mcpServers.get(serverId);
    this.mcpSessions.delete(serverId);
    const h: McpServerHealth = {
      serverId,
      name: cfg?.name ?? serverId,
      transport: cfg?.transport ?? 'streamable_http',
      enabled: cfg?.enabled ?? true,
      status: 'disconnected',
      toolCount: 0,
      resourceCount: 0,
    };
    this.mcpHealth.set(serverId, h);
    this.pushAudit({
      serverId,
      serverName: h.name,
      action: 'disconnect',
      ok: true,
      durationMs: 0,
      summary: 'Disconnected',
    });
    return h;
  }

  async mcpClientCallTool(
    serverId: string,
    toolName: string,
    args: Record<string, unknown> = {}
  ): Promise<McpCallToolResult> {
    const cfg = this.mcpServers.get(serverId);
    if (!cfg) throw new Error(`MCP server "${serverId}" not found.`);
    const start = Date.now();
    const blocked = cfg.blockedTools?.includes(toolName) ?? false;
    const allowed =
      !blocked &&
      (cfg.allowedTools === undefined || cfg.allowedTools.includes(toolName));

    if (!allowed) {
      const msg = `Tool "${toolName}" is blocked by server policy.`;
      this.pushAudit({
        serverId,
        serverName: cfg.name,
        action: 'call_tool',
        toolName,
        args,
        ok: false,
        deniedByPolicy: true,
        durationMs: Date.now() - start,
        error: msg,
      });
      return { content: [{ type: 'text', text: msg }], isError: true };
    }

    if (cfg.transport === 'stdio') {
      const msg = 'Desktop required for local stdio tool execution.';
      this.pushAudit({
        serverId,
        serverName: cfg.name,
        action: 'call_tool',
        toolName,
        args,
        ok: false,
        durationMs: Date.now() - start,
        error: msg,
      });
      return { content: [{ type: 'text', text: msg }], isError: true };
    }

    try {
      const res = await this.jsonRpcPost(cfg, 'tools/call', {
        name: toolName,
        arguments: args,
      });
      const out = (res.result ?? {
        content: [{ type: 'text', text: JSON.stringify(res) }],
      }) as McpCallToolResult;
      this.pushAudit({
        serverId,
        serverName: cfg.name,
        action: 'call_tool',
        toolName,
        args,
        ok: !out.isError,
        durationMs: Date.now() - start,
        summary: out.isError ? 'Tool returned error' : 'Tool executed',
      });
      return out;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.pushAudit({
        serverId,
        serverName: cfg.name,
        action: 'call_tool',
        toolName,
        args,
        ok: false,
        durationMs: Date.now() - start,
        error: msg,
      });
      return { content: [{ type: 'text', text: msg }], isError: true };
    }
  }

  // ==================== Client Auto-Config Fallback ====================

  async mcpClientDetectClients(): Promise<ClientDetectionResult[]> {
    return EXTERNAL_CLIENT_SPECS.map((spec) => ({
      clientId: spec.clientId,
      displayName: spec.displayName,
      format: spec.format,
      configPath: spec.configPath,
      installed: false,
      binaryFound: false,
      configDirExists: false,
      configExists: false,
      vectorRegistered: false,
      existingServerNames: [],
      verificationStatus: 'not_installed',
      notes:
        'Desktop required for local stdio / OS config file writes. Use Preview Diff below to copy JSON/TOML snippets.',
    }));
  }

  async mcpClientPreviewRegistration(
    clientId: ExternalMcpClientId,
    entry: ClientRegistrationEntry
  ): Promise<ClientRegistrationPreview> {
    const spec =
      EXTERNAL_CLIENT_SPECS.find((c) => c.clientId === clientId) ??
      EXTERNAL_CLIENT_SPECS[0]!;
    const { content, serverKey } = formatClientConfigSnippet(spec.format, entry);
    const beforeContent = '';
    return {
      clientId: spec.clientId,
      displayName: spec.displayName,
      format: spec.format,
      targetPath: spec.configPath,
      serverKey,
      existedBefore: false,
      preservedServers: [],
      beforeContent,
      afterContent: content,
      unifiedDiff: buildUnifiedDiff(spec.configPath, beforeContent, content),
      valid: true,
      validationErrors: [],
    };
  }

  async mcpClientApplyRegistration(
    clientId: ExternalMcpClientId,
    entry: ClientRegistrationEntry,
    confirmed: boolean
  ): Promise<ClientRegistrationResult> {
    const preview = await this.mcpClientPreviewRegistration(clientId, entry);
    if (!confirmed) {
      return {
        applied: false,
        clientId,
        targetPath: preview.targetPath,
        existedBefore: false,
        preservedServers: [],
        unifiedDiff: preview.unifiedDiff,
        validated: false,
        error: 'Explicit confirmation checkbox is required before applying registration.',
      };
    }
    this.mcpBackups.set(clientId, preview.beforeContent);
    return {
      applied: false,
      clientId,
      targetPath: preview.targetPath,
      existedBefore: false,
      preservedServers: [],
      unifiedDiff: preview.unifiedDiff,
      validated: preview.valid,
      error:
        'Desktop required for OS config file writes. Copy the previewed config snippet manually or run in Vector Desktop.',
    };
  }

  async mcpClientRevertRegistration(
    clientId: ExternalMcpClientId
  ): Promise<ClientRevertResult> {
    const spec =
      EXTERNAL_CLIENT_SPECS.find((c) => c.clientId === clientId) ??
      EXTERNAL_CLIENT_SPECS[0]!;
    return {
      reverted: false,
      targetPath: spec.configPath,
      backupPath: `${spec.configPath}.bak`,
      restoredBytes: 0,
      error: 'Desktop required to restore local OS config files from backup.',
    };
  }

  // ==================== Browser-Mode Plugin Registry ====================

  async pluginsList(): Promise<BrowserPluginRecord[]> {
    return Array.from(this.browserPlugins.values()).map((p) =>
      cloneDocument(p)
    );
  }

  async pluginsSetEnabled(pluginId: string, enabled: boolean): Promise<boolean> {
    const rec = this.browserPlugins.get(pluginId);
    if (!rec) return false;
    rec.enabled = enabled;
    return true;
  }

  async pluginsUninstall(pluginId: string): Promise<boolean> {
    return this.browserPlugins.delete(pluginId);
  }

  async pluginsInstallFromDir(
    manifestOrDir: string
  ): Promise<BrowserPluginRecord> {
    const trimmed = manifestOrDir.trim();
    if (!trimmed) {
      throw new Error('Provide a plugin JSON manifest or directory path.');
    }
    let parsed: PluginManifestSummary;
    if (trimmed.startsWith('{')) {
      const raw = JSON.parse(trimmed) as Partial<PluginManifestSummary>;
      if (!raw.id || !raw.name) {
        throw new Error('Plugin manifest JSON must include "id" and "name".');
      }
      parsed = {
        id: raw.id,
        name: raw.name,
        version: raw.version ?? '1.0.0',
        apiVersion: raw.apiVersion ?? '1.0',
        description: raw.description ?? 'Custom browser plugin manifest',
        author: raw.author ?? 'Custom',
        permissions: Array.isArray(raw.permissions)
          ? raw.permissions
          : ['doc:read', 'doc:write'],
        commands: Array.isArray(raw.commands)
          ? raw.commands
          : [{ id: 'run', title: 'Run Plugin' }],
        ui: raw.ui,
      };
    } else {
      throw new Error(
        'Desktop required to load plugins from local disk directories. Paste a vector-plugin.json manifest in Web mode.'
      );
    }
    const rec: BrowserPluginRecord = {
      manifest: parsed,
      enabled: true,
      hasUi: true,
      permissions: [...parsed.permissions],
      installedAt: new Date().toISOString(),
      errorCount: 0,
      uiHtml: buildPluginIframeHtml(parsed),
      errorLog: [],
    };
    this.browserPlugins.set(parsed.id, rec);
    return cloneDocument(rec);
  }

  async pluginsRun(
    pluginId: string,
    command?: string,
    payload?: unknown,
    docContext?: PluginDocRuntimeContext
  ): Promise<PluginExecutionSummary> {
    const start = Date.now();
    const rec = this.browserPlugins.get(pluginId);
    if (!rec) {
      return {
        ok: false,
        pluginId,
        createdNodeIds: [],
        modifiedNodeIds: [],
        deletedNodeIds: [],
        opCount: 0,
        durationMs: Date.now() - start,
        logs: [],
        error: {
          code: 'PLUGIN_NOT_FOUND',
          message: `Plugin "${pluginId}" is not installed.`,
        },
      };
    }
    if (!rec.enabled) {
      return {
        ok: false,
        pluginId,
        createdNodeIds: [],
        modifiedNodeIds: [],
        deletedNodeIds: [],
        opCount: 0,
        durationMs: Date.now() - start,
        logs: [],
        error: {
          code: 'PLUGIN_DISABLED',
          message: `Plugin "${pluginId}" is disabled.`,
        },
      };
    }
    if (!docContext) {
      return {
        ok: false,
        pluginId,
        createdNodeIds: [],
        modifiedNodeIds: [],
        deletedNodeIds: [],
        opCount: 0,
        durationMs: Date.now() - start,
        logs: [],
        error: {
          code: 'INVALID_OPERATION',
          message: 'Active DocumentStore context is required.',
        },
      };
    }

    const cmd = command ?? rec.manifest.commands?.[0]?.id ?? 'run';
    const logs: string[] = [`Running ${pluginId} (${cmd}) in browser sandbox`];
    const exportsOut: NonNullable<PluginExecutionSummary['exports']> = [];

    try {
      const store = docContext.store;
      const doc = store.getState();
      const pageId = doc.activePageId;
      const selection = docContext.getSelection();
      const ops: DocOp[] = [];
      let nextSelection: NodeId[] | null = null;

      if (pluginId === 'vector.geometric-composer') {
        const groupId = createNodeId();
        const group: GroupNode = {
          ...createBaseNodeFields('GROUP', {
            id: groupId,
            name: `Geometric Composer (${cmd})`,
            parentId: pageId,
            transform: [1, 0, 0, 1, 140, 140],
            size: { width: 240, height: 240 },
          }),
        };
        ops.push({ op: 'create_node', parentId: pageId, node: group });

        if (cmd === 'grid') {
          for (let r = 0; r < 3; r += 1) {
            for (let c = 0; c < 3; c += 1) {
              const sid = createNodeId();
              const shape: ShapeNode = {
                ...createBaseNodeFields('SHAPE', {
                  id: sid,
                  name: `Grid Tile ${r + 1}-${c + 1}`,
                  parentId: groupId,
                  transform: [1, 0, 0, 1, c * 64, r * 64],
                  size: { width: 52, height: 52 },
                  fills: [
                    {
                      id: `f_${sid}`,
                      type: 'SOLID',
                      visible: true,
                      opacity: 0.9,
                      blendMode: 'NORMAL',
                      color: {
                        r: 0.15 + c * 0.25,
                        g: 0.45 + r * 0.15,
                        b: 0.92 - c * 0.15,
                        a: 1,
                      },
                    },
                  ],
                }),
                shapeKind: 'RECTANGLE',
                cornerRadii: [8, 8, 8, 8],
              };
              ops.push({ op: 'create_node', parentId: groupId, node: shape });
            }
          }
        } else if (cmd === 'radial-star') {
          const count = 6;
          for (let i = 0; i < count; i += 1) {
            const angle = (i / count) * Math.PI * 2;
            const sid = createNodeId();
            const star: ShapeNode = {
              ...createBaseNodeFields('SHAPE', {
                id: sid,
                name: `Star ${i + 1}`,
                parentId: groupId,
                transform: [
                  1,
                  0,
                  0,
                  1,
                  100 + Math.cos(angle) * 70,
                  100 + Math.sin(angle) * 70,
                ],
                size: { width: 42, height: 42 },
                fills: [
                  {
                    id: `f_${sid}`,
                    type: 'SOLID',
                    visible: true,
                    opacity: 0.85,
                    blendMode: 'NORMAL',
                    color: { r: 0.95, g: 0.35 + i * 0.08, b: 0.25, a: 1 },
                  },
                ],
              }),
              shapeKind: 'STAR',
              pointCount: 5,
              innerRadius: 0.45,
            };
            ops.push({ op: 'create_node', parentId: groupId, node: star });
          }
        } else {
          // Concentric rings
          for (let i = 0; i < 4; i += 1) {
            const size = 220 - i * 44;
            const offset = i * 22;
            const sid = createNodeId();
            const ring: ShapeNode = {
              ...createBaseNodeFields('SHAPE', {
                id: sid,
                name: `Ring ${i + 1}`,
                parentId: groupId,
                transform: [1, 0, 0, 1, offset, offset],
                size: { width: size, height: size },
                fills: [],
                strokes: [
                  {
                    id: `s_${sid}`,
                    visible: true,
                    paints: [
                      {
                        id: `sp_${sid}`,
                        type: 'SOLID',
                        visible: true,
                        opacity: 1,
                        blendMode: 'NORMAL',
                        color: { r: 0.2 + i * 0.18, g: 0.52, b: 0.96, a: 1 },
                      },
                    ],
                    weight: 4,
                    align: 'CENTER',
                    cap: 'ROUND',
                    join: 'ROUND',
                    miterLimit: 4,
                    dashPattern: [],
                    dashOffset: 0,
                  },
                ],
              }),
              shapeKind: 'ELLIPSE',
            };
            ops.push({ op: 'create_node', parentId: groupId, node: ring });
          }
        }
        nextSelection = [groupId];
      } else if (pluginId === 'vector.experimental-type-lab') {
        const mode =
          cmd === 'radial'
            ? ('radialArray' as const)
            : cmd === 'stagger'
              ? ('stagger' as const)
              : ('wave' as const);
        const selText = selection
          .map((id) => doc.nodes[id])
          .find((n): n is TextNode => Boolean(n && n.type === 'TEXT'));
        if (selText) {
          ops.push({
            op: 'update_node',
            nodeId: selText.id,
            patch: {
              experimental: {
                mode,
                seed: 1337,
                params:
                  mode === 'radialArray'
                    ? { radius: 110, sweepDeg: 360, alignTangent: true }
                    : mode === 'stagger'
                      ? { offsetY: 14, groupSize: 1 }
                      : { amplitude: 22, frequency: 0.04, rotateToTangent: true },
              },
            },
          });
          nextSelection = [selText.id];
        } else {
          const tid = createNodeId();
          const tNode: TextNode = {
            ...createBaseNodeFields('TEXT', {
              id: tid,
              name: `Experimental Type (${cmd})`,
              parentId: pageId,
              transform: [1, 0, 0, 1, 140, 160],
              size: { width: 320, height: 140 },
              fills: [
                {
                  id: `f_${tid}`,
                  type: 'SOLID',
                  visible: true,
                  opacity: 1,
                  blendMode: 'NORMAL',
                  color: { r: 0.92, g: 0.94, b: 0.98, a: 1 },
                },
              ],
            }),
            rawText: 'VECTOR TYPOGRAPHY',
            runs: [
              {
                start: 0,
                end: 17,
                fontFamily: 'Inter',
                fontWeight: 700,
                fontStyle: 'normal',
                fontSize: 28,
                lineHeight: { unit: 'AUTO', value: 0 },
                letterSpacing: { unit: 'PIXELS', value: 1 },
              },
            ],
            boxMode: 'AREA_FIXED',
            writingMode: 'HORIZONTAL_TB',
            verticalAlign: 'TOP',
            textAlign: 'LEFT',
            experimental: {
              mode,
              seed: 1337,
              params:
                mode === 'radialArray'
                  ? { radius: 110, sweepDeg: 360, alignTangent: true }
                  : mode === 'stagger'
                    ? { offsetY: 14, groupSize: 1 }
                    : { amplitude: 22, frequency: 0.04, rotateToTangent: true },
            },
          };
          ops.push({ op: 'create_node', parentId: pageId, node: tNode });
          nextSelection = [tid];
        }
      } else if (pluginId === 'vector.palette-extractor') {
        const targetIds =
          selection.length > 0
            ? selection
            : doc.nodes[pageId]?.childIds ?? [];
        const colors: ColorRGBA[] = [];
        const seen = new Set<string>();
        for (const id of targetIds) {
          const n = doc.nodes[id];
          if (!n) continue;
          for (const f of n.fills) {
            if (f.visible && f.type === 'SOLID') {
              const hex = rgbaToHex(f.color, false);
              if (!seen.has(hex)) {
                seen.add(hex);
                colors.push(f.color);
              }
            }
          }
          for (const s of n.strokes) {
            if (!s.visible) continue;
            for (const p of s.paints) {
              if (p.visible && p.type === 'SOLID') {
                const hex = rgbaToHex(p.color, false);
                if (!seen.has(hex)) {
                  seen.add(hex);
                  colors.push(p.color);
                }
              }
            }
          }
        }
        if (colors.length === 0) {
          colors.push(
            { r: 0.23, g: 0.51, b: 0.96, a: 1 },
            { r: 0.06, g: 0.72, b: 0.5, a: 1 },
            { r: 0.96, g: 0.62, b: 0.04, a: 1 }
          );
        }

        const frameId = createNodeId();
        const barFrame: FrameNode = {
          ...createBaseNodeFields('FRAME', {
            id: frameId,
            name: 'Extracted Palette Bar',
            parentId: pageId,
            transform: [1, 0, 0, 1, 80, 420],
            size: { width: colors.length * 88 + 16, height: 92 },
            fills: [
              {
                id: `f_${frameId}`,
                type: 'SOLID',
                visible: true,
                opacity: 1,
                blendMode: 'NORMAL',
                color: { r: 0.12, g: 0.13, b: 0.16, a: 1 },
              },
            ],
          }),
          clipContent: false,
          layoutGrids: [],
          isArtboard: false,
        };
        ops.push({ op: 'create_node', parentId: pageId, node: barFrame });
        colors.slice(0, 8).forEach((c, idx) => {
          const hex = rgbaToHex(c, false);
          const ok = rgbaToOklch(c);
          const swId = createNodeId();
          const sw: ShapeNode = {
            ...createBaseNodeFields('SHAPE', {
              id: swId,
              name: `${hex} (${(ok.l * 100).toFixed(0)}%)`,
              parentId: frameId,
              transform: [1, 0, 0, 1, 12 + idx * 86, 12],
              size: { width: 74, height: 48 },
              fills: [
                {
                  id: `f_${swId}`,
                  type: 'SOLID',
                  visible: true,
                  opacity: 1,
                  blendMode: 'NORMAL',
                  color: c,
                },
              ],
            }),
            shapeKind: 'RECTANGLE',
            cornerRadii: [4, 4, 4, 4],
          };
          ops.push({ op: 'create_node', parentId: frameId, node: sw });
        });
        nextSelection = [frameId];
      } else if (pluginId === 'vector.batch-layer-ops') {
        const targetIds =
          selection.length > 0
            ? selection
            : doc.nodes[pageId]?.childIds ?? [];
        const targets = targetIds
          .map((id) => doc.nodes[id])
          .filter((n): n is SceneNode => Boolean(n));
        if (targets.length === 0) {
          throw new Error('No layers available on active page for batch op.');
        }
        const optsObj = (payload as Record<string, unknown>) ?? {};
        targets.forEach((n, idx) => {
          if (cmd === 'number') {
            ops.push({
              op: 'update_node',
              nodeId: n.id,
              patch: { name: `${String(idx + 1).padStart(2, '0')} ${n.name}` },
            });
          } else if (cmd === 'lock') {
            ops.push({
              op: 'update_node',
              nodeId: n.id,
              patch: { locked: !n.locked },
            });
          } else if (cmd === 'opacity') {
            const targetOpacity =
              typeof optsObj.opacity === 'number' ? optsObj.opacity : 0.75;
            ops.push({
              op: 'update_node',
              nodeId: n.id,
              patch: { opacity: Math.max(0, Math.min(1, targetOpacity)) },
            });
          } else if (cmd === 'align') {
            const m = [...n.transform] as [number, number, number, number, number, number];
            m[4] = targets[0]!.transform[4];
            ops.push({
              op: 'update_node',
              nodeId: n.id,
              patch: { transform: m },
            });
          } else {
            const prefix =
              typeof optsObj.prefix === 'string' ? optsObj.prefix : 'Layer_';
            ops.push({
              op: 'update_node',
              nodeId: n.id,
              patch: { name: `${prefix}${n.name}` },
            });
          }
        });
      } else if (pluginId === 'vector.svg-batch-bridge') {
        if (cmd === 'import-snippets') {
          const snippet =
            typeof (payload as { svg?: string })?.svg === 'string'
              ? (payload as { svg: string }).svg
              : '<svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="46" fill="#3b82f6" /></svg>';
          const { result, txResult } = insertSvgIntoStore(store, pageId, snippet, {
            name: 'SVG Snippet Import',
          });
          if (!txResult.ok) {
            throw new Error(txResult.error.message);
          }
          rec.lastRunAt = new Date().toISOString();
          docContext.setSelection([result.rootFrame.id]);
          return {
            ok: true,
            pluginId,
            txId: txResult.txId,
            version: txResult.version,
            createdNodeIds: txResult.createdNodeIds,
            modifiedNodeIds: txResult.modifiedNodeIds,
            deletedNodeIds: txResult.deletedNodeIds,
            opCount: 1,
            durationMs: Date.now() - start,
            logs: [...logs, `Imported SVG snippet (${result.nodes.length} nodes)`],
          };
        }

        // prepare-export
        const targetIds =
          selection.length > 0
            ? selection
            : doc.nodes[pageId]?.childIds ?? [];
        const svgContent = docContext.exportSvg
          ? docContext.exportSvg(targetIds)
          : exportNodesToSvg(doc, targetIds);
        exportsOut.push({
          format: 'SVG',
          mimeType: 'image/svg+xml',
          content: svgContent,
          nodeCount: targetIds.length,
        });
        // Also stamp export metadata on target nodes if available so tx history tracks it
        if (targetIds[0] && doc.nodes[targetIds[0]]) {
          const target = doc.nodes[targetIds[0]]!;
          ops.push({
            op: 'update_node',
            nodeId: target.id,
            patch: {
              pluginData: {
                ...(target.pluginData ?? {}),
                svgBatchBridge: { preparedAt: new Date().toISOString() },
              },
            },
          });
        }
      } else {
        // Custom installed plugin fallback: create a tagged shape proving real plugin dispatch
        const sid = createNodeId();
        const customShape: ShapeNode = {
          ...createBaseNodeFields('SHAPE', {
            id: sid,
            name: `${rec.manifest.name} Output`,
            parentId: pageId,
            transform: [1, 0, 0, 1, 100, 100],
            size: { width: 100, height: 100 },
            fills: [
              {
                id: `f_${sid}`,
                type: 'SOLID',
                visible: true,
                opacity: 1,
                blendMode: 'NORMAL',
                color: { r: 0.35, g: 0.55, b: 0.95, a: 1 },
              },
            ],
          }),
          shapeKind: 'RECTANGLE',
        };
        ops.push({ op: 'create_node', parentId: pageId, node: customShape });
        nextSelection = [sid];
      }

      let txRes: TransactionResult | null = null;
      if (ops.length > 0) {
        txRes = store.dispatch({
          txId: `plugin_${pluginId}_${createNodeId()}`,
          actor: 'plugin',
          actorDetail: pluginId,
          label: `${rec.manifest.name}: ${cmd}`,
          ops,
        });
        if (!txRes.ok) {
          throw new Error(txRes.error.message);
        }
      }
      if (nextSelection) {
        docContext.setSelection(nextSelection);
      }
      rec.lastRunAt = new Date().toISOString();
      return {
        ok: true,
        pluginId,
        txId: txRes?.txId,
        version: txRes?.ok ? txRes.version : doc.version,
        createdNodeIds: txRes?.ok ? txRes.createdNodeIds : [],
        modifiedNodeIds: txRes?.ok ? txRes.modifiedNodeIds : [],
        deletedNodeIds: txRes?.ok ? txRes.deletedNodeIds : [],
        opCount: ops.length,
        durationMs: Date.now() - start,
        logs,
        ...(exportsOut.length > 0 ? { exports: exportsOut } : {}),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      rec.errorCount += 1;
      rec.errorLog = [
        {
          timestamp: new Date().toISOString(),
          command: cmd,
          code: 'SANDBOX_RUNTIME_ERROR',
          message: msg,
        },
        ...(rec.errorLog ?? []),
      ].slice(0, 30);
      return {
        ok: false,
        pluginId,
        createdNodeIds: [],
        modifiedNodeIds: [],
        deletedNodeIds: [],
        opCount: 0,
        durationMs: Date.now() - start,
        logs,
        error: { code: 'SANDBOX_RUNTIME_ERROR', message: msg },
      };
    }
  }

  // ==================== P5 Frameless Window & Multi-Engine AI Fallback ====================

  async windowControl(
    _action: 'minimize' | 'maximize' | 'close' | 'isMaximized'
  ): Promise<boolean> {
    return false;
  }

  async setTitleBarTheme(_theme: 'light' | 'dark'): Promise<boolean> {
    return true;
  }

  async aiGetConfig(): Promise<AiHostConfig> {
    return cloneDocument(this.webAiConfig);
  }

  async aiSaveConfig(patch: DeepPartial<AiHostConfig>): Promise<AiHostConfig> {
    this.webAiConfig = mergeAiHostConfig(this.webAiConfig, patch);
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        window.localStorage.setItem(
          WEB_AI_CONFIG_STORAGE_KEY,
          JSON.stringify(this.webAiConfig)
        );
      } catch {
        // Ignore storage quota errors
      }
    }
    return cloneDocument(this.webAiConfig);
  }

  async aiDetectClis(): Promise<AiCliDetectionInfo[]> {
    return [
      {
        id: 'agy',
        displayName: 'Antigravity CLI (agy)',
        installed: false,
        installCommand: 'irm https://antigravity.google/cli/install.ps1 | iex',
        notes: 'Desktop required for local CLI subprocess detection & execution.',
      },
      {
        id: 'codex',
        displayName: 'Codex CLI',
        installed: false,
        installCommand: 'npm install -g @openai/codex',
        notes: 'Desktop required for local CLI subprocess detection & execution.',
      },
      {
        id: 'claude',
        displayName: 'Claude Code CLI',
        installed: false,
        installCommand: 'npm install -g @anthropic-ai/claude-code',
        notes: 'Desktop required for local CLI subprocess detection & execution.',
      },
    ];
  }

  async aiTestConnection(
    configOverride?: DeepPartial<AiHostConfig>
  ): Promise<AiTestConnectionResult> {
    const merged = mergeAiHostConfig(this.webAiConfig, configOverride);
    const engine = merged.activeEngine;
    if (engine === 'agy' || engine === 'codex' || engine === 'claude') {
      return {
        ok: false,
        engine,
        message: 'Local CLI engines require Vector Desktop.',
      };
    }
    if (engine === 'ollama') {
      const start = Date.now();
      const base = merged.providers.ollama.baseUrl.replace(/\/+$/, '');
      const modelsUrl = base.endsWith('/v1')
        ? `${base}/models`
        : `${base}/v1/models`;
      if (typeof fetch !== 'undefined') {
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 3000);
          const res = await fetch(modelsUrl, { signal: controller.signal });
          clearTimeout(timer);
          if (res.ok) {
            return {
              ok: true,
              engine,
              latencyMs: Date.now() - start,
              message: `Connected to local Ollama (${modelsUrl}).`,
            };
          }
          return {
            ok: false,
            engine,
            latencyMs: Date.now() - start,
            message: `Ollama responded with HTTP ${res.status}.`,
          };
        } catch (err) {
          return {
            ok: false,
            engine,
            message: err instanceof Error ? err.message : String(err),
          };
        }
      }
    }
    const profile = merged.providers[engine];
    if (!profile.apiKey.trim()) {
      return {
        ok: false,
        engine,
        message: 'API Key is empty. Please configure an API Key first.',
      };
    }
    return {
      ok: false,
      engine,
      message: 'API connection & tool-calling host require Vector Desktop.',
    };
  }

  async aiRunPrompt(
    request: AiRunPromptRequest
  ): Promise<{ ok: boolean; runId: string; error?: string }> {
    const runId =
      request.runId ?? `web_run_${Date.now().toString(36)}_${createNodeId()}`;
    const engine = request.engine ?? this.webAiConfig.activeEngine;
    this.activeWebRuns.add(runId);

    const emit = (ev: AiStreamEvent) => {
      for (const listener of this.aiListeners) {
        try {
          listener(ev);
        } catch {
          // Ignore listener exceptions
        }
      }
    };

    queueMicrotask(() => {
      if (!this.activeWebRuns.has(runId)) return;
      emit({
        runId,
        sessionId: request.sessionId,
        type: 'started',
        engine,
        timestamp: new Date().toISOString(),
      });
      const msg =
        'Web debug mode cannot execute local CLI or Desktop tool-calling host. Launch Vector Desktop to run AI engines directly on your canvas.';
      emit({
        runId,
        sessionId: request.sessionId,
        type: 'error',
        code: 'DESKTOP_REQUIRED',
        message: msg,
      });
      emit({
        runId,
        sessionId: request.sessionId,
        type: 'done',
        finalText: '',
        txIds: [],
      });
      this.activeWebRuns.delete(runId);
    });

    return { ok: true, runId };
  }

  async aiAbortRun(runId: string): Promise<boolean> {
    this.activeWebRuns.delete(runId);
    return true;
  }

  onAiEvent(listener: (event: AiStreamEvent) => void): () => void {
    this.aiListeners.add(listener);
    return () => {
      this.aiListeners.delete(listener);
    };
  }

  onWindowMaximizedChanged(
    _listener: (maximized: boolean) => void
  ): () => void {
    return () => {};
  }

  // ==================== T5 Clipboard Fallback ====================

  async copyImageToClipboard(pngBytes: Uint8Array): Promise<boolean> {
    if (!(pngBytes instanceof Uint8Array) || pngBytes.byteLength === 0) {
      return false;
    }
    try {
      if (
        typeof navigator !== 'undefined' &&
        navigator.clipboard &&
        typeof navigator.clipboard.write === 'function' &&
        typeof ClipboardItem !== 'undefined'
      ) {
        const copy = new Uint8Array(pngBytes.byteLength);
        copy.set(pngBytes);
        const blob = new Blob([copy.buffer], { type: 'image/png' });
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  async copyTextToClipboard(text: string): Promise<boolean> {
    if (typeof text !== 'string') {
      return false;
    }
    try {
      if (
        typeof navigator !== 'undefined' &&
        navigator.clipboard &&
        typeof navigator.clipboard.writeText === 'function'
      ) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // Fall through to execCommand fallback below if DOM is available
    }

    if (typeof document !== 'undefined' && document.body) {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.left = '-9999px';
        textarea.style.top = '-9999px';
        document.body.appendChild(textarea);
        textarea.select();
        const ok =
          typeof document.execCommand === 'function' &&
          document.execCommand('copy');
        textarea.remove();
        return Boolean(ok);
      } catch {
        return false;
      }
    }
    return false;
  }
}

export class ElectronPlatformBridge implements PlatformBridge {
  readonly kind = 'electron' as const;
  private readonly api: VectorElectronPreloadApi;
  private readonly fallback = new WebDaemonPlatformBridge();

  constructor(api: VectorElectronPreloadApi) {
    this.api = api;
  }

  openProjectFile(): Promise<OpenedBinaryFile | null> {
    if (this.api.openProjectFile) return this.api.openProjectFile();
    return this.fallback.openProjectFile();
  }

  openProjectByPath(filePath: string): Promise<OpenedBinaryFile | null> {
    if (this.api.openProjectByPath) return this.api.openProjectByPath(filePath);
    return this.fallback.openProjectByPath(filePath);
  }

  saveProjectFile(fileName: string, bytes: Uint8Array): Promise<boolean> {
    if (this.api.saveProjectFile) return this.api.saveProjectFile(fileName, bytes);
    return this.fallback.saveProjectFile(fileName, bytes);
  }

  saveProjectFileToPath(
    fileName: string,
    bytes: Uint8Array,
    existingPath?: string
  ): Promise<SaveProjectResult> {
    if (this.api.saveProjectFileToPath) {
      return this.api.saveProjectFileToPath(fileName, bytes, existingPath);
    }
    return this.fallback.saveProjectFileToPath(fileName, bytes, existingPath);
  }

  importSvgFile(): Promise<OpenedTextFile | null> {
    if (this.api.importSvgFile) return this.api.importSvgFile();
    return this.fallback.importSvgFile();
  }

  importImageFile(): Promise<OpenedBinaryFile | null> {
    if (this.api.importImageFile) return this.api.importImageFile();
    return this.fallback.importImageFile();
  }

  importPdfFile(): Promise<OpenedBinaryFile | null> {
    if (this.api.importPdfFile) return this.api.importPdfFile();
    return this.fallback.importPdfFile();
  }

  importJsonFile(): Promise<OpenedTextFile | null> {
    if (this.api.importJsonFile) return this.api.importJsonFile();
    return this.fallback.importJsonFile();
  }

  exportFile(
    fileName: string,
    data: Uint8Array | string,
    mimeType: string
  ): Promise<boolean> {
    if (this.api.exportFile) return this.api.exportFile(fileName, data, mimeType);
    return this.fallback.exportFile(fileName, data, mimeType);
  }

  exportFormattedFile(req: ExportFormatRequest): Promise<ExportFormatResult> {
    if (this.api.exportFormattedFile) {
      return this.api.exportFormattedFile(req);
    }
    return this.fallback.exportFormattedFile(req);
  }

  listSystemFonts(): Promise<string[]> {
    if (this.api.listSystemFonts) return this.api.listSystemFonts();
    return this.fallback.listSystemFonts();
  }

  getDaemonConnection(): Promise<DaemonConnectionInfo | null> {
    if (this.api.getDaemonConnection) return this.api.getDaemonConnection();
    return this.fallback.getDaemonConnection();
  }

  getRecentDocs(): Promise<RecentDocEntry[]> {
    if (this.api.getRecentDocs) return this.api.getRecentDocs();
    return this.fallback.getRecentDocs();
  }

  clearRecentDocs(): Promise<boolean> {
    if (this.api.clearRecentDocs) return this.api.clearRecentDocs();
    return this.fallback.clearRecentDocs();
  }

  walAppendTx(docId: string, tx: Transaction): Promise<boolean> {
    if (this.api.walAppendTx) return this.api.walAppendTx(docId, tx);
    return this.fallback.walAppendTx(docId, tx);
  }

  walClear(docId: string): Promise<boolean> {
    if (this.api.walClear) return this.api.walClear(docId);
    return this.fallback.walClear(docId);
  }

  createAutoBackup(
    doc: DocumentState,
    assetsBase64?: Record<string, string>
  ): Promise<boolean> {
    if (this.api.createAutoBackup) {
      return this.api.createAutoBackup(doc, assetsBase64);
    }
    return this.fallback.createAutoBackup(doc, assetsBase64);
  }

  checkRecovery(): Promise<RecoveryCandidate[]> {
    if (this.api.checkRecovery) return this.api.checkRecovery();
    return this.fallback.checkRecovery();
  }

  restoreRecovery(docId: string): Promise<RecoveryRestoreResult> {
    if (this.api.restoreRecovery) return this.api.restoreRecovery(docId);
    return this.fallback.restoreRecovery(docId);
  }

  discardRecovery(docId: string): Promise<boolean> {
    if (this.api.discardRecovery) return this.api.discardRecovery(docId);
    return this.fallback.discardRecovery(docId);
  }

  mcpClientListPresets(): Promise<McpPresetProfile[]> {
    if (this.api.mcpClientListPresets) return this.api.mcpClientListPresets();
    return this.fallback.mcpClientListPresets();
  }

  mcpClientGetState(): Promise<McpClientStateSnapshot> {
    if (this.api.mcpClientGetState) return this.api.mcpClientGetState();
    return this.fallback.mcpClientGetState();
  }

  mcpClientUpsertServer(config: McpServerConfig): Promise<McpServerConfig> {
    if (this.api.mcpClientUpsertServer) {
      return this.api.mcpClientUpsertServer(config);
    }
    return this.fallback.mcpClientUpsertServer(config);
  }

  mcpClientRemoveServer(serverId: string): Promise<boolean> {
    if (this.api.mcpClientRemoveServer) {
      return this.api.mcpClientRemoveServer(serverId);
    }
    return this.fallback.mcpClientRemoveServer(serverId);
  }

  mcpClientConnect(serverId: string): Promise<McpServerHealth> {
    if (this.api.mcpClientConnect) return this.api.mcpClientConnect(serverId);
    return this.fallback.mcpClientConnect(serverId);
  }

  mcpClientDisconnect(serverId: string): Promise<McpServerHealth> {
    if (this.api.mcpClientDisconnect) {
      return this.api.mcpClientDisconnect(serverId);
    }
    return this.fallback.mcpClientDisconnect(serverId);
  }

  mcpClientCallTool(
    serverId: string,
    toolName: string,
    args?: Record<string, unknown>
  ): Promise<McpCallToolResult> {
    if (this.api.mcpClientCallTool) {
      return this.api.mcpClientCallTool(serverId, toolName, args);
    }
    return this.fallback.mcpClientCallTool(serverId, toolName, args);
  }

  mcpClientDetectClients(): Promise<ClientDetectionResult[]> {
    if (this.api.mcpClientDetectClients) {
      return this.api.mcpClientDetectClients();
    }
    return this.fallback.mcpClientDetectClients();
  }

  mcpClientPreviewRegistration(
    clientId: ExternalMcpClientId,
    entry: ClientRegistrationEntry
  ): Promise<ClientRegistrationPreview> {
    if (this.api.mcpClientPreviewRegistration) {
      return this.api.mcpClientPreviewRegistration(clientId, entry);
    }
    return this.fallback.mcpClientPreviewRegistration(clientId, entry);
  }

  mcpClientApplyRegistration(
    clientId: ExternalMcpClientId,
    entry: ClientRegistrationEntry,
    confirmed: boolean
  ): Promise<ClientRegistrationResult> {
    if (this.api.mcpClientApplyRegistration) {
      return this.api.mcpClientApplyRegistration(clientId, entry, confirmed);
    }
    return this.fallback.mcpClientApplyRegistration(clientId, entry, confirmed);
  }

  mcpClientRevertRegistration(
    clientId: ExternalMcpClientId
  ): Promise<ClientRevertResult> {
    if (this.api.mcpClientRevertRegistration) {
      return this.api.mcpClientRevertRegistration(clientId);
    }
    return this.fallback.mcpClientRevertRegistration(clientId);
  }

  pluginsList(): Promise<BrowserPluginRecord[]> {
    if (this.api.pluginsList) return this.api.pluginsList();
    return this.fallback.pluginsList();
  }

  pluginsRun(
    pluginId: string,
    command?: string,
    payload?: unknown,
    docContext?: PluginDocRuntimeContext
  ): Promise<PluginExecutionSummary> {
    if (this.api.pluginsRun) {
      return this.api.pluginsRun(pluginId, command, payload);
    }
    return this.fallback.pluginsRun(pluginId, command, payload, docContext);
  }

  pluginsSetEnabled(pluginId: string, enabled: boolean): Promise<boolean> {
    if (this.api.pluginsSetEnabled) {
      return this.api.pluginsSetEnabled(pluginId, enabled);
    }
    return this.fallback.pluginsSetEnabled(pluginId, enabled);
  }

  pluginsUninstall(pluginId: string): Promise<boolean> {
    if (this.api.pluginsUninstall) return this.api.pluginsUninstall(pluginId);
    return this.fallback.pluginsUninstall(pluginId);
  }

  pluginsInstallFromDir(manifestOrDir: string): Promise<BrowserPluginRecord> {
    if (this.api.pluginsInstallFromDir) {
      return this.api.pluginsInstallFromDir(manifestOrDir);
    }
    return this.fallback.pluginsInstallFromDir(manifestOrDir);
  }

  windowControl(
    action: 'minimize' | 'maximize' | 'close' | 'isMaximized'
  ): Promise<boolean> {
    if (this.api.windowControl) {
      return this.api.windowControl(action);
    }
    return this.fallback.windowControl(action);
  }

  setTitleBarTheme(theme: 'light' | 'dark'): Promise<boolean> {
    if (this.api.setTitleBarTheme) {
      return this.api.setTitleBarTheme(theme);
    }
    return this.fallback.setTitleBarTheme(theme);
  }

  aiGetConfig(): Promise<AiHostConfig> {
    if (this.api.aiGetConfig) {
      return this.api.aiGetConfig();
    }
    return this.fallback.aiGetConfig();
  }

  aiSaveConfig(patch: DeepPartial<AiHostConfig>): Promise<AiHostConfig> {
    if (this.api.aiSaveConfig) {
      return this.api.aiSaveConfig(patch);
    }
    return this.fallback.aiSaveConfig(patch);
  }

  aiDetectClis(): Promise<AiCliDetectionInfo[]> {
    if (this.api.aiDetectClis) {
      return this.api.aiDetectClis();
    }
    return this.fallback.aiDetectClis();
  }

  aiTestConnection(
    configOverride?: DeepPartial<AiHostConfig>
  ): Promise<AiTestConnectionResult> {
    if (this.api.aiTestConnection) {
      return this.api.aiTestConnection(configOverride);
    }
    return this.fallback.aiTestConnection(configOverride);
  }

  aiRunPrompt(
    request: AiRunPromptRequest
  ): Promise<{ ok: boolean; runId: string; error?: string }> {
    if (this.api.aiRunPrompt) {
      return this.api.aiRunPrompt(request);
    }
    return this.fallback.aiRunPrompt(request);
  }

  aiAbortRun(runId: string): Promise<boolean> {
    if (this.api.aiAbortRun) {
      return this.api.aiAbortRun(runId);
    }
    return this.fallback.aiAbortRun(runId);
  }

  onAiEvent(listener: (event: AiStreamEvent) => void): () => void {
    if (this.api.onAiEvent) {
      return this.api.onAiEvent(listener);
    }
    return this.fallback.onAiEvent(listener);
  }

  onWindowMaximizedChanged(
    listener: (maximized: boolean) => void
  ): () => void {
    if (this.api.onWindowMaximizedChanged) {
      return this.api.onWindowMaximizedChanged(listener);
    }
    return this.fallback.onWindowMaximizedChanged(listener);
  }

  copyImageToClipboard(pngBytes: Uint8Array): Promise<boolean> {
    if (this.api.clipboardWriteImage) {
      return this.api.clipboardWriteImage(pngBytes);
    }
    return this.fallback.copyImageToClipboard(pngBytes);
  }

  copyTextToClipboard(text: string): Promise<boolean> {
    if (this.api.clipboardWriteText) {
      return this.api.clipboardWriteText(text);
    }
    return this.fallback.copyTextToClipboard(text);
  }
}

export function createPlatformBridge(): PlatformBridge {
  if (typeof window !== 'undefined' && window.vectorElectron) {
    return new ElectronPlatformBridge(window.vectorElectron);
  }
  return new WebDaemonPlatformBridge();
}
