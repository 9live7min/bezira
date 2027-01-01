import { nanoid } from 'nanoid';
import type {
  BaseNode,
  ConstraintsSpec,
  DocumentNode,
  DocumentState,
  Matrix2D,
  NodeId,
  NodeType,
  PageNode,
} from './types.js';

export const FORMAT_VERSION = '1.0.0';

export const IDENTITY_MATRIX: Matrix2D = [1, 0, 0, 1, 0, 0];

export const DEFAULT_CONSTRAINTS: ConstraintsSpec = {
  horizontal: 'LEFT',
  vertical: 'TOP',
};

export function createNodeId(): NodeId {
  return nanoid(12);
}

export function createBaseNodeFields<T extends NodeType>(
  type: T,
  overrides: Partial<Omit<BaseNode, 'type'>> & { id?: NodeId; name?: string } = {}
): Omit<BaseNode, 'type'> & { type: T } {
  return {
    id: overrides.id ?? createNodeId(),
    type,
    name: overrides.name ?? type,
    parentId: overrides.parentId ?? null,
    childIds: overrides.childIds ? [...overrides.childIds] : [],
    visible: overrides.visible ?? true,
    locked: overrides.locked ?? false,
    opacity: overrides.opacity ?? 1,
    blendMode: overrides.blendMode ?? 'NORMAL',
    transform: overrides.transform
      ? ([...overrides.transform] as Matrix2D)
      : ([...IDENTITY_MATRIX] as Matrix2D),
    transformOrigin: overrides.transformOrigin
      ? { ...overrides.transformOrigin }
      : { x: 0.5, y: 0.5 },
    size: overrides.size
      ? { ...overrides.size }
      : { width: 100, height: 100 },
    constraints: overrides.constraints
      ? { ...overrides.constraints }
      : { ...DEFAULT_CONSTRAINTS },
    layoutSizingHorizontal: overrides.layoutSizingHorizontal ?? 'FIXED',
    layoutSizingVertical: overrides.layoutSizingVertical ?? 'FIXED',
    fills: overrides.fills ?? [],
    strokes: overrides.strokes ?? [],
    effects: overrides.effects ?? [],
    ...(overrides.layoutAlign !== undefined
      ? { layoutAlign: overrides.layoutAlign }
      : {}),
    ...(overrides.layoutPositioning !== undefined
      ? { layoutPositioning: overrides.layoutPositioning }
      : {}),
    ...(overrides.minWidth !== undefined ? { minWidth: overrides.minWidth } : {}),
    ...(overrides.maxWidth !== undefined ? { maxWidth: overrides.maxWidth } : {}),
    ...(overrides.minHeight !== undefined
      ? { minHeight: overrides.minHeight }
      : {}),
    ...(overrides.maxHeight !== undefined
      ? { maxHeight: overrides.maxHeight }
      : {}),
    ...(overrides.fillStyleId !== undefined
      ? { fillStyleId: overrides.fillStyleId }
      : {}),
    ...(overrides.strokeStyleId !== undefined
      ? { strokeStyleId: overrides.strokeStyleId }
      : {}),
    ...(overrides.effectStyleId !== undefined
      ? { effectStyleId: overrides.effectStyleId }
      : {}),
    ...(overrides.isMask !== undefined ? { isMask: overrides.isMask } : {}),
    ...(overrides.maskType !== undefined ? { maskType: overrides.maskType } : {}),
    ...(overrides.boundVariables !== undefined
      ? { boundVariables: overrides.boundVariables }
      : {}),
    ...(overrides.pluginData !== undefined
      ? { pluginData: overrides.pluginData }
      : {}),
  };
}

export function createEmptyDocument(title = 'Untitled Bezira Document'): DocumentState {
  const now = new Date().toISOString();
  const docId = createNodeId();
  const pageId = createNodeId();

  const docNode: DocumentNode = {
    ...createBaseNodeFields('DOCUMENT', {
      id: docId,
      name: title,
      parentId: null,
      childIds: [pageId],
      blendMode: 'PASS_THROUGH',
      size: { width: 0, height: 0 },
    }),
    formatVersion: FORMAT_VERSION,
    version: 0,
    activePageId: pageId,
    pageIds: [pageId],
  };

  const pageNode: PageNode = {
    ...createBaseNodeFields('PAGE', {
      id: pageId,
      name: 'Page 1',
      parentId: docId,
      childIds: [],
      blendMode: 'PASS_THROUGH',
      size: { width: 0, height: 0 },
    }),
    guides: [],
    layoutGridVisible: true,
    background: { r: 0.11, g: 0.115, b: 0.13, a: 1 },
  };

  return {
    id: docId,
    formatVersion: FORMAT_VERSION,
    version: 0,
    activePageId: pageId,
    pageIds: [pageId],
    nodes: {
      [docId]: docNode,
      [pageId]: pageNode,
    },
    styles: {},
    variableCollections: {},
    variables: {},
    componentIds: [],
    assets: {},
    metadata: {
      title,
      units: 'px',
      colorProfile: { mode: 'sRGB' },
      createdAt: now,
      updatedAt: now,
    },
  };
}

export function cloneDocument<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (value instanceof Date) {
    return new Date(value.getTime()) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => cloneDocument(item)) as unknown as T;
  }
  if (value instanceof Uint8Array) {
    return new Uint8Array(value) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = cloneDocument(v);
  }
  return out as T;
}
