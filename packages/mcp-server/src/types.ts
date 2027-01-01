import type {
  ColorRGBA,
  DocumentState,
  DocumentStore,
  HistoryEntry,
  NodeId,
  Rect,
  Transaction,
  TransactionResult,
} from '@vector/core-doc';
import type { CaptureFormat, CaptureRegionResult, CaptureTarget } from '@vector/renderer';
import type { ObjectiveVisualMetrics } from '@vector/renderer';
import type { FontRegistry } from '@vector/typography';

export interface OpenDocSummary {
  docId: string;
  title: string;
  filePath?: string;
}

export interface RuntimeDiscoveryInfo {
  pid: number;
  wsUrl: string;
  httpUrl: string;
  token: string;
  activeDocId: string;
  openDocs: OpenDocSummary[];
  updatedAt: string;
}

export interface DocumentSession {
  docId: string;
  store: DocumentStore;
  selection: NodeId[];
  assets: Record<string, Uint8Array>;
  filePath?: string;
}

export interface ScreenshotRequestPayload {
  requestId: string;
  docId: string;
  pageId: string;
  target: CaptureTarget;
  nodeId?: NodeId;
  bounds?: Rect;
  width?: number;
  height?: number;
  scale?: number;
  previewMaxSize?: number;
  format?: CaptureFormat;
  quality?: number;
  background?: ColorRGBA | string | 'transparent';
}

export interface ScreenshotResponsePayload {
  requestId: string;
  ok: boolean;
  dataBase64?: string;
  mimeType?: 'image/png' | 'image/jpeg' | 'image/webp';
  width?: number;
  height?: number;
  bounds?: Rect;
  metrics?: ObjectiveVisualMetrics;
  error?: string;
}

export type WsClientToDaemonMessage =
  | {
      type: 'auth';
      token: string;
      clientKind?: 'gui' | 'mcp-proxy';
    }
  | {
      type: 'sync_document';
      requestId?: string;
      doc: DocumentState;
      selection?: NodeId[];
      assetsBase64?: Record<string, string>;
      filePath?: string;
      makeActive?: boolean;
    }
  | { type: 'set_active_doc'; requestId?: string; docId: string }
  | { type: 'close_document'; requestId?: string; docId: string }
  | { type: 'sync_asset'; requestId?: string; docId?: string; assetId: string; dataBase64: string }
  | { type: 'undo_tx'; requestId?: string; docId?: string; txId: string; force?: boolean }
  | {
      type: 'dispatch_tx';
      requestId?: string;
      docId?: string;
      tx: Transaction;
    }
  | {
      type: 'undo';
      requestId?: string;
      docId?: string;
    }
  | {
      type: 'redo';
      requestId?: string;
      docId?: string;
    }
  | {
      type: 'set_selection';
      requestId?: string;
      docId?: string;
      nodeIds: NodeId[];
    }
  | ({
      type: 'screenshot_response';
    } & ScreenshotResponsePayload);

export type WsDaemonToClientMessage =
  | {
      type: 'snapshot';
      docId: string;
      doc: DocumentState;
      selection: NodeId[];
      openDocs: OpenDocSummary[];
      activeDocId?: string;
      guiConnected?: boolean;
      assetsBase64?: Record<string, string>;
      reason?: 'initial_auth' | 'doc_synced' | 'active_doc_changed' | 'doc_replaced';
    }
  | { type: 'active_doc_changed'; requestId?: string; docId: string; openDocs: OpenDocSummary[]; guiConnected?: boolean }
  | { type: 'asset_synced'; requestId?: string; docId: string; assetId: string; dataBase64: string }
  | {
      type: 'tx_applied';
      requestId?: string;
      docId: string;
      result: TransactionResult;
      version: number;
    }
  | {
      type: 'selection_changed';
      requestId?: string;
      docId: string;
      nodeIds: NodeId[];
    }
  | ({
      type: 'screenshot_request';
    } & ScreenshotRequestPayload)
  | {
      type: 'error';
      requestId?: string;
      code: string;
      message: string;
    };

export interface CaptureScreenshotOptions {
  docId?: string;
  pageId?: string;
  target: CaptureTarget;
  nodeId?: NodeId;
  bounds?: Rect;
  width?: number;
  height?: number;
  scale?: number;
  previewMaxSize?: number;
  format?: CaptureFormat;
  quality?: number;
  background?: ColorRGBA | string | 'transparent';
  fontRegistry?: FontRegistry;
}

export interface StagedTransaction {
  txId: string;
  docId: string;
  label: string;
  baseVersion?: number;
  conflictPolicy?: 'STRICT' | 'NODE_LEVEL' | 'FORCE';
  workingDoc: DocumentState;
  committing?: boolean;
  ops: Transaction['ops'];
  pendingAssets?: Array<{ assetId: string; bytes: Uint8Array }>;
  createdAt: string;
}

export interface DocDeltaSummary {
  docId: string;
  version: number;
  txId: string;
  actor: string;
  actorDetail?: string;
  label: string;
  createdNodeIds: NodeId[];
  modifiedNodeIds: NodeId[];
  deletedNodeIds: NodeId[];
  isUndoRedo: boolean;
  timestamp: string;
}

export interface DocumentRegistrationOptions {
  assets?: Record<string, Uint8Array>;
  filePath?: string;
  makeActive?: boolean;
  selection?: NodeId[];
}

export interface McpBackend {
  addDocument?(doc: DocumentState, options?: DocumentRegistrationOptions): DocumentSession | Promise<DocumentSession>;
  hasConnectedGui?(): boolean;
  getActiveDocId(): string;
  setActiveDocId(docId: string): Promise<void> | void;
  listOpenDocs(): OpenDocSummary[];
  getDocumentState(docId?: string): DocumentState;
  getSelection(docId?: string): NodeId[];
  setSelection(nodeIds: NodeId[], docId?: string): Promise<NodeId[]>;
  dispatch(tx: Transaction, docId?: string): Promise<TransactionResult>;
  undo(docId?: string): Promise<TransactionResult>;
  redo(docId?: string): Promise<TransactionResult>;
  undoTransaction(
    txId: string,
    options?: { force?: boolean },
    docId?: string
  ): Promise<TransactionResult>;
  getHistory(docId?: string): readonly HistoryEntry[];
  subscribeChanges(listener: (delta: DocDeltaSummary) => void): () => void;
  getChangesSince(sinceVersion: number, docId?: string): DocDeltaSummary[];
  getAssets(docId?: string): Record<string, Uint8Array>;
  setAssetBytes(assetId: string, bytes: Uint8Array, docId?: string): void | Promise<void>;
  getFilePath(docId?: string): string | undefined;
  setFilePath(filePath: string, docId?: string): void;
  captureScreenshot(options: CaptureScreenshotOptions): Promise<CaptureRegionResult>;
  isLiveDaemonConnected(): boolean;
  ensureLiveConnection?(): Promise<boolean>;
  close(): Promise<void>;
}
