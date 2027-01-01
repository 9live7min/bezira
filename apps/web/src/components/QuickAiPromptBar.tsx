import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  ArrowRight,
  Check,
  ImagePlus,
  Lock,
  RotateCcw,
  Send,
  Sparkles,
  Square as StopIcon,
  Unlock,
  Wrench,
  X,
} from 'lucide-react';
import { computeNodeWorldBounds } from '@vector/geometry';
import { worldToScreen } from '@vector/renderer';
import type { AiStreamEvent } from '../platform/PlatformBridge.js';
import {
  buildSelectionContextPayload,
  useEditorStore,
  type AiRunDraftImage,
} from '../store/editor-store.js';

export interface QuickAiToolStep {
  callId: string;
  toolName: string;
  status: 'running' | 'ok' | 'error';
  summary?: string;
  txId?: string;
}

export interface QuickAiStreamState {
  running: boolean;
  runId: string | null;
  streamText: string;
  errorMsg: string | null;
  completedTxIds: string[] | null;
  tools?: QuickAiToolStep[];
}

interface QuickPendingImage extends AiRunDraftImage {
  id: string;
  previewUrl: string;
}

const MAX_QUICK_IMAGES = 4;

function readQuickImageFile(file: File): Promise<QuickPendingImage | null> {
  if (!file.type.startsWith('image/')) return Promise.resolve(null);
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') {
        resolve(null);
        return;
      }
      const dataUrl = reader.result;
      const base64 = dataUrl.split(',')[1] ?? '';
      if (!base64) {
        resolve(null);
        return;
      }
      const mimeType =
        file.type === 'image/jpg' ? 'image/jpeg' : file.type || 'image/png';
      resolve({
        id: `qimg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: file.name || `pasted-image.${mimeType.split('/')[1] || 'png'}`,
        mimeType,
        dataBase64: base64,
        previewUrl: dataUrl,
      });
    };
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

export function reduceQuickAiStreamEvent(
  state: QuickAiStreamState,
  ev: AiStreamEvent
): QuickAiStreamState {
  const prevTools = state.tools ?? [];

  if (ev.type === 'text') {
    return { ...state, streamText: state.streamText + ev.delta };
  }
  if (ev.type === 'tool_call') {
    const exists = prevTools.some((tl) => tl.callId === ev.callId);
    const nextTools: QuickAiToolStep[] = exists
      ? prevTools.map((tl) =>
          tl.callId === ev.callId
            ? { ...tl, toolName: ev.toolName || tl.toolName }
            : tl
        )
      : [
          ...prevTools,
          {
            callId: ev.callId,
            toolName: ev.toolName,
            status: 'running',
          },
        ];
    return { ...state, tools: nextTools };
  }
  if (ev.type === 'tool_result') {
    const exists = prevTools.some((tl) => tl.callId === ev.callId);
    const nextTools: QuickAiToolStep[] = exists
      ? prevTools.map((tl) =>
          tl.callId === ev.callId
            ? {
                ...tl,
                toolName:
                  ev.toolName && ev.toolName !== 'tool'
                    ? ev.toolName
                    : tl.toolName,
                status: ev.ok ? 'ok' : 'error',
                summary: ev.summary,
                txId: ev.txId,
              }
            : tl
        )
      : [
          ...prevTools,
          {
            callId: ev.callId,
            toolName: ev.toolName,
            status: ev.ok ? 'ok' : 'error',
            summary: ev.summary,
            txId: ev.txId,
          },
        ];
    return {
      ...state,
      tools: nextTools,
      completedTxIds: ev.txId
        ? state.completedTxIds
          ? Array.from(new Set([...state.completedTxIds, ev.txId]))
          : [ev.txId]
        : state.completedTxIds,
    };
  }
  if (ev.type === 'error') {
    return {
      ...state,
      running: false,
      runId: null,
      errorMsg: ev.message,
    };
  }
  if (ev.type === 'done') {
    return {
      ...state,
      running: false,
      runId: null,
      completedTxIds: Array.from(
        new Set([...(state.completedTxIds ?? []), ...(ev.txIds ?? [])])
      ),
      streamText: state.streamText || ev.finalText || '',
    };
  }
  return state;
}

export const QuickAiPromptBar: React.FC = () => {
  const { t } = useTranslation();
  const quickAiBarOpen = useEditorStore((s) => s.quickAiBarOpen);
  const setQuickAiBarOpen = useEditorStore((s) => s.setQuickAiBarOpen);
  const setShowAiSidebar = useEditorStore((s) => s.setShowAiSidebar);
  const setAiSidebarTab = useEditorStore((s) => s.setAiSidebarTab);
  const setAiRunDraft = useEditorStore((s) => s.setAiRunDraft);
  const docRevision = useEditorStore((s) => s.docRevision);
  const getActiveTab = useEditorStore((s) => s.getActiveTab);
  const rollbackTransactions = useEditorStore((s) => s.rollbackTransactions);
  const captureSelectionPreview = useEditorStore(
    (s) => s.captureSelectionPreview
  );
  const platformBridge = useEditorStore((s) => s.platformBridge);

  const [prompt, setPrompt] = useState('');
  const [scopeLocked, setScopeLocked] = useState(false);
  const [pendingImages, setPendingImages] = useState<QuickPendingImage[]>([]);
  const [streamState, setStreamState] = useState<QuickAiStreamState>({
    running: false,
    runId: null,
    streamText: '',
    errorMsg: null,
    completedTxIds: null,
    tools: [],
  });

  const inputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const activeRunIdRef = useRef<string | null>(null);

  const { running, runId, streamText, errorMsg, completedTxIds, tools = [] } =
    streamState;

  void docRevision;
  const tab = getActiveTab();
  const doc = tab.store.getState();
  const selectedIds = tab.selection.filter((id) => Boolean(doc.nodes[id]));
  const primaryNode = selectedIds[0] ? doc.nodes[selectedIds[0]] : null;

  const addImageFiles = useCallback(async (files: FileList | File[]) => {
    const list = Array.from(files).filter((f) => f.type.startsWith('image/'));
    if (list.length === 0) return;
    const prepared: QuickPendingImage[] = [];
    for (const file of list.slice(0, MAX_QUICK_IMAGES)) {
      const item = await readQuickImageFile(file);
      if (item) prepared.push(item);
    }
    if (prepared.length === 0) return;
    setPendingImages((prev) =>
      [...prev, ...prepared].slice(0, MAX_QUICK_IMAGES)
    );
  }, []);

  useEffect(() => {
    if (quickAiBarOpen) {
      setStreamState((prev) => ({
        ...prev,
        streamText: '',
        errorMsg: null,
        completedTxIds: null,
        tools: [],
      }));
      setTimeout(() => inputRef.current?.focus(), 0);
    } else {
      if (activeRunIdRef.current) {
        void platformBridge.aiAbortRun(activeRunIdRef.current);
        activeRunIdRef.current = null;
      }
      setStreamState((prev) => ({
        ...prev,
        running: false,
        runId: null,
      }));
    }
  }, [quickAiBarOpen, platformBridge]);

  useEffect(() => {
    const unsub = platformBridge.onAiEvent((ev: AiStreamEvent) => {
      if (!activeRunIdRef.current || ev.runId !== activeRunIdRef.current) {
        return;
      }
      if (ev.type === 'error' || ev.type === 'done') {
        activeRunIdRef.current = null;
      }
      setStreamState((prev) => reduceQuickAiStreamEvent(prev, ev));
    });
    return unsub;
  }, [platformBridge]);

  useEffect(() => {
    if (!quickAiBarOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setQuickAiBarOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [quickAiBarOpen, setQuickAiBarOpen]);

  const positionStyle = useMemo(() => {
    const winW = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const winH = typeof window !== 'undefined' ? window.innerHeight : 800;
    const barW = 440;
    const barH = 160;

    let left = Math.round((winW - barW) * 0.5);
    let top = 112;

    if (selectedIds.length > 0 && typeof document !== 'undefined') {
      const hostEl = document.querySelector('.vec-canvas-host');
      const rect = hostEl?.getBoundingClientRect();
      let minX = Infinity;
      let maxY = -Infinity;
      let maxX = -Infinity;
      for (const id of selectedIds) {
        const b = computeNodeWorldBounds(doc, id);
        minX = Math.min(minX, b.x);
        maxX = Math.max(maxX, b.x + b.width);
        maxY = Math.max(maxY, b.y + b.height);
      }
      if (Number.isFinite(minX)) {
        const screenAnchor = worldToScreen(
          { x: (minX + maxX) * 0.5, y: maxY },
          tab.camera
        );
        const offsetX = rect ? rect.left : 256;
        const offsetY = rect ? rect.top : 76;
        left = Math.round(offsetX + screenAnchor.x - barW * 0.5);
        top = Math.round(offsetY + screenAnchor.y + 14);
      }
    }

    left = Math.max(12, Math.min(winW - barW - 12, left));
    top = Math.max(84, Math.min(winH - barH - 36, top));
    return { left, top, width: Math.min(barW, winW - 24) };
  }, [doc, selectedIds, tab.camera]);

  if (!quickAiBarOpen) return null;

  const handleRun = async () => {
    const rawText = prompt.trim();
    const text =
      rawText ||
      (pendingImages.length > 0 ? t('aiSidebar.defaultImagePrompt') : '');
    if (!text || running) return;

    const id = `quick_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    activeRunIdRef.current = id;
    const attachmentsToSend = pendingImages.map((img) => ({
      name: img.name,
      mimeType: img.mimeType,
      dataBase64: img.dataBase64,
    }));

    setStreamState({
      running: true,
      runId: id,
      streamText: '',
      errorMsg: null,
      completedTxIds: null,
      tools: [],
    });

    const preview =
      selectedIds.length > 0
        ? await captureSelectionPreview(selectedIds)
        : null;
    const contextJson = JSON.stringify(
      buildSelectionContextPayload(doc, tab.activePageId, selectedIds)
    );
    const effectiveScopeId =
      scopeLocked && primaryNode ? primaryNode.id : undefined;

    try {
      const cfg = await platformBridge.aiGetConfig();
      const res = await platformBridge.aiRunPrompt({
        runId: id,
        sessionId: `quick_session_${doc.id}`,
        docId: doc.id,
        prompt: `${text}\n\n[Vector Selection Context]\n${contextJson}`,
        engine: cfg.activeEngine,
        selectedNodeIds: selectedIds,
        ...(effectiveScopeId ? { scopeNodeId: effectiveScopeId } : {}),
        includeSelectionContext: selectedIds.length > 0,
        ...(preview
          ? {
              previewImageBase64: preview.base64,
              previewMimeType: preview.mimeType,
            }
          : {}),
        ...(attachmentsToSend.length > 0
          ? { attachments: attachmentsToSend }
          : {}),
      });
      if (!res.ok) {
        activeRunIdRef.current = null;
        setStreamState((prev) => ({
          ...prev,
          running: false,
          runId: null,
          errorMsg: res.error ?? 'Failed to run prompt.',
        }));
      }
    } catch (err) {
      activeRunIdRef.current = null;
      setStreamState((prev) => ({
        ...prev,
        running: false,
        runId: null,
        errorMsg: err instanceof Error ? err.message : String(err),
      }));
    }
  };

  const handleStop = async () => {
    if (!runId) return;
    await platformBridge.aiAbortRun(runId);
    activeRunIdRef.current = null;
    setStreamState((prev) => ({
      ...prev,
      running: false,
      runId: null,
    }));
  };

  const handleKeep = () => {
    setPrompt('');
    setPendingImages([]);
    setStreamState((prev) => ({
      ...prev,
      completedTxIds: null,
      streamText: '',
      tools: [],
    }));
    setQuickAiBarOpen(false);
  };

  const handleUndoAll = () => {
    if (completedTxIds && completedTxIds.length > 0) {
      rollbackTransactions(completedTxIds);
    }
    setStreamState((prev) => ({
      ...prev,
      completedTxIds: null,
      streamText: '',
      tools: [],
    }));
    setQuickAiBarOpen(false);
  };

  const handleContinueInSidebar = () => {
    if (activeRunIdRef.current) {
      void platformBridge.aiAbortRun(activeRunIdRef.current);
      activeRunIdRef.current = null;
    }
    const draftPrompt = prompt.trim() || streamText.trim();
    const effectiveScopeId =
      scopeLocked && primaryNode ? primaryNode.id : undefined;
    setAiRunDraft({
      prompt: draftPrompt,
      ...(effectiveScopeId ? { scopeNodeId: effectiveScopeId } : {}),
      autoSend: false,
      ...(pendingImages.length > 0
        ? {
            pendingImages: pendingImages.map(
              ({ name, mimeType, dataBase64, previewUrl }) => ({
                name,
                mimeType,
                dataBase64,
                previewUrl,
              })
            ),
          }
        : {}),
    });
    setShowAiSidebar(true);
    setAiSidebarTab('chat');
    setQuickAiBarOpen(false);
  };

  const failedToolErrors = tools
    .filter((tl) => tl.status === 'error' && tl.summary)
    .slice(-2);

  return (
    <div
      className="vec-quick-ai-bar"
      style={positionStyle}
      data-testid="quick-ai-prompt-bar"
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            void addImageFiles(e.target.files);
          }
          e.target.value = '';
        }}
      />

      <div className="vec-quick-ai-head">
        <span className="vec-quick-ai-title">
          <Sparkles size={12} color="var(--accent)" />
          <span>{t('quickAi.title')}</span>
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {primaryNode ? (
            <button
              type="button"
              className={`vec-ai-chip ${scopeLocked ? '' : 'is-muted'}`}
              style={{ cursor: 'pointer' }}
              title={t('quickAi.scopeLockToggle')}
              onClick={() => setScopeLocked((v) => !v)}
              data-testid="quick-ai-scope-toggle"
            >
              {scopeLocked ? <Lock size={9} /> : <Unlock size={9} />}
              <span>
                {scopeLocked
                  ? t('quickAi.scopeBadge', { name: primaryNode.name })
                  : t('quickAi.scopeUnlocked')}
              </span>
            </button>
          ) : (
            <span className="vec-ai-chip is-muted" data-testid="quick-ai-scope-badge">
              <Unlock size={9} />
              <span>{t('quickAi.pageBadge')}</span>
            </span>
          )}
          <button
            type="button"
            className="vec-btn vec-btn-icon vec-btn-sm"
            aria-label={t('actions.close')}
            onClick={() => setQuickAiBarOpen(false)}
          >
            <X size={12} />
          </button>
        </div>
      </div>

      {pendingImages.length > 0 && (
        <div
          className="vec-ai-attach-strip"
          data-testid="quick-ai-attachments"
        >
          {pendingImages.map((img) => (
            <div key={img.id} className="vec-ai-attach-thumb" title={img.name}>
              <img src={img.previewUrl} alt={img.name} />
              <button
                type="button"
                className="vec-ai-attach-remove"
                aria-label={t('aiSidebar.removeImage')}
                onClick={() =>
                  setPendingImages((prev) =>
                    prev.filter((item) => item.id !== img.id)
                  )
                }
              >
                <X size={10} />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="vec-quick-ai-input-row">
        <input
          ref={inputRef}
          className="vec-input"
          placeholder={t('quickAi.placeholder')}
          value={prompt}
          disabled={running}
          onChange={(e) => setPrompt(e.target.value)}
          data-testid="quick-ai-input"
          onPaste={(e) => {
            const items = Array.from(e.clipboardData?.items ?? []);
            const imgFiles = items
              .filter((it) => it.type.startsWith('image/'))
              .map((it) => it.getAsFile())
              .filter((f): f is File => Boolean(f));
            if (imgFiles.length > 0) {
              const hasText = Boolean(e.clipboardData?.getData('text/plain'));
              if (!hasText) {
                e.preventDefault();
              }
              void addImageFiles(imgFiles);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void handleRun();
            }
          }}
        />
        <button
          type="button"
          className="vec-btn vec-btn-icon vec-btn-sm"
          title={t('quickAi.attachImage')}
          aria-label={t('quickAi.attachImage')}
          disabled={running || pendingImages.length >= MAX_QUICK_IMAGES}
          onClick={() => fileInputRef.current?.click()}
          data-testid="quick-ai-attach-image"
        >
          <ImagePlus size={13} />
        </button>
        {running ? (
          <button
            type="button"
            className="vec-btn vec-btn-outline vec-btn-sm"
            onClick={() => void handleStop()}
            data-testid="quick-ai-stop"
          >
            <StopIcon size={11} />
            <span>{t('quickAi.stop')}</span>
          </button>
        ) : (
          <button
            type="button"
            className="vec-btn vec-btn-primary vec-btn-sm"
            disabled={!prompt.trim() && pendingImages.length === 0}
            onClick={() => void handleRun()}
            data-testid="quick-ai-run"
          >
            <Send size={11} />
            <span>{t('quickAi.run')}</span>
          </button>
        )}
      </div>

      {running && (
        <div className="vec-quick-ai-status">{t('quickAi.running')}</div>
      )}

      {tools.length > 0 && (
        <div className="vec-ai-tool-list" data-testid="quick-ai-tool-pills">
          {tools.map((tl) => (
            <span
              key={tl.callId}
              className={`vec-ai-tool-badge is-${tl.status}`}
              title={tl.summary || tl.toolName}
            >
              <Wrench size={10} />
              <span>
                {tl.status === 'running'
                  ? t('quickAi.toolRunning', { tool: tl.toolName })
                  : tl.status === 'ok'
                    ? t('quickAi.toolDone', { tool: tl.toolName })
                    : t('quickAi.toolFailed', { tool: tl.toolName })}
              </span>
            </span>
          ))}
        </div>
      )}

      {streamText && <div className="vec-quick-ai-stream">{streamText}</div>}

      {(errorMsg || failedToolErrors.length > 0) && (
        <div className="vec-warn-badge" style={{ marginTop: 2 }} data-testid="quick-ai-error">
          <AlertCircle size={12} style={{ flexShrink: 0 }} />
          <span style={{ wordBreak: 'break-word' }}>
            {errorMsg ||
              failedToolErrors
                .map((tl) => `${tl.toolName}: ${tl.summary!.slice(0, 140)}`)
                .join(' | ')}
          </span>
        </div>
      )}

      <div className="vec-quick-ai-footer">
        <button
          type="button"
          className="vec-btn vec-btn-outline vec-btn-sm"
          onClick={handleContinueInSidebar}
          data-testid="quick-ai-continue-sidebar"
        >
          <ArrowRight size={11} />
          <span>{t('quickAi.continueInSidebar')}</span>
        </button>

        {!running && completedTxIds !== null && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
              {completedTxIds.length > 0
                ? t('quickAi.doneChanges', { count: completedTxIds.length })
                : t('quickAi.doneNoChanges')}
            </span>
            {completedTxIds.length > 0 && (
              <button
                type="button"
                className="vec-btn vec-btn-outline vec-btn-sm"
                onClick={handleUndoAll}
                data-testid="quick-ai-undo"
              >
                <RotateCcw size={11} />
                <span>{t('quickAi.undoAll')}</span>
              </button>
            )}
            <button
              type="button"
              className="vec-btn vec-btn-primary vec-btn-sm"
              onClick={handleKeep}
              data-testid="quick-ai-keep"
            >
              <Check size={11} />
              <span>{t('quickAi.keep')}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
