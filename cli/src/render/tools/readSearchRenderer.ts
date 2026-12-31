import { t } from '../../i18n/index.js';
import type { ToolBlock, ToolPermissionRequest } from '../../session/types.js';
import { resolveLocalFileUrl } from '../fileLinks.js';
import {
  displayWidth,
  formatDisplayPath,
  truncateEnd,
  truncatePathKeepTail,
} from '../terminalText.js';
import {
  TOOL_ICONS,
  baseName,
  formatErrorBody,
  lastDirSegment,
} from './helpers.js';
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

function withGlob(dir: string, glob: string): string {
  if (!glob) return dir;
  return dir ? `${dir} (${glob})` : `(${glob})`;
}

export const readToolRenderer: ToolRenderer = {
  id: 'read',
  priority: 10,
  match: (toolName) => toolName === 'view_file',

  renderHeader(block: ToolBlock, ctx: RenderContext): ToolHeaderView {
    const { filePath, rangeSuffix } = parseReadTitle(block.title || '');
    const action =
      block.status === 'error'
        ? t(ctx.lang, 'tool.failed.read')
        : block.status === 'denied'
          ? t(ctx.lang, 'tool.permissionRefused')
          : block.status === 'running'
            ? t(ctx.lang, 'tool.reading')
            : t(ctx.lang, 'tool.read');

    const rawDisplay = ctx.expanded
      ? formatDisplayPath(filePath, ctx.workingDir)
      : baseName(filePath);
    const overhead = 3 + displayWidth(action) + rangeSuffix.length;
    const maxWidth = Math.max(12, ctx.terminalWidth - overhead);
    const displayTarget = ctx.expanded
      ? truncatePathKeepTail(rawDisplay, maxWidth)
      : truncateEnd(rawDisplay, maxWidth);
    const targetHref =
      resolveLocalFileUrl(filePath, ctx.workingDir, () => true) ?? undefined;

    return {
      icon: TOOL_ICONS.read,
      action,
      target: displayTarget ? `${displayTarget}${rangeSuffix}` : undefined,
      targetHref,
    };
  },

  renderBody(block: ToolBlock, ctx: RenderContext): RenderBodyView | null {
    if (block.status === 'error' || block.status === 'denied') {
      return formatErrorBody(block.content, block.status, ctx);
    }
    // Single-line compact display in both collapsed & expanded states (matches VS Code ReadBlock)
    return null;
  },

  renderPermissionPreview(
    req: ToolPermissionRequest,
    ctx: RenderContext,
  ): RenderBodyView {
    const prettyPath = formatDisplayPath(req.title, ctx.workingDir);
    // Explicit permission target: always link/style the path even if it does
    // not exist on disk yet (e.g. replayed or remote sessions).
    const href = resolveLocalFileUrl(req.title, ctx.workingDir, () => true);
    return {
      lines: [
        {
          wrap: 'wrap',
          spans: [
            {
              text: ctx.lang === 'en' ? 'Read file: ' : '读取文件：',
              color: 'secondary',
            },
            {
              text: prettyPath,
              color: 'accent',
              ...(href ? { href, underlineColor: 'subtle' as const } : {}),
            },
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
    const isFiles = block.toolName === 'search_files';
    const action =
      block.status === 'error'
        ? t(ctx.lang, 'tool.failed.search')
        : block.status === 'denied'
          ? t(ctx.lang, 'tool.permissionRefused')
          : block.status === 'running'
            ? t(ctx.lang, isFiles ? 'tool.findingFiles' : 'tool.searching')
            : t(ctx.lang, isFiles ? 'tool.foundFiles' : 'tool.searched');

    const parsed = parseSearchTitle(block.title || '');
    const overhead = 3 + displayWidth(action);
    const availableWidth = Math.max(16, ctx.terminalWidth - overhead);

    if (!parsed) {
      return {
        icon: TOOL_ICONS.search,
        action,
        target: block.title ? truncateEnd(block.title, availableWidth) : undefined,
      };
    }

    const quotedPattern =
      ctx.lang === 'zh' ? `“${parsed.pattern}”` : `"${parsed.pattern}"`;
    const rawDir = ctx.expanded
      ? parsed.path && parsed.path !== '.'
        ? formatDisplayPath(parsed.path, ctx.workingDir)
        : ''
      : lastDirSegment(parsed.path);
    const dirWithGlob = withGlob(rawDir, parsed.glob);
    const rawLocation = dirWithGlob
      ? t(ctx.lang, 'tool.searchIn', { dir: dirWithGlob })
      : '';

    if (!rawLocation) {
      return {
        icon: TOOL_ICONS.search,
        action,
        target: truncateEnd(quotedPattern, availableWidth),
      };
    }

    // Reserve up to half width for location suffix (matching VS Code .tool-row-location max-width: 50%)
    const maxLocationWidth = Math.max(10, Math.floor(availableWidth * 0.45));
    const location = truncateEnd(rawLocation, maxLocationWidth);
    const targetBudget = Math.max(
      8,
      availableWidth - displayWidth(location) - 1,
    );

    return {
      icon: TOOL_ICONS.search,
      action,
      target: truncateEnd(quotedPattern, targetBudget),
      suffix: location,
    };
  },

  renderBody(block: ToolBlock, ctx: RenderContext): RenderBodyView | null {
    if (block.status === 'error' || block.status === 'denied') {
      return formatErrorBody(block.content, block.status, ctx);
    }
    return null;
  },
};
