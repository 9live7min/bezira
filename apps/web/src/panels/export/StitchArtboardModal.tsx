import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  Columns3,
  GripVertical,
  LayoutGrid,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type { ArtboardRefScaleMode } from '@vector/core-doc';
import {
  MAX_CAPTURE_DIMENSION,
  MAX_CAPTURE_PIXEL_BUDGET,
} from '@vector/renderer';
import { LiveColorInput } from '../../components/LiveColorInput.js';
import { useEditorStore } from '../../store/editor-store.js';
import {
  collectSelectableArtboards,
  computeStitchLayout,
  type SelectableArtboardItem,
  type StitchAlignMode,
  type StitchArtboardConfig,
  type StitchArtboardSelectionEntry,
  type StitchFitMode,
  type StitchLayoutMode,
} from '../../store/stitch-helpers.js';

export const StitchArtboardModal: React.FC<{ onClose?: () => void }> = ({
  onClose,
}) => {
  const { t } = useTranslation();
  const show = useEditorStore((s) => s.showStitchModal);
  const setShow = useEditorStore((s) => s.setShowStitchModal);
  const tabs = useEditorStore((s) => s.tabs);
  const activeTabId = useEditorStore((s) => s.activeTabId);
  const docRevision = useEditorStore((s) => s.docRevision);
  const createStitchedArtboardFromWizard = useEditorStore(
    (s) => s.createStitchedArtboardFromWizard
  );

  const [selectedItems, setSelectedItems] = useState<
    Array<StitchArtboardSelectionEntry & { isExternalTab?: boolean }>
  >([]);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

  const [name, setName] = useState('');
  const [layout, setLayout] = useState<StitchLayoutMode>('VERTICAL');
  const [columns, setColumns] = useState(2);
  const [gap, setGap] = useState(40);
  const [padding, setPadding] = useState(48);
  const [backgroundColor, setBackgroundColor] = useState('#F7F8FB');
  const [align, setAlign] = useState<StitchAlignMode>('CENTER');
  const [fitMode, setFitMode] = useState<StitchFitMode>('NONE');
  const [fitTargetSize, setFitTargetSize] = useState(800);
  const [scaleMode, setScaleMode] = useState<ArtboardRefScaleMode>('CONTAIN');
  const [itemCornerRadius, setItemCornerRadius] = useState(0);
  const [showTitleBar, setShowTitleBar] = useState(false);
  const [titleText, setTitleText] = useState('');
  const [titleFontSize, setTitleFontSize] = useState(28);
  const [titleColor, setTitleColor] = useState('#141923');

  const closeModal = () => {
    setShow(false);
    onClose?.();
  };

  useEffect(() => {
    if (!show) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setShow(false);
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [show, setShow, onClose]);

  const availableArtboards = useMemo(() => {
    void docRevision;
    return collectSelectableArtboards(tabs, activeTabId);
  }, [tabs, activeTabId, docRevision]);

  useEffect(() => {
    if (!show) return;
    setName(t('stitch.defaultName'));
    setTitleText('');
    const currentTabItems = availableArtboards
      .filter((item) => !item.isExternalTab)
      .map((item) => ({
        tabId: item.tabId,
        pageId: item.pageId,
        nodeId: item.nodeId,
        name: item.name,
        width: item.width,
        height: item.height,
        isExternalTab: item.isExternalTab,
      }));
    setSelectedItems(currentTabItems);
  }, [show]);

  const config: StitchArtboardConfig = useMemo(
    () => ({
      name: name.trim() || t('stitch.defaultName'),
      layout,
      columns: Math.max(1, Math.min(12, columns)),
      gap: Math.max(0, gap),
      padding: Math.max(0, padding),
      backgroundColor,
      align,
      fitMode,
      fitTargetSize: Math.max(32, fitTargetSize),
      scaleMode,
      showTitleBar,
      titleText: titleText.trim() || name.trim() || t('stitch.defaultName'),
      titleFontSize: Math.max(12, titleFontSize),
      titleColor,
      itemCornerRadius: Math.max(0, itemCornerRadius),
      helperPageName: t('stitch.helperPageName'),
    }),
    [
      name,
      layout,
      columns,
      gap,
      padding,
      backgroundColor,
      align,
      fitMode,
      fitTargetSize,
      scaleMode,
      showTitleBar,
      titleText,
      titleFontSize,
      titleColor,
      itemCornerRadius,
      t,
    ]
  );

  const layoutPreview = useMemo(
    () => computeStitchLayout(selectedItems, config),
    [selectedItems, config]
  );

  if (!show) return null;

  const isSelected = (item: SelectableArtboardItem) =>
    selectedItems.some(
      (s) => s.tabId === item.tabId && s.nodeId === item.nodeId
    );

  const toggleItem = (item: SelectableArtboardItem) => {
    setSelectedItems((prev) => {
      const idx = prev.findIndex(
        (s) => s.tabId === item.tabId && s.nodeId === item.nodeId
      );
      if (idx >= 0) {
        return prev.filter((_, i) => i !== idx);
      }
      return [
        ...prev,
        {
          tabId: item.tabId,
          pageId: item.pageId,
          nodeId: item.nodeId,
          name: item.name,
          width: item.width,
          height: item.height,
          isExternalTab: item.isExternalTab,
        },
      ];
    });
  };

  const moveItem = (index: number, delta: -1 | 1) => {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= selectedItems.length) return;
    setSelectedItems((prev) => {
      const copy = [...prev];
      const [removed] = copy.splice(index, 1);
      copy.splice(nextIdx, 0, removed!);
      return copy;
    });
  };

  const reorderDrop = (targetIdx: number) => {
    if (dragIndex === null || dragIndex === targetIdx) {
      setDragIndex(null);
      setDragOverIndex(null);
      return;
    }
    setSelectedItems((prev) => {
      const copy = [...prev];
      const [removed] = copy.splice(dragIndex, 1);
      copy.splice(targetIdx, 0, removed!);
      return copy;
    });
    setDragIndex(null);
    setDragOverIndex(null);
  };

  const hasExternalSelection = selectedItems.some((item) => item.isExternalTab);
  const exceedsBudget =
    layoutPreview.width > MAX_CAPTURE_DIMENSION ||
    layoutPreview.height > MAX_CAPTURE_DIMENSION ||
    layoutPreview.width * layoutPreview.height > MAX_CAPTURE_PIXEL_BUDGET;

  const handleCreate = () => {
    if (selectedItems.length === 0) return;
    const createdId = createStitchedArtboardFromWizard(selectedItems, config);
    if (createdId) {
      closeModal();
    }
  };

  return (
    <div
      className="vec-modal-backdrop"
      style={{ paddingTop: '5vh' }}
      onClick={closeModal}
      data-testid="stitch-artboard-modal"
    >
      <div
        className="vec-palette"
        style={{ width: 'min(780px, calc(100vw - 32px))' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="vec-panel-header"
          style={{ height: 40, padding: '0 14px' }}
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
            <Columns3 size={14} color="var(--accent)" />
            <span>{t('stitch.title')}</span>
          </span>
          <button
            type="button"
            className="vec-btn vec-btn-icon vec-btn-sm"
            aria-label={t('actions.close')}
            onClick={closeModal}
          >
            <X size={14} />
          </button>
        </div>

        <div
          style={{
            padding: 14,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            maxHeight: '78vh',
            overflowY: 'auto',
          }}
        >
          <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
            {t('stitch.subtitle')}
          </div>

          {/* Two-Column Source Picker + Reorder Queue */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: 10,
            }}
          >
            {/* Available Artboards */}
            <div
              style={{
                border: '1px solid var(--border-hairline)',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--bg-surface)',
                display: 'flex',
                flexDirection: 'column',
                minHeight: 190,
                maxHeight: 230,
              }}
            >
              <div
                style={{
                  padding: '6px 9px',
                  fontSize: 10.5,
                  fontWeight: 600,
                  color: 'var(--text-secondary)',
                  borderBottom: '1px solid var(--border-hairline)',
                }}
              >
                {t('stitch.availableArtboards')}
              </div>
              <div
                className="vec-scroll"
                style={{
                  flex: 1,
                  padding: 6,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }}
              >
                {availableArtboards.length === 0 ? (
                  <div
                    style={{
                      fontSize: 11,
                      color: 'var(--text-muted)',
                      padding: 8,
                    }}
                  >
                    {t('stitch.emptyAvailable')}
                  </div>
                ) : (
                  availableArtboards.map((item) => {
                    const checked = isSelected(item);
                    return (
                      <button
                        key={`${item.tabId}:${item.nodeId}`}
                        type="button"
                        onClick={() => toggleItem(item)}
                        data-testid={`stitch-avail-${item.nodeId}`}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          padding: '5px 7px',
                          borderRadius: 'var(--radius-xs)',
                          border: checked
                            ? '1px solid var(--accent)'
                            : '1px solid var(--border-hairline)',
                          background: checked
                            ? 'var(--accent-muted)'
                            : 'var(--bg-panel-elevated)',
                          cursor: 'pointer',
                          textAlign: 'left',
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            minWidth: 0,
                            flex: 1,
                          }}
                        >
                          <span
                            style={{
                              width: 14,
                              height: 14,
                              borderRadius: 4,
                              border: checked
                                ? '1px solid var(--accent)'
                                : '1px solid var(--border-strong)',
                              background: checked
                                ? 'var(--accent)'
                                : 'transparent',
                              color: '#fff',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              flexShrink: 0,
                            }}
                          >
                            {checked ? <Check size={10} /> : <Plus size={9} />}
                          </span>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div
                              style={{
                                fontSize: 11,
                                fontWeight: 500,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {item.name}
                            </div>
                            <div
                              style={{
                                fontSize: 9.5,
                                color: 'var(--text-muted)',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {item.docTitle} / {item.pageName}
                            </div>
                          </div>
                        </div>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 4,
                            flexShrink: 0,
                          }}
                        >
                          {item.isExternalTab && (
                            <span className="vec-badge">
                              {t('stitch.externalTabBadge')}
                            </span>
                          )}
                          <span
                            className="tabular-nums"
                            style={{
                              fontSize: 10,
                              color: 'var(--text-muted)',
                            }}
                          >
                            {item.width}×{item.height}
                          </span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* Selected Order Queue */}
            <div
              style={{
                border: '1px solid var(--border-hairline)',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--bg-surface)',
                display: 'flex',
                flexDirection: 'column',
                minHeight: 190,
                maxHeight: 230,
              }}
            >
              <div
                style={{
                  padding: '6px 9px',
                  fontSize: 10.5,
                  fontWeight: 600,
                  color: 'var(--text-secondary)',
                  borderBottom: '1px solid var(--border-hairline)',
                }}
              >
                {t('stitch.selectedOrder', { count: selectedItems.length })}
              </div>
              <div
                className="vec-scroll"
                style={{
                  flex: 1,
                  padding: 6,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }}
              >
                {selectedItems.length === 0 ? (
                  <div
                    style={{
                      fontSize: 11,
                      color: 'var(--text-muted)',
                      padding: 8,
                    }}
                  >
                    {t('stitch.emptySelected')}
                  </div>
                ) : (
                  selectedItems.map((item, idx) => (
                    <div
                      key={`${item.tabId}:${item.nodeId}:${idx}`}
                      draggable
                      onDragStart={() => setDragIndex(idx)}
                      onDragOver={(e) => {
                        e.preventDefault();
                        if (dragOverIndex !== idx) setDragOverIndex(idx);
                      }}
                      onDragLeave={() => {
                        if (dragOverIndex === idx) setDragOverIndex(null);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        reorderDrop(idx);
                      }}
                      onDragEnd={() => {
                        setDragIndex(null);
                        setDragOverIndex(null);
                      }}
                      data-testid={`stitch-selected-${item.nodeId}`}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                        padding: '4px 6px',
                        borderRadius: 'var(--radius-xs)',
                        border:
                          dragOverIndex === idx
                            ? '1px solid var(--accent)'
                            : '1px solid var(--border-hairline)',
                        background: 'var(--bg-panel-elevated)',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 5,
                          minWidth: 0,
                          flex: 1,
                        }}
                      >
                        <GripVertical
                          size={12}
                          color="var(--text-muted)"
                          style={{ cursor: 'grab', flexShrink: 0 }}
                        />
                        <span
                          className="tabular-nums"
                          style={{
                            fontSize: 10,
                            color: 'var(--text-muted)',
                            minWidth: 14,
                          }}
                        >
                          {idx + 1}.
                        </span>
                        <span
                          style={{
                            fontSize: 11,
                            fontWeight: 500,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {item.name}
                        </span>
                      </div>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 2,
                          flexShrink: 0,
                        }}
                      >
                        <button
                          type="button"
                          className="vec-btn vec-btn-icon vec-btn-sm"
                          disabled={idx === 0}
                          title={t('stitch.moveUp')}
                          onClick={() => moveItem(idx, -1)}
                          data-testid={`stitch-move-up-${idx}`}
                        >
                          <ArrowUp size={11} />
                        </button>
                        <button
                          type="button"
                          className="vec-btn vec-btn-icon vec-btn-sm"
                          disabled={idx === selectedItems.length - 1}
                          title={t('stitch.moveDown')}
                          onClick={() => moveItem(idx, 1)}
                          data-testid={`stitch-move-down-${idx}`}
                        >
                          <ArrowDown size={11} />
                        </button>
                        <button
                          type="button"
                          className="vec-btn vec-btn-icon vec-btn-sm"
                          title={t('stitch.removeItem')}
                          onClick={() =>
                            setSelectedItems((prev) =>
                              prev.filter((_, i) => i !== idx)
                            )
                          }
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          {hasExternalSelection && (
            <div className="vec-warn-badge">
              <AlertTriangle size={12} style={{ flexShrink: 0, marginTop: 1 }} />
              <span>{t('stitch.crossTabNotice')}</span>
            </div>
          )}

          {/* Layout & Appearance Config */}
          <div
            style={{
              border: '1px solid var(--border-hairline)',
              borderRadius: 'var(--radius-sm)',
              padding: 10,
              display: 'flex',
              flexDirection: 'column',
              gap: 9,
            }}
          >
            <div className="vec-grid-2">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                  {t('stitch.artboardName')}
                </span>
                <input
                  type="text"
                  className="vec-input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  data-testid="stitch-name-input"
                />
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                  {t('stitch.layoutMode')}
                </span>
                <div className="vec-segmented">
                  {(
                    [
                      ['VERTICAL', t('stitch.layoutVertical')],
                      ['HORIZONTAL', t('stitch.layoutHorizontal')],
                      ['GRID', t('stitch.layoutGrid')],
                    ] as const
                  ).map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      className={layout === mode ? 'is-active' : ''}
                      onClick={() => setLayout(mode)}
                      data-testid={`stitch-layout-${mode.toLowerCase()}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns:
                  layout === 'GRID' ? 'repeat(4, 1fr)' : 'repeat(3, 1fr)',
                gap: 8,
              }}
            >
              {layout === 'GRID' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                    {t('stitch.columns')}
                  </span>
                  <input
                    type="number"
                    className="vec-input tabular-nums"
                    min={1}
                    max={12}
                    value={columns}
                    onChange={(e) =>
                      setColumns(
                        Math.max(1, Math.min(12, Number(e.target.value) || 2))
                      )
                    }
                    data-testid="stitch-columns-input"
                  />
                </div>
              )}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                  {t('stitch.gap')}
                </span>
                <input
                  type="number"
                  className="vec-input tabular-nums"
                  min={0}
                  max={400}
                  value={gap}
                  onChange={(e) =>
                    setGap(Math.max(0, Number(e.target.value) || 0))
                  }
                />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                  {t('stitch.padding')}
                </span>
                <input
                  type="number"
                  className="vec-input tabular-nums"
                  min={0}
                  max={400}
                  value={padding}
                  onChange={(e) =>
                    setPadding(Math.max(0, Number(e.target.value) || 0))
                  }
                />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                  {t('stitch.itemCornerRadius')}
                </span>
                <input
                  type="number"
                  className="vec-input tabular-nums"
                  min={0}
                  max={120}
                  value={itemCornerRadius}
                  onChange={(e) =>
                    setItemCornerRadius(
                      Math.max(0, Number(e.target.value) || 0)
                    )
                  }
                />
              </div>
            </div>

            <div className="vec-grid-3">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                  {t('stitch.align')}
                </span>
                <select
                  className="vec-select"
                  value={align}
                  onChange={(e) => setAlign(e.target.value as StitchAlignMode)}
                >
                  <option value="START">{t('stitch.alignStart')}</option>
                  <option value="CENTER">{t('stitch.alignCenter')}</option>
                  <option value="END">{t('stitch.alignEnd')}</option>
                </select>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                  {t('stitch.fitMode')}
                </span>
                <select
                  className="vec-select"
                  value={fitMode}
                  onChange={(e) => setFitMode(e.target.value as StitchFitMode)}
                >
                  <option value="NONE">{t('stitch.fitNone')}</option>
                  <option value="FIT_WIDTH">{t('stitch.fitWidth')}</option>
                  <option value="FIT_HEIGHT">{t('stitch.fitHeight')}</option>
                </select>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                  {fitMode === 'NONE'
                    ? t('stitch.scaleMode')
                    : t('stitch.fitTargetSize')}
                </span>
                {fitMode === 'NONE' ? (
                  <select
                    className="vec-select"
                    value={scaleMode}
                    onChange={(e) =>
                      setScaleMode(e.target.value as ArtboardRefScaleMode)
                    }
                  >
                    <option value="CONTAIN">
                      {t('artboardRef.scaleModes.CONTAIN')}
                    </option>
                    <option value="COVER">
                      {t('artboardRef.scaleModes.COVER')}
                    </option>
                    <option value="STRETCH">
                      {t('artboardRef.scaleModes.STRETCH')}
                    </option>
                  </select>
                ) : (
                  <input
                    type="number"
                    className="vec-input tabular-nums"
                    min={64}
                    max={8192}
                    value={fitTargetSize}
                    onChange={(e) =>
                      setFitTargetSize(
                        Math.max(32, Number(e.target.value) || 800)
                      )
                    }
                  />
                )}
              </div>
            </div>

            <div className="vec-grid-2">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                  {t('stitch.background')}
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <LiveColorInput
                    ariaLabel={t('stitch.background')}
                    value={backgroundColor}
                    onPreview={setBackgroundColor}
                    onCommit={setBackgroundColor}
                  />
                  <input
                    type="text"
                    className="vec-input tabular-nums"
                    value={backgroundColor}
                    onChange={(e) => setBackgroundColor(e.target.value)}
                  />
                </div>
              </div>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'flex-end',
                  paddingBottom: 4,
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
                    checked={showTitleBar}
                    onChange={(e) => setShowTitleBar(e.target.checked)}
                    data-testid="stitch-show-title-bar"
                  />
                  <span>{t('stitch.showTitleBar')}</span>
                </label>
              </div>
            </div>

            {showTitleBar && (
              <div className="vec-grid-3">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                    {t('stitch.titleText')}
                  </span>
                  <input
                    type="text"
                    className="vec-input"
                    placeholder={name || t('stitch.defaultName')}
                    value={titleText}
                    onChange={(e) => setTitleText(e.target.value)}
                  />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                    {t('stitch.titleFontSize')}
                  </span>
                  <input
                    type="number"
                    className="vec-input tabular-nums"
                    min={12}
                    max={144}
                    value={titleFontSize}
                    onChange={(e) =>
                      setTitleFontSize(
                        Math.max(12, Number(e.target.value) || 28)
                      )
                    }
                  />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                    {t('stitch.titleColor')}
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <LiveColorInput
                      ariaLabel={t('stitch.titleColor')}
                      value={titleColor}
                      onPreview={setTitleColor}
                      onCommit={setTitleColor}
                    />
                    <input
                      type="text"
                      className="vec-input tabular-nums"
                      value={titleColor}
                      onChange={(e) => setTitleColor(e.target.value)}
                    />
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Footer Preview + Actions */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              paddingTop: 6,
              borderTop: '1px solid var(--border-hairline)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span
                className="tabular-nums"
                style={{
                  fontSize: 11,
                  color: exceedsBudget
                    ? 'var(--warn-text)'
                    : 'var(--text-secondary)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                }}
                data-testid="stitch-preview-dimensions"
              >
                <LayoutGrid size={12} />
                <span>
                  {t('stitch.previewDimensions', {
                    width: layoutPreview.width,
                    height: layoutPreview.height,
                  })}
                </span>
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                className="vec-btn vec-btn-outline"
                onClick={closeModal}
              >
                {t('actions.close')}
              </button>
              <button
                type="button"
                className="vec-btn vec-btn-primary"
                disabled={selectedItems.length === 0}
                onClick={handleCreate}
                data-testid="btn-create-stitched-artboard"
              >
                <Columns3 size={13} />
                <span>{t('stitch.createBtn')}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
