import {
  cloneDocument,
  createBaseNodeFields,
  createEmptyDocument,
  createNodeId,
  DocumentStore,
  TransientRenderCache,
  type ActorKind,
  type AiAnnotationItem,
  type ArtboardRefNode,
  type AssetRecord,
  type BooleanOperationKind,
  type BooleanOpNode,
  type ColorRGBA,
  type DesignVariable,
  type DocOp,
  type DocumentState,
  type ExperimentalTypeSpec,
  type FrameNode,
  type GeneratorType,
  type GroupNode,
  type ImageAdjustments,
  type ImageNode,
  type Matrix2D,
  type NodeGraphNode,
  type NodeId,
  type PageNode,
  type Paint,
  type Point,
  type PrintTextureLayer,
  type ProceduralNode,
  type Rect,
  type SceneNode,
  type ShapeNode,
  type Transaction,
  type TransactionResult,
  type VariableCollection,
  type VectorNetwork,
  type VectorPathNode,
  type VisualNodeGraph,
} from '@vector/core-doc';
import {
  createComponentOps,
  createComponentSetOps,
  createDesignSystemResolver,
  detachInstanceOps,
  exportDesignTokensDTCG,
  importDesignTokensDTCG,
  instantiateComponentOps,
  resetInstanceOverridesOps,
  setInstanceOverrideOps,
  setNodeActiveModeOps,
  upsertCollectionOps,
  upsertVariableOps,
} from '@vector/design-system';
import {
  alignNodes,
  booleanOperateNetworks,
  composeMatrix,
  computeNodeWorldBounds,
  createCompoundPath,
  decomposeMatrix,
  distributeAlongPath,
  distributeNodes,
  evaluateBooleanNode,
  getNodeWorldMatrix,
  getVectorNetworkBounds,
  identityMatrix,
  initPathKit,
  invertMatrix,
  multiplyMatrices,
  offsetVectorNetwork,
  outlineStrokeToVectorNetwork,
  releaseCompoundPath,
  reverseVectorNetwork,
  shapeNodeToVectorNetwork,
  simplifyVectorNetwork,
  smoothVectorNetwork,
  SpatialIndex,
  tidyUpSelection,
  transformVectorNetwork,
  translateMatrix,
  type AlignToMode,
  type AlignmentKind,
  type DistributeAxis,
  type TidyUpOptions,
} from '@vector/geometry';
import {
  exportCssVariables,
  exportNodesToHtml,
  exportNodesToSvg,
  exportNodesToSvgAsync,
  exportToFigmaBridgeBundle,
  insertFigmaBridgeIntoStore,
  insertPdfIntoStore,
  insertSvgIntoStore,
  type VectorFigmaBridgeBundle,
} from '@vector/io';
import { attachLayoutResolver } from '@vector/layout';
import {
  convertNodeGraphToEditableLayersOps,
  createVariationInsertionOps,
  evaluateVisualNodeGraph,
  getNodeGraphTemplate,
  NODE_GRAPH_TEMPLATES,
  type ExplorationVariation,
} from '@vector/node-graph';
import {
  convertProceduralToEditableLayersOps,
  evaluateProceduralNode,
  getGeneratorDefaultParams,
  getGeneratorLabel,
} from '@vector/procedural';
import {
  clampZoom,
  computeCappedRasterDimensions,
  computeTextLayoutCacheNodeId,
  fitRectInViewport,
  MAX_CAPTURE_DIMENSION,
  MAX_CAPTURE_PIXEL_BUDGET,
  prewarmDocumentRenderCache,
  renderDocumentToContext,
  zoomAtPoint,
  type CanvasRenderContext,
  type ImageAssetEntry,
  type ImageLoader,
  type ViewportCamera,
} from '@vector/renderer';
import {
  base64ToBytes,
  bytesToBase64,
  collectFontInventory,
  createManualSnapshot,
  loadGfxProjFromBytes,
  packageProjectAssets,
  pasteClipboardBundle,
  restoreSnapshotToStore,
  saveGfxProjToBytes,
  serializeClipboardBundle,
  sha256Hex,
  type ClipboardBundle,
  type ProjectSnapshot,
} from '@vector/storage';
import { create } from 'zustand';
import { i18n, type SupportedLocale } from '../i18n/index.js';
import {
  computeMissingFontsNotice,
  resolveDefaultExportBaseName,
  sanitizeExportFileName,
} from './export-helpers.js';
import {
  convertWorldTransformToParentLocal,
  findEnclosingArtboardId,
} from './reparent-helpers.js';
import {
  buildStitchedArtboardWizardOps,
  type StitchArtboardConfig,
  type StitchArtboardSelectionEntry,
} from './stitch-helpers.js';
import {
  createPlatformBridge,
  type DaemonConnectionInfo,
  type ExportFormatKind,
  type ExportFormatResult,
  type PdfPrintExportOptions,
  type PlatformBridge,
  type PluginExecutionSummary,
  type RecentDocEntry,
  type RecoveryCandidate,
} from '../platform/PlatformBridge.js';

export type EditorTool =
  | 'SELECT'
  | 'FRAME'
  | 'RECTANGLE'
  | 'ELLIPSE'
  | 'POLYGON'
  | 'STAR'
  | 'LINE'
  | 'ARROW'
  | 'PEN'
  | 'PENCIL'
  | 'TEXT'
  | 'EYEDROPPER'
  | 'HAND'
  | 'ZOOM';

export interface AiRunDraftImage {
  name: string;
  mimeType: string;
  dataBase64: string;
  previewUrl?: string;
}

export interface AiRunDraft {
  prompt: string;
  scopeNodeId?: string;
  autoSend?: boolean;
  pendingImages?: AiRunDraftImage[];
}

export type ThemeMode = 'dark' | 'light';
export type DaemonStatus = 'disconnected' | 'connecting' | 'connected';

export interface TransformDelta {
  dx: number;
  dy: number;
  dRotation: number;
  dScaleX: number;
  dScaleY: number;
}

export interface SoftProofUiConfig {
  enabled: boolean;
  totalInkLimit: number;
  highlightOutOfGamut: boolean;
}

export interface DocTab {
  id: string;
  title: string;
  fileName?: string;
  filePath?: string;
  store: DocumentStore;
  assets: Record<string, Uint8Array>;
  cache: TransientRenderCache<SceneNode[]>;
  spatialIndex: SpatialIndex;
  camera: ViewportCamera;
  selection: NodeId[];
  snapshots: ProjectSnapshot[];
  dirty: boolean;
  backupCreated: boolean;
  syncedToDaemon: boolean;
  lastActor: ActorKind;
  version: number;
  activePageId: NodeId;
  canUndo: boolean;
  canRedo: boolean;
  unsubscribeStore: () => void;
}

export interface CanvasScreenshotRequest {
  requestId: string;
  docId?: string;
  target: 'VIEWPORT' | 'PAGE' | 'ARTBOARD' | 'NODE';
  nodeId?: NodeId;
  pageId?: NodeId;
  scale?: number;
  width?: number;
  height?: number;
  format?: 'png' | 'jpeg' | 'webp';
  quality?: number;
  background?: ColorRGBA | string | 'transparent';
}

export interface CanvasScreenshotResult {
  ok: boolean;
  format: 'png' | 'jpeg' | 'webp';
  mimeType?: 'image/png' | 'image/jpeg' | 'image/webp';
  width: number;
  height: number;
  bounds?: Rect;
  dataBase64?: string;
  error?: string;
}

export type CanvasCaptureHandler = (
  req: CanvasScreenshotRequest
) => Promise<CanvasScreenshotResult>;

export interface ArtboardPresetSpec {
  id: string;
  name: string;
  width: number;
  height: number;
}

export const ARTBOARD_PRESETS: readonly ArtboardPresetSpec[] = [
  { id: 'poster-a4', name: 'Poster A4', width: 595, height: 842 },
  { id: 'mobile-390', name: 'Mobile 390x844', width: 390, height: 844 },
  { id: 'desktop-1440', name: 'Desktop 1440x900', width: 1440, height: 900 },
  { id: 'square-1080', name: 'Square 1080x1080', width: 1080, height: 1080 },
];

export interface EditorState {
  tabs: DocTab[];
  activeTabId: string;
  docRevision: number;
  activeTool: EditorTool;
  theme: ThemeMode;
  locale: SupportedLocale;
  showGrid: boolean;
  showLayoutGrids: boolean;
  showRulers: boolean;
  showGuides: boolean;
  snapObjects: boolean;
  snapPixel: boolean;
  daemonStatus: DaemonStatus;
  daemonInfo: DaemonConnectionInfo | null;
  commandPaletteOpen: boolean;
  shortcutsModalOpen: boolean;
  showProceduralPanel: boolean;
  showNodeGraphDock: boolean;
  showExplorationModal: boolean;
  showMcpManagerModal: boolean;
  showPluginManagerModal: boolean;
  showAiReviewDrawer: boolean;
  showAiSidebar: boolean;
  aiSidebarTab: 'chat' | 'pins' | 'settings';
  quickAiBarOpen: boolean;
  pendingAnnotationTarget: { nodeId: NodeId; x: number; y: number } | null;
  aiRunDraft: AiRunDraft | null;
  styleRefArtboardId: NodeId | null;
  toastMessage: string | null;
  showTemplateGalleryModal: boolean;
  showSnapshotsModal: boolean;
  showExportModal: boolean;
  showStitchModal: boolean;
  recentDocs: RecentDocEntry[];
  recoveryCandidates: RecoveryCandidate[];
  softProofConfig: SoftProofUiConfig;
  cursorWorld: Point;
  viewportSize: { width: number; height: number };
  systemFonts: string[];
  systemFontsLoaded: boolean;
  missingFontsNotice: string[];
  lastError: string | null;
  platformBridge: PlatformBridge;

  // P1 Editor State
  editingPathNodeId: NodeId | null;
  selectedVertexIds: string[];
  keyAlignTargetId: NodeId | null;
  clipboardBundle: ClipboardBundle | null;
  lastTransformDelta: TransformDelta | null;

  // Ephemeral interactive preview patches (color pickers / sliders) rendered on canvas
  // without bumping docRevision, pushing undo entries, or writing WAL disk syncs.
  liveNodePatches: Record<NodeId, Partial<SceneNode>>;
  setLiveNodePatches: (patches: Record<NodeId, Partial<SceneNode>>) => void;
  clearLiveNodePatches: () => void;

  // Actions
  getActiveTab: () => DocTab;
  newDocument: (title?: string) => string;
  switchTab: (tabId: string) => void;
  closeTab: (tabId: string) => void;
  loadDocumentState: (
    doc: DocumentState,
    title?: string,
    fileName?: string,
    snapshots?: ProjectSnapshot[],
    assets?: Record<string, Uint8Array>,
    filePath?: string
  ) => void;
  openDocumentFromGfxProj: (
    bytes: Uint8Array,
    fileName?: string,
    filePath?: string
  ) => DocumentState;
  createSnapshot: (label: string) => ProjectSnapshot;
  restoreSnapshot: (snapshotId: string) => TransactionResult;
  deleteSnapshot: (snapshotId: string) => void;
  openProjectDialog: () => Promise<void>;
  openRecentDoc: (filePath: string) => Promise<void>;
  refreshRecentDocs: () => Promise<void>;
  checkCrashRecovery: () => Promise<void>;
  restoreCrashRecovery: (docId: string) => Promise<boolean>;
  discardCrashRecovery: (docId: string) => Promise<void>;
  saveProjectDialog: (forceSaveAs?: boolean) => Promise<void>;
  importSvgDialog: () => Promise<void>;
  importSvgText: (svgText: string, name?: string) => boolean;
  importImageDialog: () => Promise<NodeId | null>;
  importImageBytes: (
    bytes: Uint8Array,
    fileName: string,
    mimeType?: string,
    position?: Point
  ) => Promise<NodeId | null>;
  getImageLoaderForTab: (tab?: DocTab) => ImageLoader;
  exportSvg: (selectedOnly?: boolean) => Promise<void>;
  exportPng: (selectedOnly?: boolean, scale?: number) => Promise<void>;
  exportWithOptions: (options: {
    format: ExportFormatKind;
    selectedOnly: boolean;
    scale: number;
    quality: number;
    transparent: boolean;
    optimizeSvg?: boolean;
    baseName?: string;
    printOptions?: PdfPrintExportOptions;
  }) => Promise<ExportFormatResult>;
  exportHtml: (selectedOnly?: boolean) => Promise<string>;
  exportCssVars: () => Promise<string>;
  exportDesignTokensFile: () => Promise<Record<string, unknown>>;
  exportFigmaBridgeBundle: (selectedOnly?: boolean) => Promise<VectorFigmaBridgeBundle>;
  importFigmaBridgeDialog: () => Promise<boolean>;
  importFigmaBridgeJson: (bundleOrJson: VectorFigmaBridgeBundle | string) => boolean;
  importPdfDialog: () => Promise<{
    ok: boolean;
    importedPaths: number;
    importedTexts: number;
    warnings: string[];
  } | null>;
  importPdfBytes: (
    bytes: Uint8Array,
    name?: string
  ) => Promise<{
    ok: boolean;
    importedPaths: number;
    importedTexts: number;
    warnings: string[];
  }>;
  undoTransactionById: (txId: string, force?: boolean) => TransactionResult;
  runPlugin: (
    pluginId: string,
    command?: string,
    payload?: unknown
  ) => Promise<PluginExecutionSummary>;

  dispatchTx: (
    ops: DocOp[],
    label: string,
    actor?: ActorKind,
    options?: { skipDaemonEcho?: boolean }
  ) => TransactionResult;
  undo: () => TransactionResult;
  redo: () => TransactionResult;

  setActivePage: (pageId: NodeId) => void;
  addPage: (name?: string) => NodeId;
  renamePage: (pageId: NodeId, name: string) => void;

  setSelection: (ids: NodeId[], broadcast?: boolean) => void;
  toggleSelectNode: (id: NodeId) => void;
  selectAllOnPage: () => void;
  deleteSelection: () => void;
  duplicateSelection: () => NodeId[];
  groupSelection: () => NodeId | null;
  ungroupSelection: () => void;
  reorderNode: (
    nodeId: NodeId,
    direction: 'up' | 'down' | 'top' | 'bottom'
  ) => void;
  toggleNodeVisibility: (nodeId: NodeId) => void;
  toggleNodeLock: (nodeId: NodeId) => void;
  renameNode: (nodeId: NodeId, name: string) => void;

  alignSelection: (alignment: AlignmentKind, alignTo?: AlignToMode) => void;
  alignWithTarget: (
    alignment: AlignmentKind,
    alignTo: AlignToMode,
    keyNodeId?: NodeId
  ) => void;
  distributeSelection: (axis: DistributeAxis) => void;
  tidyUp: (options?: TidyUpOptions) => void;
  insertArtboardPreset: (presetId: string) => NodeId | null;

  // P1 Vector, Boolean, Mask, Transform, Clipboard & Design System Actions
  setEditingPathNodeId: (nodeId: NodeId | null) => void;
  setSelectedVertexIds: (ids: string[]) => void;
  setKeyAlignTargetId: (nodeId: NodeId | null) => void;
  recordTransformDelta: (delta: TransformDelta) => void;
  repeatLastTransform: (duplicate?: boolean) => NodeId[];
  copySelectionToClipboard: () => ClipboardBundle | null;
  pasteFromClipboard: (bundleOverride?: ClipboardBundle) => NodeId[];
  toggleMask: (maskType?: 'ALPHA' | 'OUTLINE' | 'LUMINANCE') => void;
  booleanOperate: (
    op: BooleanOperationKind,
    nonDestructive?: boolean
  ) => Promise<NodeId[]>;
  convertBooleanToPath: () => Promise<NodeId | null>;
  simplifySelectedPath: (tolerance?: number) => void;
  smoothSelectedPath: () => void;
  offsetSelectedPath: (delta: number) => Promise<void>;
  outlineSelectedStroke: () => Promise<void>;
  reverseSelectedPath: () => void;
  createCompoundFromSelected: () => NodeId | null;
  releaseCompoundSelected: () => NodeId[];
  distributeSelectedAlongPath: (count: number, alignRotation?: boolean) => NodeId[];

  createComponent: (name?: string) => NodeId | null;
  createComponentSetFromSelected: (name?: string) => NodeId | null;
  instantiateComponent: (
    componentId: NodeId,
    variantValues?: Record<string, string>
  ) => NodeId | null;
  setInstanceVariant: (
    instanceId: NodeId,
    variantValues: Record<string, string>
  ) => void;
  detachInstance: (instanceId?: NodeId) => void;
  resetInstanceOverrides: (instanceId?: NodeId) => void;
  setVariableMode: (nodeId: NodeId, collectionId: string, modeId: string) => void;
  upsertVariableCollection: (collection: VariableCollection) => void;
  upsertVariable: (variable: DesignVariable) => void;
  importDesignTokensJson: (tokensJson: Record<string, unknown>) => boolean;
  exportDesignTokens: () => Record<string, unknown>;

  // P2 Procedural, Node Graph, Exploration, Experimental Typography & Print Textures
  createProceduralLayer: (
    generatorType: GeneratorType,
    opts?: {
      name?: string;
      position?: Point;
      size?: { width: number; height: number };
      seed?: number;
      params?: Record<string, unknown>;
      lockSeed?: boolean;
    }
  ) => NodeId | null;
  updateProceduralParams: (
    nodeId: NodeId,
    params: Record<string, unknown>,
    seed?: number,
    lockSeed?: boolean,
    size?: { width: number; height: number }
  ) => void;
  convertProceduralOrGraphToLayers: (
    nodeId: NodeId,
    keepInstance?: boolean
  ) => Promise<NodeId | null>;
  createNodeGraphLayer: (
    templateNameOrGraph?: string | VisualNodeGraph,
    opts?: {
      name?: string;
      position?: Point;
      size?: { width: number; height: number };
      seed?: number;
      exposedParams?: Record<string, unknown>;
    }
  ) => NodeId | null;
  updateNodeGraph: (
    nodeId: NodeId,
    graph: VisualNodeGraph,
    exposedParams?: Record<string, unknown>,
    seed?: number,
    size?: { width: number; height: number }
  ) => void;
  insertExplorationVariation: (
    variation: ExplorationVariation,
    opts?: { asEditableLayers?: boolean; position?: Point }
  ) => NodeId | null;
  setExperimentalTypography: (
    nodeId: NodeId,
    spec: ExperimentalTypeSpec | undefined
  ) => void;
  setImageAdjustments: (nodeId: NodeId, adj: ImageAdjustments) => void;
  setPrintTextures: (nodeId: NodeId, layers: PrintTextureLayer[]) => void;

  setCamera: (cam: ViewportCamera) => void;
  setViewportSize: (width: number, height: number) => void;
  zoomByFactor: (factor: number, screenPt?: Point) => void;
  zoomToFit: () => void;
  zoomToSelection: () => void;
  zoomToNode: (nodeId: NodeId, padding?: number) => void;
  zoomTo100: () => void;
  setTool: (tool: EditorTool) => void;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  setLocale: (locale: SupportedLocale) => void;
  toggleGrid: () => void;
  toggleLayoutGrids: () => void;
  toggleRulers: () => void;
  toggleGuides: () => void;
  toggleSnapObjects: () => void;
  toggleSnapPixel: () => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setShortcutsModalOpen: (open: boolean) => void;
  setShowProceduralPanel: (open: boolean) => void;
  setShowNodeGraphDock: (open: boolean) => void;
  setShowExplorationModal: (open: boolean) => void;
  setShowMcpManagerModal: (open: boolean) => void;
  setShowPluginManagerModal: (open: boolean) => void;
  setShowAiReviewDrawer: (open: boolean) => void;
  setShowAiSidebar: (open: boolean) => void;
  setAiSidebarTab: (tab: 'chat' | 'pins' | 'settings') => void;
  setQuickAiBarOpen: (open: boolean) => void;
  setPendingAnnotationTarget: (
    target: { nodeId: NodeId; x: number; y: number } | null
  ) => void;
  setAiRunDraft: (draft: AiRunDraft | null) => void;
  setStyleRefArtboardId: (artboardId: NodeId | null) => void;
  showToast: (message: string | null) => void;
  dismissMissingFontsNotice: () => void;
  setShowStitchModal: (open: boolean) => void;
  createStitchedArtboardFromWizard: (
    items: readonly StitchArtboardSelectionEntry[],
    config: StitchArtboardConfig
  ) => NodeId | null;
  createArtboardRefFromNode: (sourceNodeId?: NodeId) => NodeId | null;
  jumpToSourceArtboard: (refNodeId: NodeId) => boolean;
  detachArtboardRefToCopy: (refNodeId: NodeId) => NodeId | null;
  copySelectionAsPng: (scale?: number) => Promise<boolean>;
  copySelectionAsSvg: () => Promise<boolean>;
  collectAssetsPackage: () => Promise<boolean>;
  addAiAnnotation: (
    nodeId: NodeId,
    prompt: string,
    author?: 'human' | 'mcp' | 'ai',
    anchorOffset?: Point
  ) => AiAnnotationItem | null;
  resolveAiAnnotation: (
    annotationId: string,
    resolutionNote?: string,
    resolvedBy?: string,
    txId?: string
  ) => boolean;
  reopenAiAnnotation: (annotationId: string) => boolean;
  deleteAiAnnotation: (annotationId: string) => boolean;
  copySelectionContext: () => Promise<string>;
  rollbackTransactions: (txIds: string[]) => boolean;
  captureSelectionPreview: (
    nodeIds?: NodeId[]
  ) => Promise<{ base64: string; mimeType: 'image/webp' | 'image/png' } | null>;
  setShowTemplateGalleryModal: (open: boolean) => void;
  setShowSnapshotsModal: (open: boolean) => void;
  setShowExportModal: (open: boolean) => void;
  setSoftProofConfig: (patch: Partial<SoftProofUiConfig>) => void;
  toggleSoftProof: () => void;
  setCursorWorld: (pt: Point) => void;
  clearError: () => void;
  loadSystemFonts: () => Promise<void>;

  // Daemon WS live loop
  connectDaemon: (explicitInfo?: DaemonConnectionInfo) => Promise<void>;
  disconnectDaemon: () => void;
  handleDaemonMessage: (rawMessage: string | Record<string, unknown>) => Promise<void>;
  registerCanvasCapture: (handler: CanvasCaptureHandler | null) => void;
  captureScreenshotOffscreen: (
    req: CanvasScreenshotRequest
  ) => Promise<CanvasScreenshotResult>;
}

let activeWs: WebSocket | null = null;
let canvasCaptureHandler: CanvasCaptureHandler | null = null;
const pendingLocalTxIds = new Set<string>();
let prewarmQueued = false;

interface DecodedImageCacheEntry {
  img: HTMLImageElement;
  url: string;
  ready: boolean;
  failed: boolean;
}

const decodedImageByBytes = new WeakMap<Uint8Array, DecodedImageCacheEntry>();

function serializeAssetsMap(
  assets: Record<string, Uint8Array>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [id, bytes] of Object.entries(assets)) {
    if (bytes && bytes.byteLength > 0) {
      out[id] = bytesToBase64(bytes);
    }
  }
  return out;
}

function deserializeAssetsMap(
  assetsBase64: unknown
): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  if (!assetsBase64 || typeof assetsBase64 !== 'object') return out;
  for (const [id, val] of Object.entries(
    assetsBase64 as Record<string, unknown>
  )) {
    if (typeof val === 'string' && val.length > 0) {
      try {
        out[id] = base64ToBytes(val);
      } catch {
        // Skip invalid base64 asset payload
      }
    }
  }
  return out;
}

function createCachedImageLoader(
  tab: DocTab,
  onLoaded: () => void
): ImageLoader {
  return (assetId: string): ImageAssetEntry | null => {
    const bytes = tab.assets[assetId];
    if (!bytes || bytes.byteLength === 0) return null;
    if (
      typeof Image === 'undefined' ||
      typeof Blob === 'undefined' ||
      typeof URL === 'undefined'
    ) {
      return null;
    }

    const existing = decodedImageByBytes.get(bytes);
    if (existing) {
      if (!existing.ready) return null;
      return {
        image: existing.img,
        width: existing.img.naturalWidth || existing.img.width || 1,
        height: existing.img.naturalHeight || existing.img.height || 1,
      };
    }

    const mime = tab.store.getState().assets[assetId]?.mimeType || 'image/png';
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const url = URL.createObjectURL(new Blob([copy.buffer], { type: mime }));
    const img = new Image();
    const entry: DecodedImageCacheEntry = {
      img,
      url,
      ready: false,
      failed: false,
    };
    decodedImageByBytes.set(bytes, entry);
    img.onload = () => {
      entry.ready = true;
      onLoaded();
    };
    img.onerror = () => {
      entry.failed = true;
    };
    img.src = url;
    return null;
  };
}

async function decodeImageDimensions(
  bytes: Uint8Array,
  mimeType: string
): Promise<{ width: number; height: number }> {
  if (
    typeof Image === 'undefined' ||
    typeof Blob === 'undefined' ||
    typeof URL === 'undefined'
  ) {
    return { width: 320, height: 240 };
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const url = URL.createObjectURL(new Blob([copy.buffer], { type: mimeType }));
  return await new Promise((resolve) => {
    const img = new Image();
    const timer = setTimeout(() => {
      resolve({ width: 320, height: 240 });
    }, 1500);
    img.onload = () => {
      clearTimeout(timer);
      const entry: DecodedImageCacheEntry = {
        img,
        url,
        ready: true,
        failed: false,
      };
      decodedImageByBytes.set(bytes, entry);
      resolve({
        width: Math.max(1, img.naturalWidth || img.width || 320),
        height: Math.max(1, img.naturalHeight || img.height || 240),
      });
    };
    img.onerror = () => {
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      resolve({ width: 320, height: 240 });
    };
    img.src = url;
  });
}

async function preloadTabImages(tab: DocTab): Promise<void> {
  if (
    typeof Image === 'undefined' ||
    typeof Blob === 'undefined' ||
    typeof URL === 'undefined'
  ) {
    return;
  }
  const doc = tab.store.getState();
  const tasks: Promise<void>[] = [];
  for (const [assetId, bytes] of Object.entries(tab.assets)) {
    if (!bytes || bytes.byteLength === 0) continue;
    const existing = decodedImageByBytes.get(bytes);
    if (existing?.ready || existing?.failed) continue;
    const mime = doc.assets[assetId]?.mimeType || 'image/png';
    tasks.push(
      decodeImageDimensions(bytes, mime).then(() => {
        // decoded and cached in decodedImageByBytes
      })
    );
  }
  if (tasks.length > 0) {
    await Promise.all(tasks);
  }
}

function isNodeOrAncestorLocked(doc: DocumentState, nodeId: NodeId): boolean {
  let curr: NodeId | null = nodeId;
  while (curr) {
    const n: SceneNode | undefined = doc.nodes[curr];
    if (!n) return false;
    if (n.locked) return true;
    curr = n.parentId;
  }
  return false;
}

if (typeof window !== 'undefined') {
  void initPathKit((file) => `./${file}`).catch(() => {});
}

function applyThemeToDom(theme: ThemeMode): void {
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-theme', theme);
  }
}

function sendWsPayload(payload: Record<string, unknown>): void {
  if (!activeWs || activeWs.readyState !== 1) return;
  try {
    activeWs.send(JSON.stringify(payload));
  } catch {
    // Ignore transient socket close errors
  }
}

function needsPrewarm(doc: DocumentState): boolean {
  for (const node of Object.values(doc.nodes)) {
    if (!node.visible) continue;
    if (
      node.type === 'BOOLEAN_OP' ||
      node.type === 'PROCEDURAL' ||
      node.type === 'NODE_GRAPH'
    ) {
      return true;
    }
    if (node.type === 'VECTOR_PATH') {
      if (node.warpModifier) return true;
      if (node.strokes.some((s) => s.visible && s.widthProfile && s.widthProfile.length > 0)) {
        return true;
      }
    }
  }
  return false;
}

function schedulePrewarmForTab(
  tab: DocTab,
  onPrewarmDone: () => void
): void {
  const doc = tab.store.getState();
  if (!needsPrewarm(doc)) return;
  if (prewarmQueued) return;
  prewarmQueued = true;

  const run = async () => {
    try {
      const currentDoc = tab.store.getState();
      await prewarmDocumentRenderCache(currentDoc, tab.cache, {
        pageId: tab.activePageId,
        evaluateProcedural: (node) => evaluateProceduralNode(node),
        evaluateNodeGraph: async (node) => {
          const res = await evaluateVisualNodeGraph(node.graph, {
            exposedParams: node.exposedParams ?? {},
            seed: node.seed,
            doc: tab.store.getState(),
            nodeId: node.id,
            width: Math.max(1, node.size.width),
            height: Math.max(1, node.size.height),
          });
          return res.nodes;
        },
      });
      onPrewarmDone();
    } catch {
      // PathKit WASM may be unavailable in pure-unit-test environments without WASM fetch
    } finally {
      prewarmQueued = false;
    }
  };
  void run();
}

function bindDocumentTab(
  doc: DocumentState,
  title: string,
  onStoreChange: (tabId: string) => void,
  fileName?: string,
  initialCamera?: ViewportCamera,
  initialSnapshots: ProjectSnapshot[] = [],
  initialAssets: Record<string, Uint8Array> = {},
  filePath?: string
): DocTab {
  const tabId = createNodeId();
  const store = new DocumentStore(doc);
  const dsResolver = createDesignSystemResolver();
  const unregisterDs = store.registerResolver(dsResolver);
  const detachLayout = attachLayoutResolver(store);

  const cache = new TransientRenderCache<SceneNode[]>();
  const spatialIndex = new SpatialIndex();
  spatialIndex.rebuild(store.getState(), store.getState().activePageId);

  const tab: DocTab = {
    id: tabId,
    title: title || doc.metadata.title || i18n.t('app.untitled'),
    ...(fileName ? { fileName } : {}),
    ...(filePath ? { filePath } : {}),
    store,
    assets: { ...initialAssets },
    cache,
    spatialIndex,
    camera: initialCamera ?? { panX: 120, panY: 80, zoom: 1 },
    selection: [],
    snapshots: [...initialSnapshots],
    dirty: false,
    backupCreated: false,
    syncedToDaemon: false,
    lastActor: 'human',
    version: store.getVersion(),
    activePageId: store.getState().activePageId,
    canUndo: false,
    canRedo: false,
    unsubscribeStore: () => {},
  };

  const unsubStore = store.subscribe((event) => {
    const state = store.getState();
    for (const id of event.createdNodeIds) cache.invalidateNode(id);
    for (const id of event.modifiedNodeIds) {
      cache.invalidateNode(id);
      cache.invalidateNode(computeTextLayoutCacheNodeId(id));
    }
    for (const id of event.deletedNodeIds) {
      cache.invalidateNode(id);
      cache.invalidateNode(computeTextLayoutCacheNodeId(id));
      cache.invalidateNode(`printtex:${id}`);
      cache.invalidateNode(`printtex-preview:${id}`);
      cache.invalidateNode(`effect:${id}`);
      cache.invalidateNode(`effect-preview:${id}`);
      cache.invalidateNode(`imgproc-preview:${id}`);
      cache.invalidateNode(`grad-preview:${id}`);
    }

    // Also invalidate BOOLEAN_OP parents when children mutate
    for (const id of [...event.createdNodeIds, ...event.modifiedNodeIds, ...event.deletedNodeIds]) {
      const parentId = state.nodes[id]?.parentId;
      if (parentId && state.nodes[parentId]?.type === 'BOOLEAN_OP') {
        cache.invalidateNode(parentId);
      }
    }

    const totalChanged =
      event.createdNodeIds.length +
      event.modifiedNodeIds.length +
      event.deletedNodeIds.length;

    if (totalChanged > 0) {
      for (const n of Object.values(state.nodes)) {
        if (n.type === 'ARTBOARD_REF') {
          cache.invalidateNode(`artboardref:${n.id}`);
        }
      }
    }

    const pageChanged = tab.activePageId !== state.activePageId;
    const hasStructuralOrderOp = event.tx.ops.some(
      (op) =>
        op.op === 'move_node' ||
        (op.op === 'create_node' && op.index !== undefined)
    );

    if (pageChanged || totalChanged > 24 || hasStructuralOrderOp) {
      spatialIndex.rebuild(state, state.activePageId);
    } else {
      const toUpsert = new Set<NodeId>();
      const collectSubtreeAndAncestors = (rootId: NodeId) => {
        const stack: NodeId[] = [rootId];
        while (stack.length > 0) {
          const cur = stack.pop()!;
          if (toUpsert.has(cur)) continue;
          toUpsert.add(cur);
          const n = state.nodes[cur];
          if (n && n.childIds.length > 0) {
            for (const cid of n.childIds) stack.push(cid);
          }
        }
        // Refresh enclosing GROUP/BOOLEAN_OP union bounds
        let pId = state.nodes[rootId]?.parentId ?? null;
        while (pId) {
          const pNode = state.nodes[pId];
          if (!pNode) break;
          if (pNode.type === 'GROUP' || pNode.type === 'BOOLEAN_OP') {
            toUpsert.add(pId);
          }
          pId = pNode.parentId;
        }
      };

      for (const id of event.deletedNodeIds) {
        spatialIndex.removeNode(id);
      }
      for (const id of event.createdNodeIds) {
        collectSubtreeAndAncestors(id);
      }
      for (const id of event.modifiedNodeIds) {
        collectSubtreeAndAncestors(id);
      }
      if (toUpsert.size > 48) {
        spatialIndex.rebuild(state, state.activePageId);
      } else {
        for (const id of toUpsert) {
          spatialIndex.upsertNode(state, id);
        }
      }
    }

    tab.version = event.version;
    tab.lastActor = event.tx.actor;
    tab.activePageId = state.activePageId;
    tab.title = state.metadata.title || tab.title;
    tab.canUndo = store.getHistory().length > 0;
    tab.canRedo = store.getRedoStack().length > 0;
    tab.dirty = true;

    if (event.deletedNodeIds.length > 0 && tab.selection.length > 0) {
      const deletedSet = new Set(event.deletedNodeIds);
      tab.selection = tab.selection.filter(
        (id) => !deletedSet.has(id) && Boolean(state.nodes[id])
      );
    }

    schedulePrewarmForTab(tab, () => onStoreChange(tabId));
    onStoreChange(tabId);
  });

  tab.unsubscribeStore = () => {
    unsubStore();
    detachLayout();
    unregisterDs();
  };

  schedulePrewarmForTab(tab, () => onStoreChange(tabId));

  return tab;
}

function collectPageNodeBounds(doc: DocumentState, pageId: NodeId): Rect | null {
  const page = doc.nodes[pageId];
  if (!page || page.type !== 'PAGE' || page.childIds.length === 0) {
    return null;
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let count = 0;

  for (const cid of page.childIds) {
    const child = doc.nodes[cid];
    if (!child || !child.visible) continue;
    const b = computeNodeWorldBounds(doc, cid);
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.width);
    maxY = Math.max(maxY, b.y + b.height);
    count += 1;
  }

  if (count === 0 || !Number.isFinite(minX)) return null;
  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

function renderOffscreenCanvasPngOrDataUrl(
  doc: DocumentState,
  pageId: NodeId,
  targetRect: Rect,
  width: number,
  height: number,
  scale: number,
  format: 'png' | 'jpeg' | 'webp',
  quality: number,
  cache: TransientRenderCache<SceneNode[]>,
  spatialIndex: SpatialIndex,
  options?: {
    transparentBackground?: boolean;
    background?: ColorRGBA | string | 'transparent';
    camera?: ViewportCamera;
    imageLoader?: ImageLoader;
    isExport?: boolean;
    pixelWidth?: number;
    pixelHeight?: number;
  }
): {
  canvas: HTMLCanvasElement;
  pixelWidth: number;
  pixelHeight: number;
  dataUrl: string;
} {
  if (typeof document === 'undefined') {
    throw new Error('DOM canvas is unavailable in headless Node environment.');
  }
  const pixelWidth = options?.pixelWidth ?? Math.max(1, Math.round(width * scale));
  const pixelHeight = options?.pixelHeight ?? Math.max(1, Math.round(height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = pixelWidth;
  canvas.height = pixelHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D canvas context.');
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  renderDocumentToContext(ctx as unknown as CanvasRenderContext, doc, {
    pageId,
    width,
    height,
    devicePixelRatio: scale,
    ...(options?.camera ? { camera: options.camera } : { targetRect }),
    cache,
    spatialIndex,
    ...(options?.imageLoader ? { imageLoader: options.imageLoader } : {}),
    ...(options?.isExport ? { isExport: true } : {}),
    showGrid: false,
    showLayoutGrids: false,
    showGuides: false,
    showArtboardTitles: false,
    background:
      options?.background !== undefined
        ? options.background
        : options?.transparentBackground
          ? 'transparent'
          : undefined,
  });

  const mime =
    format === 'jpeg'
      ? 'image/jpeg'
      : format === 'webp'
        ? 'image/webp'
        : 'image/png';
  const normalizedQuality =
    quality > 1 ? Math.max(0.05, Math.min(1, quality / 100)) : Math.max(0.05, Math.min(1, quality));
  const dataUrl = canvas.toDataURL(mime, normalizedQuality);
  return { canvas, pixelWidth, pixelHeight, dataUrl };
}

function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const base64 = dataUrl.split(',')[1] ?? '';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function nodeToLocalVectorNetwork(node: SceneNode): VectorNetwork | null {
  if (node.type === 'VECTOR_PATH') return node.network;
  if (node.type === 'SHAPE') return shapeNodeToVectorNetwork(node);
  return null;
}

function normalizeNetworkToOrigin(
  network: VectorNetwork
): { normalized: VectorNetwork; bounds: Rect } {
  const bounds = getVectorNetworkBounds(network);
  const shifted = transformVectorNetwork(
    network,
    translateMatrix(-bounds.x, -bounds.y)
  );
  return { normalized: shifted, bounds };
}

const initialBridge = createPlatformBridge();
const initialLocale: SupportedLocale =
  i18n.language === 'zh-CN' ? 'zh-CN' : 'en-US';
applyThemeToDom('light');

export const useEditorStore = create<EditorState>((set, get) => {
  const onStoreChange = (_tabId: string) => {
    set((s) => ({ docRevision: s.docRevision + 1 }));
  };

  const syncTabToDaemon = (tab: DocTab, makeActive = true) => {
    if (get().daemonStatus !== 'connected') return;
    const assetsBase64 = serializeAssetsMap(tab.assets);
    tab.syncedToDaemon = true;
    sendWsPayload({
      type: 'sync_document',
      doc: tab.store.getState(),
      selection: tab.selection,
      ...(Object.keys(assetsBase64).length > 0 ? { assetsBase64 } : {}),
      ...(tab.filePath ? { filePath: tab.filePath } : {}),
      makeActive,
    });
  };

  const activateTabOnDaemon = (tab: DocTab) => {
    if (get().daemonStatus !== 'connected') return;
    if (!tab.syncedToDaemon) {
      syncTabToDaemon(tab, true);
    } else {
      sendWsPayload({
        type: 'set_active_doc',
        docId: tab.store.getState().id,
      });
    }
  };

  const initialTitle = i18n.t('app.untitled');
  const firstDoc = createEmptyDocument(initialTitle);
  const firstTab = bindDocumentTab(firstDoc, firstDoc.metadata.title, onStoreChange);

  return {
    tabs: [firstTab],
    activeTabId: firstTab.id,
    docRevision: 0,
    activeTool: 'SELECT',
    theme: 'light',
    locale: initialLocale,
    showGrid: true,
    showLayoutGrids: true,
    showRulers: true,
    showGuides: true,
    snapObjects: true,
    snapPixel: false,
    daemonStatus: 'disconnected',
    daemonInfo: null,
    commandPaletteOpen: false,
    shortcutsModalOpen: false,
    showProceduralPanel: false,
    showNodeGraphDock: false,
    showExplorationModal: false,
    showMcpManagerModal: false,
    showPluginManagerModal: false,
    showAiReviewDrawer: false,
    showAiSidebar: false,
    aiSidebarTab: 'chat',
    quickAiBarOpen: false,
    pendingAnnotationTarget: null,
    aiRunDraft: null,
    styleRefArtboardId: null,
    toastMessage: null,
    showTemplateGalleryModal: false,
    showSnapshotsModal: false,
    showExportModal: false,
    showStitchModal: false,
    recentDocs: [],
    recoveryCandidates: [],
    softProofConfig: {
      enabled: false,
      totalInkLimit: 3.0,
      highlightOutOfGamut: false,
    },
    cursorWorld: { x: 0, y: 0 },
    viewportSize: { width: 1000, height: 700 },
    systemFonts: ['Inter', 'Segoe UI', 'Microsoft YaHei', 'Arial', 'Consolas'],
    systemFontsLoaded: false,
    missingFontsNotice: [],
    lastError: null,
    platformBridge: initialBridge,

    editingPathNodeId: null,
    selectedVertexIds: [],
    keyAlignTargetId: null,
    clipboardBundle: null,
    lastTransformDelta: null,
    liveNodePatches: {},

    setLiveNodePatches: (patches) => {
      set({ liveNodePatches: patches });
    },

    clearLiveNodePatches: () => {
      if (Object.keys(get().liveNodePatches).length > 0) {
        set({ liveNodePatches: {} });
      }
    },

    getActiveTab: () => {
      const state = get();
      return (
        state.tabs.find((t) => t.id === state.activeTabId) ?? state.tabs[0]!
      );
    },

    newDocument: (title) => {
      const docTitle = title ?? i18n.t('app.untitled');
      const doc = createEmptyDocument(docTitle);
      const tab = bindDocumentTab(doc, docTitle, onStoreChange);
      set((s) => ({
        tabs: [...s.tabs, tab],
        activeTabId: tab.id,
        editingPathNodeId: null,
        selectedVertexIds: [],
        styleRefArtboardId: null,
        missingFontsNotice: [],
        docRevision: s.docRevision + 1,
      }));
      syncTabToDaemon(tab, true);
      return tab.id;
    },

    switchTab: (tabId) => {
      const target = get().tabs.find((t) => t.id === tabId);
      if (!target) return;
      const missing = computeMissingFontsNotice(
        target.store.getState(),
        get().systemFonts,
        get().systemFontsLoaded
      );
      set((s) => ({
        activeTabId: tabId,
        editingPathNodeId: null,
        selectedVertexIds: [],
        liveNodePatches: {},
        styleRefArtboardId: null,
        missingFontsNotice: missing,
        docRevision: s.docRevision + 1,
      }));
      activateTabOnDaemon(target);
    },

    closeTab: (tabId) => {
      const state = get();
      const target = state.tabs.find((t) => t.id === tabId);
      if (!target) return;
      const closingDocId = target.store.getState().id;
      target.unsubscribeStore();
      void state.platformBridge.walClear(closingDocId).catch(() => {});
      if (state.daemonStatus === 'connected') {
        sendWsPayload({ type: 'close_document', docId: closingDocId });
      }

      const remaining = state.tabs.filter((t) => t.id !== tabId);
      if (remaining.length === 0) {
        const doc = createEmptyDocument(i18n.t('app.untitled'));
        const replacement = bindDocumentTab(doc, doc.metadata.title, onStoreChange);
        set((s) => ({
          tabs: [replacement],
          activeTabId: replacement.id,
          editingPathNodeId: null,
          selectedVertexIds: [],
          docRevision: s.docRevision + 1,
        }));
        syncTabToDaemon(replacement, true);
        return;
      }

      const nextActiveId =
        state.activeTabId === tabId ? remaining[0]!.id : state.activeTabId;
      set((s) => ({
        tabs: remaining,
        activeTabId: nextActiveId,
        editingPathNodeId: null,
        selectedVertexIds: [],
        docRevision: s.docRevision + 1,
      }));
      const nextActiveTab = remaining.find((t) => t.id === nextActiveId) ?? remaining[0]!;
      if (nextActiveTab) {
        activateTabOnDaemon(nextActiveTab);
      }
    },

    loadDocumentState: (doc, title, fileName, snapshots, assets, filePath) => {
      const tab = bindDocumentTab(
        doc,
        title ?? doc.metadata.title,
        onStoreChange,
        fileName,
        undefined,
        snapshots ?? [],
        assets ?? {},
        filePath
      );
      const missing = computeMissingFontsNotice(
        doc,
        get().systemFonts,
        get().systemFontsLoaded
      );
      set((s) => ({
        tabs: [...s.tabs, tab],
        activeTabId: tab.id,
        editingPathNodeId: null,
        selectedVertexIds: [],
        styleRefArtboardId: null,
        missingFontsNotice: missing,
        docRevision: s.docRevision + 1,
      }));
      syncTabToDaemon(tab, true);
    },

    openDocumentFromGfxProj: (bytes, fileName, filePath) => {
      const loaded = loadGfxProjFromBytes(bytes);
      get().loadDocumentState(
        loaded.document,
        loaded.manifest.title,
        fileName,
        loaded.snapshots,
        loaded.assets,
        filePath
      );
      get().zoomToFit();
      return loaded.document;
    },

    createSnapshot: (label) => {
      const tab = get().getActiveTab();
      const snap = createManualSnapshot(
        tab.store.getState(),
        label.trim() || `Snapshot v${tab.version}`
      );
      tab.snapshots = [snap, ...tab.snapshots];
      set((s) => ({ docRevision: s.docRevision + 1 }));
      return snap;
    },

    restoreSnapshot: (snapshotId) => {
      const tab = get().getActiveTab();
      const snap = tab.snapshots.find((s) => s.id === snapshotId);
      if (!snap) {
        return {
          ok: false,
          txId: `restore_${snapshotId}`,
          error: {
            code: 'NODE_NOT_FOUND',
            message: `Snapshot "${snapshotId}" not found.`,
          },
        };
      }
      const res = restoreSnapshotToStore(tab.store, snap);
      if (res.ok) {
        const doc = tab.store.getState();
        tab.selection = tab.selection.filter((id) => Boolean(doc.nodes[id]));
        tab.canUndo = tab.store.getHistory().length > 0;
        tab.canRedo = tab.store.getRedoStack().length > 0;
        set((s) => ({ docRevision: s.docRevision + 1 }));
        syncTabToDaemon(tab, true);
      } else {
        set({ lastError: res.error.message });
      }
      return res;
    },

    deleteSnapshot: (snapshotId) => {
      const tab = get().getActiveTab();
      tab.snapshots = tab.snapshots.filter((s) => s.id !== snapshotId);
      set((s) => ({ docRevision: s.docRevision + 1 }));
    },

    openProjectDialog: async () => {
      const bridge = get().platformBridge;
      try {
        const file = await bridge.openProjectFile();
        if (!file) return;
        get().openDocumentFromGfxProj(file.bytes, file.fileName, file.filePath);
        void get().refreshRecentDocs();
      } catch (err) {
        set({
          lastError: err instanceof Error ? err.message : String(err),
        });
      }
    },

    openRecentDoc: async (filePath) => {
      const bridge = get().platformBridge;
      try {
        const file = await bridge.openProjectByPath(filePath);
        if (!file) return;
        get().openDocumentFromGfxProj(file.bytes, file.fileName, file.filePath);
        void get().refreshRecentDocs();
      } catch (err) {
        set({
          lastError: err instanceof Error ? err.message : String(err),
        });
      }
    },

    refreshRecentDocs: async () => {
      try {
        const list = await get().platformBridge.getRecentDocs();
        set({ recentDocs: list });
      } catch {
        // Ignore in web mode
      }
    },

    checkCrashRecovery: async () => {
      try {
        const candidates = await get().platformBridge.checkRecovery();
        set({ recoveryCandidates: candidates });
      } catch {
        // Ignore in web mode
      }
    },

    restoreCrashRecovery: async (docId) => {
      try {
        const res = await get().platformBridge.restoreRecovery(docId);
        if (!res.ok || !res.document) {
          if (res.error) set({ lastError: res.error });
          return false;
        }
        const assets = deserializeAssetsMap(res.assetsBase64);
        get().loadDocumentState(
          res.document,
          res.document.metadata.title,
          undefined,
          [],
          assets
        );
        get().zoomToFit();
        set((s) => ({
          recoveryCandidates: s.recoveryCandidates.filter(
            (c) => c.docId !== docId
          ),
        }));
        return true;
      } catch (err) {
        set({
          lastError: err instanceof Error ? err.message : String(err),
        });
        return false;
      }
    },

    discardCrashRecovery: async (docId) => {
      await get().platformBridge.discardRecovery(docId).catch(() => {});
      set((s) => ({
        recoveryCandidates: s.recoveryCandidates.filter(
          (c) => c.docId !== docId
        ),
      }));
    },

    saveProjectDialog: async (forceSaveAs = false) => {
      const tab = get().getActiveTab();
      const bridge = get().platformBridge;
      try {
        const doc = tab.store.getState();
        const bytes = saveGfxProjToBytes(doc, {
          history: [...tab.store.getHistory()],
          snapshots: [...tab.snapshots],
          ...(Object.keys(tab.assets).length > 0 ? { assets: tab.assets } : {}),
        });
        const baseName = (tab.fileName ?? tab.title ?? 'vector-project').replace(
          /\.gfxproj$/i,
          ''
        );
        const existingPath = forceSaveAs ? undefined : tab.filePath;
        const result = await bridge.saveProjectFileToPath(
          `${baseName}.gfxproj`,
          bytes,
          existingPath
        );
        if (result.ok) {
          tab.dirty = false;
          tab.backupCreated = false;
          if (result.filePath) {
            tab.filePath = result.filePath;
            const sepIdx = Math.max(
              result.filePath.lastIndexOf('/'),
              result.filePath.lastIndexOf('\\')
            );
            tab.fileName =
              sepIdx >= 0 ? result.filePath.slice(sepIdx + 1) : `${baseName}.gfxproj`;
          } else {
            tab.fileName = `${baseName}.gfxproj`;
          }
          void bridge.walClear(doc.id).catch(() => {});
          void get().refreshRecentDocs();
          set((s) => ({ docRevision: s.docRevision + 1 }));
        }
      } catch (err) {
        set({
          lastError: err instanceof Error ? err.message : String(err),
        });
      }
    },

    importSvgDialog: async () => {
      const bridge = get().platformBridge;
      try {
        const file = await bridge.importSvgFile();
        if (!file) return;
        get().importSvgText(file.content, file.fileName.replace(/\.svg$/i, ''));
      } catch (err) {
        set({
          lastError: err instanceof Error ? err.message : String(err),
        });
      }
    },

    importSvgText: (svgText, name) => {
      const tab = get().getActiveTab();
      try {
        const { result, txResult } = insertSvgIntoStore(
          tab.store,
          tab.activePageId,
          svgText,
          { name: name ?? 'Imported SVG' }
        );
        if (!txResult.ok) {
          set({ lastError: txResult.error.message });
          return false;
        }
        tab.selection = [result.rootFrame.id];
        set((s) => ({ docRevision: s.docRevision + 1 }));
        syncTabToDaemon(tab, true);
        get().zoomToFit();
        return true;
      } catch (err) {
        set({
          lastError: err instanceof Error ? err.message : String(err),
        });
        return false;
      }
    },

    importImageDialog: async () => {
      const bridge = get().platformBridge;
      try {
        const file = await bridge.importImageFile();
        if (!file) return null;
        return await get().importImageBytes(
          file.bytes,
          file.fileName,
          file.mimeType
        );
      } catch (err) {
        set({
          lastError: err instanceof Error ? err.message : String(err),
        });
        return null;
      }
    },

    importImageBytes: async (bytes, fileName, mimeType, position) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      try {
        const ext = fileName.split('.').pop()?.toLowerCase() ?? 'png';
        const resolvedMime =
          mimeType ||
          (ext === 'jpg' || ext === 'jpeg'
            ? 'image/jpeg'
            : ext === 'webp'
              ? 'image/webp'
              : ext === 'gif'
                ? 'image/gif'
                : 'image/png');
        const dims = await decodeImageDimensions(bytes, resolvedMime);
        const assetId = createNodeId();
        const sha = sha256Hex(bytes);
        const cleanName = fileName.replace(/\.[^.]+$/, '') || 'Image';

        tab.assets[assetId] = bytes;

        const maxDim = 1600;
        const scaleDown =
          dims.width > maxDim || dims.height > maxDim
            ? maxDim / Math.max(dims.width, dims.height)
            : 1;
        const placedW = Math.max(16, Math.round(dims.width * scaleDown));
        const placedH = Math.max(16, Math.round(dims.height * scaleDown));
        const pos = position ?? {
          x: Math.round((-tab.camera.panX + get().viewportSize.width * 0.5) / tab.camera.zoom - placedW * 0.5),
          y: Math.round((-tab.camera.panY + get().viewportSize.height * 0.5) / tab.camera.zoom - placedH * 0.5),
        };

        const assetRecord: AssetRecord = {
          id: assetId,
          mimeType: resolvedMime,
          sha256: sha,
          width: dims.width,
          height: dims.height,
          storage: 'EMBEDDED',
          pathOrArchiveKey: `assets/${assetId}.${ext}`,
          fileName,
        };

        const worldRect: Rect = {
          x: pos.x,
          y: pos.y,
          width: placedW,
          height: placedH,
        };
        const enclosingArtboardId = findEnclosingArtboardId(
          doc,
          tab.activePageId,
          worldRect
        );
        const targetParentId = enclosingArtboardId ?? tab.activePageId;
        const localTransform = convertWorldTransformToParentLocal(
          doc,
          targetParentId,
          [1, 0, 0, 1, pos.x, pos.y]
        );

        const nodeId = createNodeId();
        const imageNode: ImageNode = {
          ...createBaseNodeFields('IMAGE', {
            id: nodeId,
            name: cleanName,
            parentId: targetParentId,
            transform: localTransform,
            size: { width: placedW, height: placedH },
          }),
          assetId,
          scaleMode: 'FILL',
          adjustments: {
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
          },
          printTextures: [],
        };

        if (get().daemonStatus === 'connected') {
          sendWsPayload({
            type: 'sync_asset',
            docId: doc.id,
            assetId,
            dataBase64: bytesToBase64(bytes),
          });
        }

        const res = get().dispatchTx(
          [
            { op: 'set_asset', asset: assetRecord },
            { op: 'create_node', parentId: targetParentId, node: imageNode },
          ],
          `Import Image: ${cleanName}`
        );
        if (res.ok) {
          get().setSelection([nodeId]);
          return nodeId;
        }
        return null;
      } catch (err) {
        set({
          lastError: err instanceof Error ? err.message : String(err),
        });
        return null;
      }
    },

    getImageLoaderForTab: (tabArg) => {
      const targetTab = tabArg ?? get().getActiveTab();
      return createCachedImageLoader(targetTab, () => {
        set((s) => ({ docRevision: s.docRevision + 1 }));
      });
    },

    exportSvg: async (selectedOnly = false) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const nodeIds =
        selectedOnly && tab.selection.length > 0 ? tab.selection : undefined;
      try {
        const svg = await exportNodesToSvgAsync(doc, nodeIds, {
          includeBackground: !selectedOnly,
          pageId: tab.activePageId,
          ...(Object.keys(tab.assets).length > 0 ? { assets: tab.assets } : {}),
        });
        const base = resolveDefaultExportBaseName(
          doc,
          tab.activePageId,
          tab.selection,
          selectedOnly,
          tab.title
        );
        await get().platformBridge.exportFile(
          `${base}.svg`,
          svg,
          'image/svg+xml;charset=utf-8'
        );
      } catch (err) {
        set({
          lastError: err instanceof Error ? err.message : String(err),
        });
      }
    },

    exportHtml: async (selectedOnly = false) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const nodeIds =
        selectedOnly && tab.selection.length > 0 ? tab.selection : undefined;
      const html = exportNodesToHtml(doc, nodeIds, {
        title: tab.title || doc.metadata.title,
        includeBackground: !selectedOnly,
        includeCssVars: true,
        pageId: tab.activePageId,
      });
      const base = resolveDefaultExportBaseName(
        doc,
        tab.activePageId,
        tab.selection,
        selectedOnly,
        tab.title
      );
      await get().platformBridge.exportFile(
        `${base}.html`,
        html,
        'text/html;charset=utf-8'
      );
      return html;
    },

    exportCssVars: async () => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const css = exportCssVariables(doc);
      const base = resolveDefaultExportBaseName(
        doc,
        tab.activePageId,
        tab.selection,
        false,
        tab.title || 'tokens'
      );
      await get().platformBridge.exportFile(
        `${base}.tokens.css`,
        css,
        'text/css;charset=utf-8'
      );
      return css;
    },

    exportDesignTokensFile: async () => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const tokens = exportDesignTokensDTCG(doc);
      const base = resolveDefaultExportBaseName(
        doc,
        tab.activePageId,
        tab.selection,
        false,
        tab.title || 'tokens'
      );
      await get().platformBridge.exportFile(
        `${base}.tokens.json`,
        JSON.stringify(tokens, null, 2),
        'application/json;charset=utf-8'
      );
      return tokens;
    },

    exportFigmaBridgeBundle: async (selectedOnly = false) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const nodeIds =
        selectedOnly && tab.selection.length > 0 ? tab.selection : undefined;
      const bundle = exportToFigmaBridgeBundle(doc, nodeIds, {
        pageId: tab.activePageId,
        includeBackground: !selectedOnly,
      });
      const base = resolveDefaultExportBaseName(
        doc,
        tab.activePageId,
        tab.selection,
        selectedOnly,
        tab.title || 'vector'
      );
      await get().platformBridge.exportFile(
        `${base}.figma-bridge.json`,
        JSON.stringify(bundle, null, 2),
        'application/json;charset=utf-8'
      );
      return bundle;
    },

    importFigmaBridgeDialog: async () => {
      const file = await get().platformBridge.importJsonFile();
      if (!file) return false;
      return get().importFigmaBridgeJson(file.content);
    },

    importFigmaBridgeJson: (bundleOrJson) => {
      const tab = get().getActiveTab();
      try {
        const { result, txResult } = insertFigmaBridgeIntoStore(
          tab.store,
          tab.activePageId,
          bundleOrJson
        );
        if (!txResult.ok) {
          set({ lastError: txResult.error.message });
          return false;
        }
        syncTabToDaemon(tab, true);
        get().setSelection([result.rootFrame.id]);
        return true;
      } catch (err) {
        set({ lastError: err instanceof Error ? err.message : String(err) });
        return false;
      }
    },

    importPdfDialog: async () => {
      const file = await get().platformBridge.importPdfFile();
      if (!file) return null;
      return get().importPdfBytes(
        file.bytes,
        file.fileName.replace(/\.pdf$/i, '')
      );
    },

    importPdfBytes: async (bytes, name) => {
      const tab = get().getActiveTab();
      try {
        const { result, txResult } = await insertPdfIntoStore(
          tab.store,
          tab.activePageId,
          bytes,
          { name: name ?? 'Imported PDF' }
        );
        if (!txResult.ok) {
          set({ lastError: txResult.error.message });
          return {
            ok: false,
            importedPaths: 0,
            importedTexts: 0,
            warnings: [txResult.error.message],
          };
        }
        syncTabToDaemon(tab, true);
        get().setSelection([result.rootFrame.id]);
        return {
          ok: true,
          importedPaths: result.report.importedPaths,
          importedTexts: result.report.importedTexts,
          warnings: result.report.warnings,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set({ lastError: msg });
        return {
          ok: false,
          importedPaths: 0,
          importedTexts: 0,
          warnings: [msg],
        };
      }
    },

    undoTransactionById: (txId, force = false) => {
      const tab = get().getActiveTab();
      const res = tab.store.undoTransaction(txId, { force });
      if (res.ok) {
        const doc = tab.store.getState();
        const surviving = tab.selection.filter((id) => Boolean(doc.nodes[id]));
        if (surviving.length !== tab.selection.length) {
          tab.selection = surviving;
        }
        tab.canUndo = tab.store.getHistory().length > 0;
        tab.canRedo = tab.store.getRedoStack().length > 0;
        set((s) => ({ docRevision: s.docRevision + 1 }));
        if (get().daemonStatus === 'connected') {
          pendingLocalTxIds.add(res.txId);
          sendWsPayload({
            type: 'undo_tx',
            docId: doc.id,
            txId,
            force,
          });
        }
      } else {
        set({ lastError: res.error.message });
      }
      return res;
    },

    runPlugin: async (pluginId, command, payload) => {
      const tab = get().getActiveTab();
      const res = await get().platformBridge.pluginsRun(
        pluginId,
        command,
        payload,
        {
          store: tab.store,
          getSelection: () => [...get().getActiveTab().selection],
          setSelection: (ids) => get().setSelection(ids),
          exportSvg: (nodeIds) =>
            exportNodesToSvg(tab.store.getState(), nodeIds, {
              pageId: tab.activePageId,
            }),
        }
      );
      if (!res.ok && res.error) {
        set({ lastError: `${res.error.code}: ${res.error.message}` });
      } else {
        set((s) => ({ docRevision: s.docRevision + 1 }));
      }
      return res;
    },

    exportPng: async (selectedOnly = false, scale = 2) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      try {
        let targetRect: Rect | null = null;
        if (selectedOnly && tab.selection.length > 0) {
          let minX = Infinity;
          let minY = Infinity;
          let maxX = -Infinity;
          let maxY = -Infinity;
          for (const id of tab.selection) {
            if (!doc.nodes[id]) continue;
            const b = computeNodeWorldBounds(doc, id);
            minX = Math.min(minX, b.x);
            minY = Math.min(minY, b.y);
            maxX = Math.max(maxX, b.x + b.width);
            maxY = Math.max(maxY, b.y + b.height);
          }
          if (Number.isFinite(minX)) {
            targetRect = {
              x: minX,
              y: minY,
              width: Math.max(1, maxX - minX),
              height: Math.max(1, maxY - minY),
            };
          }
        }
        if (!targetRect) {
          targetRect = collectPageNodeBounds(doc, tab.activePageId) ?? {
            x: 0,
            y: 0,
            width: 800,
            height: 600,
          };
        }

        const logicalW = Math.max(1, targetRect.width);
        const logicalH = Math.max(1, targetRect.height);
        const capped = computeCappedRasterDimensions(
          logicalW,
          logicalH,
          scale,
          MAX_CAPTURE_DIMENSION,
          MAX_CAPTURE_PIXEL_BUDGET
        );
        await preloadTabImages(tab);
        const { dataUrl } = renderOffscreenCanvasPngOrDataUrl(
          doc,
          tab.activePageId,
          targetRect,
          logicalW,
          logicalH,
          capped.effectiveScale,
          'png',
          1,
          tab.cache,
          tab.spatialIndex,
          {
            transparentBackground: selectedOnly,
            imageLoader: get().getImageLoaderForTab(tab),
            isExport: true,
            pixelWidth: capped.pixelWidth,
            pixelHeight: capped.pixelHeight,
          }
        );
        const bytes = dataUrlToUint8Array(dataUrl);
        const base = resolveDefaultExportBaseName(
          doc,
          tab.activePageId,
          tab.selection,
          selectedOnly,
          tab.title
        );
        await get().platformBridge.exportFile(
          `${base}.png`,
          bytes,
          'image/png'
        );
      } catch (err) {
        set({
          lastError: err instanceof Error ? err.message : String(err),
        });
      }
    },

    exportWithOptions: async (options) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const bridge = get().platformBridge;
      const nodeIds =
        options.selectedOnly && tab.selection.length > 0
          ? tab.selection
          : undefined;
      const resolvedBase = resolveDefaultExportBaseName(
        doc,
        tab.activePageId,
        tab.selection,
        options.selectedOnly,
        tab.title
      );
      const base =
        options.baseName !== undefined && options.baseName.trim().length > 0
          ? sanitizeExportFileName(options.baseName, resolvedBase)
          : resolvedBase;
      const extMap: Record<ExportFormatKind, string> = {
        SVG: 'svg',
        PNG: 'png',
        JPEG: 'jpg',
        WEBP: 'webp',
        PDF: 'pdf',
        HTML: 'html',
        CSS: 'tokens.css',
        DESIGN_TOKENS: 'tokens.json',
        FIGMA_BRIDGE: 'figma-bridge.json',
        JSON: 'json',
      };
      const fileName = `${base}.${extMap[options.format]}`;

      // In Web mode, render raster formats directly on the browser 2D canvas
      if (
        bridge.kind === 'web' &&
        (options.format === 'PNG' ||
          options.format === 'JPEG' ||
          options.format === 'WEBP')
      ) {
        try {
          let targetRect: Rect | null = null;
          if (nodeIds && nodeIds.length > 0) {
            let minX = Infinity;
            let minY = Infinity;
            let maxX = -Infinity;
            let maxY = -Infinity;
            for (const id of nodeIds) {
              if (!doc.nodes[id]) continue;
              const b = computeNodeWorldBounds(doc, id);
              minX = Math.min(minX, b.x);
              minY = Math.min(minY, b.y);
              maxX = Math.max(maxX, b.x + b.width);
              maxY = Math.max(maxY, b.y + b.height);
            }
            if (Number.isFinite(minX)) {
              targetRect = {
                x: minX,
                y: minY,
                width: Math.max(1, maxX - minX),
                height: Math.max(1, maxY - minY),
              };
            }
          }
          if (!targetRect) {
            targetRect = collectPageNodeBounds(doc, tab.activePageId) ?? {
              x: 0,
              y: 0,
              width: 800,
              height: 600,
            };
          }
          await preloadTabImages(tab);
          const fmt =
            options.format === 'JPEG'
              ? 'jpeg'
              : options.format === 'WEBP'
                ? 'webp'
                : 'png';
          const logicalW = Math.max(1, targetRect.width);
          const logicalH = Math.max(1, targetRect.height);
          const capped = computeCappedRasterDimensions(
            logicalW,
            logicalH,
            Math.max(0.25, Math.min(4, options.scale)),
            MAX_CAPTURE_DIMENSION,
            MAX_CAPTURE_PIXEL_BUDGET
          );
          const { dataUrl } = renderOffscreenCanvasPngOrDataUrl(
            doc,
            tab.activePageId,
            targetRect,
            logicalW,
            logicalH,
            capped.effectiveScale,
            fmt,
            options.quality,
            tab.cache,
            tab.spatialIndex,
            {
              transparentBackground: options.transparent && fmt !== 'jpeg',
              imageLoader: get().getImageLoaderForTab(tab),
              isExport: true,
              pixelWidth: capped.pixelWidth,
              pixelHeight: capped.pixelHeight,
            }
          );
          const mime =
            fmt === 'jpeg'
              ? 'image/jpeg'
              : fmt === 'webp'
                ? 'image/webp'
                : 'image/png';
          const ok = await bridge.exportFile(
            fileName,
            dataUrlToUint8Array(dataUrl),
            mime
          );
          return { ok, mimeType: mime, warnings: [] };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          set({ lastError: msg });
          return { ok: false, warnings: [], error: msg };
        }
      }

      const assetsBase64 = serializeAssetsMap(tab.assets);
      const res = await bridge.exportFormattedFile({
        doc,
        fileName,
        format: options.format,
        pageId: tab.activePageId,
        ...(nodeIds ? { nodeIds } : {}),
        scale: options.scale,
        dpi: options.printOptions?.dpi,
        quality: options.quality,
        transparent: options.transparent,
        includeBackground: !options.transparent,
        optimizeSvg: options.optimizeSvg,
        ...(Object.keys(assetsBase64).length > 0 ? { assetsBase64 } : {}),
        ...(options.printOptions ? { printOptions: options.printOptions } : {}),
      });
      if (!res.ok && res.error) {
        set({ lastError: res.error });
      }
      return res;
    },

    dispatchTx: (ops, label, actor = 'human', options) => {
      if (Object.keys(get().liveNodePatches).length > 0) {
        set({ liveNodePatches: {} });
      }
      const tab = get().getActiveTab();
      const docBefore = tab.store.getState();
      const txId = `tx_${createNodeId()}`;
      const tx: Transaction = {
        txId,
        actor,
        label,
        baseVersion: tab.store.getVersion(),
        conflictPolicy: 'NODE_LEVEL',
        ops,
      };
      if (!options?.skipDaemonEcho) {
        pendingLocalTxIds.add(txId);
      }
      const res = tab.store.dispatch(tx);
      if (!res.ok) {
        pendingLocalTxIds.delete(txId);
        set({ lastError: res.error.message });
      } else {
        if (!options?.skipDaemonEcho && get().daemonStatus === 'connected') {
          sendWsPayload({
            type: 'dispatch_tx',
            docId: tab.store.getState().id,
            tx,
          });
        }
        const bridge = get().platformBridge;
        if (bridge.kind === 'electron') {
          const docId = tab.store.getState().id;
          if (!tab.backupCreated) {
            tab.backupCreated = true;
            const assetsB64 = serializeAssetsMap(tab.assets);
            void bridge
              .createAutoBackup(
                docBefore,
                Object.keys(assetsB64).length > 0 ? assetsB64 : undefined
              )
              .catch(() => {});
          }
          void bridge.walAppendTx(docId, tx).catch(() => {});
        }
      }
      return res;
    },

    undo: () => {
      if (Object.keys(get().liveNodePatches).length > 0) {
        set({ liveNodePatches: {} });
      }
      const tab = get().getActiveTab();
      const res = tab.store.undo();
      if (res.ok && get().daemonStatus === 'connected') {
        pendingLocalTxIds.add(res.txId);
        sendWsPayload({
          type: 'undo',
          docId: tab.store.getState().id,
        });
      }
      return res;
    },

    redo: () => {
      if (Object.keys(get().liveNodePatches).length > 0) {
        set({ liveNodePatches: {} });
      }
      const tab = get().getActiveTab();
      const res = tab.store.redo();
      if (res.ok && get().daemonStatus === 'connected') {
        pendingLocalTxIds.add(res.txId);
        sendWsPayload({
          type: 'redo',
          docId: tab.store.getState().id,
        });
      }
      return res;
    },

    setActivePage: (pageId) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const page = doc.nodes[pageId];
      if (!page || page.type !== 'PAGE') return;

      tab.selection = [];
      set({ editingPathNodeId: null, selectedVertexIds: [] });
      get().dispatchTx(
        [
          {
            op: 'update_node',
            nodeId: doc.id,
            patch: { activePageId: pageId },
          },
        ],
        `Switch Page: ${page.name}`
      );
      tab.spatialIndex.rebuild(tab.store.getState(), pageId);
      set((s) => ({ docRevision: s.docRevision + 1 }));
    },

    addPage: (name) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const pageNum = doc.pageIds.length + 1;
      const pageId = createNodeId();
      const newPage: PageNode = {
        ...createBaseNodeFields('PAGE', {
          id: pageId,
          name: name ?? `Page ${pageNum}`,
          parentId: doc.id,
          childIds: [],
          blendMode: 'PASS_THROUGH',
          size: { width: 0, height: 0 },
        }),
        guides: [],
        layoutGridVisible: true,
        background: { r: 0.11, g: 0.115, b: 0.13, a: 1 },
      };

      const res = get().dispatchTx(
        [
          { op: 'create_node', parentId: doc.id, node: newPage },
          { op: 'update_node', nodeId: doc.id, patch: { activePageId: pageId } },
        ],
        `Add ${newPage.name}`
      );
      if (res.ok) {
        tab.selection = [];
        set({ editingPathNodeId: null, selectedVertexIds: [] });
        tab.spatialIndex.rebuild(tab.store.getState(), pageId);
        set((s) => ({ docRevision: s.docRevision + 1 }));
      }
      return pageId;
    },

    renamePage: (pageId, name) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      get().dispatchTx(
        [{ op: 'update_node', nodeId: pageId, patch: { name: trimmed } }],
        'Rename Page'
      );
    },

    setSelection: (ids, broadcast = true) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const deduped: NodeId[] = [];
      const seen = new Set<NodeId>();
      for (const id of ids) {
        if (seen.has(id)) continue;
        const n = doc.nodes[id];
        if (!n || n.type === 'DOCUMENT' || n.type === 'PAGE') continue;
        seen.add(id);
        deduped.push(id);
      }
      tab.selection = deduped;
      const curEdit = get().editingPathNodeId;
      const clearPathEdit =
        curEdit && (deduped.length !== 1 || deduped[0] !== curEdit);
      set((s) => ({
        docRevision: s.docRevision + 1,
        ...(clearPathEdit ? { editingPathNodeId: null, selectedVertexIds: [] } : {}),
      }));
      if (broadcast && get().daemonStatus === 'connected') {
        sendWsPayload({
          type: 'set_selection',
          docId: doc.id,
          nodeIds: deduped,
        });
      }
    },

    toggleSelectNode: (id) => {
      const tab = get().getActiveTab();
      const exists = tab.selection.includes(id);
      const next = exists
        ? tab.selection.filter((x) => x !== id)
        : [...tab.selection, id];
      get().setSelection(next);
    },

    selectAllOnPage: () => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const page = doc.nodes[tab.activePageId];
      if (!page) return;
      const selectable = page.childIds.filter((id) => {
        const n = doc.nodes[id];
        return Boolean(n && n.visible && !n.locked);
      });
      get().setSelection(selectable);
    },

    deleteSelection: () => {
      const tab = get().getActiveTab();
      if (tab.selection.length === 0) return;
      const doc = tab.store.getState();
      const selectedSet = new Set(tab.selection);
      const roots = tab.selection.filter((id) => {
        if (!doc.nodes[id] || isNodeOrAncestorLocked(doc, id)) return false;
        let curr = doc.nodes[id]?.parentId ?? null;
        while (curr) {
          if (selectedSet.has(curr)) return false;
          curr = doc.nodes[curr]?.parentId ?? null;
        }
        return true;
      });
      if (roots.length === 0) return;
      const ops: DocOp[] = roots.map((nodeId) => ({ op: 'delete_node', nodeId }));
      const res = get().dispatchTx(ops, 'Delete Layers');
      if (res.ok) {
        const deletedSet = new Set(roots);
        const remaining = tab.selection.filter((id) => !deletedSet.has(id) && Boolean(tab.store.getState().nodes[id]));
        get().setSelection(remaining);
      }
    },

    duplicateSelection: () => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      if (tab.selection.length === 0) return [];

      const ops: DocOp[] = [];
      const newRootIds: NodeId[] = [];

      const cloneSubtree = (
        origId: NodeId,
        newParentId: NodeId,
        isRoot: boolean
      ): NodeId => {
        const orig = doc.nodes[origId];
        if (!orig) return origId;
        const newId = createNodeId();
        const cloned = cloneDocument(orig);
        cloned.id = newId;
        cloned.parentId = newParentId;
        cloned.childIds = [];
        if (isRoot) {
          cloned.name =
            get().locale === 'zh-CN'
              ? `${orig.name} 副本`
              : `${orig.name} Copy`;
          const m = [...cloned.transform] as Matrix2D;
          m[4] += 16;
          m[5] += 16;
          cloned.transform = m;
          newRootIds.push(newId);
        }
        const parent = doc.nodes[newParentId];
        const insertIdx =
          isRoot && parent
            ? Math.max(0, parent.childIds.indexOf(origId) + 1)
            : undefined;
        ops.push({
          op: 'create_node',
          parentId: newParentId,
          ...(insertIdx !== undefined ? { index: insertIdx } : {}),
          node: cloned,
        });
        for (const cid of orig.childIds) {
          cloneSubtree(cid, newId, false);
        }
        return newId;
      };

      for (const id of tab.selection) {
        const n = doc.nodes[id];
        if (!n || !n.parentId) continue;
        cloneSubtree(id, n.parentId, true);
      }

      if (ops.length === 0) return [];
      const res = get().dispatchTx(ops, 'Duplicate Layers');
      if (res.ok) {
        get().setSelection(newRootIds);
      }
      return newRootIds;
    },

    groupSelection: () => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const ids = tab.selection.filter((id) => Boolean(doc.nodes[id]));
      if (ids.length === 0) return null;

      const first = doc.nodes[ids[0]!]!;
      const parentId = first.parentId ?? tab.activePageId;
      const parent = doc.nodes[parentId];
      if (!parent) return null;

      const groupId = createNodeId();
      const groupNode: SceneNode = {
        ...createBaseNodeFields('GROUP', {
          id: groupId,
          name: 'Group',
          parentId,
          blendMode: 'PASS_THROUGH',
          size: { width: 0, height: 0 },
        }),
      };

      const insertIdx = Math.max(0, parent.childIds.indexOf(first.id));
      const ops: DocOp[] = [
        { op: 'create_node', parentId, index: insertIdx, node: groupNode },
      ];

      ids.forEach((id, idx) => {
        ops.push({
          op: 'move_node',
          nodeId: id,
          newParentId: groupId,
          index: idx,
        });
      });

      const res = get().dispatchTx(ops, 'Group Layers');
      if (res.ok) {
        get().setSelection([groupId]);
        return groupId;
      }
      return null;
    },

    ungroupSelection: () => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const ops: DocOp[] = [];
      const nextSelection: NodeId[] = [];

      for (const id of tab.selection) {
        const node = doc.nodes[id];
        if (!node || node.type !== 'GROUP' || !node.parentId) continue;
        const parent = doc.nodes[node.parentId];
        if (!parent) continue;
        const groupIdx = Math.max(0, parent.childIds.indexOf(id));
        const parentWorld = getNodeWorldMatrix(doc, node.parentId);
        const invParent = invertMatrix(parentWorld);

        node.childIds.forEach((cid, i) => {
          const child = doc.nodes[cid];
          if (child && invParent) {
            const groupWorld = multiplyMatrices(parentWorld, node.transform);
            const childWorld = multiplyMatrices(groupWorld, child.transform);
            const localInParent = multiplyMatrices(invParent, childWorld);
            ops.push({
              op: 'update_node',
              nodeId: cid,
              patch: { transform: localInParent },
            });
          }
          ops.push({
            op: 'move_node',
            nodeId: cid,
            newParentId: node.parentId!,
            index: groupIdx + i,
          });
          nextSelection.push(cid);
        });

        ops.push({ op: 'delete_node', nodeId: id });
      }

      if (ops.length === 0) return;
      const res = get().dispatchTx(ops, 'Ungroup Layers');
      if (res.ok) {
        get().setSelection(nextSelection);
      }
    },

    reorderNode: (nodeId, direction) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const node = doc.nodes[nodeId];
      if (!node || !node.parentId) return;
      const parent = doc.nodes[node.parentId];
      if (!parent) return;

      const idx = parent.childIds.indexOf(nodeId);
      if (idx < 0) return;
      const maxIdx = parent.childIds.length - 1;
      let targetIdx = idx;
      if (direction === 'up') targetIdx = Math.min(maxIdx, idx + 1);
      else if (direction === 'down') targetIdx = Math.max(0, idx - 1);
      else if (direction === 'top') targetIdx = maxIdx;
      else if (direction === 'bottom') targetIdx = 0;

      if (targetIdx === idx) return;
      get().dispatchTx(
        [
          {
            op: 'move_node',
            nodeId,
            newParentId: node.parentId,
            index: targetIdx,
          },
        ],
        'Reorder Layer'
      );
    },

    toggleNodeVisibility: (nodeId) => {
      const tab = get().getActiveTab();
      const node = tab.store.getNode(nodeId);
      if (!node) return;
      get().dispatchTx(
        [{ op: 'update_node', nodeId, patch: { visible: !node.visible } }],
        node.visible ? 'Hide Layer' : 'Show Layer'
      );
    },

    toggleNodeLock: (nodeId) => {
      const tab = get().getActiveTab();
      const node = tab.store.getNode(nodeId);
      if (!node) return;
      get().dispatchTx(
        [{ op: 'update_node', nodeId, patch: { locked: !node.locked } }],
        node.locked ? 'Unlock Layer' : 'Lock Layer'
      );
    },

    renameNode: (nodeId, name) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      get().dispatchTx(
        [{ op: 'update_node', nodeId, patch: { name: trimmed } }],
        'Rename Layer'
      );
    },

    alignSelection: (alignment, alignTo = 'SELECTION') => {
      const tab = get().getActiveTab();
      const effectiveMode: AlignToMode =
        tab.selection.length === 1 && alignTo === 'SELECTION'
          ? 'ARTBOARD'
          : alignTo;
      get().alignWithTarget(
        alignment,
        effectiveMode,
        get().keyAlignTargetId ?? undefined
      );
    },

    alignWithTarget: (alignment, alignTo, keyNodeId) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      if (tab.selection.length === 0) return;
      const ops = alignNodes(
        doc,
        tab.selection,
        alignment,
        alignTo,
        keyNodeId ?? get().keyAlignTargetId ?? undefined
      );
      if (ops.length > 0) {
        get().dispatchTx(ops, `Align ${alignment}`);
      }
    },

    distributeSelection: (axis) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const ops = distributeNodes(doc, tab.selection, axis);
      if (ops.length > 0) {
        get().dispatchTx(ops, `Distribute ${axis}`);
      }
    },

    tidyUp: (options) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const ops = tidyUpSelection(doc, tab.selection, options);
      if (ops.length > 0) {
        get().dispatchTx(ops, 'Tidy Up');
      }
    },

    insertArtboardPreset: (presetId) => {
      const preset = ARTBOARD_PRESETS.find((p) => p.id === presetId);
      if (!preset) return null;
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const page = doc.nodes[tab.activePageId];
      if (!page) return null;

      let nextX = 0;
      for (const cid of page.childIds) {
        const b = computeNodeWorldBounds(doc, cid);
        nextX = Math.max(nextX, b.x + b.width + 64);
      }
      if (page.childIds.length === 0) {
        nextX = 0;
      }

      const id = createNodeId();
      const frame: FrameNode = {
        ...createBaseNodeFields('FRAME', {
          id,
          name: preset.name,
          parentId: tab.activePageId,
          transform: [1, 0, 0, 1, nextX, 0],
          size: { width: preset.width, height: preset.height },
          fills: [
            {
              id: createNodeId(),
              type: 'SOLID',
              visible: true,
              opacity: 1,
              blendMode: 'NORMAL',
              color: { r: 1, g: 1, b: 1, a: 1 },
            },
          ],
        }),
        clipContent: true,
        layoutGrids: [],
        isArtboard: true,
        presetId: preset.id,
      };

      const res = get().dispatchTx(
        [{ op: 'create_node', parentId: tab.activePageId, node: frame }],
        `Insert ${preset.name}`
      );
      if (res.ok) {
        get().setSelection([id]);
        get().zoomToFit();
        return id;
      }
      return null;
    },

    // --- P1 Actions ---

    setEditingPathNodeId: (nodeId) =>
      set({ editingPathNodeId: nodeId, selectedVertexIds: [] }),

    setSelectedVertexIds: (ids) => set({ selectedVertexIds: ids }),

    setKeyAlignTargetId: (nodeId) => set({ keyAlignTargetId: nodeId }),

    recordTransformDelta: (delta) => set({ lastTransformDelta: delta }),

    repeatLastTransform: (duplicate = true) => {
      const delta = get().lastTransformDelta;
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      if (!delta || tab.selection.length === 0) return [];

      const applyDeltaToNode = (node: SceneNode): Matrix2D => {
        const comp = decomposeMatrix(node.transform);
        const ox = node.size.width * node.transformOrigin.x;
        const oy = node.size.height * node.transformOrigin.y;
        const pivotBefore =
          delta.dRotation !== 0
            ? {
                x: node.transform[0] * ox + node.transform[2] * oy + node.transform[4],
                y: node.transform[1] * ox + node.transform[3] * oy + node.transform[5],
              }
            : null;
        const linear = composeMatrix({
          tx: 0,
          ty: 0,
          rotation: comp.rotation + delta.dRotation,
          scaleX: comp.scaleX * delta.dScaleX,
          scaleY: comp.scaleY * delta.dScaleY,
          skewX: comp.skewX,
        });
        if (pivotBefore) {
          const pivotAfter = {
            x: linear[0] * ox + linear[2] * oy,
            y: linear[1] * ox + linear[3] * oy,
          };
          return [
            linear[0],
            linear[1],
            linear[2],
            linear[3],
            pivotBefore.x - pivotAfter.x + delta.dx,
            pivotBefore.y - pivotAfter.y + delta.dy,
          ];
        }
        return [
          linear[0],
          linear[1],
          linear[2],
          linear[3],
          comp.tx + delta.dx,
          comp.ty + delta.dy,
        ];
      };

      if (!duplicate) {
        const ops: DocOp[] = [];
        for (const id of tab.selection) {
          const node = doc.nodes[id];
          if (!node) continue;
          ops.push({
            op: 'update_node',
            nodeId: id,
            patch: { transform: applyDeltaToNode(node) },
          });
        }
        if (ops.length > 0) {
          get().dispatchTx(ops, 'Repeat Transform');
        }
        return [...tab.selection];
      }

      const ops: DocOp[] = [];
      const newIds: NodeId[] = [];

      const cloneSub = (origId: NodeId, parentId: NodeId, isRoot: boolean) => {
        const orig = doc.nodes[origId];
        if (!orig) return;
        const newId = createNodeId();
        const cloned = cloneDocument(orig);
        cloned.id = newId;
        cloned.parentId = parentId;
        cloned.childIds = [];
        if (isRoot) {
          cloned.transform = applyDeltaToNode(orig);
          newIds.push(newId);
        }
        ops.push({ op: 'create_node', parentId, node: cloned });
        for (const cid of orig.childIds) {
          cloneSub(cid, newId, false);
        }
      };

      for (const id of tab.selection) {
        const node = doc.nodes[id];
        if (!node || !node.parentId) continue;
        cloneSub(id, node.parentId, true);
      }

      if (ops.length === 0) return [];
      const res = get().dispatchTx(ops, 'Repeat Last Transform');
      if (res.ok) {
        get().setSelection(newIds);
      }
      return newIds;
    },

    copySelectionToClipboard: () => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      if (tab.selection.length === 0) return null;
      const bundle = serializeClipboardBundle(doc, tab.selection);
      set({ clipboardBundle: bundle });
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(JSON.stringify(bundle)).catch(() => {});
      }
      return bundle;
    },

    pasteFromClipboard: (bundleOverride) => {
      const bundle = bundleOverride ?? get().clipboardBundle;
      if (!bundle) return [];
      const tab = get().getActiveTab();
      const doc = tab.store.getState();

      // Determine target parent: active frame if single frame selected, else active page
      let targetParentId = tab.activePageId;
      if (tab.selection.length === 1) {
        const sel = doc.nodes[tab.selection[0]!];
        if (sel && (sel.type === 'FRAME' || sel.type === 'GROUP' || sel.type === 'SECTION')) {
          targetParentId = sel.id;
        } else if (sel && sel.parentId) {
          targetParentId = sel.parentId;
        }
      }

      const pasteRes = pasteClipboardBundle(
        tab.store,
        bundle,
        targetParentId,
        { x: 16, y: 16 },
        { actor: 'human', label: 'Paste Layers' }
      );
      if (!pasteRes.ok) {
        set({ lastError: pasteRes.error ?? 'Failed to paste clipboard bundle.' });
        return [];
      }
      syncTabToDaemon(tab, true);
      if (pasteRes.pastedRootIds.length > 0) {
        get().setSelection(pasteRes.pastedRootIds);
      }
      return pasteRes.pastedRootIds;
    },

    toggleMask: (maskType = 'ALPHA') => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      if (tab.selection.length === 0) return;

      const ops: DocOp[] = [];
      for (const id of tab.selection) {
        const node = doc.nodes[id];
        if (!node) continue;
        const nextIsMask = !node.isMask;
        ops.push({
          op: 'update_node',
          nodeId: id,
          patch: nextIsMask
            ? { isMask: true, maskType }
            : { isMask: false },
        });
      }
      if (ops.length > 0) {
        get().dispatchTx(ops, 'Toggle Mask');
      }
    },

    booleanOperate: async (op, nonDestructive = true) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const nodes = tab.selection
        .map((id) => doc.nodes[id])
        .filter((n): n is SceneNode => Boolean(n && n.parentId));
      if (nodes.length < 2) return [];

      const first = nodes[0]!;
      const parentId = first.parentId!;
      const parent = doc.nodes[parentId];
      if (!parent) return [];
      const parentWorld = getNodeWorldMatrix(doc, parentId);
      const invParent = invertMatrix(parentWorld) ?? identityMatrix();

      if (nonDestructive && op !== 'DIVIDE') {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const n of nodes) {
          const b = computeNodeWorldBounds(doc, n.id);
          minX = Math.min(minX, b.x);
          minY = Math.min(minY, b.y);
          maxX = Math.max(maxX, b.x + b.width);
          maxY = Math.max(maxY, b.y + b.height);
        }

        const boolId = createNodeId();
        const boolOriginInParent = {
          x: invParent[0] * minX + invParent[2] * minY + invParent[4],
          y: invParent[1] * minX + invParent[3] * minY + invParent[5],
        };
        const boolNode: BooleanOpNode = {
          ...createBaseNodeFields('BOOLEAN_OP', {
            id: boolId,
            name: `Boolean (${op})`,
            parentId,
            transform: [1, 0, 0, 1, boolOriginInParent.x, boolOriginInParent.y],
            size: {
              width: Math.max(1, maxX - minX),
              height: Math.max(1, maxY - minY),
            },
            fills: cloneDocument(first.fills),
            strokes: cloneDocument(first.strokes),
          }),
          booleanOperation: op,
        };

        const boolWorld = multiplyMatrices(parentWorld, boolNode.transform);
        const invBoolWorld = invertMatrix(boolWorld) ?? identityMatrix();
        const insertIdx = Math.max(0, parent.childIds.indexOf(first.id));

        const ops: DocOp[] = [
          { op: 'create_node', parentId, index: insertIdx, node: boolNode },
        ];
        nodes.forEach((n, idx) => {
          const childWorld = getNodeWorldMatrix(doc, n.id);
          const localInBool = multiplyMatrices(invBoolWorld, childWorld);
          ops.push({
            op: 'update_node',
            nodeId: n.id,
            patch: { transform: localInBool },
          });
          ops.push({
            op: 'move_node',
            nodeId: n.id,
            newParentId: boolId,
            index: idx,
          });
        });

        const res = get().dispatchTx(ops, `Boolean ${op}`);
        if (res.ok) {
          get().setSelection([boolId]);
          return [boolId];
        }
        return [];
      }

      // Destructive / DIVIDE boolean
      try {
        const networksInParent: VectorNetwork[] = [];
        const participatingNodes: SceneNode[] = [];
        for (const n of nodes) {
          if (isNodeOrAncestorLocked(doc, n.id)) continue;
          const localNet = nodeToLocalVectorNetwork(n);
          if (!localNet) continue;
          const worldMat = getNodeWorldMatrix(doc, n.id);
          const relMat = multiplyMatrices(invParent, worldMat);
          networksInParent.push(transformVectorNetwork(localNet, relMat));
          participatingNodes.push(n);
        }
        if (networksInParent.length < 2) return [];

        const results = await booleanOperateNetworks(networksInParent, op);
        if (results.length === 0) return [];

        const ops: DocOp[] = [];
        const createdIds: NodeId[] = [];
        const primaryParticipant = participatingNodes[0]!;
        const insertIdx = Math.max(0, parent.childIds.indexOf(primaryParticipant.id));

        results.forEach((resNet, idx) => {
          const { normalized, bounds } = normalizeNetworkToOrigin(resNet);
          const pathId = createNodeId();
          createdIds.push(pathId);
          const styleSource =
            participatingNodes[Math.min(idx, participatingNodes.length - 1)]!;
          const vpNode: VectorPathNode = {
            ...createBaseNodeFields('VECTOR_PATH', {
              id: pathId,
              name: results.length > 1 ? `Part ${idx + 1}` : `Boolean (${op})`,
              parentId,
              transform: [1, 0, 0, 1, bounds.x, bounds.y],
              size: {
                width: Math.max(1, bounds.width),
                height: Math.max(1, bounds.height),
              },
              fills: cloneDocument(styleSource.fills),
              strokes: cloneDocument(styleSource.strokes),
              opacity: styleSource.opacity,
              blendMode: styleSource.blendMode,
            }),
            network: normalized,
            fillRule: normalized.regions[0]?.fillRule ?? 'evenodd',
          };
          ops.push({
            op: 'create_node',
            parentId,
            index: insertIdx + idx,
            node: vpNode,
          });
        });

        for (const n of participatingNodes) {
          ops.push({ op: 'delete_node', nodeId: n.id });
        }

        const res = get().dispatchTx(ops, `Boolean ${op}`);
        if (res.ok) {
          get().setSelection(createdIds);
          return createdIds;
        }
      } catch (err) {
        set({ lastError: err instanceof Error ? err.message : String(err) });
      }
      return [];
    },

    convertBooleanToPath: async () => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      if (tab.selection.length !== 1) return null;
      const node = doc.nodes[tab.selection[0]!];
      if (!node || node.type !== 'BOOLEAN_OP' || !node.parentId) return null;
      const parent = doc.nodes[node.parentId];
      if (!parent) return null;

      try {
        const net = await evaluateBooleanNode(doc, node.id, tab.cache);
        if (!net) return null;
        const { normalized, bounds } = normalizeNetworkToOrigin(net);
        const newTransform = multiplyMatrices(
          node.transform,
          translateMatrix(bounds.x, bounds.y)
        );
        const pathId = createNodeId();
        const insertIdx = Math.max(0, parent.childIds.indexOf(node.id));
        const vpNode: VectorPathNode = {
          ...createBaseNodeFields('VECTOR_PATH', {
            id: pathId,
            name: `${node.name} Path`,
            parentId: node.parentId,
            transform: newTransform,
            size: {
              width: Math.max(1, bounds.width),
              height: Math.max(1, bounds.height),
            },
            fills: cloneDocument(node.fills),
            strokes: cloneDocument(node.strokes),
            effects: cloneDocument(node.effects),
            opacity: node.opacity,
            blendMode: node.blendMode,
          }),
          network: normalized,
          fillRule: normalized.regions[0]?.fillRule ?? 'evenodd',
        };
        const res = get().dispatchTx(
          [
            {
              op: 'create_node',
              parentId: node.parentId,
              index: insertIdx,
              node: vpNode,
            },
            { op: 'delete_node', nodeId: node.id },
          ],
          'Flatten Boolean to Path'
        );
        if (res.ok) {
          get().setSelection([pathId]);
          return pathId;
        }
      } catch (err) {
        set({ lastError: err instanceof Error ? err.message : String(err) });
      }
      return null;
    },

    simplifySelectedPath: (tolerance = 2) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      if (tab.selection.length !== 1) return;
      const node = doc.nodes[tab.selection[0]!];
      if (!node || node.type !== 'VECTOR_PATH') return;
      const simplified = simplifyVectorNetwork(node.network, tolerance);
      const bounds = getVectorNetworkBounds(simplified);
      get().dispatchTx(
        [
          {
            op: 'update_node',
            nodeId: node.id,
            patch: {
              network: simplified,
              size: {
                width: Math.max(1, bounds.width),
                height: Math.max(1, bounds.height),
              },
            },
          },
        ],
        'Simplify Path'
      );
    },

    smoothSelectedPath: () => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      if (tab.selection.length !== 1) return;
      const node = doc.nodes[tab.selection[0]!];
      if (!node || node.type !== 'VECTOR_PATH') return;
      const smoothed = smoothVectorNetwork(node.network, 1, 0.5);
      get().dispatchTx(
        [
          {
            op: 'update_node',
            nodeId: node.id,
            patch: { network: smoothed },
          },
        ],
        'Smooth Path'
      );
    },

    offsetSelectedPath: async (delta) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      if (tab.selection.length !== 1) return;
      const node = doc.nodes[tab.selection[0]!];
      if (!node || !node.parentId) return;
      const localNet = nodeToLocalVectorNetwork(node);
      if (!localNet) return;

      try {
        const offsetNet = await offsetVectorNetwork(localNet, delta, 'miter', 4);
        if (offsetNet.segments.length === 0) return;
        const { normalized, bounds } = normalizeNetworkToOrigin(offsetNet);
        const newTransform = multiplyMatrices(
          node.transform,
          translateMatrix(bounds.x, bounds.y)
        );
        const newId = createNodeId();
        const vpNode: VectorPathNode = {
          ...createBaseNodeFields('VECTOR_PATH', {
            id: newId,
            name: `${node.name} Offset`,
            parentId: node.parentId,
            transform: newTransform,
            size: {
              width: Math.max(1, bounds.width),
              height: Math.max(1, bounds.height),
            },
            fills: cloneDocument(node.fills),
            strokes: cloneDocument(node.strokes),
          }),
          network: normalized,
          fillRule: normalized.regions[0]?.fillRule ?? 'nonzero',
        };
        const res = get().dispatchTx(
          [{ op: 'create_node', parentId: node.parentId, node: vpNode }],
          'Offset Path'
        );
        if (res.ok) {
          get().setSelection([newId]);
        }
      } catch (err) {
        set({ lastError: err instanceof Error ? err.message : String(err) });
      }
    },

    outlineSelectedStroke: async () => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      if (tab.selection.length !== 1) return;
      const node = doc.nodes[tab.selection[0]!];
      if (!node || !node.parentId) return;
      const parent = doc.nodes[node.parentId];
      if (!parent) return;

      const localNet = nodeToLocalVectorNetwork(node);
      const visibleStroke = node.strokes.find((s) => s.visible && s.weight > 0);
      if (!localNet || !visibleStroke) return;

      try {
        const outlined = await outlineStrokeToVectorNetwork(
          localNet,
          visibleStroke.weight,
          visibleStroke.cap,
          visibleStroke.join,
          visibleStroke.miterLimit,
          visibleStroke.widthProfile
        );
        if (outlined.segments.length === 0) return;
        const { normalized, bounds } = normalizeNetworkToOrigin(outlined);
        const newTransform = multiplyMatrices(
          node.transform,
          translateMatrix(bounds.x, bounds.y)
        );
        const newId = createNodeId();
        const insertIdx = Math.max(0, parent.childIds.indexOf(node.id));
        const vpNode: VectorPathNode = {
          ...createBaseNodeFields('VECTOR_PATH', {
            id: newId,
            name: `${node.name} Outline`,
            parentId: node.parentId,
            transform: newTransform,
            size: {
              width: Math.max(1, bounds.width),
              height: Math.max(1, bounds.height),
            },
            fills: cloneDocument(visibleStroke.paints),
            strokes: [],
          }),
          network: normalized,
          fillRule: normalized.regions[0]?.fillRule ?? 'evenodd',
        };
        const res = get().dispatchTx(
          [
            {
              op: 'create_node',
              parentId: node.parentId,
              index: insertIdx,
              node: vpNode,
            },
            { op: 'delete_node', nodeId: node.id },
          ],
          'Outline Stroke'
        );
        if (res.ok) {
          get().setSelection([newId]);
        }
      } catch (err) {
        set({ lastError: err instanceof Error ? err.message : String(err) });
      }
    },

    reverseSelectedPath: () => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      if (tab.selection.length !== 1) return;
      const node = doc.nodes[tab.selection[0]!];
      if (!node || node.type !== 'VECTOR_PATH') return;
      get().dispatchTx(
        [
          {
            op: 'update_node',
            nodeId: node.id,
            patch: { network: reverseVectorNetwork(node.network) },
          },
        ],
        'Reverse Path'
      );
    },

    createCompoundFromSelected: () => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const nodes = tab.selection
        .map((id) => doc.nodes[id])
        .filter((n): n is SceneNode => Boolean(n && n.parentId));
      if (nodes.length < 2) return null;

      const first = nodes[0]!;
      const parentId = first.parentId!;
      const parent = doc.nodes[parentId];
      if (!parent) return null;
      const parentWorld = getNodeWorldMatrix(doc, parentId);
      const invParent = invertMatrix(parentWorld) ?? identityMatrix();

      const networks: VectorNetwork[] = [];
      const participatingNodes: SceneNode[] = [];
      for (const n of nodes) {
        if (isNodeOrAncestorLocked(doc, n.id)) continue;
        const localNet = nodeToLocalVectorNetwork(n);
        if (!localNet) continue;
        const relMat = multiplyMatrices(invParent, getNodeWorldMatrix(doc, n.id));
        networks.push(transformVectorNetwork(localNet, relMat));
        participatingNodes.push(n);
      }
      if (networks.length < 2) return null;

      const compound = createCompoundPath(networks);
      const { normalized, bounds } = normalizeNetworkToOrigin(compound);
      const newId = createNodeId();
      const primaryParticipant = participatingNodes[0]!;
      const insertIdx = Math.max(0, parent.childIds.indexOf(primaryParticipant.id));
      const vpNode: VectorPathNode = {
        ...createBaseNodeFields('VECTOR_PATH', {
          id: newId,
          name: 'Compound Path',
          parentId,
          transform: [1, 0, 0, 1, bounds.x, bounds.y],
          size: {
            width: Math.max(1, bounds.width),
            height: Math.max(1, bounds.height),
          },
          fills: cloneDocument(primaryParticipant.fills),
          strokes: cloneDocument(primaryParticipant.strokes),
        }),
        network: normalized,
        fillRule: 'evenodd',
        isCompoundPath: true,
      };

      const ops: DocOp[] = [
        { op: 'create_node', parentId, index: insertIdx, node: vpNode },
        ...participatingNodes.map((n) => ({ op: 'delete_node' as const, nodeId: n.id })),
      ];
      const res = get().dispatchTx(ops, 'Create Compound Path');
      if (res.ok) {
        get().setSelection([newId]);
        return newId;
      }
      return null;
    },

    releaseCompoundSelected: () => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      if (tab.selection.length !== 1) return [];
      const node = doc.nodes[tab.selection[0]!];
      if (!node || node.type !== 'VECTOR_PATH' || !node.parentId) return [];
      const parent = doc.nodes[node.parentId];
      if (!parent) return [];

      const pieces = releaseCompoundPath(node.network);
      if (pieces.length <= 1) return [];

      const insertIdx = Math.max(0, parent.childIds.indexOf(node.id));
      const ops: DocOp[] = [];
      const createdIds: NodeId[] = [];

      pieces.forEach((piece, idx) => {
        const { normalized, bounds } = normalizeNetworkToOrigin(piece);
        const newId = createNodeId();
        createdIds.push(newId);
        const vpNode: VectorPathNode = {
          ...createBaseNodeFields('VECTOR_PATH', {
            id: newId,
            name: `${node.name} ${idx + 1}`,
            parentId: node.parentId!,
            transform: multiplyMatrices(
              node.transform,
              translateMatrix(bounds.x, bounds.y)
            ),
            size: {
              width: Math.max(1, bounds.width),
              height: Math.max(1, bounds.height),
            },
            fills: cloneDocument(node.fills),
            strokes: cloneDocument(node.strokes),
          }),
          network: normalized,
          fillRule: normalized.regions[0]?.fillRule ?? 'nonzero',
        };
        ops.push({
          op: 'create_node',
          parentId: node.parentId!,
          index: insertIdx + idx,
          node: vpNode,
        });
      });

      ops.push({ op: 'delete_node', nodeId: node.id });
      const res = get().dispatchTx(ops, 'Release Compound Path');
      if (res.ok) {
        get().setSelection(createdIds);
        return createdIds;
      }
      return [];
    },

    distributeSelectedAlongPath: (count, alignRotation = true) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      if (tab.selection.length !== 2) return [];

      const n0 = doc.nodes[tab.selection[0]!];
      const n1 = doc.nodes[tab.selection[1]!];
      if (!n0 || !n1) return [];

      const guideNode =
        n1.type === 'VECTOR_PATH' ? n1 : n0.type === 'VECTOR_PATH' ? n0 : n1;
      const sourceNode = guideNode.id === n1.id ? n0 : n1;

      const sourceNet = nodeToLocalVectorNetwork(sourceNode);
      const guideLocal = nodeToLocalVectorNetwork(guideNode);
      if (!sourceNet || !guideLocal || !guideNode.parentId) return [];

      const parentId = guideNode.parentId;
      const parentWorld = getNodeWorldMatrix(doc, parentId);
      const invParent = invertMatrix(parentWorld) ?? identityMatrix();
      const guideInParent = transformVectorNetwork(
        guideLocal,
        multiplyMatrices(invParent, getNodeWorldMatrix(doc, guideNode.id))
      );

      const distributed = distributeAlongPath(sourceNet, guideInParent, {
        count,
        alignRotation,
        spacingMode: 'EVEN',
      });
      if (distributed.length === 0) return [];

      const ops: DocOp[] = [];
      const createdIds: NodeId[] = [];
      distributed.forEach((item, idx) => {
        const { normalized, bounds } = normalizeNetworkToOrigin(item.network);
        const newId = createNodeId();
        createdIds.push(newId);
        const vpNode: VectorPathNode = {
          ...createBaseNodeFields('VECTOR_PATH', {
            id: newId,
            name: `${sourceNode.name} #${idx + 1}`,
            parentId,
            transform: [1, 0, 0, 1, bounds.x, bounds.y],
            size: {
              width: Math.max(1, bounds.width),
              height: Math.max(1, bounds.height),
            },
            fills: cloneDocument(sourceNode.fills),
            strokes: cloneDocument(sourceNode.strokes),
          }),
          network: normalized,
          fillRule: normalized.regions[0]?.fillRule ?? 'nonzero',
        };
        ops.push({ op: 'create_node', parentId, node: vpNode });
      });

      const res = get().dispatchTx(ops, 'Distribute Along Path');
      if (res.ok) {
        get().setSelection(createdIds);
        return createdIds;
      }
      return [];
    },

    createComponent: (name) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      if (tab.selection.length !== 1) return null;
      const targetId = tab.selection[0]!;
      try {
        const { ops, componentId } = createComponentOps(doc, targetId, {
          ...(name ? { name } : {}),
        });
        const res = get().dispatchTx(ops, 'Create Component');
        if (res.ok) {
          get().setSelection([componentId]);
          return componentId;
        }
      } catch (err) {
        set({ lastError: err instanceof Error ? err.message : String(err) });
      }
      return null;
    },

    createComponentSetFromSelected: (name) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const compIds = tab.selection.filter(
        (id) => doc.nodes[id]?.type === 'COMPONENT'
      );
      if (compIds.length < 2) return null;
      try {
        const { ops, componentSetId } = createComponentSetOps(doc, compIds, {
          name: name ?? 'Component Set',
          axes: { Variant: compIds.map((id) => doc.nodes[id]!.name) },
        });
        const res = get().dispatchTx(ops, 'Create Component Set');
        if (res.ok) {
          get().setSelection([componentSetId]);
          return componentSetId;
        }
      } catch (err) {
        set({ lastError: err instanceof Error ? err.message : String(err) });
      }
      return null;
    },

    instantiateComponent: (componentId, variantValues) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      try {
        const comp = doc.nodes[componentId];
        const compBounds = comp ? computeNodeWorldBounds(doc, comp.id) : null;
        const pos = compBounds
          ? { x: compBounds.x + compBounds.width + 48, y: compBounds.y }
          : { x: 80, y: 80 };
        const { ops, instanceId } = instantiateComponentOps(
          doc,
          componentId,
          tab.activePageId,
          pos,
          variantValues
        );
        const res = get().dispatchTx(ops, 'Instantiate Component');
        if (res.ok) {
          get().setSelection([instanceId]);
          return instanceId;
        }
      } catch (err) {
        set({ lastError: err instanceof Error ? err.message : String(err) });
      }
      return null;
    },

    setInstanceVariant: (instanceId, variantValues) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      try {
        const ops = setInstanceOverrideOps(doc, instanceId, null, {
          variantValues,
        });
        get().dispatchTx(ops, 'Switch Variant');
      } catch (err) {
        set({ lastError: err instanceof Error ? err.message : String(err) });
      }
    },

    detachInstance: (instanceId) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const targetId = instanceId ?? tab.selection[0];
      if (!targetId) return;
      try {
        const ops = detachInstanceOps(doc, targetId);
        const res = get().dispatchTx(ops, 'Detach Instance');
        if (res.ok) {
          get().setSelection([targetId]);
        }
      } catch (err) {
        set({ lastError: err instanceof Error ? err.message : String(err) });
      }
    },

    resetInstanceOverrides: (instanceId) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const targetId = instanceId ?? tab.selection[0];
      if (!targetId) return;
      try {
        const ops = resetInstanceOverridesOps(doc, targetId);
        get().dispatchTx(ops, 'Reset Instance Overrides');
      } catch (err) {
        set({ lastError: err instanceof Error ? err.message : String(err) });
      }
    },

    setVariableMode: (nodeId, collectionId, modeId) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      try {
        const ops = setNodeActiveModeOps(doc, nodeId, collectionId, modeId);
        get().dispatchTx(ops, 'Switch Variable Mode');
      } catch (err) {
        set({ lastError: err instanceof Error ? err.message : String(err) });
      }
    },

    upsertVariableCollection: (collection) => {
      const tab = get().getActiveTab();
      const ops = upsertCollectionOps(tab.store.getState(), collection);
      get().dispatchTx(ops, `Upsert Collection: ${collection.name}`);
    },

    upsertVariable: (variable) => {
      const tab = get().getActiveTab();
      const ops = upsertVariableOps(tab.store.getState(), variable);
      get().dispatchTx(ops, `Upsert Variable: ${variable.name}`);
    },

    importDesignTokensJson: (tokensJson) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      try {
        const ops = importDesignTokensDTCG(doc, tokensJson);
        if (ops.length === 0) return false;
        const res = get().dispatchTx(ops, 'Import W3C Design Tokens');
        return res.ok;
      } catch (err) {
        set({ lastError: err instanceof Error ? err.message : String(err) });
        return false;
      }
    },

    exportDesignTokens: () => {
      const tab = get().getActiveTab();
      return exportDesignTokensDTCG(tab.store.getState());
    },

    createProceduralLayer: (generatorType, opts) => {
      const tab = get().getActiveTab();
      const id = createNodeId();
      const width = Math.max(1, opts?.size?.width ?? 480);
      const height = Math.max(1, opts?.size?.height ?? 480);
      const pos = opts?.position ?? { x: 120, y: 120 };
      const seed = Math.round(opts?.seed ?? 1337);
      const params = {
        ...getGeneratorDefaultParams(generatorType),
        ...(opts?.params ?? {}),
      };
      const label =
        opts?.name ??
        getGeneratorLabel(
          generatorType,
          get().locale === 'zh-CN' ? 'zh-CN' : 'en-US'
        );

      const node: ProceduralNode = {
        ...createBaseNodeFields('PROCEDURAL', {
          id,
          name: label,
          parentId: tab.activePageId,
          transform: [1, 0, 0, 1, pos.x, pos.y],
          size: { width, height },
        }),
        generatorType,
        seed,
        params,
        lockSeed: opts?.lockSeed ?? false,
      };

      const res = get().dispatchTx(
        [{ op: 'create_node', parentId: tab.activePageId, node }],
        `Create Procedural (${generatorType})`
      );
      if (res.ok) {
        get().setSelection([id]);
        return id;
      }
      return null;
    },

    updateProceduralParams: (nodeId, params, seed, lockSeed, size) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const node = doc.nodes[nodeId];
      if (!node || node.type !== 'PROCEDURAL') return;
      const patch: Partial<ProceduralNode> = {
        params: cloneDocument(params),
      };
      if (seed !== undefined) patch.seed = Math.round(seed);
      if (lockSeed !== undefined) patch.lockSeed = lockSeed;
      if (size !== undefined) {
        patch.size = {
          width: Math.max(1, size.width),
          height: Math.max(1, size.height),
        };
      }
      get().dispatchTx(
        [{ op: 'update_node', nodeId, patch }],
        'Update Procedural Parameters'
      );
    },

    convertProceduralOrGraphToLayers: async (nodeId, keepInstance = false) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const node = doc.nodes[nodeId];
      if (!node) return null;

      let ops: DocOp[] = [];
      if (node.type === 'PROCEDURAL') {
        ops = convertProceduralToEditableLayersOps(doc, nodeId, {
          keepGeneratorInstance: keepInstance,
          cache: tab.cache,
        });
      } else if (node.type === 'NODE_GRAPH') {
        ops = await convertNodeGraphToEditableLayersOps(doc, nodeId, {
          keepGraphInstance: keepInstance,
          cache: tab.cache,
          doc,
        });
      } else {
        return null;
      }

      if (ops.length === 0) return null;
      const res = get().dispatchTx(ops, 'Convert Generator to Editable Layers');
      if (res.ok) {
        const firstCreate = ops.find((o) => o.op === 'create_node');
        const groupId =
          firstCreate && firstCreate.op === 'create_node'
            ? firstCreate.node.id
            : res.createdNodeIds[0] ?? null;
        if (groupId) {
          get().setSelection([groupId]);
        }
        return groupId;
      }
      return null;
    },

    createNodeGraphLayer: (templateNameOrGraph, opts) => {
      const tab = get().getActiveTab();
      const defaultTpl = NODE_GRAPH_TEMPLATES[0]!;
      let graph: VisualNodeGraph;
      let width = opts?.size?.width ?? defaultTpl.width;
      let height = opts?.size?.height ?? defaultTpl.height;
      let seed = opts?.seed ?? defaultTpl.seed;
      let exposedParams = opts?.exposedParams ?? { ...defaultTpl.exposedParams };
      let name = opts?.name ?? defaultTpl.name;

      if (typeof templateNameOrGraph === 'string') {
        const tpl =
          getNodeGraphTemplate(templateNameOrGraph) ??
          NODE_GRAPH_TEMPLATES.find(
            (t) =>
              t.name.toLowerCase() === templateNameOrGraph.toLowerCase() ||
              t.labels['zh-CN'] === templateNameOrGraph
          ) ??
          defaultTpl;
        graph = cloneDocument(tpl.graph);
        width = opts?.size?.width ?? tpl.width;
        height = opts?.size?.height ?? tpl.height;
        seed = opts?.seed ?? tpl.seed;
        exposedParams = opts?.exposedParams ?? cloneDocument(tpl.exposedParams);
        name =
          opts?.name ??
          (get().locale === 'zh-CN' ? tpl.labels['zh-CN'] : tpl.labels['en-US']);
      } else if (templateNameOrGraph && typeof templateNameOrGraph === 'object') {
        graph = cloneDocument(templateNameOrGraph);
        if (!opts?.exposedParams) {
          const collected: Record<string, unknown> = {};
          for (const gNode of graph.nodes) {
            if (gNode.exposed) {
              const key =
                typeof gNode.inputs?.name === 'string' && gNode.inputs.name
                  ? gNode.inputs.name
                  : gNode.id;
              collected[key] =
                gNode.op === 'Color'
                  ? gNode.inputs.color
                  : gNode.inputs.value ?? 0;
            }
          }
          exposedParams = collected;
        }
        name = opts?.name ?? 'Node Graph';
      } else {
        graph = cloneDocument(defaultTpl.graph);
        name =
          opts?.name ??
          (get().locale === 'zh-CN'
            ? defaultTpl.labels['zh-CN']
            : defaultTpl.labels['en-US']);
      }

      const id = createNodeId();
      const pos = opts?.position ?? { x: 120, y: 120 };
      const node: NodeGraphNode = {
        ...createBaseNodeFields('NODE_GRAPH', {
          id,
          name,
          parentId: tab.activePageId,
          transform: [1, 0, 0, 1, pos.x, pos.y],
          size: { width: Math.max(1, width), height: Math.max(1, height) },
        }),
        graph,
        exposedParams,
        seed: Math.round(seed),
      };

      const res = get().dispatchTx(
        [{ op: 'create_node', parentId: tab.activePageId, node }],
        `Create Node Graph (${name})`
      );
      if (res.ok) {
        get().setSelection([id]);
        return id;
      }
      return null;
    },

    updateNodeGraph: (nodeId, graph, exposedParams, seed, size) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const node = doc.nodes[nodeId];
      if (!node || node.type !== 'NODE_GRAPH') return;
      const patch: Partial<NodeGraphNode> = {
        graph: cloneDocument(graph),
      };
      if (exposedParams !== undefined) {
        patch.exposedParams = cloneDocument(exposedParams);
      }
      if (seed !== undefined) {
        patch.seed = Math.round(seed);
      }
      if (size !== undefined) {
        patch.size = {
          width: Math.max(1, size.width),
          height: Math.max(1, size.height),
        };
      }
      get().dispatchTx(
        [{ op: 'update_node', nodeId, patch }],
        'Update Node Graph'
      );
    },

    insertExplorationVariation: (variation, opts) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const pos = opts?.position ?? { x: 120, y: 120 };

      if (opts?.asEditableLayers) {
        const groupId = createNodeId();
        const width = Math.max(
          1,
          variation.target.width ?? variation.summary.bounds.width ?? 480
        );
        const height = Math.max(
          1,
          variation.target.height ?? variation.summary.bounds.height ?? 480
        );
        const groupNode: GroupNode = {
          ...createBaseNodeFields('GROUP', {
            id: groupId,
            name: `Variation ${variation.index + 1} (Editable)`,
            parentId: tab.activePageId,
            transform: [1, 0, 0, 1, pos.x, pos.y],
            size: { width, height },
          }),
        };
        const ops: DocOp[] = [
          { op: 'create_node', parentId: tab.activePageId, node: groupNode },
        ];
        for (const child of variation.nodes) {
          const cloned = cloneDocument(child);
          cloned.id = createNodeId();
          cloned.parentId = groupId;
          cloned.childIds = [];
          ops.push({ op: 'create_node', parentId: groupId, node: cloned });
        }
        const res = get().dispatchTx(ops, 'Insert Exploration Variation (Layers)');
        if (res.ok) {
          get().setSelection([groupId]);
          return groupId;
        }
        return null;
      }

      const ops = createVariationInsertionOps(doc, tab.activePageId, variation, pos);
      if (ops.length === 0) return null;
      const res = get().dispatchTx(ops, 'Insert Exploration Variation');
      if (res.ok) {
        const createdId =
          ops[0]!.op === 'create_node' ? ops[0]!.node.id : res.createdNodeIds[0] ?? null;
        if (createdId) get().setSelection([createdId]);
        return createdId;
      }
      return null;
    },

    setExperimentalTypography: (nodeId, spec) => {
      const tab = get().getActiveTab();
      const node = tab.store.getState().nodes[nodeId];
      if (!node || node.type !== 'TEXT') return;
      get().dispatchTx(
        [
          {
            op: 'update_node',
            nodeId,
            patch: {
              experimental: spec ? cloneDocument(spec) : undefined,
            },
          },
        ],
        spec ? `Set Experimental Typography (${spec.mode})` : 'Clear Experimental Typography'
      );
    },

    setImageAdjustments: (nodeId, adj) => {
      const tab = get().getActiveTab();
      const node = tab.store.getState().nodes[nodeId];
      if (!node || node.type !== 'IMAGE') return;
      get().dispatchTx(
        [
          {
            op: 'update_node',
            nodeId,
            patch: { adjustments: cloneDocument(adj) },
          },
        ],
        'Update Image Adjustments'
      );
    },

    setPrintTextures: (nodeId, layers) => {
      const tab = get().getActiveTab();
      const node = tab.store.getState().nodes[nodeId];
      if (!node) return;
      const cloned = cloneDocument(layers);
      if (node.type === 'IMAGE') {
        get().dispatchTx(
          [{ op: 'update_node', nodeId, patch: { printTextures: cloned } }],
          'Update Print Textures'
        );
        return;
      }
      const nextPluginData: Record<string, Record<string, unknown>> = {
        ...(node.pluginData ?? {}),
        __printTextures: { layers: cloned },
      };
      get().dispatchTx(
        [{ op: 'update_node', nodeId, patch: { pluginData: nextPluginData } }],
        'Update Layer Print Textures'
      );
    },

    setCamera: (cam) => {
      const tab = get().getActiveTab();
      tab.camera = {
        panX: Number.isFinite(cam.panX) ? cam.panX : tab.camera.panX,
        panY: Number.isFinite(cam.panY) ? cam.panY : tab.camera.panY,
        zoom: clampZoom(cam.zoom),
      };
      set((s) => ({ docRevision: s.docRevision + 1 }));
    },

    setViewportSize: (width, height) => {
      const w = Math.max(1, Math.round(width));
      const h = Math.max(1, Math.round(height));
      const cur = get().viewportSize;
      if (cur.width === w && cur.height === h) return;
      set({ viewportSize: { width: w, height: h } });
    },

    zoomByFactor: (factor, screenPt) => {
      const tab = get().getActiveTab();
      const { width, height } = get().viewportSize;
      const anchor = screenPt ?? { x: width * 0.5, y: height * 0.5 };
      tab.camera = zoomAtPoint(tab.camera, anchor, factor);
      set((s) => ({ docRevision: s.docRevision + 1 }));
    },

    zoomToFit: () => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const { width, height } = get().viewportSize;
      const bounds = collectPageNodeBounds(doc, tab.activePageId);
      if (!bounds) {
        tab.camera = { panX: 120, panY: 80, zoom: 1 };
      } else {
        tab.camera = fitRectInViewport(bounds, width, height, 48);
      }
      set((s) => ({ docRevision: s.docRevision + 1 }));
    },

    zoomToSelection: () => {
      const tab = get().getActiveTab();
      if (tab.selection.length === 0) {
        get().zoomToFit();
        return;
      }
      const doc = tab.store.getState();
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const id of tab.selection) {
        if (!doc.nodes[id]) continue;
        const b = computeNodeWorldBounds(doc, id);
        minX = Math.min(minX, b.x);
        minY = Math.min(minY, b.y);
        maxX = Math.max(maxX, b.x + b.width);
        maxY = Math.max(maxY, b.y + b.height);
      }
      if (!Number.isFinite(minX)) {
        get().zoomToFit();
        return;
      }
      const { width, height } = get().viewportSize;
      tab.camera = fitRectInViewport(
        {
          x: minX,
          y: minY,
          width: Math.max(1, maxX - minX),
          height: Math.max(1, maxY - minY),
        },
        width,
        height,
        64
      );
      set((s) => ({ docRevision: s.docRevision + 1 }));
    },

    zoomToNode: (nodeId, padding = 64) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const node = doc.nodes[nodeId];
      if (!node || node.type === 'DOCUMENT') return;
      if (node.type === 'PAGE') {
        if (node.id !== tab.activePageId) {
          get().setActivePage(node.id);
        }
        get().zoomToFit();
        return;
      }

      // Switch page if node belongs to another page
      let ownerPageId: NodeId | null = null;
      const visited = new Set<NodeId>();
      let curr: NodeId | null = node.parentId;
      while (curr !== null) {
        if (visited.has(curr)) break;
        visited.add(curr);
        const p: SceneNode | undefined = doc.nodes[curr];
        if (!p) break;
        if (p.type === 'PAGE') {
          ownerPageId = p.id;
          break;
        }
        curr = p.parentId;
      }
      if (ownerPageId && ownerPageId !== tab.activePageId) {
        get().setActivePage(ownerPageId);
      }

      const activeDoc = get().getActiveTab().store.getState();
      const b = computeNodeWorldBounds(activeDoc, nodeId);
      const { width, height } = get().viewportSize;
      get().getActiveTab().camera = fitRectInViewport(
        {
          x: b.x,
          y: b.y,
          width: Math.max(1, b.width),
          height: Math.max(1, b.height),
        },
        width,
        height,
        padding
      );
      set((s) => ({ docRevision: s.docRevision + 1 }));
    },

    zoomTo100: () => {
      const tab = get().getActiveTab();
      const { width, height } = get().viewportSize;
      tab.camera = zoomAtPoint(
        tab.camera,
        { x: width * 0.5, y: height * 0.5 },
        1 / tab.camera.zoom
      );
      set((s) => ({ docRevision: s.docRevision + 1 }));
    },

    setTool: (tool) => set({ activeTool: tool }),

    setTheme: (theme) => {
      applyThemeToDom(theme);
      set({ theme });
    },

    toggleTheme: () => {
      const next: ThemeMode = get().theme === 'dark' ? 'light' : 'dark';
      applyThemeToDom(next);
      set({ theme: next });
    },

    setLocale: (locale) => {
      void i18n.changeLanguage(locale);
      set({ locale });
    },

    toggleGrid: () => set((s) => ({ showGrid: !s.showGrid })),
    toggleLayoutGrids: () => set((s) => ({ showLayoutGrids: !s.showLayoutGrids })),
    toggleRulers: () => set((s) => ({ showRulers: !s.showRulers })),
    toggleGuides: () => set((s) => ({ showGuides: !s.showGuides })),
    toggleSnapObjects: () => set((s) => ({ snapObjects: !s.snapObjects })),
    toggleSnapPixel: () => set((s) => ({ snapPixel: !s.snapPixel })),
    setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
    setShortcutsModalOpen: (open) => set({ shortcutsModalOpen: open }),
    setShowProceduralPanel: (open) => set({ showProceduralPanel: open }),
    setShowNodeGraphDock: (open) => set({ showNodeGraphDock: open }),
    setShowExplorationModal: (open) => set({ showExplorationModal: open }),
    setShowMcpManagerModal: (open) => set({ showMcpManagerModal: open }),
    setShowPluginManagerModal: (open) => set({ showPluginManagerModal: open }),
    setShowAiReviewDrawer: (open) => set({ showAiReviewDrawer: open }),
    setShowAiSidebar: (open) => set({ showAiSidebar: open }),
    setAiSidebarTab: (aiSidebarTab) => set({ aiSidebarTab }),
    setQuickAiBarOpen: (open) => set({ quickAiBarOpen: open }),
    setPendingAnnotationTarget: (pendingAnnotationTarget) =>
      set({ pendingAnnotationTarget }),
    setAiRunDraft: (aiRunDraft) => set({ aiRunDraft }),
    setStyleRefArtboardId: (styleRefArtboardId) => set({ styleRefArtboardId }),
    showToast: (toastMessage) => set({ toastMessage }),
    dismissMissingFontsNotice: () => set({ missingFontsNotice: [] }),
    setShowStitchModal: (open) => set({ showStitchModal: open }),
    createStitchedArtboardFromWizard: (items, config) => {
      if (items.length === 0) return null;
      try {
        const activeTab = get().getActiveTab();
        const res = buildStitchedArtboardWizardOps(
          get().tabs,
          activeTab.id,
          items,
          config
        );
        for (const [assetId, bytes] of Object.entries(res.copiedAssets)) {
          activeTab.assets[assetId] = bytes;
          if (get().daemonStatus === 'connected') {
            sendWsPayload({
              type: 'sync_asset',
              docId: activeTab.store.getState().id,
              assetId,
              dataBase64: bytesToBase64(bytes),
            });
          }
        }
        const txRes = get().dispatchTx(
          res.ops,
          `Stitch Artboard: ${config.name || 'Showcase'}`
        );
        if (txRes.ok) {
          get().setSelection([res.artboardId]);
          get().zoomToNode(res.artboardId, 48);
          return res.artboardId;
        }
      } catch (err) {
        set({ lastError: err instanceof Error ? err.message : String(err) });
      }
      return null;
    },
    createArtboardRefFromNode: (sourceNodeId) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const targetId = sourceNodeId ?? tab.selection[0];
      if (!targetId) return null;
      const source = doc.nodes[targetId];
      if (!source || source.type === 'DOCUMENT' || source.type === 'PAGE') {
        return null;
      }

      const page = doc.nodes[tab.activePageId];
      if (!page || page.type !== 'PAGE') return null;

      let placeX = 0;
      let placeY = 0;
      const srcBounds = computeNodeWorldBounds(doc, source.id);
      let isOnActivePage = false;
      let curr: NodeId | null = source.parentId;
      while (curr !== null) {
        if (curr === tab.activePageId) {
          isOnActivePage = true;
          break;
        }
        curr = doc.nodes[curr]?.parentId ?? null;
      }

      if (isOnActivePage && Number.isFinite(srcBounds.x)) {
        placeX = Math.round(srcBounds.x + srcBounds.width + 64);
        placeY = Math.round(srcBounds.y);
      } else {
        for (const cid of page.childIds) {
          const b = computeNodeWorldBounds(doc, cid);
          placeX = Math.max(placeX, Math.round(b.x + b.width + 64));
        }
      }

      const refId = createNodeId();
      const refNode: ArtboardRefNode = {
        ...createBaseNodeFields('ARTBOARD_REF', {
          id: refId,
          name:
            get().locale === 'zh-CN'
              ? `${source.name} 引用`
              : `${source.name} Ref`,
          parentId: tab.activePageId,
          transform: [1, 0, 0, 1, placeX, placeY],
          size: {
            width: Math.max(1, Math.round(source.size.width || srcBounds.width || 300)),
            height: Math.max(1, Math.round(source.size.height || srcBounds.height || 300)),
          },
        }),
        sourceNodeId: source.id,
        scaleMode: 'CONTAIN',
        clipContent: true,
      };

      const res = get().dispatchTx(
        [{ op: 'create_node', parentId: tab.activePageId, node: refNode }],
        `Create Artboard Ref: ${source.name}`
      );
      if (res.ok) {
        get().setSelection([refId]);
        return refId;
      }
      return null;
    },
    jumpToSourceArtboard: (refNodeId) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const refNode = doc.nodes[refNodeId];
      if (!refNode || refNode.type !== 'ARTBOARD_REF') return false;
      const source = doc.nodes[refNode.sourceNodeId];
      if (!source || source.type === 'DOCUMENT' || source.type === 'PAGE') {
        return false;
      }
      get().zoomToNode(source.id, 64);
      get().setSelection([source.id]);
      return true;
    },
    detachArtboardRefToCopy: (refNodeId) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const refNode = doc.nodes[refNodeId];
      if (!refNode || refNode.type !== 'ARTBOARD_REF' || !refNode.parentId) {
        return null;
      }
      const source = doc.nodes[refNode.sourceNodeId];
      if (!source || source.type === 'DOCUMENT' || source.type === 'PAGE') {
        return null;
      }
      const parent = doc.nodes[refNode.parentId];
      if (!parent) return null;

      const insertIdx = Math.max(0, parent.childIds.indexOf(refNode.id));
      const refW = Math.max(1, refNode.size.width);
      const refH = Math.max(1, refNode.size.height);
      const srcW = Math.max(1, source.size.width);
      const srcH = Math.max(1, source.size.height);

      let sx = 1;
      let sy = 1;
      let ox = 0;
      let oy = 0;
      if (refNode.scaleMode === 'CONTAIN') {
        const s = Math.min(refW / srcW, refH / srcH);
        sx = s;
        sy = s;
        ox = (refW - srcW * s) * 0.5;
        oy = (refH - srcH * s) * 0.5;
      } else if (refNode.scaleMode === 'COVER') {
        const s = Math.max(refW / srcW, refH / srcH);
        sx = s;
        sy = s;
        ox = (refW - srcW * s) * 0.5;
        oy = (refH - srcH * s) * 0.5;
      } else {
        sx = refW / srcW;
        sy = refH / srcH;
      }

      const ops: DocOp[] = [];
      const idMap = new Map<NodeId, NodeId>();
      const collectIds = (rootId: NodeId) => {
        const stack: NodeId[] = [rootId];
        while (stack.length > 0) {
          const id = stack.pop()!;
          if (idMap.has(id)) continue;
          const n = doc.nodes[id];
          if (!n) continue;
          idMap.set(id, createNodeId());
          for (const cid of n.childIds) stack.push(cid);
        }
      };
      collectIds(source.id);

      const cloneSubtree = (
        origId: NodeId,
        newParentId: NodeId,
        options?: {
          transformOverride?: Matrix2D;
          index?: number;
          isDetachedRootFrame?: boolean;
          nameOverride?: string;
        }
      ): NodeId => {
        const orig = doc.nodes[origId]!;
        const newId = idMap.get(origId) ?? createNodeId();
        const cloned = cloneDocument(orig);
        cloned.id = newId;
        cloned.parentId = newParentId;
        cloned.childIds = [];
        if (options?.transformOverride) {
          cloned.transform = options.transformOverride;
        }
        if (options?.nameOverride) {
          cloned.name = options.nameOverride;
        }
        if (cloned.type === 'FRAME' && !options?.isDetachedRootFrame) {
          cloned.isArtboard = false;
        }
        if (cloned.type === 'TEXT' && cloned.pathBind?.pathNodeId) {
          const mapped = idMap.get(cloned.pathBind.pathNodeId);
          if (mapped) cloned.pathBind.pathNodeId = mapped;
        }
        if (cloned.type === 'INSTANCE' && cloned.componentId) {
          const mapped = idMap.get(cloned.componentId);
          if (mapped) cloned.componentId = mapped;
        }
        ops.push({
          op: 'create_node',
          parentId: newParentId,
          ...(options?.index !== undefined ? { index: options.index } : {}),
          node: cloned,
        });
        for (const cid of orig.childIds) {
          cloneSubtree(cid, newId);
        }
        return newId;
      };

      const isDirect1to1Frame =
        source.type === 'FRAME' &&
        refNode.fills.length === 0 &&
        refNode.strokes.length === 0 &&
        Math.abs(sx - 1) < 1e-4 &&
        Math.abs(sy - 1) < 1e-4 &&
        Math.abs(ox) < 1e-4 &&
        Math.abs(oy) < 1e-4 &&
        Math.abs(refW - srcW) < 1 &&
        Math.abs(refH - srcH) < 1;

      const copySuffix = get().locale === 'zh-CN' ? '副本' : 'Copy';
      let createdRootId: NodeId;
      if (isDirect1to1Frame) {
        createdRootId = cloneSubtree(source.id, refNode.parentId, {
          transformOverride: [...refNode.transform] as Matrix2D,
          index: insertIdx,
          isDetachedRootFrame: refNode.parentId === tab.activePageId && source.isArtboard,
          nameOverride: `${source.name} (${copySuffix})`,
        });
      } else {
        createdRootId = createNodeId();
        const wrapperFrame: FrameNode = {
          ...createBaseNodeFields('FRAME', {
            id: createdRootId,
            name: `${source.name} (${copySuffix})`,
            parentId: refNode.parentId,
            transform: [...refNode.transform] as Matrix2D,
            size: { width: refW, height: refH },
            opacity: refNode.opacity,
            blendMode: refNode.blendMode,
            fills: cloneDocument(refNode.fills),
            strokes: cloneDocument(refNode.strokes),
            effects: cloneDocument(refNode.effects),
          }),
          clipContent: refNode.clipContent,
          layoutGrids: [],
          isArtboard:
            refNode.parentId === tab.activePageId &&
            source.type === 'FRAME' &&
            source.isArtboard,
        };
        ops.push({
          op: 'create_node',
          parentId: refNode.parentId,
          index: insertIdx,
          node: wrapperFrame,
        });
        cloneSubtree(source.id, createdRootId, {
          transformOverride: [sx, 0, 0, sy, ox, oy],
          isDetachedRootFrame: false,
        });
      }

      ops.push({ op: 'delete_node', nodeId: refNode.id });
      const res = get().dispatchTx(ops, `Detach Artboard Ref: ${refNode.name}`);
      if (res.ok) {
        get().setSelection([createdRootId]);
        return createdRootId;
      }
      return null;
    },
    copySelectionAsPng: async (scale = 2) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      if (tab.selection.length === 0) return false;
      try {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const id of tab.selection) {
          if (!doc.nodes[id]) continue;
          const b = computeNodeWorldBounds(doc, id);
          minX = Math.min(minX, b.x);
          minY = Math.min(minY, b.y);
          maxX = Math.max(maxX, b.x + b.width);
          maxY = Math.max(maxY, b.y + b.height);
        }
        if (!Number.isFinite(minX)) return false;
        const targetRect: Rect = {
          x: minX,
          y: minY,
          width: Math.max(1, maxX - minX),
          height: Math.max(1, maxY - minY),
        };
        const capped = computeCappedRasterDimensions(
          targetRect.width,
          targetRect.height,
          scale,
          MAX_CAPTURE_DIMENSION,
          MAX_CAPTURE_PIXEL_BUDGET
        );
        await preloadTabImages(tab);
        const { dataUrl } = renderOffscreenCanvasPngOrDataUrl(
          doc,
          tab.activePageId,
          targetRect,
          targetRect.width,
          targetRect.height,
          capped.effectiveScale,
          'png',
          1,
          tab.cache,
          tab.spatialIndex,
          {
            transparentBackground: true,
            imageLoader: get().getImageLoaderForTab(tab),
            isExport: true,
            pixelWidth: capped.pixelWidth,
            pixelHeight: capped.pixelHeight,
          }
        );
        const bytes = dataUrlToUint8Array(dataUrl);
        const ok = await get().platformBridge.copyImageToClipboard(bytes);
        if (ok) {
          set({ toastMessage: i18n.t('contextMenu.copiedPng') });
        }
        return ok;
      } catch (err) {
        set({ lastError: err instanceof Error ? err.message : String(err) });
        return false;
      }
    },
    copySelectionAsSvg: async () => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      if (tab.selection.length === 0) return false;
      try {
        const svg = await exportNodesToSvgAsync(doc, tab.selection, {
          includeBackground: false,
          pageId: tab.activePageId,
          ...(Object.keys(tab.assets).length > 0 ? { assets: tab.assets } : {}),
        });
        const ok = await get().platformBridge.copyTextToClipboard(svg);
        if (ok) {
          set({ toastMessage: i18n.t('contextMenu.copiedSvg') });
        }
        return ok;
      } catch (err) {
        set({ lastError: err instanceof Error ? err.message : String(err) });
        return false;
      }
    },
    collectAssetsPackage: async () => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      try {
        const packaged = packageProjectAssets(doc, tab.assets, {
          embedExternal: true,
          pruneUnused: false,
        });
        const fontInventory = collectFontInventory(packaged.document);
        const bytes = saveGfxProjToBytes(packaged.document, {
          history: [...tab.store.getHistory()],
          snapshots: [...tab.snapshots],
          assets: packaged.assets,
        });
        const base = resolveDefaultExportBaseName(
          doc,
          tab.activePageId,
          tab.selection,
          false,
          tab.title || 'vector-project'
        );
        const ok = await get().platformBridge.saveProjectFile(
          `${base}-assets-bundle.gfxproj`,
          bytes
        );
        if (ok) {
          set({
            toastMessage: i18n.t('menu.collectAssetsDone', {
              assets: packaged.packagedAssetIds.length,
              fonts: fontInventory.length,
            }),
          });
        }
        return ok;
      } catch (err) {
        set({ lastError: err instanceof Error ? err.message : String(err) });
        return false;
      }
    },
    addAiAnnotation: (nodeId, prompt, author = 'human', anchorOffset) => {
      const trimmed = prompt.trim();
      if (!trimmed) return null;
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const node = doc.nodes[nodeId];
      if (!node || node.type === 'DOCUMENT' || node.type === 'PAGE') {
        return null;
      }
      let pageId = tab.activePageId;
      let curr: SceneNode | undefined = node;
      while (curr && curr.type !== 'PAGE') {
        curr = curr.parentId ? doc.nodes[curr.parentId] : undefined;
      }
      if (curr && curr.type === 'PAGE') {
        pageId = curr.id;
      }
      const now = new Date().toISOString();
      const item: AiAnnotationItem = {
        id: createNodeId(),
        nodeId,
        pageId,
        prompt: trimmed,
        status: 'open',
        author,
        ...(anchorOffset ? { anchorOffset } : {}),
        createdAt: now,
        updatedAt: now,
      };
      const prevList = Array.isArray(doc.metadata.aiAnnotations)
        ? doc.metadata.aiAnnotations
        : [];
      const res = get().dispatchTx(
        [
          {
            op: 'set_metadata',
            patch: { aiAnnotations: [...prevList, item] },
          },
        ],
        `Add AI Annotation: ${node.name}`
      );
      return res.ok ? item : null;
    },
    resolveAiAnnotation: (
      annotationId,
      resolutionNote,
      resolvedBy = 'human',
      txId
    ) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const prevList = Array.isArray(doc.metadata.aiAnnotations)
        ? doc.metadata.aiAnnotations
        : [];
      const target = prevList.find((a) => a.id === annotationId);
      if (!target) return false;
      const now = new Date().toISOString();
      const nextList = prevList.map((a) =>
        a.id === annotationId
          ? {
              ...a,
              status: 'resolved' as const,
              updatedAt: now,
              resolvedAt: now,
              resolvedBy,
              ...(resolutionNote ? { resolutionNote } : {}),
              ...(txId ? { txId } : {}),
            }
          : a
      );
      const res = get().dispatchTx(
        [{ op: 'set_metadata', patch: { aiAnnotations: nextList } }],
        'Resolve AI Annotation'
      );
      return res.ok;
    },
    reopenAiAnnotation: (annotationId) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const prevList = Array.isArray(doc.metadata.aiAnnotations)
        ? doc.metadata.aiAnnotations
        : [];
      const target = prevList.find((a) => a.id === annotationId);
      if (!target) return false;
      const now = new Date().toISOString();
      const nextList = prevList.map((a) => {
        if (a.id !== annotationId) return a;
        const { resolvedAt: _ra, resolvedBy: _rb, resolutionNote: _rn, txId: _tx, ...rest } = a;
        return {
          ...rest,
          status: 'open' as const,
          updatedAt: now,
        };
      });
      const res = get().dispatchTx(
        [{ op: 'set_metadata', patch: { aiAnnotations: nextList } }],
        'Reopen AI Annotation'
      );
      return res.ok;
    },
    deleteAiAnnotation: (annotationId) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const prevList = Array.isArray(doc.metadata.aiAnnotations)
        ? doc.metadata.aiAnnotations
        : [];
      const nextList = prevList.filter((a) => a.id !== annotationId);
      if (nextList.length === prevList.length) return false;
      const res = get().dispatchTx(
        [{ op: 'set_metadata', patch: { aiAnnotations: nextList } }],
        'Delete AI Annotation'
      );
      return res.ok;
    },
    copySelectionContext: async () => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const payload = buildSelectionContextPayload(
        doc,
        tab.activePageId,
        tab.selection
      );
      const serialized = JSON.stringify(payload, null, 2);
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(serialized);
        } catch {
          // Ignore clipboard permissions errors in headless environments
        }
      }
      set({ toastMessage: i18n.t('aiAnnotations.copiedContext') });
      return serialized;
    },
    rollbackTransactions: (txIds) => {
      const uniqueIds = Array.from(new Set(txIds.filter(Boolean)));
      if (uniqueIds.length === 0) return false;
      let anySuccess = false;
      for (let i = uniqueIds.length - 1; i >= 0; i -= 1) {
        const res = get().undoTransactionById(uniqueIds[i]!, true);
        if (res.ok) anySuccess = true;
      }
      return anySuccess;
    },
    captureSelectionPreview: async (nodeIdsArg) => {
      const tab = get().getActiveTab();
      const doc = tab.store.getState();
      const ids = (nodeIdsArg ?? tab.selection).filter((id) => Boolean(doc.nodes[id]));
      if (ids.length === 0) return null;
      try {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const id of ids) {
          const b = computeNodeWorldBounds(doc, id);
          minX = Math.min(minX, b.x);
          minY = Math.min(minY, b.y);
          maxX = Math.max(maxX, b.x + b.width);
          maxY = Math.max(maxY, b.y + b.height);
        }
        if (!Number.isFinite(minX)) return null;
        const pad = 16;
        const targetRect: Rect = {
          x: minX - pad,
          y: minY - pad,
          width: Math.max(1, maxX - minX + pad * 2),
          height: Math.max(1, maxY - minY + pad * 2),
        };
        const maxDim = 768;
        const scale =
          Math.max(targetRect.width, targetRect.height) > maxDim
            ? maxDim / Math.max(targetRect.width, targetRect.height)
            : 1;
        await preloadTabImages(tab);
        const { dataUrl } = renderOffscreenCanvasPngOrDataUrl(
          doc,
          tab.activePageId,
          targetRect,
          Math.max(1, Math.round(targetRect.width)),
          Math.max(1, Math.round(targetRect.height)),
          scale,
          'webp',
          0.86,
          tab.cache,
          tab.spatialIndex,
          { imageLoader: get().getImageLoaderForTab(tab) }
        );
        const parts = dataUrl.split(',');
        const header = parts[0] ?? '';
        const base64 = parts[1] ?? '';
        if (!base64) return null;
        const mimeType = header.includes('image/webp')
          ? ('image/webp' as const)
          : ('image/png' as const);
        return { base64, mimeType };
      } catch {
        return null;
      }
    },
    setShowTemplateGalleryModal: (open) => set({ showTemplateGalleryModal: open }),
    setShowSnapshotsModal: (open) => set({ showSnapshotsModal: open }),
    setShowExportModal: (open) => set({ showExportModal: open }),
    setSoftProofConfig: (patch) =>
      set((s) => ({
        softProofConfig: {
          ...s.softProofConfig,
          ...patch,
          totalInkLimit: Math.max(
            1,
            Math.min(4, patch.totalInkLimit ?? s.softProofConfig.totalInkLimit)
          ),
        },
      })),
    toggleSoftProof: () =>
      set((s) => ({
        softProofConfig: {
          ...s.softProofConfig,
          enabled: !s.softProofConfig.enabled,
        },
      })),
    setCursorWorld: (pt) => set({ cursorWorld: pt }),
    clearError: () => set({ lastError: null }),

    loadSystemFonts: async () => {
      try {
        const fonts = await get().platformBridge.listSystemFonts();
        const nextFonts = fonts.length > 0 ? fonts : get().systemFonts;
        const activeDoc = get().getActiveTab().store.getState();
        const missing = computeMissingFontsNotice(activeDoc, nextFonts, true);
        set({
          systemFonts: nextFonts,
          systemFontsLoaded: true,
          missingFontsNotice: missing,
        });
      } catch {
        const activeDoc = get().getActiveTab().store.getState();
        const missing = computeMissingFontsNotice(
          activeDoc,
          get().systemFonts,
          true
        );
        set({ systemFontsLoaded: true, missingFontsNotice: missing });
      }
    },

    registerCanvasCapture: (handler) => {
      canvasCaptureHandler = handler;
    },

    captureScreenshotOffscreen: async (req) => {
      const state = get();
      const tab =
        (req.docId
          ? state.tabs.find((t) => t.store.getState().id === req.docId)
          : undefined) ?? state.getActiveTab();
      const doc = tab.store.getState();
      const format = req.format ?? 'png';
      const scale = Math.max(0.25, Math.min(4, req.scale ?? 1));
      const rawQuality = req.quality ?? 0.92;
      const quality =
        rawQuality > 1
          ? Math.max(0.05, Math.min(1, rawQuality / 100))
          : Math.max(0.05, Math.min(1, rawQuality));
      const pageId = req.pageId ?? tab.activePageId;

      try {
        if (
          req.target === 'VIEWPORT' &&
          canvasCaptureHandler &&
          tab.id === state.activeTabId
        ) {
          return await canvasCaptureHandler(req);
        }

        let targetRect: Rect | null = null;
        if ((req.target === 'NODE' || req.target === 'ARTBOARD') && req.nodeId) {
          if (doc.nodes[req.nodeId]) {
            targetRect = computeNodeWorldBounds(doc, req.nodeId);
          }
        }
        if (!targetRect) {
          targetRect = collectPageNodeBounds(doc, pageId) ?? {
            x: 0,
            y: 0,
            width: req.width ?? 800,
            height: req.height ?? 600,
          };
        }

        await preloadTabImages(tab);
        const logicalW = Math.max(1, Math.round(req.width ?? targetRect.width));
        const logicalH = Math.max(1, Math.round(req.height ?? targetRect.height));
        const capped = computeCappedRasterDimensions(
          logicalW,
          logicalH,
          scale,
          MAX_CAPTURE_DIMENSION,
          MAX_CAPTURE_PIXEL_BUDGET
        );
        const { pixelWidth, pixelHeight, dataUrl } =
          renderOffscreenCanvasPngOrDataUrl(
            doc,
            pageId,
            targetRect,
            logicalW,
            logicalH,
            capped.effectiveScale,
            format,
            quality,
            tab.cache,
            tab.spatialIndex,
            {
              ...(req.background !== undefined ? { background: req.background } : {}),
              imageLoader: get().getImageLoaderForTab(tab),
              isExport: true,
              pixelWidth: capped.pixelWidth,
              pixelHeight: capped.pixelHeight,
            }
          );
        const dataBase64 = dataUrl.split(',')[1] ?? '';
        const mimeType: 'image/png' | 'image/jpeg' | 'image/webp' =
          format === 'jpeg'
            ? 'image/jpeg'
            : format === 'webp'
              ? 'image/webp'
              : 'image/png';
        return {
          ok: true,
          format,
          mimeType,
          width: pixelWidth,
          height: pixelHeight,
          bounds: targetRect,
          dataBase64,
        };
      } catch (err) {
        return {
          ok: false,
          format,
          width: 0,
          height: 0,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    connectDaemon: async (explicitInfo) => {
      if (typeof WebSocket === 'undefined') {
        return;
      }

      const info =
        explicitInfo ?? (await get().platformBridge.getDaemonConnection());
      if (!info) {
        set({ daemonStatus: 'disconnected', daemonInfo: null });
        return;
      }

      if (activeWs) {
        try {
          activeWs.close();
        } catch {
          // ignore
        }
        activeWs = null;
      }

      set({ daemonStatus: 'connecting', daemonInfo: info });

      let wsUrl = info.wsUrl;
      if (info.token && !wsUrl.includes('token=')) {
        const sep = wsUrl.includes('?') ? '&' : '?';
        wsUrl = `${wsUrl}${sep}token=${encodeURIComponent(info.token)}`;
      }

      const ws = new WebSocket(wsUrl);
      activeWs = ws;

      ws.addEventListener('open', () => {
        if (activeWs !== ws) return;
        set({ daemonStatus: 'connected' });
        sendWsPayload({
          type: 'auth',
          token: info.token ?? '',
          clientKind: 'gui',
        });
      });

      ws.addEventListener('message', (ev) => {
        if (typeof ev.data === 'string') {
          void get().handleDaemonMessage(ev.data);
        }
      });

      ws.addEventListener('close', () => {
        if (activeWs === ws) {
          activeWs = null;
          for (const t of get().tabs) t.syncedToDaemon = false;
          set({ daemonStatus: 'disconnected' });
        }
      });

      ws.addEventListener('error', () => {
        if (activeWs === ws) {
          for (const t of get().tabs) t.syncedToDaemon = false;
          set({ daemonStatus: 'disconnected' });
        }
      });
    },

    disconnectDaemon: () => {
      if (activeWs) {
        try {
          activeWs.close();
        } catch {
          // ignore
        }
        activeWs = null;
      }
      for (const t of get().tabs) t.syncedToDaemon = false;
      set({ daemonStatus: 'disconnected' });
    },

    handleDaemonMessage: async (rawMessage) => {
      let msg: Record<string, unknown>;
      if (typeof rawMessage === 'string') {
        try {
          msg = JSON.parse(rawMessage) as Record<string, unknown>;
        } catch {
          return;
        }
      } else {
        msg = rawMessage;
      }

      const type = msg.type;
      if (type === 'ping') {
        sendWsPayload({ type: 'pong' });
        return;
      }

      if (type === 'snapshot') {
        const doc = (msg.document ?? msg.doc) as DocumentState | undefined;
        if (!doc || typeof doc !== 'object' || !doc.nodes) return;
        const reason = typeof msg.reason === 'string' ? msg.reason : undefined;
        const incomingAssets = deserializeAssetsMap(msg.assetsBase64);

        const state = get();
        const currentTab = state.getActiveTab();
        const currentDoc = currentTab.store.getState();

        // Protect unsaved local edits if reconnecting to an empty freshly-started daemon
        const localHasContent =
          currentTab.dirty ||
          currentTab.version > 0 ||
          Object.keys(currentDoc.nodes).length > 2;
        const incomingIsBlank =
          doc.version === 0 && Object.keys(doc.nodes).length <= 2;
        if (reason === 'initial_auth' && localHasContent && incomingIsBlank) {
          syncTabToDaemon(currentTab, true);
          return;
        }

        const existingById = state.tabs.find(
          (t) => t.store.getState().id === doc.id
        );
        const replaceInitialBlank =
          !existingById &&
          reason === 'initial_auth' &&
          !localHasContent;

        const targetToReplace =
          existingById ??
          (replaceInitialBlank
            ? currentTab
            : reason === undefined
              ? currentTab
              : undefined);

        const mergedAssets: Record<string, Uint8Array> = {
          ...(targetToReplace?.assets ?? {}),
          ...incomingAssets,
        };

        const nextTab = bindDocumentTab(
          doc,
          doc.metadata?.title ?? targetToReplace?.title ?? i18n.t('app.untitled'),
          onStoreChange,
          targetToReplace?.fileName,
          targetToReplace?.camera,
          targetToReplace?.snapshots ?? [],
          mergedAssets,
          targetToReplace?.filePath
        );
        nextTab.syncedToDaemon = true;
        if (Array.isArray(msg.selection)) {
          nextTab.selection = msg.selection.filter(
            (id): id is NodeId => typeof id === 'string' && Boolean(doc.nodes[id])
          );
        }
        nextTab.lastActor = 'mcp';

        if (targetToReplace) {
          targetToReplace.unsubscribeStore();
          set((s) => ({
            tabs: s.tabs.map((t) => (t.id === targetToReplace.id ? nextTab : t)),
            activeTabId:
              s.activeTabId === targetToReplace.id ||
              reason === 'active_doc_changed' ||
              reason === 'doc_synced' ||
              reason === undefined
                ? nextTab.id
                : s.activeTabId,
            editingPathNodeId: null,
            selectedVertexIds: [],
            docRevision: s.docRevision + 1,
          }));
        } else {
          set((s) => ({
            tabs: [...s.tabs, nextTab],
            activeTabId: nextTab.id,
            editingPathNodeId: null,
            selectedVertexIds: [],
            docRevision: s.docRevision + 1,
          }));
        }
        return;
      }

      if (type === 'active_doc_changed') {
        const docId = typeof msg.docId === 'string' ? msg.docId : undefined;
        if (!docId) return;
        const matching = get().tabs.find((t) => t.store.getState().id === docId);
        if (matching && matching.id !== get().activeTabId) {
          set((s) => ({
            activeTabId: matching.id,
            editingPathNodeId: null,
            selectedVertexIds: [],
            docRevision: s.docRevision + 1,
          }));
        }
        return;
      }

      if (type === 'asset_synced') {
        const assetId = typeof msg.assetId === 'string' ? msg.assetId : '';
        const dataBase64 =
          typeof msg.dataBase64 === 'string' ? msg.dataBase64 : '';
        if (!assetId || !dataBase64) return;
        const docId = typeof msg.docId === 'string' ? msg.docId : undefined;
        const state = get();
        const targetTab =
          (docId
            ? state.tabs.find((t) => t.store.getState().id === docId)
            : undefined) ?? state.getActiveTab();
        try {
          targetTab.assets[assetId] = base64ToBytes(dataBase64);
          set((s) => ({ docRevision: s.docRevision + 1 }));
        } catch {
          // Ignore malformed asset payload
        }
        return;
      }

      if (type === 'tx_applied') {
        const docId = typeof msg.docId === 'string' ? msg.docId : undefined;
        const state = get();
        const targetTab = docId
          ? state.tabs.find((t) => t.store.getState().id === docId)
          : state.getActiveTab();
        if (!targetTab) {
          return;
        }

        const resultObj = msg.result as TransactionResult | undefined;
        const eventObj =
          (resultObj && resultObj.ok ? resultObj.event : undefined) ??
          (msg.event as { tx?: Transaction; isUndoRedo?: boolean } | undefined);
        const tx = eventObj?.tx ?? (msg.tx as Transaction | undefined);
        const remoteDoc = (msg.doc ?? msg.document) as DocumentState | undefined;

        if (tx && typeof tx === 'object') {
          if (pendingLocalTxIds.has(tx.txId)) {
            pendingLocalTxIds.delete(tx.txId);
            return;
          }
          if (eventObj?.isUndoRedo) {
            if (tx.txId.startsWith('undo_') && targetTab.store.getHistory().length > 0) {
              const uRes = targetTab.store.undo();
              if (uRes.ok) return;
            } else if (
              tx.txId.startsWith('redo_') &&
              targetTab.store.getRedoStack().length > 0
            ) {
              const rRes = targetTab.store.redo();
              if (rRes.ok) return;
            } else if (tx.txId.startsWith('rollback_')) {
              const lastUnderscore = tx.txId.lastIndexOf('_');
              const originalId =
                lastUnderscore > 'rollback_'.length
                  ? tx.txId.slice('rollback_'.length, lastUnderscore)
                  : '';
              if (
                originalId &&
                targetTab.store.undoTransaction(originalId, { force: true }).ok
              ) {
                return;
              }
            }
          }
          if (Array.isArray(tx.ops) && tx.ops.length > 0) {
            const remoteTx: Transaction = {
              ...tx,
              conflictPolicy: 'FORCE',
            };
            const res = targetTab.store.dispatch(remoteTx);
            if (res.ok) {
              return;
            }
          }
        }

        if (remoteDoc && typeof remoteDoc === 'object' && remoteDoc.nodes) {
          targetTab.unsubscribeStore();
          const nextTab = bindDocumentTab(
            remoteDoc,
            remoteDoc.metadata?.title ?? targetTab.title,
            onStoreChange,
            targetTab.fileName,
            targetTab.camera,
            targetTab.snapshots,
            targetTab.assets,
            targetTab.filePath
          );
          nextTab.syncedToDaemon = true;
          nextTab.selection = targetTab.selection.filter((id) =>
            Boolean(remoteDoc.nodes[id])
          );
          nextTab.lastActor = tx?.actor ?? 'mcp';
          set((s) => ({
            tabs: s.tabs.map((t) => (t.id === targetTab.id ? nextTab : t)),
            activeTabId:
              s.activeTabId === targetTab.id ? nextTab.id : s.activeTabId,
            docRevision: s.docRevision + 1,
          }));
        }
        return;
      }

      if (type === 'selection_changed') {
        const docId = typeof msg.docId === 'string' ? msg.docId : undefined;
        const state = get();
        const targetTab = docId
          ? state.tabs.find((t) => t.store.getState().id === docId)
          : state.getActiveTab();
        if (!targetTab) return;

        const rawIds = Array.isArray(msg.nodeIds)
          ? msg.nodeIds
          : Array.isArray(msg.selection)
            ? msg.selection
            : [];
        const doc = targetTab.store.getState();
        const selection = rawIds.filter(
          (x): x is string =>
            typeof x === 'string' &&
            Boolean(doc.nodes[x]) &&
            doc.nodes[x]!.type !== 'DOCUMENT' &&
            doc.nodes[x]!.type !== 'PAGE'
        );
        targetTab.selection = selection;
        set((s) => ({ docRevision: s.docRevision + 1 }));
        return;
      }

      if (type === 'screenshot_request') {
        const requestId =
          typeof msg.requestId === 'string' ? msg.requestId : createNodeId();
        const format: 'png' | 'jpeg' | 'webp' =
          msg.format === 'jpeg' || msg.format === 'webp' || msg.format === 'png'
            ? msg.format
            : 'png';
        const req: CanvasScreenshotRequest = {
          requestId,
          ...(typeof msg.docId === 'string' ? { docId: msg.docId } : {}),
          target:
            msg.target === 'NODE' ||
            msg.target === 'ARTBOARD' ||
            msg.target === 'PAGE' ||
            msg.target === 'VIEWPORT'
              ? msg.target
              : 'VIEWPORT',
          ...(typeof msg.nodeId === 'string' ? { nodeId: msg.nodeId } : {}),
          ...(typeof msg.pageId === 'string' ? { pageId: msg.pageId } : {}),
          ...(typeof msg.scale === 'number' ? { scale: msg.scale } : {}),
          ...(typeof msg.width === 'number' ? { width: msg.width } : {}),
          ...(typeof msg.height === 'number' ? { height: msg.height } : {}),
          format,
          ...(typeof msg.quality === 'number' ? { quality: msg.quality } : {}),
          ...(msg.background !== undefined
            ? { background: msg.background as ColorRGBA | string | 'transparent' }
            : {}),
        };

        const result = await get().captureScreenshotOffscreen(req);
        const mimeType =
          result.mimeType ??
          (format === 'jpeg'
            ? 'image/jpeg'
            : format === 'webp'
              ? 'image/webp'
              : 'image/png');
        sendWsPayload({
          type: 'screenshot_response',
          requestId,
          ok: result.ok,
          mimeType,
          width: result.width,
          height: result.height,
          ...(result.bounds ? { bounds: result.bounds } : {}),
          ...(result.dataBase64 !== undefined
            ? { dataBase64: result.dataBase64 }
            : {}),
          ...(result.error !== undefined ? { error: result.error } : {}),
        });
      }
    },
  };
});

export function buildCreateShapeOp(
  parentId: NodeId,
  shapeKind: 'RECTANGLE' | 'ELLIPSE' | 'POLYGON' | 'STAR' | 'LINE' | 'ARROW',
  x: number,
  y: number,
  width: number,
  height: number,
  name?: string,
  options?: { strokeColor?: ColorRGBA; fillColor?: ColorRGBA }
): { op: DocOp; nodeId: NodeId } {
  const id = createNodeId();
  const isStrokeOnly = shapeKind === 'LINE' || shapeKind === 'ARROW';
  const defaultFill: ColorRGBA = options?.fillColor ?? {
    r: 0.05,
    g: 0.6,
    b: 1,
    a: 1,
  };
  const defaultStroke: ColorRGBA = options?.strokeColor ?? {
    r: 0.11,
    g: 0.14,
    b: 0.19,
    a: 1,
  };

  let transform: Matrix2D = [1, 0, 0, 1, x, y];
  let size = {
    width: Math.max(1, Math.abs(width)),
    height: Math.max(1, Math.abs(height)),
  };

  if (isStrokeOnly) {
    if (width < 0 || height < 0) {
      const len = Math.max(1, Math.hypot(width, height));
      const angle = Math.atan2(height, width);
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      transform = [cos, sin, -sin, cos, x, y];
      size = { width: len, height: 0 };
    } else {
      const safeW = Math.max(0, width);
      const safeH = Math.max(0, height);
      size =
        safeW === 0 && safeH === 0
          ? { width: 1, height: 0 }
          : { width: safeW, height: safeH };
    }
  }

  const node: SceneNode = {
    ...createBaseNodeFields('SHAPE', {
      id,
      name: name ?? shapeKind[0] + shapeKind.slice(1).toLowerCase(),
      parentId,
      transform,
      size,
      fills: isStrokeOnly
        ? []
        : [
            {
              id: createNodeId(),
              type: 'SOLID',
              visible: true,
              opacity: 1,
              blendMode: 'NORMAL',
              color: defaultFill,
            },
          ],
      strokes: isStrokeOnly
        ? [
            {
              id: createNodeId(),
              visible: true,
              weight: 2,
              align: 'CENTER',
              cap: 'ROUND',
              join: 'ROUND',
              miterLimit: 4,
              dashPattern: [],
              dashOffset: 0,
              paints: [
                {
                  id: createNodeId(),
                  type: 'SOLID',
                  visible: true,
                  opacity: 1,
                  blendMode: 'NORMAL',
                  color: defaultStroke,
                },
              ],
            },
          ]
        : [],
    }),
    shapeKind,
    ...(shapeKind === 'POLYGON' ? { pointCount: 6 } : {}),
    ...(shapeKind === 'STAR' ? { pointCount: 5, innerRadius: 0.42 } : {}),
    ...(shapeKind === 'ARROW' ? { arrowEnd: 'ARROW' as const } : {}),
  };

  return {
    op: { op: 'create_node', parentId, node },
    nodeId: id,
  };
}

export interface SelectionContextPayload {
  docId: string;
  title: string;
  version: number;
  activePageId: NodeId;
  selectionBounds: Rect | null;
  selectedNodes: Array<SceneNode & { worldBounds: Rect }>;
  parents: Array<{
    id: NodeId;
    type: SceneNode['type'];
    name: string;
    size: { width: number; height: number };
    worldBounds: Rect;
    autoLayout?: FrameNode['autoLayout'];
    constraints?: SceneNode['constraints'];
    clipContent?: boolean;
    childCount: number;
  }>;
  siblingsSummary: Array<{
    id: NodeId;
    type: SceneNode['type'];
    name: string;
    parentId: NodeId;
    indexInParent: number;
    size: { width: number; height: number };
    worldBounds: Rect;
    visible: boolean;
    locked: boolean;
  }>;
  totalSiblingsCount: number;
  aiAnnotations: AiAnnotationItem[];
}

export function buildSelectionContextPayload(
  doc: DocumentState,
  activePageId: NodeId,
  selection: NodeId[]
): SelectionContextPayload {
  const validIds = selection.filter((id) => {
    const n = doc.nodes[id];
    return Boolean(n && n.type !== 'DOCUMENT' && n.type !== 'PAGE');
  });

  const selectedNodes: Array<SceneNode & { worldBounds: Rect }> = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const parentIdSet = new Set<NodeId>();
  const parents: SelectionContextPayload['parents'] = [];

  for (const id of validIds) {
    const node = doc.nodes[id]!;
    const worldBounds = computeNodeWorldBounds(doc, id);
    minX = Math.min(minX, worldBounds.x);
    minY = Math.min(minY, worldBounds.y);
    maxX = Math.max(maxX, worldBounds.x + worldBounds.width);
    maxY = Math.max(maxY, worldBounds.y + worldBounds.height);
    selectedNodes.push({ ...cloneDocument(node), worldBounds });

    if (node.parentId && !parentIdSet.has(node.parentId)) {
      const parent = doc.nodes[node.parentId];
      if (parent) {
        parentIdSet.add(parent.id);
        const pBounds = computeNodeWorldBounds(doc, parent.id);
        const frameLike =
          parent.type === 'FRAME' ||
          parent.type === 'COMPONENT' ||
          parent.type === 'COMPONENT_SET'
            ? parent
            : null;
        parents.push({
          id: parent.id,
          type: parent.type,
          name: parent.name,
          size: { ...parent.size },
          worldBounds: pBounds,
          ...(frameLike?.autoLayout ? { autoLayout: cloneDocument(frameLike.autoLayout) } : {}),
          constraints: { ...parent.constraints },
          ...(frameLike?.clipContent !== undefined ? { clipContent: frameLike.clipContent } : {}),
          childCount: parent.childIds.length,
        });
      }
    }
  }

  const selectionBounds: Rect | null =
    selectedNodes.length > 0 && Number.isFinite(minX)
      ? {
          x: minX,
          y: minY,
          width: Math.max(0, maxX - minX),
          height: Math.max(0, maxY - minY),
        }
      : null;

  const selectedSet = new Set(validIds);
  const allSiblings: SelectionContextPayload['siblingsSummary'] = [];
  const seenSiblingIds = new Set<NodeId>();
  for (const pid of parentIdSet) {
    const parent = doc.nodes[pid];
    if (!parent) continue;
    parent.childIds.forEach((cid, idx) => {
      if (selectedSet.has(cid) || seenSiblingIds.has(cid)) return;
      const sib = doc.nodes[cid];
      if (!sib) return;
      seenSiblingIds.add(cid);
      allSiblings.push({
        id: sib.id,
        type: sib.type,
        name: sib.name,
        parentId: pid,
        indexInParent: idx,
        size: { ...sib.size },
        worldBounds: computeNodeWorldBounds(doc, sib.id),
        visible: sib.visible,
        locked: sib.locked,
      });
    });
  }

  const allAnnotations = Array.isArray(doc.metadata.aiAnnotations)
    ? doc.metadata.aiAnnotations
    : [];
  const relevantIds = new Set<NodeId>(validIds);
  const stack = [...validIds];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    const n = doc.nodes[cur];
    if (!n) continue;
    for (const cid of n.childIds) {
      if (!relevantIds.has(cid)) {
        relevantIds.add(cid);
        stack.push(cid);
      }
    }
  }
  for (const pid of parentIdSet) relevantIds.add(pid);

  const aiAnnotations =
    validIds.length > 0
      ? allAnnotations.filter(
          (a) => a.status === 'open' && relevantIds.has(a.nodeId)
        )
      : allAnnotations.filter(
          (a) => a.status === 'open' && a.pageId === activePageId
        );

  return {
    docId: doc.id,
    title: doc.metadata.title,
    version: doc.version,
    activePageId,
    selectionBounds,
    selectedNodes,
    parents,
    siblingsSummary: allSiblings.slice(0, 60),
    totalSiblingsCount: allSiblings.length,
    aiAnnotations: cloneDocument(aiAnnotations),
  };
}
