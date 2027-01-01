import type { NodeId, SceneNode, TransientCacheEntry } from './types.js';

export interface TransientRenderCacheOptions {
  maxEntries?: number;
  maxBytes?: number;
}

export interface TransientRenderCacheStats {
  entries: number;
  totalBytes: number;
  maxEntries: number;
  maxBytes: number;
  hits: number;
  misses: number;
  evictions: number;
}

const DEFAULT_MAX_ENTRIES = 2048;
const DEFAULT_MAX_BYTES = 512 * 1024 * 1024; // 512 MiB

function estimateEntryBytes(value: unknown): number {
  if (value instanceof Uint8Array || value instanceof ArrayBuffer) {
    return value.byteLength;
  }
  if (Array.isArray(value)) {
    return Math.max(256, value.length * 512);
  }
  if (value && typeof value === 'object') {
    return 1024;
  }
  return 128;
}

/**
 * Memory-only LRU cache for transient evaluated outputs of PROCEDURAL,
 * NODE_GRAPH, and BOOLEAN_OP nodes. Never serialized or persisted into DocumentState.
 */
export class TransientRenderCache<T = SceneNode[]> {
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly entries = new Map<string, TransientCacheEntry<T>>();
  private readonly nodeIndex = new Map<NodeId, Set<string>>();
  private totalBytes = 0;
  private hits = 0;
  private misses = 0;
  private evictions = 0;

  constructor(options: TransientRenderCacheOptions = {}) {
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
    this.maxBytes = Math.max(1024, options.maxBytes ?? DEFAULT_MAX_BYTES);
  }

  private static makeKey(nodeId: NodeId, sourceHash: string): string {
    return `${nodeId}::${sourceHash}`;
  }

  get(nodeId: NodeId, sourceHash: string): T | undefined {
    const key = TransientRenderCache.makeKey(nodeId, sourceHash);
    const entry = this.entries.get(key);
    if (!entry) {
      this.misses += 1;
      return undefined;
    }

    this.hits += 1;
    entry.lastAccessedAt = Date.now();
    // Refresh insertion order for O(1) Map-based LRU
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  has(nodeId: NodeId, sourceHash: string): boolean {
    return this.entries.has(TransientRenderCache.makeKey(nodeId, sourceHash));
  }

  set(
    nodeId: NodeId,
    sourceHash: string,
    value: T,
    estimatedBytes?: number
  ): void {
    const key = TransientRenderCache.makeKey(nodeId, sourceHash);
    const sizeBytes = Math.max(
      1,
      Math.floor(estimatedBytes ?? estimateEntryBytes(value))
    );

    const existing = this.entries.get(key);
    if (existing) {
      this.totalBytes -= existing.estimatedBytes;
      this.entries.delete(key);
    }

    // If single entry exceeds total byte budget, still evict down and don't retain unboundedly
    if (sizeBytes > this.maxBytes) {
      this.evictWhileNeeded(0);
      return;
    }

    this.evictWhileNeeded(sizeBytes);

    const now = Date.now();
    const entry: TransientCacheEntry<T> = {
      nodeId,
      sourceHash,
      value,
      estimatedBytes: sizeBytes,
      createdAt: now,
      lastAccessedAt: now,
    };

    this.entries.set(key, entry);
    this.totalBytes += sizeBytes;

    let keys = this.nodeIndex.get(nodeId);
    if (!keys) {
      keys = new Set<string>();
      this.nodeIndex.set(nodeId, keys);
    }
    keys.add(key);
  }

  invalidateNode(nodeId: NodeId): number {
    const keys = this.nodeIndex.get(nodeId);
    if (!keys) return 0;

    let removed = 0;
    for (const key of keys) {
      const entry = this.entries.get(key);
      if (entry) {
        this.totalBytes -= entry.estimatedBytes;
        this.entries.delete(key);
        removed += 1;
      }
    }
    this.nodeIndex.delete(nodeId);
    return removed;
  }

  clear(): void {
    this.entries.clear();
    this.nodeIndex.clear();
    this.totalBytes = 0;
  }

  stats(): TransientRenderCacheStats {
    return {
      entries: this.entries.size,
      totalBytes: this.totalBytes,
      maxEntries: this.maxEntries,
      maxBytes: this.maxBytes,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
    };
  }

  private evictWhileNeeded(incomingBytes: number): void {
    while (
      this.entries.size > 0 &&
      (this.entries.size >= this.maxEntries ||
        this.totalBytes + incomingBytes > this.maxBytes)
    ) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.entries.get(oldestKey);
      if (oldest) {
        this.totalBytes -= oldest.estimatedBytes;
        const nodeKeys = this.nodeIndex.get(oldest.nodeId);
        if (nodeKeys) {
          nodeKeys.delete(oldestKey);
          if (nodeKeys.size === 0) {
            this.nodeIndex.delete(oldest.nodeId);
          }
        }
      }
      this.entries.delete(oldestKey);
      this.evictions += 1;
    }
  }
}
