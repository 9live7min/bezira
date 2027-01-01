import React from 'react';
import { useTranslation } from 'react-i18next';
import { Eye, EyeOff, Plus, Trash2 } from 'lucide-react';
import {
  createNodeId,
  type AutoLayoutConfig,
  type ComponentNode,
  type ComponentSetNode,
  type ConstraintsSpec,
  type FrameNode,
  type LayoutGrid,
  type SceneNode,
} from '@vector/core-doc';
import { NumericExprInput } from '../../components/NumericExprInput.js';
import { useEditorStore } from '../../store/editor-store.js';

type LayoutContainerNode = FrameNode | ComponentNode | ComponentSetNode;

function isLayoutContainer(node: SceneNode): node is LayoutContainerNode {
  return (
    node.type === 'FRAME' ||
    node.type === 'COMPONENT' ||
    node.type === 'COMPONENT_SET'
  );
}

const DEFAULT_AUTO_LAYOUT: AutoLayoutConfig = {
  mode: 'HORIZONTAL',
  primaryAxisSizingMode: 'FIXED',
  counterAxisSizingMode: 'FIXED',
  primaryAxisAlignItems: 'MIN',
  counterAxisAlignItems: 'MIN',
  paddingTop: 12,
  paddingRight: 12,
  paddingBottom: 12,
  paddingLeft: 12,
  itemSpacing: 8,
  counterAxisSpacing: 8,
  strokesIncludedInLayout: false,
};

export const AutoLayoutPanel: React.FC<{ node: SceneNode }> = ({ node }) => {
  const { t } = useTranslation();
  const getActiveTab = useEditorStore((s) => s.getActiveTab);
  const dispatchTx = useEditorStore((s) => s.dispatchTx);

  const doc = getActiveTab().store.getState();
  const parent = node.parentId ? doc.nodes[node.parentId] : undefined;
  const parentHasAutoLayout = Boolean(
    parent &&
      isLayoutContainer(parent) &&
      parent.autoLayout &&
      parent.autoLayout.mode !== 'NONE'
  );

  const container = isLayoutContainer(node) ? node : null;
  const al = container?.autoLayout;
  const alEnabled = Boolean(al && al.mode !== 'NONE');

  const updateAutoLayout = (patch: Partial<AutoLayoutConfig>) => {
    if (!container) return;
    const base = al && al.mode !== 'NONE' ? al : DEFAULT_AUTO_LAYOUT;
    dispatchTx(
      [
        {
          op: 'update_node',
          nodeId: container.id,
          patch: { autoLayout: { ...base, ...patch } },
        },
      ],
      'Update Auto Layout'
    );
  };

  const updateConstraints = (patch: Partial<ConstraintsSpec>) => {
    dispatchTx(
      [
        {
          op: 'update_node',
          nodeId: node.id,
          patch: { constraints: { ...node.constraints, ...patch } },
        },
      ],
      'Update Constraints'
    );
  };

  const updateLayoutGrids = (nextGrids: LayoutGrid[]) => {
    if (!container) return;
    dispatchTx(
      [
        {
          op: 'update_node',
          nodeId: container.id,
          patch: { layoutGrids: nextGrids },
        },
      ],
      'Update Layout Grids'
    );
  };

  const layoutGrids = container?.layoutGrids ?? [];

  return (
    <>
      {/* Auto Layout (Containers) */}
      {container && (
        <div className="vec-panel-section" data-testid="auto-layout-panel">
          <div className="vec-section-title">
            <span>{t('layout.autoLayout')}</span>
            {alEnabled ? (
              <button
                type="button"
                className="vec-btn vec-btn-outline vec-btn-sm"
                onClick={() =>
                  dispatchTx(
                    [
                      {
                        op: 'update_node',
                        nodeId: container.id,
                        patch: { autoLayout: { ...DEFAULT_AUTO_LAYOUT, mode: 'NONE' } },
                      },
                    ],
                    'Disable Auto Layout'
                  )
                }
              >
                {t('layout.disableAutoLayout')}
              </button>
            ) : (
              <button
                type="button"
                className="vec-btn vec-btn-outline vec-btn-sm"
                onClick={() => updateAutoLayout(DEFAULT_AUTO_LAYOUT)}
                data-testid="btn-enable-autolayout"
              >
                <Plus size={11} />
                <span>{t('layout.enableAutoLayout')}</span>
              </button>
            )}
          </div>

          {alEnabled && al && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div className="vec-grid-3">
                {(
                  [
                    ['HORIZONTAL', t('layout.modeHorizontal')],
                    ['VERTICAL', t('layout.modeVertical')],
                    ['WRAP', t('layout.modeWrap')],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    className={`vec-btn vec-btn-outline vec-btn-sm ${al.mode === mode ? 'is-active' : ''}`}
                    onClick={() => updateAutoLayout({ mode })}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="vec-grid-2">
                <select
                  className="vec-select"
                  aria-label={t('layout.primaryAxisAlign')}
                  value={al.primaryAxisAlignItems}
                  onChange={(e) =>
                    updateAutoLayout({
                      primaryAxisAlignItems: e.target
                        .value as AutoLayoutConfig['primaryAxisAlignItems'],
                    })
                  }
                >
                  <option value="MIN">{t('layout.alignStart')}</option>
                  <option value="CENTER">{t('layout.alignCenter')}</option>
                  <option value="MAX">{t('layout.alignEnd')}</option>
                  <option value="SPACE_BETWEEN">
                    {t('layout.alignSpaceBetween')}
                  </option>
                </select>
                <select
                  className="vec-select"
                  aria-label={t('layout.counterAxisAlign')}
                  value={al.counterAxisAlignItems}
                  onChange={(e) =>
                    updateAutoLayout({
                      counterAxisAlignItems: e.target
                        .value as AutoLayoutConfig['counterAxisAlignItems'],
                    })
                  }
                >
                  <option value="MIN">{t('layout.crossStart')}</option>
                  <option value="CENTER">{t('layout.crossCenter')}</option>
                  <option value="MAX">{t('layout.crossEnd')}</option>
                  <option value="BASELINE">{t('layout.crossBaseline')}</option>
                </select>
              </div>

              <div className="vec-grid-2">
                <NumericExprInput
                  label={t('layout.gap')}
                  min={0}
                  value={al.itemSpacing}
                  onCommit={(itemSpacing) =>
                    updateAutoLayout({ itemSpacing: Math.max(0, itemSpacing) })
                  }
                />
                <NumericExprInput
                  label={t('layout.wrapGap')}
                  min={0}
                  disabled={al.mode !== 'WRAP'}
                  value={al.counterAxisSpacing}
                  onCommit={(counterAxisSpacing) =>
                    updateAutoLayout({
                      counterAxisSpacing: Math.max(0, counterAxisSpacing),
                    })
                  }
                />
              </div>

              <div className="vec-grid-2">
                <NumericExprInput
                  label={t('layout.paddingTopShort')}
                  title={t('layout.paddingTop')}
                  min={0}
                  value={al.paddingTop}
                  onCommit={(paddingTop) => updateAutoLayout({ paddingTop })}
                />
                <NumericExprInput
                  label={t('layout.paddingRightShort')}
                  title={t('layout.paddingRight')}
                  min={0}
                  value={al.paddingRight}
                  onCommit={(paddingRight) => updateAutoLayout({ paddingRight })}
                />
                <NumericExprInput
                  label={t('layout.paddingBottomShort')}
                  title={t('layout.paddingBottom')}
                  min={0}
                  value={al.paddingBottom}
                  onCommit={(paddingBottom) =>
                    updateAutoLayout({ paddingBottom })
                  }
                />
                <NumericExprInput
                  label={t('layout.paddingLeftShort')}
                  title={t('layout.paddingLeft')}
                  min={0}
                  value={al.paddingLeft}
                  onCommit={(paddingLeft) => updateAutoLayout({ paddingLeft })}
                />
              </div>
            </div>
          )}
        </div>
      )}

      {/* Child Auto Layout Sizing & Positioning */}
      {(parentHasAutoLayout || container) && (
        <div className="vec-panel-section">
          <div className="vec-section-title">
            <span>{t('layout.sizing')}</span>
          </div>
          <div className="vec-grid-2" style={{ marginBottom: parentHasAutoLayout ? 6 : 0 }}>
            <select
              className="vec-select"
              aria-label={t('layout.sizingH')}
              value={node.layoutSizingHorizontal}
              onChange={(e) =>
                dispatchTx(
                  [
                    {
                      op: 'update_node',
                      nodeId: node.id,
                      patch: {
                        layoutSizingHorizontal: e.target
                          .value as SceneNode['layoutSizingHorizontal'],
                      },
                    },
                  ],
                  'Change Horizontal Sizing'
                )
              }
            >
              <option value="FIXED">
                {t('layout.sizingWPrefix')}: {t('layout.fixed')}
              </option>
              <option value="HUG">
                {t('layout.sizingWPrefix')}: {t('layout.hug')}
              </option>
              <option value="FILL">
                {t('layout.sizingWPrefix')}: {t('layout.fillContainer')}
              </option>
            </select>
            <select
              className="vec-select"
              aria-label={t('layout.sizingV')}
              value={node.layoutSizingVertical}
              onChange={(e) =>
                dispatchTx(
                  [
                    {
                      op: 'update_node',
                      nodeId: node.id,
                      patch: {
                        layoutSizingVertical: e.target
                          .value as SceneNode['layoutSizingVertical'],
                      },
                    },
                  ],
                  'Change Vertical Sizing'
                )
              }
            >
              <option value="FIXED">
                {t('layout.sizingHPrefix')}: {t('layout.fixed')}
              </option>
              <option value="HUG">
                {t('layout.sizingHPrefix')}: {t('layout.hug')}
              </option>
              <option value="FILL">
                {t('layout.sizingHPrefix')}: {t('layout.fillContainer')}
              </option>
            </select>
          </div>

          {parentHasAutoLayout && (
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
                checked={node.layoutPositioning === 'ABSOLUTE'}
                onChange={(e) =>
                  dispatchTx(
                    [
                      {
                        op: 'update_node',
                        nodeId: node.id,
                        patch: {
                          layoutPositioning: e.target.checked
                            ? 'ABSOLUTE'
                            : 'AUTO',
                        },
                      },
                    ],
                    'Toggle Absolute Positioning'
                  )
                }
              />
              <span>{t('layout.absolutePos')}</span>
            </label>
          )}
        </div>
      )}

      {/* Constraints 2D Cross-hair */}
      <div className="vec-panel-section" data-testid="constraints-panel">
        <div className="vec-section-title">
          <span>{t('layout.constraints')}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div
            className="vec-constraints-box"
            aria-label={t('layout.constraintsCrosshair')}
          >
            <div className="vec-constraints-inner" />
            {/* Left bar */}
            <button
              type="button"
              className={`vec-constraints-bar ${node.constraints.horizontal === 'LEFT' || node.constraints.horizontal === 'BOTH' ? 'is-active' : ''}`}
              style={{ left: 6, top: 30, width: 10, height: 3 }}
              title={t('layout.constraintLeft')}
              onClick={() =>
                updateConstraints({
                  horizontal:
                    node.constraints.horizontal === 'RIGHT' ? 'BOTH' : 'LEFT',
                })
              }
            />
            {/* Right bar */}
            <button
              type="button"
              className={`vec-constraints-bar ${node.constraints.horizontal === 'RIGHT' || node.constraints.horizontal === 'BOTH' ? 'is-active' : ''}`}
              style={{ right: 6, top: 30, width: 10, height: 3 }}
              title={t('layout.constraintRight')}
              onClick={() =>
                updateConstraints({
                  horizontal:
                    node.constraints.horizontal === 'LEFT' ? 'BOTH' : 'RIGHT',
                })
              }
            />
            {/* Top bar */}
            <button
              type="button"
              className={`vec-constraints-bar ${node.constraints.vertical === 'TOP' || node.constraints.vertical === 'BOTH' ? 'is-active' : ''}`}
              style={{ left: 30, top: 6, width: 3, height: 10 }}
              title={t('layout.constraintTop')}
              onClick={() =>
                updateConstraints({
                  vertical:
                    node.constraints.vertical === 'BOTTOM' ? 'BOTH' : 'TOP',
                })
              }
            />
            {/* Bottom bar */}
            <button
              type="button"
              className={`vec-constraints-bar ${node.constraints.vertical === 'BOTTOM' || node.constraints.vertical === 'BOTH' ? 'is-active' : ''}`}
              style={{ left: 30, bottom: 6, width: 3, height: 10 }}
              title={t('layout.constraintBottom')}
              onClick={() =>
                updateConstraints({
                  vertical:
                    node.constraints.vertical === 'TOP' ? 'BOTH' : 'BOTTOM',
                })
              }
            />
          </div>

          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <select
              className="vec-select"
              aria-label={t('layout.horizontalConstraint')}
              value={node.constraints.horizontal}
              onChange={(e) =>
                updateConstraints({
                  horizontal: e.target.value as ConstraintsSpec['horizontal'],
                })
              }
            >
              <option value="LEFT">{t('layout.constraintLeft')}</option>
              <option value="RIGHT">{t('layout.constraintRight')}</option>
              <option value="BOTH">{t('layout.constraintBoth')}</option>
              <option value="CENTER">{t('layout.constraintCenter')}</option>
              <option value="SCALE">{t('layout.constraintScale')}</option>
            </select>
            <select
              className="vec-select"
              aria-label={t('layout.verticalConstraint')}
              value={node.constraints.vertical}
              onChange={(e) =>
                updateConstraints({
                  vertical: e.target.value as ConstraintsSpec['vertical'],
                })
              }
            >
              <option value="TOP">{t('layout.constraintTop')}</option>
              <option value="BOTTOM">{t('layout.constraintBottom')}</option>
              <option value="BOTH">{t('layout.constraintBothV')}</option>
              <option value="CENTER">{t('layout.constraintCenter')}</option>
              <option value="SCALE">{t('layout.constraintScale')}</option>
            </select>
          </div>
        </div>
      </div>

      {/* Layout Grids (Containers) */}
      {container && (
        <div className="vec-panel-section" data-testid="layout-grids-panel">
          <div className="vec-section-title">
            <span>{t('layout.layoutGrids')}</span>
            <button
              type="button"
              className="vec-btn vec-btn-icon vec-btn-sm"
              title={t('layout.addGrid')}
              onClick={() =>
                updateLayoutGrids([
                  ...layoutGrids,
                  {
                    id: createNodeId(),
                    pattern: 'COLUMNS',
                    visible: true,
                    color: { r: 0.94, g: 0.27, b: 0.27, a: 0.14 },
                    sectionSize: 40,
                    gutterSize: 16,
                    offset: 24,
                    count: 12,
                    alignment: 'STRETCH',
                  },
                ])
              }
            >
              <Plus size={12} />
            </button>
          </div>

          {layoutGrids.map((g, idx) => (
            <div
              key={g.id}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 5,
                marginBottom: idx < layoutGrids.length - 1 ? 8 : 0,
                paddingBottom: idx < layoutGrids.length - 1 ? 8 : 0,
                borderBottom:
                  idx < layoutGrids.length - 1
                    ? '1px solid var(--border-hairline)'
                    : 'none',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <select
                  className="vec-select"
                  style={{ flex: 1 }}
                  value={g.pattern}
                  onChange={(e) => {
                    const next = [...layoutGrids];
                    next[idx] = {
                      ...g,
                      pattern: e.target.value as LayoutGrid['pattern'],
                    };
                    updateLayoutGrids(next);
                  }}
                >
                  <option value="COLUMNS">{t('layout.columns')}</option>
                  <option value="ROWS">{t('layout.rows')}</option>
                  <option value="GRID">{t('layout.grid')}</option>
                </select>
                <button
                  type="button"
                  className="vec-btn vec-btn-icon vec-btn-sm"
                  title={t('inspector.toggleVisibility')}
                  onClick={() => {
                    const next = [...layoutGrids];
                    next[idx] = { ...g, visible: !g.visible };
                    updateLayoutGrids(next);
                  }}
                >
                  {g.visible ? <Eye size={11} /> : <EyeOff size={11} />}
                </button>
                <button
                  type="button"
                  className="vec-btn vec-btn-icon vec-btn-sm"
                  title={t('layout.removeGrid')}
                  onClick={() =>
                    updateLayoutGrids(layoutGrids.filter((_, j) => j !== idx))
                  }
                >
                  <Trash2 size={11} />
                </button>
              </div>

              {g.pattern === 'GRID' ? (
                <NumericExprInput
                  label={t('layout.size')}
                  min={2}
                  value={g.sectionSize}
                  onCommit={(sectionSize) => {
                    const next = [...layoutGrids];
                    next[idx] = { ...g, sectionSize: Math.max(2, sectionSize) };
                    updateLayoutGrids(next);
                  }}
                />
              ) : (
                <div className="vec-grid-3">
                  <NumericExprInput
                    label={t('layout.count')}
                    min={1}
                    max={64}
                    precision={0}
                    value={g.count ?? 12}
                    onCommit={(count) => {
                      const next = [...layoutGrids];
                      next[idx] = {
                        ...g,
                        count: Math.max(1, Math.round(count)),
                      };
                      updateLayoutGrids(next);
                    }}
                  />
                  <NumericExprInput
                    label={t('layout.gutter')}
                    min={0}
                    value={g.gutterSize ?? 16}
                    onCommit={(gutterSize) => {
                      const next = [...layoutGrids];
                      next[idx] = { ...g, gutterSize: Math.max(0, gutterSize) };
                      updateLayoutGrids(next);
                    }}
                  />
                  <NumericExprInput
                    label={t('layout.margin')}
                    min={0}
                    value={g.offset ?? 0}
                    onCommit={(offset) => {
                      const next = [...layoutGrids];
                      next[idx] = { ...g, offset: Math.max(0, offset) };
                      updateLayoutGrids(next);
                    }}
                  />
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </>
  );
};
