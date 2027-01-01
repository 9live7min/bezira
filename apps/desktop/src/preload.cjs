'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const vectorElectronApi = {
  openProjectFile: async () => {
    const res = await ipcRenderer.invoke('vector:open-project');
    if (!res) return null;
    return {
      fileName: String(res.fileName),
      ...(typeof res.filePath === 'string' ? { filePath: res.filePath } : {}),
      bytes: res.bytes instanceof Uint8Array ? res.bytes : new Uint8Array(res.bytes),
    };
  },

  openProjectByPath: async (filePath) => {
    const res = await ipcRenderer.invoke('vector:open-project-by-path', filePath);
    if (!res) return null;
    return {
      fileName: String(res.fileName),
      ...(typeof res.filePath === 'string' ? { filePath: res.filePath } : {}),
      bytes: res.bytes instanceof Uint8Array ? res.bytes : new Uint8Array(res.bytes),
    };
  },

  saveProjectFile: (fileName, bytes) => {
    const payload = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    return ipcRenderer.invoke('vector:save-project', fileName, payload);
  },

  saveProjectFileToPath: (fileName, bytes, existingPath) => {
    const payload = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    return ipcRenderer.invoke('vector:save-project-to-path', fileName, payload, existingPath);
  },

  importSvgFile: () => ipcRenderer.invoke('vector:import-svg'),

  importImageFile: async () => {
    const res = await ipcRenderer.invoke('vector:import-image');
    if (!res) return null;
    return {
      fileName: String(res.fileName),
      ...(typeof res.filePath === 'string' ? { filePath: res.filePath } : {}),
      ...(typeof res.mimeType === 'string' ? { mimeType: res.mimeType } : {}),
      bytes: res.bytes instanceof Uint8Array ? res.bytes : new Uint8Array(res.bytes),
    };
  },

  importPdfFile: async () => {
    const res = await ipcRenderer.invoke('vector:import-pdf');
    if (!res) return null;
    return {
      fileName: String(res.fileName),
      ...(typeof res.filePath === 'string' ? { filePath: res.filePath } : {}),
      bytes: res.bytes instanceof Uint8Array ? res.bytes : new Uint8Array(res.bytes),
    };
  },

  importJsonFile: () => ipcRenderer.invoke('vector:import-json'),

  exportFile: (fileName, data, mimeType) => {
    const payload =
      typeof data === 'string'
        ? data
        : data instanceof Uint8Array
          ? data
          : new Uint8Array(data);
    return ipcRenderer.invoke('vector:export-file', fileName, payload, mimeType);
  },

  exportFormattedFile: (request) => ipcRenderer.invoke('vector:export-format', request),

  listSystemFonts: () => ipcRenderer.invoke('vector:list-fonts'),

  getDaemonConnection: () => ipcRenderer.invoke('vector:get-daemon'),

  // P4: Recent Docs & WAL Crash Recovery
  getRecentDocs: () => ipcRenderer.invoke('vector:recent-docs:list'),
  clearRecentDocs: () => ipcRenderer.invoke('vector:recent-docs:clear'),
  walAppendTx: (docId, tx) => ipcRenderer.invoke('vector:recovery:wal-append', docId, tx),
  walClear: (docId) => ipcRenderer.invoke('vector:recovery:wal-clear', docId),
  createAutoBackup: (doc, assetsBase64) =>
    ipcRenderer.invoke('vector:recovery:backup-create', doc, assetsBase64),
  checkRecovery: () => ipcRenderer.invoke('vector:recovery:check'),
  restoreRecovery: (docId) => ipcRenderer.invoke('vector:recovery:restore', docId),
  discardRecovery: (docId) => ipcRenderer.invoke('vector:recovery:discard', docId),

  // P3: MCP Client Host IPC
  mcpClientListPresets: () => ipcRenderer.invoke('vector:mcp-client:list-presets'),
  mcpClientGetState: () => ipcRenderer.invoke('vector:mcp-client:get-state'),
  mcpClientUpsertServer: (config) =>
    ipcRenderer.invoke('vector:mcp-client:upsert-server', config),
  mcpClientRemoveServer: (serverId) =>
    ipcRenderer.invoke('vector:mcp-client:remove-server', serverId),
  mcpClientConnect: (serverId) =>
    ipcRenderer.invoke('vector:mcp-client:connect', serverId),
  mcpClientDisconnect: (serverId) =>
    ipcRenderer.invoke('vector:mcp-client:disconnect', serverId),
  mcpClientCallTool: (serverId, toolName, args) =>
    ipcRenderer.invoke('vector:mcp-client:call-tool', serverId, toolName, args),
  mcpClientDetectClients: (overrides) =>
    ipcRenderer.invoke('vector:mcp-client:detect-clients', overrides),
  mcpClientPreviewRegistration: (clientId, entry, overrides) =>
    ipcRenderer.invoke('vector:mcp-client:preview-reg', clientId, entry, overrides),
  mcpClientApplyRegistration: (clientId, entry, confirmedOrOptions) =>
    ipcRenderer.invoke('vector:mcp-client:apply-reg', clientId, entry, confirmedOrOptions),
  mcpClientRevertRegistration: (clientIdOrBackupPath, targetPath) =>
    ipcRenderer.invoke('vector:mcp-client:revert-reg', clientIdOrBackupPath, targetPath),

  // P3: Plugin Sandbox Host IPC
  pluginsList: () => ipcRenderer.invoke('vector:plugins:list'),
  pluginsRun: (pluginId, command, payload) =>
    ipcRenderer.invoke('vector:plugins:run', pluginId, command, payload),
  pluginsSetEnabled: (pluginId, enabled) =>
    ipcRenderer.invoke('vector:plugins:set-enabled', pluginId, enabled),
  pluginsUninstall: (pluginId) =>
    ipcRenderer.invoke('vector:plugins:uninstall', pluginId),
  pluginsInstallFromDir: (dirPath) =>
    ipcRenderer.invoke('vector:plugins:install-dir', dirPath),

  // P5: Frameless Window Controls & Multi-Engine AI Synergy Host IPC
  windowControl: (action) => ipcRenderer.invoke('vector:window:control', action),
  setTitleBarTheme: (theme) =>
    ipcRenderer.invoke('vector:window:set-titlebar-theme', theme),
  onWindowMaximizedChanged: (listener) => {
    if (typeof listener !== 'function') return () => {};
    const wrapped = (_event, maximized) => listener(Boolean(maximized));
    ipcRenderer.on('vector:window:maximized-changed', wrapped);
    return () => {
      ipcRenderer.removeListener('vector:window:maximized-changed', wrapped);
    };
  },

  aiGetConfig: () => ipcRenderer.invoke('vector:ai:get-config'),
  aiSaveConfig: (patch) => ipcRenderer.invoke('vector:ai:save-config', patch),
  aiDetectClis: () => ipcRenderer.invoke('vector:ai:detect-clis'),
  aiTestConnection: (configOverride) =>
    ipcRenderer.invoke('vector:ai:test-connection', configOverride),
  aiRunPrompt: (request) => ipcRenderer.invoke('vector:ai:run-prompt', request),
  aiAbortRun: (runId) => ipcRenderer.invoke('vector:ai:abort-run', runId),
  onAiEvent: (listener) => {
    if (typeof listener !== 'function') return () => {};
    const wrapped = (_event, payload) => listener(payload);
    ipcRenderer.on('vector:ai:event', wrapped);
    return () => {
      ipcRenderer.removeListener('vector:ai:event', wrapped);
    };
  },

  // T5: Native Clipboard IPC
  clipboardWriteImage: (bytes) => {
    if (
      bytes === null ||
      bytes === undefined ||
      (!(bytes instanceof Uint8Array) && !ArrayBuffer.isView(bytes) && !(bytes instanceof ArrayBuffer) && !Array.isArray(bytes))
    ) {
      return Promise.resolve(false);
    }
    const payload =
      bytes instanceof Uint8Array
        ? bytes
        : ArrayBuffer.isView(bytes)
          ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
          : new Uint8Array(bytes);
    if (payload.byteLength === 0) {
      return Promise.resolve(false);
    }
    return ipcRenderer.invoke('vector:clipboard:write-image', payload);
  },
  clipboardWriteText: (text) => {
    if (typeof text !== 'string') {
      return Promise.resolve(false);
    }
    return ipcRenderer.invoke('vector:clipboard:write-text', text);
  },
};

contextBridge.exposeInMainWorld('vectorElectron', vectorElectronApi);
