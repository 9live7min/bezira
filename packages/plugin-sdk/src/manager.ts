import * as fs from 'node:fs';
import * as path from 'node:path';
import type { DocumentStore, NodeId } from '@vector/core-doc';
import {
  assertCompatibleManifest,
  resolveUiEntryPath,
  type PluginManifest,
} from './manifest.js';
import { PluginSandboxHost } from './runtime.js';
import {
  PluginRuntimeError,
  type PluginErrorLogEntry,
  type PluginExecutionResult,
  type PluginExportHandler,
  type PluginRecord,
  type PluginUiMessage,
} from './sdk-types.js';
import {
  createIframeUiBridge,
  type IframeTargetLike,
  type PluginUiBridge,
} from './ui-bridge.js';

const MAX_ERROR_LOG_ENTRIES = 100;

export interface PluginManagerOptions {
  store?: DocumentStore;
  getStore?: () => DocumentStore;
  initialSelection?: NodeId[];
  getSelection?: () => NodeId[];
  setSelection?: (ids: NodeId[]) => void;
  onExport?: PluginExportHandler;
  defaultTimeoutMs?: number;
  defaultMemoryLimitBytes?: number;
  defaultMaxStackSizeBytes?: number;
  defaultMaxOps?: number;
}

export interface InstallPluginOptions {
  pluginDir?: string;
  uiHtml?: string;
  enabled?: boolean;
}

export interface ReloadPluginUpdate {
  manifest?: unknown;
  code?: string;
  uiHtml?: string;
}

export interface ManagedPlugin {
  manifest: PluginManifest;
  code: string;
  uiHtml?: string;
  pluginDir?: string;
  enabled: boolean;
  installedAt: string;
  lastRunAt?: string;
  storage: Map<string, unknown>;
  errorLog: PluginErrorLogEntry[];
  sandbox: PluginSandboxHost;
  uiBridge?: PluginUiBridge;
}

export class PluginManager {
  private readonly store?: DocumentStore;
  private readonly getStore?: () => DocumentStore;
  private selection: NodeId[];
  private readonly externalGetSelection?: () => NodeId[];
  private readonly externalSetSelection?: (ids: NodeId[]) => void;
  private readonly onExport?: PluginExportHandler;
  private readonly defaultTimeoutMs?: number;
  private readonly defaultMemoryLimitBytes?: number;
  private readonly defaultMaxStackSizeBytes?: number;
  private readonly defaultMaxOps?: number;

  private readonly plugins = new Map<string, ManagedPlugin>();
  private readonly reloadListeners = new Set<
    (pluginId: string, manifest: PluginManifest) => void
  >();

  constructor(options: PluginManagerOptions) {
    if (!options.store && !options.getStore) throw new Error("PluginManager requires store or getStore.");
    this.store = options.store;
    this.getStore = options.getStore;
    this.selection = options.initialSelection ? [...options.initialSelection] : [];
    this.externalGetSelection = options.getSelection;
    this.externalSetSelection = options.setSelection;
    this.onExport = options.onExport;
    this.defaultTimeoutMs = options.defaultTimeoutMs;
    this.defaultMemoryLimitBytes = options.defaultMemoryLimitBytes;
    this.defaultMaxStackSizeBytes = options.defaultMaxStackSizeBytes;
    this.defaultMaxOps = options.defaultMaxOps;
  }

  private resolveStore(): DocumentStore {
    return this.getStore?.() ?? this.store!;
  }

  getSelection(): NodeId[] {
    return this.externalGetSelection
      ? [...this.externalGetSelection()]
      : [...this.selection];
  }

  setSelection(ids: NodeId[]): void {
    this.selection = [...ids];
    this.externalSetSelection?.([...ids]);
  }

  private createSandboxHost(
    manifest: PluginManifest,
    storage: Map<string, unknown>,
    getUiBridge: () => PluginUiBridge | undefined,
    timeoutMs = this.defaultTimeoutMs
  ): PluginSandboxHost {
    return new PluginSandboxHost({
      manifest,
      store: this.resolveStore(),
      storage,
      getStore: () => this.resolveStore(),
      getSelection: () => this.getSelection(),
      setSelection: (ids) => this.setSelection(ids),
      onExport: this.onExport,
      onUiPostMessage: (msg) => {
        const bridge = getUiBridge();
        if (bridge) {
          bridge.postToIframe(msg.type, msg.payload, msg.requestId);
        }
      },
      timeoutMs,
      memoryLimitBytes: this.defaultMemoryLimitBytes,
      maxStackSizeBytes: this.defaultMaxStackSizeBytes,
      maxOps: this.defaultMaxOps,
    });
  }

  installFromManifest(
    manifestInput: unknown,
    code: string,
    options: InstallPluginOptions = {}
  ): PluginRecord {
    const manifest = assertCompatibleManifest(manifestInput);
    if (typeof code !== 'string' || !code.trim()) {
      throw new PluginRuntimeError(
        'VALIDATION_ERROR',
        `Plugin "${manifest.id}" entry code must be a non-empty string.`
      );
    }

    const existing = this.plugins.get(manifest.id);
    if (existing?.uiBridge) {
      existing.uiBridge.dispose();
    }

    const storage = existing?.storage ?? new Map<string, unknown>();
    const errorLog = existing?.errorLog ?? [];
    const pluginId = manifest.id;

    const managed: ManagedPlugin = {
      manifest,
      code,
      ...(options.uiHtml !== undefined ? { uiHtml: options.uiHtml } : {}),
      ...(options.pluginDir !== undefined ? { pluginDir: options.pluginDir } : {}),
      enabled: options.enabled ?? true,
      installedAt: new Date().toISOString(),
      storage,
      errorLog,
      sandbox: undefined as unknown as PluginSandboxHost,
    };

    managed.sandbox = this.createSandboxHost(
      manifest,
      storage,
      () => this.plugins.get(pluginId)?.uiBridge
    );

    this.plugins.set(pluginId, managed);
    return this.toRecord(managed);
  }

  installFromDirectory(
    pluginDir: string,
    options: Omit<InstallPluginOptions, 'pluginDir' | 'uiHtml'> = {}
  ): PluginRecord {
    const resolvedDir = path.resolve(pluginDir);
    const manifestPath = path.join(resolvedDir, 'vector-plugin.json');
    if (!fs.existsSync(manifestPath)) {
      throw new PluginRuntimeError(
        'VALIDATION_ERROR',
        `Manifest file not found: ${manifestPath}`
      );
    }
    const rawManifest: unknown = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const manifest = assertCompatibleManifest(rawManifest);

    const entryPath = path.resolve(resolvedDir, manifest.entry);
    if (!fs.existsSync(entryPath)) {
      throw new PluginRuntimeError(
        'VALIDATION_ERROR',
        `Plugin "${manifest.id}" entry file not found: ${entryPath}`
      );
    }
    const code = fs.readFileSync(entryPath, 'utf8');

    const uiRel = resolveUiEntryPath(manifest.ui);
    let uiHtml: string | undefined;
    if (uiRel) {
      const uiPath = path.resolve(resolvedDir, uiRel);
      if (!fs.existsSync(uiPath)) {
        throw new PluginRuntimeError(
          'VALIDATION_ERROR',
          `Plugin "${manifest.id}" UI entry file not found: ${uiPath}`
        );
      }
      uiHtml = fs.readFileSync(uiPath, 'utf8');
    }

    return this.installFromManifest(manifest, code, {
      ...options,
      pluginDir: resolvedDir,
      uiHtml,
    });
  }

  uninstall(pluginId: string): boolean {
    const managed = this.plugins.get(pluginId);
    if (!managed) return false;
    managed.uiBridge?.dispose();
    managed.storage.clear();
    managed.errorLog.length = 0;
    this.plugins.delete(pluginId);
    return true;
  }

  enable(pluginId: string): PluginRecord {
    const managed = this.requirePlugin(pluginId);
    managed.enabled = true;
    return this.toRecord(managed);
  }

  disable(pluginId: string): PluginRecord {
    const managed = this.requirePlugin(pluginId);
    managed.enabled = false;
    return this.toRecord(managed);
  }

  getPlugin(pluginId: string): PluginRecord | undefined {
    const managed = this.plugins.get(pluginId);
    return managed ? this.toRecord(managed) : undefined;
  }

  getPluginCode(pluginId: string): string | undefined {
    return this.plugins.get(pluginId)?.code;
  }

  getPluginUiHtml(pluginId: string): string | undefined {
    return this.plugins.get(pluginId)?.uiHtml;
  }

  listPlugins(): PluginRecord[] {
    return Array.from(this.plugins.values()).map((p) => this.toRecord(p));
  }

  getPluginErrors(pluginId: string): readonly PluginErrorLogEntry[] {
    return this.requirePlugin(pluginId).errorLog;
  }

  clearPluginErrors(pluginId: string): void {
    this.requirePlugin(pluginId).errorLog.length = 0;
  }

  getSandboxStats(pluginId: string): { activeRuntimes: number; totalDisposed: number } {
    return this.requirePlugin(pluginId).sandbox.getStats();
  }

  onReload(
    listener: (pluginId: string, manifest: PluginManifest) => void
  ): () => void {
    this.reloadListeners.add(listener);
    return () => {
      this.reloadListeners.delete(listener);
    };
  }

  reloadPlugin(pluginId: string, updated?: ReloadPluginUpdate): PluginRecord {
    const managed = this.requirePlugin(pluginId);
    let nextManifest = managed.manifest;
    let nextCode = managed.code;
    let nextUiHtml = managed.uiHtml;

    if (updated) {
      if (updated.manifest !== undefined) {
        nextManifest = assertCompatibleManifest(updated.manifest);
        if (nextManifest.id !== pluginId) {
          throw new PluginRuntimeError(
            'VALIDATION_ERROR',
            `Hot reload manifest id "${nextManifest.id}" does not match installed plugin "${pluginId}".`
          );
        }
      }
      if (updated.code !== undefined) {
        nextCode = updated.code;
      }
      if (updated.uiHtml !== undefined) {
        nextUiHtml = updated.uiHtml;
      }
    } else if (managed.pluginDir) {
      const manifestPath = path.join(managed.pluginDir, 'vector-plugin.json');
      const rawManifest: unknown = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      nextManifest = assertCompatibleManifest(rawManifest);
      const entryPath = path.resolve(managed.pluginDir, nextManifest.entry);
      nextCode = fs.readFileSync(entryPath, 'utf8');
      const uiRel = resolveUiEntryPath(nextManifest.ui);
      nextUiHtml = uiRel
        ? fs.readFileSync(path.resolve(managed.pluginDir, uiRel), 'utf8')
        : undefined;
    }

    managed.manifest = nextManifest;
    managed.code = nextCode;
    managed.uiHtml = nextUiHtml;
    managed.sandbox = this.createSandboxHost(
      nextManifest,
      managed.storage,
      () => managed.uiBridge
    );

    for (const listener of this.reloadListeners) {
      listener(pluginId, nextManifest);
    }

    return this.toRecord(managed);
  }

  createUiBridge(pluginId: string, target?: IframeTargetLike): PluginUiBridge {
    const managed = this.requirePlugin(pluginId);
    if (!managed.manifest.permissions.includes('ui:panel')) {
      throw new PluginRuntimeError(
        'PERMISSION_DENIED',
        `Plugin "${pluginId}" does not declare "ui:panel" permission.`
      );
    }
    managed.uiBridge?.dispose();
    const bridge = createIframeUiBridge({
      manifest: managed.manifest,
      target,
      onPluginMessage: async (msg) => {
        await this.deliverUiMessage(pluginId, msg);
      },
    });
    managed.uiBridge = bridge;
    return bridge;
  }

  async deliverUiMessage(
    pluginId: string,
    message: PluginUiMessage
  ): Promise<PluginExecutionResult> {
    const managed = this.plugins.get(pluginId);
    if (!managed) {
      return {
        ok: false,
        pluginId,
        rolledBack: true,
        durationMs: 0,
        logs: [],
        error: {
          code: 'PLUGIN_NOT_FOUND',
          message: `Plugin "${pluginId}" is not installed.`,
        },
      };
    }
    if (!managed.enabled) {
      return {
        ok: false,
        pluginId,
        rolledBack: true,
        durationMs: 0,
        logs: [],
        error: {
          code: 'PLUGIN_DISABLED',
          message: `Plugin "${pluginId}" is currently disabled.`,
        },
      };
    }
    if (!managed.manifest.permissions.includes('ui:panel')) {
      return {
        ok: false,
        pluginId,
        rolledBack: true,
        durationMs: 0,
        logs: [],
        error: {
          code: 'PERMISSION_DENIED',
          message: `Plugin "${pluginId}" lacks "ui:panel" permission.`,
        },
      };
    }

    const result = await managed.sandbox.execute(managed.code, {
      uiMessage: message,
      label: `Plugin ${managed.manifest.name}: UI message (${message.type})`,
    });
    managed.lastRunAt = new Date().toISOString();
    if (!result.ok) {
      this.pushErrorLog(managed, `ui:${message.type}`, result);
    }
    return result;
  }

  async runPluginCommand(
    pluginId: string,
    command = 'default',
    payload: unknown = {},
    options: { timeoutMs?: number; throwOnError?: boolean } = {}
  ): Promise<PluginExecutionResult> {
    const managed = this.plugins.get(pluginId);
    if (!managed) {
      const res: PluginExecutionResult = {
        ok: false,
        pluginId,
        rolledBack: true,
        durationMs: 0,
        logs: [],
        error: {
          code: 'PLUGIN_NOT_FOUND',
          message: `Plugin "${pluginId}" is not installed.`,
        },
      };
      if (options.throwOnError) {
        throw new PluginRuntimeError(res.error.code, res.error.message);
      }
      return res;
    }

    if (!managed.enabled) {
      const res: PluginExecutionResult = {
        ok: false,
        pluginId,
        rolledBack: true,
        durationMs: 0,
        logs: [],
        error: {
          code: 'PLUGIN_DISABLED',
          message: `Plugin "${pluginId}" is disabled.`,
        },
      };
      if (options.throwOnError) {
        throw new PluginRuntimeError(res.error.code, res.error.message);
      }
      return res;
    }

    const runner =
      options.timeoutMs !== undefined
        ? this.createSandboxHost(managed.manifest, managed.storage, () => managed.uiBridge, options.timeoutMs)
        : managed.sandbox;

    let result: PluginExecutionResult;
    try {
      result = await runner.execute(managed.code, {
        command,
        payload,
      });
    } catch (err) {
      // Crash isolation: unexpected host failure never brings down PluginManager
      result = {
        ok: false,
        pluginId,
        rolledBack: true,
        durationMs: 0,
        logs: [],
        error: {
          code: 'SANDBOX_RUNTIME_ERROR',
          message: err instanceof Error ? err.message : String(err),
        },
      };
    }

    managed.lastRunAt = new Date().toISOString();
    if (!result.ok) {
      this.pushErrorLog(managed, command, result);
      if (options.throwOnError) {
        throw new PluginRuntimeError(result.error.code, result.error.message);
      }
    }
    return result;
  }

  private pushErrorLog(
    managed: ManagedPlugin,
    command: string,
    result: Extract<PluginExecutionResult, { ok: false }>
  ): void {
    managed.errorLog.push({
      timestamp: new Date().toISOString(),
      command,
      code: result.error.code,
      message: result.error.message,
      ...(result.error.line !== undefined ? { line: result.error.line } : {}),
      ...(result.error.column !== undefined ? { column: result.error.column } : {}),
    });
    if (managed.errorLog.length > MAX_ERROR_LOG_ENTRIES) {
      managed.errorLog.shift();
    }
  }

  private requirePlugin(pluginId: string): ManagedPlugin {
    const managed = this.plugins.get(pluginId);
    if (!managed) {
      throw new PluginRuntimeError(
        'PLUGIN_NOT_FOUND',
        `Plugin "${pluginId}" is not installed.`
      );
    }
    return managed;
  }

  private toRecord(managed: ManagedPlugin): PluginRecord {
    return {
      manifest: managed.manifest,
      enabled: managed.enabled,
      ...(managed.pluginDir ? { pluginDir: managed.pluginDir } : {}),
      hasUi: managed.uiHtml !== undefined || managed.manifest.ui !== undefined,
      ...(managed.uiHtml !== undefined ? { uiHtml: managed.uiHtml } : {}),
      permissions: managed.manifest.permissions,
      installedAt: managed.installedAt,
      ...(managed.lastRunAt ? { lastRunAt: managed.lastRunAt } : {}),
      errorCount: managed.errorLog.length,
    };
  }
}
