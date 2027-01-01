import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { getVectorAppDataDir } from '@vector/storage/node';

export const DEFAULT_LOOPBACK_HOSTS = new Set([
  '127.0.0.1',
  'localhost',
  '::1',
  '[::1]',
]);

export function isLoopbackBindHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return DEFAULT_LOOPBACK_HOSTS.has(normalized);
}

export function parseHostnameFromHostHeader(hostHeader: string): string {
  const trimmed = hostHeader.trim().toLowerCase();
  if (!trimmed) return '';
  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx > 0) {
      return trimmed.slice(0, closeIdx + 1);
    }
    return trimmed;
  }
  const colonIdx = trimmed.lastIndexOf(':');
  if (colonIdx > 0 && trimmed.indexOf(':') === colonIdx) {
    return trimmed.slice(0, colonIdx);
  }
  return trimmed;
}

export function isLoopbackHostHeader(
  hostHeader: string | undefined,
  extraAllowedHosts?: Iterable<string>
): boolean {
  if (!hostHeader || typeof hostHeader !== 'string') {
    return false;
  }
  const hostname = parseHostnameFromHostHeader(hostHeader);
  if (!hostname) return false;

  if (DEFAULT_LOOPBACK_HOSTS.has(hostname)) {
    return true;
  }
  if (extraAllowedHosts) {
    for (const h of extraAllowedHosts) {
      if (parseHostnameFromHostHeader(h) === hostname) {
        return true;
      }
    }
  }
  return false;
}

export function constantTimeTokenEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader || typeof authHeader !== 'string') return null;
  const match = /^\s*Bearer\s+(\S+)\s*$/i.exec(authHeader);
  return match ? match[1]! : null;
}

export function getDefaultAllowedOutputDirs(extraDirs: string[] = []): string[] {
  const dirs = new Set<string>([
    path.resolve(process.cwd()),
    path.resolve(os.tmpdir()),
    path.resolve(os.homedir()),
    path.resolve(getVectorAppDataDir()),
  ]);

  const envDirs = process.env.VECTOR_MCP_ALLOWED_DIRS;
  if (envDirs) {
    for (const raw of envDirs.split(path.delimiter)) {
      const trimmed = raw.trim();
      if (trimmed) {
        dirs.add(path.resolve(trimmed));
      }
    }
  }

  for (const d of extraDirs) {
    if (d && d.trim()) {
      dirs.add(path.resolve(d));
    }
  }

  return Array.from(dirs);
}

function normalizePathForCompare(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isPathInsideDir(targetPath: string, dirPath: string): boolean {
  const normTarget = normalizePathForCompare(targetPath);
  const normDir = normalizePathForCompare(dirPath);
  if (normTarget === normDir) return false; // Must be a file inside the directory, not the directory itself
  const rel = path.relative(normDir, normTarget);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function isBlockedSystemPath(resolvedPath: string): boolean {
  const norm = normalizePathForCompare(resolvedPath);
  if (process.platform === 'win32') {
    const winDir = normalizePathForCompare(
      process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows'
    );
    if (norm === winDir || norm.startsWith(`${winDir}\\`)) {
      return true;
    }
    const progFiles = normalizePathForCompare('C:\\Program Files');
    const progFiles86 = normalizePathForCompare('C:\\Program Files (x86)');
    if (
      norm === progFiles ||
      norm.startsWith(`${progFiles}\\`) ||
      norm === progFiles86 ||
      norm.startsWith(`${progFiles86}\\`)
    ) {
      return true;
    }
  } else {
    const blockedPrefixes = ['/etc', '/bin', '/sbin', '/usr/bin', '/usr/sbin', '/sys', '/proc'];
    for (const prefix of blockedPrefixes) {
      if (norm === prefix || norm.startsWith(`${prefix}/`)) {
        return true;
      }
    }
  }
  return false;
}

export async function assertAllowedOutputPath(
  rawPath: string,
  options: {
    allowedDirs?: string[];
    allowedExtensions?: string[];
  } = {}
): Promise<string> {
  if (!rawPath || typeof rawPath !== 'string' || rawPath.includes('\0')) {
    throw new Error('Invalid outputPath: path must be a non-empty string without null bytes.');
  }

  if (
    rawPath.startsWith('\\\\?\\') ||
    rawPath.startsWith('\\\\.\\') ||
    rawPath.startsWith('\\\\')
  ) {
    throw new Error(
      `Security violation: UNC or device path "${rawPath}" is not permitted.`
    );
  }

  const resolved = path.resolve(rawPath);

  if (isBlockedSystemPath(resolved)) {
    throw new Error(
      `Security violation: writing to protected system path "${resolved}" is denied.`
    );
  }

  if (options.allowedExtensions && options.allowedExtensions.length > 0) {
    const ext = path.extname(resolved).toLowerCase();
    const allowedExts = options.allowedExtensions.map((e) => e.toLowerCase());
    if (!allowedExts.includes(ext)) {
      throw new Error(
        `Invalid file extension "${ext || '(none)'}". Allowed extensions: ${allowedExts.join(', ')}.`
      );
    }
  }

  const allowedDirs =
    options.allowedDirs !== undefined
      ? options.allowedDirs.map((d) => path.resolve(d))
      : getDefaultAllowedOutputDirs();

  if (allowedDirs.length === 0) {
    throw new Error('Security violation: no allowed output directories configured.');
  }

  // Resolve realpath of existing parent directory to prevent symlink escape
  let checkPath = resolved;
  try {
    const parentReal = await fs.realpath(path.dirname(resolved));
    checkPath = path.join(parentReal, path.basename(resolved));
  } catch {
    // Parent doesn't exist yet; check lexical resolved path
  }

  const allowed = allowedDirs.some(
    (dir) => isPathInsideDir(resolved, dir) && isPathInsideDir(checkPath, dir)
  );

  if (!allowed) {
    throw new Error(
      `Security violation: outputPath "${resolved}" is outside allowed directories (${allowedDirs.join(', ')}).`
    );
  }

  return resolved;
}
