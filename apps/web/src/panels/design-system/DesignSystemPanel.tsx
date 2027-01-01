import React, { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Component as ComponentIcon, Download, Plus, Unlink, RotateCcw, Upload } from 'lucide-react';
import {
  createNodeId,
  type ColorRGBA,
  type ComponentNode,
  type ComponentSetNode,
  type DesignVariable,
  type InstanceNode,
  type SceneNode,
  type VariableCollection,
} from '@vector/core-doc';
import { parseColor, rgbaToHex } from '@vector/effects';
import { LiveColorInput } from '../../components/LiveColorInput.js';
import { useEditorStore } from '../../store/editor-store.js';

export const DesignSystemPanel: React.FC<{
  mode: 'assets' | 'inspector';
  selectedNodes?: SceneNode[];
}> = ({ mode, selectedNodes = [] }) => {
  const { t } = useTranslation();
  const tokenFileRef = useRef<HTMLInputElement>(null);
  const [newVarName, setNewVarName] = useState('color/primary');
  const [newVarType, setNewVarType] = useState<'COLOR' | 'FLOAT' | 'STRING'>('COLOR');

  const docRevision = useEditorStore((s) => s.docRevision);
  const getActiveTab = useEditorStore((s) => s.getActiveTab);
  const platformBridge = useEditorStore((s) => s.platformBridge);
  const dispatchTx = useEditorStore((s) => s.dispatchTx);

  const createComponent = useEditorStore((s) => s.createComponent);
  const createComponentSetFromSelected = useEditorStore(
    (s) => s.createComponentSetFromSelected
  );
  const instantiateComponent = useEditorStore((s) => s.instantiateComponent);
  const setInstanceVariant = useEditorStore((s) => s.setInstanceVariant);
  const detachInstance = useEditorStore((s) => s.detachInstance);
  const resetInstanceOverrides = useEditorStore((s) => s.resetInstanceOverrides);
  const setVariableMode = useEditorStore((s) => s.setVariableMode);
  const upsertVariableCollection = useEditorStore(
    (s) => s.upsertVariableCollection
  );
  const upsertVariable = useEditorStore((s) => s.upsertVariable);
  const importDesignTokensJson = useEditorStore((s) => s.importDesignTokensJson);
  const exportDesignTokens = useEditorStore((s) => s.exportDesignTokens);

  void docRevision;
  const tab = getActiveTab();
  const doc = tab.store.getState();

  const components = doc.componentIds
    .map((id) => doc.nodes[id])
    .filter(
      (n): n is ComponentNode | ComponentSetNode =>
        Boolean(n && (n.type === 'COMPONENT' || n.type === 'COMPONENT_SET'))
    );
  const collections = Object.values(doc.variableCollections);
  const variables = Object.values(doc.variables);

  if (mode === 'inspector') {
    const primary = selectedNodes[0] ?? null;
    if (!primary) return null;

    const isInstance = primary.type === 'INSTANCE';
    const inst = isInstance ? (primary as InstanceNode) : null;
    const master = inst ? doc.nodes[inst.componentId] : null;
    const masterSet =
      master && master.parentId && doc.nodes[master.parentId]?.type === 'COMPONENT_SET'
        ? (doc.nodes[master.parentId] as ComponentSetNode)
        : null;

    const canSwitchModes =
      collections.length > 0 &&
      (primary.type === 'FRAME' || primary.type === 'SECTION' || isInstance);

    if (!isInstance && !canSwitchModes) return null;

    return (
      <>
        {inst && (
          <div className="vec-panel-section" data-testid="instance-inspector">
            <div className="vec-section-title">
              <span>{t('designSystem.instanceOf')}: {master?.name ?? '—'}</span>
            </div>

            {masterSet?.variantAxes &&
              Object.entries(masterSet.variantAxes).map(([axis, opts]) => (
                <div
                  key={axis}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    marginBottom: 6,
                  }}
                >
                  <span style={{ fontSize: 10, color: 'var(--text-secondary)', minWidth: 52 }}>
                    {axis}
                  </span>
                  <select
                    className="vec-select"
                    value={inst.variantValues?.[axis] ?? opts[0] ?? ''}
                    onChange={(e) =>
                      setInstanceVariant(inst.id, {
                        ...(inst.variantValues ?? {}),
                        [axis]: e.target.value,
                      })
                    }
                  >
                    {opts.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                </div>
              ))}

            <div className="vec-grid-2">
              <button
                type="button"
                className="vec-btn vec-btn-outline vec-btn-sm"
                onClick={() => resetInstanceOverrides(inst.id)}
              >
                <RotateCcw size={11} />
                <span>{t('designSystem.resetOverrides')}</span>
              </button>
              <button
                type="button"
                className="vec-btn vec-btn-outline vec-btn-sm"
                onClick={() => detachInstance(inst.id)}
              >
                <Unlink size={11} />
                <span>{t('designSystem.detachInstance')}</span>
              </button>
            </div>
          </div>
        )}

        {canSwitchModes && (
          <div className="vec-panel-section">
            <div className="vec-section-title">
              <span>{t('designSystem.activeMode')}</span>
            </div>
            {collections.map((col) => {
              const modeOverrides = (
                primary as { modeOverrides?: Record<string, string> }
              ).modeOverrides;
              const currentMode = modeOverrides?.[col.id] ?? col.defaultModeId;
              return (
                <div
                  key={col.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    marginBottom: 4,
                  }}
                >
                  <span style={{ fontSize: 10, color: 'var(--text-secondary)', minWidth: 64 }}>
                    {col.name}
                  </span>
                  <select
                    className="vec-select"
                    value={currentMode}
                    onChange={(e) =>
                      setVariableMode(primary.id, col.id, e.target.value)
                    }
                  >
                    {col.modes.map((m) => (
                      <option key={m.modeId} value={m.modeId}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </div>
              );
            })}
          </div>
        )}
      </>
    );
  }

  // 'assets' mode (LeftDock)
  const selectedCompsCount = selectedNodes.filter(
    (n) => n.type === 'COMPONENT'
  ).length;

  const ensureDefaultCollection = (): VariableCollection => {
    if (collections.length > 0) return collections[0]!;
    const col: VariableCollection = {
      id: createNodeId(),
      name: 'Theme',
      modes: [
        { modeId: 'mode_light', name: 'Light' },
        { modeId: 'mode_dark', name: 'Dark' },
      ],
      defaultModeId: 'mode_light',
    };
    upsertVariableCollection(col);
    return col;
  };

  const handleAddVariable = () => {
    const col = ensureDefaultCollection();
    const valuesByMode: Record<string, ColorRGBA | number | string> = {};
    for (let i = 0; i < col.modes.length; i += 1) {
      const m = col.modes[i]!;
      if (newVarType === 'COLOR') {
        valuesByMode[m.modeId] =
          i === 0
            ? { r: 0.23, g: 0.51, b: 0.96, a: 1 }
            : { r: 0.38, g: 0.65, b: 0.98, a: 1 };
      } else if (newVarType === 'FLOAT') {
        valuesByMode[m.modeId] = i === 0 ? 12 : 16;
      } else {
        valuesByMode[m.modeId] = 'Value';
      }
    }
    const variable: DesignVariable = {
      id: createNodeId(),
      collectionId: col.id,
      name: newVarName.trim() || 'token',
      resolvedType: newVarType,
      scopes: ['ALL'],
      valuesByMode,
    };
    upsertVariable(variable);
  };

  return (
    <div
      className="vec-scroll"
      style={{ flex: '1 1 auto', display: 'flex', flexDirection: 'column' }}
      data-testid="design-system-assets"
    >
      {/* Components Section */}
      <div className="vec-panel-section">
        <div className="vec-section-title">
          <span>{t('designSystem.components')}</span>
          <button
            type="button"
            className="vec-btn vec-btn-outline vec-btn-sm"
            disabled={tab.selection.length !== 1}
            onClick={() => createComponent()}
            data-testid="btn-create-component"
          >
            <Plus size={11} />
            <span>{t('designSystem.createComponent')}</span>
          </button>
        </div>

        {selectedCompsCount >= 2 && (
          <button
            type="button"
            className="vec-btn vec-btn-outline vec-btn-sm"
            style={{ width: '100%', marginBottom: 6 }}
            onClick={() => createComponentSetFromSelected()}
          >
            {t('designSystem.createVariantSet')}
          </button>
        )}

        {components.length === 0 ? (
          <div style={{ fontSize: 10, color: 'var(--text-muted)', padding: '4px 0' }}>
            {t('designSystem.noComponents')}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {components.map((comp) => (
              <div
                key={comp.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                  padding: '3px 6px',
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border-hairline)',
                  borderRadius: 'var(--radius-xs)',
                }}
              >
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    fontSize: 11,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  <ComponentIcon size={11} color="var(--accent)" />
                  <span>{comp.name}</span>
                </span>
                <button
                  type="button"
                  className="vec-btn vec-btn-outline vec-btn-sm"
                  onClick={() => instantiateComponent(comp.id)}
                  data-testid={`btn-instantiate-${comp.id}`}
                >
                  {t('designSystem.instantiate')}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Variables & Modes Section */}
      <div className="vec-panel-section">
        <div className="vec-section-title">
          <span>{t('designSystem.variables')}</span>
          <button
            type="button"
            className="vec-btn vec-btn-outline vec-btn-sm"
            onClick={() => {
              const col: VariableCollection = {
                id: createNodeId(),
                name: `Collection ${collections.length + 1}`,
                modes: [
                  { modeId: createNodeId(), name: 'Light' },
                  { modeId: createNodeId(), name: 'Dark' },
                ],
                defaultModeId: '',
              };
              col.defaultModeId = col.modes[0]!.modeId;
              upsertVariableCollection(col);
            }}
          >
            <Plus size={11} />
            <span>{t('designSystem.addCollection')}</span>
          </button>
        </div>

        {/* Active Page Mode Switchers */}
        {collections.map((col) => {
          const activePage = doc.nodes[tab.activePageId];
          const curMode =
            (activePage?.type === 'PAGE'
              ? activePage.modeOverrides?.[col.id]
              : undefined) ?? col.defaultModeId;
          return (
            <div
              key={col.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 4,
                marginBottom: 6,
              }}
            >
              <span style={{ fontSize: 10, color: 'var(--text-secondary)', minWidth: 50 }}>
                {col.name}
              </span>
              <select
                className="vec-select"
                style={{ flex: 1 }}
                value={curMode}
                onChange={(e) =>
                  setVariableMode(tab.activePageId, col.id, e.target.value)
                }
              >
                {col.modes.map((m) => (
                  <option key={m.modeId} value={m.modeId}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>
          );
        })}

        {/* Add Variable Row */}
        <div style={{ display: 'flex', gap: 4, marginBottom: 8 }}>
          <div className="vec-input-box" style={{ flex: 1 }}>
            <input
              className="vec-input"
              value={newVarName}
              onChange={(e) => setNewVarName(e.target.value)}
              placeholder={t('designSystem.varName')}
            />
          </div>
          <select
            className="vec-select"
            style={{ width: 72 }}
            aria-label={t('designSystem.varType')}
            value={newVarType}
            onChange={(e) =>
              setNewVarType(e.target.value as 'COLOR' | 'FLOAT' | 'STRING')
            }
          >
            <option value="COLOR">{t('designSystem.varTypeColor')}</option>
            <option value="FLOAT">{t('designSystem.varTypeFloat')}</option>
            <option value="STRING">{t('designSystem.varTypeString')}</option>
          </select>
          <button
            type="button"
            className="vec-btn vec-btn-outline vec-btn-icon vec-btn-sm"
            title={t('designSystem.addVariable')}
            onClick={handleAddVariable}
            data-testid="btn-add-variable"
          >
            <Plus size={12} />
          </button>
        </div>

        {/* Variable List */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {variables.map((v) => {
            const col = doc.variableCollections[v.collectionId];
            const modes = col?.modes ?? [];
            const activePage = doc.nodes[tab.activePageId];
            const activeModeId =
              (activePage?.type === 'PAGE'
                ? activePage.modeOverrides?.[v.collectionId]
                : undefined) ??
              col?.defaultModeId ??
              modes[0]?.modeId ??
              Object.keys(v.valuesByMode)[0];
            const val = activeModeId ? v.valuesByMode[activeModeId] : undefined;

            return (
              <div
                key={v.id}
                style={{
                  padding: 5,
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border-hairline)',
                  borderRadius: 'var(--radius-xs)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 4,
                  }}
                >
                  <span style={{ fontSize: 11, fontWeight: 500 }}>{v.name}</span>
                  {v.resolvedType === 'COLOR' && tab.selection.length === 1 && (
                    <button
                      type="button"
                      className="vec-btn vec-btn-outline vec-btn-sm"
                      style={{ height: 18, fontSize: 9 }}
                      onClick={() => {
                        const target = doc.nodes[tab.selection[0]!];
                        if (!target) return;
                        const firstFill = target.fills[0];
                        const nextColor: ColorRGBA =
                          val && typeof val === 'object' && 'r' in val
                            ? (val as ColorRGBA)
                            : { r: 0.23, g: 0.51, b: 0.96, a: 1 };
                        const nextFill =
                          firstFill && firstFill.type === 'SOLID'
                            ? {
                                ...firstFill,
                                color: nextColor,
                                boundVariableId: v.id,
                              }
                            : {
                                id: createNodeId(),
                                type: 'SOLID' as const,
                                visible: true,
                                opacity: 1,
                                blendMode: 'NORMAL' as const,
                                color: nextColor,
                                boundVariableId: v.id,
                              };
                        const nextFills =
                          target.fills.length > 0
                            ? [nextFill, ...target.fills.slice(1)]
                            : [nextFill];
                        dispatchTx(
                          [
                            {
                              op: 'update_node',
                              nodeId: target.id,
                              patch: {
                                fills: nextFills,
                                boundVariables: {
                                  ...(target.boundVariables ?? {}),
                                  fill: {
                                    type: 'VARIABLE_ALIAS',
                                    variableId: v.id,
                                  },
                                },
                              },
                            },
                          ],
                          'Bind Fill Variable'
                        );
                      }}
                    >
                      {t('designSystem.bindFill')}
                    </button>
                  )}
                </div>

                {v.resolvedType === 'COLOR' &&
                  activeModeId &&
                  val &&
                  typeof val === 'object' &&
                  'r' in val && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <LiveColorInput
                        value={rgbaToHex(val as ColorRGBA, false)}
                        onCommit={(nextHex) => {
                          const parsed = parseColor(nextHex);
                          if (!parsed) return;
                          upsertVariable({
                            ...v,
                            valuesByMode: {
                              ...v.valuesByMode,
                              [activeModeId]: parsed,
                            },
                          });
                        }}
                        style={{
                          width: 20,
                          height: 20,
                          padding: 0,
                          border: '1px solid var(--border-hairline)',
                          background: 'transparent',
                          cursor: 'pointer',
                        }}
                      />
                      <span
                        className="tabular-nums"
                        style={{ fontSize: 10, color: 'var(--text-secondary)' }}
                      >
                        {rgbaToHex(val as ColorRGBA, false)}
                      </span>
                    </div>
                  )}

                {v.resolvedType === 'FLOAT' &&
                  activeModeId &&
                  typeof val === 'number' && (
                    <div className="vec-input-box">
                      <input
                        className="vec-input tabular-nums"
                        type="number"
                        value={val}
                        onChange={(e) => {
                          const n = Number(e.target.value);
                          if (!Number.isFinite(n)) return;
                          upsertVariable({
                            ...v,
                            valuesByMode: {
                              ...v.valuesByMode,
                              [activeModeId]: n,
                            },
                          });
                        }}
                      />
                    </div>
                  )}

                {v.resolvedType === 'STRING' &&
                  activeModeId &&
                  typeof val === 'string' && (
                    <div className="vec-input-box">
                      <input
                        className="vec-input"
                        value={val}
                        onChange={(e) =>
                          upsertVariable({
                            ...v,
                            valuesByMode: {
                              ...v.valuesByMode,
                              [activeModeId]: e.target.value,
                            },
                          })
                        }
                      />
                    </div>
                  )}
              </div>
            );
          })}
        </div>
      </div>

      {/* W3C Design Tokens Import / Export */}
      <div className="vec-panel-section">
        <div className="vec-section-title">
          <span>{t('designSystem.tokensTitle')}</span>
        </div>
        <input
          ref={tokenFileRef}
          type="file"
          accept=".json,application/json"
          style={{ display: 'none' }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            void file.text().then((txt) => {
              try {
                const parsed = JSON.parse(txt) as Record<string, unknown>;
                importDesignTokensJson(parsed);
              } catch {
                useEditorStore.setState({
                  lastError: t('designSystem.invalidTokensJson'),
                });
              }
            });
            e.target.value = '';
          }}
        />
        <div className="vec-grid-2">
          <button
            type="button"
            className="vec-btn vec-btn-outline vec-btn-sm"
            onClick={() => tokenFileRef.current?.click()}
          >
            <Upload size={11} />
            <span>{t('designSystem.importTokens')}</span>
          </button>
          <button
            type="button"
            className="vec-btn vec-btn-outline vec-btn-sm"
            onClick={() => {
              const json = exportDesignTokens();
              void platformBridge.exportFile(
                'design-tokens.json',
                JSON.stringify(json, null, 2),
                'application/json'
              );
            }}
          >
            <Download size={11} />
            <span>{t('designSystem.exportTokens')}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
