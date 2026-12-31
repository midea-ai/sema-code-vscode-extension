import { t } from '../../i18n/index.js';
import type { ToolBlock, ToolPermissionRequest } from '../../session/types.js';
import { formatExpandHintSuffix } from '../expandHint.js';
import {
  collapseToSingleLine,
  displayWidth,
  processTerminalOutput,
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

const COLLAPSED_TAIL_LINES = 2;
const EXPANDED_TAIL_LINES = 100;

const BG_JOB_TOOLS = new Set(['peek_bg_job', 'stop_bg_job', 'bg_task_end']);

export const bgJobToolRenderer: ToolRenderer = {
  id: 'bg-job',
  priority: 12,
  match: (toolName) => BG_JOB_TOOLS.has(toolName),

  renderHeader(block: ToolBlock, ctx: RenderContext): ToolHeaderView {
    const isTaskEnd = block.toolName === 'bg_task_end';
    const isStop = block.toolName === 'stop_bg_job';
    const action = isTaskEnd
      ? block.status === 'error'
        ? t(ctx.lang, 'tool.failed.jobEnd')
        : block.status === 'interrupted'
          ? t(ctx.lang, 'tool.jobKilled')
          : t(ctx.lang, 'tool.jobCompleted')
      : block.status === 'error'
        ? t(ctx.lang, isStop ? 'tool.failed.jobStop' : 'tool.failed.jobPeek')
        : block.status === 'denied'
          ? t(ctx.lang, 'tool.permissionRefused')
          : isStop
            ? t(ctx.lang, 'tool.jobStop')
            : block.status === 'running'
              ? t(ctx.lang, 'tool.jobPeeking')
              : block.status === 'interrupted'
                ? t(ctx.lang, 'tool.jobPeekInterrupted')
                : t(ctx.lang, 'tool.jobPeek');

    const rawTarget = collapseToSingleLine(block.summary || block.title || '');
    const overhead = 3 + displayWidth(action);
    const maxWidth = Math.max(16, ctx.terminalWidth - overhead);

    return {
      icon: TOOL_ICONS.job,
      action,
      target: rawTarget ? truncateEnd(rawTarget, maxWidth) : undefined,
    };
  },

  renderBody(block: ToolBlock, ctx: RenderContext): RenderBodyView | null {
    if (block.status === 'error' || block.status === 'denied') {
      return formatErrorBody(block.content, block.status, ctx);
    }

    // Matches VS Code BackgroundJobBlock / PubBlock: only running / isLast / expanded shows body
    const isLast = ctx.isLast ?? false;
    if (block.status !== 'running' && !ctx.expanded && !isLast) {
      return null;
    }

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
              wrap: 'truncate-end',
              spans: [
                {
                  text: ctx.lang === 'en' ? 'Checking job…' : '获取后台任务输出…',
                  color: 'subtle',
                },
              ],
            },
          ],
        };
      }
      return null;
    }

    const limit = ctx.expanded ? EXPANDED_TAIL_LINES : COLLAPSED_TAIL_LINES;
    const totalLines = processed.length;
    const visible =
      totalLines > limit ? processed.slice(totalLines - limit) : processed;
    const omitted = totalLines > limit ? totalLines - limit : 0;
    const maxLineWidth = Math.max(20, ctx.terminalWidth - 4);
    const color = 'subtle';

    const lines: RenderBodyLine[] = visible.map((line) => ({
      wrap: ctx.expanded ? 'wrap' : 'truncate-end',
      spans: [
        {
          text: ctx.expanded ? line : truncateEnd(line, maxLineWidth),
          color,
        },
      ],
    }));

    return {
      lines,
      totalLines,
      truncated: omitted > 0,
      ...(omitted > 0
        ? {
            truncationHint: {
              position: 'top' as const,
              text: `${t(ctx.lang, 'tool.omittedLines', { count: omitted })}${formatExpandHintSuffix(ctx.expanded, ctx)}`,
            },
          }
        : {}),
    };
  },

  renderPermissionPreview(
    req: ToolPermissionRequest,
    ctx: RenderContext,
  ): RenderBodyView {
    const label =
      req.toolName === 'stop_bg_job'
        ? ctx.lang === 'en'
          ? 'Stop job: '
          : '停止后台任务：'
        : ctx.lang === 'en'
          ? 'Peek job: '
          : '查看后台任务：';
    const maxWidth = Math.max(20, ctx.terminalWidth - 14);
    return {
      lines: [
        {
          wrap: 'wrap',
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
