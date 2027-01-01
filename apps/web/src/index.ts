export const WEB_APP_PACKAGE_NAME = '@vector/web';

export { evalMathExpr } from './utils/math-expr.js';
export {
  createPlatformBridge,
  ElectronPlatformBridge,
  WebDaemonPlatformBridge,
  type BrowserPluginRecord,
  type ClientDetectionResult,
  type ClientRegistrationEntry,
  type ClientRegistrationPreview,
  type ClientRegistrationResult,
  type ClientRevertResult,
  type DaemonConnectionInfo,
  type ExternalMcpClientId,
  type McpCallAuditEntry,
  type McpCallToolResult,
  type McpClientStateSnapshot,
  type McpPresetProfile,
  type McpServerConfig,
  type McpServerHealth,
  type OpenedBinaryFile,
  type OpenedTextFile,
  type PlatformBridge,
  type PluginExecutionSummary,
  type VectorElectronPreloadApi,
} from './platform/PlatformBridge.js';
export { getAiReviewEntries } from './panels/ai-review/AiReviewBar.js';
export {
  DEFAULT_KEYMAP_BINDINGS,
  findShortcutConflict,
  keyboardEventToCombo,
  normalizeComboString,
  SHORTCUT_DEFINITIONS,
  useKeymapStore,
  type KeymapBindings,
  type KeymapStoreState,
  type RebindResult,
  type ShortcutActionId,
  type ShortcutDefinition,
} from './keymap/KeymapStore.js';
export {
  ARTBOARD_PRESETS,
  buildCreateShapeOp,
  useEditorStore,
  type ArtboardPresetSpec,
  type CanvasCaptureHandler,
  type CanvasScreenshotRequest,
  type CanvasScreenshotResult,
  type DaemonStatus,
  type DocTab,
  type EditorState,
  type EditorTool,
  type SoftProofUiConfig,
  type ThemeMode,
  type TransformDelta,
} from './store/editor-store.js';
export {
  matchesTemplateCategory,
  type TemplateFilterCategory,
  type TemplateIndexResponse,
  type TemplateManifestItem,
} from './panels/templates/TemplateGalleryModal.js';
export { i18nResources } from './i18n/resources.js';
