import { t } from '../../i18n/index.js';
import type { ToolBlock, ToolPermissionRequest } from '../../session/types.js';
import { formatExpandHintSuffix } from '../expandHint.js';
import {
  collapseToSingleLine,
  displayWidth,
  processTerminalOutput,
  truncateEnd,
} from '../terminalText.js';
import {
  TOOL_ICONS,
  formatBashCommandLines,
  formatErrorBody,
} from './helpers.js';
import type {
  RenderBodyLine,
  RenderBodyView,
  RenderContext,
  ToolHeaderView,
  ToolRenderer,
} from './types.js';

const COLLAPSED_TAIL_LINES = 2;
const EXPANDED_TAIL_LINES = 100;

function getBashAction(block: ToolBlock, lang: 'zh' | 'en'): string {
  return block.status === 'running'
    ? t(lang, 'tool.running')
    : block.status === 'error'
      ? t(lang, 'tool.failed.shell')
      : block.status === 'denied'
        ? t(lang, 'tool.permissionRefused')
        : block.status === 'interrupted'
          ? t(lang, 'tool.ranInterrupted')
          : t(lang, 'tool.ran');
}

function shouldShowCommandLineInBody(
  block: ToolBlock,
  ctx: RenderContext,
): boolean {
  const rawCmd = (block.title || '').trim();
  if (!rawCmd) return false;
  const summary = (block.summary || '').trim();
  if (summary && summary !== rawCmd) return true;
  if (/\r?\n/.test(rawCmd)) return true;
  const action = getBashAction(block, ctx.lang);
  const overhead = 3 + displayWidth(action);
  const maxHeaderWidth = Math.max(16, ctx.terminalWidth - overhead);
  return displayWidth(collapseToSingleLine(rawCmd)) > maxHeaderWidth;
}

export const bashToolRenderer: ToolRenderer = {
  id: 'bash',
  priority: 10,
  match: (toolName) => toolName === 'run_shell',

  renderHeader(block: ToolBlock, ctx: RenderContext): ToolHeaderView {
    const action = getBashAction(block, ctx.lang);

    const rawTarget = collapseToSingleLine(block.summary || block.title || '');
    const overhead = 3 + displayWidth(action);
    const maxWidth = Math.max(16, ctx.terminalWidth - overhead);

    return {
      icon: TOOL_ICONS.bash,
      action,
      target: rawTarget ? truncateEnd(rawTarget, maxWidth) : undefined,
    };
  },

  renderBody(block: ToolBlock, ctx: RenderContext): RenderBodyView | null {
    const maxLineWidth = Math.max(20, ctx.terminalWidth - 4);
    const showCmdLines = shouldShowCommandLineInBody(block, ctx);

    if (block.status === 'error' || block.status === 'denied') {
      const errorBody = formatErrorBody(block.content, block.status, ctx);
      if (!ctx.expanded || !showCmdLines) {
        return errorBody;
      }
      const cmdLines = formatBashCommandLines(block.title, maxLineWidth, true);
      if (!errorBody) {
        return { lines: cmdLines, totalLines: cmdLines.length, truncated: false };
      }
      return {
        ...errorBody,
        lines: [...cmdLines, ...errorBody.lines],
      };
    }

    // Matches VS Code BashBlock: only running / trailing (isLast) / expanded shows body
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

    const cmdLines = showCmdLines
      ? formatBashCommandLines(block.title, maxLineWidth, ctx.expanded, 2)
      : [];

    if (processed.length === 0) {
      if (cmdLines.length > 0) {
        return { lines: cmdLines, totalLines: cmdLines.length, truncated: false };
      }
      if (block.status === 'running') {
        return {
          lines: [
            {
              wrap: 'truncate-end',
              spans: [
                {
                  text: ctx.lang === 'en' ? 'Running…' : '执行中…',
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
    const color = 'subtle';

    const outputLines: RenderBodyLine[] = visible.map((line) => ({
      wrap: ctx.expanded ? 'wrap' : 'truncate-end',
      spans: [
        {
          text: ctx.expanded ? line : truncateEnd(line, maxLineWidth),
          color,
        },
      ],
    }));

    const omittedText =
      omitted > 0
        ? `${t(ctx.lang, 'tool.omittedLines', { count: omitted })}${formatExpandHintSuffix(ctx.expanded, ctx)}`
        : null;

    if (cmdLines.length > 0) {
      const lines: RenderBodyLine[] = [...cmdLines];
      if (omittedText) {
        lines.push({
          wrap: 'truncate-end',
          spans: [{ text: omittedText, color: 'subtle' }],
        });
      }
      lines.push(...outputLines);
      return {
        lines,
        totalLines,
        truncated: omitted > 0,
      };
    }

    return {
      lines: outputLines,
      totalLines,
      truncated: omitted > 0,
      ...(omittedText
        ? {
            truncationHint: {
              position: 'top' as const,
              text: omittedText,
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
        wrap: 'wrap',
        spans: [{ text: i === 0 ? `$ ${cmdLines[i]}` : `  ${cmdLines[i]}` }],
      });
    }

    const desc = typeof req.content === 'string' ? req.content.trim() : '';
    if (desc) {
      lines.push({
        wrap: 'wrap',
        spans: [{ text: desc, color: 'subtle' }],
      });
    }

    return { lines, totalLines: lines.length, truncated: false };
  },
};
