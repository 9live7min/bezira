import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Download,
  Heart,
  Layers,
  Plus,
  Shuffle,
  Sliders,
  Sparkles,
  X,
} from 'lucide-react';
import {
  cloneDocument,
  createEmptyDocument,
  createNodeId,
  type GeneratorType,
  type NodeGraphNode,
  type ProceduralNode,
} from '@vector/core-doc';
import { exportNodesToSvg } from '@vector/io';
import {
  interpolateExplorationVariations,
  mutateExplorationVariation,
  runLocalExplorationBatch,
  type ExplorationMode,
  type ExplorationRange,
  type ExplorationTarget,
  type ExplorationVariation,
} from '@vector/node-graph';
import {
  getGeneratorCatalog,
  getGeneratorDefaultParams,
  getGeneratorSpec,
} from '@vector/procedural';
import {
  renderDocumentToContext,
  type CanvasRenderContext,
} from '@vector/renderer';
import { NumericExprInput } from '../../components/NumericExprInput.js';
import { useEditorStore } from '../../store/editor-store.js';

function buildVariationPreviewDoc(variation: ExplorationVariation) {
  const doc = createEmptyDocument('Preview');
  const pageId = doc.activePageId;
  const page = doc.nodes[pageId]!;
  const rootIds: string[] = [];
  for (let i = 0; i < variation.nodes.length; i += 1) {
    const child = cloneDocument(variation.nodes[i]!);
    const id = child.id || `var_${i}`;
    child.id = id;
    child.parentId = pageId;
    doc.nodes[id] = child;
    page.childIds.push(id);
    rootIds.push(id);
  }
  return { doc, pageId, rootIds };
}

const VariationThumb: React.FC<{
  variation: ExplorationVariation;
  size?: number;
}> = ({ variation, size = 160 }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const { doc, pageId } = buildVariationPreviewDoc(variation);
    const bounds = variation.summary.bounds;
    const pad = Math.max(12, Math.max(bounds.width, bounds.height) * 0.08);
    const targetRect = {
      x: bounds.x - pad,
      y: bounds.y - pad,
      width: Math.max(16, bounds.width + pad * 2),
      height: Math.max(16, bounds.height + pad * 2),
    };

    renderDocumentToContext(ctx as unknown as CanvasRenderContext, doc, {
      pageId,
      width: size,
      height: size,
      devicePixelRatio: dpr,
      targetRect,
      showGrid: false,
      showLayoutGrids: false,
      showGuides: false,
      showArtboardTitles: false,
      background: 'transparent',
    });
  }, [variation, size]);

  return (
    <canvas
      ref={canvasRef}
      className="vec-explore-thumb"
      style={{ width: '100%', height: 'auto' }}
    />
  );
};

export const ExplorationModal: React.FC = () => {
  const { t } = useTranslation();
  const showExplorationModal = useEditorStore((s) => s.showExplorationModal);
  const setShowExplorationModal = useEditorStore(
    (s) => s.setShowExplorationModal
  );
  const locale = useEditorStore((s) => s.locale);
  const docRevision = useEditorStore((s) => s.docRevision);
  const getActiveTab = useEditorStore((s) => s.getActiveTab);
  const insertExplorationVariation = useEditorStore(
    (s) => s.insertExplorationVariation
  );

  const [sourceMode, setSourceMode] = useState<'SELECTION' | 'GENERATOR'>(
    'GENERATOR'
  );
  const [generatorType, setGeneratorType] =
    useState<GeneratorType>('radialArray');
  const [samplingMode, setSamplingMode] =
    useState<ExplorationMode>('LATIN_HYPERCUBE');
  const [count, setCount] = useState(9);
  const [seedStart, setSeedStart] = useState(1337);
  const [ranges, setRanges] = useState<ExplorationRange[]>([]);
  const [variations, setVariations] = useState<ExplorationVariation[]>([]);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [blendRatio, setBlendRatio] = useState(0.5);
  const [running, setRunning] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!showExplorationModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setShowExplorationModal(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showExplorationModal, setShowExplorationModal]);

  void docRevision;
  const tab = getActiveTab();
  const doc = tab.store.getState();
  const selectedNode =
    tab.selection.length === 1 ? doc.nodes[tab.selection[0]!] : undefined;
  const activeGenNode =
    selectedNode?.type === 'PROCEDURAL' || selectedNode?.type === 'NODE_GRAPH'
      ? (selectedNode as ProceduralNode | NodeGraphNode)
      : null;

  const langKey = locale === 'zh-CN' ? 'zh-CN' : 'en-US';
  const catalog = useMemo(() => getGeneratorCatalog(), []);

  // Automatically default to SELECTION when a PROCEDURAL or NODE_GRAPH is selected
  useEffect(() => {
    if (showExplorationModal && activeGenNode) {
      setSourceMode('SELECTION');
      if (activeGenNode.type === 'PROCEDURAL') {
        setGeneratorType(activeGenNode.generatorType);
      }
    }
  }, [showExplorationModal, activeGenNode?.id]);

  // Build sweep ranges whenever target type changes
  useEffect(() => {
    if (sourceMode === 'SELECTION' && activeGenNode?.type === 'NODE_GRAPH') {
      const next: ExplorationRange[] = [];
      for (const [k, v] of Object.entries(activeGenNode.exposedParams ?? {})) {
        if (typeof v === 'number') {
          next.push({
            key: k,
            min: Math.max(1, Math.round(v * 0.5 * 100) / 100),
            max: Math.round(v * 1.8 * 100) / 100,
          });
        }
      }
      setRanges(next);
      return;
    }

    const activeType =
      sourceMode === 'SELECTION' && activeGenNode?.type === 'PROCEDURAL'
        ? activeGenNode.generatorType
        : generatorType;
    const spec = getGeneratorSpec(activeType);
    if (!spec) {
      setRanges([]);
      return;
    }
    const numericRanges = spec.paramsSchema
      .filter((p) => p.type === 'number' || p.type === 'integer')
      .slice(0, 4)
      .map((p) => ({
        key: p.key,
        min: p.min ?? 0,
        max: p.max ?? 100,
      }));
    setRanges(numericRanges);
  }, [sourceMode, generatorType, activeGenNode?.id]);

  if (!showExplorationModal) return null;

  const buildTarget = (): ExplorationTarget => {
    if (sourceMode === 'SELECTION' && activeGenNode) {
      if (activeGenNode.type === 'NODE_GRAPH') {
        return {
          kind: 'NODE_GRAPH',
          graph: cloneDocument(activeGenNode.graph),
          baseParams: cloneDocument(activeGenNode.exposedParams ?? {}),
          width: activeGenNode.size.width,
          height: activeGenNode.size.height,
        };
      }
      return {
        kind: 'PROCEDURAL',
        generatorType: activeGenNode.generatorType,
        baseParams: {
          ...getGeneratorDefaultParams(activeGenNode.generatorType),
          ...(activeGenNode.params ?? {}),
        },
        width: activeGenNode.size.width,
        height: activeGenNode.size.height,
      };
    }
    return {
      kind: 'PROCEDURAL',
      generatorType,
      baseParams: getGeneratorDefaultParams(generatorType),
      width: 480,
      height: 480,
    };
  };

  const handleGenerate = async () => {
    setRunning(true);
    setErrorMsg(null);
    try {
      const result = await runLocalExplorationBatch({
        target: buildTarget(),
        ranges,
        seedStart,
        count,
        mode: samplingMode,
      });
      setVariations(result.variations);
      setCompareIds([]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  const toggleFavorite = (id: string) => {
    setVariations((prev) =>
      prev.map((v) => (v.id === id ? { ...v, favorite: !v.favorite } : v))
    );
  };

  const toggleCompare = (id: string) => {
    setCompareIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 2) return [prev[1]!, id];
      return [...prev, id];
    });
  };

  const handleMutate = async (variation: ExplorationVariation) => {
    setErrorMsg(null);
    try {
      const mutated = await mutateExplorationVariation(variation, 0.25);
      setVariations((prev) => [
        { ...mutated, id: `${mutated.id}_${createNodeId().slice(-4)}` },
        ...prev,
      ]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleBlend = async () => {
    if (compareIds.length !== 2) return;
    const a = variations.find((v) => v.id === compareIds[0]);
    const b = variations.find((v) => v.id === compareIds[1]);
    if (!a || !b) return;
    setErrorMsg(null);
    try {
      const blended = await interpolateExplorationVariations(a, b, blendRatio);
      setVariations((prev) => [
        { ...blended, id: `${blended.id}_${createNodeId().slice(-4)}` },
        ...prev,
      ]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleBatchExportSvg = () => {
    const targetList = visibleVariations;
    if (targetList.length === 0) return;
    targetList.forEach((v, idx) => {
      const { doc: previewDoc, rootIds } = buildVariationPreviewDoc(v);
      const svg = exportNodesToSvg(previewDoc, rootIds);
      const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `variation-${idx + 1}-seed-${v.seed}.svg`;
      a.click();
      URL.revokeObjectURL(url);
    });
  };

  const handleBatchExportPng = () => {
    const targetList = visibleVariations;
    if (targetList.length === 0) return;
    targetList.forEach((v, idx) => {
      const canvas = document.createElement('canvas');
      canvas.width = 512;
      canvas.height = 512;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const { doc: previewDoc, pageId } = buildVariationPreviewDoc(v);
      const bounds = v.summary.bounds;
      const pad = Math.max(16, Math.max(bounds.width, bounds.height) * 0.08);
      renderDocumentToContext(ctx as unknown as CanvasRenderContext, previewDoc, {
        pageId,
        width: 512,
        height: 512,
        devicePixelRatio: 1,
        targetRect: {
          x: bounds.x - pad,
          y: bounds.y - pad,
          width: Math.max(16, bounds.width + pad * 2),
          height: Math.max(16, bounds.height + pad * 2),
        },
        showGrid: false,
        showLayoutGrids: false,
        showGuides: false,
        showArtboardTitles: false,
        background: 'transparent',
      });
      const dataUrl = canvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = `variation-${idx + 1}-seed-${v.seed}.png`;
      a.click();
    });
  };

  const visibleVariations = favoritesOnly
    ? variations.filter((v) => v.favorite)
    : variations;

  const compareA =
    compareIds.length === 2
      ? variations.find((v) => v.id === compareIds[0])
      : undefined;
  const compareB =
    compareIds.length === 2
      ? variations.find((v) => v.id === compareIds[1])
      : undefined;

  return (
    <div
      className="vec-modal-backdrop"
      style={{ paddingTop: '6vh' }}
      onClick={() => setShowExplorationModal(false)}
      data-testid="exploration-modal"
    >
      <div
        className="vec-explore-modal"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="vec-panel-header" style={{ height: 36, padding: '0 12px' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
            <Sparkles size={14} color="var(--accent)" />
            {t('exploration.title')}
          </span>
          <div className="vec-topbar-group">
            <button
              type="button"
              className={`vec-btn vec-btn-outline vec-btn-sm ${favoritesOnly ? 'is-active' : ''}`}
              onClick={() => setFavoritesOnly((v) => !v)}
            >
              <Heart size={12} />
              <span>{t('exploration.favoritesOnly')}</span>
            </button>
            <button
              type="button"
              className="vec-btn vec-btn-outline vec-btn-sm"
              disabled={visibleVariations.length === 0}
              onClick={handleBatchExportSvg}
            >
              <Download size={12} />
              <span>{t('exploration.exportBatchSvg')}</span>
            </button>
            <button
              type="button"
              className="vec-btn vec-btn-outline vec-btn-sm"
              disabled={visibleVariations.length === 0}
              onClick={handleBatchExportPng}
            >
              <Download size={12} />
              <span>{t('exploration.exportBatchPng')}</span>
            </button>
            <button
              type="button"
              className="vec-btn vec-btn-icon vec-btn-sm"
              aria-label={t('actions.close')}
              title={t('actions.close')}
              onClick={() => setShowExplorationModal(false)}
            >
              <X size={14} />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="vec-explore-body">
          {/* Sidebar Controls */}
          <aside className="vec-explore-sidebar">
            <div>
              <div className="vec-section-title">
                <span>{t('exploration.sourceLayer')}</span>
              </div>
              <div className="vec-grid-2" style={{ marginBottom: 6 }}>
                <button
                  type="button"
                  className={`vec-btn vec-btn-outline vec-btn-sm ${sourceMode === 'SELECTION' ? 'is-active' : ''}`}
                  disabled={!activeGenNode}
                  onClick={() => setSourceMode('SELECTION')}
                >
                  {t('exploration.activeSelection')}
                </button>
                <button
                  type="button"
                  className={`vec-btn vec-btn-outline vec-btn-sm ${sourceMode === 'GENERATOR' ? 'is-active' : ''}`}
                  onClick={() => setSourceMode('GENERATOR')}
                >
                  {t('exploration.customGenerator')}
                </button>
              </div>
              {sourceMode === 'GENERATOR' && (
                <select
                  className="vec-select"
                  value={generatorType}
                  onChange={(e) =>
                    setGeneratorType(e.target.value as GeneratorType)
                  }
                >
                  {catalog.map((c) => (
                    <option key={c.type} value={c.type}>
                      {c.labels[langKey]}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div>
              <div className="vec-section-title">
                <span>{t('exploration.samplingMode')}</span>
              </div>
              <select
                className="vec-select"
                value={samplingMode}
                onChange={(e) =>
                  setSamplingMode(e.target.value as ExplorationMode)
                }
              >
                <option value="LATIN_HYPERCUBE">
                  {t('exploration.modeLhs')}
                </option>
                <option value="GRID">{t('exploration.modeGrid')}</option>
                <option value="RANDOM">{t('exploration.modeRandom')}</option>
              </select>
            </div>

            <div className="vec-grid-2">
              <NumericExprInput
                label={t('exploration.variationCount')}
                min={2}
                max={36}
                precision={0}
                value={count}
                onCommit={(v) => setCount(Math.max(2, Math.min(36, Math.round(v))))}
              />
              <NumericExprInput
                label={t('exploration.seedStart')}
                precision={0}
                value={seedStart}
                onCommit={(v) => setSeedStart(Math.round(v))}
              />
            </div>

            {/* Parameter Sweep Ranges */}
            {ranges.length > 0 && (
              <div>
                <div className="vec-section-title">
                  <span>{t('exploration.sweepRanges')}</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {ranges.map((r, idx) => {
                    const activeGenType =
                      sourceMode === 'SELECTION' &&
                      activeGenNode?.type === 'PROCEDURAL'
                        ? activeGenNode.generatorType
                        : generatorType;
                    const paramLabel =
                      getGeneratorSpec(activeGenType)?.paramsSchema.find(
                        (p) => p.key === r.key
                      )?.label[langKey] ?? r.key;
                    return (
                    <div
                      key={r.key}
                      style={{
                        border: '1px solid var(--border-hairline)',
                        borderRadius: 'var(--radius-xs)',
                        padding: 6,
                      }}
                    >
                      <div style={{ fontSize: 10, fontWeight: 600, marginBottom: 4 }}>
                        {paramLabel}
                      </div>
                      <div className="vec-grid-2">
                        <NumericExprInput
                          label={t('exploration.min')}
                          value={r.min ?? 0}
                          onCommit={(val) =>
                            setRanges((prev) =>
                              prev.map((item, j) =>
                                j === idx ? { ...item, min: val } : item
                              )
                            )
                          }
                        />
                        <NumericExprInput
                          label={t('exploration.max')}
                          value={r.max ?? 100}
                          onCommit={(val) =>
                            setRanges((prev) =>
                              prev.map((item, j) =>
                                j === idx ? { ...item, max: val } : item
                              )
                            )
                          }
                        />
                      </div>
                    </div>
                    );
                  })}
                </div>
              </div>
            )}

            <button
              type="button"
              className="vec-btn vec-btn-primary"
              disabled={running}
              onClick={() => void handleGenerate()}
              data-testid="btn-generate-variations"
            >
              <Sparkles size={13} />
              <span>
                {running
                  ? t('exploration.generating')
                  : t('exploration.generate')}
              </span>
            </button>

            {errorMsg && (
              <div className="vec-warn-badge" data-testid="exploration-error">
                {errorMsg}
              </div>
            )}

            {/* Compare & Blend 2 Variations */}
            {compareA && compareB && (
              <div
                style={{
                  border: '1px solid var(--accent)',
                  borderRadius: 'var(--radius-xs)',
                  padding: 8,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  background: 'var(--accent-muted)',
                }}
              >
                <div style={{ fontSize: 11, fontWeight: 600 }}>
                  {t('exploration.blendRatio')} ({Math.round(blendRatio * 100)}%)
                </div>
                <input
                  type="range"
                  className="vec-slider"
                  min={0}
                  max={1}
                  step={0.05}
                  value={blendRatio}
                  onChange={(e) => setBlendRatio(Number(e.target.value))}
                />
                <button
                  type="button"
                  className="vec-btn vec-btn-primary vec-btn-sm"
                  onClick={() => void handleBlend()}
                >
                  <Sliders size={11} />
                  <span>{t('exploration.applyBlend')}</span>
                </button>
              </div>
            )}
          </aside>

          {/* Grid Results */}
          <div className="vec-explore-grid">
            {visibleVariations.length === 0 ? (
              <div
                style={{
                  gridColumn: '1 / -1',
                  padding: 36,
                  textAlign: 'center',
                  color: 'var(--text-muted)',
                  fontSize: 12,
                }}
              >
                {t('exploration.emptyHint')}
              </div>
            ) : (
              visibleVariations.map((v) => {
                const isCompared = compareIds.includes(v.id);
                return (
                  <div
                    key={v.id}
                    className={`vec-explore-card ${isCompared ? 'is-selected' : ''}`}
                    data-testid={`explore-card-${v.index}`}
                  >
                    <VariationThumb variation={v} />
                    <div className="vec-explore-meta">
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                        }}
                      >
                        <span className="tabular-nums">
                          #{v.index + 1} · {t('exploration.seedTag', { seed: v.seed })}
                        </span>
                        <span style={{ color: 'var(--text-muted)' }}>
                          {t('exploration.itemsCount', { count: v.summary.count })}
                        </span>
                      </div>

                      <div style={{ display: 'flex', gap: 3 }}>
                        <button
                          type="button"
                          className={`vec-btn vec-btn-outline vec-btn-sm vec-btn-icon ${v.favorite ? 'is-active' : ''}`}
                          onClick={() => toggleFavorite(v.id)}
                          title={t('exploration.favorite')}
                        >
                          <Heart size={11} />
                        </button>
                        <button
                          type="button"
                          className={`vec-btn vec-btn-outline vec-btn-sm ${isCompared ? 'is-active' : ''}`}
                          onClick={() => toggleCompare(v.id)}
                          title={t('exploration.compareSelected')}
                          style={{ flex: 1 }}
                        >
                          {isCompared ? 'A/B ✓' : 'A/B'}
                        </button>
                        <button
                          type="button"
                          className="vec-btn vec-btn-outline vec-btn-sm vec-btn-icon"
                          onClick={() => void handleMutate(v)}
                          title={t('exploration.mutate')}
                        >
                          <Shuffle size={11} />
                        </button>
                      </div>

                      <div style={{ display: 'flex', gap: 4 }}>
                        <button
                          type="button"
                          className="vec-btn vec-btn-primary vec-btn-sm"
                          style={{ flex: 1 }}
                          onClick={() => {
                            insertExplorationVariation(v, {
                              asEditableLayers: false,
                            });
                            setShowExplorationModal(false);
                          }}
                          data-testid={`btn-explore-insert-${v.index}`}
                        >
                          <Plus size={11} />
                          <span>{t('exploration.addToCanvas')}</span>
                        </button>
                        <button
                          type="button"
                          className="vec-btn vec-btn-outline vec-btn-sm vec-btn-icon"
                          title={t('exploration.addAsLayers')}
                          onClick={() => {
                            insertExplorationVariation(v, {
                              asEditableLayers: true,
                            });
                            setShowExplorationModal(false);
                          }}
                        >
                          <Layers size={11} />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
