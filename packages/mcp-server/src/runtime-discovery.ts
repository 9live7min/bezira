import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { getVectorAppDataDir } from '@vector/storage/node';
import type { OpenDocSummary, RuntimeDiscoveryInfo } from './types.js';

export function getDefaultRuntimeFilePath(overridePath?: string): string {
  if (overridePath && overridePath.trim().length > 0) {
    return path.resolve(overridePath);
  }
  const envPath = process.env.VECTOR_RUNTIME_FILE;
  if (envPath && envPath.trim().length > 0) {
    return path.resolve(envPath);
  }
  return path.join(getVectorAppDataDir(), 'runtime.json');
}

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    return code === 'EPERM';
  }
}

function isValidOpenDocSummary(input: unknown): input is OpenDocSummary {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return false;
  }
  const obj = input as Record<string, unknown>;
  return (
    typeof obj.docId === 'string' &&
    obj.docId.length > 0 &&
    typeof obj.title === 'string' &&
    (obj.filePath === undefined || typeof obj.filePath === 'string')
  );
}

export function isValidRuntimeDiscoveryInfo(
  input: unknown
): input is RuntimeDiscoveryInfo {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return false;
  }
  const obj = input as Record<string, unknown>;
  return (
    typeof obj.pid === 'number' &&
    Number.isInteger(obj.pid) &&
    obj.pid > 0 &&
    typeof obj.wsUrl === 'string' &&
    obj.wsUrl.length > 0 &&
    typeof obj.httpUrl === 'string' &&
    obj.httpUrl.length > 0 &&
    typeof obj.token === 'string' &&
    obj.token.length > 0 &&
    typeof obj.activeDocId === 'string' &&
    obj.activeDocId.length > 0 &&
    Array.isArray(obj.openDocs) &&
    obj.openDocs.every(isValidOpenDocSummary) &&
    typeof obj.updatedAt === 'string'
  );
}

export async function writeRuntimeDiscoveryFile(
  info: RuntimeDiscoveryInfo,
  filePath?: string
): Promise<string> {
  const resolved = getDefaultRuntimeFilePath(filePath);
  const dir = path.dirname(resolved);
  await fs.mkdir(dir, { recursive: true });

  const suffix = `${process.pid}.${Date.now()}.${Math.random()
    .toString(36)
    .slice(2, 8)}.tmp`;
  const tmpPath = `${resolved}.${suffix}`;
  const payload = JSON.stringify(info, null, 2);

  try {
    await fs.writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
    await fs.rename(tmpPath, resolved);
    return resolved;
  } catch (err) {
    try {
      await fs.unlink(tmpPath);
    } catch {
      // Ignore cleanup failure
    }
    throw err;
  }
}

export async function readRuntimeDiscoveryFile(
  filePath?: string
): Promise<RuntimeDiscoveryInfo | null> {
  const resolved = getDefaultRuntimeFilePath(filePath);
  try {
    const raw = await fs.readFile(resolved, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!isValidRuntimeDiscoveryInfo(parsed)) {
      return null;
    }
    return parsed;
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    if (code === 'ENOENT') {
      return null;
    }
    return null;
  }
}

export async function removeRuntimeDiscoveryFile(
  filePath?: string,
  expectedPid?: number
): Promise<void> {
  const resolved = getDefaultRuntimeFilePath(filePath);
  if (expectedPid !== undefined) {
    const current = await readRuntimeDiscoveryFile(resolved);
    if (current && current.pid !== expectedPid) {
      return;
    }
  }
  try {
    await fs.unlink(resolved);
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    if (code !== 'ENOENT') {
      throw err;
    }
  }
}

export async function discoverLiveRuntime(
  filePath?: string
): Promise<RuntimeDiscoveryInfo | null> {
  const info = await readRuntimeDiscoveryFile(filePath);
  if (!info) return null;
  if (!isPidAlive(info.pid)) {
    return null;
  }
  return info;
}
