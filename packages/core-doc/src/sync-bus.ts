import type { DocChangeEvent } from './types.js';

export type SyncBusListener = (event: DocChangeEvent) => void;

export class SyncBus {
  private readonly listeners = new Set<SyncBusListener>();

  subscribe(listener: SyncBusListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(event: DocChangeEvent): void {
    for (const listener of Array.from(this.listeners)) {
      listener(event);
    }
  }

  listenerCount(): number {
    return this.listeners.size;
  }

  clear(): void {
    this.listeners.clear();
  }
}
