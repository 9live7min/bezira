import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  evaluateToolPermission,
  redactAuditValue,
  redactSensitiveString,
  redactServerConfig,
} from './security.js';
import {
  McpServerConfigSchema,
  type McpCallAuditEntry,
  type McpCallToolResult,
  type McpConnectionStatus,
  type McpReadResourceResult,
  type McpResourceInfo,
  type McpServerConfig,
  type McpServerHealth,
  type McpToolInfo,
} from './types.js';

export interface McpClientManagerOptions {
  clientName?: string;
  clientVersion?: string;
  defaultTimeoutMs?: number;
  maxAuditEntries?: number;
  onHealthChange?: (health: McpServerHealth) => void;
}

interface ManagedServerEntry {
  config: McpServerConfig;
  status: McpConnectionStatus;
  client?: Client;
  transport?: Transport;
  latencyMs?: number;
  lastCheckedAt?: string;
  connectedAt?: string;
  lastError?: string;
  serverInfo?: { name: string; version: string };
  capabilities?: Record<string, unknown>;
  toolCount: number;
  resourceCount: number;
  stderrLines: string[];
  disconnecting?: boolean;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return promise;
  }
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms.`));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export class McpClientManager {
  private readonly servers = new Map<string, ManagedServerEntry>();
  private readonly auditHistory: McpCallAuditEntry[] = [];
  private readonly clientName: string;
  private readonly clientVersion: string;
  private readonly defaultTimeoutMs: number;
  private readonly maxAuditEntries: number;
  private readonly onHealthChange?: (health: McpServerHealth) => void;
  private auditSeq = 0;

  constructor(options: McpClientManagerOptions = {}) {
    this.clientName = options.clientName ?? 'vector-mcp-client';
    this.clientVersion = options.clientVersion ?? '0.1.0';
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 15_000;
    this.maxAuditEntries = Math.max(10, options.maxAuditEntries ?? 500);
    this.onHealthChange = options.onHealthChange;
  }

  addServer(rawConfig: McpServerConfig): McpServerConfig {
    const config = McpServerConfigSchema.parse(rawConfig);
    if (this.servers.has(config.id)) {
      throw new Error(`MCP server "${config.id}" already exists.`);
    }
    const entry: ManagedServerEntry = {
      config: this.cloneConfig(config),
      status: config.enabled ? 'disconnected' : 'disabled',
      toolCount: 0,
      resourceCount: 0,
      stderrLines: [],
    };
    this.servers.set(config.id, entry);
    this.emitHealth(entry);
    return redactServerConfig(entry.config);
  }

  async updateServer(
    id: string,
    patch: Partial<Omit<McpServerConfig, 'id'>>
  ): Promise<McpServerConfig> {
    const entry = this.requireEntry(id);
    const merged = McpServerConfigSchema.parse({
      ...entry.config,
      ...patch,
      id,
    });

    const transportChanged =
      entry.config.transport !== merged.transport ||
      entry.config.command !== merged.command ||
      JSON.stringify(entry.config.args ?? []) !== JSON.stringify(merged.args ?? []) ||
      JSON.stringify(entry.config.env ?? {}) !== JSON.stringify(merged.env ?? {}) ||
      entry.config.cwd !== merged.cwd ||
      entry.config.url !== merged.url ||
      entry.config.bearerToken !== merged.bearerToken ||
      JSON.stringify(entry.config.headers ?? {}) !== JSON.stringify(merged.headers ?? {});

    if (!merged.enabled || transportChanged) {
      await this.disconnect(id);
    }

    entry.config = this.cloneConfig(merged);
    if (!entry.config.enabled) {
      entry.status = 'disabled';
    } else if (entry.status === 'disabled') {
      entry.status = 'disconnected';
    }
    this.emitHealth(entry);
    return redactServerConfig(entry.config);
  }

  async removeServer(id: string): Promise<boolean> {
    const entry = this.servers.get(id);
    if (!entry) return false;
    await this.disconnect(id);
    this.servers.delete(id);
    return true;
  }

  getServer(id: string): McpServerConfig | undefined {
    const entry = this.servers.get(id);
    return entry ? redactServerConfig(entry.config) : undefined;
  }

  listServers(): McpServerConfig[] {
    return Array.from(this.servers.values()).map((e) => redactServerConfig(e.config));
  }

  async setEnabled(id: string, enabled: boolean): Promise<McpServerHealth> {
    const entry = this.requireEntry(id);
    entry.config.enabled = enabled;
    if (!enabled) {
      await this.disconnect(id);
      entry.status = 'disabled';
      entry.lastError = undefined;
    } else if (entry.status === 'disabled') {
      entry.status = 'disconnected';
      entry.lastError = undefined;
    }
    const health = this.toHealth(entry);
    this.emitHealth(entry);
    return health;
  }

  async connect(id: string): Promise<McpServerHealth> {
    const entry = this.requireEntry(id);
    if (!entry.config.enabled) {
      entry.status = 'disabled';
      entry.lastError = 'Server is disabled.';
      this.emitHealth(entry);
      return this.toHealth(entry);
    }

    if (entry.status === 'connected' && entry.client) {
      return this.toHealth(entry);
    }

    await this.cleanupTransport(entry);
    entry.status = 'connecting';
    entry.lastError = undefined;
    entry.stderrLines = [];
    this.emitHealth(entry);

    const started = performance.now();
    const timeoutMs = entry.config.timeoutMs ?? this.defaultTimeoutMs;
    const secrets = this.collectSecrets(entry.config);

    let client: Client | undefined;
    let transport: Transport | undefined;

    try {
      client = new Client(
        { name: this.clientName, version: this.clientVersion },
        { capabilities: {} }
      );

      transport = this.createTransport(entry);
      transport.onerror = (err) => {
        if (entry.disconnecting) return;
        const msg = this.sanitizeWithSecrets(err.message || String(err), secrets);
        entry.lastError = msg;
        if (entry.status === 'connected') {
          entry.status = 'error';
          this.emitHealth(entry);
        }
      };
      transport.onclose = () => {
        if (entry.disconnecting) return;
        if (entry.status === 'connected') {
          entry.status = entry.config.enabled ? 'disconnected' : 'disabled';
          entry.client = undefined;
          entry.transport = undefined;
          this.emitHealth(entry);
        }
      };

      await withTimeout(
        client.connect(transport),
        timeoutMs,
        `Connecting to MCP server "${entry.config.name}"`
      );

      const latencyMs = Math.max(0, Math.round(performance.now() - started));
      const now = new Date().toISOString();
      const serverVersion = client.getServerVersion();
      const serverCaps = client.getServerCapabilities();

      entry.client = client;
      entry.transport = transport;
      entry.status = 'connected';
      entry.latencyMs = latencyMs;
      entry.connectedAt = now;
      entry.lastCheckedAt = now;
      entry.lastError = undefined;
      entry.serverInfo = serverVersion
        ? { name: serverVersion.name, version: serverVersion.version }
        : undefined;
      entry.capabilities = serverCaps ? { ...serverCaps } : undefined;

      // Best-effort initial capability counts without failing connect
      try {
        if (serverCaps?.tools !== undefined || serverCaps === undefined) {
          const toolsRes = await withTimeout(client.listTools(), timeoutMs, 'listTools');
          entry.toolCount = toolsRes.tools.length;
        }
      } catch {
        entry.toolCount = 0;
      }

      try {
        if (serverCaps?.resources !== undefined) {
          const resList = await withTimeout(
            client.listResources(),
            timeoutMs,
            'listResources'
          );
          entry.resourceCount = resList.resources.length;
        }
      } catch {
        entry.resourceCount = 0;
      }

      this.recordAudit(entry, {
        action: 'connect',
        ok: true,
        durationMs: latencyMs,
        summary: `Connected (${entry.config.transport}, ${entry.toolCount} tools)`,
      });

      this.emitHealth(entry);
      return this.toHealth(entry);
    } catch (err) {
      const durationMs = Math.max(0, Math.round(performance.now() - started));
      const rawMessage = err instanceof Error ? err.message : String(err);
      const stderrSuffix =
        entry.stderrLines.length > 0
          ? ` | stderr: ${entry.stderrLines.slice(-5).join(' ')}`
          : '';
      const cleanError = this.sanitizeWithSecrets(`${rawMessage}${stderrSuffix}`, secrets);

      entry.disconnecting = true;
      try {
        await client?.close().catch(() => {});
        await transport?.close().catch(() => {});
      } finally {
        entry.disconnecting = false;
      }

      entry.client = undefined;
      entry.transport = undefined;
      entry.status = 'error';
      entry.lastCheckedAt = new Date().toISOString();
      entry.lastError = cleanError;
      entry.latencyMs = durationMs;

      this.recordAudit(entry, {
        action: 'connect',
        ok: false,
        durationMs,
        error: cleanError,
      });

      this.emitHealth(entry);
      return this.toHealth(entry);
    }
  }

  async connectAll(): Promise<McpServerHealth[]> {
    const enabledIds = Array.from(this.servers.values())
      .filter((e) => e.config.enabled)
      .map((e) => e.config.id);
    const results = await Promise.all(enabledIds.map((id) => this.connect(id)));
    return results;
  }

  async disconnect(id: string): Promise<McpServerHealth> {
    const entry = this.requireEntry(id);
    const started = performance.now();
    const wasConnected = Boolean(entry.client || entry.transport);

    await this.cleanupTransport(entry);
    entry.status = entry.config.enabled ? 'disconnected' : 'disabled';

    if (wasConnected) {
      this.recordAudit(entry, {
        action: 'disconnect',
        ok: true,
        durationMs: Math.max(0, Math.round(performance.now() - started)),
        summary: 'Disconnected',
      });
    }

    this.emitHealth(entry);
    return this.toHealth(entry);
  }

  async disconnectAll(): Promise<void> {
    const ids = Array.from(this.servers.keys());
    await Promise.all(ids.map((id) => this.disconnect(id)));
  }

  async ping(id: string): Promise<{
    ok: boolean;
    latencyMs: number;
    error?: string;
    health: McpServerHealth;
  }> {
    const entry = this.requireEntry(id);
    const started = performance.now();

    if (!entry.config.enabled) {
      entry.status = 'disabled';
      entry.lastCheckedAt = new Date().toISOString();
      return {
        ok: false,
        latencyMs: 0,
        error: 'Server is disabled.',
        health: this.toHealth(entry),
      };
    }

    if (!entry.client || entry.status !== 'connected') {
      const error = entry.lastError ?? 'Server is not connected.';
      entry.lastCheckedAt = new Date().toISOString();
      return {
        ok: false,
        latencyMs: 0,
        error,
        health: this.toHealth(entry),
      };
    }

    const timeoutMs = entry.config.timeoutMs ?? this.defaultTimeoutMs;
    try {
      await withTimeout(entry.client.ping(), timeoutMs, `Ping "${entry.config.name}"`);
      const latencyMs = Math.max(0, Math.round(performance.now() - started));
      entry.latencyMs = latencyMs;
      entry.lastCheckedAt = new Date().toISOString();
      entry.lastError = undefined;
      this.recordAudit(entry, {
        action: 'ping',
        ok: true,
        durationMs: latencyMs,
        summary: `pong (${latencyMs}ms)`,
      });
      this.emitHealth(entry);
      return { ok: true, latencyMs, health: this.toHealth(entry) };
    } catch (err) {
      const latencyMs = Math.max(0, Math.round(performance.now() - started));
      const cleanError = this.sanitizeWithSecrets(
        err instanceof Error ? err.message : String(err),
        this.collectSecrets(entry.config)
      );
      entry.status = 'error';
      entry.lastCheckedAt = new Date().toISOString();
      entry.lastError = cleanError;
      entry.latencyMs = latencyMs;
      this.recordAudit(entry, {
        action: 'ping',
        ok: false,
        durationMs: latencyMs,
        error: cleanError,
      });
      this.emitHealth(entry);
      return {
        ok: false,
        latencyMs,
        error: cleanError,
        health: this.toHealth(entry),
      };
    }
  }

  getHealth(id: string): McpServerHealth {
    return this.toHealth(this.requireEntry(id));
  }

  listHealth(): McpServerHealth[] {
    return Array.from(this.servers.values()).map((e) => this.toHealth(e));
  }

  async listTools(id: string): Promise<McpToolInfo[]> {
    const entry = this.requireConnectedEntry(id);
    const started = performance.now();
    const timeoutMs = entry.config.timeoutMs ?? this.defaultTimeoutMs;
    const secrets = this.collectSecrets(entry.config);

    try {
      const tools: McpToolInfo[] = [];
      let cursor: string | undefined;
      do {
        const res = await withTimeout(
          entry.client!.listTools(cursor ? { cursor } : undefined),
          timeoutMs,
          `listTools "${entry.config.name}"`
        );
        for (const t of res.tools) {
          const perm = evaluateToolPermission(entry.config, t.name);
          tools.push({
            name: t.name,
            ...(t.title ? { title: t.title } : {}),
            ...(t.description ? { description: t.description } : {}),
            inputSchema: t.inputSchema as Record<string, unknown>,
            allowed: perm.allowed,
            ...(perm.reason ? { blockReason: perm.reason } : {}),
          });
        }
        cursor = res.nextCursor;
      } while (cursor);

      entry.toolCount = tools.length;
      const durationMs = Math.max(0, Math.round(performance.now() - started));
      this.recordAudit(entry, {
        action: 'list_tools',
        ok: true,
        durationMs,
        summary: `Discovered ${tools.length} tools`,
      });
      this.emitHealth(entry);
      return tools;
    } catch (err) {
      const durationMs = Math.max(0, Math.round(performance.now() - started));
      const cleanError = this.sanitizeWithSecrets(
        err instanceof Error ? err.message : String(err),
        secrets
      );
      entry.lastError = cleanError;
      this.recordAudit(entry, {
        action: 'list_tools',
        ok: false,
        durationMs,
        error: cleanError,
      });
      throw new Error(cleanError);
    }
  }

  async listResources(id: string): Promise<McpResourceInfo[]> {
    const entry = this.requireConnectedEntry(id);
    const started = performance.now();
    const timeoutMs = entry.config.timeoutMs ?? this.defaultTimeoutMs;
    const secrets = this.collectSecrets(entry.config);

    try {
      const resources: McpResourceInfo[] = [];
      let cursor: string | undefined;
      do {
        const res = await withTimeout(
          entry.client!.listResources(cursor ? { cursor } : undefined),
          timeoutMs,
          `listResources "${entry.config.name}"`
        );
        for (const r of res.resources) {
          resources.push({
            uri: r.uri,
            name: r.name,
            ...(r.title ? { title: r.title } : {}),
            ...(r.description ? { description: r.description } : {}),
            ...(r.mimeType ? { mimeType: r.mimeType } : {}),
          });
        }
        cursor = res.nextCursor;
      } while (cursor);

      entry.resourceCount = resources.length;
      const durationMs = Math.max(0, Math.round(performance.now() - started));
      this.recordAudit(entry, {
        action: 'list_resources',
        ok: true,
        durationMs,
        summary: `Discovered ${resources.length} resources`,
      });
      this.emitHealth(entry);
      return resources;
    } catch (err) {
      const durationMs = Math.max(0, Math.round(performance.now() - started));
      const cleanError = this.sanitizeWithSecrets(
        err instanceof Error ? err.message : String(err),
        secrets
      );
      entry.lastError = cleanError;
      this.recordAudit(entry, {
        action: 'list_resources',
        ok: false,
        durationMs,
        error: cleanError,
      });
      throw new Error(cleanError);
    }
  }

  async readResource(id: string, uri: string): Promise<McpReadResourceResult> {
    const entry = this.requireConnectedEntry(id);
    const started = performance.now();
    const timeoutMs = entry.config.timeoutMs ?? this.defaultTimeoutMs;
    const secrets = this.collectSecrets(entry.config);

    try {
      const res = await withTimeout(
        entry.client!.readResource({ uri }),
        timeoutMs,
        `readResource "${uri}"`
      );
      const durationMs = Math.max(0, Math.round(performance.now() - started));
      this.recordAudit(entry, {
        action: 'read_resource',
        resourceUri: uri,
        ok: true,
        durationMs,
        summary: `Read ${res.contents.length} content part(s)`,
      });
      return {
        contents: res.contents.map((c) => ({
          uri: c.uri,
          ...(c.mimeType ? { mimeType: c.mimeType } : {}),
          ...('text' in c && typeof c.text === 'string' ? { text: c.text } : {}),
          ...('blob' in c && typeof c.blob === 'string' ? { blob: c.blob } : {}),
        })),
      };
    } catch (err) {
      const durationMs = Math.max(0, Math.round(performance.now() - started));
      const cleanError = this.sanitizeWithSecrets(
        err instanceof Error ? err.message : String(err),
        secrets
      );
      entry.lastError = cleanError;
      this.recordAudit(entry, {
        action: 'read_resource',
        resourceUri: uri,
        ok: false,
        durationMs,
        error: cleanError,
      });
      throw new Error(cleanError);
    }
  }

  async callTool(
    id: string,
    toolName: string,
    args: Record<string, unknown> = {}
  ): Promise<McpCallToolResult> {
    const entry = this.requireEntry(id);
    const started = performance.now();

    const permission = evaluateToolPermission(entry.config, toolName);
    if (!permission.allowed) {
      this.recordAudit(entry, {
        action: 'call_tool',
        toolName,
        args,
        ok: false,
        deniedByPolicy: true,
        durationMs: 0,
        error: permission.reason,
      });
      throw new Error(permission.reason);
    }

    if (!entry.client || entry.status !== 'connected') {
      const msg = `MCP server "${entry.config.name}" is not connected (status: ${entry.status}).`;
      this.recordAudit(entry, {
        action: 'call_tool',
        toolName,
        args,
        ok: false,
        durationMs: 0,
        error: msg,
      });
      throw new Error(msg);
    }

    const timeoutMs = entry.config.timeoutMs ?? this.defaultTimeoutMs;
    const secrets = this.collectSecrets(entry.config);

    try {
      const res = await withTimeout(
        entry.client.callTool({ name: toolName, arguments: args }),
        timeoutMs,
        `callTool "${toolName}"`
      );
      const durationMs = Math.max(0, Math.round(performance.now() - started));
      const contentArray = Array.isArray((res as { content?: unknown }).content)
        ? ((res as { content: Array<Record<string, unknown>> }).content ?? [])
        : [];
      const isError = Boolean((res as { isError?: boolean }).isError);

      this.recordAudit(entry, {
        action: 'call_tool',
        toolName,
        args,
        ok: !isError,
        durationMs,
        summary: isError
          ? `Tool "${toolName}" returned isError=true`
          : `Tool "${toolName}" succeeded (${contentArray.length} content blocks)`,
      });

      return {
        content: contentArray,
        ...((res as { structuredContent?: Record<string, unknown> }).structuredContent
          ? {
              structuredContent: (res as { structuredContent: Record<string, unknown> })
                .structuredContent,
            }
          : {}),
        ...(isError ? { isError: true } : {}),
      };
    } catch (err) {
      const durationMs = Math.max(0, Math.round(performance.now() - started));
      const cleanError = this.sanitizeWithSecrets(
        err instanceof Error ? err.message : String(err),
        secrets
      );
      entry.lastError = cleanError;
      this.recordAudit(entry, {
        action: 'call_tool',
        toolName,
        args,
        ok: false,
        durationMs,
        error: cleanError,
      });
      throw new Error(cleanError);
    }
  }

  getAuditHistory(limit = 100): McpCallAuditEntry[] {
    const clamped = Math.max(1, Math.min(this.maxAuditEntries, limit));
    return this.auditHistory.slice(-clamped).map((item) => ({ ...item }));
  }

  clearAuditHistory(): void {
    this.auditHistory.length = 0;
  }

  private createTransport(entry: ManagedServerEntry): Transport {
    const { config } = entry;
    if (config.transport === 'stdio') {
      if (!config.command) {
        throw new Error(`stdio transport for "${config.id}" is missing command.`);
      }
      const env = {
        ...getDefaultEnvironment(),
        ...(config.env ?? {}),
      };
      const transport = new StdioClientTransport({
        command: config.command,
        args: config.args ?? [],
        env,
        ...(config.cwd ? { cwd: config.cwd } : {}),
        stderr: 'pipe',
      });

      if (transport.stderr) {
        transport.stderr.on('data', (chunk: Buffer | string) => {
          const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
          for (const line of text.split(/\r?\n/)) {
            const trimmed = line.trim();
            if (trimmed) {
              entry.stderrLines.push(
                this.sanitizeWithSecrets(trimmed, this.collectSecrets(config))
              );
              if (entry.stderrLines.length > 50) {
                entry.stderrLines.shift();
              }
            }
          }
        });
      }

      return transport;
    }

    if (!config.url) {
      throw new Error(`streamable_http transport for "${config.id}" is missing url.`);
    }

    const headers: Record<string, string> = {
      ...(config.headers ?? {}),
    };
    if (config.bearerToken && !headers.Authorization && !headers.authorization) {
      headers.Authorization = `Bearer ${config.bearerToken}`;
    }

    return new StreamableHTTPClientTransport(new URL(config.url), {
      requestInit: Object.keys(headers).length > 0 ? { headers } : undefined,
      reconnectionOptions: {
        maxReconnectionDelay: 5000,
        initialReconnectionDelay: 500,
        reconnectionDelayGrowFactor: 1.5,
        maxRetries: 0,
      },
    });
  }

  private async cleanupTransport(entry: ManagedServerEntry): Promise<void> {
    if (!entry.client && !entry.transport) return;
    entry.disconnecting = true;
    try {
      await entry.client?.close().catch(() => {});
      await entry.transport?.close().catch(() => {});
    } finally {
      entry.client = undefined;
      entry.transport = undefined;
      entry.disconnecting = false;
    }
  }

  private requireEntry(id: string): ManagedServerEntry {
    const entry = this.servers.get(id);
    if (!entry) {
      throw new Error(`Unknown MCP server "${id}".`);
    }
    return entry;
  }

  private requireConnectedEntry(id: string): ManagedServerEntry {
    const entry = this.requireEntry(id);
    if (!entry.config.enabled) {
      throw new Error(`MCP server "${entry.config.name}" is disabled.`);
    }
    if (!entry.client || entry.status !== 'connected') {
      throw new Error(
        `MCP server "${entry.config.name}" is not connected (status: ${entry.status}).`
      );
    }
    return entry;
  }

  private toHealth(entry: ManagedServerEntry): McpServerHealth {
    return {
      serverId: entry.config.id,
      name: entry.config.name,
      transport: entry.config.transport,
      enabled: entry.config.enabled,
      status: entry.status,
      ...(entry.latencyMs !== undefined ? { latencyMs: entry.latencyMs } : {}),
      ...(entry.lastCheckedAt ? { lastCheckedAt: entry.lastCheckedAt } : {}),
      ...(entry.connectedAt ? { connectedAt: entry.connectedAt } : {}),
      ...(entry.lastError ? { lastError: entry.lastError } : {}),
      ...(entry.serverInfo ? { serverInfo: { ...entry.serverInfo } } : {}),
      ...(entry.capabilities ? { capabilities: { ...entry.capabilities } } : {}),
      toolCount: entry.toolCount,
      resourceCount: entry.resourceCount,
    };
  }

  private emitHealth(entry: ManagedServerEntry): void {
    if (this.onHealthChange) {
      this.onHealthChange(this.toHealth(entry));
    }
  }

  private collectSecrets(config: McpServerConfig): string[] {
    const secrets: string[] = [];
    if (config.bearerToken) secrets.push(config.bearerToken);
    if (config.headers) {
      for (const [k, v] of Object.entries(config.headers)) {
        if (/auth|token|secret|key|cookie/i.test(k) && v) {
          secrets.push(v);
          const m = /^(?:Bearer|Basic)\s+(\S+)$/i.exec(v.trim());
          if (m?.[1]) secrets.push(m[1]);
        }
      }
    }
    if (config.env) {
      for (const [k, v] of Object.entries(config.env)) {
        if (/token|secret|key|password|auth/i.test(k) && v) {
          secrets.push(v);
        }
      }
    }
    return secrets;
  }

  private sanitizeWithSecrets(text: string, secrets: readonly string[]): string {
    let out = redactSensitiveString(text);
    for (const s of secrets) {
      if (s && s.length >= 4 && out.includes(s)) {
        out = out.split(s).join('[REDACTED]');
      }
    }
    return out;
  }

  private recordAudit(
    entry: ManagedServerEntry,
    input: Omit<McpCallAuditEntry, 'id' | 'timestamp' | 'serverId' | 'serverName'>
  ): void {
    const secrets = this.collectSecrets(entry.config);
    const sanitized: McpCallAuditEntry = {
      id: `audit_${++this.auditSeq}`,
      timestamp: new Date().toISOString(),
      serverId: entry.config.id,
      serverName: entry.config.name,
      action: input.action,
      ...(input.toolName ? { toolName: input.toolName } : {}),
      ...(input.resourceUri
        ? { resourceUri: this.sanitizeWithSecrets(input.resourceUri, secrets) }
        : {}),
      ...(input.args !== undefined
        ? { args: redactAuditValue(input.args, secrets) }
        : {}),
      ok: input.ok,
      ...(input.deniedByPolicy ? { deniedByPolicy: true } : {}),
      durationMs: input.durationMs,
      ...(input.summary
        ? { summary: this.sanitizeWithSecrets(input.summary, secrets) }
        : {}),
      ...(input.error ? { error: this.sanitizeWithSecrets(input.error, secrets) } : {}),
    };

    this.auditHistory.push(sanitized);
    if (this.auditHistory.length > this.maxAuditEntries) {
      this.auditHistory.shift();
    }
  }

  private cloneConfig(config: McpServerConfig): McpServerConfig {
    return {
      ...config,
      ...(config.args ? { args: [...config.args] } : {}),
      ...(config.env ? { env: { ...config.env } } : {}),
      ...(config.headers ? { headers: { ...config.headers } } : {}),
      ...(config.allowedTools ? { allowedTools: [...config.allowedTools] } : {}),
      ...(config.blockedTools ? { blockedTools: [...config.blockedTools] } : {}),
    };
  }
}
