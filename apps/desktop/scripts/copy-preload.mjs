import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(scriptDir, '..');
const srcPreload = path.join(desktopDir, 'src', 'preload.cjs');
const distDir = path.join(desktopDir, 'dist');
const distPreload = path.join(distDir, 'preload.cjs');

await fs.mkdir(distDir, { recursive: true });
await fs.copyFile(srcPreload, distPreload);
