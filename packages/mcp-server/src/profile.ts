export type McpProfile = 'full' | 'compact';

export const COMPACT_PROFILE_TOOLS = [
  'get_document_info',
  'get_selection_context',
  'get_node',
  'query_nodes',
  'create_shape',
  'create_text',
  'update_nodes',
  'delete_nodes',
  'use_design',
  'capture_screenshot',
  'inspect_visual_metrics',
  'undo',
  'redo',
  'export_nodes',
  'list_ai_annotations',
  'resolve_ai_annotation',
] as const;

export const COMPACT_PROFILE_TOOL_SET: ReadonlySet<string> = new Set(
  COMPACT_PROFILE_TOOLS
);

export function parseMcpProfile(
  value: unknown,
  source = 'profile'
): McpProfile {
  if (value === 'full' || value === 'compact') {
    return value;
  }
  throw new Error(
    `Invalid ${source}: expected "full" or "compact", received "${String(value)}".`
  );
}

export function resolveMcpProfile(options?: {
  cliProfile?: string;
  envProfile?: string;
  defaultProfile?: McpProfile;
}): McpProfile {
  if (options?.cliProfile !== undefined) {
    return parseMcpProfile(options.cliProfile, '--profile');
  }
  const envVal =
    options?.envProfile !== undefined
      ? options.envProfile
      : typeof process !== 'undefined'
        ? process.env.VECTOR_MCP_PROFILE
        : undefined;
  if (envVal !== undefined && envVal.trim() !== '') {
    return parseMcpProfile(envVal.trim(), 'VECTOR_MCP_PROFILE');
  }
  return options?.defaultProfile ?? 'full';
}

export function isToolEnabledForProfile(
  toolName: string,
  profile: McpProfile
): boolean {
  return profile === 'full' || COMPACT_PROFILE_TOOL_SET.has(toolName);
}

export function parseProfileFromArgv(
  argv: readonly string[]
): string | undefined {
  let profile: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--profile') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('Missing value for --profile (expected "full" or "compact").');
      }
      profile = next;
      i += 1;
    } else if (arg.startsWith('--profile=')) {
      const val = arg.slice('--profile='.length);
      if (!val) {
        throw new Error('Missing value for --profile (expected "full" or "compact").');
      }
      profile = val;
    }
  }
  return profile;
}
