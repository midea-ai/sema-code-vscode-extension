import type { ToolBlock } from '../../session/types.js';
import { formatExpandHintSuffix } from '../expandHint.js';
import { renderMarkdown } from '../markdown.js';
import { collapseToSingleLine, truncateEnd } from '../terminalText.js';
import type {
  RenderBodyView,
  RenderContext,
  ToolBadge,
  ToolHeaderView,
  ToolRenderer,
} from './types.js';

const REVIEWER_AGENT_NAMES = new Set(['reviewer', 'code-reviewer', 'codereviewer']);

function isReviewerAgent(agentType?: string): boolean {
  if (!agentType) return false;
  return REVIEWER_AGENT_NAMES.has(agentType.trim().toLowerCase());
}

export const agentToolRenderer: ToolRenderer = {
  id: 'sub-agent',
  priority: 12,
  match: (toolName) => toolName === 'sub_agent',

  renderHeader(block: ToolBlock, ctx: RenderContext): ToolHeaderView {
    const meta = block.agentMeta;
    const agentType = meta?.agentType || 'Agent';
    const rawTitle = collapseToSingleLine(meta?.title || block.title || '');
    const maxWidth = Math.max(20, ctx.terminalWidth - 28);
    const target = rawTitle ? `${agentType}: ${rawTitle}` : agentType;

    const badges: ToolBadge[] = [];
    if (meta?.background) {
      badges.push({ text: '[bg]', tone: 'accent' });
    }
    if (meta && meta.stepCount > 0) {
      badges.push({
        text: ctx.lang === 'en' ? `${meta.stepCount} steps` : `${meta.stepCount} 步`,
        tone: 'muted',
      });
    }

    return {
      action: 'Agent',
      target: truncateEnd(target, maxWidth),
      badges: badges.length > 0 ? badges : undefined,
      tone: 'accent',
    };
  },

  renderBody(block: ToolBlock, ctx: RenderContext): RenderBodyView | null {
    const meta = block.agentMeta;
    const maxWidth = Math.max(20, ctx.terminalWidth - 8);

    if (block.status === 'running') {
      const progressText = meta?.lastAction
        ? truncateEnd(collapseToSingleLine(meta.lastAction), maxWidth)
        : ctx.lang === 'en'
          ? 'Sub-agent running…'
          : '子代理执行中…';
      return {
        lines: [
          {
            spans: [{ text: progressText, color: 'muted', dim: true }],
          },
        ],
      };
    }

    const rawText =
      meta?.resultText ||
      (typeof block.content === 'string'
        ? block.content
        : block.content
          ? JSON.stringify(block.content, null, 2)
          : '');

    if (block.status === 'error' || block.status === 'interrupted') {
      const color = block.status === 'error' ? 'error' : 'warning';
      const rawLines = rawText
        .split(/\r?\n/)
        .filter((l) => l.trim().length > 0);
      if (rawLines.length === 0) return null;
      const limit = ctx.expanded ? 80 : 6;
      const visible = rawLines.slice(0, limit);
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
                text:
                  ctx.lang === 'en'
                    ? `… +${omitted} lines${formatExpandHintSuffix(ctx.expanded)}`
                    : `… 还有 ${omitted} 行${formatExpandHintSuffix(ctx.expanded)}`,
              },
            }
          : {}),
      };
    }

    if (!rawText.trim()) return null;

    // Reviewer sub-agent expands its final markdown review directly (matching AgentBlock.tsx)
    if (isReviewerAgent(meta?.agentType) || ctx.expanded) {
      const mdLines = renderMarkdown(rawText, Math.max(24, ctx.terminalWidth - 8), {
        workingDir: ctx.workingDir,
      });
      const limit = isReviewerAgent(meta?.agentType) && !ctx.expanded ? 60 : 120;
      const visible = mdLines.slice(0, limit);
      const omitted = mdLines.length - visible.length;
      return {
        lines: visible,
        totalLines: mdLines.length,
        truncated: omitted > 0,
        ...(omitted > 0
          ? {
              truncationHint: {
                position: 'bottom' as const,
                text:
                  ctx.lang === 'en'
                    ? `… +${omitted} lines${formatExpandHintSuffix(ctx.expanded)}`
                    : `… 还有 ${omitted} 行${formatExpandHintSuffix(ctx.expanded)}`,
              },
            }
          : {}),
      };
    }

    const summaryLines = rawText
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0);
    if (summaryLines.length === 0) return null;

    const limit = 3;
    const visible = summaryLines.slice(0, limit);
    const omitted = summaryLines.length - visible.length;

    return {
      lines: visible.map((line) => ({
        spans: [{ text: truncateEnd(line, maxWidth), color: 'muted' }],
      })),
      totalLines: summaryLines.length,
      truncated: omitted > 0,
      ...(omitted > 0
        ? {
            truncationHint: {
              position: 'bottom' as const,
              text:
                ctx.lang === 'en'
                  ? `… +${omitted} lines${formatExpandHintSuffix(false)}`
                  : `… 还有 ${omitted} 行${formatExpandHintSuffix(false)}`,
            },
          }
        : {}),
    };
  },
};
