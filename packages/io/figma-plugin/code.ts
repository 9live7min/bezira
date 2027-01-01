// Companion Figma Plugin for @vector/figma-bridge/v1
// Build to code.js with: npx esbuild code.ts --bundle --target=es2020 --outfile=code.js

declare const __html__: string;

interface FigmaConstraintPair {
  horizontal: 'MIN' | 'CENTER' | 'MAX' | 'STRETCH' | 'SCALE';
  vertical: 'MIN' | 'CENTER' | 'MAX' | 'STRETCH' | 'SCALE';
}

interface FigmaSceneNode {
  id: string;
  name: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  opacity?: number;
  visible?: boolean;
  children?: FigmaSceneNode[];
  layoutMode?: 'NONE' | 'HORIZONTAL' | 'VERTICAL';
  layoutWrap?: 'NO_WRAP' | 'WRAP';
  primaryAxisSizingMode?: 'FIXED' | 'AUTO';
  counterAxisSizingMode?: 'FIXED' | 'AUTO';
  primaryAxisAlignItems?: 'MIN' | 'CENTER' | 'MAX' | 'SPACE_BETWEEN';
  counterAxisAlignItems?: 'MIN' | 'CENTER' | 'MAX' | 'BASELINE';
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  itemSpacing?: number;
  counterAxisSpacing?: number;
  layoutSizingHorizontal?: 'FIXED' | 'HUG' | 'FILL';
  layoutSizingVertical?: 'FIXED' | 'HUG' | 'FILL';
  layoutAlign?: 'MIN' | 'CENTER' | 'MAX' | 'STRETCH' | 'INHERIT';
  layoutPositioning?: 'AUTO' | 'ABSOLUTE';
  clipsContent?: boolean;
  constraints?: FigmaConstraintPair;
  exportAsync(settings: { format: 'SVG_STRING' }): Promise<string>;
  appendChild?(child: FigmaSceneNode): void;
  resize?(width: number, height: number): void;
}

interface FigmaVariableCollection {
  id: string;
  name: string;
  modes: Array<{ modeId: string; name: string }>;
  defaultModeId: string;
  addMode?(name: string): string;
}

interface FigmaVariable {
  id: string;
  name: string;
  variableCollectionId: string;
  resolvedType: 'COLOR' | 'FLOAT' | 'STRING' | 'BOOLEAN';
  valuesByMode: Record<string, unknown>;
  setValueForMode(modeId: string, value: unknown): void;
}

declare const figma: {
  showUI(html: string, options?: { width?: number; height?: number; title?: string }): void;
  ui: {
    postMessage(pluginMessage: unknown): void;
    onmessage: ((msg: { type: string; payload?: unknown }) => void | Promise<void>) | null;
  };
  currentPage: {
    selection: FigmaSceneNode[];
    children: FigmaSceneNode[];
    appendChild(node: FigmaSceneNode): void;
  };
  viewport: {
    scrollAndZoomIntoView(nodes: FigmaSceneNode[]): void;
  };
  createNodeFromSvg(svg: string): FigmaSceneNode;
  createFrame(): FigmaSceneNode;
  notify(message: string, options?: { error?: boolean }): void;
  variables?: {
    getLocalVariableCollectionsAsync(): Promise<FigmaVariableCollection[]>;
    getLocalVariablesAsync(): Promise<FigmaVariable[]>;
    createVariableCollection(name: string): FigmaVariableCollection;
    createVariable(
      name: string,
      collectionId: string,
      resolvedType: 'COLOR' | 'FLOAT' | 'STRING' | 'BOOLEAN'
    ): FigmaVariable;
  };
};

interface BridgeAutoLayout {
  mode: 'NONE' | 'HORIZONTAL' | 'VERTICAL' | 'WRAP';
  primaryAxisSizingMode: 'FIXED' | 'AUTO';
  counterAxisSizingMode: 'FIXED' | 'AUTO';
  primaryAxisAlignItems: 'MIN' | 'CENTER' | 'MAX' | 'SPACE_BETWEEN';
  counterAxisAlignItems: 'MIN' | 'CENTER' | 'MAX' | 'BASELINE';
  paddingTop: number;
  paddingRight: number;
  paddingBottom: number;
  paddingLeft: number;
  itemSpacing: number;
  counterAxisSpacing: number;
}

interface BridgeNodeMeta {
  id: string;
  name: string;
  type: string;
  parentId: string | null;
  childIds: string[];
  transform: [number, number, number, number, number, number];
  size: { width: number; height: number };
  constraints?: { horizontal: string; vertical: string };
  layoutSizingHorizontal?: 'FIXED' | 'HUG' | 'FILL';
  layoutSizingVertical?: 'FIXED' | 'HUG' | 'FILL';
  layoutAlign?: 'MIN' | 'CENTER' | 'MAX' | 'STRETCH' | 'INHERIT';
  layoutPositioning?: 'AUTO' | 'ABSOLUTE';
  autoLayout?: BridgeAutoLayout;
  clipContent?: boolean;
}

interface BridgeBundle {
  format: '@vector/figma-bridge/v1';
  version?: string;
  documentTitle?: string;
  svg: string;
  nodes?: BridgeNodeMeta[];
  autoLayouts?: Record<
    string,
    {
      nodeId: string;
      name: string;
      autoLayout: BridgeAutoLayout;
      constraints?: { horizontal: string; vertical: string };
      layoutSizingHorizontal?: 'FIXED' | 'HUG' | 'FILL';
      layoutSizingVertical?: 'FIXED' | 'HUG' | 'FILL';
    }
  >;
  variables?: {
    collections: Array<{
      id: string;
      name: string;
      modes: Array<{ modeId: string; name: string }>;
      defaultModeId: string;
    }>;
    items: Array<{
      id: string;
      collectionId: string;
      name: string;
      resolvedType: 'COLOR' | 'FLOAT' | 'STRING' | 'BOOLEAN';
      scopes?: string[];
      valuesByMode: Record<string, unknown>;
    }>;
  };
  compatibilityNotes?: string[];
}

function mapConstraintToFigma(
  val: string | undefined,
  axis: 'H' | 'V'
): 'MIN' | 'CENTER' | 'MAX' | 'STRETCH' | 'SCALE' {
  switch (val) {
    case 'RIGHT':
    case 'BOTTOM':
      return 'MAX';
    case 'BOTH':
      return 'STRETCH';
    case 'CENTER':
      return 'CENTER';
    case 'SCALE':
      return 'SCALE';
    case 'LEFT':
    case 'TOP':
    default:
      return axis === 'H' ? 'MIN' : 'MIN';
  }
}

function mapConstraintFromFigma(
  val: string | undefined,
  axis: 'H' | 'V'
): 'LEFT' | 'RIGHT' | 'TOP' | 'BOTTOM' | 'BOTH' | 'CENTER' | 'SCALE' {
  switch (val) {
    case 'MAX':
      return axis === 'H' ? 'RIGHT' : 'BOTTOM';
    case 'STRETCH':
      return 'BOTH';
    case 'CENTER':
      return 'CENTER';
    case 'SCALE':
      return 'SCALE';
    case 'MIN':
    default:
      return axis === 'H' ? 'LEFT' : 'TOP';
  }
}

function applyAutoLayoutToFigmaFrame(
  frame: FigmaSceneNode,
  meta: BridgeNodeMeta,
  autoLayout?: BridgeAutoLayout
): void {
  if (autoLayout && autoLayout.mode !== 'NONE') {
    frame.layoutMode = autoLayout.mode === 'VERTICAL' ? 'VERTICAL' : 'HORIZONTAL';
    frame.layoutWrap = autoLayout.mode === 'WRAP' ? 'WRAP' : 'NO_WRAP';
    frame.primaryAxisSizingMode = autoLayout.primaryAxisSizingMode;
    frame.counterAxisSizingMode = autoLayout.counterAxisSizingMode;
    frame.primaryAxisAlignItems = autoLayout.primaryAxisAlignItems;
    frame.counterAxisAlignItems = autoLayout.counterAxisAlignItems;
    frame.paddingTop = autoLayout.paddingTop;
    frame.paddingRight = autoLayout.paddingRight;
    frame.paddingBottom = autoLayout.paddingBottom;
    frame.paddingLeft = autoLayout.paddingLeft;
    frame.itemSpacing = autoLayout.itemSpacing;
    if (autoLayout.mode === 'WRAP') {
      frame.counterAxisSpacing = autoLayout.counterAxisSpacing;
    }
  }
  if (meta.constraints) {
    frame.constraints = {
      horizontal: mapConstraintToFigma(meta.constraints.horizontal, 'H'),
      vertical: mapConstraintToFigma(meta.constraints.vertical, 'V'),
    };
  }
  if (meta.clipContent !== undefined) {
    frame.clipsContent = meta.clipContent;
  }
}

function indexSceneByName(root: FigmaSceneNode, out: Map<string, FigmaSceneNode[]>): void {
  const list = out.get(root.name) ?? [];
  list.push(root);
  out.set(root.name, list);
  if (root.children) {
    for (const child of root.children) {
      indexSceneByName(child, out);
    }
  }
}

async function handleImportBundle(bundle: BridgeBundle): Promise<void> {
  if (!bundle || bundle.format !== '@vector/figma-bridge/v1' || !bundle.svg) {
    figma.ui.postMessage({
      type: 'error',
      message: 'Invalid @vector/figma-bridge/v1 bundle payload.',
    });
    return;
  }

  const importedRoot = figma.createNodeFromSvg(bundle.svg);
  importedRoot.name = bundle.documentTitle || importedRoot.name || 'Imported Vector';

  // Ensure an outer Auto Layout root if top-level metadata defines one, and apply metadata by name
  const nameIndex = new Map<string, FigmaSceneNode[]>();
  indexSceneByName(importedRoot, nameIndex);

  let appliedAutoLayouts = 0;
  for (const meta of bundle.nodes ?? []) {
    const autoLayout = meta.autoLayout ?? bundle.autoLayouts?.[meta.id]?.autoLayout;
    const candidates = nameIndex.get(meta.name);
    const match = candidates?.shift();

    if (match) {
      if (match.type === 'FRAME' || match.type === 'COMPONENT') {
        applyAutoLayoutToFigmaFrame(match, meta, autoLayout);
        if (autoLayout && autoLayout.mode !== 'NONE') {
          appliedAutoLayouts += 1;
        }
      } else if (autoLayout && autoLayout.mode !== 'NONE') {
        // Promote SVG <g> group into a real Figma Auto Layout Frame
        const alFrame = figma.createFrame();
        alFrame.name = meta.name;
        alFrame.x = match.x;
        alFrame.y = match.y;
        if (alFrame.resize && meta.size.width > 0 && meta.size.height > 0) {
          alFrame.resize(meta.size.width, meta.size.height);
        }
        applyAutoLayoutToFigmaFrame(alFrame, meta, autoLayout);
        if (match.children && alFrame.appendChild) {
          for (const child of [...match.children]) {
            alFrame.appendChild(child);
          }
        }
        if (importedRoot.appendChild) {
          importedRoot.appendChild(alFrame);
        }
        appliedAutoLayouts += 1;
      }
    }
  }

  // Import variables into Figma Variables API when available
  let importedVars = 0;
  if (figma.variables && bundle.variables) {
    const existingCols = await figma.variables.getLocalVariableCollectionsAsync();
    const colById = new Map<string, FigmaVariableCollection>();

    for (const col of bundle.variables.collections ?? []) {
      let target = existingCols.find((c) => c.name === col.name);
      if (!target) {
        target = figma.variables.createVariableCollection(col.name);
      }
      colById.set(col.id, target);
    }

    for (const item of bundle.variables.items ?? []) {
      const targetCol = colById.get(item.collectionId);
      if (!targetCol) continue;
      const created = figma.variables.createVariable(
        item.name,
        targetCol.id,
        item.resolvedType
      );
      const defaultTargetMode = targetCol.defaultModeId || targetCol.modes[0]?.modeId;
      const firstValue = Object.values(item.valuesByMode ?? {})[0];
      if (defaultTargetMode && firstValue !== undefined) {
        created.setValueForMode(defaultTargetMode, firstValue);
      }
      importedVars += 1;
    }
  }

  figma.currentPage.appendChild(importedRoot);
  figma.viewport.scrollAndZoomIntoView([importedRoot]);
  figma.notify(
    `Imported Vector bundle (${appliedAutoLayouts} Auto Layouts, ${importedVars} Variables).`
  );
  figma.ui.postMessage({
    type: 'import-complete',
    appliedAutoLayouts,
    importedVars,
    notes: bundle.compatibilityNotes ?? [],
  });
}

function collectNodeMeta(
  node: FigmaSceneNode,
  parentId: string | null,
  nodesOut: BridgeNodeMeta[],
  autoLayoutsOut: NonNullable<BridgeBundle['autoLayouts']>
): void {
  const childIds = (node.children ?? []).map((c) => c.id);
  const hasAutoLayout = node.layoutMode && node.layoutMode !== 'NONE';
  const autoLayout: BridgeAutoLayout | undefined = hasAutoLayout
    ? {
        mode: node.layoutWrap === 'WRAP' ? 'WRAP' : (node.layoutMode as 'HORIZONTAL' | 'VERTICAL'),
        primaryAxisSizingMode: node.primaryAxisSizingMode ?? 'FIXED',
        counterAxisSizingMode: node.counterAxisSizingMode ?? 'FIXED',
        primaryAxisAlignItems: node.primaryAxisAlignItems ?? 'MIN',
        counterAxisAlignItems: node.counterAxisAlignItems ?? 'MIN',
        paddingTop: node.paddingTop ?? 0,
        paddingRight: node.paddingRight ?? 0,
        paddingBottom: node.paddingBottom ?? 0,
        paddingLeft: node.paddingLeft ?? 0,
        itemSpacing: node.itemSpacing ?? 0,
        counterAxisSpacing: node.counterAxisSpacing ?? 0,
      }
    : undefined;

  const constraints = {
    horizontal: mapConstraintFromFigma(node.constraints?.horizontal, 'H'),
    vertical: mapConstraintFromFigma(node.constraints?.vertical, 'V'),
  };

  const meta: BridgeNodeMeta = {
    id: node.id,
    name: node.name,
    type: node.type === 'FRAME' ? 'FRAME' : node.type === 'TEXT' ? 'TEXT' : 'GROUP',
    parentId,
    childIds,
    transform: [1, 0, 0, 1, node.x ?? 0, node.y ?? 0],
    size: { width: node.width ?? 0, height: node.height ?? 0 },
    constraints,
    layoutSizingHorizontal: node.layoutSizingHorizontal ?? 'FIXED',
    layoutSizingVertical: node.layoutSizingVertical ?? 'FIXED',
    ...(autoLayout ? { autoLayout } : {}),
    ...(node.clipsContent !== undefined ? { clipContent: node.clipsContent } : {}),
  };

  nodesOut.push(meta);
  if (autoLayout) {
    autoLayoutsOut[node.id] = {
      nodeId: node.id,
      name: node.name,
      autoLayout,
      constraints,
      layoutSizingHorizontal: meta.layoutSizingHorizontal,
      layoutSizingVertical: meta.layoutSizingVertical,
    };
  }

  for (const child of node.children ?? []) {
    collectNodeMeta(child, node.id, nodesOut, autoLayoutsOut);
  }
}

async function handleExportBundle(): Promise<void> {
  const targets =
    figma.currentPage.selection.length > 0
      ? figma.currentPage.selection
      : figma.currentPage.children;

  if (targets.length === 0) {
    figma.ui.postMessage({
      type: 'error',
      message: 'Select at least one frame or layer to export.',
    });
    return;
  }

  const primary = targets[0]!;
  const svg = await primary.exportAsync({ format: 'SVG_STRING' });

  const nodesOut: BridgeNodeMeta[] = [];
  const autoLayoutsOut: NonNullable<BridgeBundle['autoLayouts']> = {};
  for (const node of targets) {
    collectNodeMeta(node, null, nodesOut, autoLayoutsOut);
  }

  const collections: NonNullable<BridgeBundle['variables']>['collections'] = [];
  const items: NonNullable<BridgeBundle['variables']>['items'] = [];
  if (figma.variables) {
    const cols = await figma.variables.getLocalVariableCollectionsAsync();
    const vars = await figma.variables.getLocalVariablesAsync();
    for (const c of cols) {
      collections.push({
        id: c.id,
        name: c.name,
        modes: c.modes,
        defaultModeId: c.defaultModeId,
      });
    }
    for (const v of vars) {
      items.push({
        id: v.id,
        collectionId: v.variableCollectionId,
        name: v.name,
        resolvedType: v.resolvedType,
        scopes: ['ALL'],
        valuesByMode: v.valuesByMode,
      });
    }
  }

  const bundle: BridgeBundle = {
    format: '@vector/figma-bridge/v1',
    version: '1.0.0',
    documentTitle: primary.name || 'Figma Export',
    svg,
    nodes: nodesOut,
    autoLayouts: autoLayoutsOut,
    variables: { collections, items },
    compatibilityNotes: [
      'Exported via Vector Studio Figma Plugin (@vector/figma-bridge/v1).',
    ],
  };

  figma.ui.postMessage({
    type: 'export-complete',
    bundle,
  });
}

figma.showUI(__html__, { width: 420, height: 560, title: 'Vector Studio Bridge' });

figma.ui.onmessage = async (msg) => {
  try {
    if (msg.type === 'import-bundle') {
      const bundle =
        typeof msg.payload === 'string'
          ? (JSON.parse(msg.payload) as BridgeBundle)
          : (msg.payload as BridgeBundle);
      await handleImportBundle(bundle);
    } else if (msg.type === 'export-bundle') {
      await handleExportBundle();
    }
  } catch (err) {
    figma.ui.postMessage({
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
