import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import {
  AssetRecordSchema,
  cloneDocument,
  validateDocOp,
  validateDocumentState,
  validateTransaction,
  type AssetRecord,
  type DocumentState,
  type HistoryEntry,
  type NodeId,
  type SceneNode,
} from '@vector/core-doc';
import { sha256Hex } from './sha256.js';
import {
  isSupportedLegacyVersion,
  migrateProjectFormat,
} from './migration.js';

export const GFXPROJ_FORMAT_VERSION = '1.0.0' as const;

export type GfxProjErrorCode =
  | 'INVALID_ARCHIVE'
  | 'MISSING_REQUIRED_FILE'
  | 'INVALID_JSON'
  | 'UNSUPPORTED_VERSION'
  | 'CHECKSUM_MISMATCH'
  | 'VALIDATION_ERROR'
  | 'UNSAFE_PATH';

export class GfxProjError extends Error {
  readonly code: GfxProjErrorCode;

  constructor(code: GfxProjErrorCode, message: string) {
    super(message);
    this.name = 'GfxProjError';
    this.code = code;
  }
}

export interface FontInventoryEntry {
  fontFamily: string;
  fontWeights: number[];
  fontStyles: Array<'normal' | 'italic'>;
}

export interface GfxProjManifest {
  formatVersion: typeof GFXPROJ_FORMAT_VERSION;
  docId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  activePageId: NodeId;
  embeddedAssets: AssetRecord[];
  externalAssets: AssetRecord[];
  fontInventory: FontInventoryEntry[];
  sha256: string;
}

export interface ProjectSnapshot {
  id: string;
  label: string;
  version: number;
  createdAt: string;
  author?: string;
  document: DocumentState;
}

export interface SaveGfxProjOptions {
  history?: HistoryEntry[];
  snapshots?: ProjectSnapshot[];
  assets?: Record<string, Uint8Array>;
  pluginData?: Record<string, unknown>;
  thumbnailPng?: Uint8Array;
}

export interface LoadGfxProjResult {
  manifest: GfxProjManifest;
  document: DocumentState;
  history: HistoryEntry[];
  snapshots: ProjectSnapshot[];
  assets: Record<string, Uint8Array>;
  pluginData: Record<string, unknown>;
  thumbnailPng?: Uint8Array;
  migratedFrom?: string;
  migrationNotes?: string[];
}

const TRANSIENT_NODE_CACHE_KEYS = [
  '_cache',
  '_transient',
  'transientCache',
  'renderCache',
  'bitmapCache',
  'cachedNodes',
  'cachedOutput',
  'cachedGeometry',
  'evaluatedNodes',
  'evaluatedOutput',
  'evaluatedGeometry',
  'evaluatedPath',
  'outputCache',
] as const;

function isSafeRelativeArchivePath(path: string): boolean {
  if (!path || path.startsWith('/') || path.startsWith('\\')) {
    return false;
  }
  const normalized = path.replace(/\\/g, '/');
  const segments = normalized.split('/');
  return segments.every(
    (seg) => seg.length > 0 && seg !== '.' && seg !== '..'
  );
}

function sanitizeSegment(segment: string): string {
  if (
    !segment ||
    segment.includes('/') ||
    segment.includes('\\') ||
    segment === '.' ||
    segment === '..' ||
    segment.includes('..')
  ) {
    throw new GfxProjError(
      'UNSAFE_PATH',
      `Unsafe archive path segment "${segment}".`
    );
  }
  return segment;
}

function inferAssetExtension(asset?: AssetRecord): string {
  if (asset?.fileName) {
    const dotIdx = asset.fileName.lastIndexOf('.');
    if (dotIdx >= 0 && dotIdx < asset.fileName.length - 1) {
      const ext = asset.fileName.slice(dotIdx).toLowerCase();
      if (/^\.[a-z0-9]+$/.test(ext)) {
        return ext;
      }
    }
  }
  const mime = asset?.mimeType?.toLowerCase() ?? '';
  if (mime === 'image/png') return '.png';
  if (mime === 'image/jpeg' || mime === 'image/jpg') return '.jpg';
  if (mime === 'image/webp') return '.webp';
  if (mime === 'image/svg+xml') return '.svg';
  if (mime === 'image/gif') return '.gif';
  if (mime === 'application/pdf') return '.pdf';
  if (mime.startsWith('font/')) return `.${mime.slice('font/'.length)}`;
  return '.bin';
}

function resolveAssetArchivePath(
  assetId: string,
  asset?: AssetRecord
): string {
  if (
    asset?.pathOrArchiveKey &&
    asset.pathOrArchiveKey.replace(/\\/g, '/').startsWith('assets/') &&
    isSafeRelativeArchivePath(asset.pathOrArchiveKey)
  ) {
    return asset.pathOrArchiveKey.replace(/\\/g, '/');
  }
  const safeId = sanitizeSegment(assetId);
  return `assets/${safeId}${inferAssetExtension(asset)}`;
}

function removeSubtreeFromDocument(
  nodes: Record<NodeId, SceneNode>,
  componentIds: NodeId[],
  rootId: NodeId
): void {
  const stack: NodeId[] = [rootId];
  const visited = new Set<NodeId>();
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const node = nodes[id];
    if (!node) continue;
    for (const childId of node.childIds) {
      stack.push(childId);
    }
    delete nodes[id];
    const compIdx = componentIds.indexOf(id);
    if (compIdx >= 0) {
      componentIds.splice(compIdx, 1);
    }
  }
}

export function sanitizeDocumentForPersistence(
  doc: DocumentState
): DocumentState {
  const cloned = cloneDocument(doc);
  const rootRecord = cloned as unknown as Record<string, unknown>;
  for (const key of TRANSIENT_NODE_CACHE_KEYS) {
    delete rootRecord[key];
  }

  // Strip transient generated children from PROCEDURAL and NODE_GRAPH nodes
  // (generated nodes belong strictly in memory-only TransientRenderCache).
  const transientSubtreeRoots: NodeId[] = [];
  for (const node of Object.values(cloned.nodes)) {
    const nodeRecord = node as unknown as Record<string, unknown>;
    for (const key of TRANSIENT_NODE_CACHE_KEYS) {
      delete nodeRecord[key];
    }
    if (
      (node.type === 'PROCEDURAL' || node.type === 'NODE_GRAPH') &&
      node.childIds.length > 0
    ) {
      transientSubtreeRoots.push(...node.childIds);
      node.childIds = [];
    }
  }

  for (const transientId of transientSubtreeRoots) {
    removeSubtreeFromDocument(cloned.nodes, cloned.componentIds, transientId);
  }

  const parsed = validateDocumentState(cloned);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    throw new GfxProjError(
      'VALIDATION_ERROR',
      `Document failed schema validation: ${details}`
    );
  }

  return parsed.data;
}

export function collectFontInventory(doc: DocumentState): FontInventoryEntry[] {
  const map = new Map<
    string,
    { weights: Set<number>; styles: Set<'normal' | 'italic'> }
  >();

  const recordFont = (
    family: string | undefined,
    weight: number | undefined,
    style: 'normal' | 'italic' | undefined
  ) => {
    if (!family) return;
    let entry = map.get(family);
    if (!entry) {
      entry = { weights: new Set(), styles: new Set() };
      map.set(family, entry);
    }
    if (typeof weight === 'number' && Number.isFinite(weight)) {
      entry.weights.add(weight);
    }
    if (style === 'normal' || style === 'italic') {
      entry.styles.add(style);
    }
  };

  for (const node of Object.values(doc.nodes)) {
    if (node.type === 'TEXT') {
      for (const run of node.runs) {
        recordFont(run.fontFamily, run.fontWeight, run.fontStyle);
      }
    }
  }

  for (const style of Object.values(doc.styles)) {
    if (style.styleType === 'TEXT' && style.value && !Array.isArray(style.value)) {
      recordFont(
        style.value.fontFamily,
        style.value.fontWeight,
        style.value.fontStyle
      );
    }
  }

  const inventory: FontInventoryEntry[] = [];
  for (const [fontFamily, info] of Array.from(map.entries()).sort((a, b) =>
    a[0].localeCompare(b[0])
  )) {
    inventory.push({
      fontFamily,
      fontWeights: Array.from(info.weights).sort((a, b) => a - b),
      fontStyles: Array.from(info.styles).sort() as Array<'normal' | 'italic'>,
    });
  }

  return inventory;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateManifest(input: unknown): GfxProjManifest {
  if (!isPlainObject(input)) {
    throw new GfxProjError(
      'VALIDATION_ERROR',
      'manifest.json must be a JSON object.'
    );
  }

  if (input.formatVersion !== GFXPROJ_FORMAT_VERSION) {
    throw new GfxProjError(
      'UNSUPPORTED_VERSION',
      `Unsupported .gfxproj formatVersion "${String(input.formatVersion)}". Expected "${GFXPROJ_FORMAT_VERSION}".`
    );
  }

  const requiredStrings = [
    'docId',
    'title',
    'createdAt',
    'updatedAt',
    'activePageId',
    'sha256',
  ] as const;

  for (const field of requiredStrings) {
    const val = input[field];
    if (typeof val !== 'string') {
      throw new GfxProjError(
        'VALIDATION_ERROR',
        `manifest.${field} must be a string.`
      );
    }
    if (field !== 'title' && val.length === 0) {
      throw new GfxProjError(
        'VALIDATION_ERROR',
        `manifest.${field} must not be empty.`
      );
    }
  }

  if (!/^[0-9a-f]{64}$/i.test(input.sha256 as string)) {
    throw new GfxProjError(
      'VALIDATION_ERROR',
      'manifest.sha256 must be a valid 64-character hex SHA-256 digest.'
    );
  }

  if (!Array.isArray(input.embeddedAssets)) {
    throw new GfxProjError(
      'VALIDATION_ERROR',
      'manifest.embeddedAssets must be an array.'
    );
  }
  const embeddedAssets: AssetRecord[] = input.embeddedAssets.map((item, idx) => {
    const parsed = AssetRecordSchema.safeParse(item);
    if (!parsed.success) {
      throw new GfxProjError(
        'VALIDATION_ERROR',
        `manifest.embeddedAssets[${idx}] is invalid: ${parsed.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')}`
      );
    }
    return parsed.data;
  });

  if (!Array.isArray(input.externalAssets)) {
    throw new GfxProjError(
      'VALIDATION_ERROR',
      'manifest.externalAssets must be an array.'
    );
  }
  const externalAssets: AssetRecord[] = input.externalAssets.map((item, idx) => {
    const parsed = AssetRecordSchema.safeParse(item);
    if (!parsed.success) {
      throw new GfxProjError(
        'VALIDATION_ERROR',
        `manifest.externalAssets[${idx}] is invalid: ${parsed.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')}`
      );
    }
    return parsed.data;
  });

  if (!Array.isArray(input.fontInventory)) {
    throw new GfxProjError(
      'VALIDATION_ERROR',
      'manifest.fontInventory must be an array.'
    );
  }
  const fontInventory: FontInventoryEntry[] = input.fontInventory.map(
    (item, idx) => {
      if (!isPlainObject(item) || typeof item.fontFamily !== 'string' || !item.fontFamily) {
        throw new GfxProjError(
          'VALIDATION_ERROR',
          `manifest.fontInventory[${idx}].fontFamily must be a non-empty string.`
        );
      }
      if (
        !Array.isArray(item.fontWeights) ||
        !item.fontWeights.every(
          (w) => typeof w === 'number' && Number.isFinite(w) && w > 0
        )
      ) {
        throw new GfxProjError(
          'VALIDATION_ERROR',
          `manifest.fontInventory[${idx}].fontWeights must be positive numbers.`
        );
      }
      if (
        !Array.isArray(item.fontStyles) ||
        !item.fontStyles.every((s) => s === 'normal' || s === 'italic')
      ) {
        throw new GfxProjError(
          'VALIDATION_ERROR',
          `manifest.fontInventory[${idx}].fontStyles must contain "normal" or "italic".`
        );
      }
      return {
        fontFamily: item.fontFamily,
        fontWeights: [...item.fontWeights],
        fontStyles: [...item.fontStyles],
      };
    }
  );

  return {
    formatVersion: GFXPROJ_FORMAT_VERSION,
    docId: input.docId as string,
    title: input.title as string,
    createdAt: input.createdAt as string,
    updatedAt: input.updatedAt as string,
    activePageId: input.activePageId as string,
    embeddedAssets,
    externalAssets,
    fontInventory,
    sha256: (input.sha256 as string).toLowerCase(),
  };
}

function validateHistoryEntry(input: unknown, lineNum: number): HistoryEntry {
  if (!isPlainObject(input)) {
    throw new GfxProjError(
      'VALIDATION_ERROR',
      `history/oplog.ndjson line ${lineNum} must be an object.`
    );
  }
  const txParsed = validateTransaction(input.tx);
  if (!txParsed.success) {
    throw new GfxProjError(
      'VALIDATION_ERROR',
      `history/oplog.ndjson line ${lineNum} invalid tx: ${txParsed.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ')}`
    );
  }
  if (
    typeof input.version !== 'number' ||
    !Number.isInteger(input.version) ||
    input.version < 0
  ) {
    throw new GfxProjError(
      'VALIDATION_ERROR',
      `history/oplog.ndjson line ${lineNum} invalid version.`
    );
  }
  if (typeof input.timestamp !== 'string' || input.timestamp.length === 0) {
    throw new GfxProjError(
      'VALIDATION_ERROR',
      `history/oplog.ndjson line ${lineNum} invalid timestamp.`
    );
  }
  if (!Array.isArray(input.forwardOps) || !Array.isArray(input.inverseOps)) {
    throw new GfxProjError(
      'VALIDATION_ERROR',
      `history/oplog.ndjson line ${lineNum} forwardOps/inverseOps must be arrays.`
    );
  }

  for (const op of input.forwardOps) {
    const res = validateDocOp(op);
    if (!res.success) {
      throw new GfxProjError(
        'VALIDATION_ERROR',
        `history/oplog.ndjson line ${lineNum} invalid forwardOp: ${res.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')}`
      );
    }
  }
  for (const op of input.inverseOps) {
    const res = validateDocOp(op);
    if (!res.success) {
      throw new GfxProjError(
        'VALIDATION_ERROR',
        `history/oplog.ndjson line ${lineNum} invalid inverseOp: ${res.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')}`
      );
    }
  }
  if (
    !Array.isArray(input.affectedNodeIds) ||
    !input.affectedNodeIds.every((id) => typeof id === 'string')
  ) {
    throw new GfxProjError(
      'VALIDATION_ERROR',
      `history/oplog.ndjson line ${lineNum} affectedNodeIds must be string[].`
    );
  }
  if (input.rolledBack !== undefined && typeof input.rolledBack !== 'boolean') {
    throw new GfxProjError(
      'VALIDATION_ERROR',
      `history/oplog.ndjson line ${lineNum} rolledBack must be boolean.`
    );
  }

  return {
    tx: txParsed.data,
    version: input.version,
    timestamp: input.timestamp,
    forwardOps: input.forwardOps as HistoryEntry['forwardOps'],
    inverseOps: input.inverseOps as HistoryEntry['inverseOps'],
    affectedNodeIds: [...input.affectedNodeIds],
    ...(input.rolledBack !== undefined ? { rolledBack: input.rolledBack } : {}),
  };
}

function validateSnapshot(input: unknown, index: number): ProjectSnapshot {
  if (!isPlainObject(input)) {
    throw new GfxProjError(
      'VALIDATION_ERROR',
      `history/snapshots.json[${index}] must be an object.`
    );
  }
  if (typeof input.id !== 'string' || input.id.length === 0) {
    throw new GfxProjError(
      'VALIDATION_ERROR',
      `history/snapshots.json[${index}].id must be a non-empty string.`
    );
  }
  if (typeof input.label !== 'string') {
    throw new GfxProjError(
      'VALIDATION_ERROR',
      `history/snapshots.json[${index}].label must be a string.`
    );
  }
  if (
    typeof input.version !== 'number' ||
    !Number.isInteger(input.version) ||
    input.version < 0
  ) {
    throw new GfxProjError(
      'VALIDATION_ERROR',
      `history/snapshots.json[${index}].version must be a non-negative integer.`
    );
  }
  if (typeof input.createdAt !== 'string' || input.createdAt.length === 0) {
    throw new GfxProjError(
      'VALIDATION_ERROR',
      `history/snapshots.json[${index}].createdAt must be a non-empty string.`
    );
  }

  if (input.author !== undefined && typeof input.author !== 'string') {
    throw new GfxProjError(
      'VALIDATION_ERROR',
      `history/snapshots.json[${index}].author must be a string.`
    );
  }

  let docToValidate: unknown = input.document;
  if (
    isPlainObject(docToValidate) &&
    isSupportedLegacyVersion(docToValidate.formatVersion)
  ) {
    docToValidate = migrateProjectFormat(
      { formatVersion: docToValidate.formatVersion },
      docToValidate
    ).document;
  }

  const docParsed = validateDocumentState(docToValidate);
  if (!docParsed.success) {
    throw new GfxProjError(
      'VALIDATION_ERROR',
      `history/snapshots.json[${index}].document is invalid: ${docParsed.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ')}`
    );
  }

  return {
    id: input.id,
    label: input.label,
    version: input.version,
    createdAt: input.createdAt,
    ...(typeof input.author === 'string' ? { author: input.author } : {}),
    document: docParsed.data,
  };
}

export function saveGfxProjToBytes(
  doc: DocumentState,
  options: SaveGfxProjOptions = {}
): Uint8Array {
  const cleanDoc = sanitizeDocumentForPersistence(doc);
  const documentBytes = strToU8(JSON.stringify(cleanDoc));
  const sha256 = sha256Hex(documentBytes);

  const allAssets = Object.values(cleanDoc.assets);
  const embeddedAssets = allAssets.filter((a) => a.storage === 'EMBEDDED');
  const externalAssets = allAssets.filter((a) => a.storage === 'EXTERNAL');

  const manifest: GfxProjManifest = {
    formatVersion: GFXPROJ_FORMAT_VERSION,
    docId: cleanDoc.id,
    title: cleanDoc.metadata.title,
    createdAt: cleanDoc.metadata.createdAt,
    updatedAt: cleanDoc.metadata.updatedAt,
    activePageId: cleanDoc.activePageId,
    embeddedAssets,
    externalAssets,
    fontInventory: collectFontInventory(cleanDoc),
    sha256,
  };

  const archiveEntries: Record<string, Uint8Array> = {
    'manifest.json': strToU8(JSON.stringify(manifest, null, 2)),
    'document.json': documentBytes,
  };

  if (options.history !== undefined) {
    const oplogText =
      options.history.length > 0
        ? `${options.history.map((entry) => JSON.stringify(entry)).join('\n')}\n`
        : '';
    archiveEntries['history/oplog.ndjson'] = strToU8(oplogText);
  }

  if (options.snapshots !== undefined) {
    const cleanSnapshots = options.snapshots.map((snap) => ({
      ...snap,
      document: sanitizeDocumentForPersistence(snap.document),
    }));
    archiveEntries['history/snapshots.json'] = strToU8(
      JSON.stringify(cleanSnapshots)
    );
  }

  if (options.assets) {
    for (const [assetId, bytes] of Object.entries(options.assets)) {
      if (!(bytes instanceof Uint8Array)) {
        throw new GfxProjError(
          'VALIDATION_ERROR',
          `Asset "${assetId}" payload must be a Uint8Array.`
        );
      }
      const archivePath = resolveAssetArchivePath(
        assetId,
        cleanDoc.assets[assetId]
      );
      archiveEntries[archivePath] = bytes;
    }
  }

  if (options.pluginData) {
    for (const [pluginId, data] of Object.entries(options.pluginData)) {
      const safePluginId = sanitizeSegment(pluginId);
      archiveEntries[`plugins/${safePluginId}.json`] = strToU8(
        JSON.stringify(data)
      );
    }
  }

  if (options.thumbnailPng !== undefined) {
    if (!(options.thumbnailPng instanceof Uint8Array)) {
      throw new GfxProjError(
        'VALIDATION_ERROR',
        'thumbnailPng must be a Uint8Array.'
      );
    }
    archiveEntries['thumbnail.png'] = options.thumbnailPng;
  }

  return zipSync(archiveEntries, { level: 6 });
}

export function loadGfxProjFromBytes(bytes: Uint8Array): LoadGfxProjResult {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw new GfxProjError(
      'INVALID_ARCHIVE',
      'Input must be a non-empty Uint8Array.'
    );
  }

  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch (err) {
    throw new GfxProjError(
      'INVALID_ARCHIVE',
      `Failed to unzip .gfxproj archive: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  const manifestBytes = files['manifest.json'];
  if (!manifestBytes) {
    throw new GfxProjError(
      'MISSING_REQUIRED_FILE',
      'Archive is missing required file "manifest.json".'
    );
  }

  const documentBytes = files['document.json'];
  if (!documentBytes) {
    throw new GfxProjError(
      'MISSING_REQUIRED_FILE',
      'Archive is missing required file "document.json".'
    );
  }

  let rawManifest: unknown;
  try {
    rawManifest = JSON.parse(strFromU8(manifestBytes));
  } catch (err) {
    throw new GfxProjError(
      'INVALID_JSON',
      `Invalid JSON in "manifest.json": ${err instanceof Error ? err.message : String(err)}`
    );
  }

  let rawDocument: unknown;
  try {
    rawDocument = JSON.parse(strFromU8(documentBytes));
  } catch (err) {
    throw new GfxProjError(
      'INVALID_JSON',
      `Invalid JSON in "document.json": ${err instanceof Error ? err.message : String(err)}`
    );
  }

  let manifest: GfxProjManifest;
  let document: DocumentState;
  let migratedFrom: string | undefined;
  let migrationNotes: string[] | undefined;

  if (
    isPlainObject(rawManifest) &&
    isSupportedLegacyVersion(rawManifest.formatVersion)
  ) {
    if (
      typeof rawManifest.sha256 === 'string' &&
      rawManifest.sha256.length > 0
    ) {
      const actualSha256 = sha256Hex(documentBytes);
      if (actualSha256 !== rawManifest.sha256.toLowerCase()) {
        throw new GfxProjError(
          'CHECKSUM_MISMATCH',
          `Integrity check failed: expected document.json sha256 "${rawManifest.sha256}", got "${actualSha256}".`
        );
      }
    }
    if (!isPlainObject(rawDocument)) {
      throw new GfxProjError(
        'VALIDATION_ERROR',
        'document.json must be a JSON object.'
      );
    }
    const migrated = migrateProjectFormat(rawManifest, rawDocument);
    manifest = migrated.manifest;
    document = migrated.document;
    migratedFrom = migrated.migratedFrom;
    migrationNotes = migrated.notes;
  } else {
    manifest = validateManifest(rawManifest);

    const actualSha256 = sha256Hex(documentBytes);
    if (actualSha256 !== manifest.sha256) {
      throw new GfxProjError(
        'CHECKSUM_MISMATCH',
        `Integrity check failed: expected document.json sha256 "${manifest.sha256}", got "${actualSha256}".`
      );
    }

    const docParsed = validateDocumentState(rawDocument);
    if (!docParsed.success) {
      const details = docParsed.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ');
      throw new GfxProjError(
        'VALIDATION_ERROR',
        `Invalid document.json schema: ${details}`
      );
    }

    document = docParsed.data;
    if (document.id !== manifest.docId) {
      throw new GfxProjError(
        'VALIDATION_ERROR',
        `Manifest docId "${manifest.docId}" does not match document.id "${document.id}".`
      );
    }
  }

  if (document.nodes[document.id]?.type !== 'DOCUMENT') {
    throw new GfxProjError(
      'VALIDATION_ERROR',
      `Document root node "${document.id}" is missing or not of type "DOCUMENT".`
    );
  }
  if (document.nodes[document.activePageId]?.type !== 'PAGE') {
    throw new GfxProjError(
      'VALIDATION_ERROR',
      `Document activePageId "${document.activePageId}" is missing or not of type "PAGE".`
    );
  }

  // Parse history/oplog.ndjson
  const history: HistoryEntry[] = [];
  const oplogBytes = files['history/oplog.ndjson'];
  if (oplogBytes) {
    const oplogText = strFromU8(oplogBytes);
    const lines = oplogText.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const trimmed = lines[i].trim();
      if (!trimmed) continue;
      let parsedLine: unknown;
      try {
        parsedLine = JSON.parse(trimmed);
      } catch (err) {
        throw new GfxProjError(
          'INVALID_JSON',
          `Invalid JSON at history/oplog.ndjson line ${i + 1}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
      history.push(validateHistoryEntry(parsedLine, i + 1));
    }
  }

  // Parse history/snapshots.json
  const snapshots: ProjectSnapshot[] = [];
  const snapshotsBytes = files['history/snapshots.json'];
  if (snapshotsBytes) {
    let rawSnapshots: unknown;
    try {
      rawSnapshots = JSON.parse(strFromU8(snapshotsBytes));
    } catch (err) {
      throw new GfxProjError(
        'INVALID_JSON',
        `Invalid JSON in "history/snapshots.json": ${err instanceof Error ? err.message : String(err)}`
      );
    }
    if (!Array.isArray(rawSnapshots)) {
      throw new GfxProjError(
        'VALIDATION_ERROR',
        'history/snapshots.json must be a JSON array.'
      );
    }
    for (let i = 0; i < rawSnapshots.length; i += 1) {
      snapshots.push(validateSnapshot(rawSnapshots[i], i));
    }
  }

  // Build reverse lookup for asset archive paths -> assetId
  const pathToAssetId = new Map<string, string>();
  for (const asset of [
    ...Object.values(document.assets),
    ...manifest.embeddedAssets,
    ...manifest.externalAssets,
  ]) {
    pathToAssetId.set(resolveAssetArchivePath(asset.id, asset), asset.id);
    if (asset.pathOrArchiveKey) {
      pathToAssetId.set(asset.pathOrArchiveKey.replace(/\\/g, '/'), asset.id);
    }
  }

  const assets: Record<string, Uint8Array> = {};
  const pluginData: Record<string, unknown> = {};

  for (const [entryPath, entryBytes] of Object.entries(files)) {
    const normalized = entryPath.replace(/\\/g, '/');
    if (normalized.endsWith('/')) continue;
    if (!isSafeRelativeArchivePath(normalized)) {
      throw new GfxProjError(
        'UNSAFE_PATH',
        `Unsafe entry path "${entryPath}" in archive.`
      );
    }

    if (normalized.startsWith('assets/')) {
      let assetId = pathToAssetId.get(normalized);
      if (!assetId) {
        const fileName = normalized.slice('assets/'.length);
        const dotIdx = fileName.lastIndexOf('.');
        assetId = dotIdx > 0 ? fileName.slice(0, dotIdx) : fileName;
      }
      assets[assetId] = entryBytes;
    } else if (normalized.startsWith('plugins/') && normalized.endsWith('.json')) {
      const pluginId = normalized.slice(
        'plugins/'.length,
        normalized.length - '.json'.length
      );
      if (!pluginId || pluginId.includes('/')) {
        throw new GfxProjError(
          'UNSAFE_PATH',
          `Invalid plugin data entry "${entryPath}".`
        );
      }
      try {
        pluginData[pluginId] = JSON.parse(strFromU8(entryBytes));
      } catch (err) {
        throw new GfxProjError(
          'INVALID_JSON',
          `Invalid JSON in "${entryPath}": ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  }

  const thumbnailBytes = files['thumbnail.png'];

  return {
    manifest,
    document,
    history,
    snapshots,
    assets,
    pluginData,
    ...(thumbnailBytes && thumbnailBytes.byteLength > 0
      ? { thumbnailPng: thumbnailBytes }
      : {}),
    ...(migratedFrom !== undefined ? { migratedFrom, migrationNotes } : {}),
  };
}
