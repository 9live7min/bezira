declare module 'node:fs/promises' {
  export interface FileHandle {
    writeFile(data: string | Uint8Array, encoding?: string): Promise<void>;
    sync(): Promise<void>;
    close(): Promise<void>;
  }
  export function mkdir(
    path: string,
    options?: { recursive?: boolean }
  ): Promise<string | undefined>;
  export function open(path: string, flags: string): Promise<FileHandle>;
  export function rename(oldPath: string, newPath: string): Promise<void>;
  export function unlink(path: string): Promise<void>;
  export function readFile(path: string): Promise<Uint8Array & { buffer: ArrayBuffer; byteOffset: number; byteLength: number }>;
  export function readFile(path: string, encoding: 'utf8'): Promise<string>;
  export function mkdtemp(prefix: string): Promise<string>;
  export function rm(
    path: string,
    options?: { recursive?: boolean; force?: boolean }
  ): Promise<void>;
  export function readdir(path: string): Promise<string[]>;
  export function writeFile(
    path: string,
    data: string | Uint8Array,
    encoding?: string
  ): Promise<void>;
  export function stat(path: string): Promise<{
    size: number;
    mtimeMs: number;
    mtime: Date;
  }>;
}

declare module 'node:os' {
  export function homedir(): string;
  export function tmpdir(): string;
}

declare module 'node:path' {
  export function resolve(...paths: string[]): string;
  export function dirname(p: string): string;
  export function join(...paths: string[]): string;
}

declare module 'node:crypto' {
  export function createHash(algorithm: string): {
    update(data: Uint8Array | string): { digest(encoding: 'hex'): string };
  };
}

declare module 'node:url' {
  export function fileURLToPath(url: string): string;
}

interface ImportMeta {
  url: string;
  dirname?: string;
}

declare const process: {
  readonly pid: number;
  readonly platform: string;
  readonly env: Record<string, string | undefined>;
};
