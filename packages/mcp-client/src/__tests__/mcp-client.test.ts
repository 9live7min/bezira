import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseToml } from 'smol-toml';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createServerConfigFromPreset,
  listMcpPresets,
  type ExternalMcpClientId,
} from '../index.js';
import {
  McpClientManager,
  applyClientRegistration,
  detectLocalClients,
  getClientConfigPath,
  previewClientRegistration,
  revertClientRegistration,
} from '../node.js';

const PACKAGE_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..'
);
const REPO_ROOT = path.resolve(PACKAGE_ROOT, '../..');
const CLI_STDIO_PATH = path.join(REPO_ROOT, 'packages/mcp-server/dist/cli-stdio.js');
const CLI_DAEMON_PATH = path.join(REPO_ROOT, 'packages/mcp-server/dist/cli-daemon.js');

async function getUnusedPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close(() => reject(new Error('Failed to get ephemeral port')));
        return;
      }
      const { port } = addr;
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

async function waitForRuntimeFile(
  runtimeFile: string,
  timeoutMs = 10_000
): Promise<{ httpUrl: string; wsUrl: string; token: string; pid: number }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const raw = await fs.readFile(runtimeFile, 'utf8');
      const parsed = JSON.parse(raw) as {
        httpUrl?: string;
        wsUrl?: string;
        token?: string;
        pid?: number;
      };
      if (parsed.httpUrl && parsed.token && parsed.pid) {
        return parsed as { httpUrl: string; wsUrl: string; token: string; pid: number };
      }
    } catch {
      // Wait for daemon startup
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for runtime discovery file at ${runtimeFile}`);
}

describe('@vector/mcp-client', () => {
  const tempDirs: string[] = [];
  const managers: McpClientManager[] = [];
  const children: ChildProcess[] = [];

  afterEach(async () => {
    for (const mgr of managers) {
      await mgr.disconnectAll().catch(() => {});
    }
    managers.length = 0;

    for (const child of children) {
      if (!child.killed) {
        child.kill('SIGTERM');
      }
    }
    children.length = 0;

    for (const dir of tempDirs) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
    tempDirs.length = 0;
  });

  it('exposes browser-safe built-in presets for Vector, Figma, Blender, and Filesystem MCP', () => {
    const presets = listMcpPresets();
    const ids = presets.map((p) => p.presetId);
    expect(ids).toContain('vector-local-stdio');
    expect(ids).toContain('vector-local-http');
    expect(ids).toContain('figma-mcp-remote');
    expect(ids).toContain('figma-mcp-desktop-local');
    expect(ids).toContain('blender-mcp');
    expect(ids).toContain('filesystem-mcp');

    const figma = presets.find((p) => p.presetId === 'figma-mcp-remote')!;
    expect(figma.defaultConfig.url).toBe('https://mcp.figma.com/mcp');
    expect(figma.compatibilityNote).toContain('127.0.0.1:3845/mcp');

    const customFs = createServerConfigFromPreset('filesystem-mcp', {
      id: 'fs-custom',
      enabled: true,
      args: ['-y', '@modelcontextprotocol/server-filesystem', 'C:\\Work'],
    });
    expect(customFs.id).toBe('fs-custom');
    expect(customFs.transport).toBe('stdio');
    expect(customFs.enabled).toBe(true);
    expect(customFs.args?.at(-1)).toBe('C:\\Work');
  });

  it('connects over StdioClientTransport to @vector/mcp-server, discovers tools/resources, and enforces blockedTools/allowedTools', async () => {
    const manager = new McpClientManager({ defaultTimeoutMs: 15_000 });
    managers.push(manager);

    manager.addServer({
      id: 'vector-stdio',
      name: 'Vector Local Stdio',
      transport: 'stdio',
      command: process.execPath,
      args: [CLI_STDIO_PATH, '--local'],
      enabled: true,
      blockedTools: ['delete_nodes', 'rollback_*'],
    });

    const health = await manager.connect('vector-stdio');
    expect(health.status).toBe('connected');
    expect(health.toolCount).toBeGreaterThan(10);

    const pingRes = await manager.ping('vector-stdio');
    expect(pingRes.ok).toBe(true);
    expect(pingRes.latencyMs).toBeGreaterThanOrEqual(0);

    const tools = await manager.listTools('vector-stdio');
    const getDocTool = tools.find((t) => t.name === 'get_document_info');
    const deleteTool = tools.find((t) => t.name === 'delete_nodes');
    expect(getDocTool?.allowed).toBe(true);
    expect(deleteTool?.allowed).toBe(false);
    expect(deleteTool?.blockReason).toContain('blockedTools');

    const resources = await manager.listResources('vector-stdio');
    expect(resources.some((r) => r.uri === 'vector://document/summary')).toBe(true);
    const summaryRes = await manager.readResource(
      'vector-stdio',
      'vector://document/summary'
    );
    expect(summaryRes.contents[0]?.text).toBeTruthy();

    const docInfoRes = await manager.callTool('vector-stdio', 'get_document_info', {});
    expect(docInfoRes.isError).toBeFalsy();
    const docText = String((docInfoRes.content[0] as { text?: string })?.text ?? '');
    expect(JSON.parse(docText).title).toBeTruthy();

    // blockedTools enforcement
    await expect(
      manager.callTool('vector-stdio', 'delete_nodes', { nodeIds: ['nonexistent'] })
    ).rejects.toThrow(/blockedTools/i);

    const audit = manager.getAuditHistory(10);
    const deniedEntry = audit.find(
      (a) => a.toolName === 'delete_nodes' && a.deniedByPolicy === true
    );
    expect(deniedEntry).toBeDefined();
    expect(deniedEntry?.ok).toBe(false);

    // allowedTools allowlist enforcement
    await manager.updateServer('vector-stdio', {
      allowedTools: ['get_document_info'],
    });
    // updateServer only disconnects on transport change, so test callTool directly
    await expect(
      manager.callTool('vector-stdio', 'create_shape', { shapeKind: 'RECTANGLE' })
    ).rejects.toThrow(/allowedTools/i);

    const disabledHealth = await manager.setEnabled('vector-stdio', false);
    expect(disabledHealth.status).toBe('disabled');
  });

  it('connects over StreamableHTTPClientTransport to @vector/mcp-server daemon and redacts tokens/headers in audit & config', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-mcp-client-http-'));
    tempDirs.push(tmpDir);
    const runtimeFile = path.join(tmpDir, 'runtime.json');
    const secretToken = 'super-secret-bearer-token-987654';
    const secretApiKey = 'secret-api-key-123456';

    const daemonProc = spawn(
      process.execPath,
      [
        CLI_DAEMON_PATH,
        '--host',
        '127.0.0.1',
        '--port',
        '0',
        '--require-auth',
        '--token',
        secretToken,
        '--runtime-file',
        runtimeFile,
      ],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    children.push(daemonProc);

    const runtimeInfo = await waitForRuntimeFile(runtimeFile, 12_000);
    const manager = new McpClientManager({ defaultTimeoutMs: 15_000 });
    managers.push(manager);

    manager.addServer({
      id: 'vector-http',
      name: 'Vector Local HTTP',
      transport: 'streamable_http',
      url: runtimeInfo.httpUrl,
      bearerToken: secretToken,
      headers: {
        'X-Api-Key': secretApiKey,
      },
      enabled: true,
    });

    const sanitizedConfig = manager.getServer('vector-http');
    expect(sanitizedConfig?.bearerToken).toBe('[REDACTED]');
    expect(sanitizedConfig?.headers?.['X-Api-Key']).toBe('[REDACTED]');

    const health = await manager.connect('vector-http');
    expect(health.status).toBe('connected');

    const createRes = await manager.callTool('vector-http', 'create_shape', {
      shapeKind: 'RECTANGLE',
      name: 'MCP Client Box',
      x: 20,
      y: 30,
      width: 140,
      height: 80,
      token: 'inline-secret-value-xyz',
    });
    expect(createRes.isError).toBeFalsy();

    const auditJson = JSON.stringify(manager.getAuditHistory(50));
    expect(auditJson).not.toContain(secretToken);
    expect(auditJson).not.toContain(secretApiKey);
    expect(auditJson).not.toContain('inline-secret-value-xyz');
    expect(auditJson).toContain('[REDACTED]');
  });

  it('degrades gracefully on unreachable HTTP and invalid stdio servers without crashing host', async () => {
    const unusedPort = await getUnusedPort();
    const manager = new McpClientManager({ defaultTimeoutMs: 4_000 });
    managers.push(manager);

    manager.addServer({
      id: 'dead-http',
      name: 'Unreachable HTTP Server',
      transport: 'streamable_http',
      url: `http://127.0.0.1:${unusedPort}/mcp`,
      bearerToken: 'secret-http-token-555',
      enabled: true,
    });

    manager.addServer({
      id: 'dead-stdio',
      name: 'Missing Stdio Binary',
      transport: 'stdio',
      command: 'definitely-nonexistent-mcp-binary-vector-test',
      args: ['--stdio'],
      enabled: true,
    });

    const [httpHealth, stdioHealth] = await manager.connectAll();
    expect(httpHealth?.status).toBe('error');
    expect(httpHealth?.lastError).toBeTruthy();
    expect(httpHealth?.lastError).not.toContain('secret-http-token-555');

    expect(stdioHealth?.status).toBe('error');
    expect(stdioHealth?.lastError).toBeTruthy();

    const pingDead = await manager.ping('dead-http');
    expect(pingDead.ok).toBe(false);
    expect(pingDead.error).toBeTruthy();

    await expect(manager.listTools('dead-http')).rejects.toThrow(/not connected/i);
  });

  it('detects clients truthfully and safely previews, applies (with confirmation + .bak), preserves existing servers, and reverts JSON configs', async () => {
    const tempHome = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-mcp-json-home-'));
    tempDirs.push(tempHome);
    const appDataDir = path.join(tempHome, 'AppData', 'Roaming');
    const localAppDataDir = path.join(tempHome, 'AppData', 'Local');
    const overrides = {
      platform: 'win32' as const,
      homeDir: tempHome,
      appDataDir,
      localAppDataDir,
      pathEntries: [] as string[],
    };

    // Initially nothing is installed in tempHome
    const initialDetect = await detectLocalClients(overrides);
    expect(initialDetect.every((c) => c.installed === false)).toBe(true);
    expect(initialDetect.every((c) => c.verificationStatus === 'not_installed')).toBe(true);

    const jsonClients: ExternalMcpClientId[] = [
      'claude-desktop',
      'cursor',
      'google-antigravity',
      'claude-code',
    ];

    expect(getClientConfigPath('google-antigravity', overrides)).toBe(
      path.join(tempHome, '.gemini', 'config', 'mcp_config.json')
    );

    for (const clientId of jsonClients) {
      const targetPath = getClientConfigPath(clientId, overrides);
      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      const originalObj = {
        theme: 'dark',
        mcpServers: {
          existing_fs: {
            command: 'npx',
            args: ['-y', '@modelcontextprotocol/server-filesystem', 'C:\\Temp'],
          },
        },
      };
      const originalText = `${JSON.stringify(originalObj, null, 2)}\n`;
      await fs.writeFile(targetPath, originalText, 'utf8');

      const entry = {
        transport: 'stdio' as const,
        command: 'node',
        args: ['C:\\Vector\\packages\\mcp-server\\dist\\cli-stdio.js'],
      };

      const preview = await previewClientRegistration(clientId, entry, overrides);
      expect(preview.valid).toBe(true);
      expect(preview.format).toBe('json');
      expect(preview.existedBefore).toBe(true);
      expect(preview.preservedServers).toEqual(['existing_fs']);
      expect(preview.unifiedDiff).toContain('+    "vector"');

      // Refuses without confirmed: true
      await expect(
        applyClientRegistration(clientId, entry, {
          ...overrides,
          confirmed: false,
        })
      ).rejects.toThrow(/confirmed: true/i);
      expect(await fs.readFile(targetPath, 'utf8')).toBe(originalText);

      // Applies with confirmed: true and creates .bak
      const applied = await applyClientRegistration(clientId, entry, {
        ...overrides,
        confirmed: true,
        timestamp: '20261230-test',
      });
      expect(applied.applied).toBe(true);
      expect(applied.validated).toBe(true);
      expect(applied.backupPath).toBe(`${targetPath}.bak.20261230-test`);
      expect(await fs.readFile(applied.backupPath!, 'utf8')).toBe(originalText);

      const updatedParsed = JSON.parse(await fs.readFile(targetPath, 'utf8')) as {
        theme: string;
        mcpServers: Record<string, { command: string; args: string[] }>;
      };
      expect(updatedParsed.theme).toBe('dark');
      expect(updatedParsed.mcpServers.existing_fs?.command).toBe('npx');
      expect(updatedParsed.mcpServers.vector?.command).toBe('node');

      // Revert restores exact original bytes
      const reverted = await revertClientRegistration(applied.backupPath!, targetPath);
      expect(reverted.reverted).toBe(true);
      expect(await fs.readFile(targetPath, 'utf8')).toBe(originalText);
    }

    // Detection reflects installed verified JSON configs
    const afterDetect = await detectLocalClients(overrides);
    const claudeDesktop = afterDetect.find((c) => c.clientId === 'claude-desktop')!;
    expect(claudeDesktop.installed).toBe(true);
    expect(claudeDesktop.verificationStatus).toBe('verified_format');
    expect(claudeDesktop.existingServerNames).toEqual(['existing_fs']);
    expect(claudeDesktop.vectorRegistered).toBe(false);

    // Corrupt JSON config must never be overwritten
    const corruptCursorPath = getClientConfigPath('cursor', overrides);
    await fs.writeFile(corruptCursorPath, '{ broken json', 'utf8');
    const corruptPreview = await previewClientRegistration(
      'cursor',
      { transport: 'stdio', command: 'node', args: ['cli.js'] },
      overrides
    );
    expect(corruptPreview.valid).toBe(false);
    await expect(
      applyClientRegistration(
        'cursor',
        { transport: 'stdio', command: 'node', args: ['cli.js'] },
        { ...overrides, confirmed: true }
      )
    ).rejects.toThrow(/invalid/i);
    expect(await fs.readFile(corruptCursorPath, 'utf8')).toBe('{ broken json');
  });

  it('safely previews, applies (with .bak), preserves existing TOML servers, and reverts OpenAI Codex config.toml via smol-toml', async () => {
    const tempHome = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-mcp-toml-home-'));
    tempDirs.push(tempHome);
    const overrides = {
      platform: 'win32' as const,
      homeDir: tempHome,
      appDataDir: path.join(tempHome, 'AppData', 'Roaming'),
      localAppDataDir: path.join(tempHome, 'AppData', 'Local'),
      pathEntries: [] as string[],
    };

    const codexPath = getClientConfigPath('openai-codex', overrides);
    await fs.mkdir(path.dirname(codexPath), { recursive: true });
    const originalToml = [
      'model = "gpt-5"',
      'approval_policy = "on-request"',
      '',
      '[mcp_servers.other_tool]',
      'command = "python"',
      'args = ["-m", "other_mcp"]',
      '',
    ].join('\n');
    await fs.writeFile(codexPath, originalToml, 'utf8');

    const entry = {
      transport: 'stdio' as const,
      command: 'node',
      args: ['C:\\Vector\\packages\\mcp-server\\dist\\cli-stdio.js'],
      enabled: true,
    };

    const preview = await previewClientRegistration('openai-codex', entry, overrides);
    expect(preview.valid).toBe(true);
    expect(preview.format).toBe('toml');
    expect(preview.preservedServers).toEqual(['other_tool']);
    expect(preview.unifiedDiff).toContain('[mcp_servers.vector]');

    // Must reject without confirmed: true
    await expect(
      applyClientRegistration('openai-codex', entry, {
        ...overrides,
        confirmed: false,
      })
    ).rejects.toThrow(/confirmed: true/i);

    const applied = await applyClientRegistration('openai-codex', entry, {
      ...overrides,
      confirmed: true,
      timestamp: '20261230-toml',
    });
    expect(applied.applied).toBe(true);
    expect(applied.backupPath).toBe(`${codexPath}.bak.20261230-toml`);
    expect(await fs.readFile(applied.backupPath!, 'utf8')).toBe(originalToml);

    const writtenToml = await fs.readFile(codexPath, 'utf8');
    const parsed = parseToml(writtenToml) as {
      model: string;
      approval_policy: string;
      mcp_servers: Record<string, { command: string; args: string[]; enabled?: boolean }>;
    };
    expect(parsed.model).toBe('gpt-5');
    expect(parsed.approval_policy).toBe('on-request');
    expect(parsed.mcp_servers.other_tool?.command).toBe('python');
    expect(parsed.mcp_servers.other_tool?.args).toEqual(['-m', 'other_mcp']);
    expect(parsed.mcp_servers.vector?.command).toBe('node');
    expect(parsed.mcp_servers.vector?.enabled).toBe(true);

    // Detection sees registered vector server in TOML
    const detected = await detectLocalClients(overrides);
    const codex = detected.find((c) => c.clientId === 'openai-codex')!;
    expect(codex.installed).toBe(true);
    expect(codex.vectorRegistered).toBe(true);
    expect(codex.existingServerNames).toEqual(['other_tool', 'vector']);

    // Revert restores exact original TOML bytes
    const reverted = await revertClientRegistration(applied.backupPath!, codexPath);
    expect(reverted.reverted).toBe(true);
    expect(await fs.readFile(codexPath, 'utf8')).toBe(originalToml);

    // Corrupt TOML must not be overwritten
    await fs.writeFile(codexPath, '[mcp_servers\nbroken = ', 'utf8');
    const corruptPreview = await previewClientRegistration('openai-codex', entry, overrides);
    expect(corruptPreview.valid).toBe(false);
    await expect(
      applyClientRegistration('openai-codex', entry, { ...overrides, confirmed: true })
    ).rejects.toThrow(/invalid/i);
  });
});
