import type {
  AssistantMessageBlock,
  FeedBlock,
  ToolFeedBlock,
} from '../session/types.js';
import { isDiffContent } from './diff.js';
import { TOOL_ICONS } from './icons.js';
import { displayWidth, truncateEnd } from './terminalText.js';
import { extractGeneratedImages } from './imageArtifacts.js';
import { parseMcpToolName } from './tools/mcpRenderer.js';

export type FeedRenderItem =
  | {
      readonly kind: 'block';
      readonly id: string;
      readonly block: FeedBlock;
    }
  | {
      readonly kind: 'tool_group';
      readonly id: string;
      readonly blocks: readonly ToolFeedBlock[];
    }
  | {
      readonly kind: 'mcp_run';
      readonly id: string;
      readonly server: string;
      readonly blocks: readonly ToolFeedBlock[];
    };

export interface GroupFeedBlocksOptions {
  /**
   * True when the list ends at a settled boundary (e.g. turn is idle or followed
   * by another committed block). When false, the trailing item of an open run
   * stays ungrouped as a live tail so the user sees its current status.
   */
  readonly tailClosed?: boolean;
  /**
   * When true (historical turns), project file edits are grouped into mixed tool
   * groups just like other tools; when false (latest turn), project file edits
   * remain standalone boundaries so diffs stay visible.
   */
  readonly groupEdits?: boolean;
}

const EXPLORE_TOOL_NAMES = new Set([
  'view_file',
  'search_files',
  'search_content',
]);

export const FETCH_TOOL_NAMES = new Set(['fetch_url']);
export const JOB_TOOL_NAMES = new Set([
  'peek_bg_job',
  'stop_bg_job',
  'bg_task_end',
]);
export const CRON_TOOL_NAMES = new Set([
  'create_cron',
  'delete_cron',
  'list_crons',
]);

const POSIX_TEMP_PATH_RE = /^(?:\/private)?\/(?:tmp|var\/tmp|var\/folders)\//;
const WIN_TEMP_PATH_RE = /[\\/]AppData[\\/]Local[\\/]Temp[\\/]/i;
const VIZ_PATH_RE =
  /(?:^|[\\/])attachments[\\/][0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[\\/][^\\/]+\.html?$/i;

export function isToolFailureStatus(block: ToolFeedBlock): boolean {
  const { status } = block.tool;
  return status === 'error' || status === 'denied' || status === 'interrupted';
}

export function isMemoryEditToolBlock(block: ToolFeedBlock): boolean {
  const { toolName, title } = block.tool;
  if (toolName !== 'write_file' && toolName !== 'patch_file') return false;
  const segments = (title || '').trim().split(/[/\\]/).filter(Boolean);
  if (segments.length < 2) return false;
  const fileName = segments[segments.length - 1];
  const parentDir = segments[segments.length - 2];
  return /\.md$/i.test(fileName) && parentDir === 'memory';
}

export function isVizEditToolBlock(block: ToolFeedBlock): boolean {
  const { toolName, title } = block.tool;
  if (toolName !== 'write_file' && toolName !== 'patch_file') return false;
  return VIZ_PATH_RE.test((title || '').trim());
}

export function isTempEditToolBlock(block: ToolFeedBlock): boolean {
  const { toolName, title } = block.tool;
  if (toolName !== 'write_file' && toolName !== 'patch_file') return false;
  const filePath = (title || '').trim();
  return POSIX_TEMP_PATH_RE.test(filePath) || WIN_TEMP_PATH_RE.test(filePath);
}

/**
 * File writes that belong in the mixed tool group and count as "Edited N files"
 * (viz artifacts and temp files).
 */
export function isGroupedFileEditToolBlock(block: ToolFeedBlock): boolean {
  return isVizEditToolBlock(block) || isTempEditToolBlock(block);
}

/**
 * File writes that always fold into a group (even as a single item, never kept
 * as an ungrouped live tail): memory notes, viz artifacts, temp files.
 */
export function isFoldedEditToolBlock(block: ToolFeedBlock): boolean {
  return isMemoryEditToolBlock(block) || isGroupedFileEditToolBlock(block);
}

/**
 * Project file edits (`write_file` / `patch_file` with diff content, excluding
 * memory/viz/temp writes). Standalone in the latest turn; grouped in older turns.
 */
export function isProjectFileEditToolBlock(block: FeedBlock): boolean {
  if (block.kind !== 'tool') return false;
  if (isToolFailureStatus(block)) return false;
  const { toolName, title, content } = block.tool;
  if (toolName !== 'write_file' && toolName !== 'patch_file') return false;
  if (isFoldedEditToolBlock(block) || !(title || '').trim()) return false;
  return isDiffContent(content);
}

export function isGenImageToolBlock(block: FeedBlock): boolean {
  if (block.kind !== 'tool') return false;
  return block.tool.toolName === 'generate_image' && !isToolFailureStatus(block);
}

export function isShellRunToolBlock(block: ToolFeedBlock): boolean {
  return block.tool.toolName === 'run_shell';
}

export function isSkillToolBlock(block: ToolFeedBlock): boolean {
  return block.tool.toolName === 'skill';
}

export function isAskToolBlock(block: ToolFeedBlock): boolean {
  return (
    block.tool.toolName === 'pick_option' || block.tool.toolName === 'ask_form'
  );
}

export function isCancelledAskToolBlock(block: FeedBlock): boolean {
  if (block.kind !== 'tool' || !isAskToolBlock(block)) return false;
  const title = (block.tool.title || '').trim().toLowerCase();
  const content =
    typeof block.tool.content === 'string'
      ? block.tool.content.trim().toLowerCase()
      : '';
  return (
    title === 'user cancelled' ||
    title === 'cancelled' ||
    content === 'user cancelled' ||
    block.tool.status === 'denied' ||
    block.tool.status === 'interrupted'
  );
}

export function getMcpServerFromBlock(block: FeedBlock): string | null {
  if (block.kind !== 'tool') return null;
  if (isToolFailureStatus(block)) return null;
  return parseMcpToolName(block.tool.toolName)?.server ?? null;
}

/**
 * Whether a block can be folded into a mixed tool group.
 * Sub-agents and latest-turn project file edits (`write_file` / `patch_file`
 * with diff content) act as group boundaries; all other tools — including
 * `edit_notebook` and any unknown/custom tools — are always groupable.
 */
export function isGroupableToolBlock(block: FeedBlock): boolean {
  if (block.kind !== 'tool') return false;
  if (isToolFailureStatus(block) || isFoldedEditToolBlock(block)) {
    return true;
  }
  if (block.tool.toolName === 'sub_agent') {
    return false;
  }
  if (isProjectFileEditToolBlock(block)) {
    return false;
  }
  return true;
}

function hasVisibleAssistantText(block: AssistantMessageBlock): boolean {
  return block.text.trim().length > 0;
}

function isInvisibleCompletedAssistantBlock(block: FeedBlock): boolean {
  return (
    block.kind === 'assistant' &&
    !block.streaming &&
    !hasVisibleAssistantText(block)
  );
}

function isPendingEmptyAssistantBlock(block: FeedBlock): boolean {
  return (
    block.kind === 'assistant' &&
    block.streaming &&
    !hasVisibleAssistantText(block)
  );
}

/**
 * Converts standalone items: consecutive same-server MCP calls (>= 2) collapse
 * into an `mcp_run` item (counting as 1 item toward the group threshold),
 * everything else stays an individual `block`.
 */
function toStandaloneItems(run: readonly ToolFeedBlock[]): FeedRenderItem[] {
  const out: FeedRenderItem[] = [];
  let mcpRun: ToolFeedBlock[] = [];
  let mcpServer = '';

  const flushMcpRun = () => {
    if (mcpRun.length >= 2) {
      out.push({
        kind: 'mcp_run',
        id: `mcp-run-${mcpRun[0].id}`,
        server: mcpServer,
        blocks: mcpRun,
      });
    } else if (mcpRun.length === 1) {
      out.push({ kind: 'block', id: mcpRun[0].id, block: mcpRun[0] });
    }
    mcpRun = [];
    mcpServer = '';
  };

  for (const block of run) {
    const server = getMcpServerFromBlock(block);
    if (server) {
      if (mcpRun.length > 0 && server !== mcpServer) {
        flushMcpRun();
      }
      mcpServer = server;
      mcpRun.push(block);
      continue;
    }
    flushMcpRun();
    out.push({ kind: 'block', id: block.id, block });
  }

  flushMcpRun();
  return out;
}

function flushRun(
  out: FeedRenderItem[],
  run: readonly ToolFeedBlock[],
  closed: boolean,
): void {
  if (run.length === 0) return;

  const last = run[run.length - 1];
  const keepTail =
    (!closed || last.tool.status === 'running') && !isFoldedEditToolBlock(last);
  const head = keepTail ? run.slice(0, -1) : run;

  const headItems = toStandaloneItems(head);
  if (
    headItems.length >= 2 ||
    head.some((b) => isFoldedEditToolBlock(b))
  ) {
    out.push({
      kind: 'tool_group',
      id: `tool-group-${head[0].id}`,
      blocks: head,
    });
  } else {
    out.push(...headItems);
  }

  if (keepTail) {
    out.push({ kind: 'block', id: last.id, block: last });
  }
}

/**
 * Groups consecutive groupable tool blocks into mixed `tool_group` items,
 * matching VSCode's `groupMessages` logic.
 */
export function groupFeedBlocks(
  blocks: readonly FeedBlock[],
  options: GroupFeedBlocksOptions = {},
): FeedRenderItem[] {
  const out: FeedRenderItem[] = [];
  let run: ToolFeedBlock[] = [];

  for (const block of blocks) {
    // Skip cancelled ask_form / pick_option records so "ask_form(User Cancelled)" is hidden
    if (isCancelledAskToolBlock(block)) {
      continue;
    }

    if (
      block.kind === 'tool' &&
      (isGroupableToolBlock(block) ||
        (options.groupEdits && isProjectFileEditToolBlock(block)))
    ) {
      run.push(block);
      continue;
    }

    // Completed empty/thinking-only assistant blocks are invisible and do not break runs
    if (isInvisibleCompletedAssistantBlock(block)) {
      continue;
    }

    const closed = !isPendingEmptyAssistantBlock(block);
    flushRun(out, run, closed);
    run = [];
    out.push({ kind: 'block', id: block.id, block });
  }

  flushRun(out, run, Boolean(options.tailClosed));
  return out;
}

/**
 * Turn-aware grouping: all turns before the latest `user` message fold project
 * file edits into mixed tool groups (`groupEdits: true`); the latest turn keeps
 * project file edits standalone so diffs stay immediately visible.
 */
export function groupFeedBlocksByTurns(
  blocks: readonly FeedBlock[],
  options: { readonly tailClosed?: boolean } = {},
): FeedRenderItem[] {
  let lastUserIdx = -1;
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (blocks[i].kind === 'user') {
      lastUserIdx = i;
      break;
    }
  }

  if (lastUserIdx <= 0) {
    return groupFeedBlocks(blocks, {
      tailClosed: options.tailClosed,
      groupEdits: false,
    });
  }

  const historical = groupFeedBlocks(blocks.slice(0, lastUserIdx), {
    tailClosed: true,
    groupEdits: true,
  });
  const current = groupFeedBlocks(blocks.slice(lastUserIdx), {
    tailClosed: options.tailClosed,
    groupEdits: false,
  });
  return [...historical, ...current];
}

/**
 * Splits `committedBlocks` into an append-only `settled` prefix (safe for Ink
 * `<Static>`) and a `trailingOpen` suffix containing any still-open groupable
 * tool run while `isProcessing` is true.
 */
export function splitSettledCommittedBlocks(
  committedBlocks: readonly FeedBlock[],
  isProcessing: boolean,
): {
  readonly settled: readonly FeedBlock[];
  readonly trailingOpen: readonly FeedBlock[];
} {
  if (!isProcessing || committedBlocks.length === 0) {
    return { settled: committedBlocks, trailingOpen: [] };
  }

  let splitIdx = committedBlocks.length;
  while (splitIdx > 0) {
    const prev = committedBlocks[splitIdx - 1];
    if (isGroupableToolBlock(prev) || isInvisibleCompletedAssistantBlock(prev)) {
      splitIdx -= 1;
      continue;
    }
    break;
  }

  // Keep a trailing `user` block in `trailingOpen` while processing so an
  // immediately-following `file:reference` event can attach with no blank line
  // before the user bubble is frozen into Ink `<Static>`.
  if (
    splitIdx === committedBlocks.length &&
    committedBlocks[splitIdx - 1]?.kind === 'user'
  ) {
    splitIdx -= 1;
  }

  if (splitIdx === committedBlocks.length) {
    return { settled: committedBlocks, trailingOpen: [] };
  }

  return {
    settled: committedBlocks.slice(0, splitIdx),
    trailingOpen: committedBlocks.slice(splitIdx),
  };
}

// ==================== Group Category & Summary Formatting ====================

export type GroupCategoryKind =
  | 'edit'
  | 'ran'
  | 'mcp'
  | 'image'
  | 'skill'
  | 'explore'
  | 'fetch'
  | 'ask'
  | 'memory'
  | 'cron'
  | 'job'
  | 'other';

export interface GroupCategory {
  readonly key: string;
  readonly kind: GroupCategoryKind;
  readonly server?: string;
  count: number;
}

const GROUP_KIND_PRIORITY: readonly GroupCategoryKind[] = [
  'edit',
  'ran',
  'mcp',
  'image',
  'skill',
  'explore',
  'fetch',
  'ask',
  'memory',
  'cron',
  'job',
  'other',
];

const GROUP_KIND_ICONS: Readonly<Record<GroupCategoryKind, string>> = {
  edit: TOOL_ICONS.edit,
  ran: TOOL_ICONS.bash,
  mcp: TOOL_ICONS.mcp,
  image: TOOL_ICONS.image,
  skill: TOOL_ICONS.skill,
  explore: TOOL_ICONS.read,
  fetch: TOOL_ICONS.fetch,
  ask: TOOL_ICONS.ask,
  memory: TOOL_ICONS.edit,
  cron: TOOL_ICONS.cron,
  job: TOOL_ICONS.job,
  other: TOOL_ICONS.default,
};

/**
 * Derives the group header icon from the highest-priority category in the group
 * (matching VS Code's `getGroupIcon`), falling back to `TOOL_ICONS.default`.
 */
export function getToolGroupIcon(
  blocks: readonly ToolFeedBlock[],
  kind: 'tool_group' | 'mcp_run' = 'tool_group',
): string {
  if (kind === 'mcp_run') {
    return TOOL_ICONS.mcp;
  }
  const categories = getGroupCategories(blocks);
  return categories.length > 0
    ? GROUP_KIND_ICONS[categories[0].kind]
    : TOOL_ICONS.default;
}

function kindRank(kind: GroupCategoryKind): number {
  return GROUP_KIND_PRIORITY.indexOf(kind);
}

function getGenImageWeight(block: ToolFeedBlock): number {
  if (block.tool.status === 'running') return 1;
  return extractGeneratedImages(block.tool.content).length;
}

function getCategoryKind(block: ToolFeedBlock): GroupCategoryKind {
  if (isAskToolBlock(block)) return 'ask';
  if (isSkillToolBlock(block)) return 'skill';
  if (isMemoryEditToolBlock(block)) return 'memory';
  const { toolName } = block.tool;
  if (
    toolName === 'edit_notebook' ||
    toolName === 'write_file' ||
    toolName === 'patch_file' ||
    isGroupedFileEditToolBlock(block) ||
    isProjectFileEditToolBlock(block)
  ) {
    return 'edit';
  }
  if (isGenImageToolBlock(block)) return 'image';
  if (isShellRunToolBlock(block)) return 'ran';
  if (EXPLORE_TOOL_NAMES.has(toolName)) return 'explore';
  if (FETCH_TOOL_NAMES.has(toolName)) return 'fetch';
  if (JOB_TOOL_NAMES.has(toolName)) return 'job';
  if (CRON_TOOL_NAMES.has(toolName)) return 'cron';
  return 'other';
}

export function getGroupCategories(
  blocks: readonly ToolFeedBlock[],
): GroupCategory[] {
  const categories: GroupCategory[] = [];
  const byKey = new Map<string, GroupCategory>();
  const editedFiles = new Set<string>();

  for (const block of blocks) {
    if (isToolFailureStatus(block)) {
      continue;
    }
    const server = getMcpServerFromBlock(block);
    const kind: GroupCategoryKind = server ? 'mcp' : getCategoryKind(block);
    const key = server ? `mcp:${server}` : kind;

    let weight = kind === 'image' ? getGenImageWeight(block) : 1;
    if (kind === 'edit') {
      const rawTitle = (block.tool.title || '').trim();
      const filePath =
        block.tool.toolName === 'edit_notebook'
          ? rawTitle.replace(/\s+cell:\d+$/i, '').trim()
          : rawTitle;
      weight = editedFiles.has(filePath) ? 0 : 1;
      editedFiles.add(filePath);
    }
    if (weight === 0) continue;

    let category = byKey.get(key);
    if (!category) {
      category = { key, kind, server: server || undefined, count: 0 };
      byKey.set(key, category);
      categories.push(category);
    }
    category.count += weight;
  }

  return categories.sort((a, b) => kindRank(a.kind) - kindRank(b.kind));
}

function formatCategoryText(category: GroupCategory, lang: 'zh' | 'en'): string {
  const { kind, count, server = '' } = category;
  if (lang === 'en') {
    switch (kind) {
      case 'edit':
        return count === 1 ? 'Edited 1 file' : `Edited ${count} files`;
      case 'ran':
        return count === 1 ? 'Ran 1 command' : `Ran ${count} commands`;
      case 'mcp':
        return count === 1
          ? `Called ${server} 1 time`
          : `Called ${server} ${count} times`;
      case 'image':
        return count === 1 ? 'Generated 1 image' : `Generated ${count} images`;
      case 'skill':
        return count === 1 ? 'Used 1 skill' : `Used ${count} skills`;
      case 'explore':
        return count === 1 ? 'Explored 1 tool' : `Explored ${count} tools`;
      case 'fetch':
        return count === 1 ? 'Fetched 1 url' : `Fetched ${count} urls`;
      case 'ask':
        return count === 1 ? 'Asked user 1 time' : `Asked user ${count} times`;
      case 'memory':
        return count === 1 ? 'Wrote 1 memory' : `Wrote ${count} memories`;
      case 'cron':
        return count === 1 ? 'Managed 1 cron' : `Managed ${count} crons`;
      case 'job':
        return count === 1 ? 'Managed 1 job' : `Managed ${count} jobs`;
      case 'other':
        return count === 1 ? 'Called 1 tool' : `Called ${count} tools`;
    }
  }

  switch (kind) {
    case 'edit':
      return `编辑 ${count} 个文件`;
    case 'ran':
      return `执行 ${count} 条命令`;
    case 'mcp':
      return `调用 ${server} ${count} 次`;
    case 'image':
      return `生成 ${count} 张图片`;
    case 'skill':
      return `使用 ${count} 个技能`;
    case 'explore':
      return `探索 ${count} 个工具`;
    case 'fetch':
      return `抓取 ${count} 个网页`;
    case 'ask':
      return `询问用户 ${count} 次`;
    case 'memory':
      return `写入 ${count} 次记忆`;
    case 'cron':
      return `管理 ${count} 次定时任务`;
    case 'job':
      return `管理 ${count} 次后台任务`;
    case 'other':
      return `调用 ${count} 个工具`;
  }
}

export function formatToolGroupSummaryParts(
  blocks: readonly ToolFeedBlock[],
  lang: 'zh' | 'en',
): string[] {
  const categories = getGroupCategories(blocks);
  if (categories.length === 0) {
    return [lang === 'en' ? 'Called tools' : '调用工具'];
  }
  return categories.map((c) => formatCategoryText(c, lang));
}

export function formatToolGroupSummary(
  blocks: readonly ToolFeedBlock[],
  lang: 'zh' | 'en',
): string {
  const sep = lang === 'en' ? ', ' : '、';
  return formatToolGroupSummaryParts(blocks, lang).join(sep);
}

/**
 * Truncates a tool-group summary at whole category boundaries so narrow
 * terminals never clip mid-word or leave a dangling separator (`、…`).
 * When `totalSteps` is provided and fits, appends the total tool-call count
 * (e.g. ` 等共 18 步` / `, 18 steps total`) so truncated long groups still
 * convey overall scale. Falls back to `…` or character truncation on very
 * narrow widths.
 */
export function formatTruncatedGroupSummary(
  parts: readonly string[],
  maxWidth: number,
  lang: 'zh' | 'en',
  totalSteps?: number,
): string {
  if (parts.length === 0) return '';
  const sep = lang === 'en' ? ', ' : '、';
  const full = parts.join(sep);
  if (displayWidth(full) <= maxWidth) {
    return full;
  }

  if (totalSteps !== undefined && totalSteps > 0) {
    const totalSuffix =
      lang === 'en'
        ? totalSteps === 1
          ? ', 1 step total'
          : `, ${totalSteps} steps total`
        : ` 等共 ${totalSteps} 步`;
    for (let count = parts.length - 1; count >= 1; count--) {
      const candidate = `${parts.slice(0, count).join(sep)}${totalSuffix}`;
      if (displayWidth(candidate) <= maxWidth) {
        return candidate;
      }
    }
  }

  for (let count = parts.length - 1; count >= 1; count--) {
    const candidate = `${parts.slice(0, count).join(sep)}…`;
    if (displayWidth(candidate) <= maxWidth) {
      return candidate;
    }
  }

  const truncated = truncateEnd(parts[0], maxWidth);
  return truncated !== parts[0] ? truncated.replace(/\s+…$/, '…') : truncated;
}

export function formatMcpRunSummary(
  server: string,
  count: number,
  lang: 'zh' | 'en',
): string {
  if (lang === 'en') {
    return count === 1
      ? `Called ${server} 1 time`
      : `Called ${server} ${count} times`;
  }
  return `调用 ${server} ${count} 次`;
}
