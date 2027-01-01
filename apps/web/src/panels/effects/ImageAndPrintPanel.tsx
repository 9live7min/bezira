import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Eye, EyeOff, Plus, RotateCcw, Trash2 } from 'lucide-react';
import {
  createNodeId,
  type BlendMode,
  type ColorRGBA,
  type ImageAdjustments,
  type ImageNode,
  type PrintTextureKind,
  type PrintTextureLayer,
  type SceneNode,
} from '@vector/core-doc';
import {
  createDefaultPrintTextureLayer,
  parseColor,
  PRINT_TEXTURE_CATALOG,
  rgbaToHex,
} from '@vector/effects';
import { NumericExprInput } from '../../components/NumericExprInput.js';
import { LiveColorInput } from '../../components/LiveColorInput.js';
import { useEditorStore } from '../../store/editor-store.js';

const DEFAULT_ADJUSTMENTS: ImageAdjustments = {
  exposure: 0,
  contrast: 0,
  hue: 0,
  saturation: 0,
  temperature: 0,
  tint: 0,
  grayscale: false,
  levels: { black: 0, gamma: 1, white: 1 },
  curves: {
    master: [
      { x: 0, y: 0 },
      { x: 1, y: 1 },
    ],
  },
  sharpen: 0,
};

const PRINT_BLEND_MODES: BlendMode[] = [
  'NORMAL',
  'MULTIPLY',
  'SCREEN',
  'OVERLAY',
  'DARKEN',
  'LIGHTEN',
  'SOFT_LIGHT',
  'HARD_LIGHT',
  'DIFFERENCE',
  'EXCLUSION',
];

function readNodePrintTextures(node: SceneNode): PrintTextureLayer[] {
  if (node.type === 'IMAGE') {
    return node.printTextures ?? [];
  }
  const raw =
    node.pluginData?.__printTextures ?? node.pluginData?.printTextures;
  if (!raw) return [];
  if (Array.isArray(raw)) return raw as PrintTextureLayer[];
  if (
    typeof raw === 'object' &&
    Array.isArray((raw as { layers?: unknown }).layers)
  ) {
    return (raw as { layers: PrintTextureLayer[] }).layers;
  }
  return [];
}

export const ImageAndPrintPanel: React.FC<{ node: SceneNode }> = ({ node }) => {
  const { t } = useTranslation();
  const locale = useEditorStore((s) => s.locale);
  const setImageAdjustments = useEditorStore((s) => s.setImageAdjustments);
  const setPrintTextures = useEditorStore((s) => s.setPrintTextures);
  const setLiveNodePatches = useEditorStore((s) => s.setLiveNodePatches);
  const [newKind, setNewKind] = useState<PrintTextureKind>('halftone');
  const [liveAdj, setLiveAdj] = useState<ImageAdjustments | null>(null);
  const pendingAdjRef = useRef<ImageAdjustments | null>(null);
  const adjTimerRef = useRef<number | null>(null);
  const adjRafRef = useRef<number | null>(null);

  const isImage = node.type === 'IMAGE';
  const imgNode = isImage ? (node as ImageNode) : null;
  const committedAdj: ImageAdjustments = imgNode?.adjustments ?? DEFAULT_ADJUSTMENTS;
  const adj: ImageAdjustments = liveAdj ?? committedAdj;
  const textures = readNodePrintTextures(node);

  const imgNodeIdRef = useRef(imgNode?.id ?? null);
  imgNodeIdRef.current = imgNode?.id ?? null;

  const flushAdjCommit = () => {
    if (adjTimerRef.current !== null) {
      window.clearTimeout(adjTimerRef.current);
      adjTimerRef.current = null;
    }
    if (adjRafRef.current !== null) {
      window.cancelAnimationFrame(adjRafRef.current);
      adjRafRef.current = null;
    }
    const pending = pendingAdjRef.current;
    const targetId = imgNodeIdRef.current;
    if (pending && targetId) {
      pendingAdjRef.current = null;
      setLiveAdj(null);
      setImageAdjustments(targetId, pending);
    }
  };

  useEffect(() => {
    setLiveAdj(null);
    pendingAdjRef.current = null;
    return () => {
      const pending = pendingAdjRef.current;
      const targetId = imgNodeIdRef.current;
      if (adjTimerRef.current !== null) {
        window.clearTimeout(adjTimerRef.current);
        adjTimerRef.current = null;
      }
      if (adjRafRef.current !== null) {
        window.cancelAnimationFrame(adjRafRef.current);
        adjRafRef.current = null;
      }
      if (pending && targetId) {
        pendingAdjRef.current = null;
        setImageAdjustments(targetId, pending);
      }
    };
  }, [node.id, setImageAdjustments]);

  const updateAdj = (patch: Partial<ImageAdjustments>) => {
    if (!imgNode) return;
    flushAdjCommit();
    setImageAdjustments(imgNode.id, {
      ...committedAdj,
      ...patch,
      levels: { ...committedAdj.levels, ...(patch.levels ?? {}) },
      curves: { ...committedAdj.curves, ...(patch.curves ?? {}) },
    });
  };

  const previewAdjSlider = (patch: Partial<ImageAdjustments>) => {
    if (!imgNode) return;
    const base = pendingAdjRef.current ?? committedAdj;
    const next: ImageAdjustments = {
      ...base,
      ...patch,
      levels: { ...base.levels, ...(patch.levels ?? {}) },
      curves: { ...base.curves, ...(patch.curves ?? {}) },
    };
    pendingAdjRef.current = next;
    setLiveAdj(next);
    if (adjRafRef.current === null) {
      adjRafRef.current = window.requestAnimationFrame(() => {
        adjRafRef.current = null;
        const latest = pendingAdjRef.current;
        if (latest && imgNodeIdRef.current) {
          setLiveNodePatches({
            [imgNodeIdRef.current]: { adjustments: latest },
          });
        }
      });
    }
    if (adjTimerRef.current !== null) {
      window.clearTimeout(adjTimerRef.current);
    }
    adjTimerRef.current = window.setTimeout(() => {
      adjTimerRef.current = null;
      flushAdjCommit();
    }, 180);
  };

  const previewTextures = (nextLayers: PrintTextureLayer[]) => {
    if (node.type === 'IMAGE') {
      setLiveNodePatches({ [node.id]: { printTextures: nextLayers } });
    } else {
      setLiveNodePatches({
        [node.id]: {
          pluginData: {
            ...(node.pluginData ?? {}),
            __printTextures: { layers: nextLayers },
          },
        },
      });
    }
  };

  const addTextureLayer = (kind: PrintTextureKind = newKind) => {
    const created = createDefaultPrintTextureLayer(kind, {
      id: `pt_${createNodeId().slice(-6)}`,
    });
    setPrintTextures(node.id, [...textures, created]);
  };

  const updateTextureAt = (idx: number, patch: Partial<PrintTextureLayer>) => {
    const next = textures.map((layer, i) =>
      i === idx ? { ...layer, ...patch } : layer
    );
    setPrintTextures(node.id, next);
  };

  const removeTextureAt = (idx: number) => {
    setPrintTextures(
      node.id,
      textures.filter((_, i) => i !== idx)
    );
  };

  const kindLabel = (entry: (typeof PRINT_TEXTURE_CATALOG)[number]) =>
    locale === 'zh-CN' ? entry.labelZh : entry.name;

  return (
    <>
      {imgNode && (
        <div className="vec-panel-section" data-testid="image-adjustments-section">
          <div className="vec-section-title">
            <span>{t('imageAdjustments.title')}</span>
            <button
              type="button"
              className="vec-btn vec-btn-outline vec-btn-sm"
              onClick={() => setImageAdjustments(imgNode.id, DEFAULT_ADJUSTMENTS)}
            >
              <RotateCcw size={11} />
              <span>{t('imageAdjustments.reset')}</span>
            </button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {(
              [
                ['exposure', -2, 2, 0.05],
                ['contrast', -1, 1, 0.05],
                ['hue', -180, 180, 1],
                ['saturation', -1, 1, 0.05],
                ['temperature', -1, 1, 0.05],
                ['tint', -1, 1, 0.05],
                ['sharpen', 0, 1, 0.05],
              ] as const
            ).map(([key, min, max, step]) => {
              const val = adj[key];
              return (
                <div key={key} className="vec-slider-row">
                  <div className="vec-slider-head">
                    <span>{t(`imageAdjustments.${key}`)}</span>
                    <span className="tabular-nums" style={{ fontFamily: 'var(--font-mono)' }}>
                      {key === 'hue' ? `${Math.round(val)}°` : val.toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    className="vec-slider"
                    min={min}
                    max={max}
                    step={step}
                    value={val}
                    onChange={(e) =>
                      previewAdjSlider({ [key]: Number(e.target.value) })
                    }
                    onPointerUp={flushAdjCommit}
                    onBlur={flushAdjCommit}
                  />
                </div>
              );
            })}

            <div className="vec-grid-3">
              <NumericExprInput
                label={t('imageAdjustments.levelsBlack')}
                min={0}
                max={0.95}
                step={0.02}
                value={adj.levels.black}
                onCommit={(v) =>
                  updateAdj({
                    levels: {
                      ...adj.levels,
                      black: Math.max(0, Math.min(0.95, v)),
                    },
                  })
                }
              />
              <NumericExprInput
                label={t('imageAdjustments.levelsGamma')}
                min={0.1}
                max={3}
                step={0.05}
                value={adj.levels.gamma}
                onCommit={(v) =>
                  updateAdj({
                    levels: {
                      ...adj.levels,
                      gamma: Math.max(0.1, Math.min(3, v)),
                    },
                  })
                }
              />
              <NumericExprInput
                label={t('imageAdjustments.levelsWhite')}
                min={0.05}
                max={1}
                step={0.02}
                value={adj.levels.white}
                onCommit={(v) =>
                  updateAdj({
                    levels: {
                      ...adj.levels,
                      white: Math.max(0.05, Math.min(1, v)),
                    },
                  })
                }
              />
            </div>

            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 11,
                cursor: 'pointer',
                marginTop: 2,
              }}
            >
              <input
                type="checkbox"
                checked={adj.grayscale}
                onChange={(e) => updateAdj({ grayscale: e.target.checked })}
              />
              <span>{t('imageAdjustments.grayscale')}</span>
            </label>
          </div>
        </div>
      )}

      {/* Print Textures Stack (13 Section 13.2 kinds) */}
      <div className="vec-panel-section" data-testid="print-textures-section">
        <div className="vec-section-title">
          <span>{t('printTextures.title')}</span>
        </div>

        <div style={{ display: 'flex', gap: 4, marginBottom: 6 }}>
          <select
            className="vec-select"
            value={newKind}
            onChange={(e) => setNewKind(e.target.value as PrintTextureKind)}
            aria-label={t('printTextures.add')}
          >
            {PRINT_TEXTURE_CATALOG.map((entry) => (
              <option key={entry.kind} value={entry.kind}>
                {kindLabel(entry)}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="vec-btn vec-btn-outline vec-btn-sm"
            onClick={() => addTextureLayer(newKind)}
            data-testid="btn-add-print-texture"
          >
            <Plus size={12} />
            <span>{t('printTextures.add')}</span>
          </button>
        </div>

        {textures.map((layer, idx) => {
          const primaryInk: ColorRGBA = layer.inkColors[0] ?? {
            r: 0.08,
            g: 0.08,
            b: 0.1,
            a: 1,
          };
          return (
            <div
              key={layer.id}
              style={{
                border: '1px solid var(--border-hairline)',
                borderRadius: 'var(--radius-xs)',
                padding: 6,
                marginBottom: 6,
                display: 'flex',
                flexDirection: 'column',
                gap: 5,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <select
                  className="vec-select"
                  value={layer.kind}
                  onChange={(e) => {
                    const kind = e.target.value as PrintTextureKind;
                    const def = createDefaultPrintTextureLayer(kind, {
                      id: layer.id,
                    });
                    updateTextureAt(idx, def);
                  }}
                >
                  {PRINT_TEXTURE_CATALOG.map((entry) => (
                    <option key={entry.kind} value={entry.kind}>
                      {kindLabel(entry)}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="vec-btn vec-btn-icon vec-btn-sm"
                  title={t('inspector.toggleVisibility')}
                  onClick={() =>
                    updateTextureAt(idx, { visible: !layer.visible })
                  }
                >
                  {layer.visible ? <Eye size={11} /> : <EyeOff size={11} />}
                </button>
                <button
                  type="button"
                  className="vec-btn vec-btn-icon vec-btn-sm"
                  title={t('printTextures.remove')}
                  onClick={() => removeTextureAt(idx)}
                >
                  <Trash2 size={11} />
                </button>
              </div>

              <div className="vec-grid-3">
                <NumericExprInput
                  label={t('printTextures.scale')}
                  min={0.25}
                  step={0.25}
                  value={layer.scale}
                  onCommit={(v) =>
                    updateTextureAt(idx, { scale: Math.max(0.25, v) })
                  }
                />
                <NumericExprInput
                  label={t('printTextures.density')}
                  min={0}
                  max={1}
                  step={0.05}
                  value={layer.density}
                  onCommit={(v) =>
                    updateTextureAt(idx, {
                      density: Math.max(0, Math.min(1, v)),
                    })
                  }
                />
                <NumericExprInput
                  label={t('printTextures.intensity')}
                  min={0}
                  max={1}
                  step={0.05}
                  value={layer.intensity}
                  onCommit={(v) =>
                    updateTextureAt(idx, {
                      intensity: Math.max(0, Math.min(1, v)),
                    })
                  }
                />
              </div>

              <div className="vec-grid-3">
                <NumericExprInput
                  label={t('printTextures.angle')}
                  suffix="°"
                  value={layer.angle}
                  onCommit={(v) => updateTextureAt(idx, { angle: v })}
                />
                <NumericExprInput
                  label={t('printTextures.seed')}
                  precision={0}
                  value={layer.seed}
                  onCommit={(v) =>
                    updateTextureAt(idx, { seed: Math.round(v) })
                  }
                />
                <select
                  className="vec-select"
                  aria-label={t('printTextures.blendMode')}
                  value={layer.blendMode}
                  onChange={(e) =>
                    updateTextureAt(idx, {
                      blendMode: e.target.value as BlendMode,
                    })
                  }
                >
                  {PRINT_BLEND_MODES.map((bm) => (
                    <option key={bm} value={bm}>
                      {t(`inspector.blendModes.${bm}`)}
                    </option>
                  ))}
                </select>
              </div>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  fontSize: 10,
                }}
              >
                <span style={{ color: 'var(--text-secondary)' }}>
                  {t('printTextures.inkColor')}
                </span>
                <LiveColorInput
                  ariaLabel={t('printTextures.inkColor')}
                  value={rgbaToHex(primaryInk, false)}
                  onPreview={(nextHex) => {
                    const parsed = parseColor(nextHex);
                    if (!parsed) return;
                    const rest = layer.inkColors.slice(1);
                    const nextLayers = textures.map((item, i) =>
                      i === idx
                        ? { ...item, inkColors: [parsed, ...rest] }
                        : item
                    );
                    previewTextures(nextLayers);
                  }}
                  onCommit={(nextHex) => {
                    const parsed = parseColor(nextHex);
                    if (!parsed) return;
                    const rest = layer.inkColors.slice(1);
                    updateTextureAt(idx, { inkColors: [parsed, ...rest] });
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
};
