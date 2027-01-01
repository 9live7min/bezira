import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Maximize2,
  Network,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  ColorRGBA,
  NodeGraphNode,
  VisualNodeGraph,
  VisualNodeGraphEdge,
  VisualNodeGraphNode,
} from '@vector/core-doc';
import {
  areSocketTypesCompatible,
  evaluateVisualNodeGraph,
  exportNodeGraphJson,
  getNodeCatalogList,
  getNodeSpec,
  importNodeGraphJson,
  NODE_GRAPH_TEMPLATES,
  validateNodeGraph,
  type EvaluateNodeGraphStats,
  type NodeSocketType,
} from '@vector/node-graph';
import { NumericExprInput } from '../../components/NumericExprInput.js';
import { useEditorStore } from '../../store/editor-store.js';
import { LiveColorInput } from '../../components/LiveColorInput.js';

const SOCKET_COLORS: Record<NodeSocketType, string> = {
  NUMBER: '#38bdf8',
  VEC2: '#818cf8',
  COLOR: '#f472b6',
  PATH: '#34d399',
  SHAPE_LIST: '#10b981',
  FIELD: '#a78bfa',
  IMAGE: '#fbbf24',
  STYLE: '#fb7185',
  NUMBER_CURVE: '#22d3ee',
  BOOLEAN: '#f97316',
};

const NG_CATEGORY_KEYS: Record<string, string> = {
  INPUTS: 'nodeGraph.catInputs',
  MATH_LOGIC: 'nodeGraph.catMath',
  GEOMETRY: 'nodeGraph.catGeometry',
  STYLE_OUTPUT: 'nodeGraph.catStyle',
  ORGANIZATION: 'nodeGraph.catOrg',
};

const NODE_WIDTH = 184;
const HEAD_HEIGHT = 25;
const PORT_ROW_HEIGHT = 22;

function colorObjToHex(c: unknown): string {
  if (typeof c === 'string' && /^#[0-9a-f]{6}/i.test(c)) return c.slice(0, 7);
  if (c && typeof c === 'object') {
    const o = c as Partial<ColorRGBA>;
    const h = (n: number) =>
      Math.max(0, Math.min(255, Math.round((n ?? 0) * 255)))
        .toString(16)
        .padStart(2, '0');
    return `#${h(o.r ?? 0)}${h(o.g ?? 0)}${h(o.b ?? 0)}`;
  }
  return '#3b82f6';
}

function hexToColorObj(hex: string): ColorRGBA {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2) || '3b', 16) / 255;
  const g = parseInt(clean.slice(2, 4) || '82', 16) / 255;
  const b = parseInt(clean.slice(4, 6) || 'f6', 16) / 255;
  return { r, g, b, a: 1 };
}

function getPortAnchor(
  node: VisualNodeGraphNode,
  port: string,
  kind: 'in' | 'out'
): { x: number; y: number } {
  const spec = getNodeSpec(node.op);
  const list = kind === 'in' ? spec?.inputs ?? [] : spec?.outputs ?? [];
  const idx = Math.max(
    0,
    list.findIndex((p) => p.port === port)
  );
  const y = node.position.y + HEAD_HEIGHT + 6 + idx * PORT_ROW_HEIGHT + 9;
  const x = kind === 'in' ? node.position.x + 5 : node.position.x + NODE_WIDTH - 5;
  return { x, y };
}

export const NodeGraphEditor: React.FC = () => {
  const { t } = useTranslation();
  const showNodeGraphDock = useEditorStore((s) => s.showNodeGraphDock);
  const setShowNodeGraphDock = useEditorStore((s) => s.setShowNodeGraphDock);
  const setShowExplorationModal = useEditorStore((s) => s.setShowExplorationModal);
  const locale = useEditorStore((s) => s.locale);
  const docRevision = useEditorStore((s) => s.docRevision);
  const getActiveTab = useEditorStore((s) => s.getActiveTab);
  const createNodeGraphLayer = useEditorStore((s) => s.createNodeGraphLayer);
  const updateNodeGraph = useEditorStore((s) => s.updateNodeGraph);
  const convertProceduralOrGraphToLayers = useEditorStore(
    (s) => s.convertProceduralOrGraphToLayers
  );

  const [pan, setPan] = useState({ x: 24, y: 24 });
  const [zoom, setZoom] = useState(0.92);
  const [panning, setPanning] = useState(false);
  const [selectedGraphNodeId, setSelectedGraphNodeId] = useState<string | null>(
    null
  );
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [dragPreview, setDragPreview] = useState<{
    nodeId: string;
    x: number;
    y: number;
  } | null>(null);
  const [wiringFrom, setWiringFrom] = useState<{
    nodeId: string;
    port: string;
    type: NodeSocketType;
    x: number;
    y: number;
  } | null>(null);
  const [pointerGraphPos, setPointerGraphPos] = useState({ x: 0, y: 0 });
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [nodeSearch, setNodeSearch] = useState('');
  const [keepInstance, setKeepInstance] = useState(false);
  const [evalStats, setEvalStats] = useState<EvaluateNodeGraphStats | null>(null);
  const [selectedTemplateId, setSelectedTemplateId] = useState(
    NODE_GRAPH_TEMPLATES[0]!.id
  );
  const canvasWrapRef = useRef<HTMLDivElement>(null);
  const addMenuRef = useRef<HTMLDivElement>(null);
  const importRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!addMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (addMenuRef.current && !addMenuRef.current.contains(e.target as Node)) {
        setAddMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAddMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [addMenuOpen]);

  void docRevision;
  const tab = getActiveTab();
  const doc = tab.store.getState();
  const activeLayer =
    tab.selection.length === 1 ? doc.nodes[tab.selection[0]!] : undefined;
  const graphLayer: NodeGraphNode | null =
    activeLayer?.type === 'NODE_GRAPH' ? (activeLayer as NodeGraphNode) : null;

  const langKey = locale === 'zh-CN' ? 'zh-CN' : 'en-US';
  const catalogList = useMemo(() => getNodeCatalogList(), []);
  const filteredCatalog = useMemo(() => {
    const q = nodeSearch.trim().toLowerCase();
    if (!q) return catalogList;
    return catalogList.filter(
      (c) =>
        c.op.toLowerCase().includes(q) ||
        c.labels['zh-CN'].toLowerCase().includes(q) ||
        c.labels['en-US'].toLowerCase().includes(q)
    );
  }, [catalogList, nodeSearch]);

  const validation = useMemo(() => {
    if (!graphLayer) return null;
    return validateNodeGraph(graphLayer.graph, { requireSceneOutput: true });
  }, [graphLayer]);

  useEffect(() => {
    if (!showNodeGraphDock || !graphLayer || !validation?.ok) {
      setEvalStats(null);
      return;
    }
    let cancelled = false;
    void evaluateVisualNodeGraph(graphLayer.graph, {
      exposedParams: graphLayer.exposedParams ?? {},
      seed: graphLayer.seed,
      doc,
      nodeId: graphLayer.id,
      width: graphLayer.size.width,
      height: graphLayer.size.height,
    })
      .then((res) => {
        if (!cancelled) setEvalStats(res.stats);
      })
      .catch(() => {
        if (!cancelled) setEvalStats(null);
      });
    return () => {
      cancelled = true;
    };
  }, [showNodeGraphDock, graphLayer, validation?.ok, doc]);

  if (!showNodeGraphDock) return null;

  const commitGraph = (
    nextGraph: VisualNodeGraph,
    nextExposed?: Record<string, unknown>,
    nextSeed?: number
  ) => {
    if (!graphLayer) return;
    updateNodeGraph(
      graphLayer.id,
      nextGraph,
      nextExposed ?? graphLayer.exposedParams,
      nextSeed ?? graphLayer.seed
    );
  };

  const clientToGraph = (clientX: number, clientY: number) => {
    const rect = canvasWrapRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: (clientX - rect.left - pan.x) / zoom,
      y: (clientY - rect.top - pan.y) / zoom,
    };
  };

  const startPan = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget && !(e.target as HTMLElement).dataset.ngBg) {
      return;
    }
    e.preventDefault();
    setSelectedGraphNodeId(null);
    setSelectedEdgeId(null);
    setWiringFrom(null);
    setPanning(true);
    const startX = e.clientX;
    const startY = e.clientY;
    const origPan = { ...pan };
    const onMove = (ev: PointerEvent) => {
      setPan({
        x: origPan.x + (ev.clientX - startX),
        y: origPan.y + (ev.clientY - startY),
      });
    };
    const onUp = () => {
      setPanning(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const startDragNode = (
    e: React.PointerEvent<HTMLDivElement>,
    gNode: VisualNodeGraphNode
  ) => {
    if (!graphLayer) return;
    e.stopPropagation();
    setSelectedGraphNodeId(gNode.id);
    setSelectedEdgeId(null);
    const startX = e.clientX;
    const startY = e.clientY;
    const origPos = { ...gNode.position };
    let latestPos = { ...origPos };
    let moved = false;

    const onMove = (ev: PointerEvent) => {
      const nx = Math.round(origPos.x + (ev.clientX - startX) / zoom);
      const ny = Math.round(origPos.y + (ev.clientY - startY) / zoom);
      if (nx !== origPos.x || ny !== origPos.y) moved = true;
      latestPos = { x: nx, y: ny };
      setDragPreview({ nodeId: gNode.id, x: nx, y: ny });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setDragPreview(null);
      if (moved) {
        const nextNodes = graphLayer.graph.nodes.map((n) =>
          n.id === gNode.id ? { ...n, position: latestPos } : n
        );
        updateNodeGraph(
          graphLayer.id,
          { ...graphLayer.graph, nodes: nextNodes },
          graphLayer.exposedParams,
          graphLayer.seed
        );
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleAddCatalogNode = (op: string) => {
    const spec = getNodeSpec(op);
    if (!spec) return;
    const newId = `ng_${op.toLowerCase()}_${Date.now().toString(36).slice(-4)}`;
    const newNode: VisualNodeGraphNode = {
      id: newId,
      op,
      position: {
        x: Math.round((220 - pan.x) / zoom),
        y: Math.round((90 - pan.y) / zoom),
      },
      inputs: { ...spec.defaultInputs },
      ...(op === 'Number' ? { exposed: true } : {}),
    };
    if (!graphLayer) {
      createNodeGraphLayer({
        nodes: [
          newNode,
          {
            id: 'n_out',
            op: 'SceneOutput',
            position: { x: newNode.position.x + 260, y: newNode.position.y },
            inputs: { name: 'NodeGraph Output' },
          },
        ],
        edges: [],
      });
    } else {
      commitGraph({
        ...graphLayer.graph,
        nodes: [...graphLayer.graph.nodes, newNode],
      });
      setSelectedGraphNodeId(newId);
    }
    setAddMenuOpen(false);
  };

  const handleConnectInput = (
    toNodeId: string,
    toPort: string,
    toType: NodeSocketType
  ) => {
    if (!graphLayer || !wiringFrom) return;
    if (wiringFrom.nodeId === toNodeId) {
      setWiringFrom(null);
      return;
    }
    if (!areSocketTypesCompatible(wiringFrom.type, toType)) {
      setWiringFrom(null);
      return;
    }
    // Remove any existing edge to the same input socket
    const filteredEdges = graphLayer.graph.edges.filter(
      (ed) => !(ed.toNode === toNodeId && ed.toPort === toPort)
    );
    const newEdge: VisualNodeGraphEdge = {
      id: `edge_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      fromNode: wiringFrom.nodeId,
      fromPort: wiringFrom.port,
      toNode: toNodeId,
      toPort,
    };
    commitGraph({
      ...graphLayer.graph,
      edges: [...filteredEdges, newEdge],
    });
    setWiringFrom(null);
  };

  const deleteSelectedNode = () => {
    if (!graphLayer || !selectedGraphNodeId) return;
    commitGraph({
      ...graphLayer.graph,
      nodes: graphLayer.graph.nodes.filter((n) => n.id !== selectedGraphNodeId),
      edges: graphLayer.graph.edges.filter(
        (ed) =>
          ed.fromNode !== selectedGraphNodeId &&
          ed.toNode !== selectedGraphNodeId
      ),
    });
    setSelectedGraphNodeId(null);
  };

  const deleteSelectedEdge = () => {
    if (!graphLayer || !selectedEdgeId) return;
    commitGraph({
      ...graphLayer.graph,
      edges: graphLayer.graph.edges.filter((ed) => ed.id !== selectedEdgeId),
    });
    setSelectedEdgeId(null);
  };

  const fitGraphView = () => {
    if (!graphLayer || graphLayer.graph.nodes.length === 0) {
      setPan({ x: 24, y: 24 });
      setZoom(0.92);
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of graphLayer.graph.nodes) {
      const spec = getNodeSpec(n.op);
      const rows = Math.max(
        spec?.inputs?.length ?? 1,
        spec?.outputs?.length ?? 1,
        1
      );
      const h = HEAD_HEIGHT + 16 + rows * PORT_ROW_HEIGHT;
      minX = Math.min(minX, n.position.x);
      minY = Math.min(minY, n.position.y);
      maxX = Math.max(maxX, n.position.x + NODE_WIDTH);
      maxY = Math.max(maxY, n.position.y + h);
    }
    const rect = canvasWrapRef.current?.getBoundingClientRect();
    const viewW = Math.max(200, (rect?.width ?? 760) - 48);
    const viewH = Math.max(120, (rect?.height ?? 240) - 40);
    const graphW = Math.max(1, maxX - minX);
    const graphH = Math.max(1, maxY - minY);
    const nextZoom = Math.max(
      0.35,
      Math.min(1.15, Math.min(viewW / graphW, viewH / graphH))
    );
    const centeredX = (viewW - graphW * nextZoom) * 0.5 + 24 - minX * nextZoom;
    const centeredY = (viewH - graphH * nextZoom) * 0.5 + 20 - minY * nextZoom;
    setZoom(nextZoom);
    setPan({ x: Math.round(centeredX), y: Math.round(centeredY) });
  };

  const handleExportGraph = () => {
    if (!graphLayer) return;
    try {
      const json = exportNodeGraphJson(graphLayer.graph);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${graphLayer.name || 'node-graph'}.graph.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      // Ignore serialization error
    }
  };

  const handleImportGraph = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const parsed = importNodeGraphJson(await file.text());
      if (graphLayer) {
        commitGraph(parsed);
      } else {
        createNodeGraphLayer(parsed);
      }
    } catch {
      useEditorStore.setState({ lastError: t('nodeGraph.invalidJson') });
    }
  };

  const selectedGraphNode =
    graphLayer?.graph.nodes.find((n) => n.id === selectedGraphNodeId) ?? null;

  const errorNodeIds = new Set(
    validation?.errors.map((err) => err.nodeId).filter(Boolean) ?? []
  );

  return (
    <section className="vec-ng-dock" data-testid="node-graph-dock">
      {/* Toolbar */}
      <div className="vec-ng-toolbar">
        <div className="vec-topbar-group">
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              fontWeight: 600,
              fontSize: 11,
            }}
          >
            <Network size={13} />
            {t('nodeGraph.title')}
          </span>

          <div className="vec-divider-v" />

          <select
            className="vec-select"
            style={{ width: 170 }}
            value={selectedTemplateId}
            onChange={(e) => setSelectedTemplateId(e.target.value)}
            aria-label={t('nodeGraph.templates')}
          >
            {NODE_GRAPH_TEMPLATES.map((tpl) => (
              <option key={tpl.id} value={tpl.id}>
                {tpl.labels[langKey]}
              </option>
            ))}
          </select>

          <button
            type="button"
            className="vec-btn vec-btn-outline vec-btn-sm"
            onClick={() => createNodeGraphLayer(selectedTemplateId)}
            data-testid="btn-ng-new-template"
          >
            <Plus size={12} />
            <span>{t('nodeGraph.loadTemplate')}</span>
          </button>

          {graphLayer && (
            <div className="vec-menu-wrap" ref={addMenuRef}>
              <button
                type="button"
                className={`vec-btn vec-btn-outline vec-btn-sm ${addMenuOpen ? 'is-active' : ''}`}
                onClick={() => setAddMenuOpen((v) => !v)}
                data-testid="btn-ng-add-node"
              >
                <Plus size={12} />
                <span>{t('nodeGraph.addNode')}</span>
              </button>
              {addMenuOpen && (
                <div
                  className="vec-dropdown"
                  style={{ width: 250, maxHeight: 280, overflowY: 'auto' }}
                >
                  <div className="vec-search-wrap" style={{ marginBottom: 4 }}>
                    <Search size={11} color="var(--text-muted)" />
                    <input
                      className="vec-search-input"
                      placeholder={t('nodeGraph.searchNodes')}
                      value={nodeSearch}
                      onChange={(e) => setNodeSearch(e.target.value)}
                      autoFocus
                    />
                  </div>
                  {filteredCatalog.map((c) => (
                    <button
                      key={c.op}
                      type="button"
                      className="vec-dropdown-item"
                      onClick={() => handleAddCatalogNode(c.op)}
                    >
                      <span>{c.labels[langKey]}</span>
                      <span className="vec-kbd">
                        {NG_CATEGORY_KEYS[c.category]
                          ? t(NG_CATEGORY_KEYS[c.category]!)
                          : c.category}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {selectedEdgeId && (
            <button
              type="button"
              className="vec-btn vec-btn-outline vec-btn-sm"
              onClick={deleteSelectedEdge}
            >
              <Trash2 size={11} />
              <span>{t('nodeGraph.deleteEdge')}</span>
            </button>
          )}

          {selectedGraphNode && (
            <button
              type="button"
              className="vec-btn vec-btn-outline vec-btn-sm"
              onClick={deleteSelectedNode}
            >
              <Trash2 size={11} />
              <span>{t('nodeGraph.deleteNode')}</span>
            </button>
          )}
        </div>

        <div className="vec-topbar-group">
          {validation && (
            <span
              className="vec-pill"
              style={{
                borderColor: validation.ok
                  ? 'var(--status-ok)'
                  : 'var(--status-err, #ef4444)',
                color: validation.ok
                  ? 'var(--status-ok)'
                  : 'var(--status-err, #ef4444)',
              }}
              title={validation.errors.map((e) => e.message).join('\n')}
              data-testid="ng-validation-badge"
            >
              {validation.ok ? (
                <CheckCircle2 size={11} />
              ) : (
                <AlertTriangle size={11} />
              )}
              <span>
                {validation.ok
                  ? t('nodeGraph.validateOk', {
                      count: graphLayer?.graph.nodes.length ?? 0,
                    })
                  : t('nodeGraph.validateError', {
                      count: validation.errors.length,
                    })}
              </span>
            </span>
          )}

          {evalStats && (
            <span
              className="tabular-nums"
              style={{ fontSize: 10, color: 'var(--text-muted)' }}
            >
              {t('nodeGraph.evaluatedStats', {
                eval: evalStats.evaluatedNodes,
                hits: evalStats.cacheHits,
                ms: evalStats.durationMs,
              })}
            </span>
          )}

          <button
            type="button"
            className="vec-btn vec-btn-icon vec-btn-sm"
            title={t('nodeGraph.fitView')}
            onClick={fitGraphView}
          >
            <Maximize2 size={12} />
          </button>
          <button
            type="button"
            className="vec-btn vec-btn-icon vec-btn-sm"
            title={t('nodeGraph.exportJson')}
            disabled={!graphLayer}
            onClick={handleExportGraph}
          >
            <Download size={12} />
          </button>
          <button
            type="button"
            className="vec-btn vec-btn-icon vec-btn-sm"
            title={t('nodeGraph.importJson')}
            onClick={() => importRef.current?.click()}
          >
            <Upload size={12} />
          </button>
          <input
            ref={importRef}
            type="file"
            accept=".json,application/json"
            style={{ display: 'none' }}
            onChange={(e) => void handleImportGraph(e)}
          />
          <button
            type="button"
            className="vec-btn vec-btn-icon vec-btn-sm"
            onClick={() => setShowNodeGraphDock(false)}
            aria-label={t('actions.close')}
            title={t('actions.close')}
          >
            <X size={13} />
          </button>
        </div>
      </div>

      {/* Body: 2D Graph Canvas + Right Inspector */}
      <div className="vec-ng-body">
        {!graphLayer ? (
          <div
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 10,
              color: 'var(--text-muted)',
              fontSize: 12,
            }}
          >
            <span>{t('nodeGraph.noGraphSelected')}</span>
            <button
              type="button"
              className="vec-btn vec-btn-primary"
              onClick={() => createNodeGraphLayer(selectedTemplateId)}
            >
              <Plus size={13} />
              <span>{t('nodeGraph.createNew')}</span>
            </button>
          </div>
        ) : (
          <>
            <div
              ref={canvasWrapRef}
              className={`vec-ng-canvas-wrap ${panning ? 'is-panning' : ''}`}
              data-ng-bg="1"
              onPointerDown={startPan}
              onPointerMove={(e) => {
                if (wiringFrom) {
                  setPointerGraphPos(clientToGraph(e.clientX, e.clientY));
                }
              }}
              onWheel={(e) => {
                e.preventDefault();
                const factor = e.deltaY < 0 ? 1.08 : 0.92;
                setZoom((z) => Math.max(0.35, Math.min(2, z * factor)));
              }}
            >
              <div
                className="vec-ng-stage"
                data-ng-bg="1"
                style={{
                  transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                }}
              >
                {/* SVG Edges */}
                <svg
                  width="4000"
                  height="3000"
                  style={{
                    position: 'absolute',
                    left: 0,
                    top: 0,
                    overflow: 'visible',
                    pointerEvents: 'none',
                  }}
                >
                  {graphLayer.graph.edges.map((ed) => {
                    const rawFrom = graphLayer.graph.nodes.find(
                      (n) => n.id === ed.fromNode
                    );
                    const rawTo = graphLayer.graph.nodes.find(
                      (n) => n.id === ed.toNode
                    );
                    if (!rawFrom || !rawTo) return null;
                    const fromNode =
                      dragPreview && dragPreview.nodeId === rawFrom.id
                        ? { ...rawFrom, position: { x: dragPreview.x, y: dragPreview.y } }
                        : rawFrom;
                    const toNode =
                      dragPreview && dragPreview.nodeId === rawTo.id
                        ? { ...rawTo, position: { x: dragPreview.x, y: dragPreview.y } }
                        : rawTo;
                    const p1 = getPortAnchor(fromNode, ed.fromPort, 'out');
                    const p2 = getPortAnchor(toNode, ed.toPort, 'in');
                    const dx = Math.max(36, Math.abs(p2.x - p1.x) * 0.5);
                    const d = `M ${p1.x} ${p1.y} C ${p1.x + dx} ${p1.y}, ${p2.x - dx} ${p2.y}, ${p2.x} ${p2.y}`;
                    const fromSpec = getNodeSpec(fromNode.op);
                    const fromSocket = fromSpec?.outputs.find(
                      (o) => o.port === ed.fromPort
                    );
                    const strokeColor =
                      selectedEdgeId === ed.id
                        ? 'var(--accent)'
                        : fromSocket
                          ? SOCKET_COLORS[fromSocket.type]
                          : '#94a3b8';
                    return (
                      <path
                        key={ed.id}
                        d={d}
                        fill="none"
                        stroke={strokeColor}
                        strokeWidth={selectedEdgeId === ed.id ? 3 : 2}
                        style={{ pointerEvents: 'stroke', cursor: 'pointer' }}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setSelectedEdgeId(ed.id);
                        }}
                      />
                    );
                  })}

                  {wiringFrom && (
                    <path
                      d={`M ${wiringFrom.x} ${wiringFrom.y} C ${wiringFrom.x + 48} ${wiringFrom.y}, ${pointerGraphPos.x - 48} ${pointerGraphPos.y}, ${pointerGraphPos.x} ${pointerGraphPos.y}`}
                      fill="none"
                      stroke={SOCKET_COLORS[wiringFrom.type]}
                      strokeDasharray="4 3"
                      strokeWidth={2}
                    />
                  )}
                </svg>

                {/* Graph Nodes */}
                {graphLayer.graph.nodes.map((gNode) => {
                  const spec = getNodeSpec(gNode.op);
                  const isSel = selectedGraphNodeId === gNode.id;
                  const hasErr = errorNodeIds.has(gNode.id);
                  const nodePos =
                    dragPreview && dragPreview.nodeId === gNode.id
                      ? { x: dragPreview.x, y: dragPreview.y }
                      : gNode.position;
                  return (
                    <div
                      key={gNode.id}
                      className={`vec-ng-node ${isSel ? 'is-selected' : ''} ${hasErr ? 'has-error' : ''}`}
                      style={{
                        left: nodePos.x,
                        top: nodePos.y,
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedGraphNodeId(gNode.id);
                      }}
                      data-testid={`ng-node-${gNode.id}`}
                    >
                      <div
                        className="vec-ng-node-head"
                        onPointerDown={(e) => startDragNode(e, gNode)}
                      >
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {spec?.labels[langKey] ?? gNode.op}
                        </span>
                        {gNode.exposed && (
                          <span
                            className="vec-badge"
                            title={t('nodeGraph.exposedBadgeTitle')}
                          >
                            {t('nodeGraph.exposedBadge')}
                          </span>
                        )}
                      </div>

                      <div className="vec-ng-ports">
                        <div className="vec-ng-port-col">
                          {(spec?.inputs ?? []).map((inp) => (
                            <div key={inp.port} className="vec-ng-port-row">
                              <button
                                type="button"
                                className="vec-ng-socket"
                                style={{ background: SOCKET_COLORS[inp.type] }}
                                title={`${inp.label[langKey]} (${inp.type})`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleConnectInput(gNode.id, inp.port, inp.type);
                                }}
                              />
                              <span>{inp.label[langKey]}</span>
                            </div>
                          ))}
                        </div>

                        <div className="vec-ng-port-col">
                          {(spec?.outputs ?? []).map((out) => (
                            <div key={out.port} className="vec-ng-port-row is-out">
                              <span>{out.label[langKey]}</span>
                              <button
                                type="button"
                                className="vec-ng-socket"
                                style={{ background: SOCKET_COLORS[out.type] }}
                                title={`${out.label[langKey]} (${out.type})`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const anchor = getPortAnchor(
                                    gNode,
                                    out.port,
                                    'out'
                                  );
                                  setWiringFrom({
                                    nodeId: gNode.id,
                                    port: out.port,
                                    type: out.type,
                                    x: anchor.x,
                                    y: anchor.y,
                                  });
                                  setPointerGraphPos(anchor);
                                }}
                              />
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Right Graph Inspector */}
            <aside className="vec-ng-inspector">
              <div>
                <div className="vec-section-title">
                  <span>{t('nodeGraph.exposedParams')}</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {Object.entries(graphLayer.exposedParams ?? {}).map(([k, v]) => {
                    if (typeof v === 'number') {
                      return (
                        <NumericExprInput
                          key={k}
                          label={k}
                          value={v}
                          onCommit={(nextVal) =>
                            commitGraph(graphLayer.graph, {
                              ...graphLayer.exposedParams,
                              [k]: nextVal,
                            })
                          }
                        />
                      );
                    }
                    return null;
                  })}
                  <NumericExprInput
                    label={t('procedural.seed')}
                    precision={0}
                    value={graphLayer.seed}
                    onCommit={(seed) =>
                      commitGraph(
                        graphLayer.graph,
                        graphLayer.exposedParams,
                        Math.round(seed)
                      )
                    }
                  />
                </div>
              </div>

              {selectedGraphNode && (() => {
                const selSpec = getNodeSpec(selectedGraphNode.op);
                const inputLabelOf = (key: string) =>
                  selSpec?.inputs.find((inp) => inp.port === key)?.label[langKey] ?? key;
                return (
                <div
                  style={{
                    borderTop: '1px solid var(--border-hairline)',
                    paddingTop: 8,
                  }}
                >
                  <div className="vec-section-title">
                    <span>
                      {t('nodeGraph.selectedNode')}:{' '}
                      {selSpec?.labels[langKey] ?? selectedGraphNode.op}
                    </span>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {Object.entries(selectedGraphNode.inputs ?? {}).map(
                      ([key, val]) => {
                        const fieldLabel = inputLabelOf(key);
                        if (typeof val === 'number') {
                          return (
                            <NumericExprInput
                              key={key}
                              label={fieldLabel}
                              value={val}
                              onCommit={(nextVal) => {
                                const nextNodes = graphLayer.graph.nodes.map((n) =>
                                  n.id === selectedGraphNode.id
                                    ? {
                                        ...n,
                                        inputs: { ...n.inputs, [key]: nextVal },
                                      }
                                    : n
                                );
                                commitGraph({
                                  ...graphLayer.graph,
                                  nodes: nextNodes,
                                });
                              }}
                            />
                          );
                        }
                        if (typeof val === 'boolean') {
                          return (
                            <label
                              key={key}
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                fontSize: 11,
                              }}
                            >
                              <span>{fieldLabel}</span>
                              <input
                                type="checkbox"
                                checked={val}
                                onChange={(e) => {
                                  const nextNodes = graphLayer.graph.nodes.map(
                                    (n) =>
                                      n.id === selectedGraphNode.id
                                        ? {
                                            ...n,
                                            inputs: {
                                              ...n.inputs,
                                              [key]: e.target.checked,
                                            },
                                          }
                                        : n
                                  );
                                  commitGraph({
                                    ...graphLayer.graph,
                                    nodes: nextNodes,
                                  });
                                }}
                              />
                            </label>
                          );
                        }
                        if (
                          val &&
                          typeof val === 'object' &&
                          'r' in (val as Record<string, unknown>)
                        ) {
                          return (
                            <div
                              key={key}
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                fontSize: 11,
                              }}
                            >
                              <span>{fieldLabel}</span>
                              <LiveColorInput
                                ariaLabel={fieldLabel}
                                value={colorObjToHex(val)}
                                onCommit={(nextHex) => {
                                  const nextNodes = graphLayer.graph.nodes.map(
                                    (n) =>
                                      n.id === selectedGraphNode.id
                                        ? {
                                            ...n,
                                            inputs: {
                                              ...n.inputs,
                                              [key]: hexToColorObj(nextHex),
                                            },
                                          }
                                        : n
                                  );
                                  commitGraph({
                                    ...graphLayer.graph,
                                    nodes: nextNodes,
                                  });
                                }}
                              />
                            </div>
                          );
                        }
                        if (typeof val === 'string') {
                          return (
                            <div key={key} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                              <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                                {fieldLabel}
                              </span>
                              <input
                                className="vec-input"
                                value={val}
                                onChange={(e) => {
                                  const nextNodes = graphLayer.graph.nodes.map(
                                    (n) =>
                                      n.id === selectedGraphNode.id
                                        ? {
                                            ...n,
                                            inputs: {
                                              ...n.inputs,
                                              [key]: e.target.value,
                                            },
                                          }
                                        : n
                                  );
                                  commitGraph({
                                    ...graphLayer.graph,
                                    nodes: nextNodes,
                                  });
                                }}
                              />
                            </div>
                          );
                        }
                        return null;
                      }
                    )}
                  </div>
                </div>
                );
              })()}

              <div
                style={{
                  marginTop: 'auto',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  paddingTop: 8,
                  borderTop: '1px solid var(--border-hairline)',
                }}
              >
                <button
                  type="button"
                  className="vec-btn vec-btn-outline"
                  onClick={() => setShowExplorationModal(true)}
                >
                  <Sparkles size={12} />
                  <span>{t('procedural.openExploration')}</span>
                </button>
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 5,
                    fontSize: 10,
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={keepInstance}
                    onChange={(e) => setKeepInstance(e.target.checked)}
                  />
                  <span>{t('nodeGraph.keepInstance')}</span>
                </label>
                <button
                  type="button"
                  className="vec-btn vec-btn-primary"
                  onClick={() =>
                    void convertProceduralOrGraphToLayers(
                      graphLayer.id,
                      keepInstance
                    )
                  }
                  data-testid="btn-ng-convert"
                >
                  <span>{t('nodeGraph.convertToLayers')}</span>
                </button>
              </div>
            </aside>
          </>
        )}
      </div>
    </section>
  );
};
