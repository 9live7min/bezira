declare module 'node:fs' {
  export interface Stats {
    isFile(): boolean;
    isDirectory(): boolean;
    size: number;
  }
  export interface FSWatcher {
    close(): void;
  }
  export function existsSync(path: string): boolean;
  export function readFileSync(path: string): Uint8Array;
  export function readFileSync(path: string, encoding: 'utf8'): string;
  export function writeFileSync(path: string, data: string | Uint8Array): void;
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void;
  export function statSync(path: string): Stats;
  export function readdirSync(path: string): string[];
  export function realpathSync(path: string): string;
  export function rmSync(
    path: string,
    options?: { recursive?: boolean; force?: boolean }
  ): void;
  export function mkdtempSync(prefix: string): string;
  export function watch(
    filename: string,
    options?: { recursive?: boolean },
    listener?: (eventType: string, filename: string | null) => void
  ): FSWatcher;
}

declare module 'node:path' {
  export function resolve(...paths: string[]): string;
  export function dirname(p: string): string;
  export function join(...paths: string[]): string;
  export function normalize(p: string): string;
  export function isAbsolute(p: string): boolean;
}

declare module 'node:crypto' {
  export function createHash(algorithm: string): {
    update(data: Uint8Array | string): { digest(encoding: 'hex'): string };
  };
}

declare module 'node:url' {
  export function pathToFileURL(path: string): { href: string };
  export function fileURLToPath(url: string): string;
}

declare module 'node:os' {
  export function tmpdir(): string;
}

declare module 'node:zlib' {
  export function gzipSync(
    buf: Uint8Array | string,
    options?: { level?: number }
  ): Uint8Array;
  export function gunzipSync(buf: Uint8Array): Uint8Array;
}

interface ImportMeta {
  url: string;
}

declare const Buffer: {
  from(data: string, encoding?: 'utf8' | 'base64'): Uint8Array & {
    toString(encoding?: 'utf8' | 'base64'): string;
  };
  from(data: Uint8Array): Uint8Array & {
    toString(encoding?: 'utf8' | 'base64'): string;
  };
};

declare const console: {
  log(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
};

declare function setTimeout(
  callback: (...args: unknown[]) => void,
  ms?: number
): number;

declare function clearTimeout(id: number): void;

declare const process: {
  argv: string[];
  exitCode?: number | string;
  once(event: string, listener: () => void): void;
  env: Record<string, string | undefined>;
};
