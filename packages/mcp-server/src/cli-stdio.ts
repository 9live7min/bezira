#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadGfxProjFile } from '@vector/storage/node';
import { DaemonClientProxy } from './daemon.js';
import { createVectorMcpServer } from './mcp-server.js';
import {
  parseProfileFromArgv,
  resolveMcpProfile,
  type McpProfile,
} from './profile.js';

function parseCliArgs(argv: string[]): {
  filePath?: string;
  runtimeFilePath?: string;
  forceLocal: boolean;
  profile: McpProfile;
} {
  let filePath: string | undefined;
  let runtimeFilePath: string | undefined;
  let forceLocal = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if ((arg === '--file' || arg === '-f') && argv[i + 1]) {
      filePath = argv[++i];
    } else if (arg === '--runtime-file' && argv[i + 1]) {
      runtimeFilePath = argv[++i];
    } else if (arg === '--local') {
      forceLocal = true;
    }
  }
  const cliProfile = parseProfileFromArgv(argv);
  const profile = resolveMcpProfile({ cliProfile });
  return { filePath, runtimeFilePath, forceLocal, profile };
}

export async function runStdioServer(argv: string[] = process.argv.slice(2)): Promise<void> {
  const args = parseCliArgs(argv);
  let initialDoc;
  let initialAssets;

  if (args.filePath) {
    const loaded = await loadGfxProjFile(args.filePath);
    initialDoc = loaded.document;
    initialAssets = loaded.assets;
  }

  const proxy = new DaemonClientProxy({
    runtimeFilePath: args.runtimeFilePath,
    initialDoc,
    initialAssets,
    filePath: args.filePath,
    forceLocal: args.forceLocal,
  });

  await proxy.connect();

  const mcpServer = createVectorMcpServer({
    backend: proxy,
    profile: args.profile,
  });

  const transport = new StdioServerTransport();
  await mcpServer.connect(transport);

  const shutdown = async () => {
    try {
      await mcpServer.close();
      await proxy.close();
    } finally {
      process.exit(0);
    }
  };

  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
}

if (
  typeof process !== 'undefined' &&
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop() ?? '')
) {
  runStdioServer().catch((err) => {
    console.error('[vector-mcp-stdio] Fatal error:', err);
    process.exit(1);
  });
}
