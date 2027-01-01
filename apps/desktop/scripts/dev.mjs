import { spawn, spawnSync } from 'node:child_process';
import * as http from 'node:http';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(scriptDir, '..');
const monorepoRoot = path.resolve(desktopDir, '..', '..');
const webDir = path.join(monorepoRoot, 'apps', 'web');
const viteEntry = path.join(webDir, 'node_modules', 'vite', 'bin', 'vite.js');
const devUrl = process.env.VECTOR_DEV_URL || 'http://127.0.0.1:5173';

function waitForHttpReady(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const req = http.get(url, (res) => {
        res.resume();
        resolve();
      });
      req.on('error', () => {
        if (Date.now() > deadline) {
          reject(new Error(`Timed out waiting for Vite dev server at ${url}`));
          return;
        }
        setTimeout(attempt, 250);
      });
    };
    attempt();
  });
}

function resolveElectronBinary() {
  if (process.env.ELECTRON_PATH) {
    return process.env.ELECTRON_PATH;
  }
  const req = createRequire(import.meta.url);
  return req('electron');
}

// Ensure desktop main/preload artifacts are up to date before launching Electron
const buildRes = spawnSync(process.execPath, [path.join(desktopDir, 'node_modules', 'typescript', 'bin', 'tsc'), '-b'], {
  cwd: desktopDir,
  stdio: 'inherit',
});
if (buildRes.status !== 0) {
  // Fallback via pnpm if workspace tsc binary is hoisted
  const fallbackBuild = spawnSync('pnpm', ['--filter', '@vector/desktop', 'build'], {
    cwd: monorepoRoot,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (fallbackBuild.status !== 0) {
    process.exit(fallbackBuild.status ?? 1);
  }
} else {
  const copyRes = spawnSync(process.execPath, [path.join(scriptDir, 'copy-preload.mjs')], {
    cwd: desktopDir,
    stdio: 'inherit',
  });
  if (copyRes.status !== 0) {
    process.exit(copyRes.status ?? 1);
  }
}

const viteChild = spawn(
  process.execPath,
  [viteEntry, '--host', '127.0.0.1', '--port', '5173', '--strictPort'],
  {
    cwd: webDir,
    stdio: 'inherit',
    env: { ...process.env },
  }
);

let electronChild = null;
let shuttingDown = false;

const shutdown = (code = 0) => {
  if (shuttingDown) return;
  shuttingDown = true;
  if (electronChild && !electronChild.killed) {
    electronChild.kill();
  }
  if (!viteChild.killed) {
    viteChild.kill();
  }
  process.exit(code);
};

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

viteChild.on('exit', (code) => {
  if (!shuttingDown) {
    shutdown(code ?? 1);
  }
});

try {
  await waitForHttpReady(devUrl);
  const electronBinary = resolveElectronBinary();
  electronChild = spawn(electronBinary, ['.'], {
    cwd: desktopDir,
    stdio: 'inherit',
    env: {
      ...process.env,
      VECTOR_DEV_URL: devUrl,
    },
  });
  electronChild.on('exit', (code) => {
    shutdown(code ?? 0);
  });
} catch (err) {
  console.error('[vector-desktop] Failed to launch dev environment:', err);
  shutdown(1);
}
