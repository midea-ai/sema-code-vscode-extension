import type { CommandRegistry } from '../commands/registry.js';
import type { WorkspaceFileEntry } from '../platform/workspaceFiles.js';
import type { InputBufferState } from './inputBuffer.js';

export type CompletionKind = 'slash' | 'file';

export type SlashCompletionSection = 'skill' | 'command';

export interface SlashSuggestion {
  /** Command/skill name without leading `/`. */
  readonly name: string;
  readonly description: string;
  readonly source: 'cli' | 'core' | 'custom' | 'skill';
  readonly usage?: string;
  readonly aliases?: readonly string[];
  /** True when the command typically takes arguments (e.g. `/model <name>`). */
  readonly expectsArgs?: boolean;
}

export interface CompletionItem {
  readonly id: string;
  readonly kind: CompletionKind;
  readonly label: string;
  readonly description?: string;
  readonly badge?: string;
  readonly section?: SlashCompletionSection;
  /** Lower rank means stronger query match (0 = exact, 1 = prefix, 2 = alias, 3 = substring, 4 = description). */
  readonly matchRank?: number;
  readonly insertText: string;
  /** If true, pressing Enter on this slash item executes it immediately. */
  readonly submitOnEnter?: boolean;
  readonly isDirectory?: boolean;
}

export interface CompletionTrigger {
  readonly kind: CompletionKind;
  readonly query: string;
  /** Inclusive codepoint index in `buffer.text` (includes `/` or `@`). */
  readonly start: number;
  /** Exclusive codepoint index in `buffer.text` (equals `buffer.cursor`). */
  readonly end: number;
}

export const BUILTIN_CORE_SLASH_SUGGESTIONS: readonly SlashSuggestion[] = [
  {
    name: 'compact',
    description: '压缩当前会话上下文，释放 Token 空间',
    source: 'core',
    usage: '/compact',
    expectsArgs: false,
  },
  {
    name: 'goal',
    description: '设定、查看或清除长期目标',
    source: 'core',
    usage: '/goal [目标内容]',
    expectsArgs: true,
  },
  {
    name: 'quickchat',
    description: '发起不干扰主会话上下文的旁路问答',
    source: 'core',
    usage: '/quickchat <问题>',
    expectsArgs: true,
  },
];

/**
 * Detect whether the cursor is currently inside a `/` slash-command token
 * or an `@file` reference token.
 */
export function detectCompletionTrigger(
  state: InputBufferState,
): CompletionTrigger | null {
  const chars = Array.from(state.text);
  const cursor = Math.min(state.cursor, chars.length);
  if (cursor === 0) return null;

  const beforeCursor = chars.slice(0, cursor).join('');

  // 1. Slash command trigger: only at the very start of input, before any whitespace/newline
  if (beforeCursor.startsWith('/') && !/\s/.test(beforeCursor)) {
    return {
      kind: 'slash',
      query: beforeCursor.slice(1),
      start: 0,
      end: cursor,
    };
  }

  // 2. `@file` trigger: scan backwards from cursor until whitespace or `@`
  let i = cursor - 1;
  while (i >= 0 && !/\s/.test(chars[i])) {
    if (chars[i] === '@') {
      // Must be at start of text or preceded by whitespace (avoids emails like user@host)
      if (i === 0 || /\s/.test(chars[i - 1])) {
        const rawQuery = chars.slice(i + 1, cursor).join('');
        return {
          kind: 'file',
          query: rawQuery,
          start: i,
          end: cursor,
        };
      }
      return null;
    }
    i--;
  }

  return null;
}

/**
 * Merge CLI built-in commands, core built-in passthrough commands,
 * and extra custom commands / skills into a deduplicated list.
 */
export function buildSlashSuggestions(
  commands: CommandRegistry,
  extra: readonly SlashSuggestion[] = [],
): SlashSuggestion[] {
  const seen = new Set<string>();
  const out: SlashSuggestion[] = [];

  const push = (item: SlashSuggestion) => {
    const key = item.name.trim().toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push({ ...item, name: key });
  };

  for (const cmd of commands.list()) {
    const expectsArgs = Boolean(cmd.usage && /\s/.test(cmd.usage.trim()));
    push({
      name: cmd.name,
      description: cmd.description,
      source: 'cli',
      usage: cmd.usage,
      aliases: cmd.aliases,
      expectsArgs,
    });
  }

  for (const coreCmd of BUILTIN_CORE_SLASH_SUGGESTIONS) {
    push(coreCmd);
  }

  for (const ext of extra) {
    push(ext);
  }

  return out;
}

function slashSectionOf(source: SlashSuggestion['source']): SlashCompletionSection {
  return source === 'skill' ? 'skill' : 'command';
}

export function filterSlashSuggestions(
  suggestions: readonly SlashSuggestion[],
  rawQuery: string,
  limit?: number,
): CompletionItem[] {
  const q = rawQuery.trim().toLowerCase();

  const ranked: Array<{
    item: SlashSuggestion;
    section: SlashCompletionSection;
    rank: number;
  }> = [];
  for (const item of suggestions) {
    const section = slashSectionOf(item.source);
    if (!q) {
      ranked.push({ item, section, rank: 0 });
      continue;
    }
    const name = item.name.toLowerCase();
    const aliases = (item.aliases ?? []).map((a) => a.toLowerCase());
    const desc = item.description.toLowerCase();

    if (name === q) {
      ranked.push({ item, section, rank: 0 });
    } else if (name.startsWith(q)) {
      ranked.push({ item, section, rank: 1 });
    } else if (aliases.some((a) => a === q || a.startsWith(q))) {
      ranked.push({ item, section, rank: 2 });
    } else if (name.includes(q)) {
      ranked.push({ item, section, rank: 3 });
    } else if (desc.includes(q)) {
      ranked.push({ item, section, rank: 4 });
    }
  }

  // Always keep Skills before Commands, then sort by match rank and name within each section.
  ranked.sort((a, b) => {
    const sectionDiff =
      (a.section === 'skill' ? 0 : 1) - (b.section === 'skill' ? 0 : 1);
    if (sectionDiff !== 0) return sectionDiff;
    if (a.rank !== b.rank) return a.rank - b.rank;
    return a.item.name.localeCompare(b.item.name);
  });

  const sliced = typeof limit === 'number' ? ranked.slice(0, limit) : ranked;

  return sliced.map(({ item, section, rank }) => ({
    id: `slash:${section}:${item.name}`,
    kind: 'slash',
    label: `/${item.name}`,
    description: item.description,
    badge: item.source === 'custom' ? 'custom' : undefined,
    section,
    matchRank: rank,
    insertText: item.expectsArgs ? `/${item.name} ` : `/${item.name}`,
    submitOnEnter: !item.expectsArgs,
  }));
}

/**
 * Pick the best initial highlight index for slash completions.
 * - When query is empty, highlights index 0 (first Skill if present, else first Command).
 * - When query is non-empty, highlights the strongest match across sections so typing a
 *   command prefix (e.g. `/cl`) won't accidentally default to a weak description match in Skills.
 */
export function getDefaultSlashSelectionIndex(
  items: readonly CompletionItem[],
  rawQuery: string,
): number {
  if (items.length === 0 || !rawQuery.trim()) return 0;
  let bestIdx = 0;
  let bestRank = items[0].matchRank ?? Number.MAX_SAFE_INTEGER;
  for (let i = 1; i < items.length; i++) {
    const rank = items[i].matchRank ?? Number.MAX_SAFE_INTEGER;
    if (rank < bestRank) {
      bestRank = rank;
      bestIdx = i;
    }
  }
  return bestIdx;
}

export function formatFileMention(
  filePath: string,
  isDirectory: boolean,
): string {
  const suffix = isDirectory ? '/' : '';
  if (/\s/.test(filePath)) {
    return `@"${filePath}${suffix}"${isDirectory ? '' : ' '}`;
  }
  return `@${filePath}${suffix}${isDirectory ? '' : ' '}`;
}

export function toFileCompletionItems(
  entries: readonly WorkspaceFileEntry[],
): CompletionItem[] {
  return entries.map((entry) => ({
    id: `file:${entry.path}`,
    kind: 'file',
    label: entry.isDirectory ? `${entry.path}/` : entry.path,
    badge: entry.isDirectory ? 'dir' : undefined,
    insertText: formatFileMention(entry.path, entry.isDirectory),
    submitOnEnter: false,
    isDirectory: entry.isDirectory,
  }));
}

/**
 * Replace the active completion trigger range `[trigger.start, trigger.end)`
 * with `insertText` and place the cursor immediately after it.
 */
export function applyCompletion(
  state: InputBufferState,
  trigger: CompletionTrigger,
  insertText: string,
): InputBufferState {
  const chars = Array.from(state.text);
  const inserted = Array.from(insertText);
  const next = [
    ...chars.slice(0, trigger.start),
    ...inserted,
    ...chars.slice(trigger.end),
  ];
  return {
    text: next.join(''),
    cursor: trigger.start + inserted.length,
  };
}
