import { createRequire } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const helpersDir = path.dirname(fileURLToPath(import.meta.url));
export const MONOREPO_ROOT = path.resolve(helpersDir, '..', '..');

const rendererRequire = createRequire(
  path.join(MONOREPO_ROOT, 'packages', 'renderer', 'package.json')
);
const ioRequire = createRequire(
  path.join(MONOREPO_ROOT, 'packages', 'io', 'package.json')
);

export async function loadSharp() {
  const sharpPath = rendererRequire.resolve('sharp');
  const mod = await import(pathToFileURL(sharpPath).href);
  return (mod.default ?? mod) as typeof import('sharp');
}

export async function loadSvgParser() {
  const parserPath = ioRequire.resolve('svg-parser');
  const mod = await import(pathToFileURL(parserPath).href);
  return mod as typeof import('svg-parser');
}

export async function decodePngRgba(pngBytes: Uint8Array): Promise<{
  data: Uint8Array;
  width: number;
  height: number;
}> {
  const sharp = await loadSharp();
  const { data, info } = await sharp(pngBytes)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    data: new Uint8Array(data),
    width: info.width,
    height: info.height,
  };
}

export function getPixelAt(
  buf: { data: Uint8Array; width: number; height: number },
  x: number,
  y: number
): [number, number, number, number] {
  const px = Math.max(0, Math.min(buf.width - 1, Math.round(x)));
  const py = Math.max(0, Math.min(buf.height - 1, Math.round(y)));
  const idx = (py * buf.width + px) * 4;
  return [
    buf.data[idx] ?? 0,
    buf.data[idx + 1] ?? 0,
    buf.data[idx + 2] ?? 0,
    buf.data[idx + 3] ?? 0,
  ];
}
