import { t } from '../../i18n/index.js';
import type { ToolBlock } from '../../session/types.js';
import { formatExpandHintSuffix } from '../expandHint.js';
import { renderMarkdown } from '../markdown.js';
import {
  collapseToSingleLine,
  displayWidth,
  truncateEnd,
} from '../terminalText.js';
import { TOOL_ICONS, formatErrorBody } from './helpers.js';
import type {
  RenderBodyView,
  RenderContext,
  ToolBadge,
  ToolHeaderView,
  ToolRenderer,
} from './types.js';

const REVIEWER_AGENT_NAMES = new Set([
  'reviewer',
  'code-reviewer',
  'codereviewer',
]);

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
    const isReview = isReviewerAgent(meta?.agentType);

    const badges: ToolBadge[] = [];
    if (meta?.background) {
      badges.push({
        text: `[${t(ctx.lang, 'tool.agent.background')}]`,
        tone: 'muted',
      });
    }
    if (meta && meta.stepCount > 0) {
      badges.push({
        text: t(ctx.lang, 'tool.agent.steps', { count: meta.stepCount }),
        tone: 'muted',
      });
    }

    const badgesWidth = badges.reduce(
      (sum, b) => sum + 2 + displayWidth(b.text),
      0,
    );
    const maxWidth = Math.max(18, ctx.terminalWidth - 4 - badgesWidth);

    // Matches VS Code AgentBlock.tsx title construction
    let label: string;
    if (isReview) {
      if (block.status === 'running') {
        label = t(ctx.lang, 'tool.review.running', { title: rawTitle });
      } else if (block.status === 'completed') {
        label = t(ctx.lang, 'tool.review.finished', { title: rawTitle });
      } else {
        label = rawTitle || agentType;
      }
    } else {
      label = rawTitle ? `${agentType}(${rawTitle})` : agentType;
    }

    return {
      icon: TOOL_ICONS.agentDone,
      iconTone: 'success',
      action: truncateEnd(label, maxWidth),
      badges: badges.length > 0 ? badges : undefined,
      tone: 'secondary',
    };
  },

  renderBody(block: ToolBlock, ctx: RenderContext): RenderBodyView | null {
    const meta = block.agentMeta;
    const maxWidth = Math.max(20, ctx.terminalWidth - 4);

    if (block.status === 'running') {
      const progressText = meta?.lastAction
        ? truncateEnd(collapseToSingleLine(meta.lastAction), maxWidth)
        : ctx.lang === 'en'
          ? 'Sub-agent running…'
          : '子代理执行中…';
      return {
        lines: [
          {
            wrap: 'truncate-end',
            spans: [{ text: progressText, color: 'subtle' }],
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
      return formatErrorBody(rawText, block.status, ctx);
    }

    if (!rawText.trim()) return null;

    // Reviewer sub-agent expands its final markdown review directly (matching AgentBlock.tsx)
    if (isReviewerAgent(meta?.agentType) || ctx.expanded) {
      const mdLines = renderMarkdown(
        rawText,
        Math.max(24, ctx.terminalWidth - 4),
        {
          workingDir: ctx.workingDir,
        },
      );
      const limit =
        isReviewerAgent(meta?.agentType) && !ctx.expanded ? 60 : 120;
      const visible = mdLines.slice(0, limit).map((line) => ({
        ...line,
        wrap: 'wrap' as const,
      }));
      const omitted = mdLines.length - visible.length;
      return {
        lines: visible,
        totalLines: mdLines.length,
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

    const summaryLines = rawText
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0);
    if (summaryLines.length === 0) return null;

    const limit = 3;
    const visible = summaryLines.slice(0, limit);
    const omitted = summaryLines.length - visible.length;

    return {
      lines: visible.map((line) => ({
        wrap: 'truncate-end' as const,
        spans: [{ text: truncateEnd(line, maxWidth), color: 'subtle' }],
      })),
      totalLines: summaryLines.length,
      truncated: omitted > 0,
      ...(omitted > 0
        ? {
            truncationHint: {
              position: 'bottom' as const,
              text: `${t(ctx.lang, 'tool.moreLines', { count: omitted })}${formatExpandHintSuffix(false, ctx)}`,
            },
          }
        : {}),
    };
  },
};
