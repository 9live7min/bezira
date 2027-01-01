import { spawn, type ChildProcess } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  collectSubtreeNodeIds,
  createInProcessMcpToolClient,
  type InProcessMcpToolDefinition,
  type McpBackend,
  type RuntimeDiscoveryInfo,
} from '@vector/mcp-server';
import { getVectorAppDataDir } from '@vector/storage/node';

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

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends Array<infer U>
    ? Array<U>
    : T[K] extends object
      ? DeepPartial<T[K]>
      : T[K];
};

export interface AiCliDetectionInfo {
  id: 'agy' | 'codex' | 'claude';
  displayName: string;
  installed: boolean;
  binaryPath?: string;
  version?: string;
  installCommand: string;
  notes: string;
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

export interface AiTestConnectionResult {
  ok: boolean;
  engine: AiEngineKind;
  message: string;
  latencyMs?: number;
  details?: string;
}

export interface CliSpawnPlan {
  command: string;
  args: string[];
  usesCmdWrapper: boolean;
  envPatch?: Record<string, string>;
}

export interface AiSynergyHostOptions {
  configPath?: string;
  tempDir?: string;
  getBackend?: () => McpBackend | null;
  getDaemonInfo?: () => RuntimeDiscoveryInfo | null;
  getStdioScriptPath?: () => string;
  emitEvent?: (event: AiStreamEvent) => void;
  fetchFn?: typeof fetch;
  env?: Record<string, string | undefined>;
  execPath?: string;
  platform?: NodeJS.Platform;
  existsSync?: (candidatePath: string) => boolean;
  readFileSync?: (filePath: string, encoding: BufferEncoding) => string;
  probeCliVersion?: (binaryPath: string) => Promise<string | undefined>;
  spawnCli?: (
    plan: CliSpawnPlan,
    options: { cwd?: string; env: Record<string, string | undefined> }
  ) => ChildProcess;
  maxToolRounds?: number;
  /** Maximum total wall-clock duration for a CLI run (default: 30 min). */
  cliTimeoutMs?: number;
  /** Maximum idle duration without CLI stdout/stderr progress before declaring stall (default: 5 min). */
  cliIdleTimeoutMs?: number;
}

const VALID_ENGINES = new Set<AiEngineKind>([
  'agy',
  'codex',
  'claude',
  'openai-compatible',
  'gemini',
  'anthropic',
  'ollama',
]);

const DEFAULT_MAX_TOOL_ROUNDS = 8;
const DEFAULT_CLI_IDLE_TIMEOUT_MS = 300_000; // 5 minutes without progress
const DEFAULT_CLI_MAX_TIMEOUT_MS = 1_800_000; // 30 minutes total hard cap

export function createDefaultAiHostConfig(): AiHostConfig {
  return {
    activeEngine: 'agy',
    cliModelOverrides: {},
    providers: {
      'openai-compatible': {
        baseUrl: '',
        apiKey: '',
        model: '',
      },
      gemini: {
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        apiKey: '',
        model: 'gemini-2.5-flash',
      },
      anthropic: {
        baseUrl: 'https://api.anthropic.com/v1',
        apiKey: '',
        model: 'claude-sonnet-4-20250514',
      },
      ollama: {
        baseUrl: 'http://127.0.0.1:11434/v1',
        apiKey: '',
        model: 'qwen2.5:14b',
      },
    },
    updatedAt: new Date(0).toISOString(),
  };
}

export function getDefaultAiConfigPath(): string {
  return path.join(getVectorAppDataDir(), 'ai-config.json');
}

function mergeProviderProfile(
  base: AiProviderProfileConfig,
  patch?: DeepPartial<AiProviderProfileConfig>
): AiProviderProfileConfig {
  if (!patch) return { ...base };
  return {
    baseUrl: typeof patch.baseUrl === 'string' ? patch.baseUrl : base.baseUrl,
    apiKey: typeof patch.apiKey === 'string' ? patch.apiKey : base.apiKey,
    model: typeof patch.model === 'string' ? patch.model : base.model,
  };
}

export function mergeAiHostConfig(
  current: AiHostConfig,
  patch?: DeepPartial<AiHostConfig>
): AiHostConfig {
  const base = createDefaultAiHostConfig();
  const prev: AiHostConfig = {
    activeEngine: VALID_ENGINES.has(current.activeEngine)
      ? current.activeEngine
      : base.activeEngine,
    cliModelOverrides: { ...(current.cliModelOverrides ?? {}) },
    providers: {
      'openai-compatible': mergeProviderProfile(
        base.providers['openai-compatible'],
        current.providers?.['openai-compatible']
      ),
      gemini: mergeProviderProfile(base.providers.gemini, current.providers?.gemini),
      anthropic: mergeProviderProfile(
        base.providers.anthropic,
        current.providers?.anthropic
      ),
      ollama: mergeProviderProfile(base.providers.ollama, current.providers?.ollama),
    },
    updatedAt: current.updatedAt || base.updatedAt,
  };

  if (!patch) {
    return prev;
  }

  const nextCliOverrides: Partial<Record<'agy' | 'codex' | 'claude', string>> = {
    ...prev.cliModelOverrides,
  };
  if (patch.cliModelOverrides) {
    for (const cliId of ['agy', 'codex', 'claude'] as const) {
      const val = patch.cliModelOverrides[cliId];
      if (typeof val === 'string') {
        const trimmed = val.trim();
        if (trimmed) {
          nextCliOverrides[cliId] = trimmed;
        } else {
          delete nextCliOverrides[cliId];
        }
      }
    }
  }

  const nextEngine =
    patch.activeEngine && VALID_ENGINES.has(patch.activeEngine)
      ? patch.activeEngine
      : prev.activeEngine;

  return {
    activeEngine: nextEngine,
    cliModelOverrides: nextCliOverrides,
    providers: {
      'openai-compatible': mergeProviderProfile(
        prev.providers['openai-compatible'],
        patch.providers?.['openai-compatible']
      ),
      gemini: mergeProviderProfile(prev.providers.gemini, patch.providers?.gemini),
      anthropic: mergeProviderProfile(
        prev.providers.anthropic,
        patch.providers?.anthropic
      ),
      ollama: mergeProviderProfile(prev.providers.ollama, patch.providers?.ollama),
    },
    updatedAt:
      typeof patch.updatedAt === 'string' && patch.updatedAt
        ? patch.updatedAt
        : new Date().toISOString(),
  };
}

export function redactApiKeys(text: string, config?: AiHostConfig): string {
  let out = text;
  if (config) {
    for (const profile of Object.values(config.providers)) {
      const key = profile.apiKey?.trim();
      if (key && key.length >= 4) {
        out = out.split(key).join('***');
      }
    }
  }
  out = out.replace(/Bearer\s+[A-Za-z0-9._\-+=/]{8,}/gi, 'Bearer ***');
  out = out.replace(/([?&]key=)[^&\s]+/gi, '$1***');
  return out;
}

async function atomicWriteUtf8(targetPath: string, content: string): Promise<void> {
  const resolved = path.resolve(targetPath);
  const dir = path.dirname(resolved);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = `${resolved}.${process.pid}.${Date.now()}.${crypto
    .randomBytes(4)
    .toString('hex')}.tmp`;
  try {
    await fs.writeFile(tmpPath, content, 'utf8');
    await fs.rename(tmpPath, resolved);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

export function findExecutableInPath(
  names: readonly string[],
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform,
  existsSync: (p: string) => boolean
): string | undefined {
  const rawPath = env.PATH ?? env.Path ?? env.path ?? '';
  const delimiter = platform === 'win32' ? ';' : ':';
  const dirs = rawPath
    .split(delimiter)
    .map((d) => d.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);

  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

const CMD_UNSAFE_METACHAR_RE = /["&|<>^%!;\r\n]/;

export function hasUnsafeCmdMetacharacters(value: string): boolean {
  return CMD_UNSAFE_METACHAR_RE.test(value);
}

export function parseNpmCmdShimEntrypoint(
  cmdPath: string,
  readFileSync: (p: string, enc: BufferEncoding) => string = fsSync.readFileSync,
  existsSync: (p: string) => boolean = fsSync.existsSync
): string | null {
  try {
    const content = readFileSync(cmdPath, 'utf8');
    const regex =
      /["']?(?:%~dp0|%dp0%)[\\/]([^"'\r\n]+?\.(?:js|mjs|cjs|exe))["']?/gi;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(content)) !== null) {
      const rel = match[1]?.trim();
      if (!rel) continue;
      const resolved = path.resolve(path.dirname(cmdPath), rel);
      if (existsSync(resolved)) {
        return resolved;
      }
    }
  } catch {
    // Ignore read errors and fall back
  }
  return null;
}

export function buildSafeCliSpawnPlan(
  binaryPath: string,
  args: string[],
  options: {
    platform?: NodeJS.Platform;
    env?: Record<string, string | undefined>;
    readFileSync?: (p: string, enc: BufferEncoding) => string;
    existsSync?: (p: string) => boolean;
    execPath?: string;
  } = {}
): CliSpawnPlan {
  const platform = options.platform ?? process.platform;
  const ext = path.extname(binaryPath).toLowerCase();

  if (platform === 'win32' && (ext === '.cmd' || ext === '.bat')) {
    const entryTarget = parseNpmCmdShimEntrypoint(
      binaryPath,
      options.readFileSync,
      options.existsSync
    );
    if (entryTarget) {
      if (entryTarget.toLowerCase().endsWith('.exe')) {
        return {
          command: entryTarget,
          args: [...args],
          usesCmdWrapper: false,
        };
      }
      return {
        command: options.execPath ?? process.execPath,
        args: [entryTarget, ...args],
        usesCmdWrapper: false,
        envPatch: {
          ELECTRON_RUN_AS_NODE: '1',
        },
      };
    }
    const comSpec = options.env?.ComSpec || options.env?.COMSPEC || 'cmd.exe';
    return {
      command: comSpec,
      args: ['/d', '/s', '/c', binaryPath, ...args],
      usesCmdWrapper: true,
    };
  }

  return {
    command: binaryPath,
    args: [...args],
    usesCmdWrapper: false,
  };
}

export async function terminateProcessTree(
  child: Pick<ChildProcess, 'pid' | 'kill'>,
  platform: NodeJS.Platform = process.platform
): Promise<void> {
  const pid = child.pid;
  if (platform === 'win32' && typeof pid === 'number' && pid > 0) {
    await new Promise<void>((resolve) => {
      try {
        const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
          shell: false,
          windowsHide: true,
          stdio: 'ignore',
        });
        const timer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
          resolve();
        }, 2500);
        killer.once('close', () => {
          clearTimeout(timer);
          resolve();
        });
        killer.once('error', () => {
          clearTimeout(timer);
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
          resolve();
        });
      } catch {
        resolve();
      }
    });
    return;
  }

  try {
    child.kill('SIGTERM');
  } catch {
    // ignore
  }
}

function summarizeArgs(args: unknown): string | undefined {
  if (args === undefined || args === null) return undefined;
  try {
    const raw = typeof args === 'string' ? args : JSON.stringify(args);
    return raw.length > 180 ? `${raw.slice(0, 177)}...` : raw;
  } catch {
    return undefined;
  }
}

function extractTxIdFromText(text: string): string | undefined {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (typeof parsed.txId === 'string' && parsed.txId) {
      return parsed.txId;
    }
  } catch {
    // ignore non-json
  }
  return undefined;
}

function toOpenAiTools(tools: InProcessMcpToolDefinition[]) {
  return tools.map((tool) => ({
    type: 'function' as const,
    function: {
      name: tool.name,
      description: tool.description ?? '',
      parameters: tool.inputSchema ?? { type: 'object', properties: {} },
    },
  }));
}

function stripUnsupportedJsonSchemaKeys(schema: unknown): unknown {
  if (Array.isArray(schema)) {
    return schema.map(stripUnsupportedJsonSchemaKeys);
  }
  if (!schema || typeof schema !== 'object') {
    return schema;
  }
  const obj = schema as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === '$schema' || k === 'additionalProperties' || k === '$id') {
      continue;
    }
    out[k] = stripUnsupportedJsonSchemaKeys(v);
  }
  return out;
}

function toGeminiFunctionDeclarations(tools: InProcessMcpToolDefinition[]) {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description ?? '',
    parameters: stripUnsupportedJsonSchemaKeys(
      tool.inputSchema ?? { type: 'object', properties: {} }
    ),
  }));
}

function toAnthropicTools(tools: InProcessMcpToolDefinition[]) {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description ?? '',
    input_schema: tool.inputSchema ?? { type: 'object', properties: {} },
  }));
}

export interface ParsedCliJsonLine {
  thinkingDeltas: string[];
  textDeltas: string[];
  finalTextCandidate?: string;
  conversationId?: string;
  toolCalls: Array<{ callId: string; toolName: string; argsSummary?: string }>;
  toolResults: Array<{
    callId: string;
    toolName: string;
    ok: boolean;
    summary?: string;
  }>;
  errorMessage?: string;
}

export function parseCliStreamJsonLine(line: string): ParsedCliJsonLine | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  let obj: Record<string, unknown>;
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        thinkingDeltas: [],
        textDeltas: [trimmed],
        toolCalls: [],
        toolResults: [],
      };
    }
    obj = parsed as Record<string, unknown>;
  } catch {
    return {
      thinkingDeltas: [],
      textDeltas: [trimmed],
      toolCalls: [],
      toolResults: [],
    };
  }

  const out: ParsedCliJsonLine = {
    thinkingDeltas: [],
    textDeltas: [],
    toolCalls: [],
    toolResults: [],
  };

  const sessionId =
    typeof obj.session_id === 'string'
      ? obj.session_id
      : typeof obj.conversation_id === 'string'
        ? obj.conversation_id
        : typeof obj.thread_id === 'string'
          ? obj.thread_id
          : undefined;
  if (sessionId) {
    out.conversationId = sessionId;
  }

  const type = typeof obj.type === 'string' ? obj.type : '';
  const agyEvent = typeof obj.event === 'string' ? obj.event : '';

  if (agyEvent === 'init' && obj.init && typeof obj.init === 'object') {
    const initObj = obj.init as Record<string, unknown>;
    if (typeof initObj.conversation_id === 'string' && !out.conversationId) {
      out.conversationId = initObj.conversation_id;
    }
  }

  if (agyEvent === 'error') {
    const errObj =
      obj.error && typeof obj.error === 'object'
        ? (obj.error as Record<string, unknown>)
        : undefined;
    const msg =
      typeof obj.message === 'string'
        ? obj.message
        : typeof obj.error === 'string'
          ? obj.error
          : typeof errObj?.message === 'string'
            ? errObj.message
            : undefined;
    if (msg) out.errorMessage = msg;
  }

  // Real Antigravity CLI (`agy --output-format stream-json`) step_update events
  if (
    agyEvent === 'step_update' &&
    obj.step_update &&
    typeof obj.step_update === 'object'
  ) {
    const su = obj.step_update as Record<string, unknown>;
    if (typeof su.conversation_id === 'string') {
      out.conversationId = su.conversation_id;
    }
    const stepType = typeof su.step_type === 'string' ? su.step_type : '';
    const state = typeof su.state === 'string' ? su.state.toUpperCase() : '';
    const stepIdx = su.step_index;
    const callId =
      typeof stepIdx === 'number' || typeof stepIdx === 'string'
        ? `step_${stepIdx}`
        : `call_${crypto.randomUUID().slice(0, 8)}`;

    if (typeof su.thinking_delta === 'string' && su.thinking_delta) {
      out.thinkingDeltas.push(su.thinking_delta);
    }
    if (typeof su.thought_delta === 'string' && su.thought_delta) {
      out.thinkingDeltas.push(su.thought_delta);
    }
    if (typeof su.text_delta === 'string' && su.text_delta) {
      if (stepType === 'thinking' || stepType === 'thought') {
        out.thinkingDeltas.push(su.text_delta);
      } else {
        out.textDeltas.push(su.text_delta);
      }
    } else if (
      state === 'DONE' &&
      (stepType === 'agent_response' || stepType === 'planner_response')
    ) {
      const doneText =
        typeof su.text === 'string'
          ? su.text
          : typeof su.response === 'string'
            ? su.response
            : typeof su.content === 'string'
              ? su.content
              : undefined;
      if (doneText && doneText.trim()) {
        out.finalTextCandidate = doneText;
      }
    }

    if (stepType === 'tool') {
      const toolInfo =
        su.tool_info && typeof su.tool_info === 'object'
          ? (su.tool_info as Record<string, unknown>)
          : undefined;
      const rawToolName =
        typeof su.tool_name === 'string'
          ? su.tool_name
          : typeof toolInfo?.name === 'string'
            ? toolInfo.name
            : 'tool';
      const toolParams =
        toolInfo?.parameters && typeof toolInfo.parameters === 'object'
          ? (toolInfo.parameters as Record<string, unknown>)
          : undefined;

      let displayToolName = rawToolName;
      let argsSource: unknown = toolParams ?? toolInfo;
      if (
        rawToolName === 'call_mcp_tool' &&
        toolParams &&
        typeof toolParams.ToolName === 'string'
      ) {
        const srv =
          typeof toolParams.ServerName === 'string' && toolParams.ServerName
            ? `${toolParams.ServerName}:`
            : '';
        displayToolName = `${srv}${toolParams.ToolName}`;
        argsSource = toolParams.Arguments ?? toolParams;
      }

      if (state === 'ACTIVE' || state === 'RUNNING' || state === 'PENDING') {
        out.toolCalls.push({
          callId,
          toolName: displayToolName,
          argsSummary: summarizeArgs(argsSource),
        });
      } else if (
        state === 'DONE' ||
        state === 'COMPLETED' ||
        state === 'ERROR' ||
        state === 'FAILED' ||
        state === 'CANCELED'
      ) {
        const failed =
          state === 'ERROR' ||
          state === 'FAILED' ||
          state === 'CANCELED' ||
          Boolean(su.error) ||
          Boolean(toolInfo?.error);
        const rawOut =
          toolInfo?.output ?? toolInfo?.result ?? su.error ?? toolInfo?.error;
        const summaryText =
          typeof rawOut === 'string' ? rawOut : summarizeArgs(rawOut);
        out.toolResults.push({
          callId,
          toolName: displayToolName,
          ok: !failed,
          summary: summaryText ? summaryText.slice(0, 220) : undefined,
        });
      }
    }
  }

  // Real Antigravity CLI (`agy --output-format stream-json`) terminal result event
  if (
    agyEvent === 'result' &&
    obj.result &&
    typeof obj.result === 'object'
  ) {
    const resObj = obj.result as Record<string, unknown>;
    if (typeof resObj.conversation_id === 'string') {
      out.conversationId = resObj.conversation_id;
    }
    const status =
      typeof resObj.status === 'string' ? resObj.status.toUpperCase() : '';
    const isFailed =
      Boolean(status) && status !== 'SUCCESS' && status !== 'OK';
    if (isFailed) {
      const errMsg =
        typeof resObj.error === 'string'
          ? resObj.error
          : typeof resObj.message === 'string'
            ? resObj.message
            : typeof resObj.response === 'string'
              ? resObj.response
              : `agy CLI exited with status ${status}`;
      out.errorMessage = errMsg;
    } else {
      const okText =
        typeof resObj.response === 'string'
          ? resObj.response
          : typeof resObj.text === 'string'
            ? resObj.text
            : typeof resObj.output === 'string'
              ? resObj.output
              : undefined;
      if (okText) {
        out.finalTextCandidate = okText;
      }
    }
  }

  if (type === 'error' || obj.is_error === true) {
    const msg =
      typeof obj.message === 'string'
        ? obj.message
        : typeof obj.error === 'string'
          ? obj.error
          : typeof obj.result === 'string'
            ? obj.result
            : undefined;
    if (msg) out.errorMessage = msg;
  }

  if (type === 'thinking' && typeof obj.delta === 'string') {
    out.thinkingDeltas.push(obj.delta);
  }
  if (type === 'text' && typeof obj.delta === 'string') {
    out.textDeltas.push(obj.delta);
  }

  // Claude stream_event / content_block_delta
  if (type === 'content_block_delta' || (type === 'stream_event' && obj.event)) {
    const ev = (type === 'stream_event' ? obj.event : obj) as Record<
      string,
      unknown
    >;
    const delta = ev?.delta as Record<string, unknown> | undefined;
    if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
      out.textDeltas.push(delta.text);
    } else if (
      delta?.type === 'thinking_delta' &&
      typeof delta.thinking === 'string'
    ) {
      out.thinkingDeltas.push(delta.thinking);
    }
  }

  // Generic assistant / message content array (Claude / agy stream-json)
  const msgObj =
    (obj.message as Record<string, unknown> | undefined) ??
    (type === 'assistant' ? obj : undefined);
  if (msgObj && Array.isArray(msgObj.content)) {
    for (const block of msgObj.content) {
      if (!block || typeof block !== 'object') continue;
      const b = block as Record<string, unknown>;
      if (b.type === 'text' && typeof b.text === 'string') {
        out.textDeltas.push(b.text);
      } else if (b.type === 'thinking' && typeof b.thinking === 'string') {
        out.thinkingDeltas.push(b.thinking);
      } else if (b.type === 'tool_use') {
        out.toolCalls.push({
          callId:
            typeof b.id === 'string' ? b.id : `call_${crypto.randomUUID().slice(0, 8)}`,
          toolName: typeof b.name === 'string' ? b.name : 'tool',
          argsSummary: summarizeArgs(b.input),
        });
      } else if (b.type === 'tool_result') {
        const textContent =
          typeof b.content === 'string'
            ? b.content
            : Array.isArray(b.content)
              ? b.content
                  .map((x) =>
                    x && typeof x === 'object' && 'text' in x
                      ? String((x as { text: unknown }).text)
                      : ''
                  )
                  .filter(Boolean)
                  .join('\n')
              : summarizeArgs(b.content);
        out.toolResults.push({
          callId: typeof b.tool_use_id === 'string' ? b.tool_use_id : 'call',
          toolName: typeof b.name === 'string' ? b.name : 'tool',
          ok: b.is_error !== true,
          summary: textContent ? textContent.slice(0, 220) : undefined,
        });
      }
    }
  }

  // User tool_result event (Claude stream-json)
  if (type === 'user' && obj.message && typeof obj.message === 'object') {
    const userMsg = obj.message as Record<string, unknown>;
    if (Array.isArray(userMsg.content)) {
      for (const block of userMsg.content) {
        if (!block || typeof block !== 'object') continue;
        const b = block as Record<string, unknown>;
        if (b.type === 'tool_result') {
          const textContent =
            typeof b.content === 'string' ? b.content : summarizeArgs(b.content);
          out.toolResults.push({
            callId: typeof b.tool_use_id === 'string' ? b.tool_use_id : 'call',
            toolName: 'tool',
            ok: b.is_error !== true,
            summary: textContent ? textContent.slice(0, 220) : undefined,
          });
        }
      }
    }
  }

  // Codex CLI JSONL events (`item.started`, `item.completed`, `turn.completed`)
  if (
    (type === 'item.started' || type === 'item.completed' || type === 'item.updated') &&
    obj.item &&
    typeof obj.item === 'object'
  ) {
    const item = obj.item as Record<string, unknown>;
    const itemType = typeof item.type === 'string' ? item.type : '';
    const itemId =
      typeof item.id === 'string' ? item.id : `call_${crypto.randomUUID().slice(0, 8)}`;

    if (itemType === 'reasoning' && typeof item.text === 'string') {
      out.thinkingDeltas.push(item.text);
    } else if (itemType === 'agent_message' && typeof item.text === 'string') {
      if (type === 'item.completed') {
        out.textDeltas.push(item.text);
      }
    } else if (
      itemType === 'mcp_tool_call' ||
      itemType === 'command_execution' ||
      itemType === 'function_call'
    ) {
      const toolName =
        typeof item.tool === 'string'
          ? item.tool
          : typeof item.name === 'string'
            ? item.name
            : itemType === 'command_execution'
              ? 'shell'
              : 'tool';
      if (type === 'item.started') {
        out.toolCalls.push({
          callId: itemId,
          toolName,
          argsSummary: summarizeArgs(item.arguments ?? item.command),
        });
      } else if (type === 'item.completed') {
        const failed = item.status === 'failed' || Boolean(item.error);
        const summaryText =
          typeof item.result === 'string'
            ? item.result
            : typeof item.aggregated_output === 'string'
              ? item.aggregated_output
              : summarizeArgs(item.result ?? item.error);
        out.toolResults.push({
          callId: itemId,
          toolName,
          ok: !failed,
          summary: summaryText ? summaryText.slice(0, 220) : undefined,
        });
      }
    }
  }

  // Final result event (Claude / agy)
  if (type === 'result' && typeof obj.result === 'string') {
    out.finalTextCandidate = obj.result;
  }

  // Simple flat delta/text objects
  if (
    type !== 'thinking' &&
    type !== 'text' &&
    type !== 'result' &&
    typeof obj.content === 'string'
  ) {
    out.textDeltas.push(obj.content);
  }

  return out;
}

interface ActiveRunControl {
  abort: () => void;
  aborted: boolean;
}

export class AiSynergyHost {
  private readonly configPath: string;
  private readonly tempDir: string;
  private readonly getBackend?: () => McpBackend | null;
  private readonly getDaemonInfo?: () => RuntimeDiscoveryInfo | null;
  private readonly getStdioScriptPath?: () => string;
  private readonly emitEvent: (event: AiStreamEvent) => void;
  private readonly fetchFn: typeof fetch;
  private readonly env: Record<string, string | undefined>;
  private readonly execPath: string;
  private readonly platform: NodeJS.Platform;
  private readonly existsSync: (p: string) => boolean;
  private readonly readFileSync: (p: string, enc: BufferEncoding) => string;
  private readonly probeCliVersionFn?: (binaryPath: string) => Promise<string | undefined>;
  private readonly spawnCliFn?: (
    plan: CliSpawnPlan,
    options: { cwd?: string; env: Record<string, string | undefined> }
  ) => ChildProcess;
  private readonly maxToolRounds: number;
  private readonly cliTimeoutMs: number;
  private readonly cliIdleTimeoutMs: number;
  private readonly activeRuns = new Map<string, ActiveRunControl>();
  private cachedConfig: AiHostConfig | null = null;

  constructor(options: AiSynergyHostOptions = {}) {
    this.configPath = options.configPath
      ? path.resolve(options.configPath)
      : getDefaultAiConfigPath();
    this.tempDir = options.tempDir
      ? path.resolve(options.tempDir)
      : path.join(path.dirname(this.configPath), 'tmp');
    this.getBackend = options.getBackend;
    this.getDaemonInfo = options.getDaemonInfo;
    this.getStdioScriptPath = options.getStdioScriptPath;
    this.emitEvent = options.emitEvent ?? (() => {});
    this.fetchFn = options.fetchFn ?? fetch;
    this.env = options.env ?? process.env;
    this.execPath = options.execPath ?? process.execPath;
    this.platform = options.platform ?? process.platform;
    this.existsSync = options.existsSync ?? fsSync.existsSync;
    this.readFileSync = options.readFileSync ?? fsSync.readFileSync;
    this.probeCliVersionFn = options.probeCliVersion;
    this.spawnCliFn = options.spawnCli;
    this.maxToolRounds = options.maxToolRounds ?? DEFAULT_MAX_TOOL_ROUNDS;
    this.cliTimeoutMs = options.cliTimeoutMs ?? DEFAULT_CLI_MAX_TIMEOUT_MS;
    this.cliIdleTimeoutMs = Math.min(
      this.cliTimeoutMs,
      options.cliIdleTimeoutMs ??
        (options.cliTimeoutMs !== undefined
          ? options.cliTimeoutMs
          : DEFAULT_CLI_IDLE_TIMEOUT_MS)
    );
  }

  getConfigPath(): string {
    return this.configPath;
  }

  async getConfig(): Promise<AiHostConfig> {
    if (this.cachedConfig) {
      return mergeAiHostConfig(this.cachedConfig);
    }
    try {
      const raw = await fs.readFile(this.configPath, 'utf8');
      const parsed = JSON.parse(raw) as DeepPartial<AiHostConfig>;
      this.cachedConfig = mergeAiHostConfig(createDefaultAiHostConfig(), parsed);
    } catch {
      this.cachedConfig = createDefaultAiHostConfig();
    }
    return mergeAiHostConfig(this.cachedConfig);
  }

  async saveConfig(patch: DeepPartial<AiHostConfig>): Promise<AiHostConfig> {
    const current = await this.getConfig();
    const merged = mergeAiHostConfig(current, {
      ...patch,
      updatedAt: new Date().toISOString(),
    });
    await atomicWriteUtf8(this.configPath, JSON.stringify(merged, null, 2) + '\n');
    this.cachedConfig = merged;
    return mergeAiHostConfig(merged);
  }

  private async defaultProbeCliVersion(
    binaryPath: string
  ): Promise<string | undefined> {
    if (this.probeCliVersionFn) {
      return this.probeCliVersionFn(binaryPath);
    }
    const plan = buildSafeCliSpawnPlan(binaryPath, ['--version'], {
      platform: this.platform,
      env: this.env,
      readFileSync: this.readFileSync,
      existsSync: this.existsSync,
      execPath: this.execPath,
    });
    if (
      plan.usesCmdWrapper &&
      (hasUnsafeCmdMetacharacters(binaryPath) ||
        plan.args.slice(4).some((a) => hasUnsafeCmdMetacharacters(a)))
    ) {
      return undefined;
    }
    return new Promise<string | undefined>((resolve) => {
      let child: ChildProcess;
      try {
        child = spawn(plan.command, plan.args, {
          shell: false,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            ...this.env,
            ...(plan.envPatch ?? {}),
          } as NodeJS.ProcessEnv,
        });
      } catch {
        resolve(undefined);
        return;
      }

      let stdout = '';
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        void terminateProcessTree(child, this.platform).finally(() =>
          resolve(undefined)
        );
      }, 2500);

      child.stdout?.on('data', (chunk: Buffer) => {
        if (stdout.length < 512) stdout += chunk.toString('utf8');
      });
      child.once('error', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(undefined);
      });
      child.once('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (code !== 0) {
          resolve(undefined);
          return;
        }
        const firstLine = stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find(Boolean);
        resolve(firstLine ? firstLine.slice(0, 80) : undefined);
      });
    });
  }

  async detectClis(): Promise<AiCliDetectionInfo[]> {
    const localAppData =
      this.env.LOCALAPPDATA ??
      (this.env.USERPROFILE
        ? path.join(this.env.USERPROFILE, 'AppData', 'Local')
        : path.join(os.homedir(), 'AppData', 'Local'));

    const agyNames =
      this.platform === 'win32'
        ? ['agy.exe', 'agy.cmd', 'agy']
        : ['agy'];
    let agyPath = findExecutableInPath(
      agyNames,
      this.env,
      this.platform,
      this.existsSync
    );
    if (!agyPath) {
      const fallbackAgyExe = path.join(localAppData, 'agy', 'bin', 'agy.exe');
      if (this.existsSync(fallbackAgyExe)) {
        agyPath = fallbackAgyExe;
      }
    }

    const codexNames =
      this.platform === 'win32'
        ? ['codex.exe', 'codex.cmd', 'codex']
        : ['codex'];
    const codexPath = findExecutableInPath(
      codexNames,
      this.env,
      this.platform,
      this.existsSync
    );

    const claudeNames =
      this.platform === 'win32'
        ? ['claude.exe', 'claude.cmd', 'claude']
        : ['claude'];
    const claudePath = findExecutableInPath(
      claudeNames,
      this.env,
      this.platform,
      this.existsSync
    );

    const [agyVer, codexVer, claudeVer] = await Promise.all([
      agyPath ? this.defaultProbeCliVersion(agyPath) : Promise.resolve(undefined),
      codexPath
        ? this.defaultProbeCliVersion(codexPath)
        : Promise.resolve(undefined),
      claudePath
        ? this.defaultProbeCliVersion(claudePath)
        : Promise.resolve(undefined),
    ]);

    return [
      {
        id: 'agy',
        displayName: 'Antigravity CLI (agy)',
        installed: Boolean(agyPath),
        ...(agyPath ? { binaryPath: agyPath } : {}),
        ...(agyVer ? { version: agyVer } : {}),
        installCommand: 'irm https://antigravity.google/cli/install.ps1 | iex',
        notes:
          '首选引擎：支持本地登录态与 stream-json 流式协同，自动联动当前 Vector MCP 会话。',
      },
      {
        id: 'codex',
        displayName: 'Codex CLI',
        installed: Boolean(codexPath),
        ...(codexPath ? { binaryPath: codexPath } : {}),
        ...(codexVer ? { version: codexVer } : {}),
        installCommand: 'npm install -g @openai/codex',
        notes:
          '通过 codex exec --json 与临时 -c 参数安全注入 Vector MCP 地址，不改写全局 config.toml。',
      },
      {
        id: 'claude',
        displayName: 'Claude Code CLI',
        installed: Boolean(claudePath),
        ...(claudePath ? { binaryPath: claudePath } : {}),
        ...(claudeVer ? { version: claudeVer } : {}),
        installCommand: 'npm install -g @anthropic-ai/claude-code',
        notes:
          '通过 claude -p --output-format stream-json 与临时 --mcp-config 联动，不修改全局 ~/.claude.json。',
      },
    ];
  }

  async testConnection(
    configOverride?: DeepPartial<AiHostConfig>
  ): Promise<AiTestConnectionResult> {
    const current = await this.getConfig();
    const effective = configOverride
      ? mergeAiHostConfig(current, configOverride)
      : current;
    const engine = effective.activeEngine;

    if (engine === 'agy' || engine === 'codex' || engine === 'claude') {
      const detected = await this.detectClis();
      const target = detected.find((d) => d.id === engine);
      if (!target || !target.installed) {
        return {
          ok: false,
          engine,
          message: `未检测到 ${target?.displayName ?? engine}，请先安装或加入 PATH。`,
          details: target?.installCommand,
        };
      }
      return {
        ok: true,
        engine,
        message: `已检测到 ${target.displayName}${target.version ? ` (${target.version})` : ''}`,
        details: target.binaryPath,
      };
    }

    const profile = effective.providers[engine];
    const baseUrl = profile.baseUrl.trim().replace(/\/+$/, '');
    const apiKey = profile.apiKey.trim();
    const model = profile.model.trim();

    if (engine !== 'ollama' && !apiKey) {
      return {
        ok: false,
        engine,
        message: 'API Key 不能为空，请先填写有效密钥后再测试连接。',
      };
    }
    if (!baseUrl) {
      return {
        ok: false,
        engine,
        message: 'Base URL 不能为空。',
      };
    }
    if (!model) {
      return {
        ok: false,
        engine,
        message: '模型名称 (Model) 不能为空。',
      };
    }

    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);

    try {
      let url: string;
      const headers: Record<string, string> = {};

      if (engine === 'gemini') {
        url = `${baseUrl}/models?key=${encodeURIComponent(apiKey)}`;
      } else if (engine === 'anthropic') {
        url = `${baseUrl}/models`;
        headers['x-api-key'] = apiKey;
        headers['anthropic-version'] = '2023-06-01';
      } else {
        url = `${baseUrl}/models`;
        if (apiKey) {
          headers['Authorization'] = `Bearer ${apiKey}`;
        }
      }

      const res = await this.fetchFn(url, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      const latencyMs = Date.now() - started;

      if (!res.ok) {
        const bodyText = await res.text().catch(() => '');
        return {
          ok: false,
          engine,
          latencyMs,
          message: `连接失败 (HTTP ${res.status})`,
          details: redactApiKeys(bodyText.slice(0, 240), effective),
        };
      }

      return {
        ok: true,
        engine,
        latencyMs,
        message: `连接成功 (${latencyMs}ms)`,
        details: `Endpoint: ${baseUrl} · Model: ${model}`,
      };
    } catch (err) {
      return {
        ok: false,
        engine,
        latencyMs: Date.now() - started,
        message: redactApiKeys(
          err instanceof Error ? err.message : String(err),
          effective
        ),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async abortRun(runId: string): Promise<boolean> {
    const active = this.activeRuns.get(runId);
    if (!active) return false;
    active.aborted = true;
    active.abort();
    return true;
  }

  async runPrompt(
    request: AiRunPromptRequest
  ): Promise<{ ok: boolean; runId: string; error?: string }> {
    const runId = request.runId?.trim() || `run_${crypto.randomUUID().slice(0, 12)}`;
    const sessionId = request.sessionId || 'default';
    const hasAttachments = Array.isArray(request.attachments) && request.attachments.length > 0;
    const promptText =
      request.prompt?.trim() ||
      (hasAttachments ? '请参考附图进行设计或修改。' : '');

    if (!promptText) {
      const msg = '请输入要执行的 AI 指令或添加参考图片。';
      this.emitEvent({
        runId,
        sessionId,
        type: 'error',
        message: msg,
        code: 'EMPTY_PROMPT',
      });
      return { ok: false, runId, error: msg };
    }
    const normalizedRequest: AiRunPromptRequest = {
      ...request,
      prompt: promptText,
    };

    const config = await this.getConfig();
    const engine = request.engine ?? config.activeEngine;

    // Pre-validate commercial API key before starting background task or making any network call
    if (
      engine === 'openai-compatible' ||
      engine === 'gemini' ||
      engine === 'anthropic'
    ) {
      const profile = config.providers[engine];
      if (!profile.apiKey.trim()) {
        const msg = `当前引擎 (${engine}) 未配置 API Key，请先在设置中填写有效密钥。`;
        this.emitEvent({
          runId,
          sessionId,
          type: 'error',
          message: msg,
          code: 'MISSING_API_KEY',
        });
        return { ok: false, runId, error: msg };
      }
      if (!profile.baseUrl.trim() || !profile.model.trim()) {
        const msg = `当前引擎 (${engine}) 缺少 Base URL 或模型名称。`;
        this.emitEvent({
          runId,
          sessionId,
          type: 'error',
          message: msg,
          code: 'INVALID_PROVIDER_CONFIG',
        });
        return { ok: false, runId, error: msg };
      }
    }

    if (engine === 'ollama') {
      const profile = config.providers.ollama;
      if (!profile.baseUrl.trim() || !profile.model.trim()) {
        const msg = 'Ollama 引擎缺少 Base URL 或模型名称。';
        this.emitEvent({
          runId,
          sessionId,
          type: 'error',
          message: msg,
          code: 'INVALID_PROVIDER_CONFIG',
        });
        return { ok: false, runId, error: msg };
      }
    }

    if (engine === 'agy' || engine === 'codex' || engine === 'claude') {
      const clis = await this.detectClis();
      const cli = clis.find((c) => c.id === engine);
      if (!cli || !cli.installed || !cli.binaryPath) {
        const msg = `未找到 ${cli?.displayName ?? engine}。可运行安装命令: ${
          cli?.installCommand ?? engine
        }`;
        this.emitEvent({
          runId,
          sessionId,
          type: 'error',
          message: msg,
          code: 'CLI_NOT_FOUND',
        });
        return { ok: false, runId, error: msg };
      }

      this.emitEvent({
        runId,
        sessionId,
        type: 'started',
        engine,
        timestamp: new Date().toISOString(),
      });

      void this.executeCliRun(runId, normalizedRequest, engine, cli.binaryPath, config);
      return { ok: true, runId };
    }

    this.emitEvent({
      runId,
      sessionId,
      type: 'started',
      engine,
      timestamp: new Date().toISOString(),
    });

    void this.executeApiRun(runId, normalizedRequest, engine, config);
    return { ok: true, runId };
  }

  private collectRequestImages(
    request: AiRunPromptRequest
  ): Array<{ name: string; mimeType: string; dataBase64: string; kind: 'attachment' | 'preview' }> {
    const out: Array<{
      name: string;
      mimeType: string;
      dataBase64: string;
      kind: 'attachment' | 'preview';
    }> = [];
    const allowedMime = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
    if (Array.isArray(request.attachments)) {
      for (let i = 0; i < Math.min(6, request.attachments.length); i += 1) {
        const item = request.attachments[i];
        if (!item || typeof item.dataBase64 !== 'string') continue;
        const cleanBase64 = item.dataBase64.replace(/^data:[^;]+;base64,/, '').trim();
        if (!cleanBase64) continue;
        const rawMime = (item.mimeType || 'image/png').toLowerCase();
        const mimeType = allowedMime.has(rawMime)
          ? rawMime
          : rawMime === 'image/jpg'
            ? 'image/jpeg'
            : 'image/png';
        out.push({
          name: (item.name || `image-${i + 1}`).trim(),
          mimeType,
          dataBase64: cleanBase64,
          kind: 'attachment',
        });
      }
    }
    if (typeof request.previewImageBase64 === 'string' && request.previewImageBase64.trim()) {
      const cleanPreview = request.previewImageBase64
        .replace(/^data:[^;]+;base64,/, '')
        .trim();
      if (cleanPreview) {
        const rawMime = (request.previewMimeType || 'image/webp').toLowerCase();
        const mimeType = allowedMime.has(rawMime) ? rawMime : 'image/webp';
        out.push({
          name: 'selection-preview',
          mimeType,
          dataBase64: cleanPreview,
          kind: 'preview',
        });
      }
    }
    return out;
  }

  private buildContextualPrompt(
    request: AiRunPromptRequest,
    stagedAttachmentPaths: Array<{ name: string; filePath: string; kind: 'attachment' | 'preview' }> = []
  ): string {
    const backend = this.getBackend?.() ?? null;
    const daemonInfo = this.getDaemonInfo?.() ?? null;
    const docId = request.docId || backend?.getActiveDocId?.();
    const lines: string[] = [];

    lines.push(
      'You are Vector Studio AI Assistant collaborating directly on the live open Vector desktop canvas.'
    );
    lines.push(
      'IMPORTANT: Execute design operations ONLY via the `vector` MCP server tools (e.g. create_frame, create_shape, create_text, update_nodes, get_document_info, get_selection_context, use_design, list_fonts). Do NOT run shell commands or edit local source files. Call list_fonts at most ONCE (it auto-scans Windows fonts and returns recommendedCjk/recommendedLatin). For complex multi-layer designs, batch elements inside a single `use_design` script (vec.createArtboard/createFrame/createRect/createEllipse/createPath/createText/setEffects/setPrintTextures). Always conclude with a concise plain-text summary in the user language.'
    );
    if (docId) {
      lines.push(`Active Document ID: ${docId}`);
    }
    if (daemonInfo?.httpUrl) {
      lines.push(`Vector MCP HTTP Endpoint: ${daemonInfo.httpUrl}`);
    }

    if (request.scopeNodeId) {
      lines.push(
        `STRICT SCOPE LOCK: You MUST restrict all creations, edits, and deletions strictly inside scopeNodeId="${request.scopeNodeId}" and its subtree. Always pass scopeNodeId="${request.scopeNodeId}" when calling update_nodes or use_design.`
      );
    }

    if (request.includeSelectionContext !== false && backend) {
      try {
        const doc = backend.getDocumentState(docId);
        const selIds =
          request.selectedNodeIds && request.selectedNodeIds.length > 0
            ? request.selectedNodeIds
            : backend.getSelection(docId);
        const summaries = selIds
          .map((id) => doc.nodes[id])
          .filter((n): n is NonNullable<typeof n> => Boolean(n))
          .slice(0, 12)
          .map((n) => ({
            id: n.id,
            type: n.type,
            name: n.name,
            parentId: n.parentId,
            size: n.size,
          }));
        lines.push(
          `Document Title: "${doc.metadata.title}", Version: ${doc.version}, ActivePage: ${doc.activePageId}`
        );
        if (summaries.length > 0) {
          lines.push(`Selected Nodes: ${JSON.stringify(summaries)}`);
        } else {
          lines.push('Selected Nodes: []');
        }
      } catch {
        // Ignore if document is unavailable
      }
    } else if (request.selectedNodeIds && request.selectedNodeIds.length > 0) {
      lines.push(`Selected Node IDs: ${JSON.stringify(request.selectedNodeIds)}`);
    }

    if (request.history && request.history.length > 0 && !request.continueSession) {
      const recent = request.history.slice(-6);
      lines.push('Recent conversation context:');
      for (const item of recent) {
        lines.push(`${item.role === 'user' ? 'User' : 'Assistant'}: ${item.content}`);
      }
    }

    if (stagedAttachmentPaths.length > 0) {
      lines.push('');
      lines.push(
        'Attached Reference / Canvas Images (MUST inspect these image files visually via read_file before designing or modifying the canvas):'
      );
      for (const att of stagedAttachmentPaths) {
        const tag = att.kind === 'preview' ? 'Canvas Selection Screenshot' : 'User Attached Image';
        lines.push(`- [${tag}] ${att.name}: ${att.filePath}`);
      }
    }

    lines.push('');
    lines.push(`User Request:\n${request.prompt.trim()}`);
    return lines.join('\n');
  }

  private trackBackendTransactions(docId?: string): {
    txIds: Set<string>;
    stopAndCollect: () => string[];
  } {
    const backend = this.getBackend?.() ?? null;
    const txIds = new Set<string>();
    const baselineTxIds = new Set<string>();
    let targetDocId = docId;

    if (backend) {
      try {
        targetDocId = targetDocId || backend.getActiveDocId();
        for (const h of backend.getHistory(targetDocId)) {
          baselineTxIds.add(h.tx.txId);
        }
      } catch {
        // ignore
      }
    }

    const unsub = backend
      ? backend.subscribeChanges((delta) => {
          if (targetDocId && delta.docId !== targetDocId) return;
          if (
            !delta.isUndoRedo &&
            (delta.actor === 'mcp' || delta.actor === 'script')
          ) {
            txIds.add(delta.txId);
          }
        })
      : () => {};

    return {
      txIds,
      stopAndCollect: () => {
        unsub();
        if (backend) {
          try {
            const effectiveDocId = targetDocId || backend.getActiveDocId();
            for (const h of backend.getHistory(effectiveDocId)) {
              if (
                !baselineTxIds.has(h.tx.txId) &&
                (h.tx.actor === 'mcp' || h.tx.actor === 'script')
              ) {
                txIds.add(h.tx.txId);
              }
            }
          } catch {
            // ignore
          }
        }
        return Array.from(txIds);
      },
    };
  }

  private async executeCliRun(
    runId: string,
    request: AiRunPromptRequest,
    engine: 'agy' | 'codex' | 'claude',
    binaryPath: string,
    config: AiHostConfig
  ): Promise<void> {
    const sessionId = request.sessionId || 'default';
    const backend = this.getBackend?.() ?? null;
    const daemonInfo = this.getDaemonInfo?.() ?? null;
    const docId = request.docId || backend?.getActiveDocId?.();
    const tracker = this.trackBackendTransactions(docId);

    let tempMcpPath: string | null = null;
    const tempAttachmentPaths: string[] = [];
    let child: ChildProcess | null = null;
    let settled = false;
    const control: ActiveRunControl = {
      aborted: false,
      abort: () => {
        if (child) {
          void terminateProcessTree(child, this.platform);
        }
      },
    };
    this.activeRuns.set(runId, control);

    const requestImages = this.collectRequestImages(request);
    const stagedAttachmentMeta: Array<{
      name: string;
      filePath: string;
      kind: 'attachment' | 'preview';
    }> = [];
    const args: string[] = [];
    const childEnv: Record<string, string | undefined> = { ...this.env };
    let childCwd: string | undefined;

    try {
      if (requestImages.length > 0) {
        const attachDir = path.join(this.tempDir, 'attachments');
        await fs.mkdir(attachDir, { recursive: true });
        for (let i = 0; i < requestImages.length; i += 1) {
          const img = requestImages[i]!;
          const ext =
            img.mimeType === 'image/jpeg'
              ? 'jpg'
              : img.mimeType === 'image/webp'
                ? 'webp'
                : img.mimeType === 'image/gif'
                  ? 'gif'
                  : 'png';
          const safeBase = img.name
            .replace(/\.[^.]+$/, '')
            .replace(/[^a-zA-Z0-9_-]+/g, '_')
            .slice(0, 32) || `img_${i + 1}`;
          const filePath = path.join(
            attachDir,
            `${runId}-${i}-${safeBase}.${ext}`
          );
          await fs.writeFile(filePath, Buffer.from(img.dataBase64, 'base64'));
          tempAttachmentPaths.push(filePath);
          stagedAttachmentMeta.push({
            name: img.name,
            filePath,
            kind: img.kind,
          });
        }
      }

      const cliPrompt = this.buildContextualPrompt(request, stagedAttachmentMeta);

      if (engine === 'agy') {
        await fs.mkdir(this.tempDir, { recursive: true });
        childCwd = this.tempDir;
        args.push(
          '--output-format',
          'stream-json',
          '--dangerously-skip-permissions'
        );
        if (request.continueSession) {
          if (request.conversationId) {
            args.push('--conversation', request.conversationId);
          } else {
            args.push('-c');
          }
        }
        const modelOverride = config.cliModelOverrides.agy?.trim();
        if (modelOverride) {
          args.push('--model', modelOverride);
        }
        args.push(`-p=${cliPrompt}`);
        if (daemonInfo?.httpUrl) {
          childEnv.VECTOR_MCP_HTTP_URL = daemonInfo.httpUrl;
        }
        if (docId) {
          childEnv.VECTOR_ACTIVE_DOC_ID = docId;
        }
      } else if (engine === 'codex') {
        if (request.continueSession) {
          args.push('exec', 'resume', '--last', '--json');
        } else {
          args.push('exec', '--json', '--skip-git-repo-check');
        }
        if (daemonInfo?.httpUrl) {
          const safeTomlUrl = `'${daemonInfo.httpUrl.replace(/'/g, '')}'`;
          args.push('-c', `mcp_servers.vector.url=${safeTomlUrl}`);
          if (daemonInfo.token) {
            args.push(
              '-c',
              "mcp_servers.vector.bearer_token_env_var='VECTOR_DAEMON_TOKEN'"
            );
            childEnv.VECTOR_DAEMON_TOKEN = daemonInfo.token;
          }
        }
        const modelOverride = config.cliModelOverrides.codex?.trim();
        if (modelOverride) {
          args.push('--model', modelOverride);
        }
        for (const attPath of tempAttachmentPaths) {
          args.push('-i', attPath);
        }
        args.push('-');
      } else {
        // claude
        args.push('-p', '--output-format', 'stream-json', '--verbose');
        if (request.continueSession) {
          args.push('-c');
        }
        const modelOverride = config.cliModelOverrides.claude?.trim();
        if (modelOverride) {
          args.push('--model', modelOverride);
        }
        await fs.mkdir(this.tempDir, { recursive: true });
        tempMcpPath = path.join(this.tempDir, `claude-mcp-${runId}.json`);
        const isElectronExec =
          Boolean((process.versions as Record<string, string | undefined>)?.electron) ||
          !/^node(?:\.exe)?$/i.test(path.basename(this.execPath));
        const serverEntry = daemonInfo?.httpUrl
          ? {
              type: 'http',
              url: daemonInfo.httpUrl,
              ...(daemonInfo.token
                ? {
                    headers: {
                      Authorization: `Bearer ${daemonInfo.token}`,
                    },
                  }
                : {}),
            }
          : {
              command: this.execPath,
              args: [
                this.getStdioScriptPath?.() ??
                  'packages/mcp-server/dist/cli-stdio.js',
              ],
              ...(isElectronExec
                ? { env: { ELECTRON_RUN_AS_NODE: '1' } }
                : {}),
            };
        await atomicWriteUtf8(
          tempMcpPath,
          JSON.stringify({ mcpServers: { vector: serverEntry } }, null, 2)
        );
        args.push('--mcp-config', tempMcpPath);
      }

      const plan = buildSafeCliSpawnPlan(binaryPath, args, {
        platform: this.platform,
        env: childEnv,
        readFileSync: this.readFileSync,
        existsSync: this.existsSync,
        execPath: this.execPath,
      });

      if (plan.envPatch) {
        Object.assign(childEnv, plan.envPatch);
      }

      if (
        plan.usesCmdWrapper &&
        (hasUnsafeCmdMetacharacters(binaryPath) ||
          args.some((a) => hasUnsafeCmdMetacharacters(a)))
      ) {
        tracker.stopAndCollect();
        this.emitEvent({
          runId,
          sessionId,
          type: 'error',
          message:
            '检测到不安全的 CLI 参数字符（cmd.exe 元字符拦截），已阻止执行。',
          code: 'UNSAFE_CLI_ARGS',
        });
        return;
      }

      child = this.spawnCliFn
        ? this.spawnCliFn(plan, {
            ...(childCwd ? { cwd: childCwd } : {}),
            env: childEnv,
          })
        : spawn(plan.command, plan.args, {
            ...(childCwd ? { cwd: childCwd } : {}),
            shell: false,
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe'],
            env: childEnv as NodeJS.ProcessEnv,
          });

      if (control.aborted) {
        void terminateProcessTree(child, this.platform);
      }

      let stdoutBuf = '';
      let stderrText = '';
      let accumulatedText = '';
      let finalCandidate = '';
      let conversationId = request.conversationId;
      let streamErrorMsg: string | undefined;
      const emittedToolCallIds = new Set<string>();

      const handleParsedLine = (rawLine: string) => {
        const parsed = parseCliStreamJsonLine(rawLine);
        if (!parsed) return;
        if (parsed.conversationId) {
          conversationId = parsed.conversationId;
        }
        if (parsed.errorMessage) {
          streamErrorMsg = parsed.errorMessage;
        }
        for (const delta of parsed.thinkingDeltas) {
          if (delta) {
            this.emitEvent({ runId, sessionId, type: 'thinking', delta });
          }
        }
        for (const tc of parsed.toolCalls) {
          if (emittedToolCallIds.has(tc.callId)) continue;
          emittedToolCallIds.add(tc.callId);
          this.emitEvent({
            runId,
            sessionId,
            type: 'tool_call',
            callId: tc.callId,
            toolName: tc.toolName,
            ...(tc.argsSummary ? { argsSummary: tc.argsSummary } : {}),
          });
        }
        for (const tr of parsed.toolResults) {
          this.emitEvent({
            runId,
            sessionId,
            type: 'tool_result',
            callId: tr.callId,
            toolName: tr.toolName,
            ok: tr.ok,
            ...(tr.summary ? { summary: tr.summary } : {}),
          });
        }
        for (const delta of parsed.textDeltas) {
          if (delta) {
            accumulatedText += delta;
            this.emitEvent({ runId, sessionId, type: 'text', delta });
          }
        }
        if (parsed.finalTextCandidate) {
          finalCandidate = parsed.finalTextCandidate;
        }
      };

      let timedOut = false;
      let idleTimer: ReturnType<typeof setTimeout> | null = null;
      let maxTimer: ReturnType<typeof setTimeout> | null = null;

      const clearCliTimers = () => {
        if (idleTimer !== null) {
          clearTimeout(idleTimer);
          idleTimer = null;
        }
        if (maxTimer !== null) {
          clearTimeout(maxTimer);
          maxTimer = null;
        }
      };

      const armIdleTimer = () => {
        if (settled || timedOut || control.aborted) return;
        if (idleTimer !== null) {
          clearTimeout(idleTimer);
        }
        idleTimer = setTimeout(() => {
          if (settled || timedOut) return;
          timedOut = true;
          clearCliTimers();
          streamErrorMsg = `CLI 连续 ${Math.round(this.cliIdleTimeoutMs / 1000)}s 无新进展（空闲超时），已完成步骤已保留，可直接续接对话。`;
          if (child) {
            void terminateProcessTree(child, this.platform);
          }
        }, this.cliIdleTimeoutMs);
      };

      child.stdout?.on('data', (chunk: Buffer) => {
        armIdleTimer();
        stdoutBuf += chunk.toString('utf8');
        let idx: number;
        while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
          const line = stdoutBuf.slice(0, idx);
          stdoutBuf = stdoutBuf.slice(idx + 1);
          handleParsedLine(line);
        }
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        armIdleTimer();
        if (stderrText.length < 4096) {
          stderrText += chunk.toString('utf8');
        }
      });

      if (child.stdin) {
        if (engine !== 'agy') {
          child.stdin.write(cliPrompt, 'utf8');
        }
        child.stdin.end();
      }

      await new Promise<void>((resolve) => {
        armIdleTimer();
        maxTimer = setTimeout(() => {
          if (settled || timedOut) return;
          timedOut = true;
          clearCliTimers();
          const mins = Math.max(1, Math.round(this.cliTimeoutMs / 60_000));
          streamErrorMsg =
            this.cliTimeoutMs >= 60_000
              ? `CLI 总执行时长已达上限 (${mins} 分钟)，已完成步骤已保留，可直接续接对话。`
              : `CLI 执行超时 (${Math.round(this.cliTimeoutMs / 1000)}s)，已完成步骤已保留，可直接续接对话。`;
          if (child) {
            void terminateProcessTree(child, this.platform);
          }
        }, this.cliTimeoutMs);

        child!.once('error', (err) => {
          clearCliTimers();
          streamErrorMsg = err.message;
          resolve();
        });

        child!.once('close', (code) => {
          clearCliTimers();
          if (stdoutBuf.trim()) {
            handleParsedLine(stdoutBuf);
            stdoutBuf = '';
          }
          if (control.aborted || timedOut) {
            resolve();
            return;
          }
          if (code !== 0 && !streamErrorMsg) {
            const cleanErr = stderrText.trim();
            streamErrorMsg = cleanErr
              ? cleanErr.slice(0, 400)
              : `CLI exited with code ${String(code)}`;
          }
          resolve();
        });
      });

      settled = true;
      const txIds = tracker.stopAndCollect();
      const finalText = (accumulatedText || finalCandidate).trim();

      if (timedOut) {
        this.emitEvent({
          runId,
          sessionId,
          type: 'error',
          message: redactApiKeys(
            streamErrorMsg ?? `CLI 执行超时 (${Math.round(this.cliTimeoutMs / 1000)}s)`,
            config
          ),
          code: 'CLI_TIMEOUT',
          ...(conversationId ? { conversationId } : {}),
          ...(txIds.length > 0 ? { txIds } : {}),
        });
      } else if (control.aborted) {
        this.emitEvent({
          runId,
          sessionId,
          type: 'done',
          finalText,
          ...(conversationId ? { conversationId } : {}),
          txIds,
          aborted: true,
        });
      } else if (streamErrorMsg && !finalText) {
        this.emitEvent({
          runId,
          sessionId,
          type: 'error',
          message: redactApiKeys(streamErrorMsg, config),
          code: 'CLI_EXECUTION_ERROR',
          ...(conversationId ? { conversationId } : {}),
          ...(txIds.length > 0 ? { txIds } : {}),
        });
      } else {
        this.emitEvent({
          runId,
          sessionId,
          type: 'done',
          finalText,
          ...(conversationId ? { conversationId } : {}),
          txIds,
        });
      }
    } catch (err) {
      tracker.stopAndCollect();
      this.emitEvent({
        runId,
        sessionId,
        type: 'error',
        message: redactApiKeys(
          err instanceof Error ? err.message : String(err),
          config
        ),
        code: 'CLI_HOST_ERROR',
      });
    } finally {
      this.activeRuns.delete(runId);
      if (tempMcpPath) {
        await fs.unlink(tempMcpPath).catch(() => {});
      }
      for (const attPath of tempAttachmentPaths) {
        await fs.unlink(attPath).catch(() => {});
      }
    }
  }

  private async executeApiRun(
    runId: string,
    request: AiRunPromptRequest,
    engine: 'openai-compatible' | 'gemini' | 'anthropic' | 'ollama',
    config: AiHostConfig
  ): Promise<void> {
    const sessionId = request.sessionId || 'default';
    const backend = this.getBackend?.() ?? null;
    if (!backend) {
      this.emitEvent({
        runId,
        sessionId,
        type: 'error',
        message: 'Vector 文档后端未就绪，无法调用工具。',
        code: 'BACKEND_UNAVAILABLE',
      });
      return;
    }

    const docId = request.docId || backend.getActiveDocId();
    const tracker = this.trackBackendTransactions(docId);
    const abortController = new AbortController();
    const control: ActiveRunControl = {
      aborted: false,
      abort: () => abortController.abort(),
    };
    this.activeRuns.set(runId, control);

    let mcpClient: Awaited<ReturnType<typeof createInProcessMcpToolClient>> | null =
      null;

    try {
      mcpClient = await createInProcessMcpToolClient(backend, {
        profile: 'compact',
      });
      const tools = await mcpClient.listTools();
      const profile = config.providers[engine];
      const baseUrl = profile.baseUrl.trim().replace(/\/+$/, '');
      const apiKey = profile.apiKey.trim();
      const model = profile.model.trim();

      const systemPrompt = [
        'You are Vector Studio AI Assistant.',
        `Active Document ID: ${docId}`,
        'Use the provided MCP tools to inspect and modify the Vector design document.',
        request.scopeNodeId
          ? `CRITICAL SCOPE LOCK: All modifications MUST remain inside scopeNodeId="${request.scopeNodeId}" and its subtree. Always pass scopeNodeId="${request.scopeNodeId}" to update_nodes and use_design.`
          : '',
        'After finishing modifications, summarize concisely what changed.',
      ]
        .filter(Boolean)
        .join('\n');

      const invokeTool = async (
        callId: string,
        toolName: string,
        rawArgs: Record<string, unknown>
      ): Promise<{ ok: boolean; text: string }> => {
        const effectiveArgs: Record<string, unknown> = { ...rawArgs };
        if (docId && effectiveArgs.docId === undefined) {
          effectiveArgs.docId = docId;
        }
        if (request.scopeNodeId) {
          if (toolName === 'update_nodes' || toolName === 'use_design') {
            effectiveArgs.scopeNodeId = request.scopeNodeId;
          } else if (
            toolName === 'create_shape' ||
            toolName === 'create_text' ||
            toolName === 'delete_nodes'
          ) {
            const currentDoc = backend.getDocumentState(docId);
            const scopeNode = currentDoc.nodes[request.scopeNodeId];
            if (!scopeNode || scopeNode.type === 'DOCUMENT') {
              const errJson = JSON.stringify({
                ok: false,
                rolledBack: true,
                error: {
                  code: 'SCOPE_NODE_NOT_FOUND',
                  message: `Scope node "${request.scopeNodeId}" not found.`,
                  scopeNodeId: request.scopeNodeId,
                },
              });
              this.emitEvent({
                runId,
                sessionId,
                type: 'tool_call',
                callId,
                toolName,
                argsSummary: summarizeArgs(effectiveArgs),
              });
              this.emitEvent({
                runId,
                sessionId,
                type: 'tool_result',
                callId,
                toolName,
                ok: false,
                summary: errJson.slice(0, 220),
              });
              return { ok: false, text: errJson };
            }

            const allowedIds = new Set(
              collectSubtreeNodeIds(currentDoc.nodes, request.scopeNodeId)
            );
            if (toolName === 'create_shape' || toolName === 'create_text') {
              if (
                effectiveArgs.parentId === undefined ||
                effectiveArgs.parentId === null ||
                effectiveArgs.parentId === ''
              ) {
                effectiveArgs.parentId = request.scopeNodeId;
              }
              const targetParent = String(effectiveArgs.parentId);
              if (!allowedIds.has(targetParent)) {
                const errJson = JSON.stringify({
                  ok: false,
                  rolledBack: true,
                  error: {
                    code: 'SCOPE_VIOLATION',
                    message: `Parent "${targetParent}" is outside scopeNodeId "${request.scopeNodeId}".`,
                    scopeNodeId: request.scopeNodeId,
                    violatingNodeIds: [targetParent],
                  },
                });
                this.emitEvent({
                  runId,
                  sessionId,
                  type: 'tool_call',
                  callId,
                  toolName,
                  argsSummary: summarizeArgs(effectiveArgs),
                });
                this.emitEvent({
                  runId,
                  sessionId,
                  type: 'tool_result',
                  callId,
                  toolName,
                  ok: false,
                  summary: errJson.slice(0, 220),
                });
                return { ok: false, text: errJson };
              }
            } else if (toolName === 'delete_nodes') {
              const targetIds = Array.isArray(effectiveArgs.nodeIds)
                ? effectiveArgs.nodeIds.map(String)
                : [];
              const violating = targetIds.filter(
                (id) => id === request.scopeNodeId || !allowedIds.has(id)
              );
              if (violating.length > 0) {
                const errJson = JSON.stringify({
                  ok: false,
                  rolledBack: true,
                  error: {
                    code: 'SCOPE_VIOLATION',
                    message: `Cannot delete nodes outside scopeNodeId "${request.scopeNodeId}" or the scope root itself: ${violating.join(', ')}`,
                    scopeNodeId: request.scopeNodeId,
                    violatingNodeIds: violating,
                  },
                });
                this.emitEvent({
                  runId,
                  sessionId,
                  type: 'tool_call',
                  callId,
                  toolName,
                  argsSummary: summarizeArgs(effectiveArgs),
                });
                this.emitEvent({
                  runId,
                  sessionId,
                  type: 'tool_result',
                  callId,
                  toolName,
                  ok: false,
                  summary: errJson.slice(0, 220),
                });
                return { ok: false, text: errJson };
              }
            }
          }
        }

        this.emitEvent({
          runId,
          sessionId,
          type: 'tool_call',
          callId,
          toolName,
          argsSummary: summarizeArgs(effectiveArgs),
        });

        const res = await mcpClient!.callTool(toolName, effectiveArgs);
        const textParts = res.content
          .filter((c): c is { type: 'text'; text: string } => c.type === 'text')
          .map((c) => c.text);
        const joinedText =
          textParts.join('\n') ||
          (res.structuredContent
            ? JSON.stringify(res.structuredContent)
            : res.isError
              ? 'Tool execution failed.'
              : 'OK');
        const extractedTxId = extractTxIdFromText(joinedText);
        if (extractedTxId) {
          tracker.txIds.add(extractedTxId);
        }

        this.emitEvent({
          runId,
          sessionId,
          type: 'tool_result',
          callId,
          toolName,
          ok: !res.isError,
          summary: joinedText.slice(0, 220),
          ...(extractedTxId ? { txId: extractedTxId } : {}),
        });

        return { ok: !res.isError, text: joinedText };
      };

      const userPromptWithContext = this.buildContextualPrompt({
        ...request,
        history: undefined, // history is passed as structured messages below
      });

      let finalText = '';

      if (engine === 'openai-compatible' || engine === 'ollama') {
        finalText = await this.runOpenAiLoop({
          runId,
          sessionId,
          baseUrl,
          apiKey,
          model,
          systemPrompt,
          userPrompt: userPromptWithContext,
          request,
          tools,
          invokeTool,
          signal: abortController.signal,
        });
      } else if (engine === 'gemini') {
        finalText = await this.runGeminiLoop({
          runId,
          sessionId,
          baseUrl,
          apiKey,
          model,
          systemPrompt,
          userPrompt: userPromptWithContext,
          request,
          tools,
          invokeTool,
          signal: abortController.signal,
        });
      } else {
        finalText = await this.runAnthropicLoop({
          runId,
          sessionId,
          baseUrl,
          apiKey,
          model,
          systemPrompt,
          userPrompt: userPromptWithContext,
          request,
          tools,
          invokeTool,
          signal: abortController.signal,
        });
      }

      const txIds = tracker.stopAndCollect();
      this.emitEvent({
        runId,
        sessionId,
        type: 'done',
        finalText,
        txIds,
        ...(control.aborted ? { aborted: true } : {}),
      });
    } catch (err) {
      const txIds = tracker.stopAndCollect();
      if (control.aborted || abortController.signal.aborted) {
        this.emitEvent({
          runId,
          sessionId,
          type: 'done',
          finalText: '',
          txIds,
          aborted: true,
        });
      } else {
        this.emitEvent({
          runId,
          sessionId,
          type: 'error',
          message: redactApiKeys(
            err instanceof Error ? err.message : String(err),
            config
          ),
          code: 'API_EXECUTION_ERROR',
        });
      }
    } finally {
      this.activeRuns.delete(runId);
      if (mcpClient) {
        await mcpClient.close().catch(() => {});
      }
    }
  }

  private async runOpenAiLoop(params: {
    runId: string;
    sessionId: string;
    baseUrl: string;
    apiKey: string;
    model: string;
    systemPrompt: string;
    userPrompt: string;
    request: AiRunPromptRequest;
    tools: InProcessMcpToolDefinition[];
    invokeTool: (
      callId: string,
      toolName: string,
      args: Record<string, unknown>
    ) => Promise<{ ok: boolean; text: string }>;
    signal: AbortSignal;
  }): Promise<string> {
    const messages: Array<Record<string, unknown>> = [
      { role: 'system', content: params.systemPrompt },
    ];
    for (const h of params.request.history ?? []) {
      messages.push({ role: h.role, content: h.content });
    }
    const openAiImages = this.collectRequestImages(params.request);
    if (openAiImages.length > 0) {
      messages.push({
        role: 'user',
        content: [
          { type: 'text', text: params.userPrompt },
          ...openAiImages.map((img) => ({
            type: 'image_url',
            image_url: {
              url: `data:${img.mimeType};base64,${img.dataBase64}`,
            },
          })),
        ],
      });
    } else {
      messages.push({ role: 'user', content: params.userPrompt });
    }

    const openAiTools = toOpenAiTools(params.tools);
    let accumulated = '';

    for (let round = 0; round < this.maxToolRounds; round += 1) {
      if (params.signal.aborted) break;

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (params.apiKey) {
        headers['Authorization'] = `Bearer ${params.apiKey}`;
      }

      const res = await this.fetchFn(`${params.baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        signal: params.signal,
        body: JSON.stringify({
          model: params.model,
          messages,
          tools: openAiTools,
          tool_choice: 'auto',
          stream: false,
        }),
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        throw new Error(
          `OpenAI-compatible request failed (HTTP ${res.status}): ${errBody.slice(0, 280)}`
        );
      }

      const data = (await res.json()) as {
        choices?: Array<{
          message?: {
            role?: string;
            content?: string | null;
            reasoning_content?: string | null;
            tool_calls?: Array<{
              id?: string;
              type?: string;
              function?: { name?: string; arguments?: string };
            }>;
          };
        }>;
      };

      const msg = data.choices?.[0]?.message;
      if (!msg) break;

      if (typeof msg.reasoning_content === 'string' && msg.reasoning_content) {
        this.emitEvent({
          runId: params.runId,
          sessionId: params.sessionId,
          type: 'thinking',
          delta: msg.reasoning_content,
        });
      }

      if (typeof msg.content === 'string' && msg.content) {
        accumulated += (accumulated ? '\n' : '') + msg.content;
        this.emitEvent({
          runId: params.runId,
          sessionId: params.sessionId,
          type: 'text',
          delta: msg.content,
        });
      }

      const toolCalls = msg.tool_calls ?? [];
      if (toolCalls.length === 0) {
        break;
      }

      messages.push({
        role: 'assistant',
        content: msg.content ?? '',
        tool_calls: toolCalls,
      });

      for (const tc of toolCalls) {
        if (params.signal.aborted) break;
        const callId = tc.id || `call_${crypto.randomUUID().slice(0, 8)}`;
        const toolName = tc.function?.name || '';
        let parsedArgs: Record<string, unknown> = {};
        if (typeof tc.function?.arguments === 'string' && tc.function.arguments.trim()) {
          try {
            parsedArgs = JSON.parse(tc.function.arguments) as Record<string, unknown>;
          } catch {
            parsedArgs = {};
          }
        }
        const result = await params.invokeTool(callId, toolName, parsedArgs);
        messages.push({
          role: 'tool',
          tool_call_id: callId,
          content: result.text,
        });
      }
    }

    return accumulated.trim();
  }

  private async runGeminiLoop(params: {
    runId: string;
    sessionId: string;
    baseUrl: string;
    apiKey: string;
    model: string;
    systemPrompt: string;
    userPrompt: string;
    request: AiRunPromptRequest;
    tools: InProcessMcpToolDefinition[];
    invokeTool: (
      callId: string,
      toolName: string,
      args: Record<string, unknown>
    ) => Promise<{ ok: boolean; text: string }>;
    signal: AbortSignal;
  }): Promise<string> {
    const contents: Array<Record<string, unknown>> = [];
    for (const h of params.request.history ?? []) {
      contents.push({
        role: h.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: h.content }],
      });
    }
    const userParts: Array<Record<string, unknown>> = [{ text: params.userPrompt }];
    for (const img of this.collectRequestImages(params.request)) {
      userParts.push({
        inlineData: {
          mimeType: img.mimeType,
          data: img.dataBase64,
        },
      });
    }
    contents.push({ role: 'user', parts: userParts });

    const functionDeclarations = toGeminiFunctionDeclarations(params.tools);
    let accumulated = '';

    for (let round = 0; round < this.maxToolRounds; round += 1) {
      if (params.signal.aborted) break;

      const modelPath = params.model.startsWith('models/')
        ? params.model
        : `models/${params.model}`;
      const url = `${params.baseUrl}/${modelPath}:generateContent?key=${encodeURIComponent(
        params.apiKey
      )}`;

      const res = await this.fetchFn(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: params.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: params.systemPrompt }] },
          contents,
          tools: [{ functionDeclarations }],
        }),
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        throw new Error(
          `Gemini request failed (HTTP ${res.status}): ${errBody.slice(0, 280)}`
        );
      }

      const data = (await res.json()) as {
        candidates?: Array<{
          content?: {
            role?: string;
            parts?: Array<{
              text?: string;
              thought?: boolean;
              functionCall?: { name?: string; args?: Record<string, unknown> };
            }>;
          };
        }>;
      };

      const parts = data.candidates?.[0]?.content?.parts ?? [];
      if (parts.length === 0) break;

      const functionCalls: Array<{
        name: string;
        args: Record<string, unknown>;
      }> = [];

      for (const part of parts) {
        if (typeof part.text === 'string' && part.text) {
          if (part.thought) {
            this.emitEvent({
              runId: params.runId,
              sessionId: params.sessionId,
              type: 'thinking',
              delta: part.text,
            });
          } else {
            accumulated += (accumulated ? '\n' : '') + part.text;
            this.emitEvent({
              runId: params.runId,
              sessionId: params.sessionId,
              type: 'text',
              delta: part.text,
            });
          }
        }
        if (part.functionCall?.name) {
          functionCalls.push({
            name: part.functionCall.name,
            args: part.functionCall.args ?? {},
          });
        }
      }

      if (functionCalls.length === 0) {
        break;
      }

      contents.push({ role: 'model', parts });
      const responseParts: Array<Record<string, unknown>> = [];
      for (const fc of functionCalls) {
        if (params.signal.aborted) break;
        const callId = `call_${crypto.randomUUID().slice(0, 8)}`;
        const result = await params.invokeTool(callId, fc.name, fc.args);
        let parsedResp: Record<string, unknown>;
        try {
          parsedResp = JSON.parse(result.text) as Record<string, unknown>;
        } catch {
          parsedResp = { text: result.text };
        }
        responseParts.push({
          functionResponse: {
            name: fc.name,
            response: parsedResp,
          },
        });
      }
      contents.push({ role: 'user', parts: responseParts });
    }

    return accumulated.trim();
  }

  private async runAnthropicLoop(params: {
    runId: string;
    sessionId: string;
    baseUrl: string;
    apiKey: string;
    model: string;
    systemPrompt: string;
    userPrompt: string;
    request: AiRunPromptRequest;
    tools: InProcessMcpToolDefinition[];
    invokeTool: (
      callId: string,
      toolName: string,
      args: Record<string, unknown>
    ) => Promise<{ ok: boolean; text: string }>;
    signal: AbortSignal;
  }): Promise<string> {
    const messages: Array<Record<string, unknown>> = [];
    for (const h of params.request.history ?? []) {
      messages.push({ role: h.role, content: h.content });
    }
    const anthropicImages = this.collectRequestImages(params.request);
    if (anthropicImages.length > 0) {
      messages.push({
        role: 'user',
        content: [
          ...anthropicImages.map((img) => ({
            type: 'image',
            source: {
              type: 'base64',
              media_type: img.mimeType,
              data: img.dataBase64,
            },
          })),
          { type: 'text', text: params.userPrompt },
        ],
      });
    } else {
      messages.push({ role: 'user', content: params.userPrompt });
    }

    const anthropicTools = toAnthropicTools(params.tools);
    let accumulated = '';

    for (let round = 0; round < this.maxToolRounds; round += 1) {
      if (params.signal.aborted) break;

      const res = await this.fetchFn(`${params.baseUrl}/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': params.apiKey,
          'anthropic-version': '2023-06-01',
        },
        signal: params.signal,
        body: JSON.stringify({
          model: params.model,
          max_tokens: 4096,
          system: params.systemPrompt,
          messages,
          tools: anthropicTools,
        }),
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        throw new Error(
          `Anthropic request failed (HTTP ${res.status}): ${errBody.slice(0, 280)}`
        );
      }

      const data = (await res.json()) as {
        content?: Array<{
          type?: string;
          text?: string;
          thinking?: string;
          id?: string;
          name?: string;
          input?: Record<string, unknown>;
        }>;
      };

      const contentBlocks = data.content ?? [];
      if (contentBlocks.length === 0) break;

      const toolUses: Array<{
        id: string;
        name: string;
        input: Record<string, unknown>;
      }> = [];

      for (const block of contentBlocks) {
        if (block.type === 'thinking' && typeof block.thinking === 'string') {
          this.emitEvent({
            runId: params.runId,
            sessionId: params.sessionId,
            type: 'thinking',
            delta: block.thinking,
          });
        } else if (block.type === 'text' && typeof block.text === 'string') {
          accumulated += (accumulated ? '\n' : '') + block.text;
          this.emitEvent({
            runId: params.runId,
            sessionId: params.sessionId,
            type: 'text',
            delta: block.text,
          });
        } else if (block.type === 'tool_use' && block.name) {
          toolUses.push({
            id: block.id || `call_${crypto.randomUUID().slice(0, 8)}`,
            name: block.name,
            input: block.input ?? {},
          });
        }
      }

      if (toolUses.length === 0) {
        break;
      }

      messages.push({ role: 'assistant', content: contentBlocks });
      const toolResultBlocks: Array<Record<string, unknown>> = [];
      for (const tu of toolUses) {
        if (params.signal.aborted) break;
        const result = await params.invokeTool(tu.id, tu.name, tu.input);
        toolResultBlocks.push({
          type: 'tool_result',
          tool_use_id: tu.id,
          content: result.text,
          is_error: !result.ok,
        });
      }
      messages.push({ role: 'user', content: toolResultBlocks });
    }

    return accumulated.trim();
  }
}
