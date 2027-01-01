import React from 'react';
import { useTranslation } from 'react-i18next';
import { Eye, Grid3X3, LayoutGrid, Magnet, Ruler, X } from 'lucide-react';
import { useEditorStore } from '../store/editor-store.js';

export const StatusBar: React.FC = () => {
  const { t } = useTranslation();

  const docRevision = useEditorStore((s) => s.docRevision);
  const getActiveTab = useEditorStore((s) => s.getActiveTab);
  const activeTool = useEditorStore((s) => s.activeTool);
  const editingPathNodeId = useEditorStore((s) => s.editingPathNodeId);
  const cursorWorld = useEditorStore((s) => s.cursorWorld);
  const showGrid = useEditorStore((s) => s.showGrid);
  const showLayoutGrids = useEditorStore((s) => s.showLayoutGrids);
  const showRulers = useEditorStore((s) => s.showRulers);
  const snapObjects = useEditorStore((s) => s.snapObjects);
  const snapPixel = useEditorStore((s) => s.snapPixel);
  const softProofConfig = useEditorStore((s) => s.softProofConfig);
  const lastError = useEditorStore((s) => s.lastError);

  const zoomTo100 = useEditorStore((s) => s.zoomTo100);
  const toggleGrid = useEditorStore((s) => s.toggleGrid);
  const toggleLayoutGrids = useEditorStore((s) => s.toggleLayoutGrids);
  const toggleRulers = useEditorStore((s) => s.toggleRulers);
  const toggleSnapObjects = useEditorStore((s) => s.toggleSnapObjects);
  const toggleSnapPixel = useEditorStore((s) => s.toggleSnapPixel);
  const toggleSoftProof = useEditorStore((s) => s.toggleSoftProof);
  const clearError = useEditorStore((s) => s.clearError);

  void docRevision;
  const tab = getActiveTab();
  const zoomPct = Math.round(tab.camera.zoom * 100);
  const actorLabel = t(`status.actors.${tab.lastActor}`, {
    defaultValue: tab.lastActor,
  });
  const toolHint = editingPathNodeId
    ? t('status.toolHints.PATH_EDIT')
    : t(`status.toolHints.${activeTool}`);

  return (
    <footer className="vec-statusbar" data-testid="status-bar">
      <div className="vec-topbar-group" style={{ gap: 10, flex: '1 1 auto', minWidth: 0 }}>
        <button
          type="button"
          className="vec-pill tabular-nums"
          title={t('actions.zoom100')}
          onClick={() => zoomTo100()}
        >
          {zoomPct}%
        </button>

        <span
          className="tabular-nums"
          style={{ fontFamily: 'var(--font-mono)', fontSize: 10, flexShrink: 0 }}
        >
          X {cursorWorld.x.toFixed(1)} · Y {cursorWorld.y.toFixed(1)}
        </span>

        <span style={{ flexShrink: 0 }}>
          {tab.selection.length > 0
            ? t('status.selected', { count: tab.selection.length })
            : t('status.noneSelected')}
        </span>

        <span className="tabular-nums" style={{ flexShrink: 0 }}>
          {t('status.version', { version: tab.version })}
        </span>

        <span className="vec-pill" style={{ cursor: 'default', flexShrink: 0 }}>
          {t('status.actor')}: {actorLabel}
        </span>

        <span
          className="vec-status-hint"
          title={toolHint}
          data-testid="status-tool-hint"
        >
          {toolHint}
        </span>

        {lastError && (
          <button
            type="button"
            className="vec-pill"
            style={{
              borderColor: 'var(--status-err)',
              color: 'var(--status-err)',
              flexShrink: 0,
            }}
            onClick={() => clearError()}
            title={lastError}
          >
            <span>{lastError.slice(0, 64)}</span>
            <X size={10} />
          </button>
        )}
      </div>

      <div className="vec-topbar-group" style={{ gap: 4, flexShrink: 0 }}>
        <button
          type="button"
          className={`vec-btn vec-btn-sm ${showGrid ? 'is-active' : ''}`}
          onClick={() => toggleGrid()}
        >
          <Grid3X3 size={11} />
          <span>{t('status.grid')}</span>
        </button>
        <button
          type="button"
          className={`vec-btn vec-btn-sm ${showLayoutGrids ? 'is-active' : ''}`}
          onClick={() => toggleLayoutGrids()}
        >
          <LayoutGrid size={11} />
          <span>{t('status.layoutGrids')}</span>
        </button>
        <button
          type="button"
          className={`vec-btn vec-btn-sm ${showRulers ? 'is-active' : ''}`}
          onClick={() => toggleRulers()}
        >
          <Ruler size={11} />
          <span>{t('status.rulers')}</span>
        </button>
        <button
          type="button"
          className={`vec-btn vec-btn-sm ${snapObjects ? 'is-active' : ''}`}
          onClick={() => toggleSnapObjects()}
        >
          <Magnet size={11} />
          <span>{t('status.snapObj')}</span>
        </button>
        <button
          type="button"
          className={`vec-btn vec-btn-sm ${snapPixel ? 'is-active' : ''}`}
          onClick={() => toggleSnapPixel()}
        >
          <span>{t('status.snapPx')}</span>
        </button>
        <button
          type="button"
          className={`vec-btn vec-btn-sm ${softProofConfig.enabled ? 'is-active' : ''}`}
          onClick={() => toggleSoftProof()}
          title={t('colorMgmt.softProofTooltip')}
          data-testid="btn-toggle-soft-proof"
        >
          <Eye size={11} />
          <span>{t('status.softProof')}</span>
        </button>
      </div>
    </footer>
  );
};
