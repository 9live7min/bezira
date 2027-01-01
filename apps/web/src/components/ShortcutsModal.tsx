import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RotateCcw, Search, X } from 'lucide-react';
import {
  keyboardEventToCombo,
  SHORTCUT_DEFINITIONS,
  useKeymapStore,
  type ShortcutActionId,
} from '../keymap/KeymapStore.js';
import { useEditorStore } from '../store/editor-store.js';

const CATEGORY_LABEL_KEYS: Record<
  'tool' | 'edit' | 'layer' | 'view',
  string
> = {
  tool: 'shortcuts.catTool',
  edit: 'shortcuts.catEdit',
  layer: 'shortcuts.catLayer',
  view: 'shortcuts.catView',
};

export const ShortcutsModal: React.FC = () => {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [capturingId, setCapturingId] = useState<ShortcutActionId | null>(null);
  const [conflictInfo, setConflictInfo] = useState<{
    actionId: ShortcutActionId;
    combo: string;
    conflictWith: ShortcutActionId;
  } | null>(null);

  const open = useEditorStore((s) => s.shortcutsModalOpen);
  const setOpen = useEditorStore((s) => s.setShortcutsModalOpen);
  const bindings = useKeymapStore((s) => s.bindings);
  const rebindShortcut = useKeymapStore((s) => s.rebindShortcut);
  const resetToDefaults = useKeymapStore((s) => s.resetToDefaults);

  useEffect(() => {
    if (!open) {
      setCapturingId(null);
      setConflictInfo(null);
      setQuery('');
    }
  }, [open]);

  useEffect(() => {
    if (!open || capturingId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, capturingId, setOpen]);

  useEffect(() => {
    if (!open || !capturingId) return;

    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.key === 'Escape') {
        setCapturingId(null);
        setConflictInfo(null);
        return;
      }

      const combo = keyboardEventToCombo(e);
      if (!combo) return;

      const res = rebindShortcut(capturingId, combo);
      if (res.ok) {
        setCapturingId(null);
        setConflictInfo(null);
      } else if (res.conflictWith) {
        setConflictInfo({
          actionId: capturingId,
          combo,
          conflictWith: res.conflictWith,
        });
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, capturingId, rebindShortcut]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return SHORTCUT_DEFINITIONS;
    return SHORTCUT_DEFINITIONS.filter((def) => {
      const label = t(def.labelKey).toLowerCase();
      const combo = bindings[def.id].toLowerCase();
      return (
        label.includes(q) ||
        combo.includes(q) ||
        def.id.toLowerCase().includes(q)
      );
    });
  }, [bindings, query, t]);

  if (!open) return null;

  const conflictDef = conflictInfo
    ? SHORTCUT_DEFINITIONS.find((d) => d.id === conflictInfo.conflictWith)
    : null;

  return (
    <div
      className="vec-modal-backdrop"
      onClick={() => setOpen(false)}
      data-testid="shortcuts-modal-backdrop"
    >
      <div
        className="vec-palette"
        style={{ width: 'min(580px, calc(100vw - 32px))' }}
        onClick={(e) => e.stopPropagation()}
        data-testid="shortcuts-modal"
      >
        <div
          className="vec-panel-header"
          style={{ height: 34, padding: '0 10px' }}
        >
          <span>{t('shortcuts.title')}</span>
          <div className="vec-topbar-group">
            <button
              type="button"
              className="vec-btn vec-btn-outline vec-btn-sm"
              onClick={() => {
                resetToDefaults();
                setConflictInfo(null);
                setCapturingId(null);
              }}
              data-testid="btn-reset-shortcuts"
            >
              <RotateCcw size={11} />
              <span>{t('shortcuts.resetDefaults')}</span>
            </button>
            <button
              type="button"
              className="vec-btn vec-btn-icon vec-btn-sm"
              aria-label={t('actions.close')}
              onClick={() => setOpen(false)}
            >
              <X size={13} />
            </button>
          </div>
        </div>

        <div className="vec-palette-header">
          <Search size={14} color="var(--text-muted)" />
          <input
            className="vec-input"
            placeholder={t('shortcuts.searchPlaceholder')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        {conflictInfo && conflictDef && (
          <div
            className="vec-warn-badge"
            style={{
              margin: '6px 8px 0',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
            data-testid="shortcut-conflict-banner"
          >
            <span>
              {conflictInfo.combo}:{' '}
              {t('shortcuts.conflictMsg', { name: t(conflictDef.labelKey) })}
            </span>
            <div className="vec-topbar-group">
              <button
                type="button"
                className="vec-btn vec-btn-outline vec-btn-sm"
                onClick={() => {
                  rebindShortcut(conflictInfo.actionId, conflictInfo.combo, {
                    swapOnConflict: true,
                  });
                  setConflictInfo(null);
                  setCapturingId(null);
                }}
              >
                {t('shortcuts.swapBtn')}
              </button>
              <button
                type="button"
                className="vec-btn vec-btn-sm"
                onClick={() => {
                  setConflictInfo(null);
                  setCapturingId(null);
                }}
              >
                {t('shortcuts.cancelBtn')}
              </button>
            </div>
          </div>
        )}

        <div className="vec-palette-list" style={{ maxHeight: 380 }}>
          {filtered.map((def) => {
            const isCapturing = capturingId === def.id;
            return (
              <div
                key={def.id}
                className="vec-palette-item"
                style={{ cursor: 'default' }}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span
                    style={{
                      fontSize: 10,
                      color: 'var(--text-muted)',
                      minWidth: 52,
                    }}
                  >
                    {t(CATEGORY_LABEL_KEYS[def.category])}
                  </span>
                  <span>{t(def.labelKey)}</span>
                </span>
                <button
                  type="button"
                  className={`vec-btn vec-btn-outline vec-btn-sm ${isCapturing ? 'is-active' : ''}`}
                  style={{ fontFamily: 'var(--font-mono)', minWidth: 96 }}
                  onClick={() => {
                    setConflictInfo(null);
                    setCapturingId(isCapturing ? null : def.id);
                  }}
                  data-testid={`rebind-${def.id}`}
                >
                  {isCapturing ? t('shortcuts.pressKeys') : bindings[def.id]}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
