import type { ToolBlock, ToolPermissionRequest } from '../../session/types.js';
import {
  countDiffChanges,
  formatDiffBody,
  isDiffContent,
  stringToDiffContent,
  type DiffContent,
} from '../diff.js';
import { formatDisplayPath, truncatePathKeepTail } from '../terminalText.js';
import type {
  RenderBodyView,
  RenderContext,
  ToolBadge,
  ToolHeaderView,
  ToolRenderer,
} from './types.js';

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
    const { filePath, cellNum } = parseNotebookTitle(block.title, block.summary);
    const prettyPath = formatDisplayPath(filePath, ctx.workingDir);
    const cellSuffix = cellNum !== undefined ? ` cell:${cellNum}` : '';
    const maxWidth = Math.max(18, ctx.terminalWidth - 28 - cellSuffix.length);
    const target = `${truncatePathKeepTail(prettyPath, maxWidth)}${cellSuffix}`;
    const diff = resolveNotebookDiff(block.content);
    const badges = buildDiffBadges(diff);

    return {
      action: 'Notebook',
      target,
      badges: badges.length > 0 ? badges : undefined,
    };
  },

  renderBody(block: ToolBlock, ctx: RenderContext): RenderBodyView | null {
    if (block.status === 'error' || block.status === 'denied') {
      const text =
        typeof block.content === 'string'
          ? block.content
          : JSON.stringify(block.content);
      return {
        lines: text
          .split(/\r?\n/)
          .slice(0, ctx.expanded ? 60 : 8)
          .map((line) => ({
            spans: [
              {
                text: line,
                color: block.status === 'error' ? 'error' : 'warning',
              },
            ],
          })),
      };
    }

    const diff = resolveNotebookDiff(block.content);
    if (!diff) return null;

    return formatDiffBody(diff, {
      maxLines: ctx.expanded ? 200 : 25,
      terminalWidth: ctx.terminalWidth,
      lang: ctx.lang,
      expanded: ctx.expanded,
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
    });
  },
};
