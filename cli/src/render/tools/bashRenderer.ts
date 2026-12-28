import type { ToolBlock, ToolPermissionRequest } from '../../session/types.js';
import {
  collapseToSingleLine,
  processTerminalOutput,
  truncateEnd,
} from '../terminalText.js';
import type {
  RenderBodyLine,
  RenderBodyView,
  RenderContext,
  ToolHeaderView,
  ToolRenderer,
} from './types.js';

const TAIL_WINDOW_LINES = 6;
const ERROR_MAX_LINES = 8;

export const bashToolRenderer: ToolRenderer = {
  id: 'bash',
  priority: 10,
  match: (toolName) => toolName === 'run_shell',

  renderHeader(block: ToolBlock, ctx: RenderContext): ToolHeaderView {
    const rawTarget = collapseToSingleLine(block.summary || block.title || '');
    const maxWidth = Math.max(20, ctx.terminalWidth - 22);
    return {
      action: 'Bash',
      target: truncateEnd(rawTarget, maxWidth),
    };
  },

  renderBody(block: ToolBlock, ctx: RenderContext): RenderBodyView | null {
    const raw =
      typeof block.content === 'string'
        ? block.content
        : block.content
          ? JSON.stringify(block.content, null, 2)
          : '';

    const processed = processTerminalOutput(raw).filter(
      (line) => line.trim().length > 0,
    );

    if (processed.length === 0) {
      if (block.status === 'running') {
        return {
          lines: [
            {
              spans: [
                {
                  text: ctx.lang === 'en' ? 'Running…' : '执行中…',
                  color: 'muted',
                  dim: true,
                },
              ],
            },
          ],
        };
      }
      return null;
    }

    const limit =
      block.status === 'error'
        ? ERROR_MAX_LINES
        : ctx.expanded
          ? 200
          : TAIL_WINDOW_LINES;
    const totalLines = processed.length;
    const visible =
      totalLines > limit ? processed.slice(totalLines - limit) : processed;
    const omitted = totalLines > limit ? totalLines - limit : 0;
    const maxLineWidth = Math.max(20, ctx.terminalWidth - 8);
    const color =
      block.status === 'error'
        ? 'error'
        : block.status === 'denied' || block.status === 'interrupted'
          ? 'warning'
          : 'muted';

    const lines: RenderBodyLine[] = visible.map((line) => ({
      spans: [{ text: truncateEnd(line, maxLineWidth), color }],
    }));

    const expandHint = !ctx.expanded
      ? ctx.lang === 'en'
        ? ' (Ctrl+O to expand)'
        : '（Ctrl+O 展开）'
      : '';

    return {
      lines,
      totalLines,
      truncated: omitted > 0,
      ...(omitted > 0
        ? {
            truncationHint: {
              position: 'top' as const,
              text:
                ctx.lang === 'en'
                  ? `… ${omitted} lines omitted${expandHint}`
                  : `… 已省略 ${omitted} 行${expandHint}`,
            },
          }
        : {}),
    };
  },

  renderPermissionPreview(
    req: ToolPermissionRequest,
    _ctx: RenderContext,
  ): RenderBodyView {
    const lines: RenderBodyLine[] = [];
    // Never truncate shell command in permission preview so dangerous flags remain visible
    const cmdLines = (req.title || '').split(/\r?\n/);
    for (let i = 0; i < cmdLines.length; i++) {
      lines.push({
        spans: [
          {
            text: i === 0 ? `$ ${cmdLines[i]}` : `  ${cmdLines[i]}`,
            color: 'code',
            bold: i === 0,
          },
        ],
      });
    }

    const desc =
      typeof req.content === 'string' ? req.content.trim() : '';
    if (desc) {
      lines.push({
        spans: [{ text: desc, color: 'muted', dim: true }],
      });
    }

    return { lines, totalLines: lines.length, truncated: false };
  },
};
