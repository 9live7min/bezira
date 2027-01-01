import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Play, Plus, Puzzle, Trash2, X } from 'lucide-react';
import type {
  BrowserPluginRecord,
  PluginExecutionSummary,
} from '../../platform/PlatformBridge.js';
import { useEditorStore } from '../../store/editor-store.js';

export const PluginManagerModal: React.FC = () => {
  const { t } = useTranslation();
  const show = useEditorStore((s) => s.showPluginManagerModal);
  const setShow = useEditorStore((s) => s.setShowPluginManagerModal);
  const bridge = useEditorStore((s) => s.platformBridge);
  const runPlugin = useEditorStore((s) => s.runPlugin);

  const [plugins, setPlugins] = useState<BrowserPluginRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedCmd, setSelectedCmd] = useState<Record<string, string>>({});
  const [installInput, setInstallInput] = useState('');
  const [lastResult, setLastResult] = useState<PluginExecutionSummary | null>(
    null
  );
  const [installError, setInstallError] = useState<string | null>(null);

  const refreshPlugins = async () => {
    const list = await bridge.pluginsList();
    setPlugins(list);
    if (!selectedId && list.length > 0) {
      setSelectedId(list[0]!.manifest.id);
    }
  };

  useEffect(() => {
    if (show) {
      void refreshPlugins();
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

  const selectedPlugin =
    plugins.find((p) => p.manifest.id === selectedId) ?? plugins[0] ?? null;

  const handleToggleEnabled = async (id: string, enabled: boolean) => {
    await bridge.pluginsSetEnabled(id, enabled);
    await refreshPlugins();
  };

  const handleRun = async (plugin: BrowserPluginRecord) => {
    const cmd =
      selectedCmd[plugin.manifest.id] ?? plugin.manifest.commands?.[0]?.id;
    const res = await runPlugin(plugin.manifest.id, cmd);
    setLastResult(res);
    await refreshPlugins();
  };

  const handleUninstall = async (id: string) => {
    await bridge.pluginsUninstall(id);
    if (selectedId === id) setSelectedId(null);
    await refreshPlugins();
  };

  const handleInstall = async () => {
    setInstallError(null);
    try {
      const rec = await bridge.pluginsInstallFromDir(installInput);
      setInstallInput('');
      setSelectedId(rec.manifest.id);
      await refreshPlugins();
    } catch (err) {
      setInstallError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div
      className="vec-modal-backdrop"
      style={{ paddingTop: '6vh' }}
      onClick={() => setShow(false)}
      data-testid="plugin-manager-modal"
    >
      <div
        className="vec-explore-modal"
        style={{ width: 'min(960px, calc(100vw - 40px))' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="vec-panel-header" style={{ height: 36, padding: '0 12px' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
            <Puzzle size={14} color="var(--accent)" />
            {t('plugins.title')}
            <span className="vec-badge">
              {bridge.kind === 'electron'
                ? t('plugins.runtimeDesktop')
                : t('plugins.runtimeWeb')}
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

        <div className="vec-explore-body">
          {/* Left: Plugin List + Install */}
          <div
            style={{
              flex: 1,
              padding: 10,
              overflowY: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                className="vec-input"
                style={{ flex: 1 }}
                placeholder={t('plugins.installPlaceholder')}
                value={installInput}
                onChange={(e) => setInstallInput(e.target.value)}
              />
              <button
                type="button"
                className="vec-btn vec-btn-outline vec-btn-sm"
                onClick={() => void handleInstall()}
              >
                <Plus size={12} />
                <span>{t('plugins.installBtn')}</span>
              </button>
            </div>
            {installError && (
              <div className="vec-warn-badge">{installError}</div>
            )}

            {plugins.map((pl) => {
              const isSel = selectedPlugin?.manifest.id === pl.manifest.id;
              const activeCmd =
                selectedCmd[pl.manifest.id] ??
                pl.manifest.commands?.[0]?.id ??
                '';
              return (
                <div
                  key={pl.manifest.id}
                  style={{
                    border: `1px solid ${isSel ? 'var(--accent)' : 'var(--border-hairline)'}`,
                    borderRadius: 'var(--radius-xs)',
                    padding: 8,
                    background: isSel ? 'var(--accent-muted)' : 'var(--bg-panel)',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                  onClick={() => setSelectedId(pl.manifest.id)}
                  data-testid={`plugin-card-${pl.manifest.id}`}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <div>
                      <span style={{ fontWeight: 600, fontSize: 12 }}>
                        {pl.manifest.name}
                      </span>{' '}
                      <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                        v{pl.manifest.version} · {pl.manifest.id}
                      </span>
                    </div>

                    <div
                      style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <label style={{ fontSize: 10, display: 'flex', alignItems: 'center', gap: 4 }}>
                        <input
                          type="checkbox"
                          checked={pl.enabled}
                          onChange={(e) =>
                            void handleToggleEnabled(
                              pl.manifest.id,
                              e.target.checked
                            )
                          }
                        />
                        <span>{t('plugins.enabled')}</span>
                      </label>
                      <button
                        type="button"
                        className="vec-btn vec-btn-icon vec-btn-sm"
                        title={t('plugins.uninstall')}
                        onClick={() => void handleUninstall(pl.manifest.id)}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>

                  {pl.manifest.description && (
                    <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                      {t(`plugins.descriptions.${pl.manifest.id}`, {
                        defaultValue: pl.manifest.description,
                      })}
                    </div>
                  )}

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {pl.permissions.map((perm) => (
                      <span key={perm} className="vec-badge">
                        {perm}
                      </span>
                    ))}
                  </div>

                  <div
                    style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {(pl.manifest.commands?.length ?? 0) > 0 && (
                      <select
                        className="vec-select"
                        style={{ maxWidth: 200 }}
                        value={activeCmd}
                        onChange={(e) =>
                          setSelectedCmd((prev) => ({
                            ...prev,
                            [pl.manifest.id]: e.target.value,
                          }))
                        }
                      >
                        {pl.manifest.commands!.map((cmd) => (
                          <option key={cmd.id} value={cmd.id}>
                            {cmd.title}
                          </option>
                        ))}
                      </select>
                    )}
                    <button
                      type="button"
                      className="vec-btn vec-btn-primary vec-btn-sm"
                      disabled={!pl.enabled}
                      onClick={() => void handleRun(pl)}
                      data-testid={`btn-run-plugin-${pl.manifest.id}`}
                    >
                      <Play size={11} />
                      <span>{t('plugins.run')}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Right: Sandboxed UI Preview & Logs */}
          <aside
            style={{
              width: 310,
              flexShrink: 0,
              borderLeft: '1px solid var(--border-hairline)',
              padding: 10,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              background: 'var(--bg-panel)',
            }}
          >
            <div className="vec-section-title">
              <span>{t('plugins.sandboxUiPreview')}</span>
            </div>
            {selectedPlugin?.uiHtml ? (
              <iframe
                title={selectedPlugin.manifest.name}
                sandbox="allow-scripts"
                srcDoc={selectedPlugin.uiHtml}
                style={{
                  width: '100%',
                  height: 180,
                  border: '1px solid var(--border-hairline)',
                  borderRadius: 'var(--radius-xs)',
                  background: 'var(--bg-surface)',
                }}
              />
            ) : (
              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                {t('plugins.noUi')}
              </div>
            )}

            <div className="vec-section-title">
              <span>{t('plugins.executionLog')}</span>
            </div>
            {lastResult ? (
              <pre
                style={{
                  margin: 0,
                  padding: 8,
                  background: 'var(--bg-app)',
                  borderRadius: 'var(--radius-xs)',
                  fontSize: 10,
                  fontFamily: 'var(--font-mono)',
                  maxHeight: 170,
                  overflow: 'auto',
                }}
                data-testid="plugin-run-output"
              >
                {JSON.stringify(
                  {
                    ok: lastResult.ok,
                    pluginId: lastResult.pluginId,
                    txId: lastResult.txId,
                    opCount: lastResult.opCount,
                    created: lastResult.createdNodeIds.length,
                    modified: lastResult.modifiedNodeIds.length,
                    logs: lastResult.logs,
                    error: lastResult.error,
                  },
                  null,
                  2
                )}
              </pre>
            ) : (
              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                {t('plugins.noRunYet')}
              </div>
            )}

            {selectedPlugin && (selectedPlugin.errorLog?.length ?? 0) > 0 && (
              <div>
                <div className="vec-section-title">
                  <span>{t('plugins.errorLog')}</span>
                </div>
                {selectedPlugin.errorLog!.map((err, i) => (
                  <div
                    key={i}
                    style={{ fontSize: 10, color: 'var(--status-err, #ef4444)' }}
                  >
                    [{err.code}] {err.message}
                  </div>
                ))}
              </div>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
};
