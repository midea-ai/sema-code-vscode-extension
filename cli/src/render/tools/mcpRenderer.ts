import { t } from '../../i18n/index.js';
import type { ToolBlock, ToolPermissionRequest } from '../../session/types.js';
import { formatExpandHintSuffix } from '../expandHint.js';
import {
  collapseToSingleLine,
  displayWidth,
  truncateEnd,
} from '../terminalText.js';
import { TOOL_ICONS, formatErrorBody } from './helpers.js';
import type {
  RenderBodyLine,
  RenderBodyView,
  RenderContext,
  ToolHeaderView,
  ToolRenderer,
} from './types.js';

const COLLAPSED_OUTPUT_LINES = 4;
const EXPANDED_OUTPUT_LINES = 80;

export function parseMcpToolName(
  toolName: string,
): { server: string; tool: string } | null {
  if (!toolName.startsWith('mcp__')) return null;
  const parts = toolName.split('__');
  if (parts.length < 3 || !parts[1]) return null;
  return { server: parts[1], tool: parts.slice(2).join('__') };
}

function formatParamsLines(
  params: string,
  maxWidth: number,
  expanded: boolean,
): RenderBodyLine[] {
  const trimmed = params.trim();
  if (!trimmed) return [];
  const rawLines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (expanded) {
    return rawLines.map((line) => ({
      wrap: 'wrap' as const,
      spans: [{ text: line, color: 'subtle' as const }],
    }));
  }
  const visible = rawLines.slice(0, 2);
  return visible.map((line, idx) => {
    const suffix = idx === visible.length - 1 && rawLines.length > 2 ? '…' : '';
    return {
      wrap: 'truncate-end' as const,
      spans: [
        {
          text: truncateEnd(`${line}${suffix}`, maxWidth),
          color: 'subtle' as const,
        },
      ],
    };
  });
}

function formatMcpOutput(
  content: string | Record<string, unknown>,
  summary: string | undefined,
  params: string | undefined,
  ctx: RenderContext,
  maxLines: number,
  contentColor: 'subtle' | 'muted' | 'secondary' = 'subtle',
): RenderBodyView | null {
  const maxWidth = Math.max(20, ctx.terminalWidth - 4);
  const paramLines = params
    ? formatParamsLines(params, maxWidth, ctx.expanded)
    : [];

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
  const totalOutputLines = (hasSummary ? 1 : 0) + contentLines.length;

  if (paramLines.length === 0 && totalOutputLines === 0) {
    return null;
  }

  const outputLines: RenderBodyLine[] = [];
  let remainingBudget = maxLines;
  if (hasSummary && remainingBudget > 0) {
    const displaySummary = ctx.expanded
      ? summaryText
      : truncateEnd(summaryText, maxWidth);
    outputLines.push({
      wrap: ctx.expanded ? 'wrap' : 'truncate-end',
      spans: [{ text: displaySummary, color: contentColor }],
    });
    remainingBudget -= 1;
  }

  const visibleContent = contentLines.slice(0, Math.max(0, remainingBudget));
  for (const line of visibleContent) {
    outputLines.push({
      wrap: ctx.expanded ? 'wrap' : 'truncate-end',
      spans: [
        {
          text: ctx.expanded ? line : truncateEnd(line, maxWidth),
          color: contentColor,
        },
      ],
    });
  }

  const omitted = totalOutputLines - outputLines.length;
  const lines = [...paramLines, ...outputLines];

  return {
    lines,
    totalLines: totalOutputLines,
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

export const mcpToolRenderer: ToolRenderer = {
  id: 'mcp',
  priority: 12,
  match: (toolName) => parseMcpToolName(toolName) !== null,

  renderHeader(block: ToolBlock, ctx: RenderContext): ToolHeaderView {
    const parsed = parseMcpToolName(block.toolName);
    const server = parsed?.server || 'mcp';
    const action =
      block.status === 'error'
        ? t(ctx.lang, 'tool.failed.call', { name: server })
        : block.status === 'denied'
          ? t(ctx.lang, 'tool.permissionRefused')
          : block.status === 'running'
            ? t(ctx.lang, 'tool.calling', { name: server })
            : block.status === 'interrupted'
              ? t(ctx.lang, 'tool.callInterrupted', { name: server })
              : t(ctx.lang, 'tool.called', { name: server });

    // Matches VS Code PubBlock / McpItemBlock: header shows only tool name; params live in body
    const rawTarget = parsed?.tool || collapseToSingleLine(block.title || '');
    const overhead = 3 + displayWidth(action);
    const maxWidth = Math.max(16, ctx.terminalWidth - overhead);

    return {
      icon: TOOL_ICONS.mcp,
      action,
      target: rawTarget ? truncateEnd(rawTarget, maxWidth) : undefined,
    };
  },

  renderBody(block: ToolBlock, ctx: RenderContext): RenderBodyView | null {
    if (block.status === 'error' || block.status === 'denied') {
      return formatErrorBody(block.content, block.status, ctx);
    }

    const parsed = parseMcpToolName(block.toolName);
    const rawTitle = (block.title || '').trim();
    const params =
      rawTitle &&
      rawTitle !== parsed?.tool &&
      rawTitle !== block.toolName &&
      rawTitle !== `${parsed?.server}/${parsed?.tool}`
        ? rawTitle
        : undefined;

    if (block.status === 'running') {
      const maxWidth = Math.max(20, ctx.terminalWidth - 4);
      const paramLines = params ? formatParamsLines(params, maxWidth, ctx.expanded) : [];
      return {
        lines: [
          ...paramLines,
          {
            wrap: 'truncate-end',
            spans: [
              {
                text:
                  ctx.lang === 'en' ? 'Calling MCP tool…' : '正在调用 MCP 工具…',
                color: 'subtle',
              },
            ],
          },
        ],
      };
    }

    // Matches VS Code PubBlock: collapse to single line when no longer trailing
    const isLast = ctx.isLast ?? false;
    if (!ctx.expanded && !isLast) {
      return null;
    }

    return formatMcpOutput(
      block.content,
      block.summary,
      params,
      ctx,
      ctx.expanded ? EXPANDED_OUTPUT_LINES : COLLAPSED_OUTPUT_LINES,
    );
  },

  renderPermissionPreview(
    req: ToolPermissionRequest,
    ctx: RenderContext,
  ): RenderBodyView | null {
    // Permission preview: JSON content only, in body color
    return formatMcpOutput(
      req.content,
      undefined,
      undefined,
      { ...ctx, expanded: true },
      8,
      'secondary',
    );
  },
};
