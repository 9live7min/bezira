import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CheckCircle2,
  Copy,
  Play,
  Plug,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type {
  ClientDetectionResult,
  ClientRegistrationEntry,
  ClientRegistrationPreview,
  ExternalMcpClientId,
  McpCallToolResult,
  McpClientStateSnapshot,
  McpPresetProfile,
  McpServerConfig,
} from '../../platform/PlatformBridge.js';
import { useEditorStore } from '../../store/editor-store.js';

type McpTab = 'local' | 'client' | 'autoconfig';

export const McpManagerModal: React.FC = () => {
  const { t } = useTranslation();
  const show = useEditorStore((s) => s.showMcpManagerModal);
  const setShow = useEditorStore((s) => s.setShowMcpManagerModal);
  const daemonStatus = useEditorStore((s) => s.daemonStatus);
  const daemonInfo = useEditorStore((s) => s.daemonInfo);
  const connectDaemon = useEditorStore((s) => s.connectDaemon);
  const bridge = useEditorStore((s) => s.platformBridge);

  const [activeTab, setActiveTab] = useState<McpTab>('local');
  const [presets, setPresets] = useState<McpPresetProfile[]>([]);
  const [clientState, setClientState] = useState<McpClientStateSnapshot | null>(
    null
  );
  const [selectedServerId, setSelectedServerId] = useState<string | null>(null);
  const [selectedToolName, setSelectedToolName] = useState<string>('');
  const [toolArgsText, setToolArgsText] = useState<string>('{}');
  const [toolCallResult, setToolCallResult] =
    useState<McpCallToolResult | null>(null);
  const [customName, setCustomName] = useState('');
  const [customTransport, setCustomTransport] = useState<
    'streamable_http' | 'stdio'
  >('streamable_http');
  const [customUrlOrCmd, setCustomUrlOrCmd] = useState(
    'http://127.0.0.1:43110/mcp'
  );

  // Auto-Config state
  const [detectedClients, setDetectedClients] = useState<
    ClientDetectionResult[]
  >([]);
  const [selectedClientId, setSelectedClientId] =
    useState<ExternalMcpClientId>('google-antigravity');
  const [regTransport, setRegTransport] = useState<'stdio' | 'streamable_http'>(
    'stdio'
  );
  const [preview, setPreview] = useState<ClientRegistrationPreview | null>(
    null
  );
  const [confirmedWrite, setConfirmedWrite] = useState(false);
  const [autoConfigStatus, setAutoConfigStatus] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [compactProfile, setCompactProfile] = useState(false);

  const refreshClientState = async () => {
    const [p, s, c] = await Promise.all([
      bridge.mcpClientListPresets(),
      bridge.mcpClientGetState(),
      bridge.mcpClientDetectClients(),
    ]);
    setPresets(p);
    setClientState(s);
    setDetectedClients(c);
    if (!selectedServerId && s.servers.length > 0) {
      setSelectedServerId(s.servers[0]!.id);
    }
  };

  useEffect(() => {
    if (show) {
      void refreshClientState();
    }
  }, [show]);

  useEffect(() => {
    if (!show) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setShow(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [show, setShow]);

  if (!show) return null;

  const resolvedStdioScript =
    daemonInfo?.stdioScriptPath ?? 'packages/mcp-server/dist/cli-stdio.js';

  const copySnippet = (id: string, text: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(text);
    }
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1400);
  };

  const stdioSnippet = JSON.stringify(
    {
      mcpServers: {
        vector: {
          command: 'node',
          args: compactProfile
            ? [resolvedStdioScript, '--profile', 'compact']
            : [resolvedStdioScript],
          ...(compactProfile
            ? { env: { VECTOR_MCP_PROFILE: 'compact' } }
            : {}),
        },
      },
    },
    null,
    2
  );

  const baseHttpUrl = daemonInfo?.httpUrl ?? 'http://127.0.0.1:43110/mcp';
  const httpSnippet = JSON.stringify(
    {
      mcpServers: {
        vector: {
          url: compactProfile ? `${baseHttpUrl}?profile=compact` : baseHttpUrl,
        },
      },
    },
    null,
    2
  );

  const codexTomlSnippet = `[mcp_servers.vector]\ncommand = "node"\nargs = [${JSON.stringify(resolvedStdioScript)}${compactProfile ? ', "--profile", "compact"' : ''}]\nenabled = true`;

  const selectedTools = selectedServerId
    ? clientState?.toolsByServer[selectedServerId] ?? []
    : [];
  const selectedResources = selectedServerId
    ? clientState?.resourcesByServer[selectedServerId] ?? []
    : [];

  const handleQuickAddPreset = async (preset: McpPresetProfile) => {
    const cfg: McpServerConfig = {
      id: `${preset.presetId}-${Date.now().toString(36).slice(-3)}`,
      ...preset.defaultConfig,
      enabled: true,
    };
    await bridge.mcpClientUpsertServer(cfg);
    setSelectedServerId(cfg.id);
    await refreshClientState();
  };

  const handleAddCustomServer = async () => {
    if (!customName.trim() || !customUrlOrCmd.trim()) return;
    const id = `custom_${Date.now().toString(36)}`;
    const cfg: McpServerConfig =
      customTransport === 'streamable_http'
        ? {
            id,
            name: customName.trim(),
            transport: 'streamable_http',
            url: customUrlOrCmd.trim(),
            enabled: true,
          }
        : {
            id,
            name: customName.trim(),
            transport: 'stdio',
            command: customUrlOrCmd.trim(),
            args: [],
            enabled: true,
          };
    await bridge.mcpClientUpsertServer(cfg);
    setCustomName('');
    setSelectedServerId(id);
    await refreshClientState();
  };

  const handleRunTool = async () => {
    if (!selectedServerId || !selectedToolName) return;
    let parsedArgs: Record<string, unknown> = {};
    try {
      parsedArgs = JSON.parse(toolArgsText || '{}') as Record<string, unknown>;
    } catch {
      setToolCallResult({
        isError: true,
        content: [{ type: 'text', text: t('mcp.invalidJsonArgs') }],
      });
      return;
    }
    const res = await bridge.mcpClientCallTool(
      selectedServerId,
      selectedToolName,
      parsedArgs
    );
    setToolCallResult(res);
    await refreshClientState();
  };

  const buildRegistrationEntry = (): ClientRegistrationEntry =>
    regTransport === 'streamable_http'
      ? {
          serverKey: 'vector',
          transport: 'streamable_http',
          url: compactProfile ? `${baseHttpUrl}?profile=compact` : baseHttpUrl,
          enabled: true,
        }
      : {
          serverKey: 'vector',
          transport: 'stdio',
          command: 'node',
          args: compactProfile
            ? [resolvedStdioScript, '--profile', 'compact']
            : [resolvedStdioScript],
          ...(compactProfile
            ? { env: { VECTOR_MCP_PROFILE: 'compact' } }
            : {}),
          enabled: true,
        };

  const handlePreviewDiff = async () => {
    setConfirmedWrite(false);
    setAutoConfigStatus(null);
    const res = await bridge.mcpClientPreviewRegistration(
      selectedClientId,
      buildRegistrationEntry()
    );
    setPreview(res);
  };

  const handleApplyRegistration = async () => {
    if (!confirmedWrite) return;
    const res = await bridge.mcpClientApplyRegistration(
      selectedClientId,
      buildRegistrationEntry(),
      confirmedWrite
    );
    setAutoConfigStatus(
      res.applied
        ? t('mcp.applySuccess', { path: res.targetPath })
        : res.error ?? t('mcp.desktopRequired')
    );
    await refreshClientState();
  };

  const handleRevertRegistration = async () => {
    const res = await bridge.mcpClientRevertRegistration(selectedClientId);
    setAutoConfigStatus(
      res.reverted
        ? t('mcp.revertSuccess', { path: res.targetPath })
        : res.error ?? t('mcp.desktopRequired')
    );
    await refreshClientState();
  };

  return (
    <div
      className="vec-modal-backdrop"
      style={{ paddingTop: '6vh' }}
      onClick={() => setShow(false)}
      data-testid="mcp-manager-modal"
    >
      <div
        className="vec-explore-modal"
        style={{ width: 'min(980px, calc(100vw - 40px))' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="vec-panel-header" style={{ height: 36, padding: '0 12px' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
            <Plug size={14} color="var(--accent)" />
            {t('mcp.title')}
            <span className="vec-badge">
              {bridge.kind === 'electron' ? t('mcp.modeDesktop') : t('mcp.modeWeb')}
            </span>
          </span>
          <button
            type="button"
            className="vec-btn vec-btn-icon vec-btn-sm"
            aria-label={t('actions.close')}
            title={t('actions.close')}
            onClick={() => setShow(false)}
          >
            <X size={14} />
          </button>
        </div>

        <div className="vec-tab-bar-2">
          <button
            type="button"
            className={activeTab === 'local' ? 'is-active' : ''}
            onClick={() => setActiveTab('local')}
            data-testid="mcp-tab-local"
          >
            {t('mcp.tabLocalServer')}
          </button>
          <button
            type="button"
            className={activeTab === 'client' ? 'is-active' : ''}
            onClick={() => setActiveTab('client')}
            data-testid="mcp-tab-client"
          >
            {t('mcp.tabClientManager')}
          </button>
          <button
            type="button"
            className={activeTab === 'autoconfig' ? 'is-active' : ''}
            onClick={() => setActiveTab('autoconfig')}
            data-testid="mcp-tab-autoconfig"
          >
            {t('mcp.tabAutoConfig')}
          </button>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: 12 }}>
          {/* TAB 1: Local Vector MCP Server */}
          {activeTab === 'local' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: 10,
                  border: '1px solid var(--border-hairline)',
                  borderRadius: 'var(--radius-xs)',
                  background: 'var(--bg-panel)',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                    <span className={`vec-status-dot ${daemonStatus}`} />
                    <span>{t(`daemon.${daemonStatus}`)}</span>
                  </div>
                  <div style={{ fontSize: 10, color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}>
                    HTTP: {daemonInfo?.httpUrl ?? 'http://127.0.0.1:43110/mcp'} · WS:{' '}
                    {daemonInfo?.wsUrl ?? 'ws://127.0.0.1:43110/ws'}
                  </div>
                </div>
                <button
                  type="button"
                  className="vec-btn vec-btn-outline"
                  onClick={() => void connectDaemon()}
                >
                  <RefreshCw size={12} />
                  <span>{t('actions.reconnectDaemon')}</span>
                </button>
              </div>

              <div
                style={{
                  padding: 10,
                  border: '1px solid var(--border-hairline)',
                  borderRadius: 'var(--radius-xs)',
                }}
              >
                <div className="vec-section-title">
                  <span>{t('mcp.capabilitiesTitle')}</span>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {(
                    [
                      'useDesign',
                      'getDocState',
                      'selection',
                      'screenshot',
                      'exportBridge',
                      'proceduralGraph',
                      'undoRollback',
                    ] as const
                  ).map((capKey) => (
                    <span
                      key={capKey}
                      className="vec-badge"
                      style={{ height: 20, padding: '0 6px' }}
                    >
                      {t(`mcp.capabilities.${capKey}`)}
                    </span>
                  ))}
                </div>
              </div>

              {/* Compact Profile Section */}
              <div
                style={{
                  padding: 10,
                  border: '1px solid var(--accent-border)',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--accent-muted)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
                data-testid="mcp-compact-profile-card"
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    flexWrap: 'wrap',
                  }}
                >
                  <span style={{ fontWeight: 600, fontSize: 11.5 }}>
                    {t('mcp.compactTitle')}
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <label
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        fontSize: 11,
                        cursor: 'pointer',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={compactProfile}
                        onChange={(e) => setCompactProfile(e.target.checked)}
                        data-testid="chk-mcp-compact-profile"
                      />
                      <span>{t('mcp.compactToggleLabel')}</span>
                    </label>
                    <button
                      type="button"
                      className="vec-btn vec-btn-outline vec-btn-sm"
                      onClick={() =>
                        copySnippet(
                          'compact-cli',
                          `node ${resolvedStdioScript} --profile compact`
                        )
                      }
                    >
                      <Copy size={11} />
                      <span>
                        {copiedId === 'compact-cli'
                          ? '✓'
                          : t('mcp.compactCopyCli')}
                      </span>
                    </button>
                  </div>
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                  {t('mcp.compactDesc')}
                </div>
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 10,
                    fontSize: 10.5,
                    fontFamily: 'var(--font-mono)',
                  }}
                >
                  <span>
                    {t('mcp.compactCliLabel')}:{' '}
                    <code>--profile compact</code> /{' '}
                    <code>VECTOR_MCP_PROFILE=compact</code>
                  </span>
                  <span>
                    {t('mcp.compactHttpLabel')}:{' '}
                    <code>?profile=compact</code>
                  </span>
                </div>
              </div>

              <div className="vec-grid-3" style={{ gap: 10 }}>
                {(
                  [
                    ['stdio', t('mcp.stdioSnippet'), stdioSnippet],
                    ['http', t('mcp.httpSnippet'), httpSnippet],
                    ['toml', t('mcp.codexSnippet'), codexTomlSnippet],
                  ] as const
                ).map(([id, title, code]) => (
                  <div
                    key={id}
                    style={{
                      border: '1px solid var(--border-hairline)',
                      borderRadius: 'var(--radius-xs)',
                      padding: 8,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                      }}
                    >
                      <span style={{ fontSize: 11, fontWeight: 600 }}>{title}</span>
                      <button
                        type="button"
                        className="vec-btn vec-btn-outline vec-btn-sm"
                        onClick={() => copySnippet(id, code)}
                      >
                        <Copy size={11} />
                        <span>{copiedId === id ? '✓' : t('mcp.copy')}</span>
                      </button>
                    </div>
                    <pre
                      style={{
                        margin: 0,
                        padding: 6,
                        background: 'var(--bg-app)',
                        borderRadius: 'var(--radius-xs)',
                        fontSize: 10,
                        fontFamily: 'var(--font-mono)',
                        overflowX: 'auto',
                        whiteSpace: 'pre-wrap',
                      }}
                    >
                      {code}
                    </pre>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* TAB 2: MCP Client Manager */}
          {activeTab === 'client' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {bridge.kind === 'web' && (
                <div className="vec-warn-badge">
                  <ShieldAlert size={13} style={{ flexShrink: 0 }} />
                  <span>{t('mcp.webBrowserNotice')}</span>
                </div>
              )}

              {/* Presets Quick-Add */}
              <div>
                <div className="vec-section-title">
                  <span>{t('mcp.presetsTitle')}</span>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {presets.map((p) => (
                    <button
                      key={p.presetId}
                      type="button"
                      className="vec-btn vec-btn-outline vec-btn-sm"
                      title={p.description}
                      onClick={() => void handleQuickAddPreset(p)}
                      data-testid={`btn-preset-${p.presetId}`}
                    >
                      <Plus size={11} />
                      <span>{p.name}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Add Custom Server */}
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input
                  className="vec-input"
                  style={{ width: 150 }}
                  placeholder={t('mcp.serverName')}
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                />
                <select
                  className="vec-select"
                  style={{ width: 130 }}
                  value={customTransport}
                  onChange={(e) =>
                    setCustomTransport(
                      e.target.value as 'streamable_http' | 'stdio'
                    )
                  }
                >
                  <option value="streamable_http">Streamable HTTP</option>
                  <option value="stdio">stdio</option>
                </select>
                <input
                  className="vec-input"
                  style={{ flex: 1 }}
                  placeholder={
                    customTransport === 'streamable_http'
                      ? 'http://127.0.0.1:43110/mcp'
                      : 'node'
                  }
                  value={customUrlOrCmd}
                  onChange={(e) => setCustomUrlOrCmd(e.target.value)}
                />
                <button
                  type="button"
                  className="vec-btn vec-btn-primary vec-btn-sm"
                  onClick={() => void handleAddCustomServer()}
                >
                  <Plus size={12} />
                  <span>{t('mcp.addServer')}</span>
                </button>
              </div>

              {/* Server List + Tools/Call + Audit */}
              <div className="vec-grid-2" style={{ gap: 10, alignItems: 'start' }}>
                <div
                  style={{
                    border: '1px solid var(--border-hairline)',
                    borderRadius: 'var(--radius-xs)',
                    padding: 8,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div className="vec-section-title">
                    <span>{t('mcp.configuredServers')}</span>
                  </div>
                  {(clientState?.servers ?? []).length === 0 && (
                    <div style={{ fontSize: 10, color: 'var(--text-muted)', padding: '6px 2px' }}>
                      {t('mcp.emptyServers')}
                    </div>
                  )}
                  {(clientState?.servers ?? []).map((srv) => {
                    const h = clientState?.health[srv.id];
                    const isSel = selectedServerId === srv.id;
                    return (
                      <div
                        key={srv.id}
                        style={{
                          border: `1px solid ${isSel ? 'var(--accent)' : 'var(--border-hairline)'}`,
                          borderRadius: 'var(--radius-xs)',
                          padding: 6,
                          cursor: 'pointer',
                          background: isSel ? 'var(--accent-muted)' : 'transparent',
                        }}
                        onClick={() => setSelectedServerId(srv.id)}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 6,
                          }}
                        >
                          <div style={{ fontWeight: 600, fontSize: 11 }}>
                            {srv.name}{' '}
                            <span className="vec-badge">{srv.transport}</span>
                          </div>
                          <div style={{ display: 'flex', gap: 4 }}>
                            <button
                              type="button"
                              className="vec-btn vec-btn-outline vec-btn-sm"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (h?.status === 'connected') {
                                  void bridge
                                    .mcpClientDisconnect(srv.id)
                                    .then(() => refreshClientState());
                                } else {
                                  void bridge
                                    .mcpClientConnect(srv.id)
                                    .then(() => refreshClientState());
                                }
                              }}
                            >
                              {h?.status === 'connected'
                                ? t('mcp.disconnect')
                                : t('mcp.connect')}
                            </button>
                            <button
                              type="button"
                              className="vec-btn vec-btn-icon vec-btn-sm"
                              title={t('actions.delete')}
                              onClick={(e) => {
                                e.stopPropagation();
                                void bridge
                                  .mcpClientRemoveServer(srv.id)
                                  .then(() => refreshClientState());
                              }}
                            >
                              <Trash2 size={11} />
                            </button>
                          </div>
                        </div>
                        <div
                          style={{
                            fontSize: 10,
                            color: 'var(--text-muted)',
                            marginTop: 3,
                            fontFamily: 'var(--font-mono)',
                          }}
                        >
                          {srv.url ?? `${srv.command ?? ''} ${(srv.args ?? []).join(' ')}`}
                        </div>
                        {h && (
                          <div
                            style={{
                              fontSize: 10,
                              marginTop: 3,
                              color:
                                h.status === 'connected'
                                  ? 'var(--status-ok)'
                                  : h.status === 'error'
                                    ? 'var(--status-err, #ef4444)'
                                    : 'var(--text-secondary)',
                            }}
                          >
                            {t(`mcp.status.${h.status}`, { defaultValue: h.status })}
                            {h.lastError ? ` — ${h.lastError}` : ''}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Tools, Resources, Runner & Audit */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div
                    style={{
                      border: '1px solid var(--border-hairline)',
                      borderRadius: 'var(--radius-xs)',
                      padding: 8,
                    }}
                  >
                    <div className="vec-section-title">
                      <span>
                        <Wrench size={11} /> {t('mcp.toolsBrowser')} (
                        {selectedTools.length} / {selectedResources.length})
                      </span>
                    </div>
                    <div style={{ display: 'flex', gap: 4, marginBottom: 6 }}>
                      <select
                        className="vec-select"
                        value={selectedToolName}
                        onChange={(e) => setSelectedToolName(e.target.value)}
                      >
                        <option value="">{t('mcp.selectTool')}</option>
                        {selectedTools.map((tl) => (
                          <option key={tl.name} value={tl.name}>
                            {tl.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="vec-btn vec-btn-primary vec-btn-sm"
                        disabled={!selectedServerId || !selectedToolName}
                        onClick={() => void handleRunTool()}
                      >
                        <Play size={11} />
                        <span>{t('mcp.runTool')}</span>
                      </button>
                    </div>
                    {selectedToolName && (() => {
                      const activeTool = selectedTools.find(
                        (tl) => tl.name === selectedToolName
                      );
                      if (!activeTool) return null;
                      const schemaProps =
                        activeTool.inputSchema &&
                        typeof activeTool.inputSchema === 'object' &&
                        'properties' in activeTool.inputSchema &&
                        activeTool.inputSchema.properties &&
                        typeof activeTool.inputSchema.properties === 'object'
                          ? Object.keys(
                              activeTool.inputSchema.properties as Record<string, unknown>
                            )
                          : [];
                      return (
                        <div
                          style={{
                            fontSize: 10,
                            color: 'var(--text-secondary)',
                            marginBottom: 6,
                            padding: '5px 7px',
                            borderRadius: 'var(--radius-xs)',
                            background: 'var(--bg-surface)',
                          }}
                        >
                          {activeTool.description && (
                            <div style={{ marginBottom: schemaProps.length > 0 ? 3 : 0 }}>
                              {activeTool.description}
                            </div>
                          )}
                          {schemaProps.length > 0 && (
                            <div
                              style={{
                                fontFamily: 'var(--font-mono)',
                                color: 'var(--text-muted)',
                              }}
                            >
                              params: {schemaProps.join(', ')}
                            </div>
                          )}
                        </div>
                      );
                    })()}
                    <textarea
                      className="vec-textarea"
                      style={{ fontFamily: 'var(--font-mono)', minHeight: 54 }}
                      placeholder={t('mcp.toolArgsPlaceholder')}
                      value={toolArgsText}
                      onChange={(e) => setToolArgsText(e.target.value)}
                    />
                    {toolCallResult && (
                      <pre
                        style={{
                          margin: '6px 0 0',
                          padding: 6,
                          background: 'var(--bg-app)',
                          fontSize: 10,
                          maxHeight: 110,
                          overflow: 'auto',
                        }}
                      >
                        {JSON.stringify(toolCallResult, null, 2)}
                      </pre>
                    )}
                  </div>

                  <div
                    style={{
                      border: '1px solid var(--border-hairline)',
                      borderRadius: 'var(--radius-xs)',
                      padding: 8,
                      maxHeight: 150,
                      overflowY: 'auto',
                    }}
                  >
                    <div className="vec-section-title">
                      <span>{t('mcp.auditLog')}</span>
                    </div>
                    {(clientState?.auditLog ?? []).length === 0 && (
                      <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                        {t('mcp.emptyAudit')}
                      </div>
                    )}
                    {(clientState?.auditLog ?? []).slice(0, 15).map((entry) => (
                      <div
                        key={entry.id}
                        style={{
                          fontSize: 10,
                          padding: '2px 0',
                          borderBottom: '1px solid var(--border-hairline)',
                          color: entry.ok
                            ? 'var(--text-secondary)'
                            : 'var(--status-err, #ef4444)',
                        }}
                      >
                        [{entry.action}] {entry.serverName}:{' '}
                        {entry.summary ?? entry.error ?? ''}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: Client Auto-Config & Launchers */}
          {activeTab === 'autoconfig' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {bridge.kind === 'web' && (
                <div className="vec-warn-badge">
                  <ShieldAlert size={13} style={{ flexShrink: 0 }} />
                  <span>{t('mcp.webBrowserNotice')}</span>
                </div>
              )}

              <div className="vec-grid-2" style={{ gap: 10, alignItems: 'start' }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {detectedClients.map((cl) => {
                    const active = selectedClientId === cl.clientId;
                    return (
                      <div
                        key={cl.clientId}
                        style={{
                          border: `1px solid ${active ? 'var(--accent)' : 'var(--border-hairline)'}`,
                          borderRadius: 'var(--radius-xs)',
                          padding: 8,
                          cursor: 'pointer',
                          background: active ? 'var(--accent-muted)' : 'transparent',
                        }}
                        onClick={() => {
                          setSelectedClientId(cl.clientId);
                          setConfirmedWrite(false);
                          setPreview(null);
                          setAutoConfigStatus(null);
                        }}
                        data-testid={`autoconfig-client-${cl.clientId}`}
                      >
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                          }}
                        >
                          <span style={{ fontWeight: 600, fontSize: 11 }}>
                            {cl.displayName}
                          </span>
                          <span className="vec-badge">
                            {cl.format.toUpperCase()} ·{' '}
                            {t(`mcp.verification.${cl.verificationStatus}`, {
                              defaultValue: cl.verificationStatus,
                            })}
                          </span>
                        </div>
                        <div
                          style={{
                            fontSize: 10,
                            color: 'var(--text-muted)',
                            fontFamily: 'var(--font-mono)',
                            marginTop: 2,
                          }}
                        >
                          {cl.configPath}
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div
                  style={{
                    border: '1px solid var(--border-hairline)',
                    borderRadius: 'var(--radius-xs)',
                    padding: 10,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <select
                      className="vec-select"
                      value={regTransport}
                      onChange={(e) => {
                        setRegTransport(
                          e.target.value as 'stdio' | 'streamable_http'
                        );
                        setConfirmedWrite(false);
                        setPreview(null);
                        setAutoConfigStatus(null);
                      }}
                    >
                      <option value="stdio">
                        {t('mcp.transportStdioOption')}
                      </option>
                      <option value="streamable_http">
                        {t('mcp.transportHttpOption')}
                      </option>
                    </select>
                    <button
                      type="button"
                      className="vec-btn vec-btn-primary vec-btn-sm"
                      onClick={() => void handlePreviewDiff()}
                      data-testid="btn-autoconfig-preview"
                    >
                      <span>{t('mcp.previewDiff')}</span>
                    </button>
                  </div>
                  <label
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 11,
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={compactProfile}
                      onChange={(e) => {
                        setCompactProfile(e.target.checked);
                        setPreview(null);
                        setConfirmedWrite(false);
                      }}
                    />
                    <span>{t('mcp.compactTitle')}</span>
                  </label>

                  {preview && (
                    <>
                      <pre
                        style={{
                          margin: 0,
                          padding: 8,
                          background: 'var(--bg-app)',
                          borderRadius: 'var(--radius-xs)',
                          fontSize: 10,
                          fontFamily: 'var(--font-mono)',
                          maxHeight: 190,
                          overflow: 'auto',
                        }}
                        data-testid="autoconfig-diff-preview"
                      >
                        {preview.unifiedDiff}
                      </pre>

                      <label
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          fontSize: 11,
                          cursor: 'pointer',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={confirmedWrite}
                          onChange={(e) => setConfirmedWrite(e.target.checked)}
                          data-testid="chk-autoconfig-confirm"
                        />
                        <span>{t('mcp.confirmWrite')}</span>
                      </label>

                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className="vec-btn vec-btn-primary vec-btn-sm"
                          disabled={!confirmedWrite}
                          onClick={() => void handleApplyRegistration()}
                          data-testid="btn-autoconfig-apply"
                        >
                          <CheckCircle2 size={12} />
                          <span>{t('mcp.applyRegistration')}</span>
                        </button>
                        <button
                          type="button"
                          className="vec-btn vec-btn-outline vec-btn-sm"
                          onClick={() => void handleRevertRegistration()}
                        >
                          <RotateCcw size={12} />
                          <span>{t('mcp.revertBackup')}</span>
                        </button>
                      </div>
                    </>
                  )}

                  {autoConfigStatus && (
                    <div
                      style={{
                        fontSize: 11,
                        color: 'var(--text-secondary)',
                        padding: 6,
                        background: 'var(--bg-surface)',
                        borderRadius: 'var(--radius-xs)',
                      }}
                    >
                      {autoConfigStatus}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
