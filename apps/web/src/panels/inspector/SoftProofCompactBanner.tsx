import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { COLOR_MANAGEMENT_CAPABILITIES } from '@vector/effects';
import { useEditorStore } from '../../store/editor-store.js';

export const SoftProofCompactBanner: React.FC = () => {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const locale = useEditorStore((s) => s.locale);
  const softProofEnabled = useEditorStore((s) => s.softProofConfig.enabled);

  return (
    <div style={{ marginTop: 2 }} data-testid="soft-proof-compact-banner">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          padding: '4px 8px',
          borderRadius: 'var(--radius-xs)',
          background: 'var(--bg-surface)',
          border: '1px solid var(--border-hairline)',
          fontSize: 10.5,
        }}
      >
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            color: 'var(--text-secondary)',
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          <span
            style={{
              width: 6,
              height: 6,
              borderRadius: '50%',
              background: softProofEnabled
                ? 'var(--status-ok)'
                : 'var(--text-muted)',
              flexShrink: 0,
            }}
          />
          <span>{t('colorMgmt.compactSummary')}</span>
        </span>
        <button
          type="button"
          className="vec-btn vec-btn-sm"
          style={{ height: 20, padding: '0 5px', fontSize: 10 }}
          onClick={() => setExpanded((v) => !v)}
          data-testid="btn-toggle-softproof-details"
        >
          <span>
            {expanded ? t('colorMgmt.hideDetails') : t('colorMgmt.showDetails')}
          </span>
          {expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
        </button>
      </div>

      {expanded && (
        <div className="vec-spec-card" data-testid="soft-proof-details-card">
          <div className="vec-spec-card-title">
            {t('colorMgmt.capabilitiesTitle')}
          </div>
          {(locale === 'zh-CN'
            ? COLOR_MANAGEMENT_CAPABILITIES.supportedZh
            : COLOR_MANAGEMENT_CAPABILITIES.supported
          ).map((item) => (
            <div key={item} className="vec-spec-item">
              <span className="vec-spec-mark is-ok" aria-hidden="true">
                ✓
              </span>
              <span>{item}</span>
            </div>
          ))}
          {(locale === 'zh-CN'
            ? COLOR_MANAGEMENT_CAPABILITIES.unsupportedZh
            : COLOR_MANAGEMENT_CAPABILITIES.unsupported
          ).map((item) => (
            <div key={item} className="vec-spec-item is-unsupported">
              <span className="vec-spec-mark is-no" aria-hidden="true">
                ✕
              </span>
              <span>{item}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
