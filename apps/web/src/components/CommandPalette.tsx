import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Search } from 'lucide-react';
import { useKeymapStore, type ShortcutActionId } from '../keymap/KeymapStore.js';
import {
  ARTBOARD_PRESETS,
  useEditorStore,
  type EditorTool,
} from '../store/editor-store.js';

interface PaletteAction {
  id: string;
  category: string;
  label: string;
  shortcut?: string;
  keywords: string;
  run: () => void;
}

export const CommandPalette: React.FC = () => {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const open = useEditorStore((s) => s.commandPaletteOpen);
  const locale = useEditorStore((s) => s.locale);
  const keyBindings = useKeymapStore((s) => s.bindings);
  const setOpen = useEditorStore((s) => s.setCommandPaletteOpen);
  const setShortcutsModalOpen = useEditorStore((s) => s.setShortcutsModalOpen);
  const showProceduralPanel = useEditorStore((s) => s.showProceduralPanel);
  const setShowProceduralPanel = useEditorStore((s) => s.setShowProceduralPanel);
  const showNodeGraphDock = useEditorStore((s) => s.showNodeGraphDock);
  const setShowNodeGraphDock = useEditorStore((s) => s.setShowNodeGraphDock);
  const setShowExplorationModal = useEditorStore((s) => s.setShowExplorationModal);
  const createNodeGraphLayer = useEditorStore((s) => s.createNodeGraphLayer);
  const setTool = useEditorStore((s) => s.setTool);
  const newDocument = useEditorStore((s) => s.newDocument);
  const openProjectDialog = useEditorStore((s) => s.openProjectDialog);
  const saveProjectDialog = useEditorStore((s) => s.saveProjectDialog);
  const importImageDialog = useEditorStore((s) => s.importImageDialog);
  const importSvgDialog = useEditorStore((s) => s.importSvgDialog);
  const setShowExportModal = useEditorStore((s) => s.setShowExportModal);
  const importPdfDialog = useEditorStore((s) => s.importPdfDialog);
  const importFigmaBridgeDialog = useEditorStore(
    (s) => s.importFigmaBridgeDialog
  );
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
  const setShowMcpManagerModal = useEditorStore((s) => s.setShowMcpManagerModal);
  const setShowPluginManagerModal = useEditorStore(
    (s) => s.setShowPluginManagerModal
  );
  const setShowAiReviewDrawer = useEditorStore((s) => s.setShowAiReviewDrawer);
  const setShowTemplateGalleryModal = useEditorStore(
    (s) => s.setShowTemplateGalleryModal
  );
  const setShowSnapshotsModal = useEditorStore((s) => s.setShowSnapshotsModal);
  const toggleSoftProof = useEditorStore((s) => s.toggleSoftProof);
  const zoomToFit = useEditorStore((s) => s.zoomToFit);
  const zoomTo100 = useEditorStore((s) => s.zoomTo100);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const copySelectionToClipboard = useEditorStore(
    (s) => s.copySelectionToClipboard
  );
  const pasteFromClipboard = useEditorStore((s) => s.pasteFromClipboard);
  const groupSelection = useEditorStore((s) => s.groupSelection);
  const ungroupSelection = useEditorStore((s) => s.ungroupSelection);
  const duplicateSelection = useEditorStore((s) => s.duplicateSelection);
  const repeatLastTransform = useEditorStore((s) => s.repeatLastTransform);
  const deleteSelection = useEditorStore((s) => s.deleteSelection);
  const tidyUp = useEditorStore((s) => s.tidyUp);
  const toggleMask = useEditorStore((s) => s.toggleMask);
  const createComponent = useEditorStore((s) => s.createComponent);
  const toggleGrid = useEditorStore((s) => s.toggleGrid);
  const toggleLayoutGrids = useEditorStore((s) => s.toggleLayoutGrids);
  const toggleRulers = useEditorStore((s) => s.toggleRulers);
  const toggleSnapObjects = useEditorStore((s) => s.toggleSnapObjects);
  const toggleTheme = useEditorStore((s) => s.toggleTheme);
  const setLocale = useEditorStore((s) => s.setLocale);
  const insertArtboardPreset = useEditorStore((s) => s.insertArtboardPreset);

  const actions = useMemo<PaletteAction[]>(() => {
    const tools: Array<[EditorTool, ShortcutActionId]> = [
      ['SELECT', 'tool.SELECT'],
      ['FRAME', 'tool.FRAME'],
      ['RECTANGLE', 'tool.RECTANGLE'],
      ['ELLIPSE', 'tool.ELLIPSE'],
      ['POLYGON', 'tool.POLYGON'],
      ['STAR', 'tool.STAR'],
      ['LINE', 'tool.LINE'],
      ['ARROW', 'tool.ARROW'],
      ['PEN', 'tool.PEN'],
      ['PENCIL', 'tool.PENCIL'],
      ['TEXT', 'tool.TEXT'],
      ['HAND', 'tool.HAND'],
      ['ZOOM', 'tool.ZOOM'],
    ];

    const presetLabelKey: Record<string, string> = {
      'poster-a4': 'palette.presetPosterA4',
      'mobile-390': 'palette.presetMobile',
      'desktop-1440': 'palette.presetDesktop',
      'square-1080': 'palette.presetSquare',
    };

    return [
      ...ARTBOARD_PRESETS.map((preset) => ({
        id: `preset:${preset.id}`,
        category: t('palette.categoryPreset'),
        label: t(presetLabelKey[preset.id] ?? preset.name),
        keywords: `frame artboard ${preset.name} ${preset.width} ${preset.height}`,
        run: () => insertArtboardPreset(preset.id),
      })),
      ...tools.map(([toolId, actionId]) => ({
        id: `tool:${toolId}`,
        category: t('palette.categoryTool'),
        label: t(`tools.${toolId}`),
        shortcut: keyBindings[actionId],
        keywords: `tool ${toolId.toLowerCase()}`,
        run: () => setTool(toolId),
      })),
      {
        id: 'file:new',
        category: t('palette.categoryFile'),
        label: t('menu.newDocument'),
        shortcut: 'Ctrl+N',
        keywords: 'new document create tab',
        run: () => newDocument(),
      },
      {
        id: 'file:templates',
        category: t('palette.categoryFile'),
        label: t('menu.templates'),
        keywords: 'templates gallery 20 swiss bauhaus poster ui',
        run: () => setShowTemplateGalleryModal(true),
      },
      {
        id: 'file:snapshots',
        category: t('palette.categoryFile'),
        label: t('menu.snapshots'),
        keywords: 'manual snapshots restore version history',
        run: () => setShowSnapshotsModal(true),
      },
      {
        id: 'file:open',
        category: t('palette.categoryFile'),
        label: t('menu.openProject'),
        shortcut: 'Ctrl+O',
        keywords: 'open gfxproj file',
        run: () => void openProjectDialog(),
      },
      {
        id: 'file:save',
        category: t('palette.categoryFile'),
        label: t('menu.saveProject'),
        shortcut: 'Ctrl+S',
        keywords: 'save gfxproj file',
        run: () => void saveProjectDialog(false),
      },
      {
        id: 'file:save-as',
        category: t('palette.categoryFile'),
        label: t('menu.saveProjectAs'),
        shortcut: 'Ctrl+Shift+S',
        keywords: 'save as gfxproj file 另存为',
        run: () => void saveProjectDialog(true),
      },
      {
        id: 'file:import-image',
        category: t('palette.categoryFile'),
        label: t('menu.importImage'),
        keywords: 'import image png jpeg webp photo picture 导入 图片',
        run: () => void importImageDialog(),
      },
      {
        id: 'file:import-svg',
        category: t('palette.categoryFile'),
        label: t('menu.importSvg'),
        keywords: 'import svg vector',
        run: () => void importSvgDialog(),
      },
      {
        id: 'file:export-modal',
        category: t('palette.categoryFile'),
        label: t('menu.exportModal'),
        shortcut: 'Ctrl+Shift+E',
        keywords: 'export pdf print jpeg webp png svg bleed dpi 导出 印刷',
        run: () => setShowExportModal(true),
      },
      {
        id: 'file:export-svg',
        category: t('palette.categoryFile'),
        label: t('menu.exportSvg'),
        keywords: 'export svg vector',
        run: () => void exportSvg(false),
      },
      {
        id: 'file:export-png',
        category: t('palette.categoryFile'),
        label: t('menu.exportPng'),
        keywords: 'export png image raster',
        run: () => void exportPng(false, 2),
      },
      {
        id: 'file:export-html',
        category: t('palette.categoryFile'),
        label: t('menu.exportHtml'),
        keywords: 'export html css web page',
        run: () => void exportHtml(false),
      },
      {
        id: 'file:export-css',
        category: t('palette.categoryFile'),
        label: t('menu.exportCssVars'),
        keywords: 'export css variables tokens',
        run: () => void exportCssVars(),
      },
      {
        id: 'file:export-dtcg',
        category: t('palette.categoryFile'),
        label: t('menu.exportDtcgTokens'),
        keywords: 'export dtcg w3c design tokens json',
        run: () => void exportDesignTokensFile(),
      },
      {
        id: 'file:export-figma',
        category: t('palette.categoryFile'),
        label: t('menu.exportFigmaBridge'),
        keywords: 'export figma bridge bundle json',
        run: () => void exportFigmaBridgeBundle(false),
      },
      {
        id: 'file:import-figma',
        category: t('palette.categoryFile'),
        label: t('menu.importFigmaBridge'),
        keywords: 'import figma bridge bundle json',
        run: () => void importFigmaBridgeDialog(),
      },
      {
        id: 'file:import-pdf',
        category: t('palette.categoryFile'),
        label: t('menu.importPdf'),
        keywords: 'import pdf vector prototype',
        run: () => void importPdfDialog(),
      },
      {
        id: 'p3:mcp-manager',
        category: t('palette.categoryAi'),
        label: t('p3.mcpManager'),
        keywords: 'mcp server client figma blender autoconfig codex antigravity 服务 客户端 配置',
        run: () => setShowMcpManagerModal(true),
      },
      {
        id: 'p3:plugins',
        category: t('palette.categoryAi'),
        label: t('p3.pluginManager'),
        keywords: 'plugins sandbox quickjs geometric palette batch 插件 沙箱',
        run: () => setShowPluginManagerModal(true),
      },
      {
        id: 'p3:ai-review',
        category: t('palette.categoryAi'),
        label: t('p3.aiReview'),
        keywords: 'ai review rollback undo mcp plugin transaction 审查 回滚',
        run: () => setShowAiReviewDrawer(true),
      },
      {
        id: 'edit:undo',
        category: t('palette.categoryEdit'),
        label: t('actions.undo'),
        shortcut: keyBindings['edit.undo'],
        keywords: 'undo history',
        run: () => undo(),
      },
      {
        id: 'edit:redo',
        category: t('palette.categoryEdit'),
        label: t('actions.redo'),
        shortcut: keyBindings['edit.redo'],
        keywords: 'redo history',
        run: () => redo(),
      },
      {
        id: 'edit:copy',
        category: t('palette.categoryEdit'),
        label: t('actions.copy'),
        shortcut: keyBindings['edit.copy'],
        keywords: 'copy clipboard cross doc',
        run: () => copySelectionToClipboard(),
      },
      {
        id: 'edit:paste',
        category: t('palette.categoryEdit'),
        label: t('actions.paste'),
        shortcut: keyBindings['edit.paste'],
        keywords: 'paste clipboard cross doc',
        run: () => pasteFromClipboard(),
      },
      {
        id: 'edit:repeat-transform',
        category: t('palette.categoryEdit'),
        label: t('actions.repeatTransform'),
        shortcut: keyBindings['edit.repeatTransform'],
        keywords: 'repeat last transform duplicate delta',
        run: () => repeatLastTransform(true),
      },
      {
        id: 'edit:tidy-up',
        category: t('palette.categoryEdit'),
        label: t('actions.tidyUp'),
        keywords: 'tidy up smart spacing grid align',
        run: () => tidyUp(),
      },
      {
        id: 'edit:mask',
        category: t('palette.categoryEdit'),
        label: t('actions.toggleMask'),
        shortcut: keyBindings['layer.mask'],
        keywords: 'mask alpha outline luminance',
        run: () => toggleMask('ALPHA'),
      },
      {
        id: 'edit:component',
        category: t('palette.categoryEdit'),
        label: t('actions.createComponent'),
        shortcut: keyBindings['layer.createComponent'],
        keywords: 'component design system',
        run: () => createComponent(),
      },
      {
        id: 'edit:group',
        category: t('palette.categoryEdit'),
        label: t('actions.group'),
        shortcut: keyBindings['edit.group'],
        keywords: 'group layers',
        run: () => groupSelection(),
      },
      {
        id: 'edit:ungroup',
        category: t('palette.categoryEdit'),
        label: t('actions.ungroup'),
        shortcut: keyBindings['edit.ungroup'],
        keywords: 'ungroup layers',
        run: () => ungroupSelection(),
      },
      {
        id: 'edit:duplicate',
        category: t('palette.categoryEdit'),
        label: t('actions.duplicate'),
        shortcut: keyBindings['edit.duplicate'],
        keywords: 'duplicate clone copy',
        run: () => duplicateSelection(),
      },
      {
        id: 'edit:delete',
        category: t('palette.categoryEdit'),
        label: t('actions.delete'),
        shortcut: keyBindings['edit.delete'],
        keywords: 'delete remove',
        run: () => deleteSelection(),
      },
      {
        id: 'view:fit',
        category: t('palette.categoryView'),
        label: t('actions.zoomFit'),
        shortcut: keyBindings['view.zoomFit'],
        keywords: 'zoom fit canvas',
        run: () => zoomToFit(),
      },
      {
        id: 'view:100',
        category: t('palette.categoryView'),
        label: t('actions.zoom100'),
        shortcut: keyBindings['view.zoom100'],
        keywords: 'zoom 100 reset',
        run: () => zoomTo100(),
      },
      {
        id: 'view:grid',
        category: t('palette.categoryView'),
        label: t('status.grid'),
        keywords: 'toggle pixel grid',
        run: () => toggleGrid(),
      },
      {
        id: 'view:layout-grids',
        category: t('palette.categoryView'),
        label: t('status.layoutGrids'),
        keywords: 'toggle layout grids columns rows',
        run: () => toggleLayoutGrids(),
      },
      {
        id: 'view:rulers',
        category: t('palette.categoryView'),
        label: t('status.rulers'),
        keywords: 'toggle rulers',
        run: () => toggleRulers(),
      },
      {
        id: 'view:snap',
        category: t('palette.categoryView'),
        label: t('status.snapObj'),
        keywords: 'toggle snap guides',
        run: () => toggleSnapObjects(),
      },
      {
        id: 'view:soft-proof',
        category: t('palette.categoryView'),
        label: t('status.softProof'),
        keywords: 'cmyk soft proof print gamut ink limit',
        run: () => toggleSoftProof(),
      },
      {
        id: 'view:shortcuts',
        category: t('palette.categoryView'),
        label: t('actions.shortcuts'),
        shortcut: keyBindings['view.shortcuts'],
        keywords: 'keyboard shortcuts keymap rebind',
        run: () => setShortcutsModalOpen(true),
      },
      {
        id: 'p2:procedural',
        category: t('palette.categoryGenerative'),
        label: t('p2.proceduralPanel'),
        keywords: 'procedural generator flow field voronoi spiral mesh 程序化 生成器 流场',
        run: () => setShowProceduralPanel(!showProceduralPanel),
      },
      {
        id: 'p2:node-graph',
        category: t('palette.categoryGenerative'),
        label: t('p2.nodeGraphDock'),
        keywords: 'node graph visual editor dag 节点图',
        run: () => setShowNodeGraphDock(!showNodeGraphDock),
      },
      {
        id: 'p2:new-node-graph',
        category: t('palette.categoryGenerative'),
        label: t('nodeGraph.createNew'),
        keywords: 'create node graph template 新建节点图',
        run: () => {
          createNodeGraphLayer();
          setShowNodeGraphDock(true);
        },
      },
      {
        id: 'p2:exploration',
        category: t('palette.categoryGenerative'),
        label: t('p2.explorationStudio'),
        keywords: 'explore variations batch latin hypercube mutate blend 探索 变体',
        run: () => setShowExplorationModal(true),
      },
      {
        id: 'view:theme',
        category: t('palette.categoryView'),
        label: t('actions.toggleTheme'),
        keywords: 'theme dark light',
        run: () => toggleTheme(),
      },
      {
        id: 'view:lang',
        category: t('palette.categoryView'),
        label: t('actions.switchLanguage'),
        keywords: 'language locale zh en chinese english',
        run: () => setLocale(locale === 'zh-CN' ? 'en-US' : 'zh-CN'),
      },
    ];
  }, [
    copySelectionToClipboard,
    createComponent,
    createNodeGraphLayer,
    deleteSelection,
    duplicateSelection,
    exportCssVars,
    exportDesignTokensFile,
    exportFigmaBridgeBundle,
    exportHtml,
    exportPng,
    exportSvg,
    groupSelection,
    importFigmaBridgeDialog,
    importPdfDialog,
    importSvgDialog,
    insertArtboardPreset,
    keyBindings,
    locale,
    newDocument,
    openProjectDialog,
    pasteFromClipboard,
    redo,
    repeatLastTransform,
    saveProjectDialog,
    setLocale,
    setShortcutsModalOpen,
    setShowAiReviewDrawer,
    setShowExplorationModal,
    setShowMcpManagerModal,
    setShowNodeGraphDock,
    setShowPluginManagerModal,
    setShowProceduralPanel,
    setShowSnapshotsModal,
    setShowTemplateGalleryModal,
    setTool,
    showNodeGraphDock,
    showProceduralPanel,
    t,
    tidyUp,
    toggleGrid,
    toggleLayoutGrids,
    toggleMask,
    toggleRulers,
    toggleSnapObjects,
    toggleSoftProof,
    toggleTheme,
    undo,
    ungroupSelection,
    zoomTo100,
    zoomToFit,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter(
      (a) =>
        a.label.toLowerCase().includes(q) ||
        a.category.toLowerCase().includes(q) ||
        a.keywords.toLowerCase().includes(q)
    );
  }, [actions, query]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
    }
  }, [open]);

  if (!open) return null;

  const execute = (action: PaletteAction | undefined) => {
    if (!action) return;
    setOpen(false);
    action.run();
  };

  return (
    <div
      className="vec-modal-backdrop"
      onClick={() => setOpen(false)}
      data-testid="command-palette-backdrop"
    >
      <div
        className="vec-palette"
        onClick={(e) => e.stopPropagation()}
        data-testid="command-palette"
      >
        <div className="vec-palette-header">
          <Search size={14} color="var(--text-muted)" />
          <input
            className="vec-input"
            autoFocus
            placeholder={t('palette.placeholder')}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setOpen(false);
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIndex((idx) =>
                  filtered.length === 0 ? 0 : (idx + 1) % filtered.length
                );
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIndex((idx) =>
                  filtered.length === 0
                    ? 0
                    : (idx - 1 + filtered.length) % filtered.length
                );
              } else if (e.key === 'Enter') {
                e.preventDefault();
                execute(filtered[activeIndex]);
              }
            }}
          />
        </div>

        <div className="vec-palette-list">
          {filtered.length === 0 ? (
            <div
              style={{
                padding: '16px 10px',
                color: 'var(--text-muted)',
                textAlign: 'center',
              }}
            >
              {t('palette.empty')}
            </div>
          ) : (
            filtered.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                className={`vec-palette-item ${idx === activeIndex ? 'is-active' : ''}`}
                onClick={() => execute(item)}
                onMouseEnter={() => setActiveIndex(idx)}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span
                    style={{
                      fontSize: 10,
                      color: 'var(--text-muted)',
                      minWidth: 74,
                    }}
                  >
                    {item.category}
                  </span>
                  <span>{item.label}</span>
                </span>
                {item.shortcut && (
                  <span className="vec-kbd">{item.shortcut}</span>
                )}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
