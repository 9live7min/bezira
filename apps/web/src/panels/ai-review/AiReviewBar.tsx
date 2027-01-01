import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Bot, RotateCcw, ShieldAlert, X } from 'lucide-react';
import type { HistoryEntry } from '@vector/core-doc';
import { useEditorStore } from '../../store/editor-store.js';

export function getAiReviewEntries(
  history: readonly HistoryEntry[]
): HistoryEntry[] {
  const filtered: HistoryEntry[] = [];
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const entry = history[i]!;
    if (
      entry.tx.actor === 'mcp' ||
      entry.tx.actor === 'script' ||
      entry.tx.actor === 'plugin'
    ) {
      filtered.push(entry);
    }
  }
  return filtered;
}

export const AiReviewBar: React.FC = () => {
  const { t } = useTranslation();
  const show = useEditorStore((s) => s.showAiReviewDrawer);
  const setShow = useEditorStore((s) => s.setShowAiReviewDrawer);
  const docRevision = useEditorStore((s) => s.docRevision);
  const getActiveTab = useEditorStore((s) => s.getActiveTab);
  const undoTransactionById = useEditorStore((s) => s.undoTransactionById);
  const setSelection = useEditorStore((s) => s.setSelection);
  const [conflictTxId, setConflictTxId] = useState<string | null>(null);

  void docRevision;
  const tab = getActiveTab();
  const history = tab.store.getHistory();
  const entries = getAiReviewEntries(history);
  const activeCount = entries.filter((e) => !e.rolledBack).length;

  if (!show) return null;

  const handleSelectiveUndo = (txId: string, force = false) => {
    const res = undoTransactionById(txId, force);
    if (!res.ok && res.error.code === 'VERSION_CONFLICT') {
      setConflictTxId(txId);
    } else {
      setConflictTxId(null);
    }
  };

  return (
    <aside
      style={{
        position: 'fixed',
        right: 16,
        bottom: 34,
        width: 360,
        maxHeight: 380,
        background: 'var(--bg-panel-elevated)',
        border: '1px solid var(--border-strong)',
        borderRadius: 'var(--radius-sm)',
        boxShadow: 'var(--shadow-popover)',
        zIndex: 70,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
      data-testid="ai-review-drawer"
    >
      <div className="vec-panel-header" style={{ height: 32, padding: '0 10px' }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11 }}>
          <Bot size={13} color="var(--accent)" />
          {t('aiReview.title')}
          <span className="vec-badge">{activeCount}</span>
        </span>
        <button
          type="button"
          className="vec-btn vec-btn-icon vec-btn-sm"
          aria-label={t('actions.close')}
          title={t('actions.close')}
          onClick={() => setShow(false)}
        >
          <X size={13} />
        </button>
      </div>

      <div
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: 8,
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
        }}
      >
        {entries.length === 0 ? (
          <div style={{ padding: 14, fontSize: 11, color: 'var(--text-muted)', textAlign: 'center' }}>
            {t('aiReview.empty')}
          </div>
        ) : (
          entries.map((entry) => {
            const doc = tab.store.getState();
            const selectableIds = entry.affectedNodeIds.filter((id) =>
              Boolean(doc.nodes[id])
            );
            return (
              <div
                key={entry.tx.txId}
                style={{
                  border: '1px solid var(--border-hairline)',
                  borderRadius: 'var(--radius-xs)',
                  padding: 7,
                  opacity: entry.rolledBack ? 0.55 : 1,
                  background: 'var(--bg-panel)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }}
                data-testid={`ai-tx-${entry.tx.txId}`}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 6,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                    <span className="vec-badge">
                      {t(`aiReview.actors.${entry.tx.actor}`, {
                        defaultValue: entry.tx.actor.toUpperCase(),
                      })}
                    </span>
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {entry.tx.label}
                    </span>
                  </div>
                  <span className="tabular-nums" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                    v{entry.version}
                  </span>
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    fontSize: 10,
                    color: 'var(--text-secondary)',
                  }}
                >
                  <span>
                    {t('aiReview.impactedNodes', {
                      count: entry.affectedNodeIds.length,
                    })}
                  </span>

                  <div style={{ display: 'flex', gap: 4 }}>
                    {selectableIds.length > 0 && (
                      <button
                        type="button"
                        className="vec-btn vec-btn-outline vec-btn-sm"
                        onClick={() => setSelection(selectableIds)}
                      >
                        {t('aiReview.focusNodes')}
                      </button>
                    )}
                    {!entry.rolledBack ? (
                      <button
                        type="button"
                        className="vec-btn vec-btn-outline vec-btn-sm"
                        onClick={() => handleSelectiveUndo(entry.tx.txId, false)}
                        data-testid={`btn-undo-ai-${entry.tx.txId}`}
                      >
                        <RotateCcw size={10} />
                        <span>{t('aiReview.undoTx')}</span>
                      </button>
                    ) : (
                      <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                        {t('aiReview.rolledBack')}
                      </span>
                    )}
                  </div>
                </div>

                {conflictTxId === entry.tx.txId && !entry.rolledBack && (
                  <div className="vec-warn-badge" style={{ justifyContent: 'space-between' }}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                      <ShieldAlert size={11} />
                      {t('aiReview.conflictHint')}
                    </span>
                    <button
                      type="button"
                      className="vec-btn vec-btn-primary vec-btn-sm"
                      onClick={() => handleSelectiveUndo(entry.tx.txId, true)}
                    >
                      {t('aiReview.forceUndo')}
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
};
