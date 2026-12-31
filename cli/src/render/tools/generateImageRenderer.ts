import { t } from '../../i18n/index.js';
import type { ToolBlock } from '../../session/types.js';
import { resolveLocalFileUrl } from '../fileLinks.js';
import {
  extractGeneratedImages,
  formatImageDimensions,
} from '../imageArtifacts.js';
import { formatDisplayPath, truncatePathKeepTail } from '../terminalText.js';
import { TOOL_ICONS, formatErrorBody } from './helpers.js';
import type {
  RenderBodyLine,
  RenderBodyView,
  RenderContext,
  ToolHeaderView,
  ToolRenderer,
} from './types.js';

export const generateImageToolRenderer: ToolRenderer = {
  id: 'generate_image',
  priority: 14,
  match: (toolName) => toolName === 'generate_image',

  renderHeader(block: ToolBlock, ctx: RenderContext): ToolHeaderView {
    const images = extractGeneratedImages(block.content);

    if (block.status === 'error') {
      return {
        icon: TOOL_ICONS.image,
        action: t(ctx.lang, 'tool.failed.call', { name: 'GenerateImage' }),
      };
    }

    if (block.status === 'denied') {
      return {
        icon: TOOL_ICONS.image,
        action: t(ctx.lang, 'tool.permissionRefused'),
      };
    }

    if (block.status === 'running') {
      return {
        icon: TOOL_ICONS.image,
        action: t(ctx.lang, 'tool.imageGenerating'),
      };
    }

    if (block.status === 'interrupted') {
      return {
        icon: TOOL_ICONS.image,
        action: t(ctx.lang, 'tool.imageInterrupted'),
      };
    }

    // Matches VS Code GeneratedImageBlock: status & image count only, no prompt/filename clutter
    const action =
      images.length > 1
        ? t(ctx.lang, 'tool.imageGeneratedN', { n: images.length })
        : t(ctx.lang, 'tool.imageGenerated');

    return {
      icon: TOOL_ICONS.image,
      action,
    };
  },

  renderBody(block: ToolBlock, ctx: RenderContext): RenderBodyView | null {
    if (block.status === 'error' || block.status === 'denied') {
      return formatErrorBody(block.content, block.status, ctx);
    }

    if (block.status === 'running') {
      return {
        lines: [
          {
            wrap: 'truncate-end',
            spans: [
              {
                text:
                  ctx.lang === 'en'
                    ? 'Waiting for image model output…'
                    : '等待文生图模型返回结果…',
                color: 'subtle',
              },
            ],
          },
        ],
      };
    }

    // Matches VS Code GeneratedImageBlock: collapses to single line after completion unless expanded
    if (!ctx.expanded) {
      return null;
    }

    const images = extractGeneratedImages(block.content);
    if (images.length === 0) return null;

    const maxPathWidth = Math.max(24, ctx.terminalWidth - 18);
    const lines: RenderBodyLine[] = images.map((img, idx) => {
      const display = formatDisplayPath(img.filePath, ctx.workingDir);
      const href =
        resolveLocalFileUrl(img.filePath, ctx.workingDir, () => true) ??
        undefined;
      const dim = formatImageDimensions(img);
      const meta = [dim, img.mimeType].filter(Boolean).join(' · ');
      return {
        wrap: 'truncate-end',
        spans: [
          ...(images.length > 1
            ? [{ text: `[${idx + 1}] `, color: 'subtle' as const }]
            : []),
          {
            text: truncatePathKeepTail(display, maxPathWidth),
            color: 'secondary',
            href,
            underlineColor: href ? 'subtle' : undefined,
          },
          ...(meta
            ? [{ text: ` (${meta})`, color: 'subtle' as const }]
            : []),
        ],
      };
    });

    lines.push({
      wrap: 'truncate-end',
      spans: [
        {
          text:
            ctx.lang === 'en'
              ? 'Tip: run /open to preview the latest image in your system viewer'
              : '提示：输入 /open 用系统预览打开最近产物',
          color: 'subtle',
        },
      ],
    });

    return { lines };
  },
};
