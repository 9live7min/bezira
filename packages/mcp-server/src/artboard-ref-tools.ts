import {
  cloneDocument,
  createBaseNodeFields,
  createNodeId,
  type ArtboardRefNode,
  type ArtboardRefScaleMode,
  type BlendMode,
  type DocOp,
  type DocumentState,
  type FrameNode,
  type NodeId,
  type Paint,
  type SceneNode,
} from '@vector/core-doc';
import { computeNodeLocalBounds, transformRect } from '@vector/geometry';
import {
  buildFrameNode,
  buildTextNode,
  normalizeConstraintsInput,
  normalizeEffectsInput,
  normalizeFillsInput,
  normalizeStrokesInput,
  type LayoutNodePropsInput,
} from './node-helpers.js';

const CONTAINER_TYPES = new Set<SceneNode['type']>([
  'PAGE',
  'FRAME',
  'SECTION',
  'GROUP',
  'COMPONENT',
  'COMPONENT_SET',
]);

const VALID_BLEND_MODES = new Set<string>([
  'PASS_THROUGH',
  'NORMAL',
  'MULTIPLY',
  'SCREEN',
  'OVERLAY',
  'DARKEN',
  'LIGHTEN',
  'COLOR_DODGE',
  'COLOR_BURN',
  'HARD_LIGHT',
  'SOFT_LIGHT',
  'DIFFERENCE',
  'EXCLUSION',
  'HUE',
  'SATURATION',
  'COLOR',
  'LUMINOSITY',
]);

function normalizeBlendMode(raw: unknown): BlendMode {
  if (typeof raw === 'string') {
    const up = raw.trim().toUpperCase().replace(/-/g, '_');
    if (VALID_BLEND_MODES.has(up)) {
      return up as BlendMode;
    }
  }
  return 'NORMAL';
}

function normalizeScaleMode(raw: unknown): ArtboardRefScaleMode {
  if (raw === undefined) return 'CONTAIN';
  if (raw === 'CONTAIN' || raw === 'COVER' || raw === 'STRETCH') {
    return raw;
  }
  throw new Error(
    `Invalid scaleMode "${String(raw)}": expected CONTAIN, COVER, or STRETCH.`
  );
}

function collectAncestorIds(doc: DocumentState, startId: NodeId): Set<NodeId> {
  const ancestors = new Set<NodeId>();
  let curr: NodeId | null = startId;
  while (curr !== null && !ancestors.has(curr)) {
    ancestors.add(curr);
    curr = doc.nodes[curr]?.parentId ?? null;
  }
  return ancestors;
}

function validateContainerParent(doc: DocumentState, parentId: NodeId): SceneNode {
  const parent = doc.nodes[parentId];
  if (!parent) {
    throw new Error(`Parent node "${parentId}" not found.`);
  }
  if (!CONTAINER_TYPES.has(parent.type)) {
    throw new Error(
      `Parent node "${parentId}" of type "${parent.type}" cannot contain ARTBOARD_REF or FRAME children.`
    );
  }
  return parent;
}

function validateArtboardRefSource(
  doc: DocumentState,
  parentId: NodeId,
  sourceNodeId: NodeId
): SceneNode {
  if (typeof sourceNodeId !== 'string' || sourceNodeId.length === 0) {
    throw new Error('sourceNodeId must be a non-empty string.');
  }
  const source = doc.nodes[sourceNodeId];
  if (!source) {
    throw new Error(`Source node "${sourceNodeId}" not found.`);
  }
  if (source.type === 'DOCUMENT' || source.type === 'PAGE') {
    throw new Error(
      `Cannot reference "${source.type}" node "${sourceNodeId}" in ARTBOARD_REF.`
    );
  }

  const targetAncestors = collectAncestorIds(doc, parentId);
  if (targetAncestors.has(sourceNodeId)) {
    throw new Error(
      `Cycle detected: cannot create ARTBOARD_REF inside "${parentId}" referencing ancestor/self "${sourceNodeId}".`
    );
  }

  // Transitive cycle check: verify sourceNodeId's subtree and nested ARTBOARD_REF targets
  // do not reach parentId or any ancestor of parentId.
  const visited = new Set<NodeId>();
  const stack: NodeId[] = [sourceNodeId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    if (targetAncestors.has(id)) {
      throw new Error(
        `Cycle detected: source "${sourceNodeId}" transitively references ancestor "${id}" of parent "${parentId}".`
      );
    }
    const node = doc.nodes[id];
    if (!node) continue;
    for (const cid of node.childIds) {
      stack.push(cid);
    }
    if (node.type === 'ARTBOARD_REF') {
      stack.push(node.sourceNodeId);
    }
  }

  return source;
}

function normalizeCornerRadii(
  cornerRadii?: [number, number, number, number],
  cornerRadius?: number
): [number, number, number, number] | undefined {
  if (cornerRadii !== undefined) {
    if (
      !Array.isArray(cornerRadii) ||
      cornerRadii.length !== 4 ||
      cornerRadii.some((v) => typeof v !== 'number' || !Number.isFinite(v) || v < 0)
    ) {
      throw new Error('cornerRadii must be a 4-tuple of non-negative finite numbers.');
    }
    return [cornerRadii[0], cornerRadii[1], cornerRadii[2], cornerRadii[3]];
  }
  if (cornerRadius !== undefined) {
    if (typeof cornerRadius !== 'number' || !Number.isFinite(cornerRadius) || cornerRadius < 0) {
      throw new Error('cornerRadius must be a non-negative finite number.');
    }
    return [cornerRadius, cornerRadius, cornerRadius, cornerRadius];
  }
  return undefined;
}

function normalizeModeOverrides(
  raw: unknown
): Record<string, string> | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('modeOverrides must be an object mapping collectionId to modeId.');
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== 'string' || !v) {
      throw new Error(`Invalid modeOverrides value for "${k}": expected non-empty string.`);
    }
    out[k] = v;
  }
  return out;
}

export interface CreateArtboardRefInput extends LayoutNodePropsInput {
  id?: string;
  sourceNodeId: string;
  parentId?: string;
  name?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  scaleMode?: ArtboardRefScaleMode;
  clipContent?: boolean;
  cornerRadius?: number;
  cornerRadii?: [number, number, number, number];
  modeOverrides?: Record<string, string>;
  opacity?: number;
  blendMode?: BlendMode;
  fills?: unknown;
  fill?: unknown;
  strokes?: unknown;
  stroke?: unknown;
  effects?: unknown;
  index?: number;
}

export interface BuiltCreateArtboardRefResult {
  node: ArtboardRefNode;
  nodeId: NodeId;
  parentId: NodeId;
  sourceNodeId: NodeId;
  ops: DocOp[];
}

export function buildCreateArtboardRefOps(
  doc: DocumentState,
  input: CreateArtboardRefInput
): BuiltCreateArtboardRefResult {
  const parentId = input.parentId ?? doc.activePageId;
  validateContainerParent(doc, parentId);
  const source = validateArtboardRefSource(doc, parentId, input.sourceNodeId);

  if (
    input.width !== undefined &&
    (typeof input.width !== 'number' || !Number.isFinite(input.width) || input.width <= 0)
  ) {
    throw new Error('width must be a positive finite number.');
  }
  if (
    input.height !== undefined &&
    (typeof input.height !== 'number' || !Number.isFinite(input.height) || input.height <= 0)
  ) {
    throw new Error('height must be a positive finite number.');
  }
  if (
    input.opacity !== undefined &&
    (typeof input.opacity !== 'number' || !Number.isFinite(input.opacity) || input.opacity < 0 || input.opacity > 1)
  ) {
    throw new Error('opacity must be between 0 and 1.');
  }

  const width = Math.max(1, input.width ?? Math.max(1, source.size.width));
  const height = Math.max(1, input.height ?? Math.max(1, source.size.height));
  const x = typeof input.x === 'number' && Number.isFinite(input.x) ? input.x : 0;
  const y = typeof input.y === 'number' && Number.isFinite(input.y) ? input.y : 0;

  const scaleMode = normalizeScaleMode(input.scaleMode);
  const clipContent = input.clipContent ?? true;
  const cornerRadii = normalizeCornerRadii(input.cornerRadii, input.cornerRadius);
  const modeOverrides = normalizeModeOverrides(input.modeOverrides);

  const nodeId = input.id ?? createNodeId();
  if (doc.nodes[nodeId]) {
    throw new Error(`Duplicate node ID "${nodeId}".`);
  }

  const node: ArtboardRefNode = {
    ...createBaseNodeFields('ARTBOARD_REF', {
      id: nodeId,
      name: input.name ?? `${source.name} Ref`,
      parentId,
      transform: [1, 0, 0, 1, x, y],
      size: { width, height },
      fills: normalizeFillsInput(input.fills, input.fill, []),
      strokes: normalizeStrokesInput(input.strokes, input.stroke),
      effects: normalizeEffectsInput(input.effects),
      opacity: input.opacity ?? 1,
      blendMode: normalizeBlendMode(input.blendMode),
      ...(input.constraints
        ? { constraints: normalizeConstraintsInput(input.constraints) }
        : {}),
      ...(input.layoutAlign !== undefined ? { layoutAlign: input.layoutAlign } : {}),
      ...(input.layoutSizingHorizontal !== undefined
        ? { layoutSizingHorizontal: input.layoutSizingHorizontal }
        : {}),
      ...(input.layoutSizingVertical !== undefined
        ? { layoutSizingVertical: input.layoutSizingVertical }
        : {}),
      ...(input.layoutPositioning !== undefined
        ? { layoutPositioning: input.layoutPositioning }
        : {}),
      ...(input.minWidth !== undefined ? { minWidth: input.minWidth } : {}),
      ...(input.maxWidth !== undefined ? { maxWidth: input.maxWidth } : {}),
      ...(input.minHeight !== undefined ? { minHeight: input.minHeight } : {}),
      ...(input.maxHeight !== undefined ? { maxHeight: input.maxHeight } : {}),
      ...(input.boundVariables !== undefined
        ? { boundVariables: cloneDocument(input.boundVariables) }
        : {}),
    }),
    sourceNodeId: source.id,
    scaleMode,
    clipContent,
    ...(cornerRadii !== undefined ? { cornerRadii } : {}),
    ...(modeOverrides !== undefined ? { modeOverrides } : {}),
  };

  const ops: DocOp[] = [
    {
      op: 'create_node',
      parentId,
      ...(input.index !== undefined ? { index: input.index } : {}),
      node,
    },
  ];

  return {
    node,
    nodeId,
    parentId,
    sourceNodeId: source.id,
    ops,
  };
}

export type StitchedLayoutMode = 'VERTICAL' | 'HORIZONTAL' | 'GRID';
export type StitchedAlignMode = 'START' | 'CENTER' | 'END';

export interface PaddingBoxInput {
  top?: number;
  right?: number;
  bottom?: number;
  left?: number;
}

export interface CreateStitchedArtboardInput {
  sourceNodeIds: string[];
  parentId?: string;
  name?: string;
  layout?: StitchedLayoutMode;
  columns?: number;
  gap?: number;
  padding?: number | PaddingBoxInput;
  x?: number;
  y?: number;
  background?: unknown;
  fitWidth?: number;
  fitHeight?: number;
  align?: StitchedAlignMode;
  scaleMode?: ArtboardRefScaleMode;
  showTitleBar?: boolean;
  titleText?: string;
  titleFontSize?: number;
  titleColor?: unknown;
  itemCornerRadius?: number;
  index?: number;
}

export interface BuiltCreateStitchedArtboardResult {
  artboard: FrameNode;
  artboardId: NodeId;
  refNodes: ArtboardRefNode[];
  refNodeIds: NodeId[];
  titleNodeId?: NodeId;
  width: number;
  height: number;
  parentId: NodeId;
  ops: DocOp[];
}

function normalizePadding(raw: number | PaddingBoxInput | undefined): {
  top: number;
  right: number;
  bottom: number;
  left: number;
} {
  if (raw === undefined) {
    return { top: 48, right: 48, bottom: 48, left: 48 };
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) {
      throw new Error('padding must be a non-negative finite number.');
    }
    return { top: raw, right: raw, bottom: raw, left: raw };
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const pick = (v: number | undefined, fallback: number): number => {
      if (v === undefined) return fallback;
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
        throw new Error('padding side values must be non-negative finite numbers.');
      }
      return v;
    };
    return {
      top: pick(raw.top, 48),
      right: pick(raw.right, 48),
      bottom: pick(raw.bottom, 48),
      left: pick(raw.left, 48),
    };
  }
  throw new Error('padding must be a number or { top, right, bottom, left } object.');
}

function computeNonOverlappingOrigin(
  doc: DocumentState,
  parentId: NodeId
): { x: number; y: number } {
  const parent = doc.nodes[parentId];
  if (!parent || parent.childIds.length === 0) {
    return { x: 0, y: 0 };
  }
  let maxRight = -Infinity;
  let minTop = Infinity;
  for (const cid of parent.childIds) {
    const child = doc.nodes[cid];
    if (!child) continue;
    const rect = transformRect(child.transform, computeNodeLocalBounds(child));
    if (rect.x + rect.width > maxRight) maxRight = rect.x + rect.width;
    if (rect.y < minTop) minTop = rect.y;
  }
  if (!Number.isFinite(maxRight) || !Number.isFinite(minTop)) {
    return { x: 0, y: 0 };
  }
  return { x: Math.round(maxRight + 80), y: Math.round(minTop) };
}

function alignOffset(containerSize: number, itemSize: number, align: StitchedAlignMode): number {
  if (align === 'START') return 0;
  if (align === 'END') return containerSize - itemSize;
  return (containerSize - itemSize) * 0.5;
}

export function buildCreateStitchedArtboardOps(
  doc: DocumentState,
  input: CreateStitchedArtboardInput
): BuiltCreateStitchedArtboardResult {
  if (!Array.isArray(input.sourceNodeIds) || input.sourceNodeIds.length === 0) {
    throw new Error('sourceNodeIds must be a non-empty array of node IDs.');
  }

  const parentId = input.parentId ?? doc.activePageId;
  validateContainerParent(doc, parentId);

  const layout: StitchedLayoutMode = input.layout ?? 'VERTICAL';
  if (layout !== 'VERTICAL' && layout !== 'HORIZONTAL' && layout !== 'GRID') {
    throw new Error(`Invalid layout "${String(layout)}": expected VERTICAL, HORIZONTAL, or GRID.`);
  }

  const align: StitchedAlignMode = input.align ?? 'CENTER';
  if (align !== 'START' && align !== 'CENTER' && align !== 'END') {
    throw new Error(`Invalid align "${String(align)}": expected START, CENTER, or END.`);
  }

  const scaleMode = normalizeScaleMode(input.scaleMode);
  const gap = input.gap ?? 40;
  if (typeof gap !== 'number' || !Number.isFinite(gap) || gap < 0) {
    throw new Error('gap must be a non-negative finite number.');
  }

  const pad = normalizePadding(input.padding);
  const columns =
    input.columns === undefined
      ? 2
      : Math.max(1, Math.min(24, Math.floor(input.columns)));

  if (
    input.fitWidth !== undefined &&
    (typeof input.fitWidth !== 'number' || !Number.isFinite(input.fitWidth) || input.fitWidth <= 0)
  ) {
    throw new Error('fitWidth must be a positive finite number.');
  }
  if (
    input.fitHeight !== undefined &&
    (typeof input.fitHeight !== 'number' || !Number.isFinite(input.fitHeight) || input.fitHeight <= 0)
  ) {
    throw new Error('fitHeight must be a positive finite number.');
  }

  const itemCornerRadius = input.itemCornerRadius ?? 0;
  if (typeof itemCornerRadius !== 'number' || !Number.isFinite(itemCornerRadius) || itemCornerRadius < 0) {
    throw new Error('itemCornerRadius must be a non-negative finite number.');
  }

  const sources = input.sourceNodeIds.map((srcId) =>
    validateArtboardRefSource(doc, parentId, srcId)
  );

  const items = sources.map((src) => {
    const srcW = Math.max(1, src.size.width);
    const srcH = Math.max(1, src.size.height);
    let w = srcW;
    let h = srcH;
    if (layout === 'HORIZONTAL') {
      if (input.fitHeight !== undefined) {
        h = input.fitHeight;
        w = Math.max(1, (srcW / srcH) * input.fitHeight);
      } else if (input.fitWidth !== undefined) {
        w = input.fitWidth;
        h = Math.max(1, (srcH / srcW) * input.fitWidth);
      }
    } else {
      if (input.fitWidth !== undefined) {
        w = input.fitWidth;
        h = Math.max(1, (srcH / srcW) * input.fitWidth);
      } else if (input.fitHeight !== undefined) {
        h = input.fitHeight;
        w = Math.max(1, (srcW / srcH) * input.fitHeight);
      }
    }
    return {
      source: src,
      w: Math.round(w * 100) / 100,
      h: Math.round(h * 100) / 100,
      x: 0,
      y: 0,
    };
  });

  const name = input.name?.trim() ? input.name : 'Stitched Showcase';
  const artboardId = createNodeId();

  const showTitleBar = Boolean(input.showTitleBar);
  const titleFontSize = input.titleFontSize ?? 24;
  if (typeof titleFontSize !== 'number' || !Number.isFinite(titleFontSize) || titleFontSize <= 0) {
    throw new Error('titleFontSize must be a positive finite number.');
  }

  const titleNode = showTitleBar
    ? buildTextNode({
        parentId: artboardId,
        name: 'Title',
        text: input.titleText ?? name,
        x: pad.left,
        y: pad.top,
        fontSize: titleFontSize,
        fontWeight: 700,
        color: input.titleColor ?? { r: 0.08, g: 0.09, b: 0.12, a: 1 },
      })
    : undefined;

  const titleHeight = titleNode ? Math.max(titleFontSize * 1.4, titleNode.size.height) : 0;
  const contentTop = titleNode ? pad.top + titleHeight + gap : pad.top;
  const minContentWidth = titleNode ? titleNode.size.width : 0;

  let totalWidth = 1;
  let totalHeight = 1;

  if (layout === 'VERTICAL') {
    const maxItemW = Math.max(minContentWidth, ...items.map((it) => it.w));
    let curY = contentTop;
    for (let i = 0; i < items.length; i += 1) {
      const it = items[i]!;
      it.x = pad.left + alignOffset(maxItemW, it.w, align);
      it.y = curY;
      curY += it.h + (i < items.length - 1 ? gap : 0);
    }
    totalWidth = pad.left + maxItemW + pad.right;
    totalHeight = curY + pad.bottom;
  } else if (layout === 'HORIZONTAL') {
    const maxItemH = Math.max(...items.map((it) => it.h));
    let curX = pad.left;
    for (let i = 0; i < items.length; i += 1) {
      const it = items[i]!;
      it.x = curX;
      it.y = contentTop + alignOffset(maxItemH, it.h, align);
      curX += it.w + (i < items.length - 1 ? gap : 0);
    }
    const contentW = Math.max(minContentWidth, curX - pad.left);
    totalWidth = pad.left + contentW + pad.right;
    totalHeight = contentTop + maxItemH + pad.bottom;
  } else {
    const usedCols = Math.min(columns, items.length);
    const rowCount = Math.ceil(items.length / columns);
    const colWidths = new Array<number>(usedCols).fill(0);
    const rowHeights = new Array<number>(rowCount).fill(0);

    for (let i = 0; i < items.length; i += 1) {
      const r = Math.floor(i / columns);
      const c = i % columns;
      const it = items[i]!;
      if (it.w > colWidths[c]!) colWidths[c] = it.w;
      if (it.h > rowHeights[r]!) rowHeights[r] = it.h;
    }

    const colOffsets = new Array<number>(usedCols).fill(pad.left);
    for (let c = 1; c < usedCols; c += 1) {
      colOffsets[c] = colOffsets[c - 1]! + colWidths[c - 1]! + gap;
    }
    const rowOffsets = new Array<number>(rowCount).fill(contentTop);
    for (let r = 1; r < rowCount; r += 1) {
      rowOffsets[r] = rowOffsets[r - 1]! + rowHeights[r - 1]! + gap;
    }

    for (let i = 0; i < items.length; i += 1) {
      const r = Math.floor(i / columns);
      const c = i % columns;
      const it = items[i]!;
      it.x = colOffsets[c]! + alignOffset(colWidths[c]!, it.w, align);
      it.y = rowOffsets[r]! + alignOffset(rowHeights[r]!, it.h, align);
    }

    const gridW =
      colWidths.reduce((sum, w) => sum + w, 0) +
      gap * Math.max(0, usedCols - 1);
    const gridH =
      rowHeights.reduce((sum, h) => sum + h, 0) +
      gap * Math.max(0, rowCount - 1);
    const contentW = Math.max(minContentWidth, gridW);
    totalWidth = pad.left + contentW + pad.right;
    totalHeight = contentTop + gridH + pad.bottom;
  }

  const width = Math.max(1, Math.round(totalWidth * 100) / 100);
  const height = Math.max(1, Math.round(totalHeight * 100) / 100);

  const autoPos = computeNonOverlappingOrigin(doc, parentId);
  const artboardX =
    input.x !== undefined && Number.isFinite(input.x) ? input.x : autoPos.x;
  const artboardY =
    input.y !== undefined && Number.isFinite(input.y) ? input.y : autoPos.y;

  const defaultBg: Paint[] = [
    {
      id: createNodeId(),
      type: 'SOLID',
      visible: true,
      opacity: 1,
      blendMode: 'NORMAL',
      color: { r: 0.97, g: 0.975, b: 0.985, a: 1 },
    },
  ];
  const fills = normalizeFillsInput(undefined, input.background, defaultBg);

  const artboard = buildFrameNode({
    id: artboardId,
    parentId,
    name,
    x: artboardX,
    y: artboardY,
    width,
    height,
    isArtboard: true,
    clipContent: true,
    fills,
  });

  const ops: DocOp[] = [
    {
      op: 'create_node',
      parentId,
      ...(input.index !== undefined ? { index: input.index } : {}),
      node: artboard,
    },
  ];

  if (titleNode) {
    ops.push({
      op: 'create_node',
      parentId: artboardId,
      node: titleNode,
    });
  }

  const cornerRadii =
    itemCornerRadius > 0
      ? ([
          itemCornerRadius,
          itemCornerRadius,
          itemCornerRadius,
          itemCornerRadius,
        ] as [number, number, number, number])
      : undefined;

  const refNodes: ArtboardRefNode[] = [];
  const refNodeIds: NodeId[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const it = items[i]!;
    const refId = createNodeId();
    const refNode: ArtboardRefNode = {
      ...createBaseNodeFields('ARTBOARD_REF', {
        id: refId,
        name: `${it.source.name} Ref`,
        parentId: artboardId,
        transform: [1, 0, 0, 1, Math.round(it.x * 100) / 100, Math.round(it.y * 100) / 100],
        size: { width: Math.max(1, it.w), height: Math.max(1, it.h) },
        fills: [],
        strokes: [],
        effects: [],
      }),
      sourceNodeId: it.source.id,
      scaleMode,
      clipContent: true,
      ...(cornerRadii !== undefined ? { cornerRadii } : {}),
    };
    refNodes.push(refNode);
    refNodeIds.push(refId);
    ops.push({
      op: 'create_node',
      parentId: artboardId,
      node: refNode,
    });
  }

  return {
    artboard,
    artboardId,
    refNodes,
    refNodeIds,
    ...(titleNode ? { titleNodeId: titleNode.id } : {}),
    width,
    height,
    parentId,
    ops,
  };
}
