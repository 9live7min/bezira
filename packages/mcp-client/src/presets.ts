import type { McpPresetProfile, McpServerConfig } from './types.js';

export const BUILTIN_MCP_PRESETS: readonly McpPresetProfile[] = [
  {
    presetId: 'vector-local-stdio',
    name: 'Vector Local MCP (stdio)',
    category: 'vector',
    description:
      'Connects to Vector Studio local MCP Server over stdio (connects to running Vector GUI daemon if active, or local .gfxproj backend).',
    compatibilityNote:
      'Built-in @vector/mcp-server stdio server. Requires packages/mcp-server/dist/cli-stdio.js to be built.',
    requiresExternalSetup: false,
    defaultConfig: {
      name: 'Vector Local MCP (stdio)',
      transport: 'stdio',
      command: 'node',
      args: ['packages/mcp-server/dist/cli-stdio.js'],
      enabled: true,
      presetId: 'vector-local-stdio',
      description: 'Vector Studio local MCP stdio server',
    },
  },
  {
    presetId: 'vector-local-http',
    name: 'Vector Local MCP (Streamable HTTP)',
    category: 'vector',
    description:
      'Connects to Vector Studio Streamable HTTP MCP daemon on loopback 127.0.0.1:43110/mcp.',
    compatibilityNote:
      'Built-in @vector/mcp-server daemon. Loopback-only by default; add bearerToken if --require-auth is enabled.',
    requiresExternalSetup: false,
    defaultConfig: {
      name: 'Vector Local MCP (Streamable HTTP)',
      transport: 'streamable_http',
      url: 'http://127.0.0.1:43110/mcp',
      enabled: true,
      presetId: 'vector-local-http',
      description: 'Vector Studio Streamable HTTP loopback server',
    },
  },
  {
    presetId: 'figma-mcp-remote',
    name: 'Figma MCP (Official Remote)',
    category: 'design',
    description:
      'Official Figma remote MCP endpoint (https://mcp.figma.com/mcp) for reading design context, variables, and screenshots with Figma OAuth/token.',
    compatibilityNote:
      'Official Figma MCP supports remote Streamable HTTP at https://mcp.figma.com/mcp (requires Figma account auth/token) or local Figma Desktop Dev Mode MCP at http://127.0.0.1:3845/mcp when Figma Desktop MCP server is enabled.',
    requiresExternalSetup: true,
    defaultConfig: {
      name: 'Figma MCP (Remote)',
      transport: 'streamable_http',
      url: 'https://mcp.figma.com/mcp',
      enabled: false,
      presetId: 'figma-mcp-remote',
      description:
        'Official Figma MCP remote URL (or switch URL to http://127.0.0.1:3845/mcp for Figma Desktop local Dev Mode server)',
    },
  },
  {
    presetId: 'figma-mcp-desktop-local',
    name: 'Figma Desktop MCP (Local Dev Mode)',
    category: 'design',
    description:
      'Connects to Figma Desktop local Dev Mode MCP Server on loopback http://127.0.0.1:3845/mcp.',
    compatibilityNote:
      'Requires Figma Desktop app running with Dev Mode MCP server enabled in Figma Preferences.',
    requiresExternalSetup: true,
    defaultConfig: {
      name: 'Figma Desktop MCP (Local)',
      transport: 'streamable_http',
      url: 'http://127.0.0.1:3845/mcp',
      enabled: false,
      presetId: 'figma-mcp-desktop-local',
      description: 'Figma Desktop local Streamable HTTP MCP server',
    },
  },
  {
    presetId: 'blender-mcp',
    name: 'Blender MCP',
    category: '3d',
    description:
      'Connects to community Blender MCP bridge over stdio (uvx blender-mcp) for 3D scene & asset workflows.',
    compatibilityNote:
      'Requires Python `uv`/`uvx` installed and the Blender MCP addon listening inside Blender (default localhost:9876).',
    requiresExternalSetup: true,
    defaultConfig: {
      name: 'Blender MCP',
      transport: 'stdio',
      command: 'uvx',
      args: ['blender-mcp'],
      enabled: false,
      presetId: 'blender-mcp',
      description: 'Blender 3D MCP server via uvx blender-mcp',
    },
  },
  {
    presetId: 'filesystem-mcp',
    name: 'Filesystem MCP',
    category: 'filesystem',
    description:
      'Official @modelcontextprotocol/server-filesystem stdio server scoped strictly to allowed directories.',
    compatibilityNote:
      'Requires Node.js `npx` or local @modelcontextprotocol/server-filesystem package; replace workspace directory argument with your allowed folder.',
    requiresExternalSetup: true,
    defaultConfig: {
      name: 'Filesystem MCP',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
      enabled: false,
      presetId: 'filesystem-mcp',
      description: 'Scoped local filesystem access via @modelcontextprotocol/server-filesystem',
    },
  },
];

export function listMcpPresets(): McpPresetProfile[] {
  return BUILTIN_MCP_PRESETS.map((preset) => ({
    ...preset,
    defaultConfig: {
      ...preset.defaultConfig,
      ...(preset.defaultConfig.args ? { args: [...preset.defaultConfig.args] } : {}),
      ...(preset.defaultConfig.env ? { env: { ...preset.defaultConfig.env } } : {}),
      ...(preset.defaultConfig.headers ? { headers: { ...preset.defaultConfig.headers } } : {}),
    },
  }));
}

export function getMcpPreset(presetId: string): McpPresetProfile | undefined {
  return listMcpPresets().find((p) => p.presetId === presetId);
}

export function createServerConfigFromPreset(
  presetId: string,
  overrides: Partial<McpServerConfig> & { id?: string } = {}
): McpServerConfig {
  const preset = getMcpPreset(presetId);
  if (!preset) {
    throw new Error(`Unknown MCP preset "${presetId}".`);
  }
  return {
    ...preset.defaultConfig,
    ...overrides,
    id: overrides.id ?? preset.presetId,
    args: overrides.args ?? (preset.defaultConfig.args ? [...preset.defaultConfig.args] : undefined),
    env: overrides.env ?? (preset.defaultConfig.env ? { ...preset.defaultConfig.env } : undefined),
    headers:
      overrides.headers ??
      (preset.defaultConfig.headers ? { ...preset.defaultConfig.headers } : undefined),
  };
}
