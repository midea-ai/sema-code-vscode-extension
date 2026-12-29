import type { ToolBlock } from '../../session/types.js';
import { formatDisplayPath, truncatePathKeepTail } from '../terminalText.js';
import {
  extractGeneratedImages,
  formatImageDimensions,
} from '../imageArtifacts.js';
import type {
  RenderBodyLine,
  RenderBodyView,
  RenderContext,
  ToolBadge,
  ToolHeaderView,
  ToolRenderer,
} from './types.js';

export const generateImageToolRenderer: ToolRenderer = {
  id: 'generate_image',
  priority: 14,
  match: (toolName) => toolName === 'generate_image',

  renderHeader(block: ToolBlock, ctx: RenderContext): ToolHeaderView {
    const images = extractGeneratedImages(block.content);
    const isEn = ctx.lang === 'en';

    if (block.status === 'running') {
      return {
        action: isEn ? 'Generating image' : '正在生成图片',
        target: block.title || undefined,
      };
    }

    if (block.status === 'interrupted') {
      return {
        action: isEn ? 'Image generation interrupted' : '图片生成已中断',
        tone: 'warning',
      };
    }

    const action = isEn
      ? images.length > 1
        ? `Generated ${images.length} images`
        : 'Generated image'
      : images.length > 1
        ? `已生成 ${images.length} 张图片`
        : '已生成图片';

    const badges: ToolBadge[] = [];
    if (images.length === 1) {
      const dim = formatImageDimensions(images[0]);
      if (dim) badges.push({ text: dim, tone: 'accent' });
    } else if (images.length > 1) {
      badges.push({ text: `${images.length}`, tone: 'accent' });
    }

    return {
      action,
      target:
        images.length === 1
          ? truncatePathKeepTail(
              formatDisplayPath(images[0].filePath, ctx.workingDir),
              Math.max(20, ctx.terminalWidth - 32),
            )
          : undefined,
      badges: badges.length > 0 ? badges : undefined,
    };
  },

  renderBody(block: ToolBlock, ctx: RenderContext): RenderBodyView | null {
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

    if (block.status === 'running') {
      return {
        lines: [
          {
            spans: [
              {
                text:
                  ctx.lang === 'en'
                    ? 'Waiting for image model output…'
                    : '等待文生图模型返回结果…',
                color: 'muted',
                dim: true,
              },
            ],
          },
        ],
      };
    }

    const images = extractGeneratedImages(block.content);
    if (images.length === 0) return null;

    const maxPathWidth = Math.max(24, ctx.terminalWidth - 18);
    const lines: RenderBodyLine[] = images.map((img, idx) => {
      const display = formatDisplayPath(img.filePath, ctx.workingDir);
      const dim = formatImageDimensions(img);
      const meta = [dim, img.mimeType].filter(Boolean).join(' · ');
      return {
        spans: [
          {
            text: images.length > 1 ? `[${idx + 1}] ` : '🖼 ',
            color: 'accent',
          },
          {
            text: truncatePathKeepTail(display, maxPathWidth),
            color: 'secondary',
          },
          ...(meta
            ? [{ text: ` (${meta})`, color: 'muted' as const, dim: true }]
            : []),
        ],
      };
    });

    lines.push({
      spans: [
        {
          text:
            ctx.lang === 'en'
              ? 'Tip: run /open to preview the latest image in your system viewer'
              : '提示：输入 /open 用系统预览打开最近产物',
          color: 'muted',
          dim: true,
        },
      ],
    });

    return { lines };
  },
};
