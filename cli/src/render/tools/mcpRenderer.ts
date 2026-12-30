import type { ToolBlock, ToolPermissionRequest } from '../../session/types.js';
import { formatExpandHintSuffix } from '../expandHint.js';
import { collapseToSingleLine, truncateEnd } from '../terminalText.js';
import type {
  RenderBodyView,
  RenderContext,
  ToolHeaderView,
  ToolRenderer,
} from './types.js';

export function parseMcpToolName(
  toolName: string,
): { server: string; tool: string } | null {
  if (!toolName.startsWith('mcp__')) return null;
  const parts = toolName.split('__');
  if (parts.length < 3 || !parts[1]) return null;
  return { server: parts[1], tool: parts.slice(2).join('__') };
}

function formatMcpContent(
  content: string | Record<string, unknown>,
  maxLines: number,
  maxWidth: number,
  color: 'error' | 'warning' | 'muted',
  lang: 'zh' | 'en',
  expanded: boolean,
): RenderBodyView | null {
  const text =
    typeof content === 'string'
      ? content
      : content && Object.keys(content).length > 0
        ? JSON.stringify(content, null, 2)
        : '';

  const rawLines = text
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);
  if (rawLines.length === 0) return null;

  const visible = rawLines.slice(0, maxLines);
  const omitted = rawLines.length - visible.length;
  const expandHint = formatExpandHintSuffix(expanded);

  return {
    lines: visible.map((line) => ({
      spans: [{ text: truncateEnd(line, maxWidth), color }],
    })),
    totalLines: rawLines.length,
    truncated: omitted > 0,
    ...(omitted > 0
      ? {
          truncationHint: {
            position: 'bottom' as const,
            text:
              lang === 'en'
                ? `… +${omitted} lines${expandHint}`
                : `… 还有 ${omitted} 行${expandHint}`,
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
    const maxWidth = Math.max(20, ctx.terminalWidth - 22);
    if (!parsed) {
      return {
        action: 'MCP',
        target: truncateEnd(collapseToSingleLine(block.title || block.toolName), maxWidth),
      };
    }

    const cleanTitle = collapseToSingleLine(block.title || '');
    const titleAddsInfo =
      cleanTitle.length > 0 &&
      cleanTitle !== parsed.tool &&
      cleanTitle !== block.toolName &&
      cleanTitle !== `${parsed.server}/${parsed.tool}`;

    const target = titleAddsInfo
      ? `${parsed.server} / ${parsed.tool} · ${cleanTitle}`
      : `${parsed.server} / ${parsed.tool}`;

    return {
      action: 'MCP',
      target: truncateEnd(target, maxWidth),
    };
  },

  renderBody(block: ToolBlock, ctx: RenderContext): RenderBodyView | null {
    const maxWidth = Math.max(20, ctx.terminalWidth - 8);
    if (block.status === 'error') {
      return formatMcpContent(
        block.content,
        ctx.expanded ? 60 : 8,
        maxWidth,
        'error',
        ctx.lang,
        ctx.expanded,
      );
    }
    if (block.status === 'denied' || block.status === 'interrupted') {
      return formatMcpContent(
        block.content,
        ctx.expanded ? 40 : 4,
        maxWidth,
        'warning',
        ctx.lang,
        ctx.expanded,
      );
    }

    if (block.status === 'running') {
      return {
        lines: [
          {
            spans: [
              {
                text: ctx.lang === 'en' ? 'Calling MCP tool…' : '正在调用 MCP 工具…',
                color: 'muted',
                dim: true,
              },
            ],
          },
        ],
      };
    }

    if (ctx.expanded) {
      const full = formatMcpContent(
        block.content,
        60,
        maxWidth,
        'muted',
        ctx.lang,
        true,
      );
      if (full) return full;
    }

    if (block.summary) {
      return {
        lines: [
          {
            spans: [
              {
                text: truncateEnd(collapseToSingleLine(block.summary), maxWidth),
                color: 'muted',
              },
            ],
          },
        ],
      };
    }

    return formatMcpContent(
      block.content,
      3,
      maxWidth,
      'muted',
      ctx.lang,
      ctx.expanded,
    );
  },

  renderPermissionPreview(
    req: ToolPermissionRequest,
    ctx: RenderContext,
  ): RenderBodyView | null {
    const maxWidth = Math.max(20, ctx.terminalWidth - 8);
    return formatMcpContent(req.content, 8, maxWidth, 'muted', ctx.lang, true);
  },
};
