import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const require = createRequire(import.meta.url);

function resolvePathKitWasmFile(): string | null {
  try {
    return require.resolve('pathkit-wasm/bin/pathkit.wasm');
  } catch {
    const candidate = path.resolve(
      import.meta.dirname,
      '../../packages/geometry/node_modules/pathkit-wasm/bin/pathkit.wasm'
    );
    return fs.existsSync(candidate) ? candidate : null;
  }
}

function pathkitWasmPlugin(): Plugin {
  const wasmPath = resolvePathKitWasmFile();

  return {
    name: 'vector-pathkit-wasm',
    configureServer(server) {
      server.middlewares.use('/pathkit.wasm', (_req, res, next) => {
        if (!wasmPath || !fs.existsSync(wasmPath)) {
          next();
          return;
        }
        res.setHeader('Content-Type', 'application/wasm');
        fs.createReadStream(wasmPath).pipe(res);
      });
    },
    generateBundle() {
      if (wasmPath && fs.existsSync(wasmPath)) {
        this.emitFile({
          type: 'asset',
          fileName: 'pathkit.wasm',
          source: fs.readFileSync(wasmPath),
        });
      }
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), pathkitWasmPlugin()],
  assetsInclude: ['**/*.wasm'],
  optimizeDeps: {
    exclude: ['pathkit-wasm'],
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/runtime': {
        target: 'http://127.0.0.1:43110',
        changeOrigin: true,
      },
      '/mcp': {
        target: 'http://127.0.0.1:43110',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist-web',
    emptyOutDir: true,
    target: 'es2023',
    sourcemap: true,
  },
});
