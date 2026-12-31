import type { PasteRef } from '../input/pasteAttachments.js';
import type { FeedBlock, ForkPreviewData } from './types.js';

const MAX_SNIPPET_CHARS = 320;

export interface TurnItem {
  /** 1-based display index of this user turn. */
  readonly index: number;
  /** Index of the opening UserMessageBlock in `blocks`. */
  readonly blockIndex: number;
  /** Fork/Branch anchor UUID (`input:processing.inputId`). Undefined for legacy restored turns without uuid. */
  readonly uuid?: string;
  /** Plain single-line summary of the user prompt. */
  readonly title: string;
  /** Full original user prompt text for restoring into the input box on rewind. */
  readonly rawText: string;
  /** Attached long-paste file references (Tier 3) for restoring on rewind. */
  readonly pastes?: readonly PasteRef[];
  /** Plain single-line summary of the assistant's final reply in this turn, if completed. */
  readonly conclusion?: string;
  /** Number of tool invocations in this turn. */
  readonly toolCount: number;
  readonly timestamp: number;
}

export interface TurnDiffStats {
  readonly fileCount: number;
  readonly additions: number;
  readonly removals: number;
}

/**
 * Aggregates file count and line additions/removals from a `ForkPreviewData`.
 */
export function summarizeForkPreview(
  preview: ForkPreviewData | null | undefined,
): TurnDiffStats {
  if (!preview || !preview.files || preview.files.length === 0) {
    return { fileCount: 0, additions: 0, removals: 0 };
  }
  let additions = 0;
  let removals = 0;
  for (const file of preview.files) {
    additions += file.additions ?? 0;
    removals += file.removals ?? 0;
  }
  return {
    fileCount: preview.files.length,
    additions,
    removals,
  };
}

/**
 * Formats a past timestamp as a concise relative age (e.g. `27m ago`, `2h ago`).
 */
export function formatRelativeTurnTime(
  timestamp: number,
  lang: 'zh' | 'en',
  now = Date.now(),
): string {
  if (!timestamp || timestamp <= 0) {
    return lang === 'zh' ? '刚刚' : 'just now';
  }
  const diffSec = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (diffSec < 60) {
    return lang === 'zh' ? '刚刚' : 'just now';
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return lang === 'zh' ? `${diffMin}分钟前` : `${diffMin}m ago`;
  }
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) {
    return lang === 'zh' ? `${diffHr}小时前` : `${diffHr}h ago`;
  }
  const diffDay = Math.floor(diffHr / 24);
  return lang === 'zh' ? `${diffDay}天前` : `${diffDay}d ago`;
}

function toPlainSnippet(raw: string): string {
  return (raw || '')
    .slice(0, MAX_SNIPPET_CHARS * 2)
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^(?:[#>*\-+]|\d+\.)\s*/, ''))
    .filter(Boolean)
    .join(' ')
    .replace(/[*_`]+/g, '')
    .slice(0, MAX_SNIPPET_CHARS);
}

export function isGoalContinuationBlock(block: FeedBlock): boolean {
  return (
    block.kind === 'user' &&
    block.source === 'goal' &&
    block.goal?.action === 'round'
  );
}

export function isTurnOpeningUserBlock(block: FeedBlock): boolean {
  return (
    block.kind === 'user' &&
    !block.injected &&
    !isGoalContinuationBlock(block)
  );
}

function isTrailerBlock(block: FeedBlock): boolean {
  if (block.kind === 'file_reference' || block.kind === 'goal_achieved') {
    return true;
  }
  if (block.kind === 'system') {
    const title = (block.title ?? '').toLowerCase();
    return (
      title.startsWith('background task') ||
      title === 'compact' ||
      title === 'micro compact'
    );
  }
  return false;
}

/**
 * Extracts navigable user turns from committed feed blocks.
 * - In-turn injected user messages (`block.injected === true`) and automatic
 *   goal continuation rounds (`source === 'goal' && goal?.action === 'round'`)
 *   stay inside the current turn and are never treated as Fork/Branch anchors.
 * - Leading system blocks before the first user message do not form a turn.
 */
export function extractTurnItems(
  blocks: readonly FeedBlock[],
  processing = false,
): TurnItem[] {
  const groups: Array<{ blockIndex: number; blocks: FeedBlock[] }> = [];

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (isTurnOpeningUserBlock(block)) {
      groups.push({ blockIndex: i, blocks: [block] });
    } else if (groups.length > 0) {
      groups[groups.length - 1].blocks.push(block);
    }
  }

  return groups.map((group, idx) => {
    const first = group.blocks[0];
    const rawText = first.kind === 'user' ? first.text : '';
    const pastes = first.kind === 'user' ? first.pastes : undefined;
    const title =
      first.kind === 'user'
        ? toPlainSnippet(first.text || first.pastes?.[0]?.preview || '') || '(empty)'
        : '';
    const uuid = first.kind === 'user' ? first.uuid : undefined;
    const timestamp = first.kind === 'user' ? first.timestamp : 0;

    let toolCount = 0;
    for (let i = 1; i < group.blocks.length; i++) {
      if (group.blocks[i].kind === 'tool') toolCount += 1;
    }

    let conclusion: string | undefined;
    const isActiveLastTurn = processing && idx === groups.length - 1;
    if (!isActiveLastTurn) {
      const rest = group.blocks.slice(1).filter((b) => !isTrailerBlock(b));
      const last = rest[rest.length - 1];
      if (last && last.kind === 'assistant' && !last.streaming && last.text.trim()) {
        conclusion = toPlainSnippet(last.text);
      }
    }

    return {
      index: idx + 1,
      blockIndex: group.blockIndex,
      uuid,
      title,
      rawText,
      ...(pastes && pastes.length > 0 ? { pastes } : {}),
      conclusion,
      toolCount,
      timestamp,
    };
  });
}

/**
 * Returns a copy of `blocks` truncated before the non-injected user message
 * matching `messageUuid`. If not found, returns a shallow copy of `blocks`.
 */
export function truncateBlocksBeforeUuid(
  blocks: readonly FeedBlock[],
  messageUuid: string,
): FeedBlock[] {
  const idx = blocks.findIndex(
    (b) => isTurnOpeningUserBlock(b) && b.kind === 'user' && b.uuid === messageUuid,
  );
  if (idx < 0) return [...blocks];
  return blocks.slice(0, idx);
}
