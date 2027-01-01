import React, { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Dices,
  Download,
  Lock,
  Plus,
  Search,
  Sparkles,
  Unlock,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import type { GeneratorType, ProceduralNode } from '@vector/core-doc';
import {
  getGeneratorCatalog,
  getGeneratorDefaultParams,
  getGeneratorSpec,
  type GeneratorCategory,
  type GeneratorParamSchema,
} from '@vector/procedural';
import { NumericExprInput } from '../../components/NumericExprInput.js';
import { LiveColorInput } from '../../components/LiveColorInput.js';
import { useEditorStore } from '../../store/editor-store.js';

type CatFilter = 'ALL' | GeneratorCategory;

function colorToHex(val: unknown): string {
  if (typeof val === 'string' && /^#[0-9a-f]{6}/i.test(val)) {
    return val.slice(0, 7);
  }
  if (val && typeof val === 'object') {
    const c = val as { r?: number; g?: number; b?: number };
    const toHex = (n: number) =>
      Math.max(0, Math.min(255, Math.round((n ?? 0) * 255)))
        .toString(16)
        .padStart(2, '0');
    return `#${toHex(c.r ?? 0)}${toHex(c.g ?? 0)}${toHex(c.b ?? 0)}`;
  }
  return '#3b82f6';
}

export const ProceduralPanel: React.FC = () => {
  const { t } = useTranslation();
  const showProceduralPanel = useEditorStore((s) => s.showProceduralPanel);
  const setShowProceduralPanel = useEditorStore((s) => s.setShowProceduralPanel);
  const setShowExplorationModal = useEditorStore((s) => s.setShowExplorationModal);
  const locale = useEditorStore((s) => s.locale);
  const docRevision = useEditorStore((s) => s.docRevision);
  const getActiveTab = useEditorStore((s) => s.getActiveTab);
  const dispatchTx = useEditorStore((s) => s.dispatchTx);
  const createProceduralLayer = useEditorStore((s) => s.createProceduralLayer);
  const updateProceduralParams = useEditorStore((s) => s.updateProceduralParams);
  const convertProceduralOrGraphToLayers = useEditorStore(
    (s) => s.convertProceduralOrGraphToLayers
  );

  const [query, setQuery] = useState('');
  const [catFilter, setCatFilter] = useState<CatFilter>('ALL');
  const [draftType, setDraftType] = useState<GeneratorType>('radialArray');
  const [draftSeed, setDraftSeed] = useState(1337);
  const [draftParams, setDraftParams] = useState<Record<string, unknown>>(() =>
    getGeneratorDefaultParams('radialArray')
  );
  const [draftLockSeed, setDraftLockSeed] = useState(false);
  const [keepInstance, setKeepInstance] = useState(false);
  const importInputRef = useRef<HTMLInputElement>(null);

  void docRevision;
  const tab = getActiveTab();
  const doc = tab.store.getState();
  const selectedNode =
    tab.selection.length === 1 ? doc.nodes[tab.selection[0]!] : undefined;
  const activeProcNode: ProceduralNode | null =
    selectedNode?.type === 'PROCEDURAL' ? (selectedNode as ProceduralNode) : null;

  const langKey = locale === 'zh-CN' ? 'zh-CN' : 'en-US';
  const catalog = useMemo(() => getGeneratorCatalog(), []);

  const filteredCatalog = useMemo(() => {
    const q = query.trim().toLowerCase();
    return catalog.filter((entry) => {
      if (catFilter !== 'ALL' && entry.category !== catFilter) return false;
      if (!q) return true;
      return (
        entry.type.toLowerCase().includes(q) ||
        entry.labels['zh-CN'].toLowerCase().includes(q) ||
        entry.labels['en-US'].toLowerCase().includes(q) ||
        entry.description[langKey].toLowerCase().includes(q)
      );
    });
  }, [catalog, catFilter, query, langKey]);

  if (!showProceduralPanel) return null;

  const effectiveType = activeProcNode ? activeProcNode.generatorType : draftType;
  const spec = getGeneratorSpec(effectiveType);
  const effectiveParams: Record<string, unknown> = {
    ...getGeneratorDefaultParams(effectiveType),
    ...(activeProcNode ? activeProcNode.params : draftParams),
  };
  const effectiveSeed = activeProcNode ? activeProcNode.seed : draftSeed;
  const effectiveLockSeed = activeProcNode
    ? activeProcNode.lockSeed
    : draftLockSeed;

  const selectGenerator = (type: GeneratorType) => {
    const defaults = getGeneratorDefaultParams(type);
    setDraftType(type);
    setDraftParams(defaults);
    if (activeProcNode) {
      dispatchTx(
        [
          {
            op: 'update_node',
            nodeId: activeProcNode.id,
            patch: {
              generatorType: type,
              params: defaults,
            },
          },
        ],
        `Switch Generator (${type})`
      );
    }
  };

  const commitParams = (
    nextParams: Record<string, unknown>,
    nextSeed = effectiveSeed,
    nextLock = effectiveLockSeed
  ) => {
    if (activeProcNode) {
      updateProceduralParams(activeProcNode.id, nextParams, nextSeed, nextLock);
    } else {
      setDraftParams(nextParams);
      setDraftSeed(nextSeed);
      setDraftLockSeed(nextLock);
    }
  };

  const randomizeSeed = () => {
    if (effectiveLockSeed) return;
    const nextSeed = Math.floor(Math.random() * 99999) + 1;
    commitParams(effectiveParams, nextSeed, effectiveLockSeed);
  };

  const handleExportJson = () => {
    const payload = {
      generatorType: effectiveType,
      seed: effectiveSeed,
      lockSeed: effectiveLockSeed,
      params: effectiveParams,
      size: activeProcNode?.size ?? { width: 480, height: 480 },
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${effectiveType}-${effectiveSeed}.procedural.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as {
        generatorType?: GeneratorType;
        seed?: number;
        lockSeed?: boolean;
        params?: Record<string, unknown>;
        size?: { width: number; height: number };
      };
      const genType = parsed.generatorType ?? effectiveType;
      if (!getGeneratorSpec(genType)) return;
      const merged = {
        ...getGeneratorDefaultParams(genType),
        ...(parsed.params ?? {}),
      };
      const seed = typeof parsed.seed === 'number' ? parsed.seed : effectiveSeed;
      if (activeProcNode) {
        updateProceduralParams(
          activeProcNode.id,
          merged,
          seed,
          parsed.lockSeed,
          parsed.size
        );
      } else {
        createProceduralLayer(genType, {
          seed,
          params: merged,
          lockSeed: parsed.lockSeed,
          size: parsed.size,
        });
      }
    } catch {
      useEditorStore.setState({ lastError: t('procedural.invalidJson') });
    }
  };

  const renderParamControl = (p: GeneratorParamSchema) => {
    const val = effectiveParams[p.key] ?? p.default;
    const label = p.label[langKey];

    if (p.type === 'boolean') {
      return (
        <label
          key={p.key}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: 11,
            padding: '3px 0',
            cursor: 'pointer',
          }}
        >
          <span style={{ color: 'var(--text-secondary)' }}>{label}</span>
          <input
            type="checkbox"
            checked={Boolean(val)}
            onChange={(e) =>
              commitParams({ ...effectiveParams, [p.key]: e.target.checked })
            }
          />
        </label>
      );
    }

    if (p.type === 'select' && p.options) {
      return (
        <div key={p.key} className="vec-slider-row">
          <div className="vec-slider-head">
            <span>{label}</span>
          </div>
          <select
            className="vec-select"
            value={String(val)}
            onChange={(e) =>
              commitParams({ ...effectiveParams, [p.key]: e.target.value })
            }
          >
            {p.options.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label[langKey]}
              </option>
            ))}
          </select>
        </div>
      );
    }

    if (p.type === 'color') {
      return (
        <div key={p.key} className="vec-slider-head" style={{ padding: '3px 0' }}>
          <span>{label}</span>
          <LiveColorInput
            ariaLabel={label}
            value={colorToHex(val)}
            onCommit={(nextHex) =>
              commitParams({ ...effectiveParams, [p.key]: nextHex })
            }
          />
        </div>
      );
    }

    if (p.type === 'string') {
      return (
        <div key={p.key} className="vec-slider-row">
          <div className="vec-slider-head">
            <span>{label}</span>
          </div>
          <input
            className="vec-input"
            value={String(val ?? '')}
            onChange={(e) =>
              commitParams({ ...effectiveParams, [p.key]: e.target.value })
            }
          />
        </div>
      );
    }

    const numVal = typeof val === 'number' ? val : Number(p.default ?? 0);
    const min = p.min ?? 0;
    const max = p.max ?? 100;
    const step = p.step ?? (p.type === 'integer' ? 1 : 0.05);

    return (
      <div key={p.key} className="vec-slider-row">
        <div className="vec-slider-head">
          <span>{label}</span>
          <span className="tabular-nums" style={{ fontFamily: 'var(--font-mono)' }}>
            {Number.isInteger(step) ? Math.round(numVal) : numVal.toFixed(2)}
          </span>
        </div>
        <input
          type="range"
          className="vec-slider"
          min={min}
          max={max}
          step={step}
          value={numVal}
          onChange={(e) => {
            const raw = Number(e.target.value);
            const next = p.type === 'integer' ? Math.round(raw) : raw;
            commitParams({ ...effectiveParams, [p.key]: next });
          }}
        />
      </div>
    );
  };

  return (
    <aside className="vec-proc-panel" data-testid="procedural-panel">
      <div className="vec-panel-header">
        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <Wand2 size={13} />
          {t('procedural.title')}
        </span>
        <button
          type="button"
          className="vec-btn vec-btn-icon vec-btn-sm"
          onClick={() => setShowProceduralPanel(false)}
          aria-label={t('actions.close')}
          title={t('actions.close')}
        >
          <X size={13} />
        </button>
      </div>

      {/* Search + Category Filter */}
      <div className="vec-panel-section" style={{ paddingBottom: 8 }}>
        <div className="vec-search-wrap" style={{ marginBottom: 6 }}>
          <Search size={12} color="var(--text-muted)" />
          <input
            className="vec-search-input"
            placeholder={t('procedural.searchPlaceholder')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            data-testid="procedural-search-input"
          />
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {(
            [
              ['ALL', 'procedural.catAll'],
              ['GEOMETRY', 'procedural.catGeometry'],
              ['GRADIENT', 'procedural.catGradient'],
              ['FLOW', 'procedural.catFlow'],
            ] as const
          ).map(([cat, labelKey]) => (
            <button
              key={cat}
              type="button"
              className={`vec-btn vec-btn-outline vec-btn-sm ${catFilter === cat ? 'is-active' : ''}`}
              onClick={() => setCatFilter(cat)}
            >
              {t(labelKey)}
            </button>
          ))}
        </div>
      </div>

      {/* Generator Catalog List */}
      <div className="vec-proc-catalog">
        {filteredCatalog.length === 0 ? (
          <div style={{ padding: 10, fontSize: 11, color: 'var(--text-muted)' }}>
            {t('procedural.noMatches')}
          </div>
        ) : (
          filteredCatalog.map((entry) => {
            const active = entry.type === effectiveType;
            return (
              <button
                key={entry.type}
                type="button"
                className={`vec-proc-item ${active ? 'is-active' : ''}`}
                title={entry.description[langKey]}
                onClick={() => selectGenerator(entry.type)}
                data-testid={`proc-gen-${entry.type}`}
              >
                <span style={{ fontWeight: active ? 600 : 400 }}>
                  {entry.labels[langKey]}
                </span>
                <span className="vec-badge">
                  {t(`procedural.catBadge.${entry.category}`, {
                    defaultValue: entry.category,
                  })}
                </span>
              </button>
            );
          })
        )}
      </div>

      {/* Parameters & Controls */}
      <div className="vec-panel-scroll" style={{ padding: 10 }}>
        {spec && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div>
              <div style={{ fontSize: 11, fontWeight: 600 }}>
                {spec.labels[langKey]}
              </div>
              <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 2 }}>
                {spec.description[langKey]}
              </div>
            </div>

            {!activeProcNode && (
              <button
                type="button"
                className="vec-btn vec-btn-primary"
                onClick={() =>
                  createProceduralLayer(draftType, {
                    seed: draftSeed,
                    params: draftParams,
                    lockSeed: draftLockSeed,
                  })
                }
                data-testid="btn-add-procedural"
              >
                <Plus size={13} />
                <span>{t('procedural.addLayer')}</span>
              </button>
            )}

            {/* Presets */}
            {spec.presets.length > 0 && (
              <div>
                <div className="vec-section-title">
                  <span>{t('procedural.presets')}</span>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {spec.presets.map((pr) => (
                    <button
                      key={pr.id}
                      type="button"
                      className="vec-btn vec-btn-outline vec-btn-sm"
                      onClick={() =>
                        commitParams(
                          {
                            ...getGeneratorDefaultParams(effectiveType),
                            ...pr.params,
                          },
                          pr.seed ?? effectiveSeed,
                          effectiveLockSeed
                        )
                      }
                    >
                      {pr.name[langKey]}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Seed & Lock */}
            <div>
              <div className="vec-section-title">
                <span>{t('procedural.seed')}</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <div style={{ flex: 1 }}>
                  <NumericExprInput
                    label="#"
                    precision={0}
                    value={effectiveSeed}
                    onCommit={(seed) =>
                      commitParams(effectiveParams, Math.round(seed), effectiveLockSeed)
                    }
                  />
                </div>
                <button
                  type="button"
                  className="vec-btn vec-btn-outline vec-btn-icon"
                  title={t('procedural.randomizeSeed')}
                  disabled={effectiveLockSeed}
                  onClick={randomizeSeed}
                  data-testid="btn-proc-randomize-seed"
                >
                  <Dices size={13} />
                </button>
                <button
                  type="button"
                  className={`vec-btn vec-btn-outline vec-btn-icon ${effectiveLockSeed ? 'is-active' : ''}`}
                  title={t('procedural.lockSeed')}
                  onClick={() =>
                    commitParams(effectiveParams, effectiveSeed, !effectiveLockSeed)
                  }
                >
                  {effectiveLockSeed ? <Lock size={13} /> : <Unlock size={13} />}
                </button>
              </div>
            </div>

            {/* Active Bounds if node exists */}
            {activeProcNode && (
              <div>
                <div className="vec-section-title">
                  <span>{t('procedural.dimensions')}</span>
                </div>
                <div className="vec-grid-2">
                  <NumericExprInput
                    label={t('inspector.w')}
                    title={t('inspector.widthTooltip')}
                    min={16}
                    value={activeProcNode.size.width}
                    onCommit={(w) =>
                      updateProceduralParams(
                        activeProcNode.id,
                        effectiveParams,
                        effectiveSeed,
                        effectiveLockSeed,
                        { width: Math.max(16, w), height: activeProcNode.size.height }
                      )
                    }
                  />
                  <NumericExprInput
                    label={t('inspector.h')}
                    title={t('inspector.heightTooltip')}
                    min={16}
                    value={activeProcNode.size.height}
                    onCommit={(h) =>
                      updateProceduralParams(
                        activeProcNode.id,
                        effectiveParams,
                        effectiveSeed,
                        effectiveLockSeed,
                        { width: activeProcNode.size.width, height: Math.max(16, h) }
                      )
                    }
                  />
                </div>
              </div>
            )}

            {/* Dynamic Parameter Inputs */}
            <div>
              <div className="vec-section-title">
                <span>{t('procedural.params')}</span>
              </div>
              {spec.paramsSchema.map(renderParamControl)}
            </div>

            {/* Convert / Explore / JSON IO */}
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                paddingTop: 6,
                borderTop: '1px solid var(--border-hairline)',
              }}
            >
              {activeProcNode && (
                <>
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 10,
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={keepInstance}
                      onChange={(e) => setKeepInstance(e.target.checked)}
                    />
                    <span>{t('procedural.keepInstance')}</span>
                  </label>
                  <button
                    type="button"
                    className="vec-btn vec-btn-primary"
                    onClick={() =>
                      void convertProceduralOrGraphToLayers(
                        activeProcNode.id,
                        keepInstance
                      )
                    }
                    data-testid="btn-proc-convert"
                  >
                    <span>{t('procedural.convertToLayers')}</span>
                  </button>
                </>
              )}

              <button
                type="button"
                className="vec-btn vec-btn-outline"
                onClick={() => setShowExplorationModal(true)}
                data-testid="btn-proc-explore"
              >
                <Sparkles size={12} />
                <span>{t('procedural.openExploration')}</span>
              </button>

              <div className="vec-grid-2">
                <button
                  type="button"
                  className="vec-btn vec-btn-outline"
                  onClick={handleExportJson}
                >
                  <Download size={12} />
                  <span>{t('procedural.exportJson')}</span>
                </button>
                <button
                  type="button"
                  className="vec-btn vec-btn-outline"
                  onClick={() => importInputRef.current?.click()}
                >
                  <Upload size={12} />
                  <span>{t('procedural.importJson')}</span>
                </button>
                <input
                  ref={importInputRef}
                  type="file"
                  accept=".json,application/json"
                  style={{ display: 'none' }}
                  onChange={(e) => void handleImportJson(e)}
                />
              </div>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
