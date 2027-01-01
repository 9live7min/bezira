import type { DocumentState, FrameNode, NodeId, SceneNode } from '@vector/core-doc';
import { collectFontInventory } from '@vector/storage';
import { normalizeFontFamilyName } from '@vector/typography';

const INVALID_FILENAME_CHARS_RE = /[\\/:*?"<>|\u0000-\u001f]+/g;
const TRIM_DOTS_SPACES_RE = /^[.\s]+|[.\s]+$/g;

const BUILTIN_SAFE_FONT_KEYS = new Set<string>([
  'inter',
  'sans-serif',
  'serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-sans-serif',
  'ui-serif',
  'ui-monospace',
]);

const FONT_EQUIVALENT_ALIASES: Record<string, string[]> = {
  'microsoft yahei': ['微软雅黑', 'microsoft yahei ui'],
  '微软雅黑': ['microsoft yahei', 'microsoft yahei ui'],
  simhei: ['黑体'],
  '黑体': ['simhei'],
  simsun: ['宋体'],
  '宋体': ['simsun'],
  kaiti: ['楷体'],
  '楷体': ['kaiti'],
  fangsong: ['仿宋'],
  '仿宋': ['fangsong'],
  arial: ['helvetica', 'helvetica neue'],
  helvetica: ['arial'],
  'source han sans': ['思源黑体', 'source han sans sc', 'source han sans cn'],
  '思源黑体': ['source han sans', 'source han sans sc', 'source han sans cn'],
};

/**
 * Sanitizes an export file base name by replacing only filesystem-illegal
 * characters (`[\\/:*?"<>|\u0000-\u001f]+`) with `_` and trimming leading/trailing
 * dots and spaces, while preserving Chinese, Japanese, Unicode characters, and spaces.
 */
export function sanitizeExportFileName(
  raw: string,
  fallback = 'export'
): string {
  const replaced = (raw ?? '')
    .replace(INVALID_FILENAME_CHARS_RE, '_')
    .replace(TRIM_DOTS_SPACES_RE, '');
  if (replaced.length > 0) {
    return replaced;
  }
  const safeFallback = (fallback ?? 'export')
    .replace(INVALID_FILENAME_CHARS_RE, '_')
    .replace(TRIM_DOTS_SPACES_RE, '');
  return safeFallback.length > 0 ? safeFallback : 'export';
}

function findEnclosingArtboardNode(
  doc: DocumentState,
  pageId: NodeId,
  nodeId: NodeId
): FrameNode | null {
  const visited = new Set<NodeId>();
  let curr: NodeId | null = nodeId;
  while (curr !== null) {
    if (visited.has(curr)) break;
    visited.add(curr);
    const node: SceneNode | undefined = doc.nodes[curr];
    if (!node) break;
    if (node.id === pageId || node.type === 'PAGE' || node.type === 'DOCUMENT') {
      break;
    }
    if (node.type === 'FRAME' && node.isArtboard) {
      return node;
    }
    curr = node.parentId;
  }
  return null;
}

function collectPageArtboards(doc: DocumentState, pageId: NodeId): FrameNode[] {
  const page = doc.nodes[pageId];
  if (!page || page.type !== 'PAGE') return [];
  const artboards: FrameNode[] = [];
  const fallbackFrames: FrameNode[] = [];
  for (const cid of page.childIds) {
    const child = doc.nodes[cid];
    if (!child || !child.visible || child.type !== 'FRAME') continue;
    if (child.isArtboard) {
      artboards.push(child);
    } else {
      fallbackFrames.push(child);
    }
  }
  return artboards.length > 0 ? artboards : fallbackFrames;
}

/**
 * Resolves the default export base filename following priority:
 * 1. Selected node / artboard name
 * 2. Primary / single artboard name on page
 * 3. Document title / fallbackTitle
 */
export function resolveDefaultExportBaseName(
  doc: DocumentState,
  pageId: NodeId,
  selection: readonly NodeId[],
  selectedOnly: boolean,
  fallbackTitle?: string
): string {
  const safeDocFallback = sanitizeExportFileName(
    doc.metadata?.title || fallbackTitle || 'export',
    'export'
  );
  const validSelection = selection.filter((id) => {
    const n = doc.nodes[id];
    return Boolean(n && n.type !== 'DOCUMENT' && n.type !== 'PAGE');
  });

  if (selectedOnly && validSelection.length > 0) {
    if (validSelection.length === 1) {
      const node = doc.nodes[validSelection[0]!]!;
      if (node.name && node.name.trim()) {
        return sanitizeExportFileName(node.name, safeDocFallback);
      }
    } else {
      const enclosingIds = new Set<NodeId | null>();
      for (const id of validSelection) {
        const ab = findEnclosingArtboardNode(doc, pageId, id);
        enclosingIds.add(ab ? ab.id : null);
      }
      if (enclosingIds.size === 1) {
        const onlyId = Array.from(enclosingIds)[0];
        if (onlyId && doc.nodes[onlyId]?.name?.trim()) {
          return sanitizeExportFileName(doc.nodes[onlyId]!.name, safeDocFallback);
        }
      }
      const primary = doc.nodes[validSelection[0]!]!;
      if (primary.name && primary.name.trim()) {
        return sanitizeExportFileName(primary.name, safeDocFallback);
      }
    }
  }

  if (validSelection.length === 1) {
    const selectedNode = doc.nodes[validSelection[0]!]!;
    if (selectedNode.type === 'FRAME' && selectedNode.isArtboard && selectedNode.name.trim()) {
      return sanitizeExportFileName(selectedNode.name, safeDocFallback);
    }
  }

  const artboards = collectPageArtboards(doc, pageId);
  if (artboards.length === 1 && artboards[0]!.name.trim()) {
    return sanitizeExportFileName(artboards[0]!.name, safeDocFallback);
  }

  if (artboards.length > 1 && validSelection.length > 0) {
    const enclosing = findEnclosingArtboardNode(doc, pageId, validSelection[0]!);
    if (enclosing && enclosing.name.trim()) {
      return sanitizeExportFileName(enclosing.name, safeDocFallback);
    }
  }

  return safeDocFallback;
}

/**
 * Evaluates which document font families are missing from the loaded system font list.
 * Returns `[]` while `systemFontsLoaded` is false to avoid false startup warnings.
 */
export function computeMissingFontsNotice(
  doc: DocumentState,
  systemFonts: readonly string[],
  systemFontsLoaded: boolean
): string[] {
  if (!systemFontsLoaded) return [];

  const inventory = collectFontInventory(doc);
  if (inventory.length === 0) return [];

  const availableNormalized = new Set<string>(BUILTIN_SAFE_FONT_KEYS);
  for (const fontName of systemFonts) {
    const norm = normalizeFontFamilyName(fontName);
    if (norm) {
      availableNormalized.add(norm);
    }
  }

  const missing: string[] = [];
  for (const entry of inventory) {
    const raw = entry.fontFamily.trim();
    if (!raw) continue;
    const norm = normalizeFontFamilyName(raw);
    if (!norm) continue;
    if (availableNormalized.has(norm)) continue;
    const aliases = FONT_EQUIVALENT_ALIASES[norm];
    if (aliases && aliases.some((alias) => availableNormalized.has(normalizeFontFamilyName(alias)))) {
      continue;
    }
    missing.push(raw);
  }

  return missing;
}
