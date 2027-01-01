import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ResolveUnpackedAssetOptions {
  isPackaged?: boolean;
  resourcesPath?: string;
  devRoot?: string;
  existsSync?: (candidatePath: string) => boolean;
}

function getModuleDir(): string {
  return path.dirname(fileURLToPath(import.meta.url));
}

function normalizeRelativeAssetPath(relativePath: string): string {
  const trimmed = relativePath.trim();
  if (!trimmed) return '';
  const stripped = trimmed.replace(/^(?:\.[\\/])+/, '').replace(/^[\\/]+/, '');
  if (!stripped) return '';
  return stripped.split(/[\\/]+/).filter(Boolean).join(path.sep);
}

export function findMonorepoRoot(startDir: string = getModuleDir()): string {
  let current = path.resolve(startDir);
  for (let i = 0; i < 8; i += 1) {
    if (fs.existsSync(path.join(current, 'pnpm-workspace.yaml'))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return path.resolve(startDir, '..', '..');
}

function detectPackagedEnvironment(
  moduleDir: string,
  existsFn: (p: string) => boolean,
  options?: ResolveUnpackedAssetOptions
): boolean {
  if (typeof options?.isPackaged === 'boolean') {
    return options.isPackaged;
  }
  const proc = process as NodeJS.Process & {
    resourcesPath?: string;
    defaultApp?: boolean;
  };
  const resourcesPath = options?.resourcesPath ?? proc.resourcesPath;
  if (!resourcesPath) {
    return false;
  }
  if (proc.defaultApp) {
    return false;
  }
  if (moduleDir.includes('app.asar')) {
    return true;
  }
  return existsFn(path.join(resourcesPath, 'app.asar.unpacked'));
}

/**
 * Resolves a monorepo-relative asset or unpacked native/WASM/server path in both:
 * 1) Monorepo development (`<repo-root>/...`)
 * 2) Packaged Electron (`process.resourcesPath` / `app.asar.unpacked`)
 */
export function resolveUnpackedAssetPath(
  relativePath: string,
  options?: ResolveUnpackedAssetOptions
): string {
  if (path.isAbsolute(relativePath)) {
    return path.normalize(relativePath);
  }

  const normalizedRel = normalizeRelativeAssetPath(relativePath);
  const moduleDir = getModuleDir();
  const existsFn = options?.existsSync ?? fs.existsSync;
  const packaged = detectPackagedEnvironment(moduleDir, existsFn, options);

  if (packaged) {
    const proc = process as NodeJS.Process & { resourcesPath?: string };
    const resourcesPath =
      options?.resourcesPath ?? proc.resourcesPath ?? path.resolve(moduleDir, '..');

    const candidates: string[] = [
      path.join(resourcesPath, 'app.asar.unpacked', normalizedRel),
      path.join(resourcesPath, normalizedRel),
      path.join(resourcesPath, 'app', normalizedRel),
    ];

    if (moduleDir.includes('app.asar')) {
      const unpackedBase = moduleDir.replace(
        /app\.asar([\\/].*)?$/,
        'app.asar.unpacked'
      );
      candidates.unshift(path.join(unpackedBase, normalizedRel));
    }

    for (const candidate of candidates) {
      if (existsFn(candidate)) {
        return candidate;
      }
    }

    return path.join(resourcesPath, 'app.asar.unpacked', normalizedRel);
  }

  const monorepoRoot = options?.devRoot
    ? path.resolve(options.devRoot)
    : findMonorepoRoot(moduleDir);
  const desktopRoot = path.resolve(moduleDir, '..');

  const devCandidates = [
    path.resolve(monorepoRoot, normalizedRel),
    path.resolve(desktopRoot, normalizedRel),
  ];

  for (const candidate of devCandidates) {
    if (existsFn(candidate)) {
      return candidate;
    }
  }

  return path.resolve(monorepoRoot, normalizedRel);
}
