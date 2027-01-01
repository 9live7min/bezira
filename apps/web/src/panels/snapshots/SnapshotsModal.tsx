import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Camera, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { useEditorStore } from '../../store/editor-store.js';

export const SnapshotsModal: React.FC = () => {
  const { t } = useTranslation();
  const show = useEditorStore((s) => s.showSnapshotsModal);
  const setShow = useEditorStore((s) => s.setShowSnapshotsModal);
  const locale = useEditorStore((s) => s.locale);
  const docRevision = useEditorStore((s) => s.docRevision);
  const getActiveTab = useEditorStore((s) => s.getActiveTab);
  const createSnapshot = useEditorStore((s) => s.createSnapshot);
  const restoreSnapshot = useEditorStore((s) => s.restoreSnapshot);
  const deleteSnapshot = useEditorStore((s) => s.deleteSnapshot);

  const [label, setLabel] = useState('');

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

  void docRevision;
  const tab = getActiveTab();
  const snapshots = tab.snapshots;

  if (!show) return null;

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    createSnapshot(label);
    setLabel('');
  };

  return (
    <div
      className="vec-modal-backdrop"
      style={{ paddingTop: '8vh' }}
      onClick={() => setShow(false)}
      data-testid="snapshots-modal"
    >
      <div
        className="vec-palette"
        style={{ width: 'min(580px, calc(100vw - 32px))' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="vec-panel-header" style={{ height: 36, padding: '0 12px' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
            <Camera size={14} color="var(--accent)" />
            {t('snapshots.title')}
            <span className="vec-badge">{snapshots.length}</span>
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

        <form
          onSubmit={handleCreate}
          style={{
            display: 'flex',
            gap: 6,
            padding: 10,
            borderBottom: '1px solid var(--border-hairline)',
          }}
        >
          <input
            className="vec-input"
            style={{ flex: 1 }}
            placeholder={t('snapshots.labelPlaceholder')}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            data-testid="input-snapshot-label"
          />
          <button
            type="submit"
            className="vec-btn vec-btn-primary vec-btn-sm"
            data-testid="btn-create-snapshot"
          >
            <Plus size={12} />
            <span>{t('snapshots.create')}</span>
          </button>
        </form>

        <div className="vec-palette-list" style={{ maxHeight: 360, padding: 8 }}>
          {snapshots.length === 0 ? (
            <div style={{ padding: 24, textAlign: 'center', fontSize: 11, color: 'var(--text-muted)' }}>
              {t('snapshots.empty')}
            </div>
          ) : (
            snapshots.map((snap) => {
              const nodeCount = Object.keys(snap.document.nodes).length;
              return (
                <div
                  key={snap.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: 8,
                    marginBottom: 6,
                    border: '1px solid var(--border-hairline)',
                    borderRadius: 'var(--radius-xs)',
                    background: 'var(--bg-panel)',
                  }}
                  data-testid={`snapshot-row-${snap.id}`}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <span style={{ fontWeight: 600, fontSize: 11 }}>
                      {snap.label}
                    </span>
                    <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                      v{snap.version} · {t('snapshots.nodesCount', { count: nodeCount })} ·{' '}
                      {new Date(snap.createdAt).toLocaleString(locale)}
                    </span>
                  </div>

                  <div style={{ display: 'flex', gap: 4 }}>
                    <button
                      type="button"
                      className="vec-btn vec-btn-outline vec-btn-sm"
                      onClick={() => {
                        const res = restoreSnapshot(snap.id);
                        if (res.ok) setShow(false);
                      }}
                      data-testid={`btn-restore-snapshot-${snap.id}`}
                    >
                      <RotateCcw size={11} />
                      <span>{t('snapshots.restore')}</span>
                    </button>
                    <button
                      type="button"
                      className="vec-btn vec-btn-icon vec-btn-sm"
                      onClick={() => deleteSnapshot(snap.id)}
                      title={t('actions.delete')}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
