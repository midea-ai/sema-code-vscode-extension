import { syncReducerIdCounterFromBlocks } from '../session/reducer.js';
import type {
  FeedBlock,
  SessionSnapshot,
  SystemNoticeBlock,
} from '../session/types.js';
import type { TranscriptRecord, TranscriptRecoveryResult } from './types.js';

const MAX_TITLE_CHARS = 60;

function normalizeTitleSnippet(raw: string): string {
  const singleLine = raw.replace(/\s+/g, ' ').trim();
  if (!singleLine) return '';
  if (singleLine.length <= MAX_TITLE_CHARS) return singleLine;
  return `${singleLine.slice(0, MAX_TITLE_CHARS - 1)}…`;
}

export function deriveTranscriptTitle(
  snapshot: SessionSnapshot,
  existingTitle?: string,
  titleLocked?: boolean,
): string {
  if (titleLocked && existingTitle && existingTitle.trim()) {
    return existingTitle.trim();
  }

  if (snapshot.topic && snapshot.topic.trim()) {
    return normalizeTitleSnippet(snapshot.topic);
  }

  for (const block of snapshot.committedBlocks) {
    if (block.kind === 'user') {
      const snippet = normalizeTitleSnippet(block.text);
      if (snippet) return snippet;
    }
  }

  if (existingTitle && existingTitle.trim()) {
    return normalizeTitleSnippet(existingTitle);
  }

  return '未命名会话';
}

function finalizeInterruptedLiveBlocks(
  liveBlocks: readonly FeedBlock[],
  now: number,
): FeedBlock[] {
  return liveBlocks.map((block) => {
    if (block.kind === 'assistant' && block.streaming) {
      return { ...block, streaming: false };
    }
    if (block.kind === 'tool' && block.tool.status === 'running') {
      return {
        ...block,
        tool: {
          ...block.tool,
          status: 'interrupted',
          endedAt: now,
        },
      };
    }
    return block;
  });
}

export interface RecoverTranscriptOptions {
  readonly lang?: 'zh' | 'en';
  readonly now?: number;
}

export function recoverTranscriptSnapshot(
  record: TranscriptRecord,
  options: RecoverTranscriptOptions = {},
): TranscriptRecoveryResult {
  const now = options.now ?? Date.now();
  const lang = options.lang ?? 'zh';
  const raw = record.snapshot;

  const committed = Array.isArray(raw.committedBlocks)
    ? [...raw.committedBlocks]
    : [];
  const live = Array.isArray(raw.liveBlocks) ? [...raw.liveBlocks] : [];
  const hasPending =
    raw.pendingInteraction !== null && raw.pendingInteraction !== undefined
      ? true
      : Array.isArray(raw.pendingQueue) && raw.pendingQueue.length > 0;

  const recoveredFromCrash =
    raw.state === 'processing' || live.length > 0 || hasPending;

  const nextCommitted: FeedBlock[] = [...committed];
  if (live.length > 0) {
    nextCommitted.push(...finalizeInterruptedLiveBlocks(live, now));
  }

  if (recoveredFromCrash) {
    const notice: SystemNoticeBlock = {
      kind: 'system',
      id: `recover-${now}`,
      level: 'warning',
      title: lang === 'en' ? 'Session Restored' : '会话恢复',
      text:
        lang === 'en'
          ? 'Previous session ended unexpectedly; history has been restored.'
          : '上次会话异常中断，已恢复历史记录',
      timestamp: now,
    };
    nextCommitted.push(notice);
  }

  syncReducerIdCounterFromBlocks(nextCommitted);

  const title = deriveTranscriptTitle(raw, record.title, record.titleLocked);

  const recoveredSnapshot: SessionSnapshot = {
    ...raw,
    sessionId: raw.sessionId || record.sessionId,
    workingDir: raw.workingDir || record.workingDir,
    state: 'idle',
    committedBlocks: nextCommitted,
    liveBlocks: [],
    pendingInteraction: null,
    pendingQueue: [],
    backgroundTasks: [],
    goal:
      raw.goal && raw.goal.status === 'running'
        ? { ...raw.goal, status: 'paused' }
        : (raw.goal ?? null),
    quickChat: null,
    inputPrediction: '',
    retractedDraft: null,
    topic: record.titleLocked ? title : raw.topic || '',
  };

  return {
    snapshot: recoveredSnapshot,
    recoveredFromCrash,
    title,
    titleLocked: Boolean(record.titleLocked),
  };
}
