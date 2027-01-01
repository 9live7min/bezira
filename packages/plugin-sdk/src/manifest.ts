import { z } from 'zod';

export const API_COMPATIBILITY_VERSION = '1.0' as const;

export const PLUGIN_PERMISSIONS = [
  'doc:read',
  'doc:write',
  'ui:panel',
  'export',
  'storage:local',
] as const;

export const PluginPermissionSchema = z.enum(PLUGIN_PERMISSIONS);
export type PluginPermission = z.infer<typeof PluginPermissionSchema>;

export const PluginUiObjectSchema = z.object({
  entry: z.string().min(1),
  title: z.string().min(1).optional(),
  width: z.number().positive().optional(),
  height: z.number().positive().optional(),
});

export const PluginUiSpecSchema = z.union([
  z.string().min(1),
  PluginUiObjectSchema,
]);
export type PluginUiSpec = z.infer<typeof PluginUiSpecSchema>;

export const PluginCommandSpecSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  description: z.string().optional(),
});
export type PluginCommandSpec = z.infer<typeof PluginCommandSpecSchema>;

export const PluginManifestSchema = z.object({
  id: z
    .string()
    .min(1)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/, {
      message:
        'Plugin id must start with an alphanumeric character and contain only letters, digits, ".", "_", or "-".',
    }),
  name: z.string().min(1),
  version: z
    .string()
    .min(1)
    .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/, {
      message: 'Plugin version must follow semver (e.g. "1.0.0").',
    }),
  apiVersion: z.literal(API_COMPATIBILITY_VERSION),
  description: z.string().min(1),
  author: z.string().min(1),
  entry: z.string().min(1),
  ui: PluginUiSpecSchema.optional(),
  permissions: z.array(PluginPermissionSchema).superRefine((perms, ctx) => {
    const seen = new Set<string>();
    for (const perm of perms) {
      if (seen.has(perm)) {
        ctx.addIssue({
          code: 'custom',
          message: `Duplicate permission "${perm}" in manifest.`,
        });
      }
      seen.add(perm);
    }
  }),
  icon: z.string().min(1).optional(),
  commands: z.array(PluginCommandSpecSchema).optional(),
});

export type PluginManifest = z.infer<typeof PluginManifestSchema>;

export type ManifestValidationResult =
  | {
      ok: true;
      manifest: PluginManifest;
    }
  | {
      ok: false;
      code: 'API_INCOMPATIBLE' | 'VALIDATION_ERROR';
      message: string;
      issues: Array<{ path: string; message: string }>;
    };

export function isApiVersionCompatible(apiVersion: string): boolean {
  return apiVersion === API_COMPATIBILITY_VERSION;
}

export function resolveUiEntryPath(ui: PluginUiSpec | undefined): string | undefined {
  if (!ui) return undefined;
  return typeof ui === 'string' ? ui : ui.entry;
}

export function validatePluginManifest(input: unknown): ManifestValidationResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Plugin manifest must be a JSON object.',
      issues: [{ path: '', message: 'Expected object' }],
    };
  }

  const raw = input as Record<string, unknown>;
  if (
    typeof raw.apiVersion === 'string' &&
    raw.apiVersion !== API_COMPATIBILITY_VERSION
  ) {
    return {
      ok: false,
      code: 'API_INCOMPATIBLE',
      message: `Plugin apiVersion "${raw.apiVersion}" is incompatible with host API "${API_COMPATIBILITY_VERSION}".`,
      issues: [
        {
          path: 'apiVersion',
          message: `Expected "${API_COMPATIBILITY_VERSION}", received "${raw.apiVersion}".`,
        },
      ],
    };
  }

  const parsed = PluginManifestSchema.safeParse(input);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
    }));
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join('; '),
      issues,
    };
  }

  return {
    ok: true,
    manifest: parsed.data,
  };
}

export function assertCompatibleManifest(input: unknown): PluginManifest {
  const result = validatePluginManifest(input);
  if (!result.ok) {
    throw new Error(`${result.code}: ${result.message}`);
  }
  return result.manifest;
}
