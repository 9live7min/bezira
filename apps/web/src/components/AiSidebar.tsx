import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Crosshair,
  ImagePlus,
  MessageSquarePlus,
  Palette,
  Pin,
  RefreshCw,
  RotateCcw,
  Send,
  Settings2,
  Sparkles,
  Square as StopIcon,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type { AiAnnotationItem, FrameNode } from '@vector/core-doc';
import type {
  AiCliDetectionInfo,
  AiEngineKind,
  AiHostConfig,
  AiImageAttachment,
  AiStreamEvent,
  AiTestConnectionResult,
} from '../platform/PlatformBridge.js';
import {
  buildSelectionContextPayload,
  useEditorStore,
} from '../store/editor-store.js';
import { extractArtboardStyleSummary } from '../store/stitch-helpers.js';
import { MarkdownText } from './MarkdownText.js';

export interface ToolTraceItem {
  callId: string;
  toolName: string;
  argsSummary?: string;
  status: 'running' | 'ok' | 'error';
  summary?: string;
  txId?: string;
}

export interface PendingImageAttachment extends AiImageAttachment {
  id: string;
  previewUrl: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  prompt?: string;
  chips?: string[];
  attachments?: Array<{ name: string; previewUrl: string }>;
  thinking: string;
  text: string;
  tools: ToolTraceItem[];
  txIds: string[];
  undone?: boolean;
  error?: string;
  running?: boolean;
  aborted?: boolean;
}

const MAX_CHAT_IMAGE_ATTACHMENTS = 4;
const MAX_RAW_IMAGE_BYTES = 3 * 1024 * 1024;
const MAX_RESIZED_IMAGE_DIM = 2048;

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to read image file.'));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error('File read error.'));
    reader.readAsDataURL(file);
  });
}

async function prepareImageAttachment(
  file: File
): Promise<PendingImageAttachment | null> {
  if (!file.type.startsWith('image/')) return null;
  const dataUrl = await readFileAsDataUrl(file);
  let finalMime =
    file.type === 'image/jpg'
      ? 'image/jpeg'
      : file.type || 'image/png';
  let finalDataUrl = dataUrl;

  if (file.size > MAX_RAW_IMAGE_BYTES && typeof document !== 'undefined') {
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Image decode failed.'));
        el.src = dataUrl;
      });
      const longest = Math.max(img.naturalWidth || 1, img.naturalHeight || 1);
      const scale =
        longest > MAX_RESIZED_IMAGE_DIM ? MAX_RESIZED_IMAGE_DIM / longest : 1;
      const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
      const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, w, h);
        finalMime = finalMime === 'image/png' ? 'image/png' : 'image/jpeg';
        finalDataUrl = canvas.toDataURL(finalMime, 0.92);
      }
    } catch {
      // Keep original dataUrl if resize fails
    }
  }

  const base64 = finalDataUrl.split(',')[1] ?? '';
  if (!base64) return null;
  return {
    id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: file.name || `pasted-image.${finalMime.split('/')[1] || 'png'}`,
    mimeType: finalMime,
    dataBase64: base64,
    previewUrl: finalDataUrl,
  };
}

export function applyAiStreamEventToMessage(
  m: ChatMessage,
  ev: AiStreamEvent
): ChatMessage {
  switch (ev.type) {
    case 'thinking':
      return { ...m, thinking: m.thinking + ev.delta };
    case 'text':
      return { ...m, text: m.text + ev.delta };
    case 'tool_call': {
      const exists = m.tools.some((tl) => tl.callId === ev.callId);
      return {
        ...m,
        tools: exists
          ? m.tools.map((tl) =>
              tl.callId === ev.callId
                ? {
                    ...tl,
                    toolName: ev.toolName || tl.toolName,
                    argsSummary: ev.argsSummary ?? tl.argsSummary,
                  }
                : tl
            )
          : [
              ...m.tools,
              {
                callId: ev.callId,
                toolName: ev.toolName,
                argsSummary: ev.argsSummary,
                status: 'running',
              },
            ],
      };
    }
    case 'tool_result': {
      const exists = m.tools.some((tl) => tl.callId === ev.callId);
      return {
        ...m,
        tools: exists
          ? m.tools.map((tl) =>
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
              ...m.tools,
              {
                callId: ev.callId,
                toolName: ev.toolName,
                status: ev.ok ? 'ok' : 'error',
                summary: ev.summary,
                txId: ev.txId,
              },
            ],
        txIds:
          ev.txId && !m.txIds.includes(ev.txId)
            ? [...m.txIds, ev.txId]
            : m.txIds,
      };
    }
    case 'error': {
      const mergedTxIds = Array.from(
        new Set([...m.txIds, ...(ev.txIds ?? [])])
      );
      return { ...m, running: false, error: ev.message, txIds: mergedTxIds };
    }
    case 'done': {
      const mergedTxIds = Array.from(
        new Set([...m.txIds, ...(ev.txIds ?? [])])
      );
      return {
        ...m,
        text: m.text || ev.finalText || '',
        txIds: mergedTxIds,
        running: false,
        aborted: ev.aborted,
      };
    }
    default:
      return m;
  }
}

export function isTerminalAiStreamEvent(ev: AiStreamEvent): boolean {
  return ev.type === 'done' || ev.type === 'error';
}

const ENGINE_KINDS: readonly AiEngineKind[] = [
  'agy',
  'codex',
  'claude',
  'openai-compatible',
  'gemini',
  'anthropic',
  'ollama',
];

function isCliEngine(
  engine: AiEngineKind
): engine is 'agy' | 'codex' | 'claude' {
  return engine === 'agy' || engine === 'codex' || engine === 'claude';
}

export const AiSidebar: React.FC = () => {
  const { t } = useTranslation();
  const showAiSidebar = useEditorStore((s) => s.showAiSidebar);
  const setShowAiSidebar = useEditorStore((s) => s.setShowAiSidebar);
  const aiSidebarTab = useEditorStore((s) => s.aiSidebarTab);
  const setAiSidebarTab = useEditorStore((s) => s.setAiSidebarTab);
  const aiRunDraft = useEditorStore((s) => s.aiRunDraft);
  const setAiRunDraft = useEditorStore((s) => s.setAiRunDraft);
  const styleRefArtboardId = useEditorStore((s) => s.styleRefArtboardId);
  const setStyleRefArtboardId = useEditorStore((s) => s.setStyleRefArtboardId);
  const docRevision = useEditorStore((s) => s.docRevision);
  const getActiveTab = useEditorStore((s) => s.getActiveTab);
  const setSelection = useEditorStore((s) => s.setSelection);
  const resolveAiAnnotation = useEditorStore((s) => s.resolveAiAnnotation);
  const reopenAiAnnotation = useEditorStore((s) => s.reopenAiAnnotation);
  const deleteAiAnnotation = useEditorStore((s) => s.deleteAiAnnotation);
  const rollbackTransactions = useEditorStore((s) => s.rollbackTransactions);
  const captureSelectionPreview = useEditorStore(
    (s) => s.captureSelectionPreview
  );
  const platformBridge = useEditorStore((s) => s.platformBridge);

  const [width, setWidth] = useState(320);
  const [resizing, setResizing] = useState(false);

  // Chat state
  const [sessionId, setSessionId] = useState(() => `session_${Date.now()}`);
  const [conversationId, setConversationId] = useState<string | undefined>(
    undefined
  );
  const [continueSession, setContinueSession] = useState(true);
  const [scopeLock, setScopeLock] = useState(true);
  const [includePreview, setIncludePreview] = useState(true);
  const [promptInput, setPromptInput] = useState('');
  const [pendingImages, setPendingImages] = useState<PendingImageAttachment[]>([]);
  const [isDragOver, setIsDragOver] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [thinkingOpen, setThinkingOpen] = useState<Record<string, boolean>>({});
  const [toolsExpanded, setToolsExpanded] = useState<Record<string, boolean>>(
    {}
  );
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const activeRunRef = useRef<{ runId: string; assistantMsgId: string } | null>(
    null
  );

  const addImageFiles = useCallback(async (files: FileList | File[]) => {
    const list = Array.from(files).filter((f) => f.type.startsWith('image/'));
    if (list.length === 0) return;
    const prepared: PendingImageAttachment[] = [];
    for (const file of list.slice(0, MAX_CHAT_IMAGE_ATTACHMENTS)) {
      try {
        const att = await prepareImageAttachment(file);
        if (att) prepared.push(att);
      } catch {
        // Skip unreadable image files
      }
    }
    if (prepared.length === 0) return;
    setPendingImages((prev) =>
      [...prev, ...prepared].slice(0, MAX_CHAT_IMAGE_ATTACHMENTS)
    );
  }, []);

  const removePendingImage = useCallback((id: string) => {
    setPendingImages((prev) => prev.filter((item) => item.id !== id));
  }, []);

  // Pins state
  const [pinFilter, setPinFilter] = useState<'all' | 'open' | 'resolved'>('all');

  // Settings state
  const [aiConfig, setAiConfig] = useState<AiHostConfig | null>(null);
  const [clis, setClis] = useState<AiCliDetectionInfo[]>([]);
  const [cliDetecting, setCliDetecting] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [testResult, setTestResult] = useState<AiTestConnectionResult | null>(
    null
  );
  const [settingsNotice, setSettingsNotice] = useState<string | null>(null);
  const [copiedCliId, setCopiedCliId] = useState<string | null>(null);

  void docRevision;
  const tab = getActiveTab();
  const doc = tab.store.getState();
  const selectedNodes = tab.selection
    .map((id) => doc.nodes[id])
    .filter((n): n is NonNullable<typeof n> => Boolean(n));

  const availableArtboards = useMemo(() => {
    const list: FrameNode[] = [];
    for (const pid of doc.pageIds) {
      const page = doc.nodes[pid];
      if (!page || page.type !== 'PAGE') continue;
      if (page.pluginData?.['@vector/stitch']?.isHelperPage) continue;
      const artboards: FrameNode[] = [];
      const fallbackFrames: FrameNode[] = [];
      for (const cid of page.childIds) {
        const child = doc.nodes[cid];
        if (!child || child.type !== 'FRAME') continue;
        if (child.isArtboard) artboards.push(child);
        else fallbackFrames.push(child);
      }
      list.push(...(artboards.length > 0 ? artboards : fallbackFrames));
    }
    return list;
  }, [doc]);

  const activeStyleRefNode =
    styleRefArtboardId && doc.nodes[styleRefArtboardId]
      ? doc.nodes[styleRefArtboardId]!
      : null;

  const allAnnotations: AiAnnotationItem[] = Array.isArray(
    doc.metadata.aiAnnotations
  )
    ? doc.metadata.aiAnnotations
    : [];

  const filteredAnnotations = useMemo(() => {
    if (pinFilter === 'all') return allAnnotations;
    return allAnnotations.filter((a) => a.status === pinFilter);
  }, [allAnnotations, pinFilter]);

  const loadSettingsData = useCallback(() => {
    void platformBridge
      .aiGetConfig()
      .then((cfg) => {
        setAiConfig((prev) => prev ?? cfg);
      })
      .catch(() => {
        // Safe fallback
      });

    setCliDetecting(true);
    void platformBridge
      .aiDetectClis()
      .then((detected) => {
        setClis(detected);
      })
      .catch(() => {
        // Safe fallback
      })
      .finally(() => {
        setCliDetecting(false);
      });
  }, [platformBridge]);

  useEffect(() => {
    if (showAiSidebar) {
      loadSettingsData();
    }
  }, [showAiSidebar, loadSettingsData]);

  // Subscribe to AI stream events
  useEffect(() => {
    const unsub = platformBridge.onAiEvent((ev: AiStreamEvent) => {
      const tracked = activeRunRef.current;
      if (!tracked || ev.runId !== tracked.runId) return;
      const msgId = tracked.assistantMsgId;

      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId ? applyAiStreamEventToMessage(m, ev) : m
        )
      );

      if (isTerminalAiStreamEvent(ev)) {
        if ((ev.type === 'done' || ev.type === 'error') && ev.conversationId) {
          setConversationId(ev.conversationId);
        }
        activeRunRef.current = null;
        setActiveRunId(null);
      }
    });
    return unsub;
  }, [platformBridge]);

  useEffect(() => {
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [messages]);

  const sendPrompt = useCallback(
    async (
      explicitPrompt?: string,
      explicitScopeNodeId?: string,
      explicitImages?: PendingImageAttachment[]
    ) => {
      const rawText = (explicitPrompt ?? promptInput).trim();
      const attachmentsToSend =
        explicitImages ?? (explicitPrompt ? [] : [...pendingImages]);
      const text =
        rawText ||
        (attachmentsToSend.length > 0
          ? t('aiSidebar.defaultImagePrompt', '请参考附图进行设计或修改。')
          : '');
      if (!text || activeRunRef.current) return;

      const curTab = getActiveTab();
      const curDoc = curTab.store.getState();
      const curSel = [...curTab.selection];
      const effectiveScopeId =
        explicitScopeNodeId ??
        (scopeLock && curSel.length > 0 ? curSel[0] : undefined);
      const curStyleRefId = useEditorStore.getState().styleRefArtboardId;
      const styleSummary =
        curStyleRefId && curDoc.nodes[curStyleRefId]
          ? extractArtboardStyleSummary(curDoc, curStyleRefId)
          : null;
      const chips = curSel
        .map((id) => curDoc.nodes[id]?.name)
        .filter((x): x is string => Boolean(x));

      const userMsgId = `u_${Date.now()}`;
      const assistantMsgId = `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

      const historyPayload = messages
        .filter((m) => !m.error && (m.prompt || m.text))
        .slice(-10)
        .map((m) => ({
          role: m.role,
          content: m.role === 'user' ? m.prompt ?? '' : m.text,
        }));

      setMessages((prev) => [
        ...prev,
        {
          id: userMsgId,
          role: 'user',
          prompt: text,
          chips,
          ...(attachmentsToSend.length > 0
            ? {
                attachments: attachmentsToSend.map((a) => ({
                  name: a.name,
                  previewUrl: a.previewUrl,
                })),
              }
            : {}),
          thinking: '',
          text: '',
          tools: [],
          txIds: [],
        },
        {
          id: assistantMsgId,
          role: 'assistant',
          thinking: '',
          text: '',
          tools: [],
          txIds: [],
          running: true,
        },
      ]);
      if (!explicitPrompt) {
        setPromptInput('');
        setPendingImages([]);
      }
      activeRunRef.current = { runId, assistantMsgId };
      setActiveRunId(runId);

      let preview: { base64: string; mimeType: 'image/webp' | 'image/png' } | null =
        null;
      if (includePreview && curSel.length > 0) {
        preview = await captureSelectionPreview(curSel);
      }

      const contextSummary = JSON.stringify(
        buildSelectionContextPayload(curDoc, curTab.activePageId, curSel)
      );

      const promptParts = [text];
      if (styleSummary) {
        promptParts.push(
          `[Vector Style Reference]\n${styleSummary.formattedText}`
        );
      }
      if (effectiveScopeId) {
        promptParts.push(`[Vector Selection Context]\n${contextSummary}`);
      }
      const composedPrompt = promptParts.join('\n\n');

      try {
        const res = await platformBridge.aiRunPrompt({
          runId,
          sessionId,
          docId: curDoc.id,
          prompt: composedPrompt,
          engine: aiConfig?.activeEngine,
          continueSession: continueSession && Boolean(conversationId || messages.length > 0),
          conversationId,
          selectedNodeIds: curSel,
          ...(effectiveScopeId ? { scopeNodeId: effectiveScopeId } : {}),
          includeSelectionContext: curSel.length > 0,
          ...(preview
            ? {
                previewImageBase64: preview.base64,
                previewMimeType: preview.mimeType,
              }
            : {}),
          ...(attachmentsToSend.length > 0
            ? {
                attachments: attachmentsToSend.map((a) => ({
                  name: a.name,
                  mimeType: a.mimeType,
                  dataBase64: a.dataBase64,
                })),
              }
            : {}),
          history: historyPayload,
        });
        if (!res.ok) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId
                ? {
                    ...m,
                    running: false,
                    error: res.error ?? 'Failed to start AI run.',
                  }
                : m
            )
          );
          activeRunRef.current = null;
          setActiveRunId(null);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsgId ? { ...m, running: false, error: msg } : m
          )
        );
        activeRunRef.current = null;
        setActiveRunId(null);
      }
    },
    [
      aiConfig?.activeEngine,
      captureSelectionPreview,
      continueSession,
      conversationId,
      getActiveTab,
      includePreview,
      messages,
      pendingImages,
      platformBridge,
      promptInput,
      scopeLock,
      sessionId,
      t,
    ]
  );

  // Consume external draft (e.g., from Pins tab or QuickAiPromptBar)
  useEffect(() => {
    if (!showAiSidebar || !aiRunDraft) return;
    const draft = aiRunDraft;
    setAiRunDraft(null);
    setAiSidebarTab('chat');
    const draftImages: PendingImageAttachment[] = (draft.pendingImages ?? [])
      .slice(0, MAX_CHAT_IMAGE_ATTACHMENTS)
      .map((img, idx) => ({
        id: `draft_img_${Date.now()}_${idx}`,
        name: img.name,
        mimeType: img.mimeType,
        dataBase64: img.dataBase64,
        previewUrl:
          img.previewUrl || `data:${img.mimeType};base64,${img.dataBase64}`,
      }));

    if (draft.autoSend) {
      void sendPrompt(
        draft.prompt,
        draft.scopeNodeId,
        draftImages.length > 0 ? draftImages : undefined
      );
    } else {
      setPromptInput(draft.prompt);
      setScopeLock(Boolean(draft.scopeNodeId));
      if (draftImages.length > 0) {
        setPendingImages(draftImages);
      }
    }
  }, [showAiSidebar, aiRunDraft, setAiRunDraft, setAiSidebarTab, sendPrompt]);

  const handleStop = async () => {
    if (!activeRunId) return;
    await platformBridge.aiAbortRun(activeRunId);
  };

  const handleNewChat = () => {
    if (activeRunId) {
      void handleStop();
    }
    setMessages([]);
    setConversationId(undefined);
    setSessionId(`session_${Date.now()}`);
  };

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    setResizing(true);
    const startX = e.clientX;
    const startW = width;
    const onMove = (ev: PointerEvent) => {
      const next = Math.max(280, Math.min(420, startW - (ev.clientX - startX)));
      setWidth(next);
    };
    const onUp = () => {
      setResizing(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleSaveConfig = async (cfgToSave: AiHostConfig) => {
    const saved = await platformBridge.aiSaveConfig(cfgToSave);
    setAiConfig(saved);
    setSettingsNotice(t('aiSidebar.settingsSaved'));
    setTimeout(() => setSettingsNotice(null), 1800);
  };

  const handleTestConnection = async () => {
    if (!aiConfig) return;
    setTestingConn(true);
    setTestResult(null);
    try {
      const res = await platformBridge.aiTestConnection(aiConfig);
      setTestResult(res);
    } catch (err) {
      setTestResult({
        ok: false,
        engine: aiConfig.activeEngine,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTestingConn(false);
    }
  };

  if (!showAiSidebar) return null;

  const activeEngine = aiConfig?.activeEngine ?? 'agy';
  const activeCliOverride =
    aiConfig && isCliEngine(activeEngine)
      ? aiConfig.cliModelOverrides[activeEngine] ?? ''
      : '';
  const activeProvider =
    aiConfig && !isCliEngine(activeEngine)
      ? aiConfig.providers[activeEngine]
      : null;

  return (
    <aside
      className="vec-ai-sidebar"
      style={{ width }}
      data-testid="ai-sidebar"
    >
      <div
        className={`vec-ai-sidebar-resizer ${resizing ? 'is-dragging' : ''}`}
        onPointerDown={startResize}
      />

      <div className="vec-panel-header">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Sparkles size={13} color="var(--accent)" />
          <span>{t('aiSidebar.title')}</span>
          <span className="vec-badge">{activeEngine}</span>
        </span>
        <button
          type="button"
          className="vec-btn vec-btn-icon vec-btn-sm"
          title={t('actions.close')}
          aria-label={t('actions.close')}
          onClick={() => setShowAiSidebar(false)}
        >
          <X size={13} />
        </button>
      </div>

      {/* Sub-tabs */}
      <div className="vec-tab-bar-2">
        <button
          type="button"
          className={aiSidebarTab === 'chat' ? 'is-active' : ''}
          onClick={() => setAiSidebarTab('chat')}
          data-testid="ai-tab-chat"
        >
          {t('aiSidebar.tabs.chat')}
        </button>
        <button
          type="button"
          className={aiSidebarTab === 'pins' ? 'is-active' : ''}
          onClick={() => setAiSidebarTab('pins')}
          data-testid="ai-tab-pins"
        >
          {t('aiSidebar.tabs.pins')}
          {allAnnotations.filter((a) => a.status === 'open').length > 0 &&
            ` (${allAnnotations.filter((a) => a.status === 'open').length})`}
        </button>
        <button
          type="button"
          className={aiSidebarTab === 'settings' ? 'is-active' : ''}
          onClick={() => setAiSidebarTab('settings')}
          data-testid="ai-tab-settings"
        >
          {t('aiSidebar.tabs.settings')}
        </button>
      </div>

      {/* TAB 1: CHAT */}
      {aiSidebarTab === 'chat' && (
        <div className="vec-ai-chat-body">
          <div className="vec-ai-chat-toolbar">
            <button
              type="button"
              className="vec-btn vec-btn-outline vec-btn-sm"
              onClick={handleNewChat}
              data-testid="ai-new-chat"
            >
              <MessageSquarePlus size={12} />
              <span>{t('aiSidebar.newChat')}</span>
            </button>
            <label className="vec-ai-inline-check">
              <input
                type="checkbox"
                checked={continueSession}
                onChange={(e) => setContinueSession(e.target.checked)}
              />
              <span>{t('aiSidebar.continueSession')}</span>
            </label>
          </div>

          <div className="vec-scroll vec-ai-messages" ref={chatScrollRef}>
            {messages.length === 0 && (
              <div className="vec-ai-empty">{t('aiSidebar.emptyChat')}</div>
            )}

            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`vec-ai-msg ${msg.role === 'user' ? 'is-user' : 'is-assistant'}`}
              >
                {msg.role === 'user' ? (
                  <>
                    {msg.chips && msg.chips.length > 0 && (
                      <div className="vec-ai-chips" style={{ marginBottom: 4 }}>
                        {msg.chips.map((name, i) => (
                          <span key={i} className="vec-ai-chip">
                            @{name}
                          </span>
                        ))}
                      </div>
                    )}
                    {msg.attachments && msg.attachments.length > 0 && (
                      <div className="vec-ai-msg-images">
                        {msg.attachments.map((att, i) => (
                          <img
                            key={i}
                            src={att.previewUrl}
                            alt={att.name}
                            title={att.name}
                            className="vec-ai-msg-thumb"
                          />
                        ))}
                      </div>
                    )}
                    <div className="vec-ai-msg-text">{msg.prompt}</div>
                  </>
                ) : (
                  <>
                    {msg.thinking && (
                      <div className="vec-ai-thinking-box">
                        <button
                          type="button"
                          className="vec-ai-thinking-toggle"
                          onClick={() =>
                            setThinkingOpen((prev) => ({
                              ...prev,
                              [msg.id]: !prev[msg.id],
                            }))
                          }
                        >
                          {thinkingOpen[msg.id] ? (
                            <ChevronDown size={11} />
                          ) : (
                            <ChevronRight size={11} />
                          )}
                          <span>{t('aiSidebar.thinking')}</span>
                        </button>
                        {thinkingOpen[msg.id] && (
                          <pre className="vec-ai-thinking-pre">
                            {msg.thinking}
                          </pre>
                        )}
                      </div>
                    )}

                    {msg.tools.length > 0 &&
                      (() => {
                        const hasToolError = msg.tools.some(
                          (tl) => tl.status === 'error'
                        );
                        const isExpanded =
                          toolsExpanded[msg.id] !== undefined
                            ? toolsExpanded[msg.id]!
                            : hasToolError;
                        return (
                          <div className="vec-ai-thinking-box">
                            <button
                              type="button"
                              className="vec-ai-thinking-toggle"
                              data-testid={`ai-tools-toggle-${msg.id}`}
                              onClick={() =>
                                setToolsExpanded((prev) => ({
                                  ...prev,
                                  [msg.id]: !isExpanded,
                                }))
                              }
                            >
                              {isExpanded ? (
                                <ChevronDown size={11} />
                              ) : (
                                <ChevronRight size={11} />
                              )}
                              <span>
                                {isExpanded
                                  ? t('aiSidebar.toolsExpanded', {
                                      count: msg.tools.length,
                                    })
                                  : t('aiSidebar.toolsExecuted', {
                                      count: msg.tools.length,
                                    })}
                              </span>
                            </button>
                            {isExpanded && (
                              <div
                                className="vec-ai-tool-list"
                                style={{ marginTop: 5 }}
                              >
                                {msg.tools.map((tl) => (
                                  <div
                                    key={tl.callId}
                                    className={`vec-ai-tool-badge is-${tl.status}`}
                                    title={
                                      tl.summary ||
                                      tl.argsSummary ||
                                      tl.toolName
                                    }
                                  >
                                    <Wrench size={10} />
                                    <span>
                                      {tl.status === 'running'
                                        ? t('aiSidebar.toolCall', {
                                            tool: tl.toolName,
                                          })
                                        : tl.status === 'ok'
                                          ? t('aiSidebar.toolResultOk', {
                                              tool: tl.toolName,
                                            })
                                          : t('aiSidebar.toolResultErr', {
                                              tool: tl.toolName,
                                            })}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })()}

                    {msg.tools.some((tl) => tl.status === 'error' && tl.summary) && (
                      <div
                        style={{
                          fontSize: 10.5,
                          color: 'var(--status-err, #dc2626)',
                          background: 'rgba(220, 38, 38, 0.06)',
                          borderRadius: 6,
                          padding: '4px 7px',
                          marginTop: 4,
                          wordBreak: 'break-word',
                        }}
                      >
                        {msg.tools
                          .filter((tl) => tl.status === 'error' && tl.summary)
                          .slice(-2)
                          .map((tl) => `${tl.toolName}: ${tl.summary!.slice(0, 160)}`)
                          .join('\n')}
                      </div>
                    )}

                    {msg.text && (
                      <MarkdownText
                        content={msg.text}
                        className="vec-ai-msg-text"
                      />
                    )}

                    {msg.running && !msg.text && !msg.error && (
                      <div className="vec-ai-streaming-dot">…</div>
                    )}

                    {!msg.running && !msg.text && !msg.error && msg.aborted && (
                      <div
                        style={{
                          fontSize: 11,
                          color: 'var(--text-muted)',
                          marginTop: 2,
                        }}
                      >
                        {t('aiSidebar.stoppedNotice', '已停止执行')}
                      </div>
                    )}

                    {msg.error && (
                      <div className="vec-warn-badge" style={{ marginTop: 4 }}>
                        <AlertCircle size={12} style={{ flexShrink: 0 }} />
                        <span>{msg.error}</span>
                      </div>
                    )}

                    {!msg.running && msg.txIds.length > 0 && (
                      <div className="vec-ai-msg-actions">
                        <button
                          type="button"
                          className="vec-btn vec-btn-outline vec-btn-sm"
                          onClick={() => {
                            const history = tab.store.getHistory();
                            const touched = new Set<string>();
                            for (const txId of msg.txIds) {
                              const entry = history.find(
                                (h) => h.tx.txId === txId
                              );
                              if (!entry) continue;
                              for (const id of entry.affectedNodeIds) {
                                const node = doc.nodes[id];
                                if (
                                  node &&
                                  node.type !== 'DOCUMENT' &&
                                  node.type !== 'PAGE'
                                ) {
                                  touched.add(id);
                                }
                              }
                            }
                            if (touched.size > 0) {
                              setSelection(Array.from(touched));
                            }
                          }}
                        >
                          <Crosshair size={11} />
                          <span>{t('aiSidebar.locateChanges')}</span>
                        </button>

                        <button
                          type="button"
                          className="vec-btn vec-btn-outline vec-btn-sm"
                          disabled={msg.undone}
                          onClick={() => {
                            if (rollbackTransactions(msg.txIds)) {
                              setMessages((prev) =>
                                prev.map((x) =>
                                  x.id === msg.id ? { ...x, undone: true } : x
                                )
                              );
                            }
                          }}
                        >
                          <RotateCcw size={11} />
                          <span>
                            {msg.undone
                              ? t('aiSidebar.undoneLabel')
                              : t('aiSidebar.undoChanges')}
                          </span>
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            ))}
          </div>

          <div
            className={`vec-ai-composer ${isDragOver ? 'is-drag-over' : ''}`}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes('Files')) {
                e.preventDefault();
                setIsDragOver(true);
              }
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setIsDragOver(false);
              }
            }}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragOver(false);
              if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                void addImageFiles(e.dataTransfer.files);
              }
            }}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              multiple
              style={{ display: 'none' }}
              data-testid="ai-chat-file-input"
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  void addImageFiles(e.target.files);
                }
                e.target.value = '';
              }}
            />

            <div className="vec-ai-chips" data-testid="ai-context-chips">
              <span className="vec-ai-chips-label">
                {t('aiSidebar.selectedChipsHint')}
              </span>
              {selectedNodes.length === 0 ? (
                <span className="vec-ai-chip is-muted">
                  {t('aiSidebar.noSelectionChip')}
                </span>
              ) : (
                selectedNodes.map((n) => (
                  <span key={n.id} className="vec-ai-chip">
                    @{n.name}
                  </span>
                ))
              )}
              {activeStyleRefNode && (
                <span className="vec-ai-chip" data-testid="ai-style-ref-chip">
                  <Palette size={9} />
                  <span>
                    {t('aiSidebar.styleRefChip', {
                      name: activeStyleRefNode.name,
                    })}
                  </span>
                  <button
                    type="button"
                    aria-label={t('aiSidebar.styleRefClear')}
                    title={t('aiSidebar.styleRefClear')}
                    data-testid="ai-style-ref-clear"
                    onClick={() => setStyleRefArtboardId(null)}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      padding: 0,
                      display: 'inline-flex',
                      alignItems: 'center',
                      color: 'inherit',
                      cursor: 'pointer',
                    }}
                  >
                    <X size={9} />
                  </button>
                </span>
              )}
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <Palette size={11} color="var(--text-muted)" style={{ flexShrink: 0 }} />
              <select
                className="vec-select"
                style={{ flex: 1, fontSize: 10.5, height: 24 }}
                aria-label={t('aiSidebar.styleRefTitle')}
                value={activeStyleRefNode ? activeStyleRefNode.id : ''}
                onChange={(e) =>
                  setStyleRefArtboardId(e.target.value ? e.target.value : null)
                }
                data-testid="ai-style-ref-select"
              >
                <option value="">{t('aiSidebar.styleRefNone')}</option>
                {availableArtboards.map((ab) => (
                  <option key={ab.id} value={ab.id}>
                    {t('aiSidebar.styleRefTitle')}: {ab.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="vec-ai-composer-opts">
              <label className="vec-ai-inline-check">
                <input
                  type="checkbox"
                  checked={scopeLock && selectedNodes.length > 0}
                  disabled={selectedNodes.length === 0}
                  onChange={(e) => setScopeLock(e.target.checked)}
                />
                <span>{t('aiSidebar.scopeLock')}</span>
              </label>
              <label className="vec-ai-inline-check">
                <input
                  type="checkbox"
                  checked={includePreview}
                  onChange={(e) => setIncludePreview(e.target.checked)}
                />
                <span>{t('aiSidebar.includePreview')}</span>
              </label>
            </div>

            {pendingImages.length > 0 && (
              <div
                className="vec-ai-attach-strip"
                data-testid="ai-pending-attachments"
              >
                {pendingImages.map((img) => (
                  <div key={img.id} className="vec-ai-attach-thumb" title={img.name}>
                    <img src={img.previewUrl} alt={img.name} />
                    <button
                      type="button"
                      className="vec-ai-attach-remove"
                      aria-label={t('aiSidebar.removeImage', '移除图片')}
                      onClick={() => removePendingImage(img.id)}
                    >
                      <X size={10} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="vec-ai-input-row">
              <textarea
                className="vec-textarea"
                rows={2}
                placeholder={t('aiSidebar.promptPlaceholder')}
                value={promptInput}
                onChange={(e) => setPromptInput(e.target.value)}
                data-testid="ai-chat-input"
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
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void sendPrompt();
                  }
                }}
              />
              <div className="vec-ai-send-col">
                <button
                  type="button"
                  className="vec-btn vec-btn-outline vec-btn-sm"
                  title={t('aiSidebar.attachImageTooltip')}
                  aria-label={t('aiSidebar.attachImage')}
                  disabled={
                    Boolean(activeRunId) ||
                    pendingImages.length >= MAX_CHAT_IMAGE_ATTACHMENTS
                  }
                  onClick={() => fileInputRef.current?.click()}
                  data-testid="ai-chat-attach-image"
                >
                  <ImagePlus size={12} />
                  <span>{t('aiSidebar.attachImage')}</span>
                </button>
                {activeRunId ? (
                  <button
                    type="button"
                    className="vec-btn vec-btn-outline vec-btn-sm"
                    onClick={() => void handleStop()}
                    data-testid="ai-chat-stop"
                  >
                    <StopIcon size={12} />
                    <span>{t('aiSidebar.stop')}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="vec-btn vec-btn-primary vec-btn-sm"
                    disabled={!promptInput.trim() && pendingImages.length === 0}
                    onClick={() => void sendPrompt()}
                    data-testid="ai-chat-send"
                  >
                    <Send size={12} />
                    <span>{t('aiSidebar.send')}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: PINS */}
      {aiSidebarTab === 'pins' && (
        <div className="vec-ai-pins-body">
          <div className="vec-segmented" style={{ margin: '0 10px 8px' }}>
            {(
              [
                ['all', t('aiSidebar.pinsFilterAll')],
                ['open', t('aiSidebar.pinsFilterOpen')],
                ['resolved', t('aiSidebar.pinsFilterResolved')],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={pinFilter === k ? 'is-active' : ''}
                onClick={() => setPinFilter(k)}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="vec-scroll" style={{ flex: 1, padding: '0 10px 10px' }}>
            {filteredAnnotations.length === 0 ? (
              <div className="vec-ai-empty">{t('aiSidebar.pinsEmpty')}</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {filteredAnnotations.map((pin) => {
                  const targetNode = doc.nodes[pin.nodeId];
                  const isOpen = pin.status === 'open';
                  return (
                    <div
                      key={pin.id}
                      className={`vec-ai-pin-card ${isOpen ? 'is-open' : 'is-resolved'}`}
                      data-testid={`ai-pin-card-${pin.id}`}
                    >
                      <div className="vec-ai-pin-head">
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            fontWeight: 600,
                            minWidth: 0,
                          }}
                        >
                          <Pin
                            size={11}
                            color={
                              isOpen ? 'var(--accent)' : 'var(--text-muted)'
                            }
                          />
                          <span
                            style={{
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {targetNode
                              ? targetNode.name
                              : t('aiSidebar.pinMissingNode')}
                          </span>
                        </span>
                        <span className="vec-badge">
                          {isOpen
                            ? t('aiAnnotations.statusOpen')
                            : t('aiAnnotations.statusResolved')}
                        </span>
                      </div>

                      <div className="vec-ai-pin-prompt">{pin.prompt}</div>

                      <div className="vec-ai-pin-actions">
                        {targetNode && (
                          <button
                            type="button"
                            className="vec-btn vec-btn-outline vec-btn-sm"
                            onClick={() => setSelection([pin.nodeId])}
                            title={t('aiSidebar.locateChanges')}
                          >
                            <Crosshair size={11} />
                          </button>
                        )}
                        {targetNode && isOpen && (
                          <button
                            type="button"
                            className="vec-btn vec-btn-primary vec-btn-sm"
                            onClick={() => {
                              setSelection([pin.nodeId]);
                              setAiRunDraft({
                                prompt: pin.prompt,
                                scopeNodeId: pin.nodeId,
                                autoSend: true,
                              });
                            }}
                          >
                            <Send size={11} />
                            <span>{t('aiSidebar.pinSendToAi')}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="vec-btn vec-btn-outline vec-btn-sm"
                          onClick={() =>
                            isOpen
                              ? resolveAiAnnotation(pin.id)
                              : reopenAiAnnotation(pin.id)
                          }
                        >
                          <Check size={11} />
                          <span>
                            {isOpen
                              ? t('aiSidebar.pinResolve')
                              : t('aiSidebar.pinReopen')}
                          </span>
                        </button>
                        <button
                          type="button"
                          className="vec-btn vec-btn-icon vec-btn-sm"
                          onClick={() => deleteAiAnnotation(pin.id)}
                          title={t('aiSidebar.pinDelete')}
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: SETTINGS */}
      {aiSidebarTab === 'settings' && (
        <div
          className="vec-scroll"
          style={{ flex: 1, padding: '4px 10px 12px', display: 'flex', flexDirection: 'column', gap: 12 }}
        >
          <div>
            <div className="vec-section-title">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <Settings2 size={12} />
                {t('aiSidebar.settingsEngineTitle')}
              </span>
            </div>
            <div className="vec-ai-engine-grid">
              {ENGINE_KINDS.map((kind) => {
                const active = activeEngine === kind;
                return (
                  <button
                    key={kind}
                    type="button"
                    className={`vec-ai-engine-card ${active ? 'is-active' : ''}`}
                    data-testid={`ai-engine-card-${kind}`}
                    onClick={() => {
                      setTestResult(null);
                      if (aiConfig) {
                        setAiConfig({ ...aiConfig, activeEngine: kind });
                      }
                      void platformBridge
                        .aiSaveConfig({ activeEngine: kind })
                        .then((saved) => setAiConfig(saved))
                        .catch(() => {});
                    }}
                  >
                    <span>{t(`aiSidebar.engines.${kind}`)}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* CLI Detection */}
          <div>
            <div className="vec-section-title">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span>{t('aiSidebar.settingsClisTitle')}</span>
                {cliDetecting && (
                  <span
                    className="vec-badge"
                    data-testid="ai-cli-detecting-badge"
                    style={{
                      background: 'var(--bg-surface)',
                      color: 'var(--text-muted)',
                    }}
                  >
                    …
                  </span>
                )}
              </span>
              <button
                type="button"
                className="vec-btn vec-btn-outline vec-btn-sm"
                disabled={cliDetecting}
                onClick={() => loadSettingsData()}
              >
                <RefreshCw size={11} />
                <span>{t('aiSidebar.settingsRefreshClis')}</span>
              </button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {clis.map((cli) => (
                <div key={cli.id} className="vec-ai-cli-card">
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                    }}
                  >
                    <span style={{ fontWeight: 600, fontSize: 11 }}>
                      {cli.displayName}
                    </span>
                    <span
                      className="vec-badge"
                      style={{
                        background: cli.installed
                          ? 'var(--status-ok-bg)'
                          : 'var(--bg-surface)',
                        color: cli.installed
                          ? 'var(--status-ok)'
                          : 'var(--text-muted)',
                      }}
                    >
                      {cli.installed
                        ? t('aiSidebar.settingsInstalled')
                        : t('aiSidebar.settingsNotInstalled')}
                    </span>
                  </div>
                  {cli.installed ? (
                    <div
                      style={{
                        fontSize: 10,
                        fontFamily: 'var(--font-mono)',
                        color: 'var(--text-muted)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                      title={cli.binaryPath}
                    >
                      {cli.version ? `${cli.version} · ` : ''}
                      {cli.binaryPath}
                    </div>
                  ) : (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                        marginTop: 2,
                      }}
                    >
                      <code
                        style={{
                          fontSize: 9.5,
                          fontFamily: 'var(--font-mono)',
                          color: 'var(--text-secondary)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {cli.installCommand}
                      </code>
                      <button
                        type="button"
                        className="vec-btn vec-btn-outline vec-btn-sm"
                        onClick={() => {
                          if (
                            typeof navigator !== 'undefined' &&
                            navigator.clipboard
                          ) {
                            void navigator.clipboard.writeText(
                              cli.installCommand
                            );
                          }
                          setCopiedCliId(cli.id);
                          setTimeout(() => setCopiedCliId(null), 1400);
                        }}
                      >
                        <Copy size={10} />
                        <span>
                          {copiedCliId === cli.id
                            ? t('aiSidebar.settingsCopied')
                            : t('aiSidebar.settingsCopyInstall')}
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* CLI Model Override or Provider Form */}
          {aiConfig && isCliEngine(activeEngine) && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <label style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                {t('aiSidebar.settingsCliModel')}
              </label>
              <input
                className="vec-input"
                placeholder="e.g. default"
                value={activeCliOverride}
                onChange={(e) => {
                  const val = e.target.value;
                  setAiConfig({
                    ...aiConfig,
                    cliModelOverrides: {
                      ...aiConfig.cliModelOverrides,
                      [activeEngine]: val,
                    },
                  });
                }}
              />
            </div>
          )}

          {aiConfig && activeProvider && !isCliEngine(activeEngine) && (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                padding: 8,
                border: '1px solid var(--border-hairline)',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--bg-surface)',
              }}
            >
              <div className="vec-section-title" style={{ marginBottom: 2 }}>
                <span>{t('aiSidebar.settingsProviderTitle')}</span>
              </div>
              <label style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                {t('aiSidebar.settingsBaseUrl')}
              </label>
              <input
                className="vec-input"
                value={activeProvider.baseUrl}
                onChange={(e) => {
                  const baseUrl = e.target.value;
                  setAiConfig({
                    ...aiConfig,
                    providers: {
                      ...aiConfig.providers,
                      [activeEngine]: { ...activeProvider, baseUrl },
                    },
                  });
                }}
              />
              {activeEngine !== 'ollama' && (
                <>
                  <label
                    style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}
                  >
                    {t('aiSidebar.settingsApiKey')}
                  </label>
                  <input
                    className="vec-input"
                    type="password"
                    value={activeProvider.apiKey}
                    onChange={(e) => {
                      const apiKey = e.target.value;
                      setAiConfig({
                        ...aiConfig,
                        providers: {
                          ...aiConfig.providers,
                          [activeEngine]: { ...activeProvider, apiKey },
                        },
                      });
                    }}
                  />
                </>
              )}
              <label style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                {t('aiSidebar.settingsModel')}
              </label>
              <input
                className="vec-input"
                value={activeProvider.model}
                onChange={(e) => {
                  const model = e.target.value;
                  setAiConfig({
                    ...aiConfig,
                    providers: {
                      ...aiConfig.providers,
                      [activeEngine]: { ...activeProvider, model },
                    },
                  });
                }}
              />
            </div>
          )}

          {aiConfig && (
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className="vec-btn vec-btn-outline vec-btn-sm"
                style={{ flex: 1 }}
                onClick={() => void handleSaveConfig(aiConfig)}
                data-testid="ai-save-config"
              >
                <Check size={12} />
                <span>{t('aiSidebar.settingsSave')}</span>
              </button>
              <button
                type="button"
                className="vec-btn vec-btn-primary vec-btn-sm"
                style={{ flex: 1 }}
                disabled={testingConn}
                onClick={() => void handleTestConnection()}
                data-testid="ai-test-connection"
              >
                <span>
                  {testingConn
                    ? t('aiSidebar.settingsTesting')
                    : t('aiSidebar.settingsTestConn')}
                </span>
              </button>
            </div>
          )}

          {settingsNotice && (
            <div
              style={{
                fontSize: 11,
                color: 'var(--status-ok)',
                padding: '4px 6px',
              }}
            >
              {settingsNotice}
            </div>
          )}

          {testResult && (
            <div
              className={testResult.ok ? 'vec-spec-card' : 'vec-warn-badge'}
              data-testid="ai-test-connection-result"
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {testResult.ok ? (
                  <CheckCircle2 size={13} color="var(--status-ok)" />
                ) : (
                  <AlertCircle size={13} />
                )}
                <span>
                  {testResult.message}
                  {testResult.latencyMs !== undefined
                    ? ` (${testResult.latencyMs}ms)`
                    : ''}
                </span>
              </div>
            </div>
          )}
        </div>
      )}
    </aside>
  );
};
