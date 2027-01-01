import type { McpServerConfig } from './types.js';

const SENSITIVE_KEY_PATTERN =
  /^(?:authorization|proxy-authorization|x-api-key|x-auth-token|cookie|set-cookie|bearertoken|token|access_token|refresh_token|api_key|apikey|secret|password|passwd|private_key|client_secret)$/i;

const SENSITIVE_KEY_SUBSTRING_PATTERN =
  /(?:token|secret|password|passwd|authorization|api[-_]?key|private[-_]?key)/i;

const BEARER_VALUE_PATTERN = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const URL_SECRET_PARAM_PATTERN =
  /([?&](?:token|access_token|api_key|apikey|secret|auth|password)=)([^&\s]+)/gi;
const JSON_SECRET_KV_PATTERN =
  /("?(?:token|bearerToken|authorization|api_key|apiKey|secret|password)"?\s*:\s*)"[^"]*"/gi;

export function redactSensitiveString(input: string): string {
  return input
    .replace(BEARER_VALUE_PATTERN, '$1 [REDACTED]')
    .replace(URL_SECRET_PARAM_PATTERN, '$1[REDACTED]')
    .replace(JSON_SECRET_KV_PATTERN, '$1"[REDACTED]"');
}

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key) || SENSITIVE_KEY_SUBSTRING_PATTERN.test(key);
}

export function redactRecordValues(
  record: Record<string, string> | undefined
): Record<string, string> | undefined {
  if (!record) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(record)) {
    out[k] = isSensitiveKey(k) ? '[REDACTED]' : redactSensitiveString(v);
  }
  return out;
}

export function redactAuditValue<T>(value: T, extraSecrets: readonly string[] = []): T {
  const redactExactSecrets = (text: string): string => {
    let result = redactSensitiveString(text);
    for (const secret of extraSecrets) {
      if (secret && secret.length >= 4 && result.includes(secret)) {
        result = result.split(secret).join('[REDACTED]');
      }
    }
    return result;
  };

  if (typeof value === 'string') {
    return redactExactSecrets(value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactAuditValue(item, extraSecrets)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (isSensitiveKey(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactAuditValue(v, extraSecrets);
      }
    }
    return out as T;
  }
  return value;
}

export function redactServerConfig(config: McpServerConfig): McpServerConfig {
  return {
    ...config,
    ...(config.bearerToken ? { bearerToken: '[REDACTED]' } : {}),
    ...(config.headers ? { headers: redactRecordValues(config.headers) } : {}),
    ...(config.env ? { env: redactRecordValues(config.env) } : {}),
    ...(config.url ? { url: redactSensitiveString(config.url) } : {}),
  };
}

function matchesToolPattern(pattern: string, toolName: string): boolean {
  if (pattern === '*') return true;
  if (!pattern.includes('*')) {
    return pattern === toolName;
  }
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`).test(toolName);
}

export function evaluateToolPermission(
  config: Pick<McpServerConfig, 'enabled' | 'allowedTools' | 'blockedTools'>,
  toolName: string
): { allowed: boolean; reason?: string } {
  if (!config.enabled) {
    return {
      allowed: false,
      reason: 'Server is disabled.',
    };
  }

  if (config.blockedTools && config.blockedTools.length > 0) {
    for (const pattern of config.blockedTools) {
      if (matchesToolPattern(pattern, toolName)) {
        return {
          allowed: false,
          reason: `Tool "${toolName}" is blocked by server blockedTools policy ("${pattern}").`,
        };
      }
    }
  }

  if (config.allowedTools !== undefined) {
    const permitted = config.allowedTools.some((pattern) =>
      matchesToolPattern(pattern, toolName)
    );
    if (!permitted) {
      return {
        allowed: false,
        reason: `Tool "${toolName}" is not listed in server allowedTools policy.`,
      };
    }
  }

  return { allowed: true };
}

export function isToolAllowed(
  config: Pick<McpServerConfig, 'enabled' | 'allowedTools' | 'blockedTools'>,
  toolName: string
): boolean {
  return evaluateToolPermission(config, toolName).allowed;
}

interface DiffOp {
  type: 'context' | 'remove' | 'add';
  line: string;
  oldLineNo: number;
  newLineNo: number;
}

function splitLinesPreserve(text: string): string[] {
  if (!text) return [];
  const normalized = text.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

export function computeUnifiedDiff(
  before: string,
  after: string,
  fileLabel = 'config'
): string {
  const oldLines = splitLinesPreserve(before);
  const newLines = splitLinesPreserve(after);

  if (oldLines.length === newLines.length && oldLines.every((l, i) => l === newLines[i])) {
    return '';
  }

  const n = oldLines.length;
  const m = newLines.length;
  // Standard LCS DP for config files (typically tens to hundreds of lines)
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    const row = dp[i]!;
    const nextRow = dp[i + 1]!;
    for (let j = m - 1; j >= 0; j -= 1) {
      if (oldLines[i] === newLines[j]) {
        row[j] = nextRow[j + 1]! + 1;
      } else {
        const down = nextRow[j]!;
        const right = row[j + 1]!;
        row[j] = down >= right ? down : right;
      }
    }
  }

  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  let oldNo = 1;
  let newNo = 1;

  while (i < n && j < m) {
    if (oldLines[i] === newLines[j]) {
      ops.push({ type: 'context', line: oldLines[i]!, oldLineNo: oldNo, newLineNo: newNo });
      i += 1;
      j += 1;
      oldNo += 1;
      newNo += 1;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      ops.push({ type: 'remove', line: oldLines[i]!, oldLineNo: oldNo, newLineNo: newNo });
      i += 1;
      oldNo += 1;
    } else {
      ops.push({ type: 'add', line: newLines[j]!, oldLineNo: oldNo, newLineNo: newNo });
      j += 1;
      newNo += 1;
    }
  }
  while (i < n) {
    ops.push({ type: 'remove', line: oldLines[i]!, oldLineNo: oldNo, newLineNo: newNo });
    i += 1;
    oldNo += 1;
  }
  while (j < m) {
    ops.push({ type: 'add', line: newLines[j]!, oldLineNo: oldNo, newLineNo: newNo });
    j += 1;
    newNo += 1;
  }

  const contextRadius = 3;
  const changedIndices: number[] = [];
  ops.forEach((op, idx) => {
    if (op.type !== 'context') changedIndices.push(idx);
  });
  if (changedIndices.length === 0) return '';

  const ranges: Array<[number, number]> = [];
  for (const idx of changedIndices) {
    const start = Math.max(0, idx - contextRadius);
    const end = Math.min(ops.length - 1, idx + contextRadius);
    const prev = ranges[ranges.length - 1];
    if (prev && start <= prev[1] + 1) {
      prev[1] = end;
    } else {
      ranges.push([start, end]);
    }
  }

  const output: string[] = [`--- a/${fileLabel}`, `+++ b/${fileLabel}`];
  for (const [start, end] of ranges) {
    const slice = ops.slice(start, end + 1);
    const first = slice[0]!;
    let oldCount = 0;
    let newCount = 0;
    const hunkLines: string[] = [];
    for (const op of slice) {
      if (op.type === 'context') {
        oldCount += 1;
        newCount += 1;
        hunkLines.push(` ${op.line}`);
      } else if (op.type === 'remove') {
        oldCount += 1;
        hunkLines.push(`-${op.line}`);
      } else {
        newCount += 1;
        hunkLines.push(`+${op.line}`);
      }
    }
    const oldStart = oldCount === 0 ? Math.max(0, first.oldLineNo - 1) : first.oldLineNo;
    const newStart = newCount === 0 ? Math.max(0, first.newLineNo - 1) : first.newLineNo;
    output.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    output.push(...hunkLines);
  }

  return `${output.join('\n')}\n`;
}
