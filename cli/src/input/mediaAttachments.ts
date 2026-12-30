import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, resolve } from 'node:path';
import type { SupportedImageMediaType } from '../platform/clipboard.js';

export type MediaAttachmentSource = 'clipboard' | string;

export interface PendingMediaAttachment {
  readonly id: number;
  /** `'clipboard'` for pasted clipboard images, or filename for dropped/pasted files. */
  readonly source: MediaAttachmentSource;
  readonly mediaType: SupportedImageMediaType;
  readonly bytes: number;
  /** Base64-encoded image payload (no data-URL prefix). */
  readonly data: string;
  /** Original local file path when attached from disk. */
  readonly path?: string;
}

export interface MediaAttachmentSummary {
  readonly source: MediaAttachmentSource;
  readonly mediaType: SupportedImageMediaType;
  readonly bytes: number;
}

const IMAGE_EXT_TO_MIME: Readonly<Record<string, SupportedImageMediaType>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

/** Max single image size accepted from disk/clipboard (20 MB). */
export const MAX_MEDIA_ATTACHMENT_BYTES = 20 * 1024 * 1024;

/**
 * Formats byte count into a compact human-readable label (e.g. `27 KB`, `1.4 MB`).
 */
export function formatMediaSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`;
}

export function getImageMediaTypeForPath(
  filePath: string,
): SupportedImageMediaType | null {
  const ext = extname(filePath).toLowerCase();
  return IMAGE_EXT_TO_MIME[ext] ?? null;
}

/**
 * Parses a pasted string that may contain one or more shell-escaped or quoted
 * local file paths (such as files dragged & dropped into a terminal).
 */
export function parsePastedFileTokens(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];

  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let escaping = false;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === '\\' && i + 1 < trimmed.length) {
        escaping = true;
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === '\\' && i + 1 < trimmed.length) {
      escaping = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }

  if (current) {
    tokens.push(current);
  }
  return tokens;
}

/**
 * If every token in a pasted string resolves to an existing local image file,
 * returns their resolved absolute paths; otherwise returns `null`.
 */
export function extractImagePathsFromPaste(raw: string): string[] | null {
  const tokens = parsePastedFileTokens(raw);
  if (tokens.length === 0) return null;

  const resolvedPaths: string[] = [];
  for (const token of tokens) {
    const clean = token.startsWith('file://')
      ? decodeURIComponent(token.slice('file://'.length))
      : token;
    if (!getImageMediaTypeForPath(clean)) {
      return null;
    }
    const abs = resolve(clean);
    if (!existsSync(abs)) {
      return null;
    }
    try {
      const stat = statSync(abs);
      if (!stat.isFile()) return null;
    } catch {
      return null;
    }
    resolvedPaths.push(abs);
  }
  return resolvedPaths;
}

/**
 * Reads a local image file into a `PendingMediaAttachment`.
 */
export function readImageFileAttachment(
  filePath: string,
  id: number,
): PendingMediaAttachment | null {
  const mediaType = getImageMediaTypeForPath(filePath);
  if (!mediaType) return null;
  try {
    const buf = readFileSync(filePath);
    if (buf.length === 0 || buf.length > MAX_MEDIA_ATTACHMENT_BYTES) {
      return null;
    }
    return {
      id,
      source: basename(filePath) || 'image',
      mediaType,
      bytes: buf.length,
      data: buf.toString('base64'),
      path: filePath,
    };
  } catch {
    return null;
  }
}

export function toMediaSummary(
  item: PendingMediaAttachment,
): MediaAttachmentSummary {
  return {
    source: item.source,
    mediaType: item.mediaType,
    bytes: item.bytes,
  };
}
