import type { FeedBlock, ToolFeedBlock } from '../session/types.js';
import { parseMcpToolName } from './tools/mcpRenderer.js';

export type FeedRenderItem =
  | {
      readonly kind: 'block';
      readonly id: string;
      readonly block: FeedBlock;
    }
  | {
      readonly kind: 'explore_group';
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
}

const EXPLORE_TOOL_NAMES = new Set([
  'view_file',
  'search_files',
  'search_content',
]);

const POSIX_TEMP_PATH_RE = /^(?:\/private)?\/(?:tmp|var\/tmp|var\/folders)\//;
const WIN_TEMP_PATH_RE = /[\\/]AppData[\\/]Local[\\/]Temp[\\/]/i;

export function isMemoryEditToolBlock(block: ToolFeedBlock): boolean {
  const { toolName, title } = block.tool;
  if (toolName !== 'write_file' && toolName !== 'patch_file') return false;
  const segments = (title || '').trim().split(/[/\\]/).filter(Boolean);
  if (segments.length < 2) return false;
  const fileName = segments[segments.length - 1];
  const parentDir = segments[segments.length - 2];
  return /\.md$/i.test(fileName) && parentDir === 'memory';
}

export function isTempEditToolBlock(block: ToolFeedBlock): boolean {
  const { toolName, title } = block.tool;
  if (toolName !== 'write_file' && toolName !== 'patch_file') return false;
  const filePath = (title || '').trim();
  return POSIX_TEMP_PATH_RE.test(filePath) || WIN_TEMP_PATH_RE.test(filePath);
}

export function isFoldedEditToolBlock(block: ToolFeedBlock): boolean {
  return isMemoryEditToolBlock(block) || isTempEditToolBlock(block);
}

export function isExploreToolBlock(block: FeedBlock): boolean {
  if (block.kind !== 'tool') return false;
  const { status, toolName } = block.tool;
  if (status === 'error' || status === 'denied' || status === 'interrupted') {
    return false;
  }
  return EXPLORE_TOOL_NAMES.has(toolName) || isFoldedEditToolBlock(block);
}

export function getMcpServerFromBlock(block: FeedBlock): string | null {
  if (block.kind !== 'tool') return null;
  const { status, toolName } = block.tool;
  if (status === 'error' || status === 'denied' || status === 'interrupted') {
    return null;
  }
  return parseMcpToolName(toolName)?.server ?? null;
}

function flushExploreRun(
  out: FeedRenderItem[],
  run: ToolFeedBlock[],
  closed: boolean,
): void {
  if (run.length === 0) return;

  const last = run[run.length - 1];
  const keepTail =
    (!closed || last.tool.status === 'running') && !isFoldedEditToolBlock(last);
  const head = keepTail ? run.slice(0, -1) : run;

  if (head.length >= 2 || head.some((b) => isFoldedEditToolBlock(b))) {
    out.push({
      kind: 'explore_group',
      id: `explore-${head[0].id}`,
      blocks: head,
    });
  } else {
    for (const block of head) {
      out.push({ kind: 'block', id: block.id, block });
    }
  }

  if (keepTail) {
    out.push({ kind: 'block', id: last.id, block: last });
  }
}

function flushMcpRun(
  out: FeedRenderItem[],
  server: string,
  run: ToolFeedBlock[],
  closed: boolean,
): void {
  if (run.length === 0) return;

  const last = run[run.length - 1];
  const keepTail = !closed || last.tool.status === 'running';
  const head = keepTail ? run.slice(0, -1) : run;

  if (head.length >= 2) {
    out.push({
      kind: 'mcp_run',
      id: `mcp-run-${head[0].id}`,
      server,
      blocks: head,
    });
  } else {
    for (const block of head) {
      out.push({ kind: 'block', id: block.id, block });
    }
  }

  if (keepTail) {
    out.push({ kind: 'block', id: last.id, block: last });
  }
}

/**
 * Groups consecutive exploration tools (`view_file` / `search_files` / `search_content`
 * and memory/temp file writes) as well as consecutive same-server MCP tool calls.
 */
export function groupFeedBlocks(
  blocks: readonly FeedBlock[],
  options: GroupFeedBlocksOptions = {},
): FeedRenderItem[] {
  const out: FeedRenderItem[] = [];
  let exploreRun: ToolFeedBlock[] = [];
  let mcpRun: ToolFeedBlock[] = [];
  let mcpServer = '';

  const flushAll = (closed: boolean) => {
    flushExploreRun(out, exploreRun, closed);
    exploreRun = [];
    flushMcpRun(out, mcpServer, mcpRun, closed);
    mcpRun = [];
    mcpServer = '';
  };

  for (const block of blocks) {
    if (block.kind === 'tool' && isExploreToolBlock(block)) {
      if (mcpRun.length > 0) {
        flushMcpRun(out, mcpServer, mcpRun, true);
        mcpRun = [];
        mcpServer = '';
      }
      exploreRun.push(block);
      continue;
    }

    const server = getMcpServerFromBlock(block);
    if (server && block.kind === 'tool') {
      if (exploreRun.length > 0) {
        flushExploreRun(out, exploreRun, true);
        exploreRun = [];
      }
      if (mcpRun.length > 0 && mcpServer !== server) {
        flushMcpRun(out, mcpServer, mcpRun, true);
        mcpRun = [];
      }
      mcpServer = server;
      mcpRun.push(block);
      continue;
    }

    // Any other block closes preceding runs
    flushAll(true);
    out.push({ kind: 'block', id: block.id, block });
  }

  flushAll(Boolean(options.tailClosed));
  return out;
}

/**
 * Splits `committedBlocks` into an append-only `settled` prefix (safe for Ink
 * `<Static>`) and a `trailingOpen` suffix containing any still-open exploration
 * or MCP run while `isProcessing` is true.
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
  const last = committedBlocks[committedBlocks.length - 1];

  if (isExploreToolBlock(last)) {
    while (splitIdx > 0 && isExploreToolBlock(committedBlocks[splitIdx - 1])) {
      splitIdx -= 1;
    }
  } else {
    const server = getMcpServerFromBlock(last);
    if (server) {
      while (
        splitIdx > 0 &&
        getMcpServerFromBlock(committedBlocks[splitIdx - 1]) === server
      ) {
        splitIdx -= 1;
      }
    }
  }

  if (splitIdx === committedBlocks.length) {
    return { settled: committedBlocks, trailingOpen: [] };
  }

  return {
    settled: committedBlocks.slice(0, splitIdx),
    trailingOpen: committedBlocks.slice(splitIdx),
  };
}

export function formatExploreGroupSummary(
  blocks: readonly ToolFeedBlock[],
  lang: 'zh' | 'en',
): string {
  let readCount = 0;
  let searchCount = 0;
  let foldedEditCount = 0;

  for (const b of blocks) {
    if (b.tool.toolName === 'view_file') {
      readCount += 1;
    } else if (
      b.tool.toolName === 'search_files' ||
      b.tool.toolName === 'search_content'
    ) {
      searchCount += 1;
    } else if (isFoldedEditToolBlock(b)) {
      foldedEditCount += 1;
    }
  }

  const parts: string[] = [];
  if (lang === 'en') {
    if (readCount > 0) {
      parts.push(`${readCount} ${readCount === 1 ? 'file' : 'files'}`);
    }
    if (searchCount > 0) {
      parts.push(`${searchCount} ${searchCount === 1 ? 'search' : 'searches'}`);
    }
    if (foldedEditCount > 0) {
      parts.push(
        `${foldedEditCount} ${foldedEditCount === 1 ? 'note' : 'notes'}`,
      );
    }
    return parts.length > 0 ? `Explored ${parts.join(', ')}` : `Explored ${blocks.length} items`;
  }

  if (readCount > 0) parts.push(`${readCount} 个文件`);
  if (searchCount > 0) parts.push(`${searchCount} 次搜索`);
  if (foldedEditCount > 0) parts.push(`${foldedEditCount} 个记忆/临时文件`);
  return parts.length > 0 ? `探索了 ${parts.join('，')}` : `探索了 ${blocks.length} 项`;
}

export function formatMcpRunSummary(
  server: string,
  count: number,
  lang: 'zh' | 'en',
): string {
  if (lang === 'en') {
    return `Called ${server} ${count} times`;
  }
  return `调用了 ${server} ${count} 次`;
}
