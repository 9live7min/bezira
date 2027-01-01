import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { parse as parseToml, stringify as stringifyToml, type TomlTable } from 'smol-toml';
import { computeUnifiedDiff } from './security.js';
import {
  ExternalMcpClientIdSchema,
  type ClientConfigFormat,
  type ClientDetectionResult,
  type ClientPathOverrides,
  type ClientPlatform,
  type ClientRegistrationApplyOptions,
  type ClientRegistrationEntry,
  type ClientRegistrationPreview,
  type ClientRegistrationResult,
  type ClientRevertResult,
  type ExternalMcpClientId,
} from './types.js';

interface ClientSpec {
  clientId: ExternalMcpClientId;
  displayName: string;
  format: ClientConfigFormat;
  executables: string[];
  resolveConfigPath: (env: ResolvedClientPaths) => string;
  resolveAppDirs: (env: ResolvedClientPaths) => string[];
  notes: string;
}

interface ResolvedClientPaths {
  platform: ClientPlatform;
  homeDir: string;
  appDataDir: string;
  localAppDataDir: string;
  pathEntries: string[];
}

function resolveClientPaths(overrides: ClientPathOverrides = {}): ResolvedClientPaths {
  const platform = overrides.platform ?? process.platform;
  const homeDir = path.resolve(overrides.homeDir ?? os.homedir());
  const appDataDir = path.resolve(
    overrides.appDataDir ??
      process.env.APPDATA ??
      path.join(homeDir, 'AppData', 'Roaming')
  );
  const localAppDataDir = path.resolve(
    overrides.localAppDataDir ??
      process.env.LOCALAPPDATA ??
      path.join(homeDir, 'AppData', 'Local')
  );
  const pathEntries =
    overrides.pathEntries ??
    (process.env.PATH ? process.env.PATH.split(path.delimiter).filter(Boolean) : []);

  return {
    platform,
    homeDir,
    appDataDir,
    localAppDataDir,
    pathEntries,
  };
}

const CLIENT_SPECS: Record<ExternalMcpClientId, ClientSpec> = {
  'google-antigravity': {
    clientId: 'google-antigravity',
    displayName: 'Google Antigravity',
    format: 'json',
    executables: ['antigravity', 'antigravity.cmd', 'antigravity.exe'],
    resolveConfigPath: ({ homeDir }) =>
      path.join(homeDir, '.gemini', 'config', 'mcp_config.json'),
    resolveAppDirs: ({ homeDir }) => [
      path.join(homeDir, '.gemini', 'config'),
      path.join(homeDir, '.gemini', 'antigravity'),
      path.join(homeDir, '.gemini'),
    ],
    notes:
      'Uses JSON mcpServers config at ~/.gemini/config/mcp_config.json. Config format verified locally; refresh via Additional Options (...) > MCP Servers.',
  },
  'openai-codex': {
    clientId: 'openai-codex',
    displayName: 'OpenAI Codex',
    format: 'toml',
    executables: ['codex', 'codex.cmd', 'codex.exe'],
    resolveConfigPath: ({ homeDir }) => path.join(homeDir, '.codex', 'config.toml'),
    resolveAppDirs: ({ homeDir }) => [path.join(homeDir, '.codex')],
    notes:
      'Uses TOML [mcp_servers.<name>] config at ~/.codex/config.toml (parsed/serialized safely via smol-toml).',
  },
  'claude-code': {
    clientId: 'claude-code',
    displayName: 'Claude Code',
    format: 'json',
    executables: ['claude', 'claude.cmd', 'claude.exe'],
    resolveConfigPath: ({ homeDir }) => path.join(homeDir, '.claude.json'),
    resolveAppDirs: ({ homeDir }) => [path.join(homeDir, '.claude')],
    notes:
      'Uses JSON mcpServers config at ~/.claude.json. Config schema verified locally; live CLI handshake depends on local claude installation.',
  },
  'claude-desktop': {
    clientId: 'claude-desktop',
    displayName: 'Claude Desktop',
    format: 'json',
    executables: ['claude-desktop', 'Claude.exe'],
    resolveConfigPath: ({ platform, homeDir, appDataDir }) => {
      if (platform === 'win32') {
        return path.join(appDataDir, 'Claude', 'claude_desktop_config.json');
      }
      if (platform === 'darwin') {
        return path.join(
          homeDir,
          'Library',
          'Application Support',
          'Claude',
          'claude_desktop_config.json'
        );
      }
      return path.join(homeDir, '.config', 'Claude', 'claude_desktop_config.json');
    },
    resolveAppDirs: ({ platform, homeDir, appDataDir, localAppDataDir }) => {
      if (platform === 'win32') {
        return [
          path.join(appDataDir, 'Claude'),
          path.join(localAppDataDir, 'AnthropicClaude'),
          path.join(localAppDataDir, 'Programs', 'Claude'),
        ];
      }
      if (platform === 'darwin') {
        return [path.join(homeDir, 'Library', 'Application Support', 'Claude')];
      }
      return [path.join(homeDir, '.config', 'Claude')];
    },
    notes:
      'Uses JSON mcpServers config at %APPDATA%\\Claude\\claude_desktop_config.json on Windows.',
  },
  cursor: {
    clientId: 'cursor',
    displayName: 'Cursor',
    format: 'json',
    executables: ['cursor', 'cursor.cmd', 'cursor.exe', 'Cursor.exe'],
    resolveConfigPath: ({ homeDir }) => path.join(homeDir, '.cursor', 'mcp.json'),
    resolveAppDirs: ({ homeDir, localAppDataDir, platform }) => [
      path.join(homeDir, '.cursor'),
      ...(platform === 'win32' ? [path.join(localAppDataDir, 'Programs', 'cursor')] : []),
    ],
    notes: 'Uses JSON mcpServers config at ~/.cursor/mcp.json.',
  },
};

export const SUPPORTED_EXTERNAL_MCP_CLIENTS: readonly ExternalMcpClientId[] = [
  'google-antigravity',
  'openai-codex',
  'claude-code',
  'claude-desktop',
  'cursor',
];

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

async function isFile(target: string): Promise<boolean> {
  try {
    const stat = await fs.stat(target);
    return stat.isFile();
  } catch {
    return false;
  }
}

async function isDirectory(target: string): Promise<boolean> {
  try {
    const stat = await fs.stat(target);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

async function findExecutableInPaths(
  executables: readonly string[],
  pathEntries: readonly string[]
): Promise<string | undefined> {
  for (const dir of pathEntries) {
    for (const exe of executables) {
      const candidate = path.join(dir, exe);
      if (await isFile(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateRegistrationEntry(entry: ClientRegistrationEntry): string[] {
  const errors: string[] = [];
  if (entry.transport === 'stdio') {
    if (!entry.command || !entry.command.trim()) {
      errors.push('stdio registration entry requires a non-empty command.');
    }
  } else if (entry.transport === 'streamable_http') {
    if (!entry.url || !entry.url.trim()) {
      errors.push('streamable_http registration entry requires a url.');
    } else {
      try {
        const parsed = new URL(entry.url);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          errors.push('streamable_http url must use http:// or https://.');
        }
      } catch {
        errors.push('streamable_http url is not a valid URL.');
      }
    }
  } else {
    errors.push(`Unsupported transport "${String(entry.transport)}".`);
  }
  return errors;
}

function buildJsonServerEntry(entry: ClientRegistrationEntry): Record<string, unknown> {
  if (entry.transport === 'stdio') {
    const out: Record<string, unknown> = {
      command: entry.command!,
      args: entry.args ? [...entry.args] : [],
    };
    if (entry.env && Object.keys(entry.env).length > 0) {
      out.env = { ...entry.env };
    }
    return out;
  }

  const out: Record<string, unknown> = {
    type: 'http',
    url: entry.url!,
  };
  if (entry.headers && Object.keys(entry.headers).length > 0) {
    out.headers = { ...entry.headers };
  }
  return out;
}

function buildTomlServerEntry(entry: ClientRegistrationEntry): TomlTable {
  if (entry.transport === 'stdio') {
    const out: TomlTable = {
      command: entry.command!,
      args: entry.args ? [...entry.args] : [],
    };
    if (entry.env && Object.keys(entry.env).length > 0) {
      out.env = { ...entry.env };
    }
    if (entry.enabled !== undefined) {
      out.enabled = entry.enabled;
    }
    return out;
  }

  const out: TomlTable = {
    url: entry.url!,
  };
  if (entry.headers && Object.keys(entry.headers).length > 0) {
    out.http_headers = { ...entry.headers };
  }
  if (entry.enabled !== undefined) {
    out.enabled = entry.enabled;
  }
  return out;
}

async function atomicWriteBytes(targetPath: string, data: Uint8Array | string): Promise<void> {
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
      // Ignore temp cleanup failure
    }
    throw err;
  }
}

export function getClientConfigPath(
  clientId: ExternalMcpClientId,
  overrides: ClientPathOverrides = {}
): string {
  const parsedId = ExternalMcpClientIdSchema.parse(clientId);
  const paths = resolveClientPaths(overrides);
  return CLIENT_SPECS[parsedId].resolveConfigPath(paths);
}

export async function detectLocalClients(
  overrides: ClientPathOverrides = {}
): Promise<ClientDetectionResult[]> {
  const paths = resolveClientPaths(overrides);
  const results: ClientDetectionResult[] = [];

  for (const clientId of SUPPORTED_EXTERNAL_MCP_CLIENTS) {
    const spec = CLIENT_SPECS[clientId];
    const configPath = spec.resolveConfigPath(paths);
    const appDirs = spec.resolveAppDirs(paths);

    const binaryPath = await findExecutableInPaths(spec.executables, paths.pathEntries);
    const binaryFound = Boolean(binaryPath);

    let configDirExists = false;
    for (const dir of appDirs) {
      if (await isDirectory(dir)) {
        configDirExists = true;
        break;
      }
    }

    const configExists = await isFile(configPath);
    const installed = binaryFound || configDirExists || configExists;

    let existingServerNames: string[] = [];
    let vectorRegistered = false;
    let configParseError: string | undefined;

    if (configExists) {
      try {
        const raw = await fs.readFile(configPath, 'utf8');
        if (raw.trim().length > 0) {
          if (spec.format === 'json') {
            const parsed = JSON.parse(raw) as unknown;
            if (!isPlainRecord(parsed)) {
              configParseError = 'Root JSON value is not an object.';
            } else if (parsed.mcpServers !== undefined) {
              if (!isPlainRecord(parsed.mcpServers)) {
                configParseError = '"mcpServers" is not an object.';
              } else {
                existingServerNames = Object.keys(parsed.mcpServers);
                vectorRegistered = existingServerNames.includes('vector');
              }
            }
          } else {
            const parsed = parseToml(raw);
            if (parsed.mcp_servers !== undefined) {
              if (!isPlainRecord(parsed.mcp_servers)) {
                configParseError = '[mcp_servers] is not a TOML table.';
              } else {
                existingServerNames = Object.keys(parsed.mcp_servers);
                vectorRegistered = existingServerNames.includes('vector');
              }
            }
          }
        }
      } catch (err) {
        configParseError = err instanceof Error ? err.message : String(err);
      }
    }

    const verificationStatus: ClientDetectionResult['verificationStatus'] = !installed
      ? 'not_installed'
      : configExists && !configParseError
        ? 'verified_format'
        : 'detected_unverified';

    const notesParts: string[] = [spec.notes];
    if (!installed) {
      notesParts.push('Client not detected on this machine.');
    } else if (!configExists) {
      notesParts.push('Client directory/binary detected; config file has not been created yet.');
    }
    if (configParseError) {
      notesParts.push(`Existing config failed validation: ${configParseError}`);
    }

    results.push({
      clientId,
      displayName: spec.displayName,
      format: spec.format,
      configPath,
      installed,
      binaryFound,
      ...(binaryPath ? { binaryPath } : {}),
      configDirExists,
      configExists,
      vectorRegistered,
      existingServerNames,
      verificationStatus,
      notes: notesParts.join(' '),
    });
  }

  return results;
}

export async function previewClientRegistration(
  clientId: ExternalMcpClientId,
  entry: ClientRegistrationEntry,
  overrides: ClientPathOverrides = {}
): Promise<ClientRegistrationPreview> {
  const parsedId = ExternalMcpClientIdSchema.parse(clientId);
  const spec = CLIENT_SPECS[parsedId];
  const paths = resolveClientPaths(overrides);
  const targetPath = spec.resolveConfigPath(paths);
  const serverKey = (entry.serverKey ?? 'vector').trim() || 'vector';

  const validationErrors = validateRegistrationEntry(entry);
  const existedBefore = await pathExists(targetPath);
  let beforeContent = '';

  if (existedBefore) {
    beforeContent = await fs.readFile(targetPath, 'utf8');
  }

  let afterContent = beforeContent;
  let preservedServers: string[] = [];

  if (spec.format === 'json') {
    let root: Record<string, unknown> = {};
    if (existedBefore && beforeContent.trim().length > 0) {
      try {
        const parsed = JSON.parse(beforeContent) as unknown;
        if (!isPlainRecord(parsed)) {
          validationErrors.push('Existing JSON config root must be a JSON object.');
        } else {
          root = { ...parsed };
        }
      } catch (err) {
        validationErrors.push(
          `Existing JSON config is invalid and will not be overwritten: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
      }
    }

    if (validationErrors.length === 0) {
      const existingServers = isPlainRecord(root.mcpServers)
        ? { ...root.mcpServers }
        : root.mcpServers === undefined
          ? {}
          : null;

      if (existingServers === null) {
        validationErrors.push('Existing JSON config "mcpServers" field is not an object.');
      } else {
        preservedServers = Object.keys(existingServers).filter((k) => k !== serverKey);
        existingServers[serverKey] = buildJsonServerEntry(entry);
        const updatedRoot: Record<string, unknown> = {
          ...root,
          mcpServers: existingServers,
        };
        afterContent = `${JSON.stringify(updatedRoot, null, 2)}\n`;

        // Round-trip validation
        try {
          const reparsed = JSON.parse(afterContent) as unknown;
          if (
            !isPlainRecord(reparsed) ||
            !isPlainRecord(reparsed.mcpServers) ||
            !isPlainRecord(reparsed.mcpServers[serverKey])
          ) {
            validationErrors.push('Serialized JSON failed round-trip structural validation.');
          } else {
            for (const prevName of preservedServers) {
              if (!(prevName in reparsed.mcpServers)) {
                validationErrors.push(
                  `Round-trip validation lost existing server "${prevName}".`
                );
              }
            }
          }
        } catch (err) {
          validationErrors.push(
            `Serialized JSON failed round-trip parse: ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        }
      }
    }
  } else {
    // TOML format (OpenAI Codex ~/.codex/config.toml)
    let root: TomlTable = {};
    if (existedBefore && beforeContent.trim().length > 0) {
      try {
        root = { ...parseToml(beforeContent) };
      } catch (err) {
        validationErrors.push(
          `Existing TOML config is invalid and will not be overwritten: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
      }
    }

    if (validationErrors.length === 0) {
      const existingRaw = root.mcp_servers;
      if (existingRaw !== undefined && !isPlainRecord(existingRaw)) {
        validationErrors.push('Existing TOML config [mcp_servers] is not a table.');
      } else {
        const existingServers: TomlTable = isPlainRecord(existingRaw)
          ? { ...(existingRaw as TomlTable) }
          : {};
        preservedServers = Object.keys(existingServers).filter((k) => k !== serverKey);
        existingServers[serverKey] = buildTomlServerEntry(entry);

        const updatedRoot: TomlTable = {
          ...root,
          mcp_servers: existingServers,
        };
        const serialized = stringifyToml(updatedRoot);
        afterContent = serialized.endsWith('\n') ? serialized : `${serialized}\n`;

        // Round-trip validation via smol-toml
        try {
          const reparsed = parseToml(afterContent);
          if (
            !isPlainRecord(reparsed.mcp_servers) ||
            !isPlainRecord((reparsed.mcp_servers as TomlTable)[serverKey])
          ) {
            validationErrors.push('Serialized TOML failed round-trip structural validation.');
          } else {
            for (const prevName of preservedServers) {
              if (!(prevName in (reparsed.mcp_servers as TomlTable))) {
                validationErrors.push(
                  `Round-trip validation lost existing server "${prevName}".`
                );
              }
            }
          }
        } catch (err) {
          validationErrors.push(
            `Serialized TOML failed round-trip parse: ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        }
      }
    }
  }

  const unifiedDiff = computeUnifiedDiff(
    beforeContent,
    afterContent,
    path.basename(targetPath)
  );

  return {
    clientId: parsedId,
    displayName: spec.displayName,
    format: spec.format,
    targetPath,
    serverKey,
    existedBefore,
    preservedServers,
    beforeContent,
    afterContent,
    unifiedDiff,
    valid: validationErrors.length === 0,
    validationErrors,
  };
}

function makeBackupStamp(customTimestamp?: string): string {
  if (customTimestamp && /^[A-Za-z0-9_.-]+$/.test(customTimestamp)) {
    return customTimestamp;
  }
  return new Date().toISOString().replace(/[:.]/g, '-');
}

export async function applyClientRegistration(
  clientId: ExternalMcpClientId,
  entry: ClientRegistrationEntry,
  options: ClientRegistrationApplyOptions
): Promise<ClientRegistrationResult> {
  if (!options || options.confirmed !== true) {
    throw new Error(
      'Explicit user confirmation (confirmed: true) is required before modifying client MCP configuration.'
    );
  }

  const preview = await previewClientRegistration(clientId, entry, options);
  if (!preview.valid) {
    throw new Error(
      `Refusing to apply invalid MCP client configuration: ${preview.validationErrors.join('; ')}`
    );
  }

  await fs.mkdir(path.dirname(preview.targetPath), { recursive: true });

  let backupPath: string | undefined;
  let originalBytes: Buffer | undefined;

  if (preview.existedBefore) {
    originalBytes = await fs.readFile(preview.targetPath);
    const stamp = makeBackupStamp(options.timestamp);
    let candidateBackup = `${preview.targetPath}.bak.${stamp}`;
    let counter = 1;
    while (await pathExists(candidateBackup)) {
      candidateBackup = `${preview.targetPath}.bak.${stamp}.${counter}`;
      counter += 1;
    }
    await atomicWriteBytes(candidateBackup, originalBytes);
    backupPath = candidateBackup;
  }

  try {
    await atomicWriteBytes(preview.targetPath, preview.afterContent);

    // Post-write verification on disk
    const written = await fs.readFile(preview.targetPath, 'utf8');
    if (preview.format === 'json') {
      const parsed = JSON.parse(written) as unknown;
      if (
        !isPlainRecord(parsed) ||
        !isPlainRecord(parsed.mcpServers) ||
        !isPlainRecord(parsed.mcpServers[preview.serverKey])
      ) {
        throw new Error('Post-write verification failed: registered JSON server missing.');
      }
      for (const prevName of preview.preservedServers) {
        if (!(prevName in parsed.mcpServers)) {
          throw new Error(
            `Post-write verification failed: existing JSON server "${prevName}" missing.`
          );
        }
      }
    } else {
      const parsed = parseToml(written);
      if (
        !isPlainRecord(parsed.mcp_servers) ||
        !isPlainRecord((parsed.mcp_servers as TomlTable)[preview.serverKey])
      ) {
        throw new Error('Post-write verification failed: registered TOML server missing.');
      }
      for (const prevName of preview.preservedServers) {
        if (!(prevName in (parsed.mcp_servers as TomlTable))) {
          throw new Error(
            `Post-write verification failed: existing TOML server "${prevName}" missing.`
          );
        }
      }
    }
  } catch (err) {
    if (backupPath && originalBytes) {
      await atomicWriteBytes(preview.targetPath, originalBytes).catch(() => {});
    }
    throw err;
  }

  return {
    applied: true,
    clientId: preview.clientId,
    targetPath: preview.targetPath,
    ...(backupPath ? { backupPath } : {}),
    existedBefore: preview.existedBefore,
    preservedServers: preview.preservedServers,
    unifiedDiff: preview.unifiedDiff,
    validated: true,
  };
}

export async function revertClientRegistration(
  backupPath: string,
  targetPath: string
): Promise<ClientRevertResult> {
  if (!backupPath || !targetPath) {
    throw new Error('Both backupPath and targetPath are required to revert configuration.');
  }
  const resolvedBackup = path.resolve(backupPath);
  const resolvedTarget = path.resolve(targetPath);

  const backupBytes = await fs.readFile(resolvedBackup);
  await atomicWriteBytes(resolvedTarget, backupBytes);

  return {
    reverted: true,
    targetPath: resolvedTarget,
    backupPath: resolvedBackup,
    restoredBytes: backupBytes.byteLength,
  };
}
