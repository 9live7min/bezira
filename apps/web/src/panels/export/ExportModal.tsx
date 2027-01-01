import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  CheckCircle2,
  Columns3,
  Download,
  FileOutput,
  X,
} from 'lucide-react';
import type { DocumentState, NodeId, Rect } from '@vector/core-doc';
import { computeNodeWorldBounds } from '@vector/geometry';
import {
  computeCappedRasterDimensions,
  MAX_CAPTURE_DIMENSION,
  MAX_CAPTURE_PIXEL_BUDGET,
} from '@vector/renderer';
import type {
  ExportFormatKind,
  ExportFormatResult,
} from '../../platform/PlatformBridge.js';
import { useEditorStore } from '../../store/editor-store.js';
import {
  resolveDefaultExportBaseName,
  sanitizeExportFileName,
} from '../../store/export-helpers.js';

const PRIMARY_FORMAT_OPTIONS: Array<{
  id: ExportFormatKind;
  labelKey: string;
  badge: string;
}> = [
  { id: 'PNG', labelKey: 'exportModal.formats.PNG', badge: 'PNG' },
  { id: 'SVG', labelKey: 'exportModal.formats.SVG', badge: 'SVG' },
  { id: 'PDF', labelKey: 'exportModal.formats.PDF', badge: 'PDF' },
  { id: 'JPEG', labelKey: 'exportModal.formats.JPEG', badge: 'JPG' },
  { id: 'WEBP', labelKey: 'exportModal.formats.WEBP', badge: 'WEBP' },
];

const SECONDARY_FORMAT_OPTIONS: Array<{
  id: ExportFormatKind;
  labelKey: string;
  badge: string;
}> = [
  { id: 'HTML', labelKey: 'exportModal.formats.HTML', badge: 'HTML' },
  { id: 'CSS', labelKey: 'exportModal.formats.CSS', badge: 'CSS' },
  {
    id: 'DESIGN_TOKENS',
    labelKey: 'exportModal.formats.DESIGN_TOKENS',
    badge: 'DTCG',
  },
  {
    id: 'FIGMA_BRIDGE',
    labelKey: 'exportModal.formats.FIGMA_BRIDGE',
    badge: 'FIGMA',
  },
  { id: 'JSON', labelKey: 'exportModal.formats.JSON', badge: 'JSON' },
];

const EXT_MAP: Record<ExportFormatKind, string> = {
  SVG: 'svg',
  PNG: 'png',
  JPEG: 'jpg',
  WEBP: 'webp',
  PDF: 'pdf',
  HTML: 'html',
  CSS: 'tokens.css',
  DESIGN_TOKENS: 'tokens.json',
  FIGMA_BRIDGE: 'figma-bridge.json',
  JSON: 'json',
};

function computeExportLogicalBounds(
  doc: DocumentState,
  pageId: NodeId,
  nodeIds: readonly NodeId[] | undefined
): { width: number; height: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const targets =
    nodeIds && nodeIds.length > 0
      ? nodeIds
      : doc.nodes[pageId]?.childIds ?? [];

  for (const id of targets) {
    const n = doc.nodes[id];
    if (!n || !n.visible) continue;
    const b: Rect = computeNodeWorldBounds(doc, id);
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.width);
    maxY = Math.max(maxY, b.y + b.height);
  }
  if (!Number.isFinite(minX)) {
    return { width: 800, height: 600 };
  }
  return {
    width: Math.max(1, Math.round(maxX - minX)),
    height: Math.max(1, Math.round(maxY - minY)),
  };
}

export const ExportModal: React.FC = () => {
  const { t } = useTranslation();
  const show = useEditorStore((s) => s.showExportModal);
  const setShow = useEditorStore((s) => s.setShowExportModal);
  const setShowStitchModal = useEditorStore((s) => s.setShowStitchModal);
  const docRevision = useEditorStore((s) => s.docRevision);
  const getActiveTab = useEditorStore((s) => s.getActiveTab);
  const exportWithOptions = useEditorStore((s) => s.exportWithOptions);
  const bridge = useEditorStore((s) => s.platformBridge);

  const [format, setFormat] = useState<ExportFormatKind>('PDF');
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [scale, setScale] = useState(2);
  const [quality, setQuality] = useState(92);
  const [transparent, setTransparent] = useState(false);
  const [optimizeSvg, setOptimizeSvg] = useState(false);
  const [fileNameDraft, setFileNameDraft] = useState('');
  const [hasCustomFileName, setHasCustomFileName] = useState(false);

  // PDF print options
  const [dpi, setDpi] = useState(300);
  const [unit, setUnit] = useState<'mm' | 'pt' | 'in' | 'px'>('mm');
  const [bleedMm, setBleedMm] = useState(3);
  const [cropMarks, setCropMarks] = useState(true);
  const [registrationMarks, setRegistrationMarks] = useState(false);
  const [pageInfoBar, setPageInfoBar] = useState(false);
  const [softProofCmyk, setSoftProofCmyk] = useState(false);

  const [exporting, setExporting] = useState(false);
  const [lastResult, setLastResult] = useState<ExportFormatResult | null>(null);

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
  const doc = tab.store.getState();
  const selectionCount = tab.selection.length;

  const defaultBaseName = useMemo(
    () =>
      resolveDefaultExportBaseName(
        doc,
        tab.activePageId,
        tab.selection,
        selectedOnly && selectionCount > 0,
        tab.title
      ),
    [doc, tab.activePageId, tab.selection, selectedOnly, selectionCount, tab.title]
  );

  useEffect(() => {
    if (show) {
      setLastResult(null);
      if (selectionCount === 0) setSelectedOnly(false);
      setHasCustomFileName(false);
      setFileNameDraft(defaultBaseName);
    }
  }, [show, selectionCount]);

  useEffect(() => {
    if (show && !hasCustomFileName) {
      setFileNameDraft(defaultBaseName);
    }
  }, [show, defaultBaseName, hasCustomFileName]);

  const effectiveBaseName = sanitizeExportFileName(
    hasCustomFileName ? fileNameDraft : defaultBaseName,
    defaultBaseName
  );
  const ext = EXT_MAP[format];

  const logicalBounds = useMemo(
    () =>
      computeExportLogicalBounds(
        doc,
        tab.activePageId,
        selectedOnly && selectionCount > 0 ? tab.selection : undefined
      ),
    [doc, tab.activePageId, selectedOnly, selectionCount, tab.selection]
  );

  const rasterBudget = useMemo(
    () =>
      computeCappedRasterDimensions(
        logicalBounds.width,
        logicalBounds.height,
        scale,
        MAX_CAPTURE_DIMENSION,
        MAX_CAPTURE_PIXEL_BUDGET
      ),
    [logicalBounds.width, logicalBounds.height, scale]
  );

  if (!show) return null;

  const isRaster = format === 'PNG' || format === 'JPEG' || format === 'WEBP';
  const isPdf = format === 'PDF';
  const isSvg = format === 'SVG';

  const handleRunExport = async () => {
    setExporting(true);
    setLastResult(null);
    const scopedOnly = selectedOnly && selectionCount > 0;
    try {
      const res = await exportWithOptions({
        format,
        selectedOnly: scopedOnly,
        scale,
        quality: quality / 100,
        transparent,
        optimizeSvg,
        baseName: effectiveBaseName,
        ...(isPdf
          ? {
              printOptions: {
                dpi,
                unit,
                bleedMm,
                cropMarks,
                registrationMarks,
                pageInfoBar,
                softProofCmyk,
              },
            }
          : {}),
      });
      setLastResult(res);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div
      className="vec-modal-backdrop"
      style={{ paddingTop: '7vh' }}
      onClick={() => setShow(false)}
      data-testid="export-modal"
    >
      <div
        className="vec-palette"
        style={{ width: 'min(620px, calc(100vw - 32px))' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="vec-panel-header"
          style={{ height: 38, padding: '0 14px' }}
        >
          <span
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 7,
              fontSize: 12,
              fontWeight: 600,
            }}
          >
            <FileOutput size={14} color="var(--accent)" />
            {t('exportModal.title')}
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              className="vec-btn vec-btn-outline vec-btn-sm"
              onClick={() => {
                setShow(false);
                setShowStitchModal(true);
              }}
              data-testid="btn-export-stitch-artboard"
            >
              <Columns3 size={12} />
              <span>{t('exportModal.stitchArtboards')}</span>
            </button>
            <button
              type="button"
              className="vec-btn vec-btn-icon vec-btn-sm"
              aria-label={t('actions.close')}
              onClick={() => setShow(false)}
            >
              <X size={14} />
            </button>
          </div>
        </div>

        <div
          style={{
            padding: 14,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            maxHeight: '72vh',
            overflowY: 'auto',
          }}
        >
          {/* Output Filename Preview & Input */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span
              style={{
                fontSize: 11,
                fontWeight: 600,
                color: 'var(--text-secondary)',
              }}
            >
              {t('exportModal.fileNameLabel')}
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <input
                type="text"
                className="vec-input"
                style={{ flex: 1 }}
                value={hasCustomFileName ? fileNameDraft : defaultBaseName}
                onChange={(e) => {
                  setHasCustomFileName(true);
                  setFileNameDraft(e.target.value);
                }}
                data-testid="export-filename-input"
              />
              <span
                className="vec-kbd"
                style={{
                  padding: '0 8px',
                  height: 26,
                  display: 'inline-flex',
                  alignItems: 'center',
                  borderRadius: 'var(--radius-xs)',
                  border: '1px solid var(--border-hairline)',
                  background: 'var(--bg-surface)',
                }}
                data-testid="export-filename-preview"
              >
                {effectiveBaseName}.{ext}
              </span>
            </div>
          </div>

          {/* Format Groups */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div
              style={{
                fontSize: 11,
                fontWeight: 600,
                color: 'var(--text-secondary)',
              }}
            >
              {t('exportModal.formatLabel')}
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(5, 1fr)',
                gap: 6,
              }}
            >
              {PRIMARY_FORMAT_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`vec-btn vec-btn-outline vec-btn-sm ${format === opt.id ? 'is-active' : ''}`}
                  style={{
                    justifyContent: 'center',
                    height: 30,
                    fontWeight: format === opt.id ? 600 : 500,
                  }}
                  onClick={() => {
                    setFormat(opt.id);
                    setLastResult(null);
                  }}
                  data-testid={`export-fmt-${opt.id.toLowerCase()}`}
                >
                  {opt.badge}
                </button>
              ))}
            </div>

            <div
              style={{
                padding: '6px 8px',
                borderRadius: 'var(--radius-sm)',
                border: '1px solid var(--border-hairline)',
                background: 'var(--bg-surface)',
                display: 'flex',
                flexDirection: 'column',
                gap: 5,
              }}
            >
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 600,
                  color: 'var(--text-muted)',
                }}
              >
                {t('menu.codeAndTokensGroup')}
              </span>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(5, 1fr)',
                  gap: 5,
                }}
              >
                {SECONDARY_FORMAT_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={`vec-btn vec-btn-outline vec-btn-sm ${format === opt.id ? 'is-active' : ''}`}
                    style={{
                      justifyContent: 'center',
                      height: 26,
                      fontSize: 10.5,
                      fontWeight: format === opt.id ? 600 : 500,
                    }}
                    onClick={() => {
                      setFormat(opt.id);
                      setLastResult(null);
                    }}
                    data-testid={`export-fmt-${opt.id.toLowerCase()}`}
                  >
                    {opt.badge}
                  </button>
                ))}
              </div>
            </div>

            <div
              style={{
                fontSize: 10,
                color: 'var(--text-muted)',
              }}
            >
              {t(`exportModal.formats.${format}`)}
            </div>
          </div>

          {/* Scope */}
          <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
            <span
              style={{
                fontSize: 11,
                fontWeight: 600,
                color: 'var(--text-secondary)',
                minWidth: 64,
              }}
            >
              {t('exportModal.scopeLabel')}
            </span>
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 5,
                fontSize: 11,
                cursor: 'pointer',
              }}
            >
              <input
                type="radio"
                name="export-scope"
                checked={!selectedOnly}
                onChange={() => setSelectedOnly(false)}
              />
              <span>{t('exportModal.scopePage')}</span>
            </label>
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 5,
                fontSize: 11,
                cursor: selectionCount > 0 ? 'pointer' : 'not-allowed',
                opacity: selectionCount > 0 ? 1 : 0.5,
              }}
            >
              <input
                type="radio"
                name="export-scope"
                disabled={selectionCount === 0}
                checked={selectedOnly}
                onChange={() => setSelectedOnly(true)}
              />
              <span>
                {t('exportModal.scopeSelection', { count: selectionCount })}
              </span>
            </label>
          </div>

          {/* Raster Options + 16384px / 64M Pixel Budget Guidance */}
          {isRaster && (
            <div
              style={{
                border: '1px solid var(--border-hairline)',
                borderRadius: 'var(--radius-sm)',
                padding: 10,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div className="vec-grid-2">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                    {t('exportModal.scale')}
                  </span>
                  <select
                    className="vec-select"
                    value={scale}
                    onChange={(e) => setScale(Number(e.target.value))}
                  >
                    <option value={1}>1x</option>
                    <option value={2}>2x (Retina)</option>
                    <option value={3}>3x</option>
                    <option value={4}>4x (Ultra HD)</option>
                  </select>
                </div>

                {format !== 'PNG' && (
                  <div className="vec-slider-row">
                    <div className="vec-slider-head">
                      <span>{t('exportModal.quality')}</span>
                      <span className="tabular-nums">{quality}%</span>
                    </div>
                    <input
                      type="range"
                      className="vec-slider"
                      min={20}
                      max={100}
                      step={2}
                      value={quality}
                      onChange={(e) => setQuality(Number(e.target.value))}
                    />
                  </div>
                )}
              </div>

              {format !== 'JPEG' && (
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
                    checked={transparent}
                    onChange={(e) => setTransparent(e.target.checked)}
                  />
                  <span>{t('exportModal.transparentBg')}</span>
                </label>
              )}

              <div
                className="tabular-nums"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  fontSize: 10,
                  color: rasterBudget.clamped
                    ? 'var(--warn-text)'
                    : 'var(--text-muted)',
                  paddingTop: 4,
                  borderTop: '1px solid var(--border-hairline)',
                }}
                data-testid="export-raster-budget"
              >
                <span>
                  {rasterBudget.pixelWidth} × {rasterBudget.pixelHeight} px
                  {rasterBudget.clamped
                    ? ` (${rasterBudget.effectiveScale.toFixed(2)}x)`
                    : ''}
                </span>
                <span>
                  Max {MAX_CAPTURE_DIMENSION}px ·{' '}
                  {Math.round(MAX_CAPTURE_PIXEL_BUDGET / 1_000_000)}MP
                </span>
              </div>
            </div>
          )}

          {/* SVG Options */}
          {isSvg && (
            <div
              style={{
                border: '1px solid var(--border-hairline)',
                borderRadius: 'var(--radius-sm)',
                padding: 10,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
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
                  checked={transparent}
                  onChange={(e) => setTransparent(e.target.checked)}
                />
                <span>{t('exportModal.transparentBg')}</span>
              </label>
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
                  checked={optimizeSvg}
                  onChange={(e) => setOptimizeSvg(e.target.checked)}
                />
                <span>{t('exportModal.optimizeSvg')}</span>
              </label>
            </div>
          )}

          {/* PDF Print Options */}
          {isPdf && (
            <div
              style={{
                border: '1px solid var(--border-hairline)',
                borderRadius: 'var(--radius-sm)',
                padding: 10,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              {bridge.kind === 'web' && (
                <div className="vec-warn-badge">
                  <AlertTriangle size={12} style={{ flexShrink: 0 }} />
                  <span>{t('exportModal.pdfDesktopNotice')}</span>
                </div>
              )}
              <div className="vec-grid-3">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                    {t('exportModal.printDpi')}
                  </span>
                  <select
                    className="vec-select"
                    value={dpi}
                    onChange={(e) => setDpi(Number(e.target.value))}
                  >
                    <option value={72}>72 DPI</option>
                    <option value={144}>144 DPI</option>
                    <option value={150}>150 DPI</option>
                    <option value={300}>300 DPI (Print)</option>
                  </select>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                    {t('exportModal.printUnit')}
                  </span>
                  <select
                    className="vec-select"
                    value={unit}
                    onChange={(e) =>
                      setUnit(e.target.value as 'mm' | 'pt' | 'in' | 'px')
                    }
                  >
                    <option value="mm">mm</option>
                    <option value="pt">pt</option>
                    <option value="in">in</option>
                    <option value="px">px</option>
                  </select>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                    {t('exportModal.bleedMm')}
                  </span>
                  <input
                    type="number"
                    className="vec-input"
                    min={0}
                    max={25}
                    step={0.5}
                    value={bleedMm}
                    onChange={(e) =>
                      setBleedMm(Math.max(0, Math.min(25, Number(e.target.value) || 0)))
                    }
                  />
                </div>
              </div>

              <div className="vec-grid-2">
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
                    checked={cropMarks}
                    onChange={(e) => setCropMarks(e.target.checked)}
                  />
                  <span>{t('exportModal.cropMarks')}</span>
                </label>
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
                    checked={registrationMarks}
                    onChange={(e) => setRegistrationMarks(e.target.checked)}
                  />
                  <span>{t('exportModal.registrationMarks')}</span>
                </label>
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
                    checked={pageInfoBar}
                    onChange={(e) => setPageInfoBar(e.target.checked)}
                  />
                  <span>{t('exportModal.pageInfoBar')}</span>
                </label>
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
                    checked={softProofCmyk}
                    onChange={(e) => setSoftProofCmyk(e.target.checked)}
                  />
                  <span>{t('exportModal.softProofCmyk')}</span>
                </label>
              </div>
            </div>
          )}

          {/* Result / Warnings */}
          {lastResult && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {lastResult.ok ? (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '7px 10px',
                    borderRadius: 'var(--radius-xs)',
                    background: 'var(--bg-surface)',
                    color: 'var(--status-ok)',
                    fontSize: 11,
                  }}
                >
                  <CheckCircle2 size={13} />
                  <span>
                    {lastResult.filePath
                      ? t('exportModal.exportedTo', { path: lastResult.filePath })
                      : t('exportModal.exportSuccess')}
                  </span>
                </div>
              ) : (
                lastResult.error && (
                  <div className="vec-warn-badge">
                    <AlertTriangle size={12} style={{ flexShrink: 0 }} />
                    <span>{lastResult.error}</span>
                  </div>
                )
              )}

              {lastResult.warnings.length > 0 && (
                <div className="vec-warn-badge" style={{ flexDirection: 'column' }}>
                  {lastResult.warnings.slice(0, 4).map((w, idx) => (
                    <div key={idx}>{w}</div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Actions */}
          <div
            style={{
              display: 'flex',
              justifyContent: 'flex-end',
              gap: 8,
              paddingTop: 4,
              borderTop: '1px solid var(--border-hairline)',
            }}
          >
            <button
              type="button"
              className="vec-btn vec-btn-outline"
              onClick={() => setShow(false)}
            >
              {t('actions.close')}
            </button>
            <button
              type="button"
              className="vec-btn vec-btn-primary"
              disabled={exporting}
              onClick={() => void handleRunExport()}
              data-testid="btn-confirm-export"
            >
              <Download size={13} />
              <span>
                {exporting
                  ? t('exportModal.exporting')
                  : t('exportModal.exportNow', { format })}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
