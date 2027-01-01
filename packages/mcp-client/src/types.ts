import { z } from 'zod';

export const McpTransportKindSchema = z.enum(['stdio', 'streamable_http']);
export type McpTransportKind = z.infer<typeof McpTransportKindSchema>;

export const McpServerConfigSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    transport: McpTransportKindSchema,
    command: z.string().min(1).optional(),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
    cwd: z.string().min(1).optional(),
    url: z.string().min(1).optional(),
    headers: z.record(z.string(), z.string()).optional(),
    bearerToken: z.string().min(1).optional(),
    enabled: z.boolean(),
    allowedTools: z.array(z.string()).optional(),
    blockedTools: z.array(z.string()).optional(),
    description: z.string().optional(),
    presetId: z.string().optional(),
    timeoutMs: z.number().int().positive().max(300_000).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.transport === 'stdio' && !val.command) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['command'],
        message: 'stdio transport requires a non-empty command.',
      });
    }
    if (val.transport === 'streamable_http') {
      if (!val.url) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['url'],
          message: 'streamable_http transport requires a url.',
        });
      } else {
        try {
          const parsed = new URL(val.url);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['url'],
              message: 'streamable_http url must use http:// or https://.',
            });
          }
        } catch {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['url'],
            message: 'streamable_http url is not a valid URL.',
          });
        }
      }
    }
  });

export type McpServerConfig = z.infer<typeof McpServerConfigSchema>;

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

export interface McpReadResourceResult {
  contents: Array<{
    uri: string;
    mimeType?: string;
    text?: string;
    blob?: string;
  }>;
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
  serverInfo?: {
    name: string;
    version: string;
  };
  capabilities?: Record<string, unknown>;
  toolCount: number;
  resourceCount: number;
}

export interface McpCallAuditEntry {
  id: string;
  timestamp: string;
  serverId: string;
  serverName: string;
  action: 'connect' | 'disconnect' | 'ping' | 'list_tools' | 'list_resources' | 'read_resource' | 'call_tool';
  toolName?: string;
  resourceUri?: string;
  args?: unknown;
  ok: boolean;
  deniedByPolicy?: boolean;
  durationMs: number;
  summary?: string;
  error?: string;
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

export const ExternalMcpClientIdSchema = z.enum([
  'google-antigravity',
  'openai-codex',
  'claude-code',
  'claude-desktop',
  'cursor',
]);
export type ExternalMcpClientId = z.infer<typeof ExternalMcpClientIdSchema>;

export type ClientConfigFormat = 'json' | 'toml';

export type ClientVerificationStatus =
  | 'verified_format'
  | 'detected_unverified'
  | 'not_installed';

export type ClientPlatform =
  | 'win32'
  | 'darwin'
  | 'linux'
  | 'freebsd'
  | 'openbsd'
  | 'sunos'
  | 'aix'
  | 'android'
  | 'cygwin'
  | 'netbsd'
  | (string & {});

export interface ClientPathOverrides {
  homeDir?: string;
  appDataDir?: string;
  localAppDataDir?: string;
  /** Override PATH entries or explicit executable lookup for safe deterministic testing */
  pathEntries?: string[];
  platform?: ClientPlatform;
}

export interface ClientDetectionResult {
  clientId: ExternalMcpClientId;
  displayName: string;
  format: ClientConfigFormat;
  configPath: string;
  installed: boolean;
  binaryFound: boolean;
  binaryPath?: string;
  configDirExists: boolean;
  configExists: boolean;
  vectorRegistered: boolean;
  existingServerNames: string[];
  verificationStatus: ClientVerificationStatus;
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
  format: ClientConfigFormat;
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

export interface ClientRegistrationApplyOptions extends ClientPathOverrides {
  confirmed: boolean;
  timestamp?: string;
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
}

export interface ClientRevertResult {
  reverted: boolean;
  targetPath: string;
  backupPath: string;
  restoredBytes: number;
}
