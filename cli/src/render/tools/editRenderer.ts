import type { ToolBlock, ToolPermissionRequest } from '../../session/types.js';
import {
  countDiffChanges,
  formatDiffBody,
  isDiffContent,
  stringToDiffContent,
} from '../diff.js';
import { formatDisplayPath, truncatePathKeepTail } from '../terminalText.js';
import type {
  RenderBodyView,
  RenderContext,
  ToolBadge,
  ToolHeaderView,
  ToolRenderer,
} from './types.js';

const EDIT_TOOLS = new Set(['patch_file', 'write_file']);

function buildDiffBadges(content: unknown): ToolBadge[] {
  if (!isDiffContent(content)) return [];
  const { addedCount, removedCount } = countDiffChanges(content);
  const badges: ToolBadge[] = [];
  if (addedCount > 0) badges.push({ text: `+${addedCount}`, tone: 'diffAdd' });
  if (removedCount > 0)
    badges.push({ text: `-${removedCount}`, tone: 'diffRemove' });
  return badges;
}

export const editToolRenderer: ToolRenderer = {
  id: 'edit',
  priority: 10,
  match: (toolName) => EDIT_TOOLS.has(toolName),

  renderHeader(block: ToolBlock, ctx: RenderContext): ToolHeaderView {
    const action = block.toolName === 'write_file' ? 'Write' : 'Edit';
    const rawPath = formatDisplayPath(block.title, ctx.workingDir);
    const maxTargetWidth = Math.max(20, ctx.terminalWidth - 28);
    const target = truncatePathKeepTail(rawPath, maxTargetWidth);
    const badges = buildDiffBadges(block.content);

    return {
      action,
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
          .slice(0, 8)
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

    if (isDiffContent(block.content)) {
      return formatDiffBody(block.content, {
        maxLines: ctx.expanded ? 200 : 25,
        terminalWidth: ctx.terminalWidth,
        lang: ctx.lang,
        expanded: ctx.expanded,
      });
    }

    return null;
  },

  renderPermissionPreview(
    req: ToolPermissionRequest,
    ctx: RenderContext,
  ): RenderBodyView | null {
    const diff = isDiffContent(req.content)
      ? req.content
      : typeof req.content === 'string' && req.content.trim()
        ? stringToDiffContent(req.content)
        : null;

    if (!diff) return null;
    return formatDiffBody(diff, {
      maxLines: 20,
      terminalWidth: Math.max(40, ctx.terminalWidth - 4),
      lang: ctx.lang,
      expanded: true,
    });
  },
};
