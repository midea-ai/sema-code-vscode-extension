import type { ToolBlock, ToolPermissionRequest } from '../../session/types.js';
import { collapseToSingleLine, truncateEnd } from '../terminalText.js';
import type {
  RenderBodyView,
  RenderContext,
  ToolHeaderView,
  ToolRenderer,
} from './types.js';

function parseMcpToolName(
  toolName: string,
): { server: string; tool: string } | null {
  if (!toolName.startsWith('mcp__')) return null;
  const parts = toolName.split('__');
  if (parts.length < 3) return null;
  return { server: parts[1], tool: parts.slice(2).join('__') };
}

function formatGenericBody(
  content: string | Record<string, unknown>,
  maxLines: number,
  maxWidth: number,
  color: 'error' | 'warning' | 'muted',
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
            text: `… +${omitted} lines`,
          },
        }
      : {}),
  };
}

export const defaultToolRenderer: ToolRenderer = {
  id: 'default',
  priority: -100,
  match: () => true,

  renderHeader(block: ToolBlock, ctx: RenderContext): ToolHeaderView {
    const maxWidth = Math.max(20, ctx.terminalWidth - 24);
    const mcp = parseMcpToolName(block.toolName);
    if (mcp) {
      const target = block.title
        ? `${mcp.server} / ${mcp.tool} · ${collapseToSingleLine(block.title)}`
        : `${mcp.server} / ${mcp.tool}`;
      return {
        action: 'MCP',
        target: truncateEnd(target, maxWidth),
      };
    }

    if (block.toolName === 'fetch_url') {
      return {
        action: 'Fetch',
        target: truncateEnd(collapseToSingleLine(block.title || ''), maxWidth),
      };
    }

    if (block.toolName === 'skill') {
      return {
        action: 'Skill',
        target: truncateEnd(collapseToSingleLine(block.title || ''), maxWidth),
      };
    }

    return {
      action: block.toolName,
      target: block.title
        ? truncateEnd(collapseToSingleLine(block.title), maxWidth)
        : undefined,
    };
  },

  renderBody(block: ToolBlock, ctx: RenderContext): RenderBodyView | null {
    const maxWidth = Math.max(20, ctx.terminalWidth - 8);
    if (block.status === 'error') {
      return formatGenericBody(block.content, ctx.expanded ? 60 : 8, maxWidth, 'error');
    }
    if (block.status === 'denied' || block.status === 'interrupted') {
      return formatGenericBody(block.content, ctx.expanded ? 40 : 4, maxWidth, 'warning');
    }
    if (ctx.expanded) {
      const full = formatGenericBody(block.content, 60, maxWidth, 'muted');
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
    return null;
  },

  renderPermissionPreview(
    req: ToolPermissionRequest,
    ctx: RenderContext,
  ): RenderBodyView | null {
    const maxWidth = Math.max(20, ctx.terminalWidth - 8);
    return formatGenericBody(req.content, 8, maxWidth, 'muted');
  },
};
