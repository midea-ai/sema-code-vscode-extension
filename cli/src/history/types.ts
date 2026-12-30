import type {
  AgentMode,
  PermissionLevel,
  SessionSnapshot,
  SessionState,
} from '../session/types.js';

export const TRANSCRIPT_SCHEMA_VERSION = 1;

export interface TranscriptIndexEntry {
  readonly sessionId: string;
  readonly workingDir: string;
  readonly title: string;
  readonly titleLocked?: boolean;
  readonly model: string;
  readonly agentMode: AgentMode;
  readonly permissionLevel: PermissionLevel;
  readonly turnCount: number;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly lastState: SessionState;
}

export interface TranscriptIndexFile {
  readonly version: number;
  readonly entries: readonly TranscriptIndexEntry[];
}

export interface TranscriptRecord {
  readonly version: number;
  readonly sessionId: string;
  readonly workingDir: string;
  readonly title: string;
  readonly titleLocked?: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly snapshot: SessionSnapshot;
}

export interface TranscriptSearchOptions {
  readonly workingDir?: string;
  readonly query?: string;
  readonly limit?: number;
}

export interface TranscriptRecoveryResult {
  readonly snapshot: SessionSnapshot;
  readonly recoveredFromCrash: boolean;
  readonly title: string;
  readonly titleLocked: boolean;
}
