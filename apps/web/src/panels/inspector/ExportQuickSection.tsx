import React from 'react';
import { useTranslation } from 'react-i18next';
import { Columns3, Download, FileOutput } from 'lucide-react';
import { useEditorStore } from '../../store/editor-store.js';

export const ExportQuickSection: React.FC<{ hasSelection: boolean }> = ({
  hasSelection,
}) => {
  const { t } = useTranslation();
  const exportPng = useEditorStore((s) => s.exportPng);
  const exportSvg = useEditorStore((s) => s.exportSvg);
  const setShowStitchModal = useEditorStore((s) => s.setShowStitchModal);
  const setShowExportModal = useEditorStore((s) => s.setShowExportModal);

  return (
    <div className="vec-panel-section" data-testid="export-quick-section">
      <div className="vec-section-title">
        <span>{t('inspector.export')}</span>
      </div>
      <div className="vec-grid-2">
        <button
          type="button"
          className="vec-btn vec-btn-outline"
          onClick={() => void exportPng(hasSelection, 2)}
          data-testid="btn-quick-export-png"
        >
          <Download size={12} />
          <span>
            {hasSelection
              ? t('inspector.exportSelectionPng')
              : t('inspector.exportPagePng')}
          </span>
        </button>
        <button
          type="button"
          className="vec-btn vec-btn-outline"
          onClick={() => void exportSvg(hasSelection)}
          data-testid="btn-quick-export-svg"
        >
          <Download size={12} />
          <span>
            {hasSelection
              ? t('inspector.exportSelectionSvg')
              : t('inspector.exportPageSvg')}
          </span>
        </button>
      </div>
      <button
        type="button"
        className="vec-btn vec-btn-outline"
        style={{ width: '100%', marginTop: 6 }}
        onClick={() => setShowStitchModal(true)}
        data-testid="btn-quick-stitch-artboard"
      >
        <Columns3 size={12} />
        <span>{t('inspector.stitchArtboardShort')}</span>
      </button>
      <button
        type="button"
        className="vec-btn vec-btn-primary"
        style={{
          width: '100%',
          marginTop: 6,
          justifyContent: 'space-between',
        }}
        onClick={() => setShowExportModal(true)}
        data-testid={
          hasSelection
            ? 'btn-open-export-modal-selection'
            : 'btn-open-export-modal-page'
        }
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <FileOutput size={12} />
          <span>{t('inspector.openExportModal')}</span>
        </span>
        <span
          className="vec-kbd"
          style={{ color: 'rgba(255,255,255,0.82)', fontSize: 9.5 }}
        >
          Ctrl+Shift+E
        </span>
      </button>
    </div>
  );
};
