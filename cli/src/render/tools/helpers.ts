import { t } from '../../i18n/index.js';
import type { ToolBlock } from '../../session/types.js';
import { formatExpandHintSuffix } from '../expandHint.js';
import { TOOL_ICONS } from '../icons.js';
import { displayWidth, truncateEnd } from '../terminalText.js';
import type { RenderBodyLine, RenderBodyView, RenderContext } from './types.js';

export { TOOL_ICONS };

export const COLLAPSED_ERROR_LINES = 3;
export const EXPANDED_ERROR_LINES = 60;

/** Extracts basename from POSIX or Windows paths (matching VS Code pathDisplay.ts). */
export function baseName(filePath: string): string {
  const trimmed = (filePath || '').replace(/[/\\]+$/, '');
  if (!trimmed) return filePath || '';
  const parts = trimmed.split(/[/\\]/);
  return parts[parts.length - 1] || trimmed;
}

/** Extracts trailing directory segment; returns empty string for '.' or empty input. */
export function lastDirSegment(dirPath: string): string {
  const trimmed = (dirPath || '').replace(/[/\\]+$/, '');
  if (!trimmed || trimmed === '.') return '';
  return trimmed.split(/[/\\]/).pop() || '';
}

/** Converts snake_case tool names to PascalCase (matching VS Code PubBlock.tsx). */
export function formatToolPascalName(toolName: string): string {
  if (!toolName) return 'Tool';
  return toolName
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
    .join('');
}

/** Semantic failed-action verb by tool type (matching VS Code getToolErrorVerb). */
export function getToolFailedVerb(
  toolName: string,
  lang: 'zh' | 'en',
): string {
  if (toolName.startsWith('mcp__')) {
    const parts = toolName.split('__');
    const server = parts.length >= 3 && parts[1] ? parts[1] : toolName;
    return t(lang, 'tool.failed.call', { name: server });
  }
  switch (toolName) {
    case 'run_shell':
      return t(lang, 'tool.failed.shell');
    case 'write_file':
    case 'patch_file':
    case 'edit_notebook':
      return t(lang, 'tool.failed.edit');
    case 'view_file':
      return t(lang, 'tool.failed.read');
    case 'search_files':
    case 'search_content':
      return t(lang, 'tool.failed.search');
    case 'fetch_url':
      return t(lang, 'tool.failed.fetch');
    case 'sub_agent':
      return t(lang, 'tool.failed.agent');
    case 'skill':
      return t(lang, 'tool.failed.skill');
    case 'pick_option':
    case 'ask_form':
      return t(lang, 'tool.failed.ask');
    case 'peek_bg_job':
      return t(lang, 'tool.failed.jobPeek');
    case 'stop_bg_job':
      return t(lang, 'tool.failed.jobStop');
    case 'create_cron':
    case 'delete_cron':
    case 'list_crons':
      return t(lang, 'tool.failed.cron');
    default:
      return t(lang, 'tool.failed.call', {
        name: formatToolPascalName(toolName),
      });
  }
}

/**
 * Formats error / denied body consistently across all single-tool renderers:
 * - collapsed: up to 3 single-line truncated lines + bottom `(ctrl+o to expand)` hint
 * - expanded: up to 60 wrapped lines so stack traces and error reasons stay readable
 */
export function formatErrorBody(
  content: ToolBlock['content'],
  status: 'error' | 'denied' | 'interrupted',
  ctx: RenderContext,
): RenderBodyView | null {
  const raw =
    typeof content === 'string'
      ? content
      : content && Object.keys(content).length > 0
        ? JSON.stringify(content, null, 2)
        : '';

  const rawLines = raw
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);
  if (rawLines.length === 0) return null;

  const limit = ctx.expanded ? EXPANDED_ERROR_LINES : COLLAPSED_ERROR_LINES;
  const visible = rawLines.slice(0, limit);
  const omitted = rawLines.length - visible.length;
  const maxWidth = Math.max(20, ctx.terminalWidth - 4);
  const color = status === 'error' ? 'error' : 'warning';

  const lines: RenderBodyLine[] = visible.map((line) => ({
    wrap: ctx.expanded ? 'wrap' : 'truncate-end',
    spans: [
      {
        text: ctx.expanded ? line : truncateEnd(line, maxWidth),
        color,
      },
    ],
  }));

  return {
    lines,
    totalLines: rawLines.length,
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

/**
 * Splits a multi-line or long shell command into display lines for the `$ <cmd>` preview.
 * - When `maxLines` is set (collapsed mode): wraps across at most `maxLines` lines and
 *   truncates overflow on the last line with `…`.
 * - When `maxLines` is omitted (expanded mode): preserves every line for natural wrapping.
 */
export function formatBashCommandLines(
  command: string,
  maxWidth: number,
  expanded: boolean,
  collapsedMaxLines = 2,
): RenderBodyLine[] {
  const trimmed = (command || '').trim();
  if (!trimmed) return [];

  const rawLines = trimmed.split(/\r?\n/);

  if (expanded) {
    return rawLines.map((line, idx) => ({
      wrap: 'wrap' as const,
      spans:
        idx === 0
          ? [
              { text: '$ ', color: 'subtle' as const },
              { text: line, color: 'muted' as const },
            ]
          : [{ text: `  ${line}`, color: 'muted' as const }],
    }));
  }

  // Collapsed preview: fit `$ <command>` into at most `collapsedMaxLines` visual lines.
  const firstBudget = Math.max(12, maxWidth - 2);
  const contBudget = Math.max(12, maxWidth - 2);
  const chunks: string[] = [];

  for (const rawLine of rawLines) {
    if (chunks.length >= collapsedMaxLines) break;
    let rest = rawLine;
    while (rest.length > 0 && chunks.length < collapsedMaxLines) {
      const budget = chunks.length === 0 ? firstBudget : contBudget;
      const isLastSlot = chunks.length === collapsedMaxLines - 1;
      if (displayWidth(rest) <= budget) {
        chunks.push(rest);
        rest = '';
        break;
      }
      if (isLastSlot) {
        chunks.push(truncateEnd(rest, budget));
        rest = '';
        break;
      }
      // Split at visual width boundary
      let cut = 0;
      let w = 0;
      for (const ch of rest) {
        const cw = displayWidth(ch);
        if (w + cw > budget) break;
        w += cw;
        cut += ch.length;
      }
      if (cut === 0) cut = 1;
      chunks.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
  }

  // If original command had extra lines beyond collapsedMaxLines, ensure last chunk ends with '…'
  const usedAllRawLines =
    rawLines.length <= collapsedMaxLines &&
    rawLines.every((line, i) => chunks[i] === line);
  if (!usedAllRawLines && chunks.length > 0) {
    const lastIdx = chunks.length - 1;
    if (!chunks[lastIdx].endsWith('…')) {
      const budget = lastIdx === 0 ? firstBudget : contBudget;
      chunks[lastIdx] = truncateEnd(`${chunks[lastIdx]}…`, budget);
    }
  }

  return chunks.map((text, idx) => ({
    wrap: 'truncate-end' as const,
    spans:
      idx === 0
        ? [
            { text: '$ ', color: 'subtle' as const },
            { text, color: 'muted' as const },
          ]
        : [{ text: `  ${text}`, color: 'muted' as const }],
  }));
}
