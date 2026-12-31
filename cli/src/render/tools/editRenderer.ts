import { t } from '../../i18n/index.js';
import type { ToolBlock, ToolPermissionRequest } from '../../session/types.js';
import {
  countDiffChanges,
  formatDiffBody,
  isDiffContent,
  stringToDiffContent,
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

const EDIT_TOOLS = new Set(['patch_file', 'write_file']);
const COLLAPSED_DIFF_LINES = 14;
const EXPANDED_DIFF_LINES = 200;

function buildDiffBadges(content: unknown): ToolBadge[] {
  if (!isDiffContent(content)) return [];
  const { addedCount, removedCount } = countDiffChanges(content);
  const badges: ToolBadge[] = [];
  if (addedCount > 0) badges.push({ text: `+${addedCount}`, tone: 'diffAdd' });
  if (removedCount > 0) {
    badges.push({ text: `-${removedCount}`, tone: 'diffRemove' });
  }
  return badges;
}

export const editToolRenderer: ToolRenderer = {
  id: 'edit',
  priority: 10,
  match: (toolName) => EDIT_TOOLS.has(toolName),

  renderHeader(block: ToolBlock, ctx: RenderContext): ToolHeaderView {
    const isWrite = block.toolName === 'write_file';
    const action =
      block.status === 'error'
        ? t(ctx.lang, 'tool.failed.edit')
        : block.status === 'denied'
          ? t(ctx.lang, 'tool.permissionRefused')
          : block.status === 'running'
            ? t(ctx.lang, isWrite ? 'tool.writing' : 'tool.editing')
            : t(ctx.lang, isWrite ? 'tool.wrote' : 'tool.edited');

    const badges = buildDiffBadges(block.content);
    const badgesWidth = badges.reduce(
      (sum, b) => sum + 2 + displayWidth(b.text),
      0,
    );
    const rawPath = formatDisplayPath(block.title, ctx.workingDir);
    const overhead = 3 + displayWidth(action) + badgesWidth;
    const maxTargetWidth = Math.max(16, ctx.terminalWidth - overhead);
    const target = truncatePathKeepTail(rawPath, maxTargetWidth);
    const targetHref =
      resolveLocalFileUrl(block.title, ctx.workingDir, () => true) ?? undefined;

    return {
      icon: TOOL_ICONS.edit,
      action,
      target: target || undefined,
      targetHref,
      badges: badges.length > 0 ? badges : undefined,
    };
  },

  renderBody(block: ToolBlock, ctx: RenderContext): RenderBodyView | null {
    if (block.status === 'error' || block.status === 'denied') {
      return formatErrorBody(block.content, block.status, ctx);
    }

    if (isDiffContent(block.content)) {
      const inLastTurn = ctx.inLastTurn ?? true;
      if (!ctx.expanded && !inLastTurn) {
        return null;
      }
      return formatDiffBody(block.content, {
        maxLines: ctx.expanded ? EXPANDED_DIFF_LINES : COLLAPSED_DIFF_LINES,
        terminalWidth: ctx.terminalWidth,
        lang: ctx.lang,
        expanded: ctx.expanded,
        expandLevel: ctx.expandLevel,
        hasToolGroups: ctx.hasToolGroups,
        filePath: block.title,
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
    // Permission preview shows the full diff so reviewers see every change
    return formatDiffBody(diff, {
      maxLines: Number.POSITIVE_INFINITY,
      terminalWidth: Math.max(40, ctx.terminalWidth - 4),
      lang: ctx.lang,
      expanded: true,
      filePath: req.title,
    });
  },
};
