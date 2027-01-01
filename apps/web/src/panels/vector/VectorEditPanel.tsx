import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SceneNode, VectorPathNode, WarpModifier } from '@vector/core-doc';
import {
  deleteVertexPreserveShape,
  insertVertexOnSegment,
  joinVertices,
  setVertexHandleMirroring,
} from '@vector/geometry';
import { NumericExprInput } from '../../components/NumericExprInput.js';
import { useEditorStore } from '../../store/editor-store.js';

function createDefaultLatticePoints(cols: number, rows: number) {
  const pts: Array<{ x: number; y: number }> = [];
  for (let r = 0; r <= rows; r += 1) {
    for (let c = 0; c <= cols; c += 1) {
      pts.push({ x: c / cols, y: r / rows });
    }
  }
  return pts;
}

export const VectorEditPanel: React.FC<{
  selectedNodes: SceneNode[];
}> = ({ selectedNodes }) => {
  const { t } = useTranslation();
  const [nonDestructive, setNonDestructive] = useState(true);
  const [offsetDelta, setOffsetDelta] = useState(8);
  const [alongPathCount, setAlongPathCount] = useState(8);

  const editingPathNodeId = useEditorStore((s) => s.editingPathNodeId);
  const selectedVertexIds = useEditorStore((s) => s.selectedVertexIds);
  const setEditingPathNodeId = useEditorStore((s) => s.setEditingPathNodeId);
  const setSelectedVertexIds = useEditorStore((s) => s.setSelectedVertexIds);
  const dispatchTx = useEditorStore((s) => s.dispatchTx);

  const booleanOperate = useEditorStore((s) => s.booleanOperate);
  const convertBooleanToPath = useEditorStore((s) => s.convertBooleanToPath);
  const simplifySelectedPath = useEditorStore((s) => s.simplifySelectedPath);
  const smoothSelectedPath = useEditorStore((s) => s.smoothSelectedPath);
  const offsetSelectedPath = useEditorStore((s) => s.offsetSelectedPath);
  const outlineSelectedStroke = useEditorStore((s) => s.outlineSelectedStroke);
  const reverseSelectedPath = useEditorStore((s) => s.reverseSelectedPath);
  const createCompoundFromSelected = useEditorStore(
    (s) => s.createCompoundFromSelected
  );
  const releaseCompoundSelected = useEditorStore(
    (s) => s.releaseCompoundSelected
  );
  const distributeSelectedAlongPath = useEditorStore(
    (s) => s.distributeSelectedAlongPath
  );

  const primary = selectedNodes[0] ?? null;
  const isMultiple = selectedNodes.length >= 2;
  const hasVectorOrShape = selectedNodes.some(
    (n) => n.type === 'VECTOR_PATH' || n.type === 'SHAPE' || n.type === 'BOOLEAN_OP'
  );
  if (!primary || !hasVectorOrShape) return null;

  const isSinglePath =
    selectedNodes.length === 1 && primary.type === 'VECTOR_PATH';
  const vpNode = isSinglePath ? (primary as VectorPathNode) : null;
  const isEditingThisPath = vpNode !== null && editingPathNodeId === vpNode.id;

  const selectedVertex =
    vpNode && selectedVertexIds.length === 1
      ? vpNode.network.vertices.find((v) => v.id === selectedVertexIds[0]) ?? null
      : null;

  const updateWarp = (kind: 'NONE' | WarpModifier['kind'], intensity = 1) => {
    if (!vpNode) return;
    if (kind === 'NONE') {
      dispatchTx(
        [
          {
            op: 'update_node',
            nodeId: vpNode.id,
            patch: { warpModifier: undefined },
          },
        ],
        'Remove Warp'
      );
      return;
    }
    const cols = kind === 'PERSPECTIVE' ? 1 : 2;
    const rows = kind === 'PERSPECTIVE' ? 1 : 2;
    const existing = vpNode.warpModifier;
    const warpModifier: WarpModifier =
      existing && existing.kind === kind
        ? { ...existing, intensity }
        : {
            kind,
            cols,
            rows,
            controlPoints: createDefaultLatticePoints(cols, rows),
            intensity,
          };
    dispatchTx(
      [
        {
          op: 'update_node',
          nodeId: vpNode.id,
          patch: { warpModifier },
        },
      ],
      `Apply ${kind} Warp`
    );
  };

  return (
    <div className="vec-panel-section" data-testid="vector-edit-panel">
      {/* Boolean & Compound */}
      {(isMultiple || primary.type === 'BOOLEAN_OP' || vpNode) && (
        <div style={{ marginBottom: 8 }}>
          <div className="vec-section-title">
            <span>{t('vector.booleanTitle')}</span>
            {isMultiple && (
              <label
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  fontSize: 10,
                  textTransform: 'none',
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={nonDestructive}
                  onChange={(e) => setNonDestructive(e.target.checked)}
                />
                <span>{t('vector.nonDestructive')}</span>
              </label>
            )}
          </div>

          {isMultiple && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {(
                [
                  ['UNION', t('vector.union')],
                  ['SUBTRACT', t('vector.subtract')],
                  ['INTERSECT', t('vector.intersect')],
                  ['EXCLUDE', t('vector.exclude')],
                  ['DIVIDE', t('vector.divide')],
                ] as const
              ).map(([op, label]) => (
                <button
                  key={op}
                  type="button"
                  className="vec-btn vec-btn-outline vec-btn-sm"
                  onClick={() => void booleanOperate(op, nonDestructive)}
                >
                  {label}
                </button>
              ))}
              <button
                type="button"
                className="vec-btn vec-btn-outline vec-btn-sm"
                onClick={() => createCompoundFromSelected()}
              >
                {t('vector.createCompound')}
              </button>
            </div>
          )}

          {selectedNodes.length === 2 && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 4,
                marginTop: 6,
              }}
            >
              <div style={{ width: 64 }}>
                <NumericExprInput
                  label="N"
                  title={t('vector.distributeCount')}
                  min={2}
                  max={100}
                  step={1}
                  precision={0}
                  value={alongPathCount}
                  onCommit={(v) => setAlongPathCount(Math.max(2, Math.round(v)))}
                />
              </div>
              <button
                type="button"
                className="vec-btn vec-btn-outline vec-btn-sm"
                style={{ flex: 1 }}
                onClick={() =>
                  distributeSelectedAlongPath(alongPathCount, true)
                }
              >
                {t('vector.distributeAlongPath')}
              </button>
            </div>
          )}

          {selectedNodes.length === 1 && primary.type === 'BOOLEAN_OP' && (
            <button
              type="button"
              className="vec-btn vec-btn-outline vec-btn-sm"
              style={{ width: '100%' }}
              onClick={() => void convertBooleanToPath()}
            >
              {t('vector.flattenBoolean')}
            </button>
          )}
        </div>
      )}

      {/* Single Path / Shape Editing */}
      {selectedNodes.length === 1 && (vpNode || primary.type === 'SHAPE') && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div className="vec-section-title" style={{ marginBottom: 0 }}>
            <span>{t('vector.pathTools')}</span>
            {vpNode && (
              <button
                type="button"
                className={`vec-btn vec-btn-outline vec-btn-sm ${isEditingThisPath ? 'is-active' : ''}`}
                onClick={() =>
                  setEditingPathNodeId(isEditingThisPath ? null : vpNode.id)
                }
                data-testid="btn-toggle-path-edit"
              >
                {isEditingThisPath
                  ? t('vector.exitEdit')
                  : t('vector.enterEdit')}
              </button>
            )}
          </div>

          {/* Vertex controls when in path-edit mode */}
          {isEditingThisPath && vpNode && (
            <div
              style={{
                padding: 6,
                background: 'var(--bg-input)',
                border: '1px solid var(--border-hairline)',
                borderRadius: 'var(--radius-xs)',
                display: 'flex',
                flexDirection: 'column',
                gap: 5,
              }}
            >
              {selectedVertex && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                    {t('vector.mirroring')}
                  </span>
                  <select
                    className="vec-select"
                    value={selectedVertex.handleMirroring}
                    onChange={(e) => {
                      const mode = e.target.value as
                        | 'NONE'
                        | 'ANGLE'
                        | 'ANGLE_AND_LENGTH';
                      const nextNet = setVertexHandleMirroring(
                        vpNode.network,
                        selectedVertex.id,
                        mode
                      );
                      dispatchTx(
                        [
                          {
                            op: 'update_node',
                            nodeId: vpNode.id,
                            patch: { network: nextNet },
                          },
                        ],
                        'Set Handle Mirroring'
                      );
                    }}
                  >
                    <option value="NONE">{t('vector.mirrorNone')}</option>
                    <option value="ANGLE">{t('vector.mirrorAngle')}</option>
                    <option value="ANGLE_AND_LENGTH">
                      {t('vector.mirrorBoth')}
                    </option>
                  </select>
                </div>
              )}

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                <button
                  type="button"
                  className="vec-btn vec-btn-outline vec-btn-sm"
                  disabled={vpNode.network.segments.length === 0}
                  onClick={() => {
                    const targetSeg =
                      selectedVertex
                        ? vpNode.network.segments.find(
                            (s) =>
                              s.start === selectedVertex.id ||
                              s.end === selectedVertex.id
                          )
                        : vpNode.network.segments[0];
                    if (!targetSeg) return;
                    const nextNet = insertVertexOnSegment(
                      vpNode.network,
                      targetSeg.id,
                      0.5
                    );
                    dispatchTx(
                      [
                        {
                          op: 'update_node',
                          nodeId: vpNode.id,
                          patch: { network: nextNet },
                        },
                      ],
                      'Insert Vertex'
                    );
                  }}
                >
                  {t('vector.insertNode')}
                </button>
                <button
                  type="button"
                  className="vec-btn vec-btn-outline vec-btn-sm"
                  disabled={!selectedVertex}
                  onClick={() => {
                    if (!selectedVertex) return;
                    const nextNet = deleteVertexPreserveShape(
                      vpNode.network,
                      selectedVertex.id
                    );
                    setSelectedVertexIds([]);
                    dispatchTx(
                      [
                        {
                          op: 'update_node',
                          nodeId: vpNode.id,
                          patch: { network: nextNet },
                        },
                      ],
                      'Delete Vertex'
                    );
                  }}
                >
                  {t('vector.deleteNode')}
                </button>
                <button
                  type="button"
                  className="vec-btn vec-btn-outline vec-btn-sm"
                  disabled={selectedVertexIds.length !== 2}
                  onClick={() => {
                    if (selectedVertexIds.length !== 2) return;
                    const nextNet = joinVertices(
                      vpNode.network,
                      selectedVertexIds[0]!,
                      selectedVertexIds[1]!
                    );
                    setSelectedVertexIds([selectedVertexIds[0]!]);
                    dispatchTx(
                      [
                        {
                          op: 'update_node',
                          nodeId: vpNode.id,
                          patch: { network: nextNet },
                        },
                      ],
                      'Join Vertices'
                    );
                  }}
                >
                  {t('vector.joinNodes')}
                </button>
              </div>
            </div>
          )}

          {/* Path operations */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {vpNode && (
              <>
                <button
                  type="button"
                  className="vec-btn vec-btn-outline vec-btn-sm"
                  onClick={() => simplifySelectedPath(2)}
                >
                  {t('vector.simplify')}
                </button>
                <button
                  type="button"
                  className="vec-btn vec-btn-outline vec-btn-sm"
                  onClick={() => smoothSelectedPath()}
                >
                  {t('vector.smooth')}
                </button>
                <button
                  type="button"
                  className="vec-btn vec-btn-outline vec-btn-sm"
                  onClick={() => reverseSelectedPath()}
                >
                  {t('vector.reversePath')}
                </button>
                {vpNode.network.segments.length > 1 && (
                  <button
                    type="button"
                    className="vec-btn vec-btn-outline vec-btn-sm"
                    onClick={() => releaseCompoundSelected()}
                  >
                    {t('vector.releaseCompound')}
                  </button>
                )}
              </>
            )}
            <button
              type="button"
              className="vec-btn vec-btn-outline vec-btn-sm"
              disabled={!primary.strokes.some((s) => s.visible && s.weight > 0)}
              onClick={() => void outlineSelectedStroke()}
            >
              {t('vector.outlineStroke')}
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <div style={{ width: 72 }}>
              <NumericExprInput
                label="Δ"
                title={t('vector.offsetDistance')}
                value={offsetDelta}
                onCommit={(v) => setOffsetDelta(v)}
              />
            </div>
            <button
              type="button"
              className="vec-btn vec-btn-outline vec-btn-sm"
              style={{ flex: 1 }}
              onClick={() => void offsetSelectedPath(offsetDelta)}
            >
              {t('vector.offset')}
            </button>
          </div>

          {/* Vector Warp */}
          {vpNode && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 2 }}>
              <div className="vec-section-title" style={{ marginBottom: 0 }}>
                <span>{t('vector.warpTitle')}</span>
              </div>
              <div className="vec-grid-2">
                <select
                  className="vec-select"
                  value={vpNode.warpModifier?.kind ?? 'NONE'}
                  onChange={(e) =>
                    updateWarp(
                      e.target.value as 'NONE' | WarpModifier['kind'],
                      vpNode.warpModifier?.intensity ?? 1
                    )
                  }
                >
                  <option value="NONE">{t('vector.warpNone')}</option>
                  <option value="FREEFORM_LATTICE">
                    {t('vector.warpLattice')}
                  </option>
                  <option value="ARC">{t('vector.warpArc')}</option>
                  <option value="WAVE">{t('vector.warpWave')}</option>
                  <option value="PERSPECTIVE">
                    {t('vector.warpPerspective')}
                  </option>
                </select>
                <NumericExprInput
                  label={t('vector.warpIntensity')}
                  min={0}
                  max={2}
                  step={0.1}
                  disabled={!vpNode.warpModifier}
                  value={vpNode.warpModifier?.intensity ?? 1}
                  onCommit={(val) =>
                    vpNode.warpModifier &&
                    updateWarp(vpNode.warpModifier.kind, val)
                  }
                />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
