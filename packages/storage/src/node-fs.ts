import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  validateTransaction,
  type DocumentState,
  type Transaction,
} from '@vector/core-doc';
import {
  loadGfxProjFromBytes,
  saveGfxProjToBytes,
  type LoadGfxProjResult,
  type SaveGfxProjOptions,
} from './gfxproj.js';

export type {
  FontInventoryEntry,
  GfxProjErrorCode,
  GfxProjManifest,
  LoadGfxProjResult,
  ProjectSnapshot,
  SaveGfxProjOptions,
} from './gfxproj.js';
export {
  GFXPROJ_FORMAT_VERSION,
  GfxProjError,
  loadGfxProjFromBytes,
  saveGfxProjToBytes,
} from './gfxproj.js';

async function atomicWriteBytes(
  filePath: string,
  data: Uint8Array | string
): Promise<void> {
  const resolved = path.resolve(filePath);
  const dir = path.dirname(resolved);
  await fs.mkdir(dir, { recursive: true });

  const suffix = `${process.pid}.${Date.now()}.${Math.random()
    .toString(36)
    .slice(2, 8)}.tmp`;
  const tmpPath = `${resolved}.${suffix}`;

  try {
    const handle = await fs.open(tmpPath, 'w');
    try {
      if (typeof data === 'string') {
        await handle.writeFile(data, 'utf8');
      } else {
        await handle.writeFile(data);
      }
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(tmpPath, resolved);
  } catch (err) {
    try {
      await fs.unlink(tmpPath);
    } catch {
      // Ignore cleanup failure
    }
    throw err;
  }
}

export async function saveGfxProjFile(
  filePath: string,
  doc: DocumentState,
  options: SaveGfxProjOptions = {}
): Promise<void> {
  const bytes = saveGfxProjToBytes(doc, options);
  await atomicWriteBytes(filePath, bytes);
}

export async function loadGfxProjFile(
  filePath: string
): Promise<LoadGfxProjResult> {
  const raw = await fs.readFile(path.resolve(filePath));
  const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  return loadGfxProjFromBytes(bytes);
}

export interface RecentDocEntry {
  filePath: string;
  docId: string;
  title: string;
  openedAt: string;
  updatedAt?: string;
}

export interface RecentDocsStoreOptions {
  filePath?: string;
  maxEntries?: number;
}

export function getVectorAppDataDir(): string {
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData && localAppData.trim().length > 0) {
    return path.join(localAppData, 'Vector');
  }
  if (process.platform === 'win32') {
    return path.join(os.homedir(), 'AppData', 'Local', 'Vector');
  }
  return path.join(os.homedir(), '.local', 'share', 'Vector');
}

export function getDefaultRecentDocsPath(): string {
  return path.join(getVectorAppDataDir(), 'recent.json');
}

function normalizeRecentPathKey(filePath: string): string {
  const resolved = path.resolve(filePath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isValidRecentEntry(input: unknown): input is RecentDocEntry {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return false;
  }
  const obj = input as Record<string, unknown>;
  return (
    typeof obj.filePath === 'string' &&
    obj.filePath.length > 0 &&
    typeof obj.docId === 'string' &&
    obj.docId.length > 0 &&
    typeof obj.title === 'string' &&
    typeof obj.openedAt === 'string' &&
    obj.openedAt.length > 0 &&
    (obj.updatedAt === undefined || typeof obj.updatedAt === 'string')
  );
}

export class RecentDocsStore {
  private readonly filePath: string;
  private readonly maxEntries: number;

  constructor(optionsOrPath?: string | RecentDocsStoreOptions) {
    if (typeof optionsOrPath === 'string') {
      this.filePath = path.resolve(optionsOrPath);
      this.maxEntries = 20;
    } else {
      this.filePath = path.resolve(
        optionsOrPath?.filePath ?? getDefaultRecentDocsPath()
      );
      this.maxEntries = Math.max(1, optionsOrPath?.maxEntries ?? 20);
    }
  }

  getFilePath(): string {
    return this.filePath;
  }

  async list(): Promise<RecentDocEntry[]> {
    try {
      const content = await fs.readFile(this.filePath, 'utf8');
      const parsed: unknown = JSON.parse(content);
      if (!Array.isArray(parsed)) {
        return [];
      }
      return parsed.filter(isValidRecentEntry);
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      if (code === 'ENOENT') {
        return [];
      }
      throw err;
    }
  }

  async add(
    entry: Omit<RecentDocEntry, 'openedAt'> & { openedAt?: string }
  ): Promise<RecentDocEntry[]> {
    const resolvedPath = path.resolve(entry.filePath);
    const nextEntry: RecentDocEntry = {
      filePath: resolvedPath,
      docId: entry.docId,
      title: entry.title,
      openedAt: entry.openedAt ?? new Date().toISOString(),
      ...(entry.updatedAt !== undefined ? { updatedAt: entry.updatedAt } : {}),
    };

    const existing = await this.list();
    const targetKey = normalizeRecentPathKey(resolvedPath);
    const filtered = existing.filter(
      (item) => normalizeRecentPathKey(item.filePath) !== targetKey
    );

    const updated = [nextEntry, ...filtered].slice(0, this.maxEntries);
    await atomicWriteBytes(this.filePath, JSON.stringify(updated, null, 2));
    return updated;
  }

  async remove(filePath: string): Promise<RecentDocEntry[]> {
    const existing = await this.list();
    const targetKey = normalizeRecentPathKey(filePath);
    const updated = existing.filter(
      (item) => normalizeRecentPathKey(item.filePath) !== targetKey
    );
    await atomicWriteBytes(this.filePath, JSON.stringify(updated, null, 2));
    return updated;
  }

  async clear(): Promise<void> {
    await atomicWriteBytes(this.filePath, '[]');
  }
}

export interface WalReplayResult {
  transactions: Transaction[];
  discardedTrailingLine: boolean;
}

export class WalRecoveryStore {
  private readonly recoveryDir: string;

  constructor(recoveryDir?: string) {
    this.recoveryDir = path.resolve(
      recoveryDir ?? path.join(getVectorAppDataDir(), 'recovery')
    );
  }

  getWalPath(docId: string): string {
    const safeId = docId.replace(/[^a-zA-Z0-9_-]/g, '_');
    return path.join(this.recoveryDir, `${safeId}.wal.ndjson`);
  }

  async appendTransaction(docId: string, tx: Transaction): Promise<void> {
    const walPath = this.getWalPath(docId);
    await fs.mkdir(path.dirname(walPath), { recursive: true });
    const line = `${JSON.stringify(tx)}\n`;
    const handle = await fs.open(walPath, 'a');
    try {
      await handle.writeFile(line, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
  }

  async replay(docId: string): Promise<WalReplayResult> {
    const walPath = this.getWalPath(docId);
    let content: string;
    try {
      content = await fs.readFile(walPath, 'utf8');
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      if (code === 'ENOENT') {
        return { transactions: [], discardedTrailingLine: false };
      }
      throw err;
    }

    const rawLines = content.split(/\r?\n/);
    // Remove trailing empty element produced by final newline
    while (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
      rawLines.pop();
    }

    const transactions: Transaction[] = [];
    let discardedTrailingLine = false;

    for (let i = 0; i < rawLines.length; i += 1) {
      const line = rawLines[i].trim();
      if (!line) continue;

      const isLastLine = i === rawLines.length - 1;
      try {
        const parsed: unknown = JSON.parse(line);
        const validation = validateTransaction(parsed);
        if (!validation.success) {
          if (isLastLine) {
            discardedTrailingLine = true;
            break;
          }
          throw new Error(
            `Corrupted WAL line ${i + 1}: ${validation.error.issues
              .map((issue) => issue.message)
              .join('; ')}`
          );
        }
        transactions.push(validation.data);
      } catch (err) {
        if (isLastLine) {
          discardedTrailingLine = true;
          break;
        }
        throw err;
      }
    }

    return { transactions, discardedTrailingLine };
  }

  async clear(docId: string): Promise<void> {
    const walPath = this.getWalPath(docId);
    try {
      await fs.unlink(walPath);
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      if (code !== 'ENOENT') {
        throw err;
      }
    }
  }
}

export interface AutoBackupStoreOptions {
  backupDir?: string;
  maxBackups?: number;
}

export interface BackupEntry {
  backupPath: string;
  fileName: string;
  docId: string;
  createdAt: string;
  sizeBytes: number;
}

export interface CreateBackupOptions extends SaveGfxProjOptions {
  timestamp?: string | Date | number;
}

function formatBackupTimestamp(input?: string | Date | number): {
  iso: string;
  slug: string;
} {
  const date =
    input instanceof Date
      ? input
      : input !== undefined
        ? new Date(input)
        : new Date();
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;
  const iso = safeDate.toISOString();
  const slug = iso.replace(/[:.]/g, '-');
  return { iso, slug };
}

export class AutoBackupStore {
  private readonly backupDir: string;
  private readonly maxBackups: number;
  private sequence = 0;

  constructor(optionsOrDir?: string | AutoBackupStoreOptions) {
    if (typeof optionsOrDir === 'string') {
      this.backupDir = path.resolve(optionsOrDir);
      this.maxBackups = 10;
    } else {
      this.backupDir = path.resolve(
        optionsOrDir?.backupDir ?? path.join(getVectorAppDataDir(), 'backups')
      );
      this.maxBackups = Math.max(1, optionsOrDir?.maxBackups ?? 10);
    }
  }

  getBackupDir(): string {
    return this.backupDir;
  }

  getDocBackupDir(docId: string): string {
    const safeId = docId.replace(/[^a-zA-Z0-9_-]/g, '_');
    return path.join(this.backupDir, safeId);
  }

  async createBackup(
    doc: DocumentState,
    options: CreateBackupOptions = {}
  ): Promise<BackupEntry> {
    const { timestamp, ...saveOpts } = options;
    const { iso, slug } = formatBackupTimestamp(timestamp);
    const docDir = this.getDocBackupDir(doc.id);
    await fs.mkdir(docDir, { recursive: true });

    const existingNames = new Set(await fs.readdir(docDir));
    let seq = this.sequence++;
    let fileName = `backup-${slug}-${String(seq).padStart(4, '0')}.gfxproj`;
    while (existingNames.has(fileName)) {
      seq = this.sequence++;
      fileName = `backup-${slug}-${String(seq).padStart(4, '0')}.gfxproj`;
    }

    const backupPath = path.join(docDir, fileName);
    await saveGfxProjFile(backupPath, doc, saveOpts);
    const info = await fs.stat(backupPath);

    // Rotate oldest backups beyond maxBackups
    const allBackups = await this.listBackups(doc.id);
    if (allBackups.length > this.maxBackups) {
      const toRemove = allBackups.slice(this.maxBackups);
      for (const oldEntry of toRemove) {
        try {
          await fs.unlink(oldEntry.backupPath);
        } catch {
          // Ignore already removed files
        }
      }
    }

    return {
      backupPath,
      fileName,
      docId: doc.id,
      createdAt: iso,
      sizeBytes: info.size,
    };
  }

  async listBackups(docId: string): Promise<BackupEntry[]> {
    const docDir = this.getDocBackupDir(docId);
    let entries: string[];
    try {
      entries = await fs.readdir(docDir);
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      if (code === 'ENOENT') {
        return [];
      }
      throw err;
    }

    const backupFiles = entries
      .filter((name) => /^backup-.*\.gfxproj$/i.test(name))
      .sort((a, b) => b.localeCompare(a));

    const results: BackupEntry[] = [];
    for (const fileName of backupFiles) {
      const backupPath = path.join(docDir, fileName);
      try {
        const info = await fs.stat(backupPath);
        results.push({
          backupPath,
          fileName,
          docId,
          createdAt: info.mtime.toISOString(),
          sizeBytes: info.size,
        });
      } catch {
        // Skip files deleted concurrently
      }
    }

    return results;
  }

  async restoreBackup(backupPath: string): Promise<LoadGfxProjResult> {
    return loadGfxProjFile(backupPath);
  }
}
