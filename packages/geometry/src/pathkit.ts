import type { PathKit, PathKitConfig } from 'pathkit-wasm';

export type { PathCommand, PathKit, PathKitConfig, SkPath, SkOpBuilder, SkRect } from 'pathkit-wasm';

let pathKitInstance: PathKit | null = null;
let pathKitPromise: Promise<PathKit> | null = null;

interface NodeProcessLike {
  versions?: {
    node?: string;
  };
}

function isNodeEnvironment(): boolean {
  const g = globalThis as { process?: NodeProcessLike };
  return typeof g.process !== 'undefined' && typeof g.process?.versions?.node === 'string';
}

function isRemoteOrDataUrl(url: string): boolean {
  return (
    url.startsWith('http://') ||
    url.startsWith('https://') ||
    url.startsWith('data:') ||
    url.startsWith('blob:')
  );
}

async function createNodeConfig(
  locateFile?: (file: string) => string
): Promise<PathKitConfig> {
  const moduleSpecifier = 'node:module';
  const fsSpecifier = 'node:fs';
  const urlSpecifier = 'node:url';

  const nodeModule = (await import(/* @vite-ignore */ moduleSpecifier)) as {
    createRequire: (url: string) => { resolve: (id: string) => string };
  };
  const nodeFs = (await import(/* @vite-ignore */ fsSpecifier)) as {
    readFileSync: (path: string) => Uint8Array;
  };
  const nodeUrl = (await import(/* @vite-ignore */ urlSpecifier)) as {
    fileURLToPath: (url: string) => string;
  };

  const metaUrl = (import.meta as { url?: string }).url ?? '';
  const require = nodeModule.createRequire(metaUrl);
  const resolved = locateFile
    ? locateFile('pathkit.wasm')
    : require.resolve('pathkit-wasm/bin/pathkit.wasm');

  if (isRemoteOrDataUrl(resolved)) {
    return { locateFile: () => resolved };
  }

  const fsPath = resolved.startsWith('file://')
    ? nodeUrl.fileURLToPath(resolved)
    : resolved;
  const wasmBinary = nodeFs.readFileSync(fsPath);

  return {
    wasmBinary,
    locateFile: () => fsPath,
  };
}

export async function initPathKit(
  locateFile?: (file: string) => string
): Promise<PathKit> {
  if (pathKitInstance) {
    return pathKitInstance;
  }
  if (pathKitPromise) {
    return pathKitPromise;
  }

  pathKitPromise = (async () => {
    const mod = (await import('pathkit-wasm')) as unknown as {
      default?: (config?: PathKitConfig) => Promise<PathKit>;
    };
    const initFn =
      typeof mod.default === 'function'
        ? mod.default
        : (mod as unknown as (config?: PathKitConfig) => Promise<PathKit>);

    const config: PathKitConfig = isNodeEnvironment()
      ? await createNodeConfig(locateFile)
      : {
          locateFile: locateFile ?? ((file: string) => file),
        };

    const pk = await initFn(config);
    pathKitInstance = pk;
    return pk;
  })().catch((err) => {
    pathKitPromise = null;
    throw err;
  });

  return pathKitPromise;
}

export function getPathKit(): PathKit | null {
  return pathKitInstance;
}
