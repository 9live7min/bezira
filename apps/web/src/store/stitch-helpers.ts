import {
  cloneDocument,
  createBaseNodeFields,
  createNodeId,
  type ArtboardRefNode,
  type ArtboardRefScaleMode,
  type ColorRGBA,
  type DocOp,
  type DocumentState,
  type FrameNode,
  type NodeId,
  type PageNode,
  type Paint,
  type Rect,
  type SceneNode,
  type TextNode,
} from '@vector/core-doc';
import { parseColor, rgbaToHex, rgbaToOklch } from '@vector/effects';
import { computeNodeWorldBounds } from '@vector/geometry';

export interface SelectableArtboardTabLike {
  id: string;
  title: string;
  store: { getState(): DocumentState };
  assets: Record<string, Uint8Array>;
}

export interface SelectableArtboardItem {
  tabId: string;
  docId: string;
  docTitle: string;
  pageId: NodeId;
  pageName: string;
  nodeId: NodeId;
  name: string;
  width: number;
  height: number;
  isExternalTab: boolean;
}

export type StitchLayoutMode = 'VERTICAL' | 'HORIZONTAL' | 'GRID';
export type StitchAlignMode = 'START' | 'CENTER' | 'END';
export type StitchFitMode = 'NONE' | 'FIT_WIDTH' | 'FIT_HEIGHT';

export interface StitchArtboardSelectionEntry {
  tabId: string;
  pageId: NodeId;
  nodeId: NodeId;
  name: string;
  width: number;
  height: number;
}

export interface StitchArtboardConfig {
  name: string;
  layout: StitchLayoutMode;
  columns: number;
  gap: number;
  padding: number;
  backgroundColor: string | ColorRGBA;
  align: StitchAlignMode;
  fitMode: StitchFitMode;
  fitTargetSize: number;
  scaleMode: ArtboardRefScaleMode;
  showTitleBar: boolean;
  titleText: string;
  titleFontSize: number;
  titleColor: string | ColorRGBA;
  itemCornerRadius: number;
  helperPageName?: string;
}

export interface StitchComputedItemLayout {
  index: number;
  source: StitchArtboardSelectionEntry;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface StitchComputedLayout {
  width: number;
  height: number;
  titleRect: Rect | null;
  items: StitchComputedItemLayout[];
}

export interface CopyExternalArtboardResult {
  ops: DocOp[];
  helperPageId: NodeId;
  clonedArtboardId: NodeId;
  copiedAssets: Record<string, Uint8Array>;
  nextHelperX: number;
}

export interface ArtboardStyleSummary {
  artboardId: NodeId;
  artboardName: string;
  size: { width: number; height: number };
  palette: Array<{ hex: string; oklch: string; count: number }>;
  typography: Array<{ fontFamily: string; fontSize: number; fontWeight: number }>;
  radii: number[];
  spacings: number[];
  paddings: number[];
  formattedText: string;
}

const HELPER_PAGE_PLUGIN_KEY = '@vector/stitch';

function isHelperPage(page: SceneNode | undefined): boolean {
  if (!page || page.type !== 'PAGE') return false;
  return Boolean(page.pluginData?.[HELPER_PAGE_PLUGIN_KEY]?.isHelperPage);
}

function resolveColorInput(
  input: string | ColorRGBA | undefined,
  fallback: ColorRGBA
): ColorRGBA {
  if (!input) return fallback;
  if (typeof input === 'string') {
    return parseColor(input) ?? fallback;
  }
  return input;
}

function collectReferencedAssetsInSubtree(
  doc: DocumentState,
  rootIds: readonly NodeId[]
): Set<string> {
  const assetIds = new Set<string>();
  const visited = new Set<NodeId>();
  const stack = [...rootIds];

  const scanPaints = (paints?: Paint[]) => {
    if (!paints) return;
    for (const p of paints) {
      if (p.type === 'IMAGE' && p.assetId) {
        assetIds.add(p.assetId);
      }
    }
  };

  while (stack.length > 0) {
    const id = stack.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const node = doc.nodes[id];
    if (!node) continue;

    scanPaints(node.fills);
    for (const stroke of node.strokes) {
      scanPaints(stroke.paints);
    }
    if (node.type === 'IMAGE' && node.assetId) {
      assetIds.add(node.assetId);
    }
    if (node.type === 'TEXT') {
      for (const run of node.runs) {
        scanPaints(run.fills);
      }
    }
    for (const cid of node.childIds) {
      stack.push(cid);
    }
  }
  return assetIds;
}

/**
 * Collects selectable artboards across all pages of the active document and all other open tabs.
 */
export function collectSelectableArtboards(
  tabs: readonly SelectableArtboardTabLike[],
  activeTabId: string
): SelectableArtboardItem[] {
  const orderedTabs = [...tabs].sort((a, b) => {
    if (a.id === activeTabId) return -1;
    if (b.id === activeTabId) return 1;
    return 0;
  });

  const results: SelectableArtboardItem[] = [];

  for (const tab of orderedTabs) {
    const doc = tab.store.getState();
    const isExternalTab = tab.id !== activeTabId;
    const docTitle = doc.metadata?.title || tab.title || 'Untitled';

    for (const pageId of doc.pageIds) {
      const page = doc.nodes[pageId];
      if (!page || page.type !== 'PAGE' || isHelperPage(page)) continue;

      const artboards: FrameNode[] = [];
      const fallbackFrames: FrameNode[] = [];
      for (const cid of page.childIds) {
        const child = doc.nodes[cid];
        if (!child || child.type !== 'FRAME') continue;
        if (child.isArtboard) {
          artboards.push(child);
        } else {
          fallbackFrames.push(child);
        }
      }
      const chosen = artboards.length > 0 ? artboards : fallbackFrames;
      for (const frame of chosen) {
        results.push({
          tabId: tab.id,
          docId: doc.id,
          docTitle,
          pageId,
          pageName: page.name,
          nodeId: frame.id,
          name: frame.name,
          width: Math.max(1, Math.round(frame.size.width)),
          height: Math.max(1, Math.round(frame.size.height)),
          isExternalTab,
        });
      }
    }
  }

  return results;
}

/**
 * Deep-clones an artboard subtree from another open document tab into a helper page
 * (`引用源画板` by default) of `targetDoc`, copying referenced image assets so `.gfxproj`
 * files remain 100% self-contained.
 */
export function copyExternalArtboardToHelperPage(
  targetDoc: DocumentState,
  sourceDoc: DocumentState,
  sourceArtboardId: NodeId,
  sourceAssets: Record<string, Uint8Array>,
  helperPageName = '引用源画板',
  existingHelperNextX?: number
): CopyExternalArtboardResult {
  const sourceNode = sourceDoc.nodes[sourceArtboardId];
  if (!sourceNode) {
    throw new Error(`Source artboard "${sourceArtboardId}" not found.`);
  }

  const ops: DocOp[] = [];
  let existingHelper: PageNode | null = null;
  for (const pid of targetDoc.pageIds) {
    const p = targetDoc.nodes[pid];
    if (p && p.type === 'PAGE' && (isHelperPage(p) || p.name === helperPageName)) {
      existingHelper = p;
      break;
    }
  }

  const helperPageId = existingHelper ? existingHelper.id : createNodeId();
  if (!existingHelper) {
    const helperPage: PageNode = {
      ...createBaseNodeFields('PAGE', {
        id: helperPageId,
        name: helperPageName,
        parentId: targetDoc.id,
        childIds: [],
        blendMode: 'PASS_THROUGH',
        size: { width: 0, height: 0 },
        pluginData: {
          [HELPER_PAGE_PLUGIN_KEY]: { isHelperPage: true },
        },
      }),
      guides: [],
      layoutGridVisible: true,
      background: { r: 0.11, g: 0.115, b: 0.13, a: 1 },
    };
    ops.push({ op: 'create_node', parentId: targetDoc.id, node: helperPage });
  }

  let nextX = existingHelperNextX;
  if (nextX === undefined) {
    nextX = 0;
    if (existingHelper) {
      for (const cid of existingHelper.childIds) {
        const b = computeNodeWorldBounds(targetDoc, cid);
        nextX = Math.max(nextX, b.x + b.width + 64);
      }
    }
  }

  const idMap = new Map<NodeId, NodeId>();
  const collectIds = (rootId: NodeId) => {
    const stack: NodeId[] = [rootId];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (idMap.has(id)) continue;
      const n = sourceDoc.nodes[id];
      if (!n) continue;
      idMap.set(id, createNodeId());
      for (const cid of n.childIds) {
        stack.push(cid);
      }
      if (n.type === 'ARTBOARD_REF' && sourceDoc.nodes[n.sourceNodeId]) {
        stack.push(n.sourceNodeId);
      }
    }
  };
  collectIds(sourceArtboardId);

  const clonedRootIds: NodeId[] = [sourceArtboardId];
  // Also include any external sourceNodeId referenced by nested ARTBOARD_REF inside the subtree
  const extraRootTargets: NodeId[] = [];
  for (const origId of idMap.keys()) {
    const n = sourceDoc.nodes[origId];
    if (
      n &&
      n.type === 'ARTBOARD_REF' &&
      sourceDoc.nodes[n.sourceNodeId] &&
      !extraRootTargets.includes(n.sourceNodeId) &&
      n.sourceNodeId !== sourceArtboardId
    ) {
      // Only treat as extra root if not a descendant of sourceArtboardId
      let isDescendant = false;
      let curr: NodeId | null = sourceDoc.nodes[n.sourceNodeId]?.parentId ?? null;
      while (curr) {
        if (curr === sourceArtboardId) {
          isDescendant = true;
          break;
        }
        curr = sourceDoc.nodes[curr]?.parentId ?? null;
      }
      if (!isDescendant) {
        extraRootTargets.push(n.sourceNodeId);
      }
    }
  }

  let cursorX = nextX;
  const emitSubtree = (origId: NodeId, newParentId: NodeId, isRoot: boolean) => {
    const orig = sourceDoc.nodes[origId];
    if (!orig) return;
    const newId = idMap.get(origId) ?? createNodeId();
    const cloned = cloneDocument(orig);
    cloned.id = newId;
    cloned.parentId = newParentId;
    cloned.childIds = [];
    if (isRoot) {
      cloned.transform = [1, 0, 0, 1, cursorX, 0];
      cursorX += Math.max(1, Math.round(cloned.size.width)) + 64;
    }
    if (cloned.type === 'TEXT' && cloned.pathBind?.pathNodeId) {
      const mapped = idMap.get(cloned.pathBind.pathNodeId);
      if (mapped) cloned.pathBind.pathNodeId = mapped;
    }
    if (cloned.type === 'INSTANCE' && cloned.componentId) {
      const mapped = idMap.get(cloned.componentId);
      if (mapped) cloned.componentId = mapped;
    }
    if (cloned.type === 'ARTBOARD_REF') {
      const mapped = idMap.get(cloned.sourceNodeId);
      if (mapped) cloned.sourceNodeId = mapped;
    }

    ops.push({ op: 'create_node', parentId: newParentId, node: cloned });
    for (const cid of orig.childIds) {
      emitSubtree(cid, newId, false);
    }
  };

  for (const extraId of extraRootTargets) {
    clonedRootIds.push(extraId);
    emitSubtree(extraId, helperPageId, true);
  }
  emitSubtree(sourceArtboardId, helperPageId, true);

  const referencedAssetIds = collectReferencedAssetsInSubtree(
    sourceDoc,
    clonedRootIds
  );
  const copiedAssets: Record<string, Uint8Array> = {};
  for (const assetId of referencedAssetIds) {
    const bytes = sourceAssets[assetId];
    const record = sourceDoc.assets[assetId];
    if (bytes && bytes.byteLength > 0) {
      copiedAssets[assetId] = bytes;
    }
    if (record && !targetDoc.assets[assetId]) {
      ops.push({ op: 'set_asset', asset: cloneDocument(record) });
    } else if (!record && bytes && !targetDoc.assets[assetId]) {
      ops.push({
        op: 'set_asset',
        asset: {
          id: assetId,
          mimeType: 'image/png',
          sha256: '0'.repeat(64),
          storage: 'EMBEDDED',
          pathOrArchiveKey: `assets/${assetId}.png`,
          fileName: `${assetId}.png`,
        },
      });
    }
  }

  return {
    ops,
    helperPageId,
    clonedArtboardId: idMap.get(sourceArtboardId)!,
    copiedAssets,
    nextHelperX: cursorX,
  };
}

function alignOffset(align: StitchAlignMode, availableSlack: number): number {
  if (availableSlack <= 0) return 0;
  if (align === 'CENTER') return availableSlack * 0.5;
  if (align === 'END') return availableSlack;
  return 0;
}

/**
 * Computes deterministic bounding layout for the stitched showcase artboard.
 */
export function computeStitchLayout(
  items: readonly StitchArtboardSelectionEntry[],
  config: StitchArtboardConfig
): StitchComputedLayout {
  const gap = Math.max(0, Number.isFinite(config.gap) ? config.gap : 32);
  const padding = Math.max(
    0,
    Number.isFinite(config.padding) ? config.padding : 40
  );
  const fitTarget = Math.max(
    1,
    Number.isFinite(config.fitTargetSize) ? config.fitTargetSize : 800
  );

  const sized = items.map((src, index) => {
    const sw = Math.max(1, src.width);
    const sh = Math.max(1, src.height);
    let w = sw;
    let h = sh;
    if (config.fitMode === 'FIT_WIDTH') {
      w = fitTarget;
      h = Math.max(1, Math.round(sh * (fitTarget / sw)));
    } else if (config.fitMode === 'FIT_HEIGHT') {
      h = fitTarget;
      w = Math.max(1, Math.round(sw * (fitTarget / sh)));
    }
    return { index, source: src, width: w, height: h };
  });

  const titleFontSize = Math.max(12, config.titleFontSize || 28);
  const titleBarH = config.showTitleBar
    ? Math.max(28, Math.round(titleFontSize * 1.45))
    : 0;
  const titleGap = config.showTitleBar
    ? Math.max(16, Math.round(gap * 0.6))
    : 0;
  const topOffset = padding + titleBarH + titleGap;

  const laidOut: StitchComputedItemLayout[] = [];
  let totalW = padding * 2;
  let totalH = topOffset + padding;

  if (sized.length === 0) {
    return {
      width: Math.max(320, totalW),
      height: Math.max(240, totalH),
      titleRect: config.showTitleBar
        ? { x: padding, y: padding, width: Math.max(120, totalW - padding * 2), height: titleBarH }
        : null,
      items: [],
    };
  }

  if (config.layout === 'VERTICAL') {
    const contentW = Math.max(...sized.map((it) => it.width));
    let curY = topOffset;
    for (const it of sized) {
      const x = padding + alignOffset(config.align, contentW - it.width);
      laidOut.push({ ...it, x: Math.round(x), y: Math.round(curY) });
      curY += it.height + gap;
    }
    totalW = padding * 2 + contentW;
    totalH = curY - gap + padding;
  } else if (config.layout === 'HORIZONTAL') {
    const contentH = Math.max(...sized.map((it) => it.height));
    let curX = padding;
    for (const it of sized) {
      const y = topOffset + alignOffset(config.align, contentH - it.height);
      laidOut.push({ ...it, x: Math.round(curX), y: Math.round(y) });
      curX += it.width + gap;
    }
    totalW = curX - gap + padding;
    totalH = topOffset + contentH + padding;
  } else {
    const cols = Math.max(1, Math.min(24, Math.round(config.columns || 2)));
    const usedCols = Math.min(cols, sized.length);
    const rows = Math.ceil(sized.length / cols);
    const colWidths = new Array<number>(usedCols).fill(0);
    const rowHeights = new Array<number>(rows).fill(0);

    sized.forEach((it, idx) => {
      const r = Math.floor(idx / cols);
      const c = idx % cols;
      colWidths[c] = Math.max(colWidths[c]!, it.width);
      rowHeights[r] = Math.max(rowHeights[r]!, it.height);
    });

    const colOffsets: number[] = [];
    let cx = padding;
    for (let c = 0; c < usedCols; c += 1) {
      colOffsets.push(cx);
      cx += colWidths[c]! + gap;
    }
    const rowOffsets: number[] = [];
    let ry = topOffset;
    for (let r = 0; r < rows; r += 1) {
      rowOffsets.push(ry);
      ry += rowHeights[r]! + gap;
    }

    sized.forEach((it, idx) => {
      const r = Math.floor(idx / cols);
      const c = idx % cols;
      const x =
        colOffsets[c]! + alignOffset(config.align, colWidths[c]! - it.width);
      const y =
        rowOffsets[r]! + alignOffset(config.align, rowHeights[r]! - it.height);
      laidOut.push({ ...it, x: Math.round(x), y: Math.round(y) });
    });

    totalW = cx - gap + padding;
    totalH = ry - gap + padding;
  }

  const finalW = Math.max(1, Math.round(totalW));
  const finalH = Math.max(1, Math.round(totalH));
  const titleRect: Rect | null = config.showTitleBar
    ? {
        x: padding,
        y: padding,
        width: Math.max(40, finalW - padding * 2),
        height: titleBarH,
      }
    : null;

  return {
    width: finalW,
    height: finalH,
    titleRect,
    items: laidOut,
  };
}

/**
 * Builds atomic DocOps to create a stitched showcase artboard containing live `ARTBOARD_REF`
 * layers, copying any cross-tab artboards into the helper page so `.gfxproj` stays self-contained.
 */
export function buildStitchedArtboardWizardOps(
  tabs: readonly SelectableArtboardTabLike[],
  activeTabId: string,
  items: readonly StitchArtboardSelectionEntry[],
  config: StitchArtboardConfig
): {
  ops: DocOp[];
  artboardId: NodeId;
  refNodeIds: NodeId[];
  copiedAssets: Record<string, Uint8Array>;
  width: number;
  height: number;
} {
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
  if (!activeTab) {
    throw new Error('No active document tab.');
  }
  const targetDoc = activeTab.store.getState();
  const activePageId = targetDoc.activePageId;
  const page = targetDoc.nodes[activePageId];
  if (!page || page.type !== 'PAGE') {
    throw new Error(`Active page "${activePageId}" not found.`);
  }

  const ops: DocOp[] = [];
  const copiedAssets: Record<string, Uint8Array> = {};
  const externalCloneCache = new Map<string, NodeId>();
  let helperCreated = false;
  let nextHelperX: number | undefined;
  let existingHelperPageId: NodeId | null = null;
  const helperName = config.helperPageName || '引用源画板';

  const resolvedSourceNodeIds: NodeId[] = [];
  for (const item of items) {
    if (item.tabId === activeTab.id) {
      resolvedSourceNodeIds.push(item.nodeId);
      continue;
    }
    const cacheKey = `${item.tabId}:${item.nodeId}`;
    const already = externalCloneCache.get(cacheKey);
    if (already) {
      resolvedSourceNodeIds.push(already);
      continue;
    }
    const sourceTab = tabs.find((t) => t.id === item.tabId);
    if (!sourceTab) {
      throw new Error(`Source tab "${item.tabId}" not found.`);
    }
    const sourceDoc = sourceTab.store.getState();
    const copyRes = copyExternalArtboardToHelperPage(
      targetDoc,
      sourceDoc,
      item.nodeId,
      sourceTab.assets,
      helperName,
      nextHelperX
    );
    // Avoid emitting duplicate helper page creation if multiple external artboards are stitched together
    for (const op of copyRes.ops) {
      if (
        op.op === 'create_node' &&
        op.node.type === 'PAGE' &&
        op.node.id === copyRes.helperPageId
      ) {
        if (helperCreated) continue;
        helperCreated = true;
        existingHelperPageId = copyRes.helperPageId;
      } else if (
        op.op === 'create_node' &&
        op.parentId === copyRes.helperPageId &&
        existingHelperPageId
      ) {
        op.parentId = existingHelperPageId;
        op.node.parentId = existingHelperPageId;
      }
      if (
        op.op === 'set_asset' &&
        ops.some((prev) => prev.op === 'set_asset' && prev.asset.id === op.asset.id)
      ) {
        continue;
      }
      ops.push(op);
    }
    Object.assign(copiedAssets, copyRes.copiedAssets);
    nextHelperX = copyRes.nextHelperX;
    const finalClonedId = copyRes.clonedArtboardId;
    externalCloneCache.set(cacheKey, finalClonedId);
    resolvedSourceNodeIds.push(finalClonedId);
  }

  const layout = computeStitchLayout(items, config);

  let placeX = 0;
  for (const cid of page.childIds) {
    const b = computeNodeWorldBounds(targetDoc, cid);
    placeX = Math.max(placeX, b.x + b.width + 80);
  }

  const bgColor = resolveColorInput(config.backgroundColor, {
    r: 0.968,
    g: 0.973,
    b: 0.984,
    a: 1,
  });
  const artboardId = createNodeId();
  const artboardName = config.name.trim() || 'Stitched Showcase';
  const artboardNode: FrameNode = {
    ...createBaseNodeFields('FRAME', {
      id: artboardId,
      name: artboardName,
      parentId: activePageId,
      transform: [1, 0, 0, 1, placeX, 0],
      size: { width: layout.width, height: layout.height },
      fills: [
        {
          id: createNodeId(),
          type: 'SOLID',
          visible: true,
          opacity: 1,
          blendMode: 'NORMAL',
          color: bgColor,
        },
      ],
    }),
    clipContent: true,
    layoutGrids: [],
    isArtboard: true,
  };
  ops.push({ op: 'create_node', parentId: activePageId, node: artboardNode });

  if (config.showTitleBar && layout.titleRect) {
    const titleStr = config.titleText.trim() || artboardName;
    const titleColor = resolveColorInput(config.titleColor, {
      r: 0.08,
      g: 0.1,
      b: 0.14,
      a: 1,
    });
    const titleSize = Math.max(12, config.titleFontSize || 28);
    const titleNode: TextNode = {
      ...createBaseNodeFields('TEXT', {
        id: createNodeId(),
        name: titleStr,
        parentId: artboardId,
        transform: [1, 0, 0, 1, layout.titleRect.x, layout.titleRect.y],
        size: {
          width: layout.titleRect.width,
          height: layout.titleRect.height,
        },
        fills: [
          {
            id: createNodeId(),
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: titleColor,
          },
        ],
      }),
      rawText: titleStr,
      runs: [
        {
          start: 0,
          end: titleStr.length,
          fontFamily: 'Microsoft YaHei',
          fontWeight: 700,
          fontStyle: 'normal',
          fontSize: titleSize,
          lineHeight: { unit: 'AUTO', value: 0 },
          letterSpacing: { unit: 'PIXELS', value: 0 },
        },
      ],
      boxMode: 'AREA_FIXED',
      writingMode: 'HORIZONTAL_TB',
      verticalAlign: 'MIDDLE',
      textAlign: config.align === 'END' ? 'RIGHT' : config.align === 'CENTER' ? 'CENTER' : 'LEFT',
    };
    ops.push({ op: 'create_node', parentId: artboardId, node: titleNode });
  }

  const refNodeIds: NodeId[] = [];
  const radius = Math.max(0, config.itemCornerRadius || 0);
  const cornerRadii: [number, number, number, number] | undefined =
    radius > 0 ? [radius, radius, radius, radius] : undefined;

  layout.items.forEach((itemLayout, idx) => {
    const refId = createNodeId();
    refNodeIds.push(refId);
    const refNode: ArtboardRefNode = {
      ...createBaseNodeFields('ARTBOARD_REF', {
        id: refId,
        name: itemLayout.source.name,
        parentId: artboardId,
        transform: [1, 0, 0, 1, itemLayout.x, itemLayout.y],
        size: { width: itemLayout.width, height: itemLayout.height },
      }),
      sourceNodeId: resolvedSourceNodeIds[idx]!,
      scaleMode: config.scaleMode,
      ...(cornerRadii ? { cornerRadii } : {}),
      clipContent: true,
    };
    ops.push({ op: 'create_node', parentId: artboardId, node: refNode });
  });

  return {
    ops,
    artboardId,
    refNodeIds,
    copiedAssets,
    width: layout.width,
    height: layout.height,
  };
}

/**
 * Extracts a compact palette, typography hierarchy, corner-radius, and spacing summary
 * from an artboard for AI Style Reference Lock context injection.
 */
export function extractArtboardStyleSummary(
  doc: DocumentState,
  artboardId: NodeId
): ArtboardStyleSummary | null {
  const root = doc.nodes[artboardId];
  if (!root || root.type === 'DOCUMENT' || root.type === 'PAGE') {
    return null;
  }

  const colorCounts = new Map<string, { color: ColorRGBA; count: number }>();
  const typoMap = new Map<
    string,
    { fontFamily: string; fontSize: number; fontWeight: number }
  >();
  const radiiSet = new Set<number>();
  const spacingSet = new Set<number>();
  const paddingSet = new Set<number>();

  const recordColor = (c: ColorRGBA) => {
    if (c.a <= 0.01) return;
    const hex = rgbaToHex(c, false).toUpperCase();
    const prev = colorCounts.get(hex);
    if (prev) {
      prev.count += 1;
    } else {
      colorCounts.set(hex, { color: c, count: 1 });
    }
  };

  const scanPaints = (paints?: Paint[]) => {
    if (!paints) return;
    for (const p of paints) {
      if (!p.visible || p.opacity <= 0.01) continue;
      if (p.type === 'SOLID') {
        recordColor(p.color);
      } else if (
        p.type === 'GRADIENT_LINEAR' ||
        p.type === 'GRADIENT_RADIAL' ||
        p.type === 'GRADIENT_ANGULAR' ||
        p.type === 'GRADIENT_DIAMOND'
      ) {
        for (const stop of p.stops) recordColor(stop.color);
      }
    }
  };

  const visited = new Set<NodeId>();
  const stack: NodeId[] = [artboardId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const node = doc.nodes[id];
    if (!node || !node.visible) continue;

    scanPaints(node.fills);
    for (const s of node.strokes) {
      if (s.visible && s.weight > 0) scanPaints(s.paints);
    }

    if (node.type === 'TEXT') {
      for (const run of node.runs) {
        scanPaints(run.fills);
        const key = `${run.fontFamily}|${run.fontSize}|${run.fontWeight}`;
        if (!typoMap.has(key)) {
          typoMap.set(key, {
            fontFamily: run.fontFamily,
            fontSize: Math.round(run.fontSize * 10) / 10,
            fontWeight: run.fontWeight,
          });
        }
      }
    }

    if (node.type === 'SHAPE' && node.cornerRadii) {
      for (const r of node.cornerRadii) {
        if (r > 0) radiiSet.add(Math.round(r * 10) / 10);
      }
    }
    if (node.type === 'ARTBOARD_REF' && node.cornerRadii) {
      for (const r of node.cornerRadii) {
        if (r > 0) radiiSet.add(Math.round(r * 10) / 10);
      }
    }

    if (
      (node.type === 'FRAME' ||
        node.type === 'COMPONENT' ||
        node.type === 'COMPONENT_SET') &&
      node.autoLayout &&
      node.autoLayout.mode !== 'NONE'
    ) {
      const al = node.autoLayout;
      if (al.itemSpacing > 0) spacingSet.add(Math.round(al.itemSpacing));
      for (const pad of [
        al.paddingTop,
        al.paddingRight,
        al.paddingBottom,
        al.paddingLeft,
      ]) {
        if (pad > 0) paddingSet.add(Math.round(pad));
      }
    }

    for (const cid of node.childIds) {
      stack.push(cid);
    }
  }

  const palette = Array.from(colorCounts.entries())
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 8)
    .map(([hex, entry]) => {
      const ok = rgbaToOklch(entry.color);
      return {
        hex,
        oklch: `oklch(${(ok.l * 100).toFixed(0)}% ${ok.c.toFixed(2)} ${Math.round(ok.h)})`,
        count: entry.count,
      };
    });

  const typography = Array.from(typoMap.values())
    .sort((a, b) => b.fontSize - a.fontSize || b.fontWeight - a.fontWeight)
    .slice(0, 8);

  const radii = Array.from(radiiSet).sort((a, b) => a - b).slice(0, 6);
  const spacings = Array.from(spacingSet).sort((a, b) => a - b).slice(0, 6);
  const paddings = Array.from(paddingSet).sort((a, b) => a - b).slice(0, 6);

  const lines = [
    `[Style Reference: ${root.name} (${Math.round(root.size.width)}x${Math.round(root.size.height)})]`,
    palette.length > 0
      ? `Palette: ${palette.map((p) => `${p.hex} (${p.oklch})`).join(', ')}`
      : 'Palette: none',
    typography.length > 0
      ? `Typography: ${typography.map((tp) => `${tp.fontFamily} ${tp.fontSize}px w${tp.fontWeight}`).join(' | ')}`
      : 'Typography: none',
    `Radii: ${radii.length > 0 ? radii.map((r) => `${r}px`).join(', ') : '0px'} | Spacing: ${spacings.length > 0 ? spacings.map((s) => `${s}px`).join(', ') : 'none'} | Padding: ${paddings.length > 0 ? paddings.map((p) => `${p}px`).join(', ') : 'none'}`,
  ];

  return {
    artboardId,
    artboardName: root.name,
    size: {
      width: Math.round(root.size.width),
      height: Math.round(root.size.height),
    },
    palette,
    typography,
    radii,
    spacings,
    paddings,
    formattedText: lines.join('\n'),
  };
}
