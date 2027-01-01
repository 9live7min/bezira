import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  ExternalLink,
  Layers,
  Unlink,
} from 'lucide-react';
import type {
  ArtboardRefNode,
  ArtboardRefScaleMode,
  NodeId,
} from '@vector/core-doc';
import { NumericExprInput } from '../../components/NumericExprInput.js';
import { useEditorStore } from '../../store/editor-store.js';

export const ArtboardRefInspector: React.FC<{ node: ArtboardRefNode }> = ({
  node,
}) => {
  const { t } = useTranslation();
  const docRevision = useEditorStore((s) => s.docRevision);
  const getActiveTab = useEditorStore((s) => s.getActiveTab);
  const dispatchTx = useEditorStore((s) => s.dispatchTx);
  const jumpToSourceArtboard = useEditorStore((s) => s.jumpToSourceArtboard);
  const detachArtboardRefToCopy = useEditorStore(
    (s) => s.detachArtboardRefToCopy
  );

  void docRevision;
  const tab = getActiveTab();
  const doc = tab.store.getState();

  const ancestorIds = useMemo(() => {
    const set = new Set<NodeId>();
    let curr: NodeId | null = node.id;
    while (curr !== null) {
      if (set.has(curr)) break;
      set.add(curr);
      curr = doc.nodes[curr]?.parentId ?? null;
    }
    return set;
  }, [doc, node.id]);

  const sourceCandidates = useMemo(() => {
    const list: Array<{ id: NodeId; label: string; isArtboard: boolean }> = [];
    for (const pageId of doc.pageIds) {
      const page = doc.nodes[pageId];
      if (!page || page.type !== 'PAGE') continue;
      const walk = (parentId: NodeId) => {
        const p = doc.nodes[parentId];
        if (!p) return;
        for (const cid of p.childIds) {
          const child = doc.nodes[cid];
          if (!child) continue;
          if (
            (child.type === 'FRAME' || child.type === 'COMPONENT') &&
            !ancestorIds.has(child.id)
          ) {
            list.push({
              id: child.id,
              label: `${page.name} / ${child.name}`,
              isArtboard: child.type === 'FRAME' && child.isArtboard,
            });
          }
          if (child.childIds.length > 0) {
            walk(child.id);
          }
        }
      };
      walk(pageId);
    }
    return list;
  }, [doc, ancestorIds]);

  const sourceNode = doc.nodes[node.sourceNodeId];
  const hasValidSource = Boolean(
    sourceNode && sourceNode.type !== 'DOCUMENT' && sourceNode.type !== 'PAGE'
  );
  const collections = Object.values(doc.variableCollections);
  const cornerRadius = node.cornerRadii?.[0] ?? 0;

  return (
    <div className="vec-panel-section" data-testid="artboard-ref-inspector">
      <div className="vec-section-title">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <Layers size={11} color="var(--accent)" />
          <span>{t('artboardRef.title')}</span>
        </span>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {/* Source Artboard Selector */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
            {t('artboardRef.sourceArtboard')}
          </span>
          <select
            className="vec-select"
            value={hasValidSource ? node.sourceNodeId : ''}
            data-testid="select-artboard-ref-source"
            onChange={(e) => {
              const nextSourceId = e.target.value;
              if (!nextSourceId || !doc.nodes[nextSourceId]) return;
              dispatchTx(
                [
                  {
                    op: 'update_node',
                    nodeId: node.id,
                    patch: { sourceNodeId: nextSourceId },
                  },
                ],
                'Change Artboard Ref Source'
              );
            }}
          >
            {!hasValidSource && (
              <option value="">{t('artboardRef.missingSource')}</option>
            )}
            {sourceCandidates.map((cand) => (
              <option key={cand.id} value={cand.id}>
                {cand.label}
              </option>
            ))}
          </select>
        </div>

        {!hasValidSource && (
          <div className="vec-warn-badge">
            <AlertTriangle size={12} style={{ flexShrink: 0, marginTop: 1 }} />
            <span>{t('artboardRef.missingSource')}</span>
          </div>
        )}

        {/* Scale Mode */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
            {t('artboardRef.scaleMode')}
          </span>
          <select
            className="vec-select"
            value={node.scaleMode}
            data-testid="select-artboard-ref-scale-mode"
            onChange={(e) =>
              dispatchTx(
                [
                  {
                    op: 'update_node',
                    nodeId: node.id,
                    patch: {
                      scaleMode: e.target.value as ArtboardRefScaleMode,
                    },
                  },
                ],
                'Change Artboard Ref Scale Mode'
              )
            }
          >
            <option value="CONTAIN">
              {t('artboardRef.scaleModes.CONTAIN')}
            </option>
            <option value="COVER">{t('artboardRef.scaleModes.COVER')}</option>
            <option value="STRETCH">
              {t('artboardRef.scaleModes.STRETCH')}
            </option>
          </select>
        </div>

        {/* Corner Radius + Clip Content */}
        <div className="vec-grid-2" style={{ alignItems: 'center' }}>
          <NumericExprInput
            label={t('artboardRef.cornerRadius')}
            title={t('artboardRef.cornerRadius')}
            ariaLabel={t('artboardRef.cornerRadius')}
            min={0}
            value={cornerRadius}
            onCommit={(r) => {
              const clamped = Math.max(0, r);
              dispatchTx(
                [
                  {
                    op: 'update_node',
                    nodeId: node.id,
                    patch: {
                      cornerRadii: [clamped, clamped, clamped, clamped],
                    },
                  },
                ],
                'Update Artboard Ref Corner Radius'
              );
            }}
          />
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
              checked={node.clipContent}
              onChange={(e) =>
                dispatchTx(
                  [
                    {
                      op: 'update_node',
                      nodeId: node.id,
                      patch: { clipContent: e.target.checked },
                    },
                  ],
                  'Toggle Artboard Ref Clip Content'
                )
              }
            />
            <span>{t('artboardRef.clipContent')}</span>
          </label>
        </div>

        {/* Variable Mode Overrides */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
            {t('artboardRef.modeOverrides')}
          </span>
          {collections.length === 0 ? (
            <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>
              {t('artboardRef.noCollections')}
            </div>
          ) : (
            collections.map((col) => {
              const currentMode = node.modeOverrides?.[col.id] ?? '';
              return (
                <div
                  key={col.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <span
                    style={{
                      fontSize: 10,
                      color: 'var(--text-secondary)',
                      minWidth: 64,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                    title={col.name}
                  >
                    {col.name}
                  </span>
                  <select
                    className="vec-select"
                    value={currentMode}
                    data-testid={`select-artboard-ref-mode-${col.id}`}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      const nextOverrides = { ...(node.modeOverrides ?? {}) };
                      if (!nextVal) {
                        delete nextOverrides[col.id];
                      } else {
                        nextOverrides[col.id] = nextVal;
                      }
                      dispatchTx(
                        [
                          {
                            op: 'update_node',
                            nodeId: node.id,
                            patch: {
                              modeOverrides: nextOverrides,
                            },
                          },
                        ],
                        'Update Artboard Ref Mode Override'
                      );
                    }}
                  >
                    <option value="">{t('artboardRef.inheritDefault')}</option>
                    {col.modes.map((m) => (
                      <option key={m.modeId} value={m.modeId}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </div>
              );
            })
          )}
        </div>

        {/* Actions */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 2 }}>
          <button
            type="button"
            className="vec-btn vec-btn-outline"
            disabled={!hasValidSource}
            onClick={() => jumpToSourceArtboard(node.id)}
            data-testid="btn-jump-source-artboard"
          >
            <ExternalLink size={12} />
            <span>{t('artboardRef.jumpToSource')}</span>
          </button>
          <button
            type="button"
            className="vec-btn vec-btn-outline"
            disabled={!hasValidSource}
            onClick={() => detachArtboardRefToCopy(node.id)}
            data-testid="btn-detach-artboard-ref"
          >
            <Unlink size={12} />
            <span>{t('artboardRef.detachToCopy')}</span>
          </button>
        </div>

        <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>
          {t('artboardRef.dblClickHint')}
        </div>
      </div>
    </div>
  );
};
