import { t } from '../../i18n/index.js';
import type { ToolBlock, ToolPermissionRequest } from '../../session/types.js';
import {
  countDiffChanges,
  formatDiffBody,
  isDiffContent,
  stringToDiffContent,
  type DiffContent,
} from '../diff.js';
import { resolveLocalFileUrl } from '../fileLinks.js';
import {
  displayWidth,
  formatDisplayPath,
  truncatePathKeepTail,
} from '../terminalText.js';
import { TOOL_ICONS, formatErrorBody } from './helpers.js';
import type {
  RenderBodyView,
  RenderContext,
  ToolBadge,
  ToolHeaderView,
  ToolRenderer,
} from './types.js';

const COLLAPSED_DIFF_LINES = 14;
const EXPANDED_DIFF_LINES = 200;

function parseNotebookTitle(
  title: string,
  summary?: string,
): { filePath: string; cellNum?: number } {
  const titleCellMatch = (title || '').match(/^(.*?)\s+cell:(\d+)$/i);
  if (titleCellMatch) {
    return {
      filePath: titleCellMatch[1].trim(),
      cellNum: Number.parseInt(titleCellMatch[2], 10),
    };
  }
  const summaryCellMatch = (summary || '').match(/cell[:\s]+(\d+)/i);
  return {
    filePath: (title || '').trim(),
    cellNum: summaryCellMatch
      ? Number.parseInt(summaryCellMatch[1], 10)
      : undefined,
  };
}

function resolveNotebookDiff(content: unknown): DiffContent | null {
  if (isDiffContent(content)) return content;
  if (typeof content === 'string' && content.trim()) {
    return stringToDiffContent(content);
  }
  return null;
}

function buildDiffBadges(diff: DiffContent | null): ToolBadge[] {
  if (!diff) return [];
  const { addedCount, removedCount } = countDiffChanges(diff);
  const badges: ToolBadge[] = [];
  if (addedCount > 0) badges.push({ text: `+${addedCount}`, tone: 'diffAdd' });
  if (removedCount > 0) {
    badges.push({ text: `-${removedCount}`, tone: 'diffRemove' });
  }
  return badges;
}

export const notebookEditToolRenderer: ToolRenderer = {
  id: 'notebook-edit',
  priority: 12,
  match: (toolName) => toolName === 'edit_notebook',

  renderHeader(block: ToolBlock, ctx: RenderContext): ToolHeaderView {
    const action =
      block.status === 'error'
        ? t(ctx.lang, 'tool.failed.edit')
        : block.status === 'denied'
          ? t(ctx.lang, 'tool.permissionRefused')
          : block.status === 'running'
            ? t(ctx.lang, 'tool.editing')
            : t(ctx.lang, 'tool.edited');

    const { filePath, cellNum } = parseNotebookTitle(block.title, block.summary);
    const prettyPath = formatDisplayPath(filePath, ctx.workingDir);
    const suffix = cellNum !== undefined ? `cell:${cellNum}` : 'cell:0';
    const diff = resolveNotebookDiff(block.content);
    const badges = buildDiffBadges(diff);
    const badgesWidth = badges.reduce(
      (sum, b) => sum + 2 + displayWidth(b.text),
      0,
    );
    const overhead = 4 + displayWidth(action) + displayWidth(suffix) + badgesWidth;
    const maxWidth = Math.max(14, ctx.terminalWidth - overhead);
    const target = truncatePathKeepTail(prettyPath, maxWidth);
    const targetHref =
      resolveLocalFileUrl(filePath, ctx.workingDir, () => true) ?? undefined;

    return {
      icon: TOOL_ICONS.edit,
      action,
      target: target || undefined,
      targetHref,
      suffix: target ? suffix : undefined,
      badges: badges.length > 0 ? badges : undefined,
    };
  },

  renderBody(block: ToolBlock, ctx: RenderContext): RenderBodyView | null {
    if (block.status === 'error' || block.status === 'denied') {
      return formatErrorBody(block.content, block.status, ctx);
    }

    const diff = resolveNotebookDiff(block.content);
    if (!diff) return null;

    const inLastTurn = ctx.inLastTurn ?? true;
    if (!ctx.expanded && !inLastTurn) {
      return null;
    }

    return formatDiffBody(diff, {
      maxLines: ctx.expanded ? EXPANDED_DIFF_LINES : COLLAPSED_DIFF_LINES,
      terminalWidth: ctx.terminalWidth,
      lang: ctx.lang,
      expanded: ctx.expanded,
      expandLevel: ctx.expandLevel,
      hasToolGroups: ctx.hasToolGroups,
      language: 'python',
    });
  },

  renderPermissionPreview(
    req: ToolPermissionRequest,
    ctx: RenderContext,
  ): RenderBodyView | null {
    const diff = resolveNotebookDiff(req.content);
    if (!diff) return null;
    return formatDiffBody(diff, {
      maxLines: 20,
      terminalWidth: Math.max(40, ctx.terminalWidth - 4),
      lang: ctx.lang,
      expanded: true,
      language: 'python',
    });
  },
};
