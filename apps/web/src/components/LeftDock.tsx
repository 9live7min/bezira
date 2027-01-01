import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Component as ComponentIcon,
  Copy,
  Eye,
  EyeOff,
  Folder,
  Frame,
  Group,
  Image as ImageIcon,
  Layers,
  Link2,
  Lock,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  PenTool,
  Pin,
  Plus,
  Search,
  Square,
  Trash2,
  Type,
  Ungroup,
  Unlock,
  Wand2,
  X,
} from 'lucide-react';
import { type DocOp, type NodeId, type SceneNode } from '@vector/core-doc';
import { DesignSystemPanel } from '../panels/design-system/DesignSystemPanel.js';
import { useEditorStore } from '../store/editor-store.js';
import {
  canReparentNode,
  computeReparentedLocalTransform,
} from '../store/reparent-helpers.js';
import { ContextMenu, type ContextMenuState } from './ContextMenu.js';

type LayerTypeFilter = 'ALL' | 'FRAMES' | 'SHAPES' | 'TEXT';
type DropZone = 'before' | 'inside' | 'after';

interface DropHoverState {
  targetId: NodeId;
  zone: DropZone;
  valid: boolean;
  newParentId: NodeId | null;
  insertIndex: number;
  popToRoot: boolean;
  depth: number;
}

const CONTAINER_NODE_TYPES = new Set<SceneNode['type']>([
  'FRAME',
  'SECTION',
  'GROUP',
  'COMPONENT',
  'COMPONENT_SET',
]);

interface FlattenedLayerRow {
  node: SceneNode;
  depth: number;
  hasChildren: boolean;
}

function getNodeIcon(node: SceneNode): React.ReactNode {
  switch (node.type) {
    case 'FRAME':
      return (
        <Frame
          size={12}
          color={node.isArtboard ? 'var(--accent)' : undefined}
        />
      );
    case 'SECTION':
      return <Frame size={12} />;
    case 'ARTBOARD_REF':
      return <Link2 size={12} color="var(--accent)" />;
    case 'GROUP':
    case 'BOOLEAN_OP':
      return <Folder size={12} />;
    case 'COMPONENT':
    case 'COMPONENT_SET':
    case 'INSTANCE':
      return <ComponentIcon size={12} color="var(--accent)" />;
    case 'TEXT':
      return <Type size={12} />;
    case 'VECTOR_PATH':
      return <PenTool size={12} />;
    case 'IMAGE':
      return <ImageIcon size={12} />;
    case 'PROCEDURAL':
      return <Wand2 size={12} color="var(--accent)" />;
    case 'NODE_GRAPH':
      return <Network size={12} color="var(--accent)" />;
    default:
      return <Square size={12} />;
  }
}

function matchesFilter(
  node: SceneNode,
  query: string,
  typeFilter: LayerTypeFilter
): boolean {
  const q = query.trim().toLowerCase();
  if (q && !node.name.toLowerCase().includes(q)) {
    return false;
  }
  switch (typeFilter) {
    case 'FRAMES':
      return (
        node.type === 'FRAME' ||
        node.type === 'SECTION' ||
        node.type === 'GROUP' ||
        node.type === 'COMPONENT' ||
        node.type === 'INSTANCE' ||
        node.type === 'ARTBOARD_REF'
      );
    case 'SHAPES':
      return (
        node.type === 'SHAPE' ||
        node.type === 'VECTOR_PATH' ||
        node.type === 'BOOLEAN_OP'
      );
    case 'TEXT':
      return node.type === 'TEXT';
    case 'ALL':
    default:
      return true;
  }
}

export const LeftDock: React.FC = () => {
  const { t } = useTranslation();
  const [width, setWidth] = useState(256);
  const [collapsed, setCollapsed] = useState(false);
  const [activeTab, setActiveTab] = useState<'layers' | 'assets'>('layers');
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<LayerTypeFilter>('ALL');
  const [collapsedIds, setCollapsedIds] = useState<Set<NodeId>>(new Set());
  const [editingPageId, setEditingPageId] = useState<NodeId | null>(null);
  const [editingNodeId, setEditingNodeId] = useState<NodeId | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [dragNodeId, setDragNodeId] = useState<NodeId | null>(null);
  const [dropHover, setDropHover] = useState<DropHoverState | null>(null);
  const [resizing, setResizing] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const autoExpandTimerRef = useRef<number | null>(null);
  const autoExpandTargetRef = useRef<NodeId | null>(null);

  const docRevision = useEditorStore((s) => s.docRevision);
  const getActiveTab = useEditorStore((s) => s.getActiveTab);
  const setActivePage = useEditorStore((s) => s.setActivePage);
  const addPage = useEditorStore((s) => s.addPage);
  const renamePage = useEditorStore((s) => s.renamePage);
  const setSelection = useEditorStore((s) => s.setSelection);
  const toggleSelectNode = useEditorStore((s) => s.toggleSelectNode);
  const toggleNodeVisibility = useEditorStore((s) => s.toggleNodeVisibility);
  const toggleNodeLock = useEditorStore((s) => s.toggleNodeLock);
  const renameNode = useEditorStore((s) => s.renameNode);
  const reorderNode = useEditorStore((s) => s.reorderNode);
  const groupSelection = useEditorStore((s) => s.groupSelection);
  const ungroupSelection = useEditorStore((s) => s.ungroupSelection);
  const duplicateSelection = useEditorStore((s) => s.duplicateSelection);
  const deleteSelection = useEditorStore((s) => s.deleteSelection);
  const dispatchTx = useEditorStore((s) => s.dispatchTx);
  const zoomToNode = useEditorStore((s) => s.zoomToNode);
  const setShowAiSidebar = useEditorStore((s) => s.setShowAiSidebar);
  const setAiSidebarTab = useEditorStore((s) => s.setAiSidebarTab);

  const clearAutoExpandTimer = () => {
    if (autoExpandTimerRef.current !== null) {
      window.clearTimeout(autoExpandTimerRef.current);
      autoExpandTimerRef.current = null;
    }
    autoExpandTargetRef.current = null;
  };

  useEffect(() => {
    return () => clearAutoExpandTimer();
  }, []);

  void docRevision;
  const tab = getActiveTab();
  const doc = tab.store.getState();
  const activePage = doc.nodes[tab.activePageId];
  const openPinCountByNode = useMemo(() => {
    const map = new Map<NodeId, number>();
    const pins = Array.isArray(doc.metadata.aiAnnotations)
      ? doc.metadata.aiAnnotations
      : [];
    for (const p of pins) {
      if (p.status === 'open') {
        map.set(p.nodeId, (map.get(p.nodeId) ?? 0) + 1);
      }
    }
    return map;
  }, [doc.metadata.aiAnnotations]);
  const selectionSet = new Set(tab.selection);
  const selectedNodes = tab.selection
    .map((id) => doc.nodes[id])
    .filter((n): n is SceneNode => Boolean(n));
  const isFiltering = searchQuery.trim().length > 0 || typeFilter !== 'ALL';

  const rows = useMemo<FlattenedLayerRow[]>(() => {
    if (!activePage) return [];
    const list: FlattenedLayerRow[] = [];

    const hasMatchingDescendant = (node: SceneNode): boolean => {
      if (matchesFilter(node, searchQuery, typeFilter)) return true;
      for (const cid of node.childIds) {
        const child = doc.nodes[cid];
        if (child && hasMatchingDescendant(child)) return true;
      }
      return false;
    };

    const visit = (nodeId: NodeId, depth: number) => {
      const node = doc.nodes[nodeId];
      if (!node) return;
      if (isFiltering && !hasMatchingDescendant(node)) return;

      const hasChildren = node.childIds.length > 0;
      if (!isFiltering || matchesFilter(node, searchQuery, typeFilter)) {
        list.push({ node, depth, hasChildren });
      }

      if (hasChildren && (isFiltering || !collapsedIds.has(nodeId))) {
        for (let i = node.childIds.length - 1; i >= 0; i -= 1) {
          visit(node.childIds[i]!, depth + 1);
        }
      }
    };

    for (let i = activePage.childIds.length - 1; i >= 0; i -= 1) {
      visit(activePage.childIds[i]!, 0);
    }
    return list;
  }, [activePage, doc.nodes, searchQuery, typeFilter, collapsedIds, isFiltering]);

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    setResizing(true);
    const startX = e.clientX;
    const startW = width;

    const onMove = (ev: PointerEvent) => {
      const next = Math.max(200, Math.min(440, startW + (ev.clientX - startX)));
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

  if (collapsed) {
    return (
      <aside className="vec-dock vec-dock-left vec-dock-collapsed">
        <button
          type="button"
          className="vec-btn vec-btn-icon"
          title={t('actions.expandPanel')}
          onClick={() => setCollapsed(false)}
          data-testid="btn-expand-left-dock"
        >
          <PanelLeftOpen size={14} />
        </button>
      </aside>
    );
  }

  const singleSelectedId = tab.selection.length === 1 ? tab.selection[0] : null;
  const singleSelectedNode = singleSelectedId ? doc.nodes[singleSelectedId] : null;

  return (
    <>
      <aside
        className="vec-dock vec-dock-left"
        style={{ width }}
        data-testid="left-dock"
      >
        {/* Pages Section */}
        <div className="vec-panel-header">
          <span>{t('leftDock.pages')}</span>
          <div className="vec-topbar-group">
            <button
              type="button"
              className="vec-btn vec-btn-icon vec-btn-sm"
              title={t('actions.addPage')}
              onClick={() => addPage()}
              data-testid="btn-add-page"
            >
              <Plus size={12} />
            </button>
            <button
              type="button"
              className="vec-btn vec-btn-icon vec-btn-sm"
              title={t('actions.collapsePanel')}
              onClick={() => setCollapsed(true)}
              data-testid="btn-collapse-left-dock"
            >
              <PanelLeftClose size={13} />
            </button>
          </div>
        </div>

        <div
          className="vec-scroll"
          style={{
            maxHeight: 104,
            padding: '6px 8px',
            borderBottom: '1px solid var(--border-hairline)',
            flexShrink: 0,
          }}
        >
          {doc.pageIds.map((pid) => {
            const page = doc.nodes[pid];
            if (!page || page.type !== 'PAGE') return null;
            const isActive = pid === tab.activePageId;
            return (
              <div
                key={pid}
                className={`vec-tree-row ${isActive ? 'is-selected' : ''}`}
                style={{ paddingLeft: 8 }}
                onClick={() => setActivePage(pid)}
                onDoubleClick={() => {
                  setEditingPageId(pid);
                  setEditDraft(page.name);
                }}
              >
                <Layers size={11} />
                {editingPageId === pid ? (
                  <input
                    className="vec-input"
                    autoFocus
                    value={editDraft}
                    onChange={(e) => setEditDraft(e.target.value)}
                    onBlur={() => {
                      renamePage(pid, editDraft);
                      setEditingPageId(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        renamePage(pid, editDraft);
                        setEditingPageId(null);
                      } else if (e.key === 'Escape') {
                        setEditingPageId(null);
                      }
                    }}
                  />
                ) : (
                  <span className="vec-tree-name">{page.name}</span>
                )}
              </div>
            );
          })}
        </div>

        {/* Layers / Assets Tab Switcher */}
        <div className="vec-tab-bar-2">
          <button
            type="button"
            className={activeTab === 'layers' ? 'is-active' : ''}
            onClick={() => setActiveTab('layers')}
            data-testid="tab-left-layers"
          >
            {t('leftDock.layersTab')}
          </button>
          <button
            type="button"
            className={activeTab === 'assets' ? 'is-active' : ''}
            onClick={() => setActiveTab('assets')}
            data-testid="tab-left-assets"
          >
            {t('leftDock.assetsTab')}
          </button>
        </div>

        {activeTab === 'assets' ? (
          <DesignSystemPanel mode="assets" selectedNodes={selectedNodes} />
        ) : (
          <>
            {/* Layers Action Toolbar */}
            <div className="vec-panel-header">
              <span>{t('leftDock.layers')}</span>
              <div className="vec-topbar-group">
                <button
                  type="button"
                  className="vec-btn vec-btn-icon vec-btn-sm"
                  disabled={!singleSelectedId}
                  title={t('actions.bringForward')}
                  onClick={() =>
                    singleSelectedId && reorderNode(singleSelectedId, 'up')
                  }
                >
                  <ArrowUp size={12} />
                </button>
                <button
                  type="button"
                  className="vec-btn vec-btn-icon vec-btn-sm"
                  disabled={!singleSelectedId}
                  title={t('actions.sendBackward')}
                  onClick={() =>
                    singleSelectedId && reorderNode(singleSelectedId, 'down')
                  }
                >
                  <ArrowDown size={12} />
                </button>
                <button
                  type="button"
                  className="vec-btn vec-btn-icon vec-btn-sm"
                  disabled={tab.selection.length === 0}
                  title={`${t('actions.group')} (Ctrl+G)`}
                  onClick={() => groupSelection()}
                >
                  <Group size={12} />
                </button>
                <button
                  type="button"
                  className="vec-btn vec-btn-icon vec-btn-sm"
                  disabled={!singleSelectedNode || singleSelectedNode.type !== 'GROUP'}
                  title={`${t('actions.ungroup')} (Ctrl+Shift+G)`}
                  onClick={() => ungroupSelection()}
                >
                  <Ungroup size={12} />
                </button>
                <button
                  type="button"
                  className="vec-btn vec-btn-icon vec-btn-sm"
                  disabled={tab.selection.length === 0}
                  title={`${t('actions.duplicate')} (Ctrl+D)`}
                  onClick={() => duplicateSelection()}
                >
                  <Copy size={12} />
                </button>
                <button
                  type="button"
                  className="vec-btn vec-btn-icon vec-btn-sm"
                  disabled={tab.selection.length === 0}
                  title={`${t('actions.delete')} (Del)`}
                  onClick={() => deleteSelection()}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>

            {/* Search & Type Filter */}
            <div
              style={{
                padding: '8px',
                borderBottom: '1px solid var(--border-hairline)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                flexShrink: 0,
              }}
            >
              <div className="vec-input-box">
                <Search size={12} color="var(--text-muted)" />
                <input
                  className="vec-input"
                  placeholder={t('leftDock.searchLayers')}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  data-testid="input-layer-search"
                />
                {searchQuery && (
                  <button
                    type="button"
                    className="vec-btn vec-btn-icon"
                    style={{ width: 16, height: 16 }}
                    title={t('actions.clearSearch')}
                    aria-label={t('actions.clearSearch')}
                    onClick={() => setSearchQuery('')}
                  >
                    <X size={10} />
                  </button>
                )}
              </div>
              <div className="vec-segmented">
                {(
                  [
                    ['ALL', t('leftDock.filterAll')],
                    ['FRAMES', t('leftDock.filterFrames')],
                    ['SHAPES', t('leftDock.filterShapes')],
                    ['TEXT', t('leftDock.filterText')],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={typeFilter === key ? 'is-active' : ''}
                    onClick={() => setTypeFilter(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* Hierarchical Layer Tree */}
            <div
              className="vec-scroll"
              style={{ flex: '1 1 auto', padding: '6px 8px' }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                  setDropHover(null);
                  clearAutoExpandTimer();
                }
              }}
            >
              {rows.length === 0 ? (
                <div
                  style={{
                    padding: '16px 8px',
                    textAlign: 'center',
                    color: 'var(--text-muted)',
                    fontSize: 11,
                  }}
                >
                  {activePage && activePage.childIds.length > 0
                    ? t('leftDock.noMatches')
                    : t('leftDock.emptyLayers')}
                </div>
              ) : (
                rows.map(({ node, depth, hasChildren }, rowIdx) => {
                  const isSelected = selectionSet.has(node.id);
                  const isCollapsed = collapsedIds.has(node.id);
                  const isArtboardRow =
                    depth === 0 && node.type === 'FRAME' && node.isArtboard;
                  const hasArtboardDivider = isArtboardRow && rowIdx > 0;
                  const isRowHovered = dropHover?.targetId === node.id;
                  const isDropInside =
                    isRowHovered &&
                    dropHover?.zone === 'inside' &&
                    dropHover.valid;
                  const isDropInvalid =
                    isRowHovered && !dropHover?.valid;

                  const evaluateDropHover = (
                    e: React.DragEvent<HTMLDivElement>
                  ): DropHoverState | null => {
                    if (!dragNodeId) return null;
                    const dragged = doc.nodes[dragNodeId];
                    if (!dragged) return null;

                    const rect = e.currentTarget.getBoundingClientRect();
                    const relY =
                      (e.clientY - rect.top) / Math.max(1, rect.height);
                    const isContainer = CONTAINER_NODE_TYPES.has(node.type);

                    let zone: DropZone;
                    if (isContainer) {
                      zone =
                        relY < 0.25
                          ? 'before'
                          : relY > 0.75
                            ? 'after'
                            : 'inside';
                    } else {
                      zone = relY < 0.5 ? 'before' : 'after';
                    }

                    let newParentId: NodeId | null = null;
                    let insertIndex = 0;
                    let popToRoot = false;
                    let guideDepth = depth;

                    if (zone === 'inside') {
                      newParentId = node.id;
                      insertIndex =
                        dragged.parentId === node.id
                          ? Math.max(0, node.childIds.length - 1)
                          : node.childIds.length;
                    } else {
                      const targetParentId = node.parentId;
                      const targetParent = targetParentId
                        ? doc.nodes[targetParentId]
                        : undefined;
                      const idxInParent = targetParent
                        ? targetParent.childIds.indexOf(node.id)
                        : -1;

                      // Bottom 25% of bottom-most nested child with cursor pulled left pops out to top-level
                      const cursorOffsetX = e.clientX - rect.left;
                      if (
                        zone === 'after' &&
                        depth > 0 &&
                        idxInParent === 0 &&
                        activePage &&
                        cursorOffsetX < 16 + depth * 12
                      ) {
                        let topAncestorId: NodeId = node.id;
                        let curr: SceneNode | undefined = node;
                        while (
                          curr &&
                          curr.parentId &&
                          curr.parentId !== tab.activePageId
                        ) {
                          topAncestorId = curr.parentId;
                          curr = doc.nodes[curr.parentId];
                        }
                        const ancIdx =
                          activePage.childIds.indexOf(topAncestorId);
                        if (ancIdx >= 0) {
                          popToRoot = true;
                          guideDepth = 0;
                          newParentId = tab.activePageId;
                          const dragPageIdx =
                            dragged.parentId === tab.activePageId
                              ? activePage.childIds.indexOf(dragNodeId)
                              : -1;
                          insertIndex =
                            dragPageIdx >= 0 && dragPageIdx < ancIdx
                              ? Math.max(0, ancIdx - 1)
                              : ancIdx;
                        }
                      }

                      if (!popToRoot && targetParentId && targetParent && idxInParent >= 0) {
                        newParentId = targetParentId;
                        if (dragged.parentId === targetParentId) {
                          const dragIdx =
                            targetParent.childIds.indexOf(dragNodeId);
                          if (zone === 'before') {
                            insertIndex =
                              dragIdx >= 0 && dragIdx < idxInParent
                                ? idxInParent
                                : idxInParent + 1;
                          } else {
                            insertIndex =
                              dragIdx >= 0 && dragIdx < idxInParent
                                ? Math.max(0, idxInParent - 1)
                                : idxInParent;
                          }
                        } else {
                          insertIndex =
                            zone === 'before' ? idxInParent + 1 : idxInParent;
                        }
                      }
                    }

                    let valid = Boolean(newParentId);
                    if (dragNodeId === node.id && zone !== 'inside') {
                      valid = false;
                    } else if (newParentId) {
                      if (dragged.parentId === newParentId) {
                        valid = dragNodeId !== node.id;
                      } else {
                        valid = canReparentNode(doc, dragNodeId, newParentId);
                      }
                    }

                    return {
                      targetId: node.id,
                      zone,
                      valid,
                      newParentId,
                      insertIndex,
                      popToRoot,
                      depth: guideDepth,
                    };
                  };

                  return (
                    <div
                      key={node.id}
                      draggable={editingNodeId !== node.id}
                      className={`vec-tree-row ${isSelected ? 'is-selected' : ''} ${!node.visible ? 'is-hidden' : ''} ${isArtboardRow ? 'is-artboard' : ''} ${hasArtboardDivider ? 'has-artboard-divider' : ''} ${isDropInside ? 'is-drop-inside' : ''} ${isDropInvalid && dropHover?.zone === 'inside' ? 'is-drop-invalid' : ''}`}
                      style={{ paddingLeft: 6 + depth * 12 }}
                      data-testid={`layer-row-${node.id}`}
                      onClick={(e) => {
                        if (e.shiftKey || e.metaKey || e.ctrlKey) {
                          toggleSelectNode(node.id);
                        } else {
                          setSelection([node.id]);
                        }
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        if (!selectionSet.has(node.id)) {
                          setSelection([node.id]);
                        }
                        setContextMenu({ x: e.clientX, y: e.clientY });
                      }}
                      onDoubleClick={() => {
                        setEditingNodeId(node.id);
                        setEditDraft(node.name);
                      }}
                      onDragStart={(e) => {
                        setDragNodeId(node.id);
                        if (e.dataTransfer) {
                          e.dataTransfer.effectAllowed = 'move';
                          e.dataTransfer.setData('text/plain', node.id);
                        }
                      }}
                      onDragEnd={() => {
                        setDragNodeId(null);
                        setDropHover(null);
                        clearAutoExpandTimer();
                      }}
                      onDragOver={(e) => {
                        if (!dragNodeId) return;
                        e.preventDefault();
                        const nextHover = evaluateDropHover(e);
                        setDropHover(nextHover);
                        if (e.dataTransfer) {
                          e.dataTransfer.dropEffect =
                            nextHover && nextHover.valid ? 'move' : 'none';
                        }

                        if (
                          nextHover &&
                          nextHover.valid &&
                          nextHover.zone === 'inside' &&
                          hasChildren &&
                          collapsedIds.has(node.id)
                        ) {
                          if (autoExpandTargetRef.current !== node.id) {
                            clearAutoExpandTimer();
                            autoExpandTargetRef.current = node.id;
                            autoExpandTimerRef.current = window.setTimeout(() => {
                              setCollapsedIds((prev) => {
                                if (!prev.has(node.id)) return prev;
                                const next = new Set(prev);
                                next.delete(node.id);
                                return next;
                              });
                              autoExpandTimerRef.current = null;
                              autoExpandTargetRef.current = null;
                            }, 500);
                          }
                        } else {
                          clearAutoExpandTimer();
                        }
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        clearAutoExpandTimer();
                        const evaluated = evaluateDropHover(e) ?? dropHover;
                        const activeDragId = dragNodeId;
                        setDragNodeId(null);
                        setDropHover(null);

                        if (
                          !activeDragId ||
                          !evaluated ||
                          !evaluated.valid ||
                          !evaluated.newParentId
                        ) {
                          return;
                        }
                        const dragged = doc.nodes[activeDragId];
                        if (!dragged) return;

                        const ops: DocOp[] = [];
                        const reparented =
                          dragged.parentId !== evaluated.newParentId;
                        if (reparented) {
                          const localTransform = computeReparentedLocalTransform(
                            doc,
                            activeDragId,
                            evaluated.newParentId
                          );
                          ops.push({
                            op: 'update_node',
                            nodeId: activeDragId,
                            patch: { transform: localTransform },
                          });
                        }
                        ops.push({
                          op: 'move_node',
                          nodeId: activeDragId,
                          newParentId: evaluated.newParentId,
                          index: evaluated.insertIndex,
                        });
                        dispatchTx(
                          ops,
                          reparented ? 'Reparent Layer' : 'Reorder Layer'
                        );
                      }}
                    >
                      {depth > 0 && (
                        <div className="vec-tree-guides" aria-hidden="true">
                          {Array.from({ length: depth }, (_, lvl) => (
                            <span
                              key={lvl}
                              className="vec-tree-guide-line"
                              style={{ left: 12 + lvl * 12 }}
                            />
                          ))}
                        </div>
                      )}

                      {isRowHovered &&
                        dropHover &&
                        (dropHover.zone === 'before' ||
                          dropHover.zone === 'after') && (
                          <div
                            className={`vec-tree-drop-line ${dropHover.zone === 'before' ? 'is-before' : 'is-after'} ${!dropHover.valid ? 'is-invalid' : ''}`}
                            style={{ left: 6 + dropHover.depth * 12 }}
                          >
                            <span className="vec-tree-drop-dot" />
                          </div>
                        )}

                      {hasChildren ? (
                        <button
                          type="button"
                          className="vec-btn vec-btn-icon"
                          style={{ width: 14, height: 14 }}
                          title={t('leftDock.toggleExpand')}
                          aria-label={t('leftDock.toggleExpand')}
                          onClick={(e) => {
                            e.stopPropagation();
                            setCollapsedIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(node.id)) next.delete(node.id);
                              else next.add(node.id);
                              return next;
                            });
                          }}
                        >
                          {isCollapsed ? (
                            <ChevronRight size={10} />
                          ) : (
                            <ChevronDown size={10} />
                          )}
                        </button>
                      ) : (
                        <span style={{ width: 14, flexShrink: 0 }} />
                      )}

                      <span
                        className="vec-tree-icon"
                        style={{
                          color: isArtboardRow
                            ? 'var(--accent)'
                            : 'var(--text-secondary)',
                          display: 'inline-flex',
                        }}
                        title={
                          isArtboardRow ? t('leftDock.focusArtboard') : undefined
                        }
                        onDoubleClick={(e) => {
                          if (isArtboardRow) {
                            e.stopPropagation();
                            zoomToNode(node.id);
                          }
                        }}
                      >
                        {getNodeIcon(node)}
                      </span>

                      {editingNodeId === node.id ? (
                        <input
                          className="vec-input"
                          autoFocus
                          value={editDraft}
                          onChange={(e) => setEditDraft(e.target.value)}
                          onBlur={() => {
                            renameNode(node.id, editDraft);
                            setEditingNodeId(null);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              renameNode(node.id, editDraft);
                              setEditingNodeId(null);
                            } else if (e.key === 'Escape') {
                              setEditingNodeId(null);
                            }
                          }}
                        />
                      ) : (
                        <span className="vec-tree-name">{node.name}</span>
                      )}

                      {isArtboardRow && (
                        <span
                          className="vec-tree-dim-badge"
                          title={t('leftDock.focusArtboard')}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            zoomToNode(node.id);
                          }}
                        >
                          {Math.round(node.size.width)}×
                          {Math.round(node.size.height)}
                        </span>
                      )}

                      {isCollapsed && hasChildren && (
                        <span
                          className="vec-tree-count-badge"
                          title={t('leftDock.toggleExpand')}
                        >
                          {node.childIds.length}
                        </span>
                      )}

                      {node.isMask && (
                        <span className="vec-badge" title={t('inspector.isMask')}>
                          {t('leftDock.maskBadge')}
                        </span>
                      )}

                      {(openPinCountByNode.get(node.id) ?? 0) > 0 && (
                        <button
                          type="button"
                          className="vec-badge vec-layer-pin-badge"
                          title={t('aiSidebar.tabs.pins')}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelection([node.id]);
                            setShowAiSidebar(true);
                            setAiSidebarTab('pins');
                          }}
                        >
                          <Pin size={9} />
                          <span>{openPinCountByNode.get(node.id)}</span>
                        </button>
                      )}

                      <button
                        type="button"
                        className={`vec-btn vec-btn-icon vec-tree-action ${node.locked ? 'is-pinned' : ''}`}
                        style={{ width: 18, height: 18 }}
                        title={t('leftDock.toggleLock')}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleNodeLock(node.id);
                        }}
                      >
                        {node.locked ? (
                          <Lock size={10} />
                        ) : (
                          <Unlock size={10} />
                        )}
                      </button>

                      <button
                        type="button"
                        className={`vec-btn vec-btn-icon vec-tree-action ${!node.visible ? 'is-pinned' : ''}`}
                        style={{ width: 18, height: 18 }}
                        title={t('leftDock.toggleVisibility')}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleNodeVisibility(node.id);
                        }}
                      >
                        {node.visible ? <Eye size={11} /> : <EyeOff size={11} />}
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            {dragNodeId && dropHover && (
              <div
                className={`vec-tree-drop-hint ${!dropHover.valid ? 'is-invalid' : ''}`}
                data-testid="layers-drop-hint"
              >
                {(() => {
                  if (!dropHover.valid) return t('leftDock.dropHintInvalid');
                  if (dropHover.popToRoot) return t('leftDock.dropHintRoot');
                  const targetNode = doc.nodes[dropHover.targetId];
                  const targetName = targetNode?.name ?? '';
                  if (dropHover.zone === 'inside') {
                    return t('leftDock.dropHintInside', { name: targetName });
                  }
                  if (dropHover.zone === 'before') {
                    return t('leftDock.dropHintBefore', { name: targetName });
                  }
                  return t('leftDock.dropHintAfter', { name: targetName });
                })()}
              </div>
            )}
          </>
        )}
      </aside>
      <div
        className={`vec-resizer ${resizing ? 'is-dragging' : ''}`}
        onPointerDown={startResize}
      />
      <ContextMenu
        position={contextMenu}
        onClose={() => setContextMenu(null)}
      />
    </>
  );
};
