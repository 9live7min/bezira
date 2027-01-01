import sharp from 'sharp';
import * as crypto from 'node:crypto';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import {
  validateDocumentState,
  createEmptyDocument,
  DocumentStore,
  type DocChangeEvent,
  type DocumentState,
  type NodeId,
  type Transaction,
  type TransactionResult,
} from '@vector/core-doc';
import { computeObjectiveVisualMetrics, type CaptureRegionResult } from '@vector/renderer';
import { AuditLogger } from './audit-log.js';
import { LocalDocumentBackend } from './local-backend.js';
import { parseMcpProfile, type McpProfile } from './profile.js';
import {
  discoverLiveRuntime,
  getDefaultRuntimeFilePath,
  removeRuntimeDiscoveryFile,
  writeRuntimeDiscoveryFile,
} from './runtime-discovery.js';
import {
  constantTimeTokenEqual,
  extractBearerToken,
  isLoopbackBindHost,
  isLoopbackHostHeader,
} from './security.js';
import type {
  CaptureScreenshotOptions,
  DocDeltaSummary,
  DocumentSession,
  DocumentRegistrationOptions,
  McpBackend,
  RuntimeDiscoveryInfo,
  ScreenshotResponsePayload,
  WsClientToDaemonMessage,
  WsDaemonToClientMessage,
} from './types.js';

export type McpServerFactory = (
  backend: McpBackend,
  auditLogger?: AuditLogger,
  profile?: McpProfile
) => McpServer;

export interface VectorDaemonServerOptions {
  host?: string;
  port?: number;
  token?: string;
  allowRemote?: boolean;
  requireAuth?: boolean;
  allowedHosts?: string[];
  allowedOutputDirs?: string[];
  runtimeFilePath?: string;
  writeDiscoveryFile?: boolean;
  initialDoc?: DocumentState;
  initialStore?: DocumentStore;
  initialAssets?: Record<string, Uint8Array>;
  filePath?: string;
  profile?: McpProfile;
  mcpServerFactory?: McpServerFactory;
  auditLogger?: AuditLogger;
  sessionIdleTtlMs?: number;
  guiScreenshotTimeoutMs?: number;
}

interface HttpMcpSessionEntry {
  transport: StreamableHTTPServerTransport;
  server: McpServer;
  openResponses: number;
  lastActive: number;
}

interface WsClientState {
  ws: WebSocket;
  authenticated: boolean;
  clientKind: 'gui' | 'mcp-proxy';
}

interface PendingScreenshotRequest {
  resolve: (res: CaptureRegionResult) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  doc: DocumentState;
  pageId: string;
}

function encodeAssets(assets: Record<string, Uint8Array>): Record<string, string> {
  return Object.fromEntries(Object.entries(assets).map(([id, bytes]) => [id, Buffer.from(bytes).toString('base64')]));
}

function decodeAssets(assets: Record<string, string> = {}): Record<string, Uint8Array> {
  return Object.fromEntries(Object.entries(assets).map(([id, data]) => [id, new Uint8Array(Buffer.from(data, 'base64'))]));
}

type Snapshot = Extract<WsDaemonToClientMessage, { type: 'snapshot' }>;

const DEFAULT_IDLE_TTL_MS = 30 * 60 * 1000;
const DEFAULT_MAX_HTTP_SESSIONS = 200;

export class VectorDaemonServer extends LocalDocumentBackend {
  private readonly host: string;
  private readonly requestedPort: number;
  private readonly token: string;
  private readonly allowRemote: boolean;
  private readonly requireAuth: boolean;
  private readonly allowedHosts?: string[];
  private readonly allowedOutputDirs?: string[];
  private readonly runtimeFilePath?: string;
  private readonly shouldWriteDiscoveryFile: boolean;
  private readonly auditLogger: AuditLogger;
  private readonly sessionIdleTtlMs: number;
  private readonly guiScreenshotTimeoutMs: number;
  private readonly profile: McpProfile;
  private mcpServerFactory?: McpServerFactory;

  private readonly app: Express;
  private httpServer: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private readonly wsClients = new Set<WsClientState>();
  private readonly httpSessions = new Map<string, HttpMcpSessionEntry>();
  private wsRequest?: { sender: WebSocket; requestId: string };
  private discoveryWrite = Promise.resolve();
  private readonly pendingScreenshots = new Map<string, PendingScreenshotRequest>();
  private readonly storeUnsubscribers = new Map<string, () => void>();
  private idleSweepTimer: ReturnType<typeof setInterval> | null = null;
  private actualPort: number | null = null;
  private started = false;

  constructor(options: VectorDaemonServerOptions = {}) {
    super({
      initialDoc: options.initialDoc,
      initialStore: options.initialStore,
      initialAssets: options.initialAssets,
      filePath: options.filePath,
    });

    this.host = options.host ?? '127.0.0.1';
    this.requestedPort = options.port ?? 0;
    this.token = options.token ?? crypto.randomBytes(24).toString('hex');
    const isLoopbackBind = isLoopbackBindHost(this.host);
    this.allowRemote = options.allowRemote ?? false;

    if (!isLoopbackBind && !this.allowRemote) {
      throw new Error(
        `Security violation: binding VectorDaemonServer to non-loopback host "${this.host}" requires explicit allowRemote: true.`
      );
    }
    if ((this.allowRemote || !isLoopbackBind) && options.requireAuth === false) {
      throw new Error(
        'Security violation: Bearer authentication cannot be disabled when allowRemote or non-loopback binding is enabled.'
      );
    }

    this.requireAuth = options.requireAuth ?? (this.allowRemote || !isLoopbackBind);
    this.allowedHosts = options.allowedHosts;
    this.allowedOutputDirs = options.allowedOutputDirs;
    this.runtimeFilePath = options.runtimeFilePath;
    this.shouldWriteDiscoveryFile = options.writeDiscoveryFile ?? true;
    this.auditLogger = options.auditLogger ?? new AuditLogger();
    this.sessionIdleTtlMs = options.sessionIdleTtlMs ?? DEFAULT_IDLE_TTL_MS;
    this.guiScreenshotTimeoutMs = options.guiScreenshotTimeoutMs ?? 4000;
    this.profile = options.profile ? parseMcpProfile(options.profile, 'profile') : 'full';
    this.mcpServerFactory = options.mcpServerFactory;

    // Subscribe to initial session's store
    for (const session of this.sessions.values()) {
      this.attachStoreListener(session);
    }

    this.app = this.createExpressApp();
  }

  setMcpServerFactory(factory: McpServerFactory): void {
    this.mcpServerFactory = factory;
  }

  getToken(): string {
    return this.token;
  }

  getAuditLogger(): AuditLogger {
    return this.auditLogger;
  }

  getPort(): number {
    if (this.actualPort === null) {
      throw new Error('Daemon server has not started yet.');
    }
    return this.actualPort;
  }

  getHttpUrl(): string {
    return `http://${this.host === '::1' ? '[::1]' : this.host}:${this.getPort()}/mcp`;
  }

  getWsUrl(): string {
    return `ws://${this.host === '::1' ? '[::1]' : this.host}:${this.getPort()}/ws`;
  }

  getRuntimeInfo(): RuntimeDiscoveryInfo {
    return {
      pid: process.pid,
      wsUrl: this.getWsUrl(),
      httpUrl: this.getHttpUrl(),
      token: this.token,
      activeDocId: this.activeDocId,
      openDocs: this.listOpenDocs(),
      updatedAt: new Date().toISOString(),
    };
  }

  override isLiveDaemonConnected(): boolean {
    return this.started;
  }

  hasConnectedGui(): boolean {
    return this.findConnectedGuiClient() !== null;
  }

  private updateDiscovery(): Promise<void> {
    if (this.started && this.shouldWriteDiscoveryFile) {
      this.discoveryWrite = this.discoveryWrite.catch(() => {}).then(async () => {
        await writeRuntimeDiscoveryFile(this.getRuntimeInfo(), this.runtimeFilePath);
      });
    }
    return this.discoveryWrite;
  }

  private snapshot(docId: string, reason: Snapshot['reason']): Snapshot {
    const session = this.getSession(docId);
    return {
      type: 'snapshot', reason, docId, doc: session.store.getState(),
      selection: [...session.selection], openDocs: this.listOpenDocs(),
      activeDocId: this.activeDocId, guiConnected: this.hasConnectedGui(),
      assetsBase64: encodeAssets(session.assets),
    };
  }

  private notifyActive(exclude?: WebSocket, requestId?: string): void {
    const message: WsDaemonToClientMessage = {
      type: 'active_doc_changed', docId: this.activeDocId,
      openDocs: this.listOpenDocs(), guiConnected: this.hasConnectedGui(),
    };
    this.broadcastWs(message, exclude);
    if (exclude) this.sendWs(exclude, { ...message, requestId });
  }

  override addDocument(
    storeOrDoc: DocumentStore | DocumentState,
    options: DocumentRegistrationOptions = {},
    sender?: WebSocket,
    reason: Snapshot['reason'] = 'doc_synced'
  ): DocumentSession {
    const session = super.addDocument(storeOrDoc, options);
    this.storeUnsubscribers.get(session.docId)?.();
    this.storeUnsubscribers.delete(session.docId);
    this.attachStoreListener(session);
    if (this.started) {
      this.broadcastWs(this.snapshot(session.docId, reason), sender);
      if (!sender) this.notifyActive();
      void this.updateDiscovery().catch(() => {});
    }
    return session;
  }

  override replaceDocumentState(doc: DocumentState, selection: NodeId[] = [], assets?: Record<string, Uint8Array>): void {
    this.addDocument(doc, { selection, assets }, undefined, 'doc_replaced');
  }

  override removeDocument(docId: string): boolean {
    if (!super.removeDocument(docId)) return false;
    this.storeUnsubscribers.get(docId)?.();
    this.storeUnsubscribers.delete(docId);
    void this.updateDiscovery().catch(() => {});
    return true;
  }

  override setAssetBytes(assetId: string, bytes: Uint8Array, docId = this.activeDocId, sender?: WebSocket): void {
    super.setAssetBytes(assetId, bytes, docId);
    this.broadcastWs({ type: 'asset_synced', docId, assetId, dataBase64: Buffer.from(bytes).toString('base64') }, sender);
  }

  private attachStoreListener(session: DocumentSession): void {
    if (this.storeUnsubscribers.has(session.docId)) return;
    const unsub = session.store.subscribe((event: DocChangeEvent) => {
      const request = this.wsRequest;
      const result: TransactionResult = {
        ok: true,
        version: event.version,
        txId: event.tx.txId,
        createdNodeIds: event.createdNodeIds,
        modifiedNodeIds: event.modifiedNodeIds,
        deletedNodeIds: event.deletedNodeIds,
        event,
      };

      const message: WsDaemonToClientMessage = {
        type: 'tx_applied', docId: session.docId, result, version: event.version,
      };
      this.broadcastWs(message, request?.sender);
      if (request) this.sendWs(request.sender, { ...message, requestId: request.requestId });
    });
    this.storeUnsubscribers.set(session.docId, unsub);
  }

  override async setSelection(nodeIds: NodeId[], docId?: string): Promise<NodeId[]> {
    const updated = await super.setSelection(nodeIds, docId);
    const targetDocId = docId ?? this.activeDocId;
    this.broadcastWs({
      type: 'selection_changed',
      docId: targetDocId,
      nodeIds: updated,
    });
    return updated;
  }

  override async setActiveDocId(docId: string, sender?: WebSocket, requestId?: string): Promise<void> {
    super.setActiveDocId(docId);
    this.broadcastWs(this.snapshot(docId, 'active_doc_changed'), sender);
    await this.updateDiscovery();
    this.notifyActive(sender, requestId);
  }

  private createExpressApp(): Express {
    const app = express();
    app.disable('x-powered-by');
    app.use(express.json({ limit: '32mb' }));

    // Host header loopback / DNS-rebinding check
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (this.allowRemote) {
        if (this.allowedHosts && !isLoopbackHostHeader(req.headers.host, this.allowedHosts)) {
          res.status(403).json({
            error: 'Forbidden: Host header is not in allowedHosts.',
          });
          return;
        }
        next();
        return;
      }
      if (!isLoopbackHostHeader(req.headers.host, this.allowedHosts)) {
        res.status(403).json({
          error: 'Forbidden: invalid Host header (loopback required).',
        });
        return;
      }
      next();
    });

    const checkAuth = (req: Request, res: Response, forceToken: boolean): boolean => {
      if (!forceToken && !this.requireAuth) {
        return true;
      }
      const bearer = extractBearerToken(req.headers.authorization);
      if (!bearer || !constantTimeTokenEqual(bearer, this.token)) {
        res.status(401).json({
          jsonrpc: '2.0',
          error: { code: -32001, message: 'Unauthorized: invalid or missing Bearer token.' },
          id: null,
        });
        return false;
      }
      return true;
    };

    app.get('/health', (_req: Request, res: Response) => {
      res.json({
        ok: true,
        pid: process.pid,
        activeDocId: this.activeDocId,
        openDocs: this.listOpenDocs(),
      });
    });

    // Internal proxy endpoints authenticated via runtime.json token
    app.get('/internal/snapshot', (req: Request, res: Response) => {
      if (!checkAuth(req, res, true)) return;
      const docId = typeof req.query.docId === 'string' ? req.query.docId : this.activeDocId;
      const session = this.getSession(docId);
      res.json({
        docId: session.docId,
        doc: session.store.getState(),
        selection: session.selection,
        openDocs: this.listOpenDocs(),
      });
    });

    app.post('/internal/screenshot', async (req: Request, res: Response) => {
      if (!checkAuth(req, res, true)) return;
      try {
        const opts = req.body as CaptureScreenshotOptions;
        const result = await this.captureScreenshot(opts);
        res.json({
          ok: true,
          dataBase64: Buffer.from(result.buffer).toString('base64'),
          width: result.width,
          height: result.height,
          bounds: result.bounds,
          mimeType: result.mimeType,
          metrics: result.metrics,
        });
      } catch (err) {
        res.status(400).json({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });

    app.post('/mcp', async (req: Request, res: Response) => {
      if (!checkAuth(req, res, false)) return;
      await this.handleMcpPost(req, res);
    });

    app.get('/mcp', async (req: Request, res: Response) => {
      if (!checkAuth(req, res, false)) return;
      await this.handleMcpGet(req, res);
    });

    app.delete('/mcp', async (req: Request, res: Response) => {
      if (!checkAuth(req, res, false)) return;
      await this.handleMcpDelete(req, res);
    });

    return app;
  }

  private async resolveMcpServerFactory(): Promise<McpServerFactory> {
    if (this.mcpServerFactory) {
      return this.mcpServerFactory;
    }
    const mod = await import('./mcp-server.js');
    this.mcpServerFactory = (backend, auditLogger, profile) =>
      mod.createVectorMcpServer({
        backend,
        auditLogger,
        allowedOutputDirs: this.allowedOutputDirs,
        profile: profile ?? this.profile,
      });
    return this.mcpServerFactory;
  }

  private trackHttpResponse(entry: HttpMcpSessionEntry, res: Response): void {
    if (!res.socket || res.destroyed) return;
    entry.openResponses += 1;
    entry.lastActive = Date.now();
    res.on('close', () => {
      entry.openResponses = Math.max(0, entry.openResponses - 1);
      entry.lastActive = Date.now();
    });
  }

  private async handleMcpPost(req: Request, res: Response): Promise<void> {
    const rawSessionId = req.headers['mcp-session-id'];
    const sessionId = Array.isArray(rawSessionId) ? rawSessionId[0] : rawSessionId;

    try {
      const existing = sessionId ? this.httpSessions.get(sessionId) : undefined;
      if (existing) {
        this.trackHttpResponse(existing, res);
        await existing.transport.handleRequest(req, res, req.body);
        return;
      }

      if (!sessionId && isInitializeRequest(req.body)) {
        if (this.httpSessions.size >= DEFAULT_MAX_HTTP_SESSIONS) {
          res.status(503).json({
            jsonrpc: '2.0',
            error: { code: -32000, message: 'Too many open MCP sessions.' },
            id: null,
          });
          return;
        }

        let requestedProfile: McpProfile = this.profile;
        if (req.query.profile !== undefined) {
          const rawProfile = Array.isArray(req.query.profile)
            ? req.query.profile[0]
            : req.query.profile;
          if (typeof rawProfile !== 'string' || rawProfile.trim() === '') {
            res.status(400).json({
              jsonrpc: '2.0',
              error: { code: -32602, message: 'Invalid query parameter "profile".' },
              id: null,
            });
            return;
          }
          try {
            requestedProfile = parseMcpProfile(rawProfile.trim(), 'query.profile');
          } catch (err) {
            res.status(400).json({
              jsonrpc: '2.0',
              error: {
                code: -32602,
                message:
                  err instanceof Error
                    ? err.message
                    : 'Invalid query parameter "profile".',
              },
              id: null,
            });
            return;
          }
        }

        const factory = await this.resolveMcpServerFactory();
        const mcpServer = factory(this, this.auditLogger, requestedProfile);

        let entryRef: HttpMcpSessionEntry | null = null;
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => crypto.randomUUID(),
          onsessioninitialized: (sid) => {
            entryRef = {
              transport,
              server: mcpServer,
              openResponses: 0,
              lastActive: Date.now(),
            };
            this.httpSessions.set(sid, entryRef);
          },
        });

        transport.onclose = () => {
          const sid = transport.sessionId;
          if (sid && this.httpSessions.has(sid)) {
            this.httpSessions.delete(sid);
          }
          void mcpServer.close().catch(() => {});
        };

        await mcpServer.connect(transport);
        await transport.handleRequest(req, res, req.body);
        return;
      }

      if (sessionId) {
        res.status(404).json({
          jsonrpc: '2.0',
          error: { code: -32001, message: 'MCP session not found.' },
          id: null,
        });
        return;
      }

      res.status(400).json({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Bad Request: No valid mcp-session-id provided.' },
        id: null,
      });
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: {
            code: -32603,
            message: err instanceof Error ? err.message : 'Internal server error',
          },
          id: null,
        });
      }
    }
  }

  private async handleMcpGet(req: Request, res: Response): Promise<void> {
    const rawSessionId = req.headers['mcp-session-id'];
    const sessionId = Array.isArray(rawSessionId) ? rawSessionId[0] : rawSessionId;
    if (!sessionId) {
      res.status(400).send('Missing mcp-session-id header');
      return;
    }
    const entry = this.httpSessions.get(sessionId);
    if (!entry) {
      res.status(404).json({
        jsonrpc: '2.0',
        error: { code: -32001, message: 'MCP session not found.' },
        id: null,
      });
      return;
    }
    this.trackHttpResponse(entry, res);
    await entry.transport.handleRequest(req, res);
  }

  private async handleMcpDelete(req: Request, res: Response): Promise<void> {
    const rawSessionId = req.headers['mcp-session-id'];
    const sessionId = Array.isArray(rawSessionId) ? rawSessionId[0] : rawSessionId;
    if (!sessionId) {
      res.status(400).send('Missing mcp-session-id header');
      return;
    }
    const entry = this.httpSessions.get(sessionId);
    if (!entry) {
      res.status(404).json({
        jsonrpc: '2.0',
        error: { code: -32001, message: 'MCP session not found.' },
        id: null,
      });
      return;
    }
    this.trackHttpResponse(entry, res);
    await entry.transport.handleRequest(req, res);
  }

  private setupWebSocketServer(server: http.Server): void {
    const wss = new WebSocketServer({ noServer: true });
    this.wss = wss;

    server.on('upgrade', (request, socket, head) => {
      const reqUrl = request.url ?? '';
      const pathname = reqUrl.split('?')[0];
      if (pathname !== '/ws') {
        socket.destroy();
        return;
      }
      if (!isLoopbackHostHeader(request.headers.host, this.allowedHosts)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    });

    wss.on('connection', (ws) => {
      const client: WsClientState = {
        ws,
        authenticated: false,
        clientKind: 'mcp-proxy',
      };
      this.wsClients.add(client);

      ws.on('message', (raw) => {
        void this.handleWsMessage(client, raw.toString('utf8'));
      });

      ws.on('close', () => {
        this.wsClients.delete(client);
        if (client.authenticated && client.clientKind === 'gui') this.notifyActive();
      });

      ws.on('error', () => {
        this.wsClients.delete(client);
      });
    });
  }

  private sendWs(ws: WebSocket, msg: WsDaemonToClientMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }

  private broadcastWs(msg: WsDaemonToClientMessage, exclude?: WebSocket): void {
    const encoded = JSON.stringify(msg);
    for (const client of this.wsClients) {
      if (client.ws !== exclude && client.authenticated && client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(encoded);
      }
    }
  }

  private async handleWsMessage(client: WsClientState, raw: string): Promise<void> {
    let parsed: WsClientToDaemonMessage;
    try {
      parsed = JSON.parse(raw) as WsClientToDaemonMessage;
    } catch {
      this.sendWs(client.ws, {
        type: 'error',
        code: 'INVALID_JSON',
        message: 'Invalid JSON WebSocket message.',
      });
      return;
    }

    if (!parsed || typeof parsed !== 'object' || typeof parsed.type !== 'string') {
      this.sendWs(client.ws, {
        type: 'error',
        code: 'INVALID_MESSAGE',
        message: 'Missing message type.',
      });
      return;
    }

    if (parsed.type === 'auth') {
      if (typeof parsed.token !== 'string' || !constantTimeTokenEqual(parsed.token, this.token)) {
        this.sendWs(client.ws, {
          type: 'error',
          code: 'UNAUTHORIZED',
          message: 'Invalid daemon auth token.',
        });
        client.ws.close(4001, 'Unauthorized');
        return;
      }
      client.authenticated = true;
      client.clientKind = parsed.clientKind === 'gui' ? 'gui' : 'mcp-proxy';
      this.sendWs(client.ws, this.snapshot(this.activeDocId, 'initial_auth'));
      if (client.clientKind === 'mcp-proxy') {
        for (const id of this.sessions.keys()) {
          if (id !== this.activeDocId) this.sendWs(client.ws, this.snapshot(id, 'initial_auth'));
        }
      } else {
        this.notifyActive();
      }
      return;
    }

    if (!client.authenticated) {
      this.sendWs(client.ws, {
        type: 'error',
        requestId: 'requestId' in parsed ? parsed.requestId : undefined,
        code: 'UNAUTHENTICATED',
        message: 'Must send auth message first.',
      });
      return;
    }

    try {
      switch (parsed.type) {
        case 'sync_document': {
          const validated = validateDocumentState(parsed.doc);
          if (!validated.success) throw new Error(validated.error.message);
          const doc = validated.data;
          this.addDocument(doc, {
            selection: parsed.selection, filePath: parsed.filePath,
            assets: decodeAssets(parsed.assetsBase64), makeActive: parsed.makeActive,
          }, client.ws);
          await this.discoveryWrite;
          this.notifyActive(client.ws, parsed.requestId);
          break;
        }
        case 'set_active_doc':
          await this.setActiveDocId(parsed.docId, client.ws, parsed.requestId);
          break;
        case 'close_document': {
          const wasActive = parsed.docId === this.activeDocId;
          if (this.removeDocument(parsed.docId) && wasActive) {
            this.broadcastWs(this.snapshot(this.activeDocId, 'active_doc_changed'), client.ws);
          }
          await this.discoveryWrite;
          this.notifyActive(client.ws, parsed.requestId);
          break;
        }
        case 'sync_asset': {
          const docId = parsed.docId ?? this.activeDocId;
          this.setAssetBytes(parsed.assetId, Buffer.from(parsed.dataBase64, 'base64'), docId, client.ws);
          if (parsed.requestId) this.sendWs(client.ws, { ...parsed, type: 'asset_synced', docId });
          break;
        }
        case 'dispatch_tx':
        case 'undo':
        case 'redo':
        case 'undo_tx': {
          const session = this.getSession(parsed.docId);
          // DocumentStore emits synchronously, including for selective rollback.
          this.wsRequest = parsed.requestId ? { sender: client.ws, requestId: parsed.requestId } : undefined;
          try {
            const result = parsed.type === 'dispatch_tx' ? session.store.dispatch(parsed.tx)
              : parsed.type === 'undo_tx' ? session.store.undoTransaction(parsed.txId, { force: parsed.force })
              : parsed.type === 'undo' ? session.store.undo() : session.store.redo();
            if (!result.ok) {
              this.sendWs(client.ws, {
                type: 'tx_applied', requestId: parsed.requestId, docId: session.docId,
                result, version: session.store.getVersion(),
              });
            }
          } finally {
            this.wsRequest = undefined;
          }
          break;
        }
        case 'set_selection': {
          const docId = parsed.docId ?? this.activeDocId;
          const updated = await super.setSelection(parsed.nodeIds, docId);
          this.broadcastWs({
            type: 'selection_changed',
            ...(parsed.requestId ? { requestId: parsed.requestId } : {}),
            docId,
            nodeIds: updated,
          });
          break;
        }

        case 'screenshot_response': {
          if (client.clientKind === 'gui') await this.handleGuiScreenshotResponse(parsed);
          break;
        }
      }
    } catch (err) {
      this.sendWs(client.ws, {
        type: 'error',
        requestId: 'requestId' in parsed ? parsed.requestId : undefined,
        code: 'RPC_ERROR',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async handleGuiScreenshotResponse(payload: ScreenshotResponsePayload): Promise<void> {
    const pending = this.pendingScreenshots.get(payload.requestId);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingScreenshots.delete(payload.requestId);

    if (!payload.ok || !payload.dataBase64) {
      pending.reject(new Error(payload.error || 'GUI screenshot capture failed.'));
      return;
    }

    try {
      const buffer = Buffer.from(payload.dataBase64, 'base64');
      const decoded = payload.metrics ? undefined
        : await sharp(buffer).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const width = decoded?.info.width ?? payload.width ?? 1;
      const height = decoded?.info.height ?? payload.height ?? 1;
      const bounds = payload.bounds ?? { x: 0, y: 0, width, height };
      const metrics = payload.metrics ?? computeObjectiveVisualMetrics(
        decoded!.data, width, height, pending.doc, pending.pageId, bounds
      );
      pending.resolve({ buffer, width, height, bounds, mimeType: payload.mimeType ?? 'image/png', metrics });
    } catch (error) {
      pending.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private findConnectedGuiClient(): WsClientState | null {
    for (const client of this.wsClients) {
      if (
        client.authenticated &&
        client.clientKind === 'gui' &&
        client.ws.readyState === WebSocket.OPEN
      ) {
        return client;
      }
    }
    return null;
  }

  override async captureScreenshot(
    options: CaptureScreenshotOptions
  ): Promise<CaptureRegionResult> {
    const docId = options.docId ?? this.activeDocId;
    const session = this.getSession(docId);
    const doc = session.store.getState();
    const pageId = options.pageId ?? doc.activePageId;

    const guiClient = this.findConnectedGuiClient();
    const isActiveGuiPage =
      guiClient !== null &&
      docId === this.activeDocId &&
      pageId === doc.activePageId &&
      options.bounds === undefined &&
      options.background === undefined &&
      (options.target === 'VIEWPORT' || (options.width === undefined && options.height === undefined));

    if (isActiveGuiPage && guiClient) {
      try {
        return await this.requestGuiScreenshot(guiClient, doc, docId, pageId, options);
      } catch {
        // Fall through seamlessly to HeadlessCanvasBackend
      }
    }

    return super.captureScreenshot(options);
  }

  private requestGuiScreenshot(
    guiClient: WsClientState,
    doc: DocumentState,
    docId: string,
    pageId: string,
    options: CaptureScreenshotOptions
  ): Promise<CaptureRegionResult> {
    const requestId = `shot_${crypto.randomUUID()}`;
    return new Promise<CaptureRegionResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingScreenshots.delete(requestId);
        reject(new Error('GUI screenshot request timed out.'));
      }, this.guiScreenshotTimeoutMs);
      timer.unref();

      this.pendingScreenshots.set(requestId, {
        resolve,
        reject,
        timer,
        doc,
        pageId,
      });

      this.sendWs(guiClient.ws, {
        type: 'screenshot_request',
        requestId,
        docId,
        pageId,
        target: options.target,
        nodeId: options.nodeId,
        width: options.width,
        height: options.height,
        scale: options.scale,
        format: options.format ?? 'png',
        quality: options.quality,
        background: options.background,
      });
    });
  }

  async start(): Promise<RuntimeDiscoveryInfo> {
    if (this.started) {
      return this.getRuntimeInfo();
    }

    const server = http.createServer(this.app);
    this.httpServer = server;
    this.setupWebSocketServer(server);

    await new Promise<void>((resolve, reject) => {
      const onErr = (err: Error) => {
        server.off('listening', onListen);
        reject(err);
      };
      const onListen = () => {
        server.off('error', onErr);
        const addr = server.address() as AddressInfo | null;
        this.actualPort = addr?.port ?? this.requestedPort;
        resolve();
      };
      server.once('error', onErr);
      server.once('listening', onListen);
      server.listen(this.requestedPort, this.host);
    });

    this.started = true;

    this.idleSweepTimer = setInterval(() => {
      const cutoff = Date.now() - this.sessionIdleTtlMs;
      for (const entry of this.httpSessions.values()) {
        if (entry.openResponses === 0 && entry.lastActive < cutoff) {
          void entry.transport.close().catch(() => {});
        }
      }
    }, 60_000);
    this.idleSweepTimer.unref();

    const info = this.getRuntimeInfo();
    if (this.shouldWriteDiscoveryFile) {
      await writeRuntimeDiscoveryFile(info, this.runtimeFilePath);
    }
    return info;
  }

  async stop(): Promise<void> {
    if (this.idleSweepTimer) {
      clearInterval(this.idleSweepTimer);
      this.idleSweepTimer = null;
    }

    for (const pending of this.pendingScreenshots.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Daemon shutting down.'));
    }
    this.pendingScreenshots.clear();

    for (const entry of Array.from(this.httpSessions.values())) {
      try {
        await entry.transport.close();
      } catch {
        // Ignore close error
      }
    }
    this.httpSessions.clear();

    for (const client of Array.from(this.wsClients)) {
      try {
        client.ws.close(1001, 'Daemon shutting down');
      } catch {
        // Ignore
      }
    }
    this.wsClients.clear();

    if (this.wss) {
      await new Promise<void>((resolve) => {
        this.wss!.close(() => resolve());
      });
      this.wss = null;
    }

    if (this.httpServer) {
      await new Promise<void>((resolve) => {
        this.httpServer!.close(() => resolve());
      });
      this.httpServer = null;
    }

    for (const unsub of this.storeUnsubscribers.values()) {
      unsub();
    }
    this.storeUnsubscribers.clear();

    this.started = false;
    this.actualPort = null;

    if (this.shouldWriteDiscoveryFile) {
      await this.discoveryWrite.catch(() => {});
      await removeRuntimeDiscoveryFile(this.runtimeFilePath, process.pid);
    }

    await super.close();
  }

  override async close(): Promise<void> {
    await this.stop();
  }
}

export interface DaemonClientProxyOptions {
  runtimeFilePath?: string;
  initialDoc?: DocumentState;
  initialAssets?: Record<string, Uint8Array>;
  filePath?: string;
  forceLocal?: boolean;
  connectTimeoutMs?: number;
  rpcTimeoutMs?: number;
  reconnectCooldownMs?: number;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class DaemonClientProxy implements McpBackend {
  private readonly runtimeFilePath: string;
  private readonly forceLocal: boolean;
  private readonly connectTimeoutMs: number;
  private readonly rpcTimeoutMs: number;
  private readonly reconnectCooldownMs: number;

  private readonly localBackend: LocalDocumentBackend;
  private guiConnected = false;
  private readonly registrations = new Map<string, () => void>();
  private ws: WebSocket | null = null;
  private runtimeInfo: RuntimeDiscoveryInfo | null = null;
  private connectedToDaemon = false;
  private connectingPromise: Promise<boolean> | null = null;
  private lastConnectAttemptAt = 0;
  private readonly pendingRpcs = new Map<string, PendingRpc>();
  private closed = false;

  constructor(options: DaemonClientProxyOptions = {}) {
    this.runtimeFilePath = getDefaultRuntimeFilePath(options.runtimeFilePath);
    this.forceLocal = options.forceLocal ?? false;
    this.connectTimeoutMs = options.connectTimeoutMs ?? 3000;
    this.rpcTimeoutMs = options.rpcTimeoutMs ?? 15000;
    this.reconnectCooldownMs = options.reconnectCooldownMs ?? 400;
    this.localBackend = new LocalDocumentBackend({
      initialDoc: options.initialDoc ?? createEmptyDocument(),
      initialAssets: options.initialAssets,
      filePath: options.filePath,
    });
  }

  async ensureLiveConnection(): Promise<boolean> {
    if (this.forceLocal || this.closed) {
      return false;
    }
    if (this.isLiveDaemonConnected()) {
      return true;
    }
    if (this.connectingPromise) {
      return this.connectingPromise;
    }
    const now = Date.now();
    if (
      this.reconnectCooldownMs > 0 &&
      now - this.lastConnectAttemptAt < this.reconnectCooldownMs
    ) {
      return false;
    }
    this.lastConnectAttemptAt = now;
    this.connectingPromise = this.connect().finally(() => {
      this.connectingPromise = null;
    });
    return this.connectingPromise;
  }

  async connect(): Promise<boolean> {
    if (this.forceLocal || this.closed) {
      return false;
    }

    const discovered = await discoverLiveRuntime(this.runtimeFilePath);
    if (!discovered) {
      this.connectedToDaemon = false;
      return false;
    }

    try {
      await this.connectWs(discovered);
      this.runtimeInfo = discovered;
      this.connectedToDaemon = true;
      return true;
    } catch {
      this.disconnectWs();
      return false;
    }
  }

  private connectWs(info: RuntimeDiscoveryInfo): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(info.wsUrl);
      let settled = false;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            ws.close();
          } catch {
            // Ignore
          }
          reject(new Error('Timed out connecting to Vector daemon WebSocket.'));
        }
      }, this.connectTimeoutMs);
      timer.unref();

      ws.on('open', () => {
        ws.send(
          JSON.stringify({
            type: 'auth',
            token: info.token,
            clientKind: 'mcp-proxy',
          } satisfies WsClientToDaemonMessage)
        );
      });

      ws.on('message', (raw) => {
        let msg: WsDaemonToClientMessage;
        try {
          msg = JSON.parse(raw.toString('utf8')) as WsDaemonToClientMessage;
        } catch {
          return;
        }

        if (!settled) {
          if (msg.type === 'snapshot') {
            this.handleDaemonMessage(msg);
            if (msg.openDocs.length > this.localBackend.listOpenDocs().length) return;
            settled = true;
            clearTimeout(timer);
            this.ws = ws;
            resolve();
            return;
          }
          if (msg.type === 'error') {
            settled = true;
            clearTimeout(timer);
            try {
              ws.close();
            } catch {
              // Ignore
            }
            reject(new Error(msg.message));
            return;
          }
        }

        this.handleDaemonMessage(msg);
      });

      ws.on('close', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error('WebSocket closed before handshake completed.'));
          return;
        }
        this.disconnectWs();
      });

      ws.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    });
  }

  private disconnectWs(): void {
    this.connectedToDaemon = false;
    this.guiConnected = false;
    this.runtimeInfo = null;
    this.lastConnectAttemptAt = 0;
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore
      }
      this.ws = null;
    }
    for (const [reqId, pending] of this.pendingRpcs.entries()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Disconnected from Vector daemon.'));
      this.pendingRpcs.delete(reqId);
    }
  }

  private handleDaemonMessage(msg: WsDaemonToClientMessage): void {
    switch (msg.type) {
      case 'snapshot': {
        const activeId = msg.activeDocId ?? msg.docId;
        this.guiConnected = msg.guiConnected ?? this.guiConnected;
        const existing = this.localBackend.listOpenDocs().some((item) => item.docId === msg.docId);
        if (existing && msg.reason === 'active_doc_changed' &&
            this.localBackend.getDocumentState(msg.docId).version === msg.doc.version) {
          const session = this.localBackend.getSession(msg.docId);
          session.assets = decodeAssets(msg.assetsBase64);
          session.filePath = msg.openDocs.find((item) => item.docId === msg.docId)?.filePath;
          void this.localBackend.setSelection(msg.selection, msg.docId);
          this.localBackend.setActiveDocId(activeId);
          this.pruneClosedDocuments(msg.openDocs);
          break;
        }
        this.localBackend.addDocument(msg.doc, {
          selection: msg.selection,
          assets: decodeAssets(msg.assetsBase64),
          filePath: msg.openDocs.find((item) => item.docId === msg.docId)?.filePath,
          makeActive: activeId === msg.docId,
        });
        this.pruneClosedDocuments(msg.openDocs);
        break;
      }

      case 'asset_synced':
        if (msg.requestId) this.resolveRpc(msg.requestId, undefined);
        else this.localBackend.setAssetBytes(msg.assetId, Buffer.from(msg.dataBase64, 'base64'), msg.docId);
        break;

      case 'active_doc_changed': {
        this.guiConnected = msg.guiConnected ?? this.guiConnected;
        if (msg.requestId) this.registrations.get(msg.requestId)?.();
        this.localBackend.setActiveDocId(msg.docId);
        this.pruneClosedDocuments(msg.openDocs);
        if (msg.requestId) this.resolveRpc(msg.requestId, msg.docId);
        break;
      }

      case 'tx_applied': {
        if (msg.result.ok && msg.result.event) {
          const mirrorStore = this.localBackend.getStore(msg.docId);
          if (mirrorStore.getVersion() < msg.version) {
            const tx = msg.result.event.tx;
            if (msg.result.event.isUndoRedo && tx.txId.startsWith('undo_')) {
              const undoRes = mirrorStore.undo();
              if (!undoRes.ok || mirrorStore.getVersion() !== msg.version) {
                mirrorStore.dispatch({ ...tx, conflictPolicy: 'FORCE' });
              }
            } else if (msg.result.event.isUndoRedo && tx.txId.startsWith('redo_')) {
              const redoRes = mirrorStore.redo();
              if (!redoRes.ok || mirrorStore.getVersion() !== msg.version) {
                mirrorStore.dispatch({ ...tx, conflictPolicy: 'FORCE' });
              }
            } else if (tx.txId.startsWith('rollback_')) {
              const originalId = tx.txId.slice('rollback_'.length, tx.txId.lastIndexOf('_'));
              if (!mirrorStore.undoTransaction(originalId, { force: true }).ok) {
                mirrorStore.dispatch({ ...tx, conflictPolicy: 'FORCE' });
              }
            } else {
              mirrorStore.dispatch({ ...tx, conflictPolicy: 'FORCE' });
            }
          }
        }
        if (msg.requestId) this.resolveRpc(msg.requestId, msg.result);
        break;
      }

      case 'selection_changed': {
        void this.localBackend.setSelection(msg.nodeIds, msg.docId);
        if (msg.requestId) this.resolveRpc(msg.requestId, msg.nodeIds);
        break;
      }

      case 'error': {
        if (msg.requestId) {
          const pending = this.pendingRpcs.get(msg.requestId);
          if (pending) {
            clearTimeout(pending.timer);
            this.pendingRpcs.delete(msg.requestId);
            pending.reject(new Error(`${msg.code}: ${msg.message}`));
          }
        }
        break;
      }

      case 'screenshot_request':
        // Proxy does not render GUI screenshots
        break;
    }
  }

  private pruneClosedDocuments(openDocs: Snapshot['openDocs']): void {
    const ids = new Set(openDocs.map((item) => item.docId));
    for (const item of this.localBackend.listOpenDocs()) {
      if (!ids.has(item.docId)) this.localBackend.removeDocument(item.docId);
    }
  }

  private resolveRpc(requestId: string, value: unknown): void {
    const pending = this.pendingRpcs.get(requestId);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingRpcs.delete(requestId);
    pending.resolve(value);
  }

  private sendRpc<T>(msgBuilder: (requestId: string) => WsClientToDaemonMessage): Promise<T> {
    const ws = this.ws;
    if (!ws || !this.connectedToDaemon || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('Not connected to Vector daemon.'));
    }
    const requestId = `rpc_${crypto.randomUUID()}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpcs.delete(requestId);
        reject(new Error(`Daemon WS RPC timed out (${requestId}).`));
      }, this.rpcTimeoutMs);
      timer.unref();

      this.pendingRpcs.set(requestId, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });

      ws.send(JSON.stringify(msgBuilder(requestId)));
    });
  }

  isLiveDaemonConnected(): boolean {
    return (
      this.connectedToDaemon &&
      this.ws !== null &&
      this.ws.readyState === WebSocket.OPEN
    );
  }

  getActiveDocId(): string {
    return this.localBackend.getActiveDocId();
  }

  hasConnectedGui(): boolean {
    return this.isLiveDaemonConnected() && this.guiConnected;
  }

  async addDocument(doc: DocumentState, options: DocumentRegistrationOptions = {}): Promise<DocumentSession> {
    await this.ensureLiveConnection();
    if (!this.isLiveDaemonConnected()) return this.localBackend.addDocument(doc, options);
    let rpcId: string | undefined;
    try {
      await this.sendRpc<string>((requestId) => {
        rpcId = requestId;
        this.registrations.set(requestId, () => this.localBackend.addDocument(doc, options));
        return {
          type: 'sync_document', requestId, doc, selection: options.selection,
          assetsBase64: encodeAssets(options.assets ?? {}), filePath: options.filePath,
          makeActive: options.makeActive,
        };
      });
      return this.localBackend.getSession(doc.id);
    } finally {
      if (rpcId) this.registrations.delete(rpcId);
    }
  }

  async setActiveDocId(docId: string): Promise<void> {
    await this.ensureLiveConnection();
    if (this.isLiveDaemonConnected()) {
      await this.sendRpc<string>((requestId) => ({ type: 'set_active_doc', requestId, docId }));
    } else {
      this.localBackend.setActiveDocId(docId);
    }
  }

  listOpenDocs() {
    return this.localBackend.listOpenDocs();
  }

  getDocumentState(docId?: string): DocumentState {
    return this.localBackend.getDocumentState(docId);
  }

  getSelection(docId?: string): NodeId[] {
    return this.localBackend.getSelection(docId);
  }

  async setSelection(nodeIds: NodeId[], docId?: string): Promise<NodeId[]> {
    await this.ensureLiveConnection();
    if (this.isLiveDaemonConnected()) {
      try {
        return await this.sendRpc<NodeId[]>((requestId) => ({
          type: 'set_selection',
          requestId,
          docId: docId ?? this.getActiveDocId(),
          nodeIds,
        }));
      } catch {
        // Fallback to local if daemon disconnected
      }
    }
    return this.localBackend.setSelection(nodeIds, docId);
  }

  async dispatch(tx: Transaction, docId?: string): Promise<TransactionResult> {
    await this.ensureLiveConnection();
    if (this.isLiveDaemonConnected()) {
      try {
        return await this.sendRpc<TransactionResult>((requestId) => ({
          type: 'dispatch_tx',
          requestId,
          docId: docId ?? this.getActiveDocId(),
          tx,
        }));
      } catch (err) {
        if (this.isLiveDaemonConnected()) {
          throw err;
        }
        // Fallback to local if daemon dropped mid-call
      }
    }
    return this.localBackend.dispatch(tx, docId);
  }

  async undo(docId?: string): Promise<TransactionResult> {
    await this.ensureLiveConnection();
    if (this.isLiveDaemonConnected()) {
      try {
        return await this.sendRpc<TransactionResult>((requestId) => ({
          type: 'undo',
          requestId,
          docId: docId ?? this.getActiveDocId(),
        }));
      } catch (err) {
        if (this.isLiveDaemonConnected()) {
          throw err;
        }
      }
    }
    return this.localBackend.undo(docId);
  }

  async redo(docId?: string): Promise<TransactionResult> {
    await this.ensureLiveConnection();
    if (this.isLiveDaemonConnected()) {
      try {
        return await this.sendRpc<TransactionResult>((requestId) => ({
          type: 'redo',
          requestId,
          docId: docId ?? this.getActiveDocId(),
        }));
      } catch (err) {
        if (this.isLiveDaemonConnected()) {
          throw err;
        }
      }
    }
    return this.localBackend.redo(docId);
  }

  async undoTransaction(
    txId: string,
    options?: { force?: boolean },
    docId?: string
  ): Promise<TransactionResult> {
    await this.ensureLiveConnection();
    if (this.isLiveDaemonConnected()) {
      return this.sendRpc<TransactionResult>((requestId) => ({
        type: 'undo_tx', requestId, docId: docId ?? this.getActiveDocId(),
        txId, force: options?.force,
      }));
    }
    return this.localBackend.undoTransaction(txId, options, docId);
  }

  getHistory(docId?: string) {
    return this.localBackend.getHistory(docId);
  }

  subscribeChanges(listener: (delta: DocDeltaSummary) => void): () => void {
    return this.localBackend.subscribeChanges(listener);
  }

  getChangesSince(sinceVersion: number, docId?: string): DocDeltaSummary[] {
    return this.localBackend.getChangesSince(sinceVersion, docId);
  }

  getAssets(docId?: string): Record<string, Uint8Array> {
    return this.localBackend.getAssets(docId);
  }

  setAssetBytes(assetId: string, bytes: Uint8Array, docId?: string): void | Promise<void> {
    this.localBackend.setAssetBytes(assetId, bytes, docId);
    if (this.isLiveDaemonConnected()) {
      return this.sendRpc<void>((requestId) => ({
        type: 'sync_asset', requestId, docId: docId ?? this.getActiveDocId(), assetId,
        dataBase64: Buffer.from(bytes).toString('base64'),
      }));
    }
  }

  getFilePath(docId?: string): string | undefined {
    return this.localBackend.getFilePath(docId);
  }

  setFilePath(filePath: string, docId?: string): void {
    this.localBackend.setFilePath(filePath, docId);
  }

  async captureScreenshot(
    options: CaptureScreenshotOptions
  ): Promise<CaptureRegionResult> {
    await this.ensureLiveConnection();
    if (this.isLiveDaemonConnected() && this.runtimeInfo) {
      try {
        const screenshotUrl = new URL(
          '/internal/screenshot',
          this.runtimeInfo.httpUrl
        );
        const res = await fetch(screenshotUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.runtimeInfo.token}`,
          },
          body: JSON.stringify({
            ...options,
            fontRegistry: undefined,
          }),
        });
        if (res.ok) {
          const json = (await res.json()) as {
            ok: boolean;
            dataBase64: string;
            width: number;
            height: number;
            bounds: CaptureRegionResult['bounds'];
            mimeType: CaptureRegionResult['mimeType'];
            metrics: CaptureRegionResult['metrics'];
          };
          if (json.ok && json.dataBase64) {
            return {
              buffer: new Uint8Array(Buffer.from(json.dataBase64, 'base64')),
              width: json.width,
              height: json.height,
              bounds: json.bounds,
              mimeType: json.mimeType,
              metrics: json.metrics,
            };
          }
        }
      } catch {
        // Fall through seamlessly to local HeadlessCanvasBackend
      }
    }

    return this.localBackend.captureScreenshot(options);
  }

  async close(): Promise<void> {
    this.closed = true;
    this.disconnectWs();
    await this.localBackend.close();
  }
}
