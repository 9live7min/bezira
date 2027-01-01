#!/usr/bin/env node
import { loadGfxProjFile } from '@vector/storage/node';
import { VectorDaemonServer } from './daemon.js';
import {
  parseProfileFromArgv,
  resolveMcpProfile,
  type McpProfile,
} from './profile.js';

function parseDaemonArgs(argv: string[]): {
  host: string;
  port: number;
  filePath?: string;
  runtimeFilePath?: string;
  allowRemote?: boolean;
  requireAuth?: boolean;
  token?: string;
  profile: McpProfile;
} {
  let host = '127.0.0.1';
  let port = Number.parseInt(process.env.VECTOR_MCP_PORT ?? '43110', 10) || 43110;
  let filePath: string | undefined;
  let runtimeFilePath: string | undefined;
  let allowRemote: boolean | undefined;
  let requireAuth: boolean | undefined;
  let token: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--host' && argv[i + 1]) {
      host = argv[++i]!;
    } else if ((arg === '--port' || arg === '-p') && argv[i + 1]) {
      const p = Number.parseInt(argv[++i]!, 10);
      if (Number.isFinite(p) && p >= 0) port = p;
    } else if ((arg === '--file' || arg === '-f') && argv[i + 1]) {
      filePath = argv[++i];
    } else if (arg === '--runtime-file' && argv[i + 1]) {
      runtimeFilePath = argv[++i];
    } else if (arg === '--allow-remote') {
      allowRemote = true;
    } else if (arg === '--require-auth') {
      requireAuth = true;
    } else if (arg === '--token' && argv[i + 1]) {
      token = argv[++i];
    }
  }

  const cliProfile = parseProfileFromArgv(argv);
  const profile = resolveMcpProfile({ cliProfile });
  return { host, port, filePath, runtimeFilePath, allowRemote, requireAuth, token, profile };
}

export async function runDaemonServer(argv: string[] = process.argv.slice(2)): Promise<VectorDaemonServer> {
  const args = parseDaemonArgs(argv);
  let initialDoc;
  let initialAssets;

  if (args.filePath) {
    const loaded = await loadGfxProjFile(args.filePath);
    initialDoc = loaded.document;
    initialAssets = loaded.assets;
  }

  const daemon = new VectorDaemonServer({
    host: args.host,
    port: args.port,
    token: args.token,
    allowRemote: args.allowRemote,
    requireAuth: args.requireAuth,
    runtimeFilePath: args.runtimeFilePath,
    initialDoc,
    initialAssets,
    filePath: args.filePath,
    profile: args.profile,
  });

  const info = await daemon.start();
  console.error(
    `[vector-mcp-daemon] Listening at ${info.httpUrl} and ${info.wsUrl} (pid=${info.pid})`
  );

  const shutdown = async () => {
    try {
      await daemon.stop();
    } finally {
      process.exit(0);
    }
  };

  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
  return daemon;
}

if (
  typeof process !== 'undefined' &&
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop() ?? '')
) {
  runDaemonServer().catch((err) => {
    console.error('[vector-mcp-daemon] Fatal error:', err);
    process.exit(1);
  });
}
