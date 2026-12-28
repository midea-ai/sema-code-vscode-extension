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

const COLLAPSED_TAIL_LINES = 4;
const EXPANDED_TAIL_LINES = 120;
const ERROR_MAX_LINES = 8;

const BG_JOB_TOOLS = new Set(['peek_bg_job', 'stop_bg_job']);

export const bgJobToolRenderer: ToolRenderer = {
  id: 'bg-job',
  priority: 12,
  match: (toolName) => BG_JOB_TOOLS.has(toolName),

  renderHeader(block: ToolBlock, ctx: RenderContext): ToolHeaderView {
    const action = block.toolName === 'stop_bg_job' ? 'StopJob' : 'BgJob';
    const rawTarget = collapseToSingleLine(block.summary || block.title || '');
    const maxWidth = Math.max(20, ctx.terminalWidth - 22);
    return {
      action,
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
                  text: ctx.lang === 'en' ? 'Checking job…' : '获取后台任务输出…',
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
        ? ctx.expanded
          ? EXPANDED_TAIL_LINES
          : ERROR_MAX_LINES
        : ctx.expanded
          ? EXPANDED_TAIL_LINES
          : COLLAPSED_TAIL_LINES;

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
    ctx: RenderContext,
  ): RenderBodyView {
    const label = req.toolName === 'stop_bg_job' ? 'Stop job: ' : 'Peek job: ';
    const maxWidth = Math.max(20, ctx.terminalWidth - 14);
    return {
      lines: [
        {
          spans: [
            { text: label, color: 'muted' },
            {
              text: truncateEnd(collapseToSingleLine(req.title || ''), maxWidth),
              color: 'accent',
              bold: true,
            },
          ],
        },
      ],
    };
  },
};
