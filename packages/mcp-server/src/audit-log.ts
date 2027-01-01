import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export interface AuditLogEntry {
  timestamp: string;
  actor: string;
  tool: string;
  docId?: string;
  durationMs: number;
  ok: boolean;
  summary?: string;
  error?: string;
}

export interface AuditLoggerOptions {
  maxEntries?: number;
  filePath?: string;
}

const BEARER_REGEX = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const AUTH_HEADER_LINE_REGEX =
  /\b(authorization|x-api-key|cookie|set-cookie)\s*:\s*(?:(?:Bearer|Basic)\s+)?[^\s,\r\n]+(?:;\s*[^\s,\r\n]+)*/gi;
const TOKEN_KV_REGEX =
  /("?(?:token|authorization|secret|password|apikey|api_key|cookie)"?\s*:\s*)"[^"]*"/gi;
const DATA_URI_BASE64_REGEX = /(data:[^;\s]+;base64,)[A-Za-z0-9+/=]{16,}/gi;
const LONG_BASE64_BLOB_REGEX = /\b[A-Za-z0-9+/]{128,}={0,2}\b/g;

export function redactSecrets(input: string): string {
  return input
    .replace(DATA_URI_BASE64_REGEX, '$1[REDACTED_BASE64]')
    .replace(BEARER_REGEX, '$1 [REDACTED]')
    .replace(AUTH_HEADER_LINE_REGEX, '$1: [REDACTED]')
    .replace(TOKEN_KV_REGEX, '$1"[REDACTED]"')
    .replace(
      LONG_BASE64_BLOB_REGEX,
      (match) => `[REDACTED_BASE64(${match.length} chars)]`
    );
}

export function sanitizeAuditString(input: string): string {
  return redactSecrets(input);
}

export function sanitizeAuditObject<T>(value: T): T {
  if (typeof value === 'string') {
    return redactSecrets(value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeAuditObject(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const lower = k.toLowerCase();
      if (
        lower === 'token' ||
        lower === 'authorization' ||
        lower === 'secret' ||
        lower === 'password' ||
        lower === 'apikey' ||
        lower === 'api_key' ||
        lower === 'cookie' ||
        lower === 'set-cookie' ||
        lower === 'x-api-key'
      ) {
        out[k] = '[REDACTED]';
      } else if (lower === 'database64' && typeof v === 'string') {
        out[k] = `[REDACTED_BASE64(${v.length} chars)]`;
      } else {
        out[k] = sanitizeAuditObject(v);
      }
    }
    return out as T;
  }
  return value;
}

export class AuditLogger {
  private readonly maxEntries: number;
  private readonly filePath?: string;
  private readonly entries: AuditLogEntry[] = [];

  constructor(options: AuditLoggerOptions = {}) {
    this.maxEntries = Math.max(10, options.maxEntries ?? 1000);
    this.filePath = options.filePath ? path.resolve(options.filePath) : undefined;
  }

  record(entry: Omit<AuditLogEntry, 'timestamp'> & { timestamp?: string }): AuditLogEntry {
    const sanitized: AuditLogEntry = {
      timestamp: entry.timestamp ?? new Date().toISOString(),
      actor: sanitizeAuditString(entry.actor),
      tool: sanitizeAuditString(entry.tool),
      ...(entry.docId !== undefined ? { docId: sanitizeAuditString(entry.docId) } : {}),
      durationMs: Math.max(0, Math.round(entry.durationMs)),
      ok: entry.ok,
      ...(entry.summary !== undefined
        ? { summary: sanitizeAuditString(entry.summary) }
        : {}),
      ...(entry.error !== undefined ? { error: sanitizeAuditString(entry.error) } : {}),
    };

    this.entries.push(sanitized);
    if (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }

    if (this.filePath) {
      void this.appendToFile(sanitized).catch(() => {
        // Best-effort file logging; never crash tool execution
      });
    }

    return sanitized;
  }

  private async appendToFile(entry: AuditLogEntry): Promise<void> {
    if (!this.filePath) return;
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.appendFile(this.filePath, `${JSON.stringify(entry)}\n`, 'utf8');
  }

  list(limit = 100): AuditLogEntry[] {
    const clamped = Math.max(1, Math.min(this.maxEntries, limit));
    return this.entries.slice(-clamped);
  }

  clear(): void {
    this.entries.length = 0;
  }
}
