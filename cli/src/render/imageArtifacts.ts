import { basename } from 'node:path';
import type { FeedBlock, SessionSnapshot } from '../session/types.js';

export interface GeneratedImageInfo {
  readonly filePath: string;
  readonly width?: number;
  readonly height?: number;
  readonly size?: string;
  readonly mimeType?: string;
}

export function extractGeneratedImages(
  content: unknown,
): readonly GeneratedImageInfo[] {
  if (!content || typeof content !== 'object') return [];
  const raw = content as { images?: unknown };
  if (!Array.isArray(raw.images)) return [];
  const seen = new Set<string>();
  const out: GeneratedImageInfo[] = [];
  for (const entry of raw.images) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const filePath = typeof rec.filePath === 'string' ? rec.filePath.trim() : '';
    if (!filePath || seen.has(filePath)) continue;
    seen.add(filePath);
    out.push({
      filePath,
      width: typeof rec.width === 'number' ? rec.width : undefined,
      height: typeof rec.height === 'number' ? rec.height : undefined,
      size: typeof rec.size === 'string' ? rec.size : undefined,
      mimeType: typeof rec.mimeType === 'string' ? rec.mimeType : undefined,
    });
  }
  return out;
}

export function formatImageDimensions(img: GeneratedImageInfo): string | null {
  if (img.width && img.height) {
    return `${img.width}×${img.height}`;
  }
  if (img.size && img.size.trim()) {
    return img.size.trim();
  }
  return null;
}

export interface SessionImageArtifact {
  readonly filePath: string;
  readonly label: string;
  readonly dimensions?: string;
  readonly timestamp: number;
}

/**
 * Extracts generated images (`generate_image`) from a session snapshot.
 * Returned in reverse chronological order (most recent first), deduplicated by `filePath`.
 */
export function collectGeneratedImages(
  snapshot: Pick<SessionSnapshot, 'committedBlocks' | 'liveBlocks'>,
): readonly SessionImageArtifact[] {
  const allBlocks: FeedBlock[] = [
    ...snapshot.committedBlocks,
    ...snapshot.liveBlocks,
  ];
  const collected: SessionImageArtifact[] = [];

  for (const block of allBlocks) {
    if (block.kind !== 'tool') continue;
    const { tool } = block;
    if (tool.status === 'error' || tool.status === 'denied') continue;
    if (tool.toolName !== 'generate_image') continue;

    const images = extractGeneratedImages(tool.content);
    for (const img of images) {
      collected.push({
        filePath: img.filePath,
        label: basename(img.filePath) || img.filePath,
        dimensions: formatImageDimensions(img) ?? undefined,
        timestamp: tool.endedAt ?? tool.startedAt,
      });
    }
  }

  const seen = new Set<string>();
  const out: SessionImageArtifact[] = [];
  for (let i = collected.length - 1; i >= 0; i -= 1) {
    const item = collected[i];
    if (seen.has(item.filePath)) continue;
    seen.add(item.filePath);
    out.push(item);
  }
  return out;
}
