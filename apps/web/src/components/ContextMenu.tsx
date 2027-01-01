import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useKeymapStore } from '../keymap/KeymapStore.js';
import { useEditorStore } from '../store/editor-store.js';

export interface ContextMenuState {
  x: number;
  y: number;
}

export const ContextMenu: React.FC<{
  position: ContextMenuState | null;
  onClose: () => void;
}> = ({ position, onClose }) => {
  const { t } = useTranslation();
  const keyBindings = useKeymapStore((s) => s.bindings);

  const getActiveTab = useEditorStore((s) => s.getActiveTab);
  const clipboardBundle = useEditorStore((s) => s.clipboardBundle);
  const copySelectionToClipboard = useEditorStore(
    (s) => s.copySelectionToClipboard
  );
  const pasteFromClipboard = useEditorStore((s) => s.pasteFromClipboard);
  const duplicateSelection = useEditorStore((s) => s.duplicateSelection);
  const groupSelection = useEditorStore((s) => s.groupSelection);
  const ungroupSelection = useEditorStore((s) => s.ungroupSelection);
  const booleanOperate = useEditorStore((s) => s.booleanOperate);
  const toggleMask = useEditorStore((s) => s.toggleMask);
  const createComponent = useEditorStore((s) => s.createComponent);
  const reorderNode = useEditorStore((s) => s.reorderNode);
  const toggleNodeLock = useEditorStore((s) => s.toggleNodeLock);
  const toggleNodeVisibility = useEditorStore((s) => s.toggleNodeVisibility);
  const deleteSelection = useEditorStore((s) => s.deleteSelection);
  const setPendingAnnotationTarget = useEditorStore(
    (s) => s.setPendingAnnotationTarget
  );
  const copySelectionContext = useEditorStore((s) => s.copySelectionContext);
  const copySelectionAsPng = useEditorStore((s) => s.copySelectionAsPng);
  const copySelectionAsSvg = useEditorStore((s) => s.copySelectionAsSvg);
  const createArtboardRefFromNode = useEditorStore(
    (s) => s.createArtboardRefFromNode
  );
  const jumpToSourceArtboard = useEditorStore((s) => s.jumpToSourceArtboard);
  const detachArtboardRefToCopy = useEditorStore(
    (s) => s.detachArtboardRefToCopy
  );

  useEffect(() => {
    if (!position) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest('[data-testid="context-menu"]')) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [position, onClose]);

  if (!position) return null;

  const tab = getActiveTab();
  const doc = tab.store.getState();
  const hasSelection = tab.selection.length > 0;
  const singleId = tab.selection.length === 1 ? tab.selection[0]! : null;
  const singleNode = singleId ? doc.nodes[singleId] : null;
  const canUngroup = Boolean(singleNode && singleNode.type === 'GROUP');
  const canBoolean = tab.selection.length >= 2;

  const left = Math.max(
    8,
    Math.min(
      position.x,
      typeof window !== 'undefined' ? window.innerWidth - 230 : position.x
    )
  );
  const top = Math.max(
    8,
    Math.min(
      position.y,
      typeof window !== 'undefined' ? window.innerHeight - 440 : position.y
    )
  );

  const run = (fn: () => void) => {
    fn();
    onClose();
  };

  return (
    <div
      className="vec-context-menu"
      style={{ left, top }}
      data-testid="context-menu"
      role="menu"
    >
      <button
        type="button"
        className="vec-dropdown-item"
        disabled={!hasSelection}
        onClick={() => run(() => copySelectionToClipboard())}
      >
        <span>{t('contextMenu.copy')}</span>
        <span className="vec-kbd">{keyBindings['edit.copy']}</span>
      </button>
      <button
        type="button"
        className="vec-dropdown-item"
        disabled={!hasSelection}
        data-testid="ctx-copy-as-png"
        onClick={() => run(() => void copySelectionAsPng(2))}
      >
        <span>{t('contextMenu.copyAsPng')}</span>
      </button>
      <button
        type="button"
        className="vec-dropdown-item"
        disabled={!hasSelection}
        data-testid="ctx-copy-as-svg"
        onClick={() => run(() => void copySelectionAsSvg())}
      >
        <span>{t('contextMenu.copyAsSvg')}</span>
      </button>
      <button
        type="button"
        className="vec-dropdown-item"
        disabled={!clipboardBundle}
        onClick={() => run(() => pasteFromClipboard())}
      >
        <span>{t('contextMenu.paste')}</span>
        <span className="vec-kbd">{keyBindings['edit.paste']}</span>
      </button>
      <button
        type="button"
        className="vec-dropdown-item"
        disabled={!hasSelection}
        onClick={() => run(() => duplicateSelection())}
      >
        <span>{t('contextMenu.duplicate')}</span>
        <span className="vec-kbd">{keyBindings['edit.duplicate']}</span>
      </button>

      {singleNode && singleNode.type === 'FRAME' && (
        <>
          <div className="vec-context-sep" />
          <button
            type="button"
            className="vec-dropdown-item"
            data-testid="ctx-create-artboard-ref"
            onClick={() => run(() => createArtboardRefFromNode(singleId!))}
          >
            <span>{t('contextMenu.createArtboardRef')}</span>
          </button>
        </>
      )}

      {singleNode && singleNode.type === 'ARTBOARD_REF' && (
        <>
          <div className="vec-context-sep" />
          <button
            type="button"
            className="vec-dropdown-item"
            data-testid="ctx-jump-source-artboard"
            onClick={() => run(() => jumpToSourceArtboard(singleId!))}
          >
            <span>{t('contextMenu.jumpToSourceArtboard')}</span>
          </button>
          <button
            type="button"
            className="vec-dropdown-item"
            data-testid="ctx-detach-artboard-ref"
            onClick={() => run(() => detachArtboardRefToCopy(singleId!))}
          >
            <span>{t('contextMenu.detachArtboardRef')}</span>
          </button>
        </>
      )}

      <div className="vec-context-sep" />

      <button
        type="button"
        className="vec-dropdown-item"
        disabled={!hasSelection}
        onClick={() => run(() => groupSelection())}
      >
        <span>{t('contextMenu.group')}</span>
        <span className="vec-kbd">{keyBindings['edit.group']}</span>
      </button>
      {canUngroup && (
        <button
          type="button"
          className="vec-dropdown-item"
          onClick={() => run(() => ungroupSelection())}
        >
          <span>{t('contextMenu.ungroup')}</span>
          <span className="vec-kbd">{keyBindings['edit.ungroup']}</span>
        </button>
      )}

      {canBoolean && (
        <>
          <div className="vec-context-sep" />
          <button
            type="button"
            className="vec-dropdown-item"
            onClick={() => run(() => void booleanOperate('UNION', true))}
          >
            <span>{t('contextMenu.booleanUnion')}</span>
          </button>
          <button
            type="button"
            className="vec-dropdown-item"
            onClick={() => run(() => void booleanOperate('SUBTRACT', true))}
          >
            <span>{t('contextMenu.booleanSubtract')}</span>
          </button>
          <button
            type="button"
            className="vec-dropdown-item"
            onClick={() => run(() => void booleanOperate('INTERSECT', true))}
          >
            <span>{t('contextMenu.booleanIntersect')}</span>
          </button>
          <button
            type="button"
            className="vec-dropdown-item"
            onClick={() => run(() => void booleanOperate('EXCLUDE', true))}
          >
            <span>{t('contextMenu.booleanExclude')}</span>
          </button>
          <button
            type="button"
            className="vec-dropdown-item"
            onClick={() => run(() => void booleanOperate('DIVIDE', false))}
          >
            <span>{t('contextMenu.booleanDivide')}</span>
          </button>
        </>
      )}

      <div className="vec-context-sep" />

      <button
        type="button"
        className="vec-dropdown-item"
        disabled={!hasSelection}
        onClick={() => run(() => toggleMask('ALPHA'))}
      >
        <span>{t('contextMenu.toggleMask')}</span>
        <span className="vec-kbd">{keyBindings['layer.mask']}</span>
      </button>
      <button
        type="button"
        className="vec-dropdown-item"
        disabled={!singleId}
        onClick={() => run(() => createComponent())}
      >
        <span>{t('contextMenu.createComponent')}</span>
        <span className="vec-kbd">{keyBindings['layer.createComponent']}</span>
      </button>

      {singleId && (
        <>
          <div className="vec-context-sep" />
          <button
            type="button"
            className="vec-dropdown-item"
            onClick={() => run(() => reorderNode(singleId, 'up'))}
          >
            <span>{t('contextMenu.bringForward')}</span>
          </button>
          <button
            type="button"
            className="vec-dropdown-item"
            onClick={() => run(() => reorderNode(singleId, 'down'))}
          >
            <span>{t('contextMenu.sendBackward')}</span>
          </button>
          <button
            type="button"
            className="vec-dropdown-item"
            onClick={() => run(() => toggleNodeLock(singleId))}
          >
            <span>{t('contextMenu.toggleLock')}</span>
          </button>
          <button
            type="button"
            className="vec-dropdown-item"
            onClick={() => run(() => toggleNodeVisibility(singleId))}
          >
            <span>{t('contextMenu.toggleVisible')}</span>
          </button>
        </>
      )}

      <div className="vec-context-sep" />
      {singleId && (
        <button
          type="button"
          className="vec-dropdown-item"
          data-testid="ctx-add-ai-annotation"
          onClick={() =>
            run(() =>
              setPendingAnnotationTarget({
                nodeId: singleId,
                x: position.x,
                y: position.y,
              })
            )
          }
        >
          <span>{t('contextMenu.addAiAnnotation')}</span>
          <span className="vec-kbd">Alt+P</span>
        </button>
      )}
      <button
        type="button"
        className="vec-dropdown-item"
        data-testid="ctx-copy-selection-context"
        onClick={() => run(() => void copySelectionContext())}
      >
        <span>{t('contextMenu.copySelectionContext')}</span>
      </button>

      <div className="vec-context-sep" />
      <button
        type="button"
        className="vec-dropdown-item"
        style={{ color: 'var(--status-err)' }}
        disabled={!hasSelection}
        onClick={() => run(() => deleteSelection())}
      >
        <span>{t('contextMenu.delete')}</span>
        <span className="vec-kbd">{keyBindings['edit.delete']}</span>
      </button>
    </div>
  );
};
