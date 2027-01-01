#!/usr/bin/env node
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as zlib from 'node:zlib';
import * as esbuild from 'esbuild';
import {
  assertCompatibleManifest,
  resolveUiEntryPath,
  type PluginManifest,
} from './manifest.js';

export const VPLUGIN_BUNDLE_FORMAT = 'vector-plugin-bundle/v1' as const;

export interface BuildPluginResult {
  pluginDir: string;
  manifest: PluginManifest;
  entrySrc: string;
  entryOut: string;
  bytes: number;
  durationMs: number;
}

export interface PackedPluginFile {
  path: string;
  sha256: string;
  contentBase64: string;
}

export interface PackedPluginArchive {
  format: typeof VPLUGIN_BUNDLE_FORMAT;
  manifest: PluginManifest;
  packedAt: string;
  files: PackedPluginFile[];
}

export interface PackPluginResult {
  pluginDir: string;
  outFile: string;
  manifest: PluginManifest;
  filesCount: number;
  sizeBytes: number;
}

export interface DevWatchHandle {
  close(): void;
}

function readManifestFromDir(pluginDir: string): PluginManifest {
  const manifestPath = path.join(pluginDir, 'vector-plugin.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`vector-plugin.json not found in "${pluginDir}".`);
  }
  const raw: unknown = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  return assertCompatibleManifest(raw);
}

function resolvePluginSourceEntry(pluginDir: string): string {
  const candidates = [
    path.join(pluginDir, 'src', 'index.ts'),
    path.join(pluginDir, 'src', 'index.tsx'),
    path.join(pluginDir, 'src', 'index.js'),
    path.join(pluginDir, 'index.ts'),
    path.join(pluginDir, 'index.js'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(
    `Could not locate plugin source entry (src/index.ts or src/index.js) in "${pluginDir}".`
  );
}

export async function buildPlugin(pluginDir: string): Promise<BuildPluginResult> {
  const started = Date.now();
  const resolvedDir = path.resolve(pluginDir);
  const manifest = readManifestFromDir(resolvedDir);
  const entrySrc = resolvePluginSourceEntry(resolvedDir);
  const entryOut = path.resolve(resolvedDir, manifest.entry);

  fs.mkdirSync(path.dirname(entryOut), { recursive: true });

  await esbuild.build({
    stdin: {
      contents: fs.readFileSync(entrySrc, 'utf8'),
      sourcefile: entrySrc,
      resolveDir: path.dirname(entrySrc),
      loader: entrySrc.endsWith('.tsx') ? 'tsx' : entrySrc.endsWith('.ts') ? 'ts' : 'js',
    },
    outfile: entryOut,
    bundle: true,
    format: 'iife',
    globalName: '__VectorPluginModule',
    platform: 'neutral',
    target: 'es2022',
    mainFields: ['module', 'main'],
    sourcemap: false,
    minify: false,
    logLevel: 'silent',
    define: {
      'process.env.NODE_ENV': '"production"',
    },
  });

  const stat = fs.statSync(entryOut);
  return {
    pluginDir: resolvedDir,
    manifest,
    entrySrc,
    entryOut,
    bytes: stat.size,
    durationMs: Date.now() - started,
  };
}

function collectFilesRecursively(
  baseDir: string,
  subPath: string,
  out: Array<{ relPath: string; absPath: string }>
): void {
  const abs = path.join(baseDir, subPath);
  if (!fs.existsSync(abs)) return;
  const stat = fs.statSync(abs);
  if (stat.isFile()) {
    out.push({
      relPath: subPath.replaceAll('\\', '/'),
      absPath: abs,
    });
    return;
  }
  if (stat.isDirectory()) {
    for (const entry of fs.readdirSync(abs)) {
      collectFilesRecursively(baseDir, path.join(subPath, entry), out);
    }
  }
}

export async function packPlugin(
  pluginDir: string,
  outFile?: string
): Promise<PackPluginResult> {
  const resolvedDir = path.resolve(pluginDir);
  const manifest = readManifestFromDir(resolvedDir);
  const entryOut = path.resolve(resolvedDir, manifest.entry);
  if (!fs.existsSync(entryOut)) {
    throw new Error(
      `Plugin entry "${manifest.entry}" not found. Run buildPlugin() before packPlugin().`
    );
  }

  const filesToPack: Array<{ relPath: string; absPath: string }> = [
    {
      relPath: 'vector-plugin.json',
      absPath: path.join(resolvedDir, 'vector-plugin.json'),
    },
    {
      relPath: manifest.entry.replaceAll('\\', '/'),
      absPath: entryOut,
    },
  ];

  const uiEntry = resolveUiEntryPath(manifest.ui);
  if (uiEntry) {
    const uiAbs = path.resolve(resolvedDir, uiEntry);
    if (!fs.existsSync(uiAbs)) {
      throw new Error(`Declared UI entry "${uiEntry}" not found in "${resolvedDir}".`);
    }
    const uiDir = path.dirname(uiEntry);
    if (uiDir && uiDir !== '.' && fs.existsSync(path.resolve(resolvedDir, uiDir))) {
      collectFilesRecursively(resolvedDir, uiDir, filesToPack);
    } else {
      filesToPack.push({
        relPath: uiEntry.replaceAll('\\', '/'),
        absPath: uiAbs,
      });
    }
  }

  if (manifest.icon) {
    const iconAbs = path.resolve(resolvedDir, manifest.icon);
    if (fs.existsSync(iconAbs)) {
      filesToPack.push({
        relPath: manifest.icon.replaceAll('\\', '/'),
        absPath: iconAbs,
      });
    }
  }

  // Deduplicate by relPath
  const seen = new Set<string>();
  const packedFiles: PackedPluginFile[] = [];
  for (const item of filesToPack) {
    if (seen.has(item.relPath)) continue;
    seen.add(item.relPath);
    const bytes = fs.readFileSync(item.absPath);
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    packedFiles.push({
      path: item.relPath,
      sha256,
      contentBase64: Buffer.from(bytes).toString('base64'),
    });
  }

  const archive: PackedPluginArchive = {
    format: VPLUGIN_BUNDLE_FORMAT,
    manifest,
    packedAt: new Date().toISOString(),
    files: packedFiles,
  };

  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(archive), 'utf8'), {
    level: 9,
  });

  const targetOutFile = path.resolve(
    outFile ?? path.join(resolvedDir, `${manifest.id}-${manifest.version}.vplugin`)
  );
  fs.mkdirSync(path.dirname(targetOutFile), { recursive: true });
  fs.writeFileSync(targetOutFile, gz);

  return {
    pluginDir: resolvedDir,
    outFile: targetOutFile,
    manifest,
    filesCount: packedFiles.length,
    sizeBytes: gz.byteLength,
  };
}

export function unpackPlugin(
  vpluginFile: string,
  destDir: string
): PackedPluginArchive {
  const gz = fs.readFileSync(path.resolve(vpluginFile));
  const jsonStr = Buffer.from(zlib.gunzipSync(gz)).toString('utf8');
  const archive = JSON.parse(jsonStr) as PackedPluginArchive;

  if (archive.format !== VPLUGIN_BUNDLE_FORMAT) {
    throw new Error(`Unsupported .vplugin format: "${String(archive.format)}".`);
  }
  const manifest = assertCompatibleManifest(archive.manifest);

  const resolvedDest = path.resolve(destDir);
  fs.mkdirSync(resolvedDest, { recursive: true });

  for (const file of archive.files) {
    const normalizedRel = path.normalize(file.path);
    if (path.isAbsolute(normalizedRel) || normalizedRel.startsWith('..')) {
      throw new Error(`Unsafe archive path "${file.path}" rejected.`);
    }
    const bytes = Buffer.from(file.contentBase64, 'base64');
    const actualHash = crypto.createHash('sha256').update(bytes).digest('hex');
    if (actualHash !== file.sha256) {
      throw new Error(`Checksum mismatch for "${file.path}".`);
    }
    const outPath = path.join(resolvedDest, normalizedRel);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, bytes);
  }

  return {
    ...archive,
    manifest,
  };
}

export async function devWatchPlugin(
  pluginDir: string,
  onReload: (result: BuildPluginResult | Error) => void,
  debounceMs = 120
): Promise<DevWatchHandle> {
  const resolvedDir = path.resolve(pluginDir);
  const initial = await buildPlugin(resolvedDir);
  onReload(initial);

  const watchers: fs.FSWatcher[] = [];
  let timer: number | undefined;
  let closed = false;

  const scheduleRebuild = () => {
    if (closed) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(async () => {
      if (closed) return;
      try {
        const res = await buildPlugin(resolvedDir);
        onReload(res);
      } catch (err) {
        onReload(err instanceof Error ? err : new Error(String(err)));
      }
    }, debounceMs);
  };

  const watchTargets = [
    path.join(resolvedDir, 'src'),
    path.join(resolvedDir, 'vector-plugin.json'),
  ];

  for (const target of watchTargets) {
    if (!fs.existsSync(target)) continue;
    const isDir = fs.statSync(target).isDirectory();
    const watcher = fs.watch(
      target,
      isDir ? { recursive: true } : undefined,
      () => {
        scheduleRebuild();
      }
    );
    watchers.push(watcher);
  }

  return {
    close() {
      closed = true;
      if (timer !== undefined) clearTimeout(timer);
      for (const w of watchers) {
        w.close();
      }
      watchers.length = 0;
    },
  };
}

export async function runCli(argv: string[]): Promise<number> {
  const [cmd = 'help', dirArg = '.', ...rest] = argv;
  const pluginDir = path.resolve(dirArg);

  switch (cmd) {
    case 'build': {
      const res = await buildPlugin(pluginDir);
      console.log(
        `Built ${res.manifest.id}@${res.manifest.version} -> ${res.entryOut} (${res.bytes} bytes, ${res.durationMs}ms)`
      );
      return 0;
    }
    case 'pack': {
      let outFile: string | undefined;
      const outIdx = rest.indexOf('--out');
      if (outIdx >= 0 && rest[outIdx + 1]) {
        outFile = rest[outIdx + 1];
      }
      await buildPlugin(pluginDir);
      const res = await packPlugin(pluginDir, outFile);
      console.log(
        `Packed ${res.manifest.id}@${res.manifest.version} (${res.filesCount} files, ${res.sizeBytes} bytes) -> ${res.outFile}`
      );
      return 0;
    }
    case 'dev': {
      console.log(`Watching plugin in ${pluginDir}...`);
      const handle = await devWatchPlugin(pluginDir, (res) => {
        if (res instanceof Error) {
          console.error(`[dev] Build failed: ${res.message}`);
        } else {
          console.log(
            `[dev] Reloaded ${res.manifest.id} (${res.bytes} bytes, ${res.durationMs}ms)`
          );
        }
      });
      await new Promise<void>((resolve) => {
        const stop = () => {
          handle.close();
          resolve();
        };
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
      });
      return 0;
    }
    default: {
      console.log(
        'Usage: vector-plugin <build|pack|dev> [pluginDir] [--out file.vplugin]'
      );
      return cmd === 'help' || cmd === '--help' || cmd === '-h' ? 0 : 1;
    }
  }
}

function isExecutedAsMain(): boolean {
  const entryArg = process.argv[1];
  if (!entryArg) return false;
  try {
    const resolvedArg = fs.realpathSync(entryArg);
    return import.meta.url === pathToFileURL(resolvedArg).href;
  } catch {
    return false;
  }
}

if (isExecutedAsMain()) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
