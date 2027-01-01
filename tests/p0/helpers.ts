import { createRequire } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const helpersDir = path.dirname(fileURLToPath(import.meta.url));
export const MONOREPO_ROOT = path.resolve(helpersDir, '..', '..');

const mcpRequire = createRequire(
  path.join(MONOREPO_ROOT, 'packages', 'mcp-server', 'package.json')
);
const webRequire = createRequire(
  path.join(MONOREPO_ROOT, 'apps', 'web', 'package.json')
);
const desktopRequire = createRequire(
  path.join(MONOREPO_ROOT, 'apps', 'desktop', 'package.json')
);

export async function loadMcpSdkClient() {
  const clientPath = mcpRequire.resolve('@modelcontextprotocol/sdk/client/index.js');
  const httpPath = mcpRequire.resolve(
    '@modelcontextprotocol/sdk/client/streamableHttp.js'
  );
  const clientMod = await import(pathToFileURL(clientPath).href);
  const httpMod = await import(pathToFileURL(httpPath).href);
  return {
    Client: clientMod.Client as typeof import('@modelcontextprotocol/sdk/client/index.js').Client,
    StreamableHTTPClientTransport:
      httpMod.StreamableHTTPClientTransport as typeof import('@modelcontextprotocol/sdk/client/streamableHttp.js').StreamableHTTPClientTransport,
  };
}

export async function loadWsModule() {
  const wsPath = mcpRequire.resolve('ws');
  const mod = await import(pathToFileURL(wsPath).href);
  return (mod.WebSocket ?? mod.default?.WebSocket ?? mod.default) as typeof import('ws').WebSocket;
}

export async function loadViteModule() {
  const vitePath = webRequire.resolve('vite');
  return (await import(pathToFileURL(vitePath).href)) as typeof import('vite');
}

export function resolveElectronExecutable(): string {
  return desktopRequire('electron') as unknown as string;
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
