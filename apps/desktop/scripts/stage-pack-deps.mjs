import * as fs from 'node:fs/promises';
import * as fsSync from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(scriptDir, '..');
const repoRoot = path.resolve(desktopDir, '..', '..');
const stagedRoot = path.join(desktopDir, 'release', '.staged-deps', 'node_modules');
const stagedMcpRoot = path.join(desktopDir, 'release', '.staged-mcp');

// Direct non-workspace packages in apps/desktop whose transitive trees are already collected
// by electron-builder, PLUS all @vector/* workspace packages whose own node_modules subtrees
// are skipped by electron-builder's pnpm collector for link: workspace entries.
function resolveDepDir(fromRealDir, depName) {
  let cur = fromRealDir;
  while (true) {
    const candidate = path.join(cur, 'node_modules', depName);
    if (fsSync.existsSync(candidate)) {
      return fsSync.realpathSync(candidate);
    }
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

function collectMissingWorkspaceDeps() {
  const visitedDirs = new Set();
  const stagedMap = new Map(); // packageName -> realDir

  // Collect packages directly under apps/desktop/node_modules (non-@vector) so we don't duplicate
  // top-level dependencies that electron-builder already collects from apps/desktop.
  const desktopTopLevel = new Set();
  const desktopNm = path.join(desktopDir, 'node_modules');
  if (fsSync.existsSync(desktopNm)) {
    for (const entry of fsSync.readdirSync(desktopNm)) {
      if (entry.startsWith('.') || entry === '@vector') continue;
      if (entry.startsWith('@')) {
        const scopeDir = path.join(desktopNm, entry);
        if (fsSync.statSync(scopeDir).isDirectory()) {
          for (const sub of fsSync.readdirSync(scopeDir)) {
            desktopTopLevel.add(`${entry}/${sub}`);
          }
        }
      } else {
        desktopTopLevel.add(entry);
      }
    }
  }

  function walk(pkgDir, insideWorkspaceSubtree) {
    const realDir = fsSync.realpathSync(pkgDir);
    const visitKey = `${realDir}::${insideWorkspaceSubtree ? 'ws' : 'direct'}`;
    if (visitedDirs.has(visitKey)) return;
    visitedDirs.add(visitKey);

    const pjPath = path.join(realDir, 'package.json');
    if (!fsSync.existsSync(pjPath)) return;
    const pj = JSON.parse(fsSync.readFileSync(pjPath, 'utf8'));
    const deps = {
      ...(pj.dependencies ?? {}),
      ...(pj.optionalDependencies ?? {}),
    };

    for (const depName of Object.keys(deps)) {
      const resolved = resolveDepDir(realDir, depName);
      if (!resolved) continue;

      if (depName.startsWith('@vector/')) {
        // electron-builder collects @vector/* packages themselves, but misses their
        // transitive npm dependencies inside packages/*/node_modules and .pnpm.
        walk(resolved, true);
        continue;
      }

      if (insideWorkspaceSubtree && !desktopTopLevel.has(depName)) {
        if (!stagedMap.has(depName)) {
          stagedMap.set(depName, resolved);
        }
        walk(resolved, true);
      } else if (!insideWorkspaceSubtree) {
        walk(resolved, false);
      }
    }
  }

  walk(desktopDir, false);
  return stagedMap;
}

async function copyDirDereferenced(src, dest) {
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.cp(src, dest, {
    recursive: true,
    dereference: true,
    force: true,
    filter: (sourcePath) => {
      const base = path.basename(sourcePath);
      if (base === 'node_modules' || base === '.git') {
        return false;
      }
      return true;
    },
  });
}

const missingDeps = collectMissingWorkspaceDeps();

await fs.rm(stagedRoot, { recursive: true, force: true });
await fs.mkdir(stagedRoot, { recursive: true });

for (const [pkgName, realDir] of missingDeps.entries()) {
  const dest = path.join(stagedRoot, ...pkgName.split('/'));
  await copyDirDereferenced(realDir, dest);
}

console.log(
  `[vector-desktop] Staged ${missingDeps.size} workspace transitive dependencies for packaging.`
);

// Build self-contained CommonJS bundles for packaged MCP CLI entrypoints so plain `node.exe`
// spawned by external AI clients (Antigravity, Codex, Claude, Cursor) can execute
// `resources/packages/mcp-server/dist/cli-stdio.js` without reading inside `app.asar`.
const esbuildRequire = createRequire(
  path.join(repoRoot, 'packages', 'plugin-sdk', 'package.json')
);
const esbuild = esbuildRequire('esbuild');

await fs.rm(stagedMcpRoot, { recursive: true, force: true });
await fs.mkdir(stagedMcpRoot, { recursive: true });
await fs.writeFile(
  path.join(stagedMcpRoot, 'package.json'),
  JSON.stringify({ name: '@vector/mcp-server-standalone', private: true, type: 'commonjs' }, null, 2) + '\n',
  'utf8'
);
const unicodeTrieSrc = path.join(stagedRoot, 'unicode-properties', 'data.trie');
if (fsSync.existsSync(unicodeTrieSrc)) {
  await fs.copyFile(unicodeTrieSrc, path.join(stagedMcpRoot, 'data.trie'));
}

const standaloneBanner = [
  'const __vecPath = require("node:path");',
  'const __vecFs = require("node:fs");',
  'const __vecUrl = require("node:url");',
  'const __vecMod = require("node:module");',
  'globalThis.__VECTOR_IMPORT_META_URL = __vecUrl.pathToFileURL(__filename).href;',
  'const __vecUnpackedNm = __vecPath.resolve(__dirname, "../../../app.asar.unpacked/node_modules");',
  'if (__vecFs.existsSync(__vecUnpackedNm)) {',
  '  if (!module.paths.includes(__vecUnpackedNm)) module.paths.unshift(__vecUnpackedNm);',
  '  const __curNp = process.env.NODE_PATH ? process.env.NODE_PATH.split(__vecPath.delimiter) : [];',
  '  if (!__curNp.includes(__vecUnpackedNm)) {',
  '    process.env.NODE_PATH = [__vecUnpackedNm, ...__curNp].filter(Boolean).join(__vecPath.delimiter);',
  '    if (typeof __vecMod.Module?._initPaths === "function") __vecMod.Module._initPaths();',
  '  }',
  '}',
].join('\n');

const mcpEntries = ['cli-stdio.js', 'cli-daemon.js'];
for (const entryName of mcpEntries) {
  const srcEntry = path.join(repoRoot, 'packages', 'mcp-server', 'dist', entryName);
  if (!fsSync.existsSync(srcEntry)) {
    throw new Error(
      `[vector-desktop] Missing built MCP entrypoint "${srcEntry}". Run "pnpm build" first.`
    );
  }
  await esbuild.build({
    entryPoints: [srcEntry],
    outfile: path.join(stagedMcpRoot, entryName),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    minify: false,
    logLevel: 'warning',
    banner: { js: standaloneBanner },
    define: {
      'import.meta.url': 'globalThis.__VECTOR_IMPORT_META_URL',
    },
    external: [
      '@napi-rs/canvas',
      'sharp',
      'pathkit-wasm',
      'quickjs-emscripten',
      '@jitl/quickjs-wasmfile-release-sync',
      'pdfjs-dist',
      'pdfjs-dist/*',
      'canvas',
    ],
  });
}

console.log(
  `[vector-desktop] Bundled standalone MCP CLI entrypoints into ${stagedMcpRoot}.`
);
