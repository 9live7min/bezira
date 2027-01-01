import {
  cloneDocument,
  createBaseNodeFields,
  createNodeId,
  type AutoLayoutConfig,
  type BaseNode,
  type ComponentNode,
  type ComponentSetNode,
  type ConstraintsSpec,
  type DesignVariable,
  type DocOp,
  type DocumentState,
  type DocumentStore,
  type FrameNode,
  type InstanceNode,
  type LayoutGrid,
  type Matrix2D,
  type NodeId,
  type SceneNode,
  type TransactionResult,
  type VariableAlias,
  type VariableCollection,
} from '@vector/core-doc';
import { getExportCompatibilityWarnings } from '@vector/effects';
import {
  exportNodesToSvgWithReport,
  exportNodesToSvgWithReportAsync,
  type DocumentLike,
  type SvgExportOptions,
} from './svg-export.js';
import { importSvgToNodes, type SvgImportOptions } from './svg-import.js';

export const FIGMA_BRIDGE_FORMAT = '@vector/figma-bridge/v1' as const;

export interface FigmaBridgeAutoLayoutMeta {
  nodeId: NodeId;
  name: string;
  autoLayout: AutoLayoutConfig;
  constraints: ConstraintsSpec;
  layoutSizingHorizontal: BaseNode['layoutSizingHorizontal'];
  layoutSizingVertical: BaseNode['layoutSizingVertical'];
  layoutAlign?: BaseNode['layoutAlign'];
  layoutPositioning?: BaseNode['layoutPositioning'];
}

export interface FigmaBridgeNodeMeta {
  id: NodeId;
  name: string;
  type: SceneNode['type'];
  parentId: NodeId | null;
  childIds: NodeId[];
  pathKey: string;
  transform: Matrix2D;
  size: { width: number; height: number };
  constraints: ConstraintsSpec;
  layoutSizingHorizontal: BaseNode['layoutSizingHorizontal'];
  layoutSizingVertical: BaseNode['layoutSizingVertical'];
  layoutAlign?: BaseNode['layoutAlign'];
  layoutPositioning?: BaseNode['layoutPositioning'];
  autoLayout?: AutoLayoutConfig;
  layoutGrids?: LayoutGrid[];
  clipContent?: boolean;
  isArtboard?: boolean;
  componentId?: NodeId;
  componentKey?: string;
  variantAxes?: Record<string, string[]>;
  variantValues?: Record<string, string>;
  overrides?: Record<string, Record<string, unknown>>;
  boundVariables?: Record<string, VariableAlias>;
  isMask?: boolean;
  maskType?: BaseNode['maskType'];
  rawText?: string;
}

export interface VectorFigmaBridgeBundle {
  format: typeof FIGMA_BRIDGE_FORMAT;
  version: string;
  exportedAt: string;
  documentTitle: string;
  svg: string;
  nodes: FigmaBridgeNodeMeta[];
  autoLayouts: Record<NodeId, FigmaBridgeAutoLayoutMeta>;
  variables: {
    collections: VariableCollection[];
    items: DesignVariable[];
  };
  compatibilityNotes: string[];
}

export interface FigmaBridgeExportOptions extends SvgExportOptions {}

export interface FigmaBridgeImportOptions extends SvgImportOptions {}

export interface FigmaBridgeImportResult {
  rootFrame: FrameNode;
  nodes: SceneNode[];
  variableCollections: VariableCollection[];
  variables: DesignVariable[];
  warnings: string[];
  compatibilityNotes: string[];
}

function getExportRootIdsForBridge(
  doc: DocumentLike,
  nodeIds?: NodeId[],
  pageId?: NodeId
): NodeId[] {
  const nodes = doc.nodes ?? {};
  if (nodeIds && nodeIds.length > 0) {
    return nodeIds.filter((id) => Boolean(nodes[id]));
  }
  const pid = pageId ?? doc.activePageId;
  const page = nodes[pid];
  if (page && page.type === 'PAGE') {
    return [...page.childIds];
  }
  return [];
}

function buildBridgeMetadata(
  doc: DocumentLike,
  rootIds: NodeId[],
  svgWarnings: string[]
): {
  nodes: FigmaBridgeNodeMeta[];
  autoLayouts: Record<NodeId, FigmaBridgeAutoLayoutMeta>;
  variables: { collections: VariableCollection[]; items: DesignVariable[] };
  compatibilityNotes: string[];
} {
  const sceneNodes = doc.nodes ?? {};
  const metaList: FigmaBridgeNodeMeta[] = [];
  const autoLayouts: Record<NodeId, FigmaBridgeAutoLayoutMeta> = {};
  const notes = new Set<string>([
    'Vector communicates with Figma via @vector/figma-bridge/v1 (SVG + structured JSON + companion Figma Plugin). Proprietary binary .fig files are not read or written directly.',
    ...svgWarnings,
  ]);

  const visited = new Set<NodeId>();

  const walk = (id: NodeId, pathKey: string): void => {
    if (visited.has(id)) return;
    visited.add(id);

    const node = sceneNodes[id];
    if (!node) return;
    if (node.type === 'DOCUMENT' || node.type === 'PAGE') {
      node.childIds.forEach((cid, idx) => walk(cid, `${pathKey}/${idx}`));
      return;
    }

    for (const w of getExportCompatibilityWarnings(node, 'FIGMA')) {
      notes.add(w);
    }

    if (node.type === 'PROCEDURAL' || node.type === 'NODE_GRAPH') {
      notes.add(
        `[${node.type}] "${node.name}" is flattened to static SVG geometry in Figma bridge export.`
      );
    } else if (node.type === 'VECTOR_PATH' && node.warpModifier) {
      notes.add(
        `[WARP] "${node.name}" WarpModifier (${node.warpModifier.kind}) is baked into static path geometry.`
      );
    }

    const meta: FigmaBridgeNodeMeta = {
      id: node.id,
      name: node.name,
      type: node.type,
      parentId: node.parentId,
      childIds: [...node.childIds],
      pathKey,
      transform: [...node.transform] as Matrix2D,
      size: { ...node.size },
      constraints: { ...node.constraints },
      layoutSizingHorizontal: node.layoutSizingHorizontal,
      layoutSizingVertical: node.layoutSizingVertical,
      ...(node.layoutAlign ? { layoutAlign: node.layoutAlign } : {}),
      ...(node.layoutPositioning ? { layoutPositioning: node.layoutPositioning } : {}),
      ...(node.boundVariables
        ? { boundVariables: cloneDocument(node.boundVariables) }
        : {}),
      ...(node.isMask !== undefined ? { isMask: node.isMask } : {}),
      ...(node.maskType ? { maskType: node.maskType } : {}),
    };

    if (
      node.type === 'FRAME' ||
      node.type === 'COMPONENT' ||
      node.type === 'COMPONENT_SET'
    ) {
      if (node.autoLayout) {
        meta.autoLayout = cloneDocument(node.autoLayout);
        autoLayouts[node.id] = {
          nodeId: node.id,
          name: node.name,
          autoLayout: cloneDocument(node.autoLayout),
          constraints: { ...node.constraints },
          layoutSizingHorizontal: node.layoutSizingHorizontal,
          layoutSizingVertical: node.layoutSizingVertical,
          ...(node.layoutAlign ? { layoutAlign: node.layoutAlign } : {}),
          ...(node.layoutPositioning
            ? { layoutPositioning: node.layoutPositioning }
            : {}),
        };
      }
      if (node.layoutGrids && node.layoutGrids.length > 0) {
        meta.layoutGrids = cloneDocument(node.layoutGrids);
      }
      if (node.clipContent !== undefined) {
        meta.clipContent = node.clipContent;
      }
      if (node.type === 'FRAME') {
        meta.isArtboard = node.isArtboard;
      }
      if (node.type === 'COMPONENT' || node.type === 'COMPONENT_SET') {
        meta.componentKey = node.componentKey;
        if (node.variantAxes) {
          meta.variantAxes = cloneDocument(node.variantAxes);
        }
      }
    } else if (node.type === 'INSTANCE') {
      meta.componentId = node.componentId;
      if (node.variantValues) {
        meta.variantValues = cloneDocument(node.variantValues);
      }
      meta.overrides = cloneDocument(node.overrides);
    } else if (node.type === 'TEXT') {
      meta.rawText = node.rawText;
    }

    metaList.push(meta);

    node.childIds.forEach((cid, idx) => {
      walk(cid, `${pathKey}/${idx}`);
    });
  };

  rootIds.forEach((rid, idx) => walk(rid, String(idx)));

  const fullDoc = doc as Partial<DocumentState>;
  const collections = Object.values(fullDoc.variableCollections ?? {}).map((c) =>
    cloneDocument(c)
  );
  const items = Object.values(fullDoc.variables ?? {}).map((v) =>
    cloneDocument(v)
  );

  return {
    nodes: metaList,
    autoLayouts,
    variables: {
      collections,
      items,
    },
    compatibilityNotes: Array.from(notes),
  };
}

export function exportToFigmaBridgeBundle(
  doc: DocumentLike,
  nodeIds?: NodeId[],
  options: FigmaBridgeExportOptions = {}
): VectorFigmaBridgeBundle {
  const { svg, warnings } = exportNodesToSvgWithReport(doc, nodeIds, options);
  const rootIds = getExportRootIdsForBridge(doc, nodeIds, options.pageId);
  const meta = buildBridgeMetadata(doc, rootIds, warnings);

  return {
    format: FIGMA_BRIDGE_FORMAT,
    version: '1.0.0',
    exportedAt: new Date().toISOString(),
    documentTitle:
      (doc as Partial<DocumentState>).metadata?.title ?? 'Untitled Vector Document',
    svg,
    nodes: meta.nodes,
    autoLayouts: meta.autoLayouts,
    variables: meta.variables,
    compatibilityNotes: meta.compatibilityNotes,
  };
}

export async function exportToFigmaBridgeBundleAsync(
  doc: DocumentLike,
  nodeIds?: NodeId[],
  options: FigmaBridgeExportOptions = {}
): Promise<VectorFigmaBridgeBundle> {
  const { svg, warnings } = await exportNodesToSvgWithReportAsync(
    doc,
    nodeIds,
    options
  );
  const rootIds = getExportRootIdsForBridge(doc, nodeIds, options.pageId);
  const meta = buildBridgeMetadata(doc, rootIds, warnings);

  return {
    format: FIGMA_BRIDGE_FORMAT,
    version: '1.0.0',
    exportedAt: new Date().toISOString(),
    documentTitle:
      (doc as Partial<DocumentState>).metadata?.title ?? 'Untitled Vector Document',
    svg,
    nodes: meta.nodes,
    autoLayouts: meta.autoLayouts,
    variables: meta.variables,
    compatibilityNotes: meta.compatibilityNotes,
  };
}

function isCompatibleBridgeNodeType(
  importedType: SceneNode['type'],
  metaType: SceneNode['type']
): boolean {
  if (importedType === metaType) return true;
  if (
    importedType === 'GROUP' &&
    (metaType === 'FRAME' ||
      metaType === 'COMPONENT' ||
      metaType === 'COMPONENT_SET' ||
      metaType === 'INSTANCE' ||
      metaType === 'SECTION')
  ) {
    return true;
  }
  if (
    importedType === 'FRAME' &&
    (metaType === 'COMPONENT' || metaType === 'COMPONENT_SET')
  ) {
    return true;
  }
  if (importedType === 'VECTOR_PATH' && metaType === 'BOOLEAN_OP') {
    return true;
  }
  return false;
}

function parseBundleInput(
  input: VectorFigmaBridgeBundle | string
): VectorFigmaBridgeBundle {
  const parsed =
    typeof input === 'string'
      ? (JSON.parse(input) as Partial<VectorFigmaBridgeBundle>)
      : input;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid Figma bridge bundle: expected an object.');
  }
  if (parsed.format !== FIGMA_BRIDGE_FORMAT) {
    throw new Error(
      `Unsupported Figma bridge format "${String(parsed.format)}"; expected "${FIGMA_BRIDGE_FORMAT}".`
    );
  }
  if (typeof parsed.svg !== 'string' || parsed.svg.trim().length === 0) {
    throw new Error('Invalid Figma bridge bundle: missing SVG payload.');
  }
  return {
    format: FIGMA_BRIDGE_FORMAT,
    version: typeof parsed.version === 'string' ? parsed.version : '1.0.0',
    exportedAt:
      typeof parsed.exportedAt === 'string'
        ? parsed.exportedAt
        : new Date().toISOString(),
    documentTitle:
      typeof parsed.documentTitle === 'string'
        ? parsed.documentTitle
        : 'Imported Figma Bundle',
    svg: parsed.svg,
    nodes: Array.isArray(parsed.nodes) ? parsed.nodes : [],
    autoLayouts:
      parsed.autoLayouts && typeof parsed.autoLayouts === 'object'
        ? parsed.autoLayouts
        : {},
    variables: {
      collections: Array.isArray(parsed.variables?.collections)
        ? parsed.variables.collections
        : [],
      items: Array.isArray(parsed.variables?.items)
        ? parsed.variables.items
        : [],
    },
    compatibilityNotes: Array.isArray(parsed.compatibilityNotes)
      ? parsed.compatibilityNotes
      : [],
  };
}

export function importFromFigmaBridgeBundle(
  input: VectorFigmaBridgeBundle | string,
  options: FigmaBridgeImportOptions = {}
): FigmaBridgeImportResult {
  const bundle = parseBundleInput(input);
  const svgResult = importSvgToNodes(bundle.svg, {
    ...options,
    name: options.name ?? bundle.documentTitle,
  });

  const nodes = svgResult.nodes;
  const warnings = [...svgResult.warnings];
  const nodeMap = new Map<NodeId, SceneNode>();
  for (const n of nodes) {
    nodeMap.set(n.id, n);
  }

  // Match imported SceneNodes to bundle.nodes metadata by name + compatible type
  const usedMetaIds = new Set<NodeId>();
  const oldToNewId = new Map<NodeId, NodeId>();
  const matchedPairs: Array<{ idx: number; meta: FigmaBridgeNodeMeta }> = [];

  const findMatchingMeta = (node: SceneNode, isRoot: boolean): FigmaBridgeNodeMeta | null => {
    if (isRoot) {
      const artboardMeta = bundle.nodes.find(
        (m) => !usedMetaIds.has(m.id) && m.type === 'FRAME' && m.isArtboard
      );
      if (artboardMeta) return artboardMeta;
    }

    const exact = bundle.nodes.find(
      (m) =>
        !usedMetaIds.has(m.id) &&
        m.name === node.name &&
        isCompatibleBridgeNodeType(node.type, m.type)
    );
    if (exact) return exact;

    const byName = bundle.nodes.find(
      (m) => !usedMetaIds.has(m.id) && m.name === node.name
    );
    if (byName && isCompatibleBridgeNodeType(node.type, byName.type)) {
      return byName;
    }

    return null;
  };

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!;
    const isRoot = node.id === svgResult.rootFrame.id;
    const meta = findMatchingMeta(node, isRoot);
    if (!meta) continue;

    usedMetaIds.add(meta.id);
    oldToNewId.set(meta.id, node.id);
    matchedPairs.push({ idx: i, meta });
  }

  // Apply metadata upgrades (Auto Layout, Constraints, Sizing, Component/Instance)
  for (const { idx, meta } of matchedPairs) {
    const current = nodes[idx]!;
    const autoLayoutMeta = bundle.autoLayouts[meta.id];
    const autoLayout = meta.autoLayout ?? autoLayoutMeta?.autoLayout;
    const constraints = meta.constraints ?? autoLayoutMeta?.constraints;

    const basePatch: Partial<BaseNode> = {
      name: meta.name,
      constraints: constraints ? { ...constraints } : current.constraints,
      layoutSizingHorizontal:
        meta.layoutSizingHorizontal ??
        autoLayoutMeta?.layoutSizingHorizontal ??
        current.layoutSizingHorizontal,
      layoutSizingVertical:
        meta.layoutSizingVertical ??
        autoLayoutMeta?.layoutSizingVertical ??
        current.layoutSizingVertical,
      ...(meta.layoutAlign ?? autoLayoutMeta?.layoutAlign
        ? { layoutAlign: meta.layoutAlign ?? autoLayoutMeta?.layoutAlign }
        : {}),
      ...(meta.layoutPositioning ?? autoLayoutMeta?.layoutPositioning
        ? {
            layoutPositioning:
              meta.layoutPositioning ?? autoLayoutMeta?.layoutPositioning,
          }
        : {}),
      ...(meta.boundVariables
        ? { boundVariables: cloneDocument(meta.boundVariables) }
        : {}),
    };

    let upgraded: SceneNode = current;

    if (
      meta.type === 'FRAME' &&
      (current.type === 'FRAME' || current.type === 'GROUP')
    ) {
      const frameNode: FrameNode = {
        ...createBaseNodeFields('FRAME', {
          id: current.id,
          name: meta.name,
          parentId: current.parentId,
          childIds: [...current.childIds],
          visible: current.visible,
          locked: current.locked,
          opacity: current.opacity,
          blendMode: current.blendMode,
          transform: [...current.transform] as Matrix2D,
          transformOrigin: { ...current.transformOrigin },
          size:
            meta.size.width > 0 || meta.size.height > 0
              ? { ...meta.size }
              : { ...current.size },
          fills: current.fills,
          strokes: current.strokes,
          effects: current.effects,
        }),
        ...basePatch,
        type: 'FRAME',
        clipContent:
          meta.clipContent ??
          (current.type === 'FRAME' ? current.clipContent : false),
        layoutGrids: meta.layoutGrids
          ? cloneDocument(meta.layoutGrids)
          : current.type === 'FRAME'
            ? current.layoutGrids
            : [],
        isArtboard:
          current.id === svgResult.rootFrame.id
            ? true
            : meta.isArtboard ?? false,
        ...(autoLayout ? { autoLayout: cloneDocument(autoLayout) } : {}),
      };
      upgraded = frameNode;
    } else if (
      (meta.type === 'COMPONENT' || meta.type === 'COMPONENT_SET') &&
      (current.type === 'FRAME' || current.type === 'GROUP')
    ) {
      const compBase = {
        ...createBaseNodeFields(meta.type, {
          id: current.id,
          name: meta.name,
          parentId: current.parentId,
          childIds: [...current.childIds],
          visible: current.visible,
          locked: current.locked,
          opacity: current.opacity,
          blendMode: current.blendMode,
          transform: [...current.transform] as Matrix2D,
          transformOrigin: { ...current.transformOrigin },
          size:
            meta.size.width > 0 || meta.size.height > 0
              ? { ...meta.size }
              : { ...current.size },
          fills: current.fills,
          strokes: current.strokes,
          effects: current.effects,
        }),
        ...basePatch,
        componentKey: meta.componentKey ?? meta.id,
        description: '',
        propertyDefs: {},
        ...(meta.variantAxes ? { variantAxes: cloneDocument(meta.variantAxes) } : {}),
        ...(meta.clipContent !== undefined ? { clipContent: meta.clipContent } : {}),
        ...(autoLayout ? { autoLayout: cloneDocument(autoLayout) } : {}),
        ...(meta.layoutGrids ? { layoutGrids: cloneDocument(meta.layoutGrids) } : {}),
      };
      upgraded = compBase as ComponentNode | ComponentSetNode;
    } else if (
      meta.type === 'INSTANCE' &&
      (current.type === 'FRAME' || current.type === 'GROUP')
    ) {
      const reboundCompId = meta.componentId
        ? oldToNewId.get(meta.componentId) ?? meta.componentId
        : '';
      const instNode: InstanceNode = {
        ...createBaseNodeFields('INSTANCE', {
          id: current.id,
          name: meta.name,
          parentId: current.parentId,
          childIds: [...current.childIds],
          visible: current.visible,
          locked: current.locked,
          opacity: current.opacity,
          blendMode: current.blendMode,
          transform: [...current.transform] as Matrix2D,
          transformOrigin: { ...current.transformOrigin },
          size:
            meta.size.width > 0 || meta.size.height > 0
              ? { ...meta.size }
              : { ...current.size },
          fills: current.fills,
          strokes: current.strokes,
          effects: current.effects,
        }),
        ...basePatch,
        type: 'INSTANCE',
        componentId: reboundCompId,
        ...(meta.variantValues
          ? { variantValues: cloneDocument(meta.variantValues) }
          : {}),
        overrides: meta.overrides ? cloneDocument(meta.overrides) : {},
      };
      upgraded = instNode;
    } else {
      Object.assign(current, basePatch);
    }

    nodes[idx] = upgraded;
    nodeMap.set(upgraded.id, upgraded);
  }

  const rootFrame = (nodeMap.get(svgResult.rootFrame.id) ??
    svgResult.rootFrame) as FrameNode;

  return {
    rootFrame,
    nodes,
    variableCollections: bundle.variables.collections.map((c) => cloneDocument(c)),
    variables: bundle.variables.items.map((v) => cloneDocument(v)),
    warnings,
    compatibilityNotes: [...bundle.compatibilityNotes],
  };
}

export function createFigmaBridgeImportOps(
  parentId: NodeId,
  result: FigmaBridgeImportResult
): DocOp[] {
  const ops: DocOp[] = [];
  for (const col of result.variableCollections) {
    ops.push({ op: 'set_variable_collection', collection: cloneDocument(col) });
  }
  for (const v of result.variables) {
    ops.push({ op: 'set_variable', variable: cloneDocument(v) });
  }
  for (const node of result.nodes) {
    const cloned = cloneDocument(node);
    cloned.childIds = [];
    const targetParent =
      node.id === result.rootFrame.id ? parentId : node.parentId ?? parentId;
    ops.push({
      op: 'create_node',
      parentId: targetParent,
      node: cloned,
    });
  }
  return ops;
}

export function insertFigmaBridgeIntoStore(
  store: DocumentStore,
  parentId: NodeId,
  bundle: VectorFigmaBridgeBundle | string,
  options?: FigmaBridgeImportOptions
): { result: FigmaBridgeImportResult; txResult: TransactionResult } {
  const result = importFromFigmaBridgeBundle(bundle, options);
  const ops = createFigmaBridgeImportOps(parentId, result);
  const txResult = store.dispatch({
    txId: `import_figma_${createNodeId()}`,
    actor: 'system',
    label: `Import Figma Bridge (${result.rootFrame.name})`,
    ops,
  });
  return { result, txResult };
}
