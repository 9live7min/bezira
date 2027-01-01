import type {
  BlendMode,
  ColorRGBA,
  DocOp,
  Effect,
  NodeId,
  NodeType,
  Paint,
  SceneNode,
  Stroke,
  VectorNetwork,
} from '@vector/core-doc';
import type { PluginManifest, PluginPermission } from './manifest.js';

export type PluginErrorCode =
  | 'PERMISSION_DENIED'
  | 'API_INCOMPATIBLE'
  | 'SANDBOX_TIMEOUT'
  | 'SANDBOX_OOM'
  | 'SANDBOX_RUNTIME_ERROR'
  | 'SANDBOX_SYNTAX_ERROR'
  | 'PLUGIN_NOT_FOUND'
  | 'PLUGIN_DISABLED'
  | 'VALIDATION_ERROR'
  | 'INVALID_OPERATION';

export class PluginRuntimeError extends Error {
  readonly code: PluginErrorCode;

  constructor(code: PluginErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = 'PluginRuntimeError';
    this.code = code;
  }
}

export interface PluginDocInfo {
  id: string;
  title: string;
  version: number;
  activePageId: NodeId;
  pageIds: NodeId[];
  units: 'px' | 'mm' | 'pt' | 'in';
}

export interface PluginQueryFilter {
  parentId?: NodeId;
  type?: NodeType;
  nameRegex?: string;
  limit?: number;
  maxDepth?: number;
  includeProperties?: boolean;
}

export interface PluginNodeSummary {
  id: NodeId;
  type: NodeType;
  name: string;
  parentId: NodeId | null;
  childIds: NodeId[];
  visible: boolean;
  locked: boolean;
  opacity: number;
  x: number;
  y: number;
  width: number;
  height: number;
  fills?: Paint[];
  strokes?: Stroke[];
}

export interface PluginCreateFrameInput {
  id?: NodeId;
  parentId?: NodeId;
  name?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  isArtboard?: boolean;
  clipContent?: boolean;
  fills?: unknown;
  fill?: unknown;
  strokes?: unknown;
  stroke?: unknown;
  effects?: Effect[];
  opacity?: number;
  blendMode?: BlendMode;
  index?: number;
  pluginData?: Record<string, Record<string, unknown>>;
}

export interface PluginCreateShapeInput {
  id?: NodeId;
  parentId?: NodeId;
  shapeKind?: 'RECTANGLE' | 'ELLIPSE' | 'POLYGON' | 'STAR' | 'LINE' | 'ARROW' | 'ARC';
  name?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  rotationDeg?: number;
  fills?: unknown;
  fill?: unknown;
  strokes?: unknown;
  stroke?: unknown;
  effects?: Effect[];
  opacity?: number;
  blendMode?: BlendMode;
  cornerRadius?: number;
  cornerRadii?: [number, number, number, number];
  cornerSmoothing?: number;
  pointCount?: number;
  innerRadius?: number;
  arcData?: { startAngle: number; endAngle: number; innerRadius: number };
  arrowStart?: 'NONE' | 'ARROW' | 'DOT';
  arrowEnd?: 'NONE' | 'ARROW' | 'DOT';
  index?: number;
  pluginData?: Record<string, Record<string, unknown>>;
}

export interface PluginCreatePathInput {
  id?: NodeId;
  parentId?: NodeId;
  name?: string;
  svgPath?: string;
  network?: VectorNetwork;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  fills?: unknown;
  fill?: unknown;
  strokes?: unknown;
  stroke?: unknown;
  effects?: Effect[];
  opacity?: number;
  blendMode?: BlendMode;
  fillRule?: 'nonzero' | 'evenodd';
  isCompoundPath?: boolean;
  index?: number;
  pluginData?: Record<string, Record<string, unknown>>;
}

export interface PluginCreateTextInput {
  id?: NodeId;
  parentId?: NodeId;
  name?: string;
  text: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: number;
  fontStyle?: 'normal' | 'italic';
  color?: ColorRGBA | string;
  fills?: unknown;
  fill?: unknown;
  strokes?: unknown;
  textAlign?: 'LEFT' | 'CENTER' | 'RIGHT' | 'JUSTIFY';
  verticalAlign?: 'TOP' | 'MIDDLE' | 'BOTTOM';
  boxMode?: 'POINT' | 'AREA_AUTO_HEIGHT' | 'AREA_FIXED';
  writingMode?: 'HORIZONTAL_TB' | 'VERTICAL_RL';
  opacity?: number;
  blendMode?: BlendMode;
  index?: number;
  pluginData?: Record<string, Record<string, unknown>>;
}

export interface PluginNodeUpdatePatch {
  name?: string;
  visible?: boolean;
  locked?: boolean;
  opacity?: number;
  blendMode?: BlendMode;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  rotationDeg?: number;
  transform?: [number, number, number, number, number, number];
  size?: { width: number; height: number };
  fills?: unknown;
  fill?: unknown;
  strokes?: unknown;
  stroke?: unknown;
  effects?: Effect[];
  rawText?: string;
  text?: string;
  clipContent?: boolean;
  pluginData?: Record<string, Record<string, unknown>>;
  [key: string]: unknown;
}

export type PluginBatchOp =
  | { type: 'create_shape'; input: PluginCreateShapeInput }
  | { type: 'create_frame'; input: PluginCreateFrameInput }
  | { type: 'create_text'; input: PluginCreateTextInput }
  | { type: 'create_path'; input: PluginCreatePathInput }
  | { type: 'update_node'; nodeId: NodeId; patch: PluginNodeUpdatePatch }
  | { type: 'delete_node'; nodeId: NodeId }
  | { type: 'move_node'; nodeId: NodeId; newParentId: NodeId; index?: number }
  | DocOp;

export interface PluginExportRequest {
  format: 'SVG' | 'JSON' | 'PNG';
  nodeIds?: NodeId[];
  scale?: number;
  includeBackground?: boolean;
  pretty?: boolean;
}

export interface PluginExportResult {
  ok: boolean;
  format: 'SVG' | 'JSON' | 'PNG';
  mimeType: string;
  content: string;
  nodeCount: number;
  warnings?: string[];
}

export type PluginExportHandler = (
  request: PluginExportRequest,
  context: {
    pluginId: string;
    nodes: Record<NodeId, SceneNode>;
    activePageId: NodeId;
  }
) => PluginExportResult;

export interface PluginUiMessage<T = unknown> {
  channel: 'plugin-ui';
  pluginId: string;
  type: string;
  payload?: T;
  requestId?: string;
  timestamp: number;
}

export interface PluginStorageApi {
  get<T = unknown>(key: string): T | undefined;
  set(key: string, value: unknown): void;
  delete(key: string): void;
  keys(): string[];
}

export interface PluginUiApi {
  postMessage(type: string, payload?: unknown, requestId?: string): void;
  onUiMessage(handler: (message: PluginUiMessage) => void): () => void;
}

export interface VectorPluginApi {
  readonly manifest: Readonly<PluginManifest>;
  getDocInfo(): PluginDocInfo;
  getSelection(): NodeId[];
  queryNodes(filter?: PluginQueryFilter): PluginNodeSummary[];
  getNode(id: NodeId): SceneNode | null;
  createShape(input?: PluginCreateShapeInput): NodeId;
  createFrame(input?: PluginCreateFrameInput): NodeId;
  createText(input: PluginCreateTextInput): NodeId;
  createPath(input: PluginCreatePathInput): NodeId;
  updateNode(id: NodeId, patch: PluginNodeUpdatePatch): boolean;
  deleteNode(id: NodeId): boolean;
  setSelection(ids: NodeId[]): NodeId[];
  commitBatch(
    label: string,
    ops: PluginBatchOp[]
  ): {
    opCount: number;
    createdNodeIds: NodeId[];
    modifiedNodeIds: NodeId[];
    deletedNodeIds: NodeId[];
  };
  readonly storage: PluginStorageApi;
  requestExport(request: PluginExportRequest): PluginExportResult;
  readonly ui: PluginUiApi;
  log(...args: unknown[]): void;
}

export interface VectorPluginModule {
  run?(command?: string, payload?: unknown): unknown;
  onUiMessage?(message: PluginUiMessage): unknown;
}

export interface PluginExecutionErrorInfo {
  code: PluginErrorCode;
  message: string;
  line?: number;
  column?: number;
  stack?: string;
}

export type PluginExecutionResult =
  | {
      ok: true;
      pluginId: string;
      txId?: string;
      version: number;
      createdNodeIds: NodeId[];
      modifiedNodeIds: NodeId[];
      deletedNodeIds: NodeId[];
      opCount: number;
      durationMs: number;
      logs: string[];
      uiMessages: PluginUiMessage[];
      exports: PluginExportResult[];
      result?: unknown;
    }
  | {
      ok: false;
      pluginId: string;
      rolledBack: true;
      durationMs: number;
      logs: string[];
      error: PluginExecutionErrorInfo;
    };

export interface PluginErrorLogEntry {
  timestamp: string;
  command?: string;
  code: PluginErrorCode;
  message: string;
  line?: number;
  column?: number;
}

export interface PluginRecord {
  manifest: PluginManifest;
  enabled: boolean;
  pluginDir?: string;
  hasUi: boolean;
  uiHtml?: string;
  permissions: readonly PluginPermission[];
  installedAt: string;
  lastRunAt?: string;
  errorCount: number;
}

export function defineVectorPlugin(module: VectorPluginModule): VectorPluginModule {
  return module;
}
