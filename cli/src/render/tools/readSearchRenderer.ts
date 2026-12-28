import type { ToolBlock, ToolPermissionRequest } from '../../session/types.js';
import {
  formatDisplayPath,
  truncateEnd,
  truncatePathKeepTail,
} from '../terminalText.js';
import type {
  RenderBodyView,
  RenderContext,
  ToolHeaderView,
  ToolRenderer,
} from './types.js';

const SEARCH_FIELD_RE = /(\w+):\s*"((?:[^"\\]|\\.)*)"/g;

function parseReadTitle(title: string): {
  filePath: string;
  rangeSuffix: string;
} {
  const rangeMatch = title.match(/^(.+):(\d+)-(\d+)$/);
  if (rangeMatch) {
    return {
      filePath: rangeMatch[1],
      rangeSuffix: `:${rangeMatch[2]}-${rangeMatch[3]}`,
    };
  }
  const lineMatch = title.match(/^(.+):(\d+)$/);
  if (lineMatch) {
    return {
      filePath: lineMatch[1],
      rangeSuffix: `:${lineMatch[2]}`,
    };
  }
  return { filePath: title, rangeSuffix: '' };
}

function parseSearchTitle(title: string): {
  pattern: string;
  path: string;
  glob: string;
} | null {
  const fields: Record<string, string> = {};
  for (const match of title.matchAll(SEARCH_FIELD_RE)) {
    fields[match[1]] = match[2];
  }
  if (fields.pattern === undefined) return null;
  return {
    pattern: fields.pattern,
    path: fields.path ?? '',
    glob: fields.glob ?? '',
  };
}

export const readToolRenderer: ToolRenderer = {
  id: 'read',
  priority: 10,
  match: (toolName) => toolName === 'view_file',

  renderHeader(block: ToolBlock, ctx: RenderContext): ToolHeaderView {
    const { filePath, rangeSuffix } = parseReadTitle(block.title || '');
    const prettyPath = formatDisplayPath(filePath, ctx.workingDir);
    const maxWidth = Math.max(
      16,
      ctx.terminalWidth - 18 - rangeSuffix.length,
    );
    return {
      action: 'Read',
      target: `${truncatePathKeepTail(prettyPath, maxWidth)}${rangeSuffix}`,
    };
  },

  renderBody(block: ToolBlock): RenderBodyView | null {
    if (block.status === 'error' || block.status === 'denied') {
      const text =
        typeof block.content === 'string'
          ? block.content
          : JSON.stringify(block.content);
      return {
        lines: text
          .split(/\r?\n/)
          .slice(0, 6)
          .map((line) => ({
            spans: [
              {
                text: line,
                color: block.status === 'error' ? 'error' : 'warning',
              },
            ],
          })),
      };
    }
    // Single-line ultra-compact read display in normal mode
    return null;
  },

  renderPermissionPreview(
    req: ToolPermissionRequest,
    ctx: RenderContext,
  ): RenderBodyView {
    const prettyPath = formatDisplayPath(req.title, ctx.workingDir);
    return {
      lines: [
        {
          spans: [
            { text: 'Read file: ', color: 'muted' },
            { text: prettyPath, color: 'accent', bold: true },
          ],
        },
      ],
    };
  },
};

export const searchToolRenderer: ToolRenderer = {
  id: 'search',
  priority: 10,
  match: (toolName) =>
    toolName === 'search_files' || toolName === 'search_content',

  renderHeader(block: ToolBlock, ctx: RenderContext): ToolHeaderView {
    const action = block.toolName === 'search_files' ? 'Find' : 'Search';
    const parsed = parseSearchTitle(block.title || '');
    const maxWidth = Math.max(20, ctx.terminalWidth - 20);

    if (!parsed) {
      return {
        action,
        target: truncateEnd(block.title || '', maxWidth),
      };
    }

    const parts: string[] = [`"${parsed.pattern}"`];
    const cleanPath = parsed.path && parsed.path !== '.' ? parsed.path : '';
    if (cleanPath) {
      parts.push(`in ${formatDisplayPath(cleanPath, ctx.workingDir)}`);
    }
    if (parsed.glob) {
      parts.push(`(${parsed.glob})`);
    }

    return {
      action,
      target: truncateEnd(parts.join(' '), maxWidth),
    };
  },

  renderBody(block: ToolBlock): RenderBodyView | null {
    if (block.status === 'error' || block.status === 'denied') {
      const text =
        typeof block.content === 'string'
          ? block.content
          : JSON.stringify(block.content);
      return {
        lines: text
          .split(/\r?\n/)
          .slice(0, 6)
          .map((line) => ({
            spans: [
              {
                text: line,
                color: block.status === 'error' ? 'error' : 'warning',
              },
            ],
          })),
      };
    }
    return null;
  },
};
