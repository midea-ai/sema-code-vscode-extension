import {
  createInitialSnapshot,
  reduceSessionEvent,
  syncReducerIdCounterFromBlocks,
  type InitialSnapshotOptions,
} from './reducer.js';
import type {
  SessionEvent,
  SessionSnapshot,
  SessionSnapshotListener,
} from './types.js';

export interface HydratedStoreOptions extends InitialSnapshotOptions {
  readonly hydratedSnapshot?: SessionSnapshot;
}

/**
 * Holds the immutable `SessionSnapshot` and batches high-frequency streaming
 * chunks over a 50ms window before notifying Ink subscribers, while flushing
 * immediately before any structural event.
 */
export class SessionStore {
  private static readonly CHUNK_FLUSH_MS = 50;

  private snapshot: SessionSnapshot;
  private readonly listeners = new Set<SessionSnapshotListener>();
  private pendingEvents: SessionEvent[] = [];
  private flushTimer: NodeJS.Timeout | null = null;

  constructor(initial: HydratedStoreOptions) {
    if (initial.hydratedSnapshot) {
      const base = initial.hydratedSnapshot;
      syncReducerIdCounterFromBlocks(base.committedBlocks);
      this.snapshot = {
        ...base,
        sessionId: initial.sessionId ?? base.sessionId,
        workingDir: initial.workingDir || base.workingDir,
        model: initial.model || base.model,
        availableModels: initial.availableModels ?? base.availableModels,
        agentMode: initial.agentMode ?? base.agentMode,
        permissionLevel: initial.permissionLevel ?? base.permissionLevel,
        ready: initial.ready ?? base.ready,
        backgroundTasks: Array.isArray(base.backgroundTasks)
          ? base.backgroundTasks
          : [],
        goal: base.goal ?? null,
        quickChat: null,
      };
    } else {
      this.snapshot = createInitialSnapshot(initial);
    }
  }

  public getSnapshot(): SessionSnapshot {
    return this.snapshot;
  }

  public subscribe(listener: SessionSnapshotListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public dispatch(event: SessionEvent): void {
    const isChunk =
      event.type === 'message:text:chunk' ||
      event.type === 'message:thinking:chunk' ||
      event.type === 'tool:execution:chunk';

    if (isChunk) {
      this.pendingEvents.push(event);
      this.scheduleFlush();
      return;
    }

    // Structural event: flush any queued chunks first so text/tool output
    // always lands before completion/error/permission boundaries.
    this.flush(false);
    const next = reduceSessionEvent(this.snapshot, event);
    if (next !== this.snapshot) {
      this.snapshot = next;
      this.notify();
    }
  }

  public flush(notifyIfChanged = true): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.pendingEvents.length === 0) return;

    const batch = this.pendingEvents;
    this.pendingEvents = [];
    let current = this.snapshot;
    for (const ev of batch) {
      current = reduceSessionEvent(current, ev);
    }
    if (current !== this.snapshot) {
      this.snapshot = current;
      if (notifyIfChanged) {
        this.notify();
      }
    }
  }

  public dispose(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.pendingEvents = [];
    this.listeners.clear();
  }

  private scheduleFlush(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush(true);
    }, SessionStore.CHUNK_FLUSH_MS);
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener(this.snapshot);
    }
  }
}
