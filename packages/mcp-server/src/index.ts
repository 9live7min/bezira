import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import type { AuditLogger } from './audit-log.js';
import { createVectorMcpServer } from './mcp-server.js';
import type { McpProfile } from './profile.js';
import type { McpBackend } from './types.js';

export const MCP_SERVER_PACKAGE_NAME = '@vector/mcp-server';

export * from './types.js';
export * from './audit-log.js';
export * from './security.js';
export * from './runtime-discovery.js';
export * from './local-backend.js';
export * from './daemon.js';
export * from './node-helpers.js';
export * from './profile.js';
export * from './resources.js';
export * from './prompts.js';
export * from './mcp-server.js';
export * from './sandbox/use-design.js';

export interface InProcessMcpToolDefinition {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

export type InProcessToolContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }
  | { type: 'audio'; data: string; mimeType: string }
  | {
      type: 'resource';
      resource:
        | { uri: string; text: string; mimeType?: string }
        | { uri: string; blob: string; mimeType?: string };
    }
  | {
      type: 'resource_link';
      uri: string;
      name: string;
      description?: string;
      mimeType?: string;
    };

export interface InProcessCallToolResult {
  content: InProcessToolContentBlock[];
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
}

export interface InProcessMcpToolClient {
  listTools(): Promise<InProcessMcpToolDefinition[]>;
  callTool(
    name: string,
    args?: Record<string, unknown>
  ): Promise<InProcessCallToolResult>;
  close(): Promise<void>;
}

export interface CreateInProcessMcpToolClientOptions {
  profile?: McpProfile;
  auditLogger?: AuditLogger;
  allowedOutputDirs?: string[];
  clientName?: string;
  clientVersion?: string;
}

export async function createInProcessMcpToolClient(
  backend: McpBackend,
  options: CreateInProcessMcpToolClientOptions = {}
): Promise<InProcessMcpToolClient> {
  const mcpServer = createVectorMcpServer({
    backend,
    profile: options.profile ?? 'compact',
    auditLogger: options.auditLogger,
    allowedOutputDirs: options.allowedOutputDirs,
  });

  const client = new Client({
    name: options.clientName ?? 'vector-in-process-client',
    version: options.clientVersion ?? '0.1.0',
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await mcpServer.connect(serverTransport);
  await client.connect(clientTransport);

  return {
    async listTools(): Promise<InProcessMcpToolDefinition[]> {
      const listed = await client.listTools();
      return listed.tools.map((t) => ({
        name: t.name,
        ...(t.description !== undefined ? { description: t.description } : {}),
        inputSchema: (t.inputSchema ?? { type: 'object', properties: {} }) as Record<
          string,
          unknown
        >,
      }));
    },
    async callTool(
      name: string,
      args: Record<string, unknown> = {}
    ): Promise<InProcessCallToolResult> {
      const res = await client.callTool(
        { name, arguments: args },
        CallToolResultSchema
      );
      return {
        content: (res.content ?? []) as unknown as InProcessToolContentBlock[],
        ...(typeof res.isError === 'boolean' ? { isError: res.isError } : {}),
        ...(res.structuredContent &&
        typeof res.structuredContent === 'object' &&
        !Array.isArray(res.structuredContent)
          ? { structuredContent: res.structuredContent as Record<string, unknown> }
          : {}),
      };
    },
    async close(): Promise<void> {
      await client.close();
      await mcpServer.close();
    },
  };
}
