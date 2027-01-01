import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle } from 'lucide-react';
import { useKeymapStore, type ShortcutActionId } from '../keymap/KeymapStore.js';
import { AiReviewBar } from '../panels/ai-review/AiReviewBar.js';
import { ExplorationModal } from '../panels/exploration/ExplorationModal.js';
import { ExportModal } from '../panels/export/ExportModal.js';
import { StitchArtboardModal } from '../panels/export/StitchArtboardModal.js';
import { McpManagerModal } from '../panels/mcp/McpManagerModal.js';
import { NodeGraphEditor } from '../panels/node-graph/NodeGraphEditor.js';
import { PluginManagerModal } from '../panels/plugins/PluginManagerModal.js';
import { ProceduralPanel } from '../panels/procedural/ProceduralPanel.js';
import { SnapshotsModal } from '../panels/snapshots/SnapshotsModal.js';
import { TemplateGalleryModal } from '../panels/templates/TemplateGalleryModal.js';
import { useEditorStore, type EditorTool } from '../store/editor-store.js';
import { AiSidebar } from './AiSidebar.js';
import { CommandPalette } from './CommandPalette.js';
import { InfiniteCanvas } from './InfiniteCanvas.js';
import { LeftDock } from './LeftDock.js';
import { QuickAiPromptBar } from './QuickAiPromptBar.js';
import { RightDock } from './RightDock.js';
import { ShortcutsModal } from './ShortcutsModal.js';
import { StatusBar } from './StatusBar.js';
import { TopBar } from './TopBar.js';

const ACTION_TO_TOOL: Partial<Record<ShortcutActionId, EditorTool>> = {
  'tool.SELECT': 'SELECT',
  'tool.FRAME': 'FRAME',
  'tool.RECTANGLE': 'RECTANGLE',
  'tool.ELLIPSE': 'ELLIPSE',
  'tool.POLYGON': 'POLYGON',
  'tool.STAR': 'STAR',
  'tool.LINE': 'LINE',
  'tool.ARROW': 'ARROW',
  'tool.PEN': 'PEN',
  'tool.PENCIL': 'PENCIL',
  'tool.TEXT': 'TEXT',
  'tool.EYEDROPPER': 'EYEDROPPER',
  'tool.HAND': 'HAND',
  'tool.ZOOM': 'ZOOM',
};

export const App: React.FC = () => {
  const { t } = useTranslation();
  const connectDaemon = useEditorStore((s) => s.connectDaemon);
  const disconnectDaemon = useEditorStore((s) => s.disconnectDaemon);
  const loadSystemFonts = useEditorStore((s) => s.loadSystemFonts);
  const refreshRecentDocs = useEditorStore((s) => s.refreshRecentDocs);
  const checkCrashRecovery = useEditorStore((s) => s.checkCrashRecovery);
  const recoveryCandidates = useEditorStore((s) => s.recoveryCandidates);
  const restoreCrashRecovery = useEditorStore((s) => s.restoreCrashRecovery);
  const discardCrashRecovery = useEditorStore((s) => s.discardCrashRecovery);
  const theme = useEditorStore((s) => s.theme);
  const platformBridge = useEditorStore((s) => s.platformBridge);
  const pendingAnnotationTarget = useEditorStore(
    (s) => s.pendingAnnotationTarget
  );
  const setPendingAnnotationTarget = useEditorStore(
    (s) => s.setPendingAnnotationTarget
  );
  const addAiAnnotation = useEditorStore((s) => s.addAiAnnotation);
  const toastMessage = useEditorStore((s) => s.toastMessage);
  const showToast = useEditorStore((s) => s.showToast);
  const missingFontsNotice = useEditorStore((s) => s.missingFontsNotice);
  const dismissMissingFontsNotice = useEditorStore(
    (s) => s.dismissMissingFontsNotice
  );
  const [annotationDraft, setAnnotationDraft] = useState('');

  useEffect(() => {
    void platformBridge.setTitleBarTheme(theme).catch(() => {});
  }, [platformBridge, theme]);

  useEffect(() => {
    if (!toastMessage) return;
    const timer = setTimeout(() => showToast(null), 2200);
    return () => clearTimeout(timer);
  }, [toastMessage, showToast]);

  useEffect(() => {
    if (pendingAnnotationTarget) {
      setAnnotationDraft('');
    }
  }, [pendingAnnotationTarget]);

  useEffect(() => {
    void loadSystemFonts();
    void connectDaemon();
    void refreshRecentDocs();
    void checkCrashRecovery();
    return () => {
      disconnectDaemon();
    };
  }, [
    connectDaemon,
    disconnectDaemon,
    loadSystemFonts,
    refreshRecentDocs,
    checkCrashRecovery,
  ]);

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const hasDirty = useEditorStore.getState().tabs.some((tab) => tab.dirty);
      if (hasDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditing =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable;

      const mod = e.ctrlKey || e.metaKey;
      const st = useEditorStore.getState();

      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void st.saveProjectDialog(e.shiftKey);
        return;
      }

      if (mod && e.shiftKey && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        st.setShowExportModal(true);
        return;
      }

      if (mod && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        void st.openProjectDialog();
        return;
      }

      if (mod && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        st.newDocument();
        return;
      }

      if (mod && e.key.toLowerCase() === 'k' && !e.altKey) {
        e.preventDefault();
        st.setCommandPaletteOpen(!st.commandPaletteOpen);
        return;
      }

      if (
        mod &&
        !e.shiftKey &&
        !e.altKey &&
        (e.code === 'KeyI' || e.key.toLowerCase() === 'i')
      ) {
        e.preventDefault();
        st.setQuickAiBarOpen(!st.quickAiBarOpen);
        return;
      }

      if (isEditing) return;

      if (e.altKey && !mod && e.key.toLowerCase() === 'p') {
        const curTab = st.getActiveTab();
        if (curTab.selection.length === 1) {
          e.preventDefault();
          const winW = typeof window !== 'undefined' ? window.innerWidth : 1200;
          const winH = typeof window !== 'undefined' ? window.innerHeight : 800;
          st.setPendingAnnotationTarget({
            nodeId: curTab.selection[0]!,
            x: Math.round(winW * 0.5 - 130),
            y: Math.round(winH * 0.35),
          });
          return;
        }
      }

      // Support Ctrl+Shift+Z as redo alias alongside customizable redo
      if (mod && e.shiftKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        st.redo();
        return;
      }

      const actionId = useKeymapStore.getState().matchAction(e);
      if (actionId) {
        const mappedTool = ACTION_TO_TOOL[actionId];
        if (mappedTool) {
          e.preventDefault();
          st.setTool(mappedTool);
          return;
        }

        switch (actionId) {
          case 'edit.undo':
            e.preventDefault();
            st.undo();
            return;
          case 'edit.redo':
            e.preventDefault();
            st.redo();
            return;
          case 'edit.copy':
            e.preventDefault();
            st.copySelectionToClipboard();
            return;
          case 'edit.paste': {
            const isNativeModV =
              mod &&
              !e.shiftKey &&
              !e.altKey &&
              (e.code === 'KeyV' || e.key.toLowerCase() === 'v');
            if (isNativeModV) {
              // Let Chromium/Electron fire native 'paste' event so clipboardData images can be handled first
              return;
            }
            e.preventDefault();
            st.pasteFromClipboard();
            return;
          }
          case 'ai.quickPrompt':
            e.preventDefault();
            st.setQuickAiBarOpen(!st.quickAiBarOpen);
            return;
          case 'edit.duplicate':
            e.preventDefault();
            st.duplicateSelection();
            return;
          case 'edit.repeatTransform':
            e.preventDefault();
            st.repeatLastTransform(true);
            return;
          case 'edit.group':
            e.preventDefault();
            st.groupSelection();
            return;
          case 'edit.ungroup':
            e.preventDefault();
            st.ungroupSelection();
            return;
          case 'edit.delete':
            e.preventDefault();
            st.deleteSelection();
            return;
          case 'edit.selectAll':
            e.preventDefault();
            st.selectAllOnPage();
            return;
          case 'layer.mask':
            e.preventDefault();
            st.toggleMask('ALPHA');
            return;
          case 'layer.createComponent':
            e.preventDefault();
            st.createComponent();
            return;
          case 'view.zoomIn':
            e.preventDefault();
            st.zoomByFactor(1.25);
            return;
          case 'view.zoomOut':
            e.preventDefault();
            st.zoomByFactor(0.8);
            return;
          case 'view.zoomFit':
            e.preventDefault();
            st.zoomToFit();
            return;
          case 'view.zoomSelection':
            e.preventDefault();
            st.zoomToSelection();
            return;
          case 'view.zoom100':
            e.preventDefault();
            st.zoomTo100();
            return;
          case 'view.palette':
            e.preventDefault();
            st.setCommandPaletteOpen(!st.commandPaletteOpen);
            return;
          case 'view.shortcuts':
            e.preventDefault();
            st.setShortcutsModalOpen(!st.shortcutsModalOpen);
            return;
        }
      }

      // Universal Figma/Illustrator zoom shortcuts (single-key + / - on canvas, Ctrl+0/1/2)
      if (!mod && !e.altKey && (e.key === '+' || e.key === '=' || e.code === 'NumpadAdd')) {
        e.preventDefault();
        st.zoomByFactor(1.25);
        return;
      }
      if (!mod && !e.altKey && (e.key === '-' || e.code === 'NumpadSubtract')) {
        e.preventDefault();
        st.zoomByFactor(0.8);
        return;
      }
      if (mod && !e.altKey && !e.shiftKey && e.key === '0') {
        e.preventDefault();
        st.zoomTo100();
        return;
      }
      if (mod && !e.altKey && !e.shiftKey && e.key === '1') {
        e.preventDefault();
        st.zoomToFit();
        return;
      }
      if (mod && !e.altKey && !e.shiftKey && e.key === '2') {
        e.preventDefault();
        st.zoomToSelection();
        return;
      }

      if (e.key === 'Backspace') {
        e.preventDefault();
        st.deleteSelection();
      }
    };

    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditing =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable;
      if (isEditing) return;

      const items = Array.from(e.clipboardData?.items ?? []);
      const imgFile =
        items
          .find((item) => item.type.startsWith('image/'))
          ?.getAsFile() ??
        Array.from(e.clipboardData?.files ?? []).find((f) =>
          f.type.startsWith('image/')
        );

      if (imgFile) {
        e.preventDefault();
        void imgFile.arrayBuffer().then((buf) => {
          const st = useEditorStore.getState();
          return st.importImageBytes(
            new Uint8Array(buf),
            imgFile.name || 'pasted-image.png',
            imgFile.type || 'image/png'
          );
        });
        return;
      }

      const st = useEditorStore.getState();
      if (st.clipboardBundle) {
        e.preventDefault();
        st.pasteFromClipboard();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('paste', onPaste);
    };
  }, []);

  const firstRecovery = recoveryCandidates[0];

  return (
    <div className="vec-shell">
      <TopBar />
      {firstRecovery && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '5px 12px',
            background: 'var(--accent-muted)',
            borderBottom: '1px solid var(--border-hairline)',
            fontSize: 11,
            gap: 8,
          }}
          data-testid="crash-recovery-banner"
        >
          <span>
            {t('recovery.bannerTitle', { count: firstRecovery.walTxCount })}
          </span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="vec-btn vec-btn-primary vec-btn-sm"
              onClick={() => void restoreCrashRecovery(firstRecovery.docId)}
            >
              {t('recovery.restoreBtn')}
            </button>
            <button
              type="button"
              className="vec-btn vec-btn-outline vec-btn-sm"
              onClick={() => void discardCrashRecovery(firstRecovery.docId)}
            >
              {t('recovery.discardBtn')}
            </button>
          </div>
        </div>
      )}
      {missingFontsNotice.length > 0 && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '5px 12px',
            background: 'var(--bg-panel-elevated)',
            borderBottom: '1px solid var(--border-hairline)',
            color: 'var(--text-primary)',
            fontSize: 11,
            gap: 8,
          }}
          data-testid="missing-fonts-banner"
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <AlertTriangle
              size={13}
              color="var(--status-warn, #f59e0b)"
              style={{ flexShrink: 0 }}
            />
            <span>
              <strong>
                {t('missingFonts.bannerTitle', {
                  count: missingFontsNotice.length,
                  fonts: missingFontsNotice.join(', '),
                })}
              </strong>{' '}
              <span style={{ color: 'var(--text-secondary)' }}>
                {t('missingFonts.bannerHint')}
              </span>
            </span>
          </span>
          <button
            type="button"
            className="vec-btn vec-btn-outline vec-btn-sm"
            onClick={() => dismissMissingFontsNotice()}
            data-testid="btn-dismiss-missing-fonts"
          >
            {t('missingFonts.dismiss')}
          </button>
        </div>
      )}
      <main className="vec-workspace">
        <LeftDock />
        <div className="vec-workspace-col">
          <div className="vec-workspace-row">
            <ProceduralPanel />
            <InfiniteCanvas />
          </div>
          <NodeGraphEditor />
        </div>
        <RightDock />
        <AiSidebar />
      </main>
      <StatusBar />
      <QuickAiPromptBar />
      {pendingAnnotationTarget && (
        <div
          className="vec-pin-create-popover"
          style={{
            left: Math.max(
              12,
              Math.min(
                typeof window !== 'undefined' ? window.innerWidth - 280 : 900,
                pendingAnnotationTarget.x
              )
            ),
            top: Math.max(
              84,
              Math.min(
                typeof window !== 'undefined' ? window.innerHeight - 150 : 600,
                pendingAnnotationTarget.y
              )
            ),
          }}
          data-testid="ai-annotation-create-popover"
        >
          <div
            style={{
              fontSize: 11,
              fontWeight: 600,
              marginBottom: 6,
              color: 'var(--text-primary)',
            }}
          >
            {t('aiAnnotations.addTitle')}
          </div>
          <textarea
            className="vec-textarea"
            rows={2}
            autoFocus
            placeholder={t('aiAnnotations.promptPlaceholder')}
            value={annotationDraft}
            onChange={(e) => setAnnotationDraft(e.target.value)}
            data-testid="input-ai-annotation-prompt"
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setPendingAnnotationTarget(null);
              } else if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                if (annotationDraft.trim()) {
                  addAiAnnotation(
                    pendingAnnotationTarget.nodeId,
                    annotationDraft
                  );
                  setPendingAnnotationTarget(null);
                }
              }
            }}
          />
          <div
            style={{
              display: 'flex',
              justifyContent: 'flex-end',
              gap: 6,
              marginTop: 6,
            }}
          >
            <button
              type="button"
              className="vec-btn vec-btn-outline vec-btn-sm"
              onClick={() => setPendingAnnotationTarget(null)}
            >
              {t('aiAnnotations.cancel')}
            </button>
            <button
              type="button"
              className="vec-btn vec-btn-primary vec-btn-sm"
              disabled={!annotationDraft.trim()}
              data-testid="btn-save-ai-annotation"
              onClick={() => {
                if (annotationDraft.trim()) {
                  addAiAnnotation(
                    pendingAnnotationTarget.nodeId,
                    annotationDraft
                  );
                  setPendingAnnotationTarget(null);
                }
              }}
            >
              {t('aiAnnotations.save')}
            </button>
          </div>
        </div>
      )}
      {toastMessage && (
        <div className="vec-toast" data-testid="vec-toast">
          {toastMessage}
        </div>
      )}
      <CommandPalette />
      <ShortcutsModal />
      <ExplorationModal />
      <McpManagerModal />
      <PluginManagerModal />
      <AiReviewBar />
      <TemplateGalleryModal />
      <SnapshotsModal />
      <ExportModal />
      <StitchArtboardModal />
    </div>
  );
};
