import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowUpRight,
  Bot,
  Camera,
  ChevronDown,
  ChevronRight,
  Circle,
  Command,
  FilePlus2,
  FolderArchive,
  FolderOpen,
  Frame,
  Hand,
  Hexagon,
  Image as ImageIcon,
  Keyboard,
  Languages,
  LayoutGrid,
  LayoutTemplate,
  Minus,
  Moon,
  MousePointer2,
  Network,
  Pencil,
  PenTool,
  Pipette,
  Plug,
  Plus,
  Puzzle,
  Redo2,
  Save,
  Search,
  Sparkles,
  Square,
  Star,
  Sun,
  Type,
  Undo2,
  Wand2,
  X,
} from 'lucide-react';
import { useKeymapStore, type ShortcutActionId } from '../keymap/KeymapStore.js';
import { getAiReviewEntries } from '../panels/ai-review/AiReviewBar.js';
import { useEditorStore, type EditorTool } from '../store/editor-store.js';

interface ToolDef {
  id: EditorTool;
  shortcutAction: ShortcutActionId;
  icon: React.ReactNode;
}

const TOOL_DEFS: ToolDef[] = [
  { id: 'SELECT', shortcutAction: 'tool.SELECT', icon: <MousePointer2 size={14} /> },
  { id: 'FRAME', shortcutAction: 'tool.FRAME', icon: <Frame size={14} /> },
  { id: 'RECTANGLE', shortcutAction: 'tool.RECTANGLE', icon: <Square size={14} /> },
  { id: 'ELLIPSE', shortcutAction: 'tool.ELLIPSE', icon: <Circle size={14} /> },
  { id: 'POLYGON', shortcutAction: 'tool.POLYGON', icon: <Hexagon size={14} /> },
  { id: 'STAR', shortcutAction: 'tool.STAR', icon: <Star size={14} /> },
  { id: 'LINE', shortcutAction: 'tool.LINE', icon: <Minus size={14} /> },
  { id: 'ARROW', shortcutAction: 'tool.ARROW', icon: <ArrowUpRight size={14} /> },
  { id: 'PEN', shortcutAction: 'tool.PEN', icon: <PenTool size={14} /> },
  { id: 'PENCIL', shortcutAction: 'tool.PENCIL', icon: <Pencil size={14} /> },
  { id: 'TEXT', shortcutAction: 'tool.TEXT', icon: <Type size={14} /> },
  { id: 'EYEDROPPER', shortcutAction: 'tool.EYEDROPPER', icon: <Pipette size={14} /> },
  { id: 'HAND', shortcutAction: 'tool.HAND', icon: <Hand size={14} /> },
  { id: 'ZOOM', shortcutAction: 'tool.ZOOM', icon: <Search size={14} /> },
];

export const TopBar: React.FC = () => {
  const { t } = useTranslation();
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const [codeTokensOpen, setCodeTokensOpen] = useState(false);
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false);
  const fileMenuRef = useRef<HTMLDivElement>(null);
  const zoomMenuRef = useRef<HTMLDivElement>(null);

  const tabs = useEditorStore((s) => s.tabs);
  const activeTabId = useEditorStore((s) => s.activeTabId);
  const docRevision = useEditorStore((s) => s.docRevision);
  const activeTool = useEditorStore((s) => s.activeTool);
  const theme = useEditorStore((s) => s.theme);
  const locale = useEditorStore((s) => s.locale);
  const daemonStatus = useEditorStore((s) => s.daemonStatus);
  const daemonInfo = useEditorStore((s) => s.daemonInfo);
  const platformBridge = useEditorStore((s) => s.platformBridge);
  const showProceduralPanel = useEditorStore((s) => s.showProceduralPanel);
  const showNodeGraphDock = useEditorStore((s) => s.showNodeGraphDock);
  const showExplorationModal = useEditorStore((s) => s.showExplorationModal);
  const showMcpManagerModal = useEditorStore((s) => s.showMcpManagerModal);
  const showPluginManagerModal = useEditorStore((s) => s.showPluginManagerModal);
  const showAiReviewDrawer = useEditorStore((s) => s.showAiReviewDrawer);
  const showAiSidebar = useEditorStore((s) => s.showAiSidebar);
  const showTemplateGalleryModal = useEditorStore(
    (s) => s.showTemplateGalleryModal
  );
  const showSnapshotsModal = useEditorStore((s) => s.showSnapshotsModal);
  const recentDocs = useEditorStore((s) => s.recentDocs);
  const keyBindings = useKeymapStore((s) => s.bindings);

  const newDocument = useEditorStore((s) => s.newDocument);
  const switchTab = useEditorStore((s) => s.switchTab);
  const closeTab = useEditorStore((s) => s.closeTab);
  const openProjectDialog = useEditorStore((s) => s.openProjectDialog);
  const openRecentDoc = useEditorStore((s) => s.openRecentDoc);
  const saveProjectDialog = useEditorStore((s) => s.saveProjectDialog);
  const importImageDialog = useEditorStore((s) => s.importImageDialog);
  const importSvgDialog = useEditorStore((s) => s.importSvgDialog);
  const importPdfDialog = useEditorStore((s) => s.importPdfDialog);
  const importFigmaBridgeDialog = useEditorStore(
    (s) => s.importFigmaBridgeDialog
  );
  const setShowExportModal = useEditorStore((s) => s.setShowExportModal);
  const setShowStitchModal = useEditorStore((s) => s.setShowStitchModal);
  const collectAssetsPackage = useEditorStore((s) => s.collectAssetsPackage);
  const exportSvg = useEditorStore((s) => s.exportSvg);
  const exportPng = useEditorStore((s) => s.exportPng);
  const exportHtml = useEditorStore((s) => s.exportHtml);
  const exportCssVars = useEditorStore((s) => s.exportCssVars);
  const exportDesignTokensFile = useEditorStore(
    (s) => s.exportDesignTokensFile
  );
  const exportFigmaBridgeBundle = useEditorStore(
    (s) => s.exportFigmaBridgeBundle
  );
  const setTool = useEditorStore((s) => s.setTool);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const zoomToFit = useEditorStore((s) => s.zoomToFit);
  const zoomToSelection = useEditorStore((s) => s.zoomToSelection);
  const zoomTo100 = useEditorStore((s) => s.zoomTo100);
  const zoomByFactor = useEditorStore((s) => s.zoomByFactor);
  const toggleTheme = useEditorStore((s) => s.toggleTheme);
  const setLocale = useEditorStore((s) => s.setLocale);
  const setCommandPaletteOpen = useEditorStore((s) => s.setCommandPaletteOpen);
  const setShortcutsModalOpen = useEditorStore((s) => s.setShortcutsModalOpen);
  const setShowProceduralPanel = useEditorStore((s) => s.setShowProceduralPanel);
  const setShowNodeGraphDock = useEditorStore((s) => s.setShowNodeGraphDock);
  const setShowExplorationModal = useEditorStore((s) => s.setShowExplorationModal);
  const setShowMcpManagerModal = useEditorStore((s) => s.setShowMcpManagerModal);
  const setShowPluginManagerModal = useEditorStore(
    (s) => s.setShowPluginManagerModal
  );
  const setShowAiReviewDrawer = useEditorStore((s) => s.setShowAiReviewDrawer);
  const setShowAiSidebar = useEditorStore((s) => s.setShowAiSidebar);
  const setShowTemplateGalleryModal = useEditorStore(
    (s) => s.setShowTemplateGalleryModal
  );
  const setShowSnapshotsModal = useEditorStore((s) => s.setShowSnapshotsModal);
  const connectDaemon = useEditorStore((s) => s.connectDaemon);

  void docRevision;
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0]!;
  const zoomPct = Math.round(activeTab.camera.zoom * 100);
  const aiTxCount = getAiReviewEntries(activeTab.store.getHistory()).filter(
    (e) => !e.rolledBack
  ).length;

  useEffect(() => {
    const onDocMouseDown = (e: MouseEvent) => {
      if (
        fileMenuOpen &&
        fileMenuRef.current &&
        !fileMenuRef.current.contains(e.target as Node)
      ) {
        setFileMenuOpen(false);
        setCodeTokensOpen(false);
      }
      if (
        zoomMenuOpen &&
        zoomMenuRef.current &&
        !zoomMenuRef.current.contains(e.target as Node)
      ) {
        setZoomMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onDocMouseDown);
    return () => window.removeEventListener('mousedown', onDocMouseDown);
  }, [fileMenuOpen, zoomMenuOpen]);

  const isElectron = platformBridge.kind === 'electron';

  return (
    <>
      {/* Row 1: Frameless Integrated Titlebar (Brand + Document Tabs + Synergy Cluster) */}
      <div
        className={`vec-titlebar ${isElectron ? 'is-electron' : ''}`}
        data-testid="vec-titlebar"
      >
        <div className="vec-brand">
          <span className="vec-brand-mark" aria-hidden="true">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
              <defs>
                <linearGradient id="bzTopLower" x1="5" y1="10" x2="20" y2="21" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#2563EB" />
                  <stop offset="55%" stopColor="#6366F1" />
                  <stop offset="100%" stopColor="#C084FC" />
                </linearGradient>
                <linearGradient id="bzTopUpper" x1="5" y1="3" x2="19" y2="14" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#67E8F9" />
                  <stop offset="55%" stopColor="#38BDF8" />
                  <stop offset="100%" stopColor="#2563EB" />
                </linearGradient>
              </defs>
              <path
                fillRule="evenodd"
                clipRule="evenodd"
                d="M5 10.6H13.5C17.2 10.6 19.6 12.6 19.6 15.6C19.6 18.6 17.1 20.6 13.3 20.6H6.3C5.6 20.6 5 20 5 19.3V10.6ZM8.3 13.5V17.7H13.1C15.1 17.7 16.2 16.9 16.2 15.6C16.2 14.3 15.1 13.5 13.1 13.5H8.3Z"
                fill="url(#bzTopLower)"
              />
              <path
                fillRule="evenodd"
                clipRule="evenodd"
                d="M6.3 3.4H12.7C16.1 3.4 18.3 5.2 18.3 8C18.3 10.8 16 12.6 12.6 12.6H8.3V19.3C8.3 20 7.7 20.6 7 20.6H6.3C5.6 20.6 5 20 5 19.3V4.7C5 4 5.6 3.4 6.3 3.4ZM8.3 6.2V9.8H12.5C14.2 9.8 15 9.1 15 8C15 6.9 14.2 6.2 12.5 6.2H8.3Z"
                fill="url(#bzTopUpper)"
              />
              <rect
                x="11.4"
                y="10.2"
                width="2.4"
                height="2.4"
                rx="0.5"
                transform="rotate(45 12.6 11.4)"
                fill="#FFFFFF"
              />
            </svg>
          </span>
          <span>{t('app.name')}</span>
        </div>

        <div className="vec-tabs-strip" role="tablist">
          {tabs.map((tab) => {
            const isActive = tab.id === activeTab.id;
            return (
              <div
                key={tab.id}
                role="tab"
                aria-selected={isActive}
                className={`vec-doc-tab ${isActive ? 'is-active' : ''}`}
                onClick={() => switchTab(tab.id)}
              >
                <span className="vec-doc-tab-title">
                  {tab.title}
                  {tab.dirty ? ' •' : ''}
                </span>
                <button
                  type="button"
                  className="vec-doc-tab-close"
                  aria-label={t('actions.closeTab')}
                  title={t('actions.closeTab')}
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(tab.id);
                  }}
                >
                  <X size={11} />
                </button>
              </div>
            );
          })}
          <button
            type="button"
            className="vec-btn vec-btn-icon vec-btn-sm vec-tab-add-btn"
            title={t('menu.newDocument')}
            onClick={() => newDocument()}
          >
            <Plus size={12} />
          </button>
        </div>

        <div className="vec-titlebar-actions">
          <button
            type="button"
            className={`vec-pill ${daemonStatus === 'connected' ? 'is-live' : ''}`}
            title={`${t('daemon.tooltip')}${daemonInfo?.wsUrl ? ` (${daemonInfo.wsUrl})` : ''}`}
            onClick={() => void connectDaemon()}
            data-testid="badge-daemon-status"
          >
            <span className={`vec-status-dot ${daemonStatus}`} />
            <span>{t(`daemon.${daemonStatus}`)}</span>
          </button>

          <button
            type="button"
            className={`vec-btn vec-btn-sm ${showMcpManagerModal ? 'is-active' : ''}`}
            title={t('p3.mcpManager')}
            onClick={() => setShowMcpManagerModal(!showMcpManagerModal)}
            data-testid="btn-open-mcp-manager"
          >
            <Plug size={12} />
            <span>MCP</span>
          </button>

          <button
            type="button"
            className={`vec-btn vec-btn-sm ${showPluginManagerModal ? 'is-active' : ''}`}
            title={t('p3.pluginManager')}
            onClick={() => setShowPluginManagerModal(!showPluginManagerModal)}
            data-testid="btn-open-plugin-manager"
          >
            <Puzzle size={12} />
            <span>{t('p3.pluginManager')}</span>
          </button>

          <button
            type="button"
            className={`vec-btn vec-btn-sm ${showAiReviewDrawer ? 'is-active' : ''}`}
            title={t('p3.aiReview')}
            onClick={() => setShowAiReviewDrawer(!showAiReviewDrawer)}
            data-testid="btn-open-ai-review"
          >
            <Bot size={12} />
            <span>{t('p3.aiReview')}</span>
            {aiTxCount > 0 && <span className="vec-badge">{aiTxCount}</span>}
          </button>

          <button
            type="button"
            className={`vec-btn vec-btn-sm vec-btn-ai-toggle ${showAiSidebar ? 'is-active' : ''}`}
            title={t('p3.aiSidebar')}
            onClick={() => setShowAiSidebar(!showAiSidebar)}
            data-testid="btn-toggle-ai-sidebar"
          >
            <Sparkles size={12} />
            <span>{t('p3.aiSidebar')}</span>
          </button>
        </div>
      </div>

      {/* Row 2: Compact Design Workspace Toolbar */}
      <header className="vec-topbar">
        <div className="vec-topbar-group">
          <div className="vec-menu-wrap" ref={fileMenuRef}>
            <button
              type="button"
              className={`vec-btn ${fileMenuOpen ? 'is-active' : ''}`}
              onClick={() => setFileMenuOpen((v) => !v)}
              data-testid="menu-file-btn"
            >
              <span>{t('menu.file')}</span>
              <ChevronDown size={12} />
            </button>

            {fileMenuOpen && (
              <div className="vec-dropdown" role="menu" style={{ minWidth: 236 }}>
                <button
                  type="button"
                  className="vec-dropdown-item"
                  onClick={() => {
                    newDocument();
                    setFileMenuOpen(false);
                  }}
                >
                  <span className="vec-topbar-group">
                    <FilePlus2 size={13} />
                    {t('menu.newDocument')}
                  </span>
                  <span className="vec-kbd">Ctrl+N</span>
                </button>
                <button
                  type="button"
                  className="vec-dropdown-item"
                  onClick={() => {
                    setFileMenuOpen(false);
                    setShowTemplateGalleryModal(true);
                  }}
                  data-testid="menu-templates"
                >
                  <span className="vec-topbar-group">
                    <LayoutGrid size={13} />
                    {t('menu.templates')}
                  </span>
                </button>
                <button
                  type="button"
                  className="vec-dropdown-item"
                  onClick={() => {
                    setFileMenuOpen(false);
                    setShowSnapshotsModal(true);
                  }}
                  data-testid="menu-snapshots"
                >
                  <span className="vec-topbar-group">
                    <Camera size={13} />
                    {t('menu.snapshots')}
                  </span>
                </button>
                <button
                  type="button"
                  className="vec-dropdown-item"
                  onClick={() => {
                    setFileMenuOpen(false);
                    void openProjectDialog();
                  }}
                >
                  <span className="vec-topbar-group">
                    <FolderOpen size={13} />
                    {t('menu.openProject')}
                  </span>
                  <span className="vec-kbd">Ctrl+O</span>
                </button>
                <button
                  type="button"
                  className="vec-dropdown-item"
                  onClick={() => {
                    setFileMenuOpen(false);
                    void saveProjectDialog(false);
                  }}
                >
                  <span className="vec-topbar-group">
                    <Save size={13} />
                    {t('menu.saveProject')}
                  </span>
                  <span className="vec-kbd">Ctrl+S</span>
                </button>
                <button
                  type="button"
                  className="vec-dropdown-item"
                  onClick={() => {
                    setFileMenuOpen(false);
                    void saveProjectDialog(true);
                  }}
                  data-testid="menu-save-as"
                >
                  <span className="vec-topbar-group">
                    <Save size={13} />
                    {t('menu.saveProjectAs')}
                  </span>
                  <span className="vec-kbd">Ctrl+Shift+S</span>
                </button>
                {recentDocs.length > 0 && (
                  <>
                    <div
                      style={{
                        height: 1,
                        background: 'var(--border-hairline)',
                        margin: '4px 0',
                      }}
                    />
                    <div
                      style={{
                        fontSize: 10,
                        color: 'var(--text-muted)',
                        padding: '2px 8px',
                      }}
                    >
                      {t('menu.recentDocs')}
                    </div>
                    {recentDocs.slice(0, 5).map((docItem) => (
                      <button
                        key={docItem.filePath}
                        type="button"
                        className="vec-dropdown-item"
                        title={docItem.filePath}
                        onClick={() => {
                          setFileMenuOpen(false);
                          void openRecentDoc(docItem.filePath);
                        }}
                      >
                        <span
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            maxWidth: 200,
                          }}
                        >
                          {docItem.title}
                        </span>
                      </button>
                    ))}
                  </>
                )}
                <div
                  style={{
                    height: 1,
                    background: 'var(--border-hairline)',
                    margin: '4px 0',
                  }}
                />
                <button
                  type="button"
                  className="vec-dropdown-item"
                  onClick={() => {
                    setFileMenuOpen(false);
                    void importImageDialog();
                  }}
                  data-testid="menu-import-image"
                >
                  <span className="vec-topbar-group">
                    <ImageIcon size={13} />
                    {t('menu.importImage')}
                  </span>
                </button>
                <button
                  type="button"
                  className="vec-dropdown-item"
                  onClick={() => {
                    setFileMenuOpen(false);
                    void importSvgDialog();
                  }}
                >
                  <span className="vec-topbar-group">
                    <ImageIcon size={13} />
                    {t('menu.importSvg')}
                  </span>
                </button>
                <button
                  type="button"
                  className="vec-dropdown-item"
                  onClick={() => {
                    setFileMenuOpen(false);
                    void importPdfDialog();
                  }}
                  data-testid="menu-import-pdf"
                >
                  <span>{t('menu.importPdf')}</span>
                </button>
                <button
                  type="button"
                  className="vec-dropdown-item"
                  onClick={() => {
                    setFileMenuOpen(false);
                    void importFigmaBridgeDialog();
                  }}
                  data-testid="menu-import-figma"
                >
                  <span>{t('menu.importFigmaBridge')}</span>
                </button>
                <div
                  style={{
                    height: 1,
                    background: 'var(--border-hairline)',
                    margin: '4px 0',
                  }}
                />
                <button
                  type="button"
                  className="vec-dropdown-item"
                  onClick={() => {
                    setFileMenuOpen(false);
                    void exportPng(false, 2);
                  }}
                  data-testid="menu-export-png"
                >
                  <span>{t('menu.exportPng')}</span>
                </button>
                <button
                  type="button"
                  className="vec-dropdown-item"
                  onClick={() => {
                    setFileMenuOpen(false);
                    void exportSvg(false);
                  }}
                  data-testid="menu-export-svg"
                >
                  <span>{t('menu.exportSvg')}</span>
                </button>
                <button
                  type="button"
                  className="vec-dropdown-item"
                  onClick={() => {
                    setFileMenuOpen(false);
                    setShowStitchModal(true);
                  }}
                  data-testid="menu-stitch-artboard"
                >
                  <span className="vec-topbar-group">
                    <LayoutTemplate size={13} />
                    {t('menu.stitchArtboard')}
                  </span>
                </button>
                <button
                  type="button"
                  className="vec-dropdown-item"
                  onClick={() => {
                    setFileMenuOpen(false);
                    void collectAssetsPackage();
                  }}
                  data-testid="menu-collect-assets"
                >
                  <span className="vec-topbar-group">
                    <FolderArchive size={13} />
                    {t('menu.collectAssets')}
                  </span>
                </button>
                <button
                  type="button"
                  className="vec-dropdown-item"
                  onClick={() => {
                    setFileMenuOpen(false);
                    setShowExportModal(true);
                  }}
                  data-testid="menu-export-modal"
                >
                  <span>{t('menu.exportModal')}</span>
                  <span className="vec-kbd">Ctrl+Shift+E</span>
                </button>
                <button
                  type="button"
                  className="vec-dropdown-item"
                  onClick={() => setCodeTokensOpen((v) => !v)}
                  data-testid="menu-code-tokens-group"
                >
                  <span>{t('menu.codeAndTokensGroup')}</span>
                  {codeTokensOpen ? (
                    <ChevronDown size={12} />
                  ) : (
                    <ChevronRight size={12} />
                  )}
                </button>
                {codeTokensOpen && (
                  <div
                    style={{
                      paddingLeft: 10,
                      borderLeft: '1px solid var(--border-hairline)',
                      marginLeft: 8,
                    }}
                  >
                    <button
                      type="button"
                      className="vec-dropdown-item"
                      onClick={() => {
                        setFileMenuOpen(false);
                        setCodeTokensOpen(false);
                        void exportHtml(false);
                      }}
                      data-testid="menu-export-html"
                    >
                      <span>{t('menu.exportHtml')}</span>
                    </button>
                    <button
                      type="button"
                      className="vec-dropdown-item"
                      onClick={() => {
                        setFileMenuOpen(false);
                        setCodeTokensOpen(false);
                        void exportCssVars();
                      }}
                      data-testid="menu-export-css"
                    >
                      <span>{t('menu.exportCssVars')}</span>
                    </button>
                    <button
                      type="button"
                      className="vec-dropdown-item"
                      onClick={() => {
                        setFileMenuOpen(false);
                        setCodeTokensOpen(false);
                        void exportDesignTokensFile();
                      }}
                    >
                      <span>{t('menu.exportDtcgTokens')}</span>
                    </button>
                    <button
                      type="button"
                      className="vec-dropdown-item"
                      onClick={() => {
                        setFileMenuOpen(false);
                        setCodeTokensOpen(false);
                        void exportFigmaBridgeBundle(false);
                      }}
                      data-testid="menu-export-figma"
                    >
                      <span>{t('menu.exportFigmaBridge')}</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="vec-divider-v" />

          <button
            type="button"
            className="vec-btn vec-btn-icon"
            disabled={!activeTab.canUndo}
            title={`${t('actions.undo')} (${keyBindings['edit.undo']})`}
            onClick={() => undo()}
            data-testid="btn-undo"
          >
            <Undo2 size={14} />
          </button>
          <button
            type="button"
            className="vec-btn vec-btn-icon"
            disabled={!activeTab.canRedo}
            title={`${t('actions.redo')} (${keyBindings['edit.redo']})`}
            onClick={() => redo()}
            data-testid="btn-redo"
          >
            <Redo2 size={14} />
          </button>
        </div>

        {/* Center: Tool Palette + P2 Studio Toggles */}
        <div
          className="vec-tool-rail"
          role="toolbar"
          aria-label={t('topBar.toolsToolbar')}
        >
          {TOOL_DEFS.map((tool) => (
            <button
              key={tool.id}
              type="button"
              className={`vec-btn vec-btn-icon ${activeTool === tool.id ? 'is-active' : ''}`}
              title={`${t(`tools.${tool.id}`)} (${keyBindings[tool.shortcutAction]})`}
              aria-label={t(`tools.${tool.id}`)}
              data-testid={`tool-${tool.id.toLowerCase()}`}
              onClick={() => setTool(tool.id)}
            >
              {tool.icon}
            </button>
          ))}

          <div className="vec-divider-v" />

          <button
            type="button"
            className={`vec-btn vec-btn-icon ${showProceduralPanel ? 'is-active' : ''}`}
            title={t('p2.proceduralPanel')}
            aria-label={t('p2.proceduralPanel')}
            onClick={() => setShowProceduralPanel(!showProceduralPanel)}
            data-testid="btn-toggle-procedural"
          >
            <Wand2 size={14} />
          </button>
          <button
            type="button"
            className={`vec-btn vec-btn-icon ${showNodeGraphDock ? 'is-active' : ''}`}
            title={t('p2.nodeGraphDock')}
            aria-label={t('p2.nodeGraphDock')}
            onClick={() => setShowNodeGraphDock(!showNodeGraphDock)}
            data-testid="btn-toggle-node-graph"
          >
            <Network size={14} />
          </button>
          <button
            type="button"
            className={`vec-btn vec-btn-icon ${showExplorationModal ? 'is-active' : ''}`}
            title={t('p2.explorationStudio')}
            aria-label={t('p2.explorationStudio')}
            onClick={() => setShowExplorationModal(!showExplorationModal)}
            data-testid="btn-toggle-exploration"
          >
            <Sparkles size={14} />
          </button>
        </div>

        {/* Right: Studio Tools, Zoom, Theme, Locale, Shortcuts, Command Palette */}
        <div className="vec-topbar-group">
          <button
            type="button"
            className={`vec-btn vec-btn-sm ${showTemplateGalleryModal ? 'is-active' : ''}`}
            title={t('templates.title')}
            onClick={() => setShowTemplateGalleryModal(!showTemplateGalleryModal)}
            data-testid="btn-open-templates"
          >
            <LayoutGrid size={13} />
            <span>{t('templates.buttonLabel')}</span>
          </button>

          <button
            type="button"
            className={`vec-btn vec-btn-icon vec-btn-sm ${showSnapshotsModal ? 'is-active' : ''}`}
            title={t('snapshots.title')}
            onClick={() => setShowSnapshotsModal(!showSnapshotsModal)}
            data-testid="btn-open-snapshots"
          >
            <Camera size={13} />
          </button>

          <div className="vec-divider-v" />

          <div className="vec-menu-wrap" ref={zoomMenuRef}>
            <button
              type="button"
              className="vec-btn vec-btn-soft vec-btn-sm tabular-nums"
              onClick={() => setZoomMenuOpen((v) => !v)}
              data-testid="btn-zoom-menu"
            >
              <span>{zoomPct}%</span>
              <ChevronDown size={11} />
            </button>
            {zoomMenuOpen && (
              <div className="vec-dropdown vec-dropdown-right">
                <button
                  type="button"
                  className="vec-dropdown-item"
                  onClick={() => {
                    zoomByFactor(1.25);
                    setZoomMenuOpen(false);
                  }}
                >
                  <span>{t('actions.zoomIn')}</span>
                  <span className="vec-kbd">{keyBindings['view.zoomIn']}</span>
                </button>
                <button
                  type="button"
                  className="vec-dropdown-item"
                  onClick={() => {
                    zoomByFactor(0.8);
                    setZoomMenuOpen(false);
                  }}
                >
                  <span>{t('actions.zoomOut')}</span>
                  <span className="vec-kbd">{keyBindings['view.zoomOut']}</span>
                </button>
                <div
                  style={{
                    height: 1,
                    background: 'var(--border-hairline)',
                    margin: '4px 0',
                  }}
                />
                <button
                  type="button"
                  className="vec-dropdown-item"
                  onClick={() => {
                    zoomToFit();
                    setZoomMenuOpen(false);
                  }}
                >
                  <span>{t('actions.zoomFit')}</span>
                  <span className="vec-kbd">{keyBindings['view.zoomFit']}</span>
                </button>
                <button
                  type="button"
                  className="vec-dropdown-item"
                  onClick={() => {
                    zoomToSelection();
                    setZoomMenuOpen(false);
                  }}
                >
                  <span>{t('actions.zoomSelection')}</span>
                  <span className="vec-kbd">{keyBindings['view.zoomSelection']}</span>
                </button>
                <button
                  type="button"
                  className="vec-dropdown-item"
                  onClick={() => {
                    zoomTo100();
                    setZoomMenuOpen(false);
                  }}
                >
                  <span>{t('actions.zoom100')}</span>
                  <span className="vec-kbd">{keyBindings['view.zoom100']}</span>
                </button>
                <button
                  type="button"
                  className="vec-dropdown-item"
                  onClick={() => {
                    zoomByFactor(0.5 / activeTab.camera.zoom);
                    setZoomMenuOpen(false);
                  }}
                >
                  <span>{t('actions.zoom50')}</span>
                </button>
                <button
                  type="button"
                  className="vec-dropdown-item"
                  onClick={() => {
                    zoomByFactor(2 / activeTab.camera.zoom);
                    setZoomMenuOpen(false);
                  }}
                >
                  <span>{t('actions.zoom200')}</span>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            className="vec-btn vec-btn-icon vec-btn-sm"
            title={t('actions.toggleTheme')}
            onClick={() => toggleTheme()}
            data-testid="btn-toggle-theme"
          >
            {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
          </button>

          <button
            type="button"
            className="vec-btn vec-btn-sm"
            title={t('actions.switchLanguage')}
            onClick={() => setLocale(locale === 'zh-CN' ? 'en-US' : 'zh-CN')}
            data-testid="btn-toggle-locale"
          >
            <Languages size={13} />
            <span>{locale === 'zh-CN' ? 'EN' : '中'}</span>
          </button>

          <button
            type="button"
            className="vec-btn vec-btn-icon vec-btn-sm"
            title={`${t('actions.shortcuts')} (${keyBindings['view.shortcuts']})`}
            onClick={() => setShortcutsModalOpen(true)}
            data-testid="btn-shortcuts-modal"
          >
            <Keyboard size={14} />
          </button>

          <button
            type="button"
            className="vec-btn vec-btn-soft vec-btn-sm"
            title={`${t('actions.commandPalette')} (${keyBindings['view.palette']})`}
            onClick={() => setCommandPaletteOpen(true)}
            data-testid="btn-command-palette"
          >
            <Command size={12} />
            <span className="vec-kbd">Ctrl+K</span>
          </button>
        </div>
      </header>
    </>
  );
};
