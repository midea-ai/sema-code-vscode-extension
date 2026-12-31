import { t } from '../../i18n/index.js';
import type { ToolBlock, ToolPermissionRequest } from '../../session/types.js';
import { formatExpandHintSuffix } from '../expandHint.js';
import { resolveLocalFileUrl } from '../fileLinks.js';
import {
  collapseToSingleLine,
  displayWidth,
  truncateEnd,
} from '../terminalText.js';
import {
  TOOL_ICONS,
  formatErrorBody,
  formatToolPascalName,
  getToolFailedVerb,
} from './helpers.js';
import type {
  RenderBodyLine,
  RenderBodyView,
  RenderContext,
  ToolHeaderView,
  ToolRenderer,
} from './types.js';

const COLLAPSED_OUTPUT_LINES = 4;
const EXPANDED_OUTPUT_LINES = 80;

function resolveSkillFilePath(summary?: string): string | undefined {
  if (!summary) return undefined;
  const trimmed = summary.trim();
  return /SKILL\.md$/i.test(trimmed) ? trimmed : undefined;
}

function formatGenericOutput(
  content: string | Record<string, unknown>,
  summary: string | undefined,
  ctx: RenderContext,
  maxLines: number,
  contentColor: 'subtle' | 'muted' | 'secondary' = 'subtle',
): RenderBodyView | null {
  const text =
    typeof content === 'string'
      ? content
      : content && Object.keys(content).length > 0
        ? JSON.stringify(content, null, 2)
        : '';

  const contentLines = text
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);
  const summaryText = summary?.trim() ? collapseToSingleLine(summary) : '';
  const hasSummary = summaryText.length > 0;
  const totalLines = (hasSummary ? 1 : 0) + contentLines.length;
  if (totalLines === 0) return null;

  const maxWidth = Math.max(20, ctx.terminalWidth - 4);
  const lines: RenderBodyLine[] = [];
  let remainingBudget = maxLines;

  if (hasSummary && remainingBudget > 0) {
    const displaySummary = ctx.expanded
      ? summaryText
      : truncateEnd(summaryText, maxWidth);
    lines.push({
      wrap: ctx.expanded ? 'wrap' : 'truncate-end',
      spans: [{ text: displaySummary, color: contentColor }],
    });
    remainingBudget -= 1;
  }

  const visibleContent = contentLines.slice(0, Math.max(0, remainingBudget));
  for (const line of visibleContent) {
    lines.push({
      wrap: ctx.expanded ? 'wrap' : 'truncate-end',
      spans: [
        {
          text: ctx.expanded ? line : truncateEnd(line, maxWidth),
          color: contentColor,
        },
      ],
    });
  }

  const omitted = totalLines - lines.length;

  return {
    lines,
    totalLines,
    truncated: omitted > 0,
    ...(omitted > 0
      ? {
          truncationHint: {
            position: 'bottom' as const,
            text: `${t(ctx.lang, 'tool.moreLines', { count: omitted })}${formatExpandHintSuffix(ctx.expanded, ctx)}`,
          },
        }
      : {}),
  };
}

function getPubHeaderMeta(
  block: ToolBlock,
  ctx: RenderContext,
): { icon: string; action: string; target?: string; targetHref?: string } {
  const { toolName, status, title, summary } = block;
  const cleanTitle = collapseToSingleLine(title || '');

  if (status === 'denied') {
    return {
      icon: TOOL_ICONS.denied,
      action: t(ctx.lang, 'tool.permissionRefused'),
      target: cleanTitle || undefined,
    };
  }

  if (status === 'error') {
    return {
      icon: TOOL_ICONS.error,
      action: getToolFailedVerb(toolName, ctx.lang),
      target: cleanTitle && cleanTitle !== toolName ? cleanTitle : undefined,
    };
  }

  switch (toolName) {
    case 'fetch_url':
      return {
        icon: TOOL_ICONS.fetch,
        action:
          status === 'running'
            ? t(ctx.lang, 'tool.fetching')
            : status === 'interrupted'
              ? t(ctx.lang, 'tool.fetchInterrupted')
              : t(ctx.lang, 'tool.fetched'),
        target: cleanTitle || undefined,
      };
    case 'skill': {
      const skillPath = resolveSkillFilePath(summary);
      return {
        icon: TOOL_ICONS.skill,
        action: t(ctx.lang, 'tool.skill'),
        target: cleanTitle || undefined,
        targetHref: skillPath
          ? resolveLocalFileUrl(skillPath, ctx.workingDir, () => true) ??
            undefined
          : undefined,
      };
    }
    case 'pick_option':
    case 'ask_form':
      return {
        icon: TOOL_ICONS.ask,
        action: t(ctx.lang, 'tool.ask'),
      };
    case 'create_cron':
      return {
        icon: TOOL_ICONS.cron,
        action: t(ctx.lang, 'tool.cronCreate'),
        target: cleanTitle || undefined,
      };
    case 'delete_cron':
      return {
        icon: TOOL_ICONS.cron,
        action: t(ctx.lang, 'tool.cronDelete'),
        target: cleanTitle || undefined,
      };
    case 'list_crons':
      return {
        icon: TOOL_ICONS.cron,
        action: t(ctx.lang, 'tool.cronList'),
        target: cleanTitle || undefined,
      };
    default: {
      const name = formatToolPascalName(toolName);
      return {
        icon: TOOL_ICONS.default,
        action:
          status === 'running'
            ? t(ctx.lang, 'tool.calling', { name })
            : status === 'interrupted'
              ? t(ctx.lang, 'tool.callInterrupted', { name })
              : t(ctx.lang, 'tool.called', { name }),
        target: cleanTitle && cleanTitle !== toolName ? cleanTitle : undefined,
      };
    }
  }
}

export const defaultToolRenderer: ToolRenderer = {
  id: 'default',
  priority: -100,
  match: () => true,

  renderHeader(block: ToolBlock, ctx: RenderContext): ToolHeaderView {
    const meta = getPubHeaderMeta(block, ctx);
    const overhead = 3 + displayWidth(meta.action);
    const maxWidth = Math.max(16, ctx.terminalWidth - overhead);

    return {
      icon: meta.icon,
      action: meta.action,
      target: meta.target ? truncateEnd(meta.target, maxWidth) : undefined,
      targetHref: meta.targetHref,
    };
  },

  renderBody(block: ToolBlock, ctx: RenderContext): RenderBodyView | null {
    if (block.status === 'error' || block.status === 'denied') {
      return formatErrorBody(block.content, block.status, ctx);
    }

    // Skill row is always single-line (matching VS Code PubBlock)
    if (block.toolName === 'skill') {
      return null;
    }

    // Interrupted fetch_url shows header only (matching VS Code PubBlock)
    if (block.toolName === 'fetch_url' && block.status === 'interrupted') {
      return null;
    }

    // Matches VS Code PubBlock: collapse to single line when no longer trailing
    const isLast = ctx.isLast ?? false;
    if (block.status !== 'running' && !ctx.expanded && !isLast) {
      return null;
    }

    const isAsk =
      block.toolName === 'pick_option' || block.toolName === 'ask_form';
    const hasContent =
      typeof block.content === 'string'
        ? block.content.trim().length > 0
        : Boolean(block.content && Object.keys(block.content).length > 0);

    return formatGenericOutput(
      block.content,
      isAsk && hasContent ? undefined : block.summary,
      ctx,
      ctx.expanded ? EXPANDED_OUTPUT_LINES : COLLAPSED_OUTPUT_LINES,
    );
  },

  renderPermissionPreview(
    req: ToolPermissionRequest,
    ctx: RenderContext,
  ): RenderBodyView | null {
    if (req.toolName === 'fetch_url' && req.title.trim()) {
      return {
        lines: [
          {
            wrap: 'wrap',
            spans: [{ text: req.title.trim(), color: 'secondary' }],
          },
        ],
      };
    }
    return formatGenericOutput(
      req.content,
      undefined,
      { ...ctx, expanded: true },
      8,
      req.toolName === 'skill' ? 'secondary' : 'muted',
    );
  },
};
