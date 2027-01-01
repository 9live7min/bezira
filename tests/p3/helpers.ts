import { createRequire } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const helpersDir = path.dirname(fileURLToPath(import.meta.url));
export const MONOREPO_ROOT = path.resolve(helpersDir, '..', '..');

const mcpRequire = createRequire(
  path.join(MONOREPO_ROOT, 'packages', 'mcp-server', 'package.json')
);

export async function loadMcpSdk() {
  const clientPath = mcpRequire.resolve('@modelcontextprotocol/sdk/client/index.js');
  const httpPath = mcpRequire.resolve(
    '@modelcontextprotocol/sdk/client/streamableHttp.js'
  );
  const stdioPath = mcpRequire.resolve(
    '@modelcontextprotocol/sdk/client/stdio.js'
  );
  const typesPath = mcpRequire.resolve('@modelcontextprotocol/sdk/types.js');

  const [clientMod, httpMod, stdioMod, typesMod] = await Promise.all([
    import(pathToFileURL(clientPath).href),
    import(pathToFileURL(httpPath).href),
    import(pathToFileURL(stdioPath).href),
    import(pathToFileURL(typesPath).href),
  ]);

  return {
    Client: clientMod.Client as typeof import('@modelcontextprotocol/sdk/client/index.js').Client,
    StreamableHTTPClientTransport:
      httpMod.StreamableHTTPClientTransport as typeof import('@modelcontextprotocol/sdk/client/streamableHttp.js').StreamableHTTPClientTransport,
    StdioClientTransport:
      stdioMod.StdioClientTransport as typeof import('@modelcontextprotocol/sdk/client/stdio.js').StdioClientTransport,
    ResourceUpdatedNotificationSchema:
      typesMod.ResourceUpdatedNotificationSchema as typeof import('@modelcontextprotocol/sdk/types.js').ResourceUpdatedNotificationSchema,
  };
}

export async function loadWsModule() {
  const wsPath = mcpRequire.resolve('ws');
  const mod = await import(pathToFileURL(wsPath).href);
  return (mod.WebSocket ?? mod.default?.WebSocket ?? mod.default) as typeof import('ws').WebSocket;
}

export function parseJsonToolText(res: {
  content: Array<{ type: string; text?: string }>;
}): any {
  const textBlock = res.content.find((c) => c.type === 'text');
  if (!textBlock || !textBlock.text) {
    throw new Error('Expected text content block in tool result.');
  }
  return JSON.parse(textBlock.text);
}
