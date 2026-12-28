import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { SessionController, SessionSnapshot } from '../session/types.js';
import { deriveTranscriptTitle } from './recovery.js';
import {
  TRANSCRIPT_SCHEMA_VERSION,
  type TranscriptIndexEntry,
  type TranscriptIndexFile,
  type TranscriptRecord,
  type TranscriptSearchOptions,
} from './types.js';

export function getTranscriptsDir(semaRootDir: string): string {
  return join(semaRootDir, 'cli', 'transcripts');
}

export function getTranscriptIndexPath(semaRootDir: string): string {
  return join(getTranscriptsDir(semaRootDir), 'index.json');
}

export function sanitizeSessionId(sessionId: string): string {
  const trimmed = sessionId.trim();
  if (!trimmed) return 'unknown-session';
  return trimmed.replace(/[^a-zA-Z0-9._-]/g, '_');
}

export function getTranscriptFilePath(
  semaRootDir: string,
  sessionId: string,
): string {
  return join(
    getTranscriptsDir(semaRootDir),
    `${sanitizeSessionId(sessionId)}.json`,
  );
}

function atomicWriteJson(filePath: string, data: unknown): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const rand = Math.random().toString(36).slice(2, 10);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${rand}.tmp`;
  try {
    writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (existsSync(tmpPath)) {
        unlinkSync(tmpPath);
      }
    } catch {
      // Ignore cleanup errors
    }
    throw err;
  }
}

function normalizeDirForCompare(dir: string): string {
  return resolve(dir);
}

export function hasPersistableContent(snapshot: SessionSnapshot): boolean {
  return (
    snapshot.turnCount > 0 ||
    snapshot.committedBlocks.length > 0 ||
    snapshot.liveBlocks.length > 0
  );
}

export class TranscriptStore {
  private readonly semaRootDir: string;

  constructor(semaRootDir: string) {
    this.semaRootDir = semaRootDir;
  }

  public get transcriptsDir(): string {
    return getTranscriptsDir(this.semaRootDir);
  }

  public get indexPath(): string {
    return getTranscriptIndexPath(this.semaRootDir);
  }

  public getTranscriptPath(sessionId: string): string {
    return getTranscriptFilePath(this.semaRootDir, sessionId);
  }

  public readIndex(): TranscriptIndexEntry[] {
    if (!existsSync(this.indexPath)) {
      return [];
    }
    try {
      const parsed = JSON.parse(
        readFileSync(this.indexPath, 'utf8'),
      ) as Partial<TranscriptIndexFile>;
      if (!Array.isArray(parsed.entries)) {
        return [];
      }
      return parsed.entries
        .filter(
          (entry): entry is TranscriptIndexEntry =>
            Boolean(entry) &&
            typeof entry.sessionId === 'string' &&
            entry.sessionId.length > 0 &&
            typeof entry.workingDir === 'string',
        )
        .sort((a, b) => b.updatedAt - a.updatedAt);
    } catch {
      return [];
    }
  }

  public listEntries(
    options: TranscriptSearchOptions = {},
  ): TranscriptIndexEntry[] {
    let entries = this.readIndex();

    if (options.workingDir) {
      const targetDir = normalizeDirForCompare(options.workingDir);
      entries = entries.filter(
        (entry) => normalizeDirForCompare(entry.workingDir) === targetDir,
      );
    }

    if (options.query && options.query.trim()) {
      const needle = options.query.trim().toLowerCase();
      entries = entries.filter((entry) => {
        const hay = [
          entry.title,
          entry.sessionId,
          entry.workingDir,
          entry.model,
        ]
          .join(' ')
          .toLowerCase();
        return hay.includes(needle);
      });
    }

    if (typeof options.limit === 'number' && options.limit > 0) {
      entries = entries.slice(0, options.limit);
    }

    return entries;
  }

  public getLatestEntry(workingDir?: string): TranscriptIndexEntry | null {
    const entries = this.listEntries({
      workingDir,
      limit: 1,
    });
    return entries[0] ?? null;
  }

  public loadTranscript(sessionId: string): TranscriptRecord | null {
    const filePath = this.getTranscriptPath(sessionId);
    if (!existsSync(filePath)) {
      return null;
    }
    try {
      const parsed = JSON.parse(
        readFileSync(filePath, 'utf8'),
      ) as Partial<TranscriptRecord>;
      if (!parsed || !parsed.snapshot || typeof parsed.sessionId !== 'string') {
        return null;
      }
      return {
        version:
          typeof parsed.version === 'number'
            ? parsed.version
            : TRANSCRIPT_SCHEMA_VERSION,
        sessionId: parsed.sessionId,
        workingDir:
          typeof parsed.workingDir === 'string'
            ? parsed.workingDir
            : parsed.snapshot.workingDir || '',
        title: typeof parsed.title === 'string' ? parsed.title : '',
        titleLocked: Boolean(parsed.titleLocked),
        createdAt:
          typeof parsed.createdAt === 'number' ? parsed.createdAt : Date.now(),
        updatedAt:
          typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
        snapshot: parsed.snapshot,
      };
    } catch {
      return null;
    }
  }

  public saveSnapshot(
    snapshot: SessionSnapshot,
    options: { readonly now?: number; readonly force?: boolean } = {},
  ): TranscriptIndexEntry | null {
    const sessionId = snapshot.sessionId?.trim();
    if (!sessionId) return null;

    const existingEntries = this.readIndex();
    const existing = existingEntries.find((e) => e.sessionId === sessionId);

    if (!options.force && !existing && !hasPersistableContent(snapshot)) {
      return null;
    }

    const now = options.now ?? Date.now();
    const createdAt = existing?.createdAt ?? now;
    const titleLocked = Boolean(existing?.titleLocked);
    const title = deriveTranscriptTitle(snapshot, existing?.title, titleLocked);

    const record: TranscriptRecord = {
      version: TRANSCRIPT_SCHEMA_VERSION,
      sessionId,
      workingDir: snapshot.workingDir,
      title,
      titleLocked,
      createdAt,
      updatedAt: now,
      snapshot,
    };

    const filePath = this.getTranscriptPath(sessionId);
    atomicWriteJson(filePath, record);

    const nextEntry: TranscriptIndexEntry = {
      sessionId,
      workingDir: snapshot.workingDir,
      title,
      titleLocked,
      model: snapshot.model,
      agentMode: snapshot.agentMode,
      permissionLevel: snapshot.permissionLevel,
      turnCount: snapshot.turnCount,
      createdAt,
      updatedAt: now,
      lastState: snapshot.state,
    };

    const nextEntries = [
      nextEntry,
      ...existingEntries.filter((e) => e.sessionId !== sessionId),
    ].sort((a, b) => b.updatedAt - a.updatedAt);

    this.writeIndex(nextEntries);
    return nextEntry;
  }

  public renameSession(
    sessionId: string,
    newTitle: string,
    now = Date.now(),
  ): TranscriptIndexEntry | null {
    const cleaned = newTitle.replace(/\s+/g, ' ').trim();
    if (!cleaned) return null;

    const entries = this.readIndex();
    const idx = entries.findIndex((e) => e.sessionId === sessionId);
    if (idx < 0) return null;

    const updated: TranscriptIndexEntry = {
      ...entries[idx],
      title: cleaned,
      titleLocked: true,
      updatedAt: now,
    };

    const nextEntries = [...entries];
    nextEntries[idx] = updated;
    nextEntries.sort((a, b) => b.updatedAt - a.updatedAt);
    this.writeIndex(nextEntries);

    const record = this.loadTranscript(sessionId);
    if (record) {
      const nextRecord: TranscriptRecord = {
        ...record,
        title: cleaned,
        titleLocked: true,
        updatedAt: now,
        snapshot: {
          ...record.snapshot,
          topic: cleaned,
        },
      };
      atomicWriteJson(this.getTranscriptPath(sessionId), nextRecord);
    }

    return updated;
  }

  public deleteSession(sessionId: string): boolean {
    const entries = this.readIndex();
    const hadEntry = entries.some((e) => e.sessionId === sessionId);
    const filePath = this.getTranscriptPath(sessionId);
    let deletedFile = false;

    if (existsSync(filePath)) {
      try {
        unlinkSync(filePath);
        deletedFile = true;
      } catch {
        // Ignore file unlink failure
      }
    }

    if (hadEntry) {
      const nextEntries = entries.filter((e) => e.sessionId !== sessionId);
      this.writeIndex(nextEntries);
    }

    return hadEntry || deletedFile;
  }

  private writeIndex(entries: readonly TranscriptIndexEntry[]): void {
    const indexFile: TranscriptIndexFile = {
      version: TRANSCRIPT_SCHEMA_VERSION,
      entries,
    };
    atomicWriteJson(this.indexPath, indexFile);
  }
}

export interface TranscriptAutosaverOptions {
  readonly throttleMs?: number;
}

/**
 * Subscribes to a SessionController and persists snapshots to TranscriptStore
 * with throttling, flushing immediately on idle transitions and dispose.
 */
export class TranscriptAutosaver {
  private readonly store: TranscriptStore;
  private readonly controller: SessionController;
  private readonly throttleMs: number;
  private unsubscribe: (() => void) | null = null;
  private timer: NodeJS.Timeout | null = null;
  private dirty = false;
  private lastSavedAt = 0;
  private prevState: SessionSnapshot['state'];
  private disposed = false;

  constructor(
    store: TranscriptStore,
    controller: SessionController,
    options: TranscriptAutosaverOptions = {},
  ) {
    this.store = store;
    this.controller = controller;
    this.throttleMs = options.throttleMs ?? 800;
    this.prevState = controller.getSnapshot().state;

    this.unsubscribe = controller.subscribe((snapshot) => {
      if (this.disposed) return;
      this.dirty = true;
      const becameIdle =
        this.prevState === 'processing' && snapshot.state === 'idle';
      this.prevState = snapshot.state;

      if (becameIdle) {
        this.flush();
      } else {
        this.schedule();
      }
    });
  }

  public flush(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.dirty) return;
    this.dirty = false;
    try {
      this.store.saveSnapshot(this.controller.getSnapshot());
      this.lastSavedAt = Date.now();
    } catch {
      // Never crash the TUI on disk write errors
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.flush();
    this.disposed = true;
    if (this.unsubscribe) {
      this.unsubscribe();
      this.unsubscribe = null;
    }
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private schedule(): void {
    if (this.timer) return;
    const elapsed = Date.now() - this.lastSavedAt;
    const waitMs = Math.max(0, this.throttleMs - elapsed);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, waitMs);
  }
}
