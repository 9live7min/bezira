import { strToU8 } from 'fflate';
import {
  AssetRecordSchema,
  cloneDocument,
  createBaseNodeFields,
  createNodeId,
  validateDocumentState,
  type AssetRecord,
  type DocumentState,
  type DocumentStore,
  type Matrix2D,
  type NodeId,
  type Paint,
  type SceneNode,
  type TransactionResult,
} from '@vector/core-doc';
import {
  collectFontInventory,
  GFXPROJ_FORMAT_VERSION,
  GfxProjError,
  sanitizeDocumentForPersistence,
  type FontInventoryEntry,
  type GfxProjManifest,
  type ProjectSnapshot,
} from './gfxproj.js';
import { sha256Hex } from './sha256.js';

export interface MigrationResult {
  manifest: GfxProjManifest;
  document: DocumentState;
  migratedFrom: string;
  notes: string[];
}

export interface CreateManualSnapshotOptions {
  author?: string;
  createdAt?: string;
}

export interface PackageProjectAssetsOptions {
  embedExternal?: boolean;
  pruneUnused?: boolean;
}

export interface PackageProjectAssetsResult {
  document: DocumentState;
  assets: Record<string, Uint8Array>;
  packagedAssetIds: string[];
  missingExternalAssetIds: string[];
  unreferencedAssetIds: string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isSupportedLegacyVersion(version: unknown): version is string {
  if (typeof version !== 'string') return false;
  return /^0\.\d+\.(?:\d+|x)$/i.test(version.trim());
}

function inferExtensionFromAsset(asset: AssetRecord): string {
  if (asset.fileName) {
    const dotIdx = asset.fileName.lastIndexOf('.');
    if (dotIdx >= 0 && dotIdx < asset.fileName.length - 1) {
      const ext = asset.fileName.slice(dotIdx).toLowerCase();
      if (/^\.[a-z0-9]+$/.test(ext)) {
        return ext;
      }
    }
  }
  const mime = asset.mimeType.toLowerCase();
  if (mime === 'image/png') return '.png';
  if (mime === 'image/jpeg' || mime === 'image/jpg') return '.jpg';
  if (mime === 'image/webp') return '.webp';
  if (mime === 'image/svg+xml') return '.svg';
  if (mime === 'image/gif') return '.gif';
  return '.bin';
}

function normalizeLegacyNode(
  rawNode: Record<string, unknown>,
  notes: string[],
  recordedNotes: Set<string>
): Record<string, unknown> {
  const addNote = (note: string) => {
    if (!recordedNotes.has(note)) {
      recordedNotes.add(note);
      notes.push(note);
    }
  };

  const node = cloneDocument(rawNode);
  const nodeType = typeof node.type === 'string' ? node.type : '';
  const nodeId = typeof node.id === 'string' ? node.id : '';

  const baseDefaults = createBaseNodeFields(
    (nodeType || 'GROUP') as SceneNode['type'],
    {
      id: nodeId || createNodeId(),
      name: typeof node.name === 'string' ? node.name : nodeType || 'Layer',
      blendMode:
        nodeType === 'DOCUMENT' || nodeType === 'PAGE'
          ? 'PASS_THROUGH'
          : 'NORMAL',
      size:
        nodeType === 'DOCUMENT' || nodeType === 'PAGE'
          ? { width: 0, height: 0 }
          : { width: 100, height: 100 },
    }
  ) as unknown as Record<string, unknown>;

  // Convert legacy x/y positional fields into Matrix2D transform if transform is absent
  if (!Array.isArray(node.transform)) {
    const x = typeof node.x === 'number' ? node.x : 0;
    const y = typeof node.y === 'number' ? node.y : 0;
    node.transform = [1, 0, 0, 1, x, y] satisfies Matrix2D;
    if ('x' in node || 'y' in node) {
      addNote('Converted legacy x/y coordinates to Matrix2D transform.');
    }
  }
  delete node.x;
  delete node.y;

  if (!isPlainObject(node.transformOrigin)) {
    node.transformOrigin = { x: 0.5, y: 0.5 };
    addNote('Added default transformOrigin { x: 0.5, y: 0.5 } to legacy nodes.');
  }

  // Convert legacy layoutGrow / layoutSizing fields
  if (typeof node.layoutSizingHorizontal !== 'string') {
    if (node.layoutGrow === 1) {
      node.layoutSizingHorizontal = 'FILL';
      addNote('Migrated legacy layoutGrow to layoutSizingHorizontal = "FILL".');
    } else {
      node.layoutSizingHorizontal = 'FIXED';
      addNote('Added default layoutSizingHorizontal = "FIXED" to legacy nodes.');
    }
  }
  if (typeof node.layoutSizingVertical !== 'string') {
    if (node.layoutAlign === 'STRETCH') {
      node.layoutSizingVertical = 'FILL';
      addNote('Migrated legacy layoutAlign="STRETCH" to layoutSizingVertical = "FILL".');
    } else {
      node.layoutSizingVertical = 'FIXED';
      addNote('Added default layoutSizingVertical = "FIXED" to legacy nodes.');
    }
  }
  delete node.layoutGrow;

  // Populate missing BaseNode fields
  for (const [key, defaultVal] of Object.entries(baseDefaults)) {
    if (node[key] === undefined) {
      node[key] = cloneDocument(defaultVal);
    }
  }

  // Node-type-specific legacy migrations
  if (nodeType === 'DOCUMENT') {
    node.formatVersion = GFXPROJ_FORMAT_VERSION;
    if (typeof node.version !== 'number') {
      node.version = 0;
    }
  } else if (nodeType === 'PAGE') {
    if (!Array.isArray(node.guides)) node.guides = [];
    if (typeof node.layoutGridVisible !== 'boolean') {
      node.layoutGridVisible = true;
    }
    if (!isPlainObject(node.background)) {
      node.background = { r: 0.11, g: 0.115, b: 0.13, a: 1 };
    }
  } else if (nodeType === 'FRAME') {
    if (typeof node.clipContent !== 'boolean') node.clipContent = true;
    if (!Array.isArray(node.layoutGrids)) node.layoutGrids = [];
    if (typeof node.isArtboard !== 'boolean') node.isArtboard = false;
    if (isPlainObject(node.autoLayout)) {
      const al = node.autoLayout;
      if (typeof al.mode !== 'string') al.mode = 'NONE';
      if (typeof al.primaryAxisSizingMode !== 'string') {
        al.primaryAxisSizingMode = 'FIXED';
      }
      if (typeof al.counterAxisSizingMode !== 'string') {
        al.counterAxisSizingMode = 'FIXED';
      }
      if (typeof al.primaryAxisAlignItems !== 'string') {
        al.primaryAxisAlignItems = 'MIN';
      }
      if (typeof al.counterAxisAlignItems !== 'string') {
        al.counterAxisAlignItems = 'MIN';
      }
      if (typeof al.paddingTop !== 'number') al.paddingTop = 0;
      if (typeof al.paddingRight !== 'number') al.paddingRight = 0;
      if (typeof al.paddingBottom !== 'number') al.paddingBottom = 0;
      if (typeof al.paddingLeft !== 'number') al.paddingLeft = 0;
      if (typeof al.itemSpacing !== 'number') al.itemSpacing = 0;
      if (typeof al.counterAxisSpacing !== 'number') al.counterAxisSpacing = 0;
      if (typeof al.strokesIncludedInLayout !== 'boolean') {
        al.strokesIncludedInLayout = false;
      }
    }
  } else if (nodeType === 'SECTION') {
    if (!isPlainObject(node.background)) {
      node.background = { r: 0.16, g: 0.17, b: 0.2, a: 0.5 };
    }
  } else if (nodeType === 'SHAPE') {
    if (typeof node.shapeKind !== 'string') {
      node.shapeKind = 'RECTANGLE';
    }
  } else if (nodeType === 'VECTOR_PATH') {
    if (typeof node.fillRule !== 'string') node.fillRule = 'nonzero';
    if (!isPlainObject(node.network)) {
      node.network = { vertices: [], segments: [], regions: [] };
    }
  } else if (nodeType === 'TEXT') {
    if (typeof node.rawText !== 'string') node.rawText = '';
    if (!Array.isArray(node.runs)) node.runs = [];
    if (typeof node.boxMode !== 'string') node.boxMode = 'POINT';
    if (typeof node.writingMode !== 'string') node.writingMode = 'HORIZONTAL_TB';
    if (typeof node.verticalAlign !== 'string') node.verticalAlign = 'TOP';
    if (typeof node.textAlign !== 'string') node.textAlign = 'LEFT';
  } else if (nodeType === 'IMAGE') {
    if (typeof node.scaleMode !== 'string') node.scaleMode = 'FILL';
    if (!Array.isArray(node.printTextures)) node.printTextures = [];
    if (!isPlainObject(node.adjustments)) {
      node.adjustments = {
        exposure: 0,
        contrast: 0,
        hue: 0,
        saturation: 0,
        temperature: 0,
        tint: 0,
        grayscale: false,
        levels: { black: 0, gamma: 1, white: 1 },
        curves: {
          master: [
            { x: 0, y: 0 },
            { x: 1, y: 1 },
          ],
        },
        sharpen: 0,
      };
    }
  } else if (nodeType === 'COMPONENT' || nodeType === 'COMPONENT_SET') {
    if (typeof node.description !== 'string') node.description = '';
    if (!isPlainObject(node.propertyDefs)) node.propertyDefs = {};
  } else if (nodeType === 'INSTANCE') {
    if (!isPlainObject(node.overrides)) node.overrides = {};
  } else if (nodeType === 'ARTBOARD_REF') {
    if (
      node.scaleMode !== 'CONTAIN' &&
      node.scaleMode !== 'COVER' &&
      node.scaleMode !== 'STRETCH'
    ) {
      node.scaleMode = 'CONTAIN';
    }
    if (typeof node.clipContent !== 'boolean') {
      node.clipContent = true;
    }
  }

  return node;
}

export function migrateProjectFormat(
  rawManifest: Record<string, unknown>,
  rawDocument: Record<string, unknown>
): MigrationResult {
  if (!isPlainObject(rawManifest) || !isPlainObject(rawDocument)) {
    throw new GfxProjError(
      'VALIDATION_ERROR',
      'rawManifest and rawDocument must be plain JSON objects.'
    );
  }

  const manifestVersion = rawManifest.formatVersion;
  const docVersion = rawDocument.formatVersion;
  const sourceVersion =
    typeof manifestVersion === 'string'
      ? manifestVersion
      : typeof docVersion === 'string'
        ? docVersion
        : undefined;

  if (!sourceVersion) {
    throw new GfxProjError(
      'UNSUPPORTED_VERSION',
      'Missing formatVersion in manifest/document.'
    );
  }

  const isLegacy = isSupportedLegacyVersion(sourceVersion);
  if (sourceVersion !== GFXPROJ_FORMAT_VERSION && !isLegacy) {
    throw new GfxProjError(
      'UNSUPPORTED_VERSION',
      `Unsupported .gfxproj formatVersion "${sourceVersion}". Expected "${GFXPROJ_FORMAT_VERSION}" or legacy 0.x.`
    );
  }

  const notes: string[] = [];
  const recordedNotes = new Set<string>();
  const doc = cloneDocument(rawDocument);

  doc.formatVersion = GFXPROJ_FORMAT_VERSION;
  if (typeof doc.version !== 'number' || !Number.isInteger(doc.version) || doc.version < 0) {
    doc.version = 0;
    notes.push('Initialized missing document version to 0.');
  }

  if (!isPlainObject(doc.styles)) {
    doc.styles = {};
    notes.push('Initialized missing styles registry.');
  }
  if (!isPlainObject(doc.variableCollections)) {
    doc.variableCollections = {};
    notes.push('Initialized missing variableCollections registry.');
  }
  if (!isPlainObject(doc.variables)) {
    doc.variables = {};
    notes.push('Initialized missing variables registry.');
  }
  if (!isPlainObject(doc.assets)) {
    doc.assets = {};
    notes.push('Initialized missing assets registry.');
  }

  if (!isPlainObject(doc.nodes)) {
    throw new GfxProjError(
      'VALIDATION_ERROR',
      'Document is missing required "nodes" map.'
    );
  }

  const migratedNodes: Record<string, Record<string, unknown>> = {};
  for (const [nodeId, rawNode] of Object.entries(doc.nodes)) {
    if (!isPlainObject(rawNode)) {
      throw new GfxProjError(
        'VALIDATION_ERROR',
        `Node "${nodeId}" must be an object.`
      );
    }
    migratedNodes[nodeId] = normalizeLegacyNode(rawNode, notes, recordedNotes);
  }
  doc.nodes = migratedNodes;

  if (!Array.isArray(doc.pageIds)) {
    const docNode = typeof doc.id === 'string' ? migratedNodes[doc.id] : undefined;
    if (docNode && Array.isArray(docNode.childIds)) {
      doc.pageIds = [...docNode.childIds];
    } else {
      doc.pageIds = Object.values(migratedNodes)
        .filter((n) => n.type === 'PAGE')
        .map((n) => String(n.id));
    }
    notes.push('Reconstructed missing pageIds list.');
  }

  if (typeof doc.activePageId !== 'string' || !migratedNodes[doc.activePageId]) {
    const firstPageId = Array.isArray(doc.pageIds) ? doc.pageIds[0] : undefined;
    if (typeof firstPageId === 'string' && migratedNodes[firstPageId]) {
      doc.activePageId = firstPageId;
      notes.push('Restored missing activePageId from first page.');
    }
  }

  if (!Array.isArray(doc.componentIds)) {
    doc.componentIds = Object.values(migratedNodes)
      .filter((n) => n.type === 'COMPONENT' || n.type === 'COMPONENT_SET')
      .map((n) => String(n.id));
    notes.push('Reconstructed missing componentIds index.');
  }

  // Sync DOCUMENT node aliases
  const rootDocNode = typeof doc.id === 'string' ? migratedNodes[doc.id] : undefined;
  if (rootDocNode && rootDocNode.type === 'DOCUMENT') {
    rootDocNode.formatVersion = GFXPROJ_FORMAT_VERSION;
    rootDocNode.version = doc.version;
    rootDocNode.activePageId = doc.activePageId;
    rootDocNode.pageIds = [...(doc.pageIds as string[])];
  }

  const nowIso = new Date().toISOString();
  if (!isPlainObject(doc.metadata)) {
    doc.metadata = {
      title:
        typeof rawManifest.title === 'string'
          ? rawManifest.title
          : typeof rootDocNode?.name === 'string'
            ? rootDocNode.name
            : 'Migrated Vector Document',
      units: 'px',
      colorProfile: { mode: 'sRGB' },
      createdAt:
        typeof rawManifest.createdAt === 'string'
          ? rawManifest.createdAt
          : nowIso,
      updatedAt:
        typeof rawManifest.updatedAt === 'string'
          ? rawManifest.updatedAt
          : nowIso,
    };
    notes.push('Synthesized missing document metadata.');
  } else {
    const meta = doc.metadata;
    if (typeof meta.title !== 'string') {
      meta.title =
        typeof rawManifest.title === 'string'
          ? rawManifest.title
          : 'Migrated Vector Document';
    }
    if (
      meta.units !== 'px' &&
      meta.units !== 'mm' &&
      meta.units !== 'pt' &&
      meta.units !== 'in'
    ) {
      meta.units = 'px';
    }
    if (!isPlainObject(meta.colorProfile)) {
      meta.colorProfile = { mode: 'sRGB' };
      notes.push('Added default sRGB colorProfile to metadata.');
    }
    if (typeof meta.createdAt !== 'string') {
      meta.createdAt =
        typeof rawManifest.createdAt === 'string'
          ? rawManifest.createdAt
          : nowIso;
    }
    if (typeof meta.updatedAt !== 'string') {
      meta.updatedAt =
        typeof rawManifest.updatedAt === 'string'
          ? rawManifest.updatedAt
          : nowIso;
    }
  }

  const validated = validateDocumentState(doc);
  if (!validated.success) {
    const details = validated.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    throw new GfxProjError(
      'VALIDATION_ERROR',
      `Migrated document failed 1.0.0 schema validation: ${details}`
    );
  }

  const document = sanitizeDocumentForPersistence(validated.data);
  const allAssets = Object.values(document.assets);

  const embeddedAssets: AssetRecord[] = Array.isArray(rawManifest.embeddedAssets)
    ? rawManifest.embeddedAssets
        .map((a) => AssetRecordSchema.safeParse(a))
        .filter((r) => r.success)
        .map((r) => r.data)
    : allAssets.filter((a) => a.storage === 'EMBEDDED');

  const externalAssets: AssetRecord[] = Array.isArray(rawManifest.externalAssets)
    ? rawManifest.externalAssets
        .map((a) => AssetRecordSchema.safeParse(a))
        .filter((r) => r.success)
        .map((r) => r.data)
    : allAssets.filter((a) => a.storage === 'EXTERNAL');

  const fontInventory: FontInventoryEntry[] = Array.isArray(
    rawManifest.fontInventory
  )
    ? (rawManifest.fontInventory as FontInventoryEntry[])
    : collectFontInventory(document);

  const canonicalBytes = strToU8(JSON.stringify(document));
  const manifest: GfxProjManifest = {
    formatVersion: GFXPROJ_FORMAT_VERSION,
    docId: document.id,
    title:
      typeof rawManifest.title === 'string'
        ? rawManifest.title
        : document.metadata.title,
    createdAt:
      typeof rawManifest.createdAt === 'string'
        ? rawManifest.createdAt
        : document.metadata.createdAt,
    updatedAt:
      typeof rawManifest.updatedAt === 'string'
        ? rawManifest.updatedAt
        : document.metadata.updatedAt,
    activePageId: document.activePageId,
    embeddedAssets,
    externalAssets,
    fontInventory,
    sha256: sha256Hex(canonicalBytes),
  };

  if (isLegacy) {
    notes.unshift(
      `Migrated project from formatVersion "${sourceVersion}" to "${GFXPROJ_FORMAT_VERSION}".`
    );
  }

  return {
    manifest,
    document,
    migratedFrom: sourceVersion,
    notes,
  };
}

export function createManualSnapshot(
  doc: DocumentState,
  label: string,
  options: CreateManualSnapshotOptions = {}
): ProjectSnapshot {
  const cleanDoc = sanitizeDocumentForPersistence(doc);
  return {
    id: `snap_${createNodeId()}`,
    label,
    version: cleanDoc.version,
    createdAt: options.createdAt ?? new Date().toISOString(),
    ...(options.author ? { author: options.author } : {}),
    document: cleanDoc,
  };
}

function collectSubtreePreOrder(
  nodes: Record<NodeId, SceneNode>,
  rootId: NodeId
): SceneNode[] {
  const result: SceneNode[] = [];
  const stack: NodeId[] = [rootId];
  const visited = new Set<NodeId>();
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const node = nodes[id];
    if (!node) continue;
    result.push(node);
    for (let i = node.childIds.length - 1; i >= 0; i -= 1) {
      stack.push(node.childIds[i]);
    }
  }
  return result;
}

function stripNodeParentAndChildren(node: SceneNode): SceneNode {
  const cloned = cloneDocument(node);
  cloned.childIds = [];
  return cloned;
}

function buildNodePatchFromTarget(
  current: SceneNode,
  target: SceneNode
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  const currObj = current as unknown as Record<string, unknown>;
  const targetObj = target as unknown as Record<string, unknown>;

  for (const key of Object.keys(targetObj)) {
    if (key === 'id' || key === 'type' || key === 'parentId' || key === 'childIds') {
      continue;
    }
    if (JSON.stringify(currObj[key]) !== JSON.stringify(targetObj[key])) {
      patch[key] = cloneDocument(targetObj[key]);
    }
  }
  for (const key of Object.keys(currObj)) {
    if (
      key !== 'id' &&
      key !== 'type' &&
      key !== 'parentId' &&
      key !== 'childIds' &&
      !(key in targetObj)
    ) {
      patch[key] = undefined;
    }
  }
  return patch;
}

export function restoreSnapshotToStore(
  store: DocumentStore,
  snapshot: ProjectSnapshot
): TransactionResult {
  const validated = validateDocumentState(snapshot.document);
  if (!validated.success) {
    return {
      ok: false,
      txId: `restore_${snapshot.id}`,
      error: {
        code: 'VALIDATION_ERROR',
        message: `Invalid snapshot document: ${validated.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')}`,
      },
    };
  }

  const currentDoc = store.getState();
  const targetDoc = sanitizeDocumentForPersistence(validated.data);
  const ops: Parameters<DocumentStore['dispatch']>[0]['ops'] = [];

  // 1. Delete all non-PAGE children under every existing PAGE in currentDoc
  for (const pageId of currentDoc.pageIds) {
    const page = currentDoc.nodes[pageId];
    if (!page) continue;
    for (const childId of page.childIds) {
      ops.push({ op: 'delete_node', nodeId: childId });
    }
  }

  // 2. Ensure target pages exist under currentDoc.id (remapping root DOCUMENT ID if snapshot came from another docId)
  const targetDocRootId = targetDoc.id;
  const pageIdSet = new Set(targetDoc.pageIds);

  for (const targetPageId of targetDoc.pageIds) {
    const targetPage = targetDoc.nodes[targetPageId];
    if (!targetPage || targetPage.type !== 'PAGE') continue;

    const existingPage = currentDoc.nodes[targetPageId];
    if (!existingPage) {
      const cleanPage = stripNodeParentAndChildren(targetPage);
      cleanPage.parentId = currentDoc.id;
      ops.push({
        op: 'create_node',
        parentId: currentDoc.id,
        node: cleanPage,
      });
    } else if (existingPage.type === 'PAGE') {
      const patch = buildNodePatchFromTarget(existingPage, targetPage);
      if (Object.keys(patch).length > 0) {
        ops.push({
          op: 'update_node',
          nodeId: targetPageId,
          patch,
        });
      }
    }
  }

  // Point activePageId to target activePageId before removing obsolete pages
  if (currentDoc.activePageId !== targetDoc.activePageId) {
    ops.push({
      op: 'update_node',
      nodeId: currentDoc.id,
      patch: { activePageId: targetDoc.activePageId },
    });
  }

  // Remove old pages not present in target snapshot
  for (const oldPageId of currentDoc.pageIds) {
    if (!pageIdSet.has(oldPageId)) {
      ops.push({ op: 'delete_node', nodeId: oldPageId });
    }
  }

  // Reorder target pages to match targetDoc.pageIds
  for (let i = 0; i < targetDoc.pageIds.length; i += 1) {
    ops.push({
      op: 'move_node',
      nodeId: targetDoc.pageIds[i],
      newParentId: currentDoc.id,
      index: i,
    });
  }

  // Sync DOCUMENT node fields & metadata
  const currRootNode = currentDoc.nodes[currentDoc.id];
  const targetRootNode = targetDoc.nodes[targetDocRootId];
  if (currRootNode && targetRootNode) {
    const rootPatch = buildNodePatchFromTarget(currRootNode, targetRootNode);
    delete rootPatch.version;
    delete rootPatch.pageIds;
    delete rootPatch.formatVersion;
    if (Object.keys(rootPatch).length > 0) {
      ops.push({
        op: 'update_node',
        nodeId: currentDoc.id,
        patch: rootPatch,
      });
    }
  }
  ops.push({
    op: 'set_metadata',
    patch: cloneDocument(targetDoc.metadata),
  });

  // 3. Sync registries: assets, variableCollections, variables, styles
  for (const oldAssetId of Object.keys(currentDoc.assets)) {
    if (!targetDoc.assets[oldAssetId]) {
      ops.push({ op: 'delete_asset', assetId: oldAssetId });
    }
  }
  for (const asset of Object.values(targetDoc.assets)) {
    ops.push({ op: 'set_asset', asset: cloneDocument(asset) });
  }

  for (const oldColId of Object.keys(currentDoc.variableCollections)) {
    if (!targetDoc.variableCollections[oldColId]) {
      ops.push({ op: 'delete_variable_collection', collectionId: oldColId });
    }
  }
  for (const collection of Object.values(targetDoc.variableCollections)) {
    ops.push({
      op: 'set_variable_collection',
      collection: cloneDocument(collection),
    });
  }

  for (const oldVarId of Object.keys(currentDoc.variables)) {
    if (!targetDoc.variables[oldVarId]) {
      ops.push({ op: 'delete_variable', variableId: oldVarId });
    }
  }
  for (const variable of Object.values(targetDoc.variables)) {
    ops.push({ op: 'set_variable', variable: cloneDocument(variable) });
  }

  for (const oldStyleId of Object.keys(currentDoc.styles)) {
    if (!targetDoc.styles[oldStyleId]) {
      ops.push({ op: 'delete_style', styleId: oldStyleId });
    }
  }
  for (const style of Object.values(targetDoc.styles)) {
    ops.push({ op: 'set_style', style: cloneDocument(style) });
  }

  // 4. Recreate all page subtrees in pre-order
  for (const targetPageId of targetDoc.pageIds) {
    const targetPage = targetDoc.nodes[targetPageId];
    if (!targetPage) continue;
    for (const topChildId of targetPage.childIds) {
      const subtree = collectSubtreePreOrder(targetDoc.nodes, topChildId);
      for (const sub of subtree) {
        const cleanSub = stripNodeParentAndChildren(sub);
        const parentId =
          sub.parentId === targetDocRootId ? currentDoc.id : sub.parentId!;
        ops.push({
          op: 'create_node',
          parentId,
          node: cleanSub,
        });
      }
    }
  }

  return store.dispatch({
    txId: `restore_snap_${snapshot.id}_${createNodeId()}`,
    actor: 'system',
    label: `Restore snapshot: ${snapshot.label}`,
    conflictPolicy: 'FORCE',
    ops,
  });
}

function collectReferencedAssetIds(doc: DocumentState): Set<string> {
  const referenced = new Set<string>();
  const scanPaints = (paints: Paint[] | undefined) => {
    if (!paints) return;
    for (const p of paints) {
      if (p.type === 'IMAGE') {
        referenced.add(p.assetId);
      }
    }
  };

  for (const node of Object.values(doc.nodes)) {
    scanPaints(node.fills);
    for (const stroke of node.strokes) {
      scanPaints(stroke.paints);
    }
    if (node.type === 'IMAGE') {
      referenced.add(node.assetId);
    } else if (node.type === 'TEXT') {
      for (const run of node.runs) {
        scanPaints(run.fills);
      }
    }
  }

  for (const style of Object.values(doc.styles)) {
    if (style.styleType === 'PAINT' && Array.isArray(style.value)) {
      scanPaints(style.value as Paint[]);
    } else if (
      style.styleType === 'TEXT' &&
      !Array.isArray(style.value) &&
      style.value.fills
    ) {
      scanPaints(style.value.fills);
    }
  }

  return referenced;
}

export function packageProjectAssets(
  doc: DocumentState,
  assets: Record<string, Uint8Array>,
  options: PackageProjectAssetsOptions = {}
): PackageProjectAssetsResult {
  const cleanDoc = sanitizeDocumentForPersistence(doc);
  const referencedIds = collectReferencedAssetIds(cleanDoc);
  const packagedAssets: Record<string, Uint8Array> = {};
  const packagedAssetIds: string[] = [];
  const missingExternalAssetIds: string[] = [];
  const unreferencedAssetIds: string[] = [];

  for (const [assetId, record] of Object.entries(cleanDoc.assets)) {
    const isReferenced = referencedIds.has(assetId);
    if (!isReferenced) {
      unreferencedAssetIds.push(assetId);
      if (options.pruneUnused) {
        delete cleanDoc.assets[assetId];
        continue;
      }
    }

    const rawBytes = assets[assetId];
    if (record.storage === 'EXTERNAL') {
      if (options.embedExternal) {
        if (rawBytes instanceof Uint8Array) {
          record.storage = 'EMBEDDED';
          record.sha256 = sha256Hex(rawBytes);
          record.pathOrArchiveKey = `assets/${assetId}${inferExtensionFromAsset(record)}`;
          packagedAssets[assetId] = rawBytes;
          packagedAssetIds.push(assetId);
        } else {
          missingExternalAssetIds.push(assetId);
        }
      } else if (rawBytes instanceof Uint8Array) {
        packagedAssets[assetId] = rawBytes;
        packagedAssetIds.push(assetId);
      }
    } else {
      if (rawBytes instanceof Uint8Array) {
        record.sha256 = sha256Hex(rawBytes);
        if (!record.pathOrArchiveKey.startsWith('assets/')) {
          record.pathOrArchiveKey = `assets/${assetId}${inferExtensionFromAsset(record)}`;
        }
        packagedAssets[assetId] = rawBytes;
        packagedAssetIds.push(assetId);
      }
    }
  }

  return {
    document: cleanDoc,
    assets: packagedAssets,
    packagedAssetIds,
    missingExternalAssetIds,
    unreferencedAssetIds,
  };
}
