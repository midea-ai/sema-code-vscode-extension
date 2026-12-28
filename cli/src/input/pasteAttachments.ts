import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

/**
 * Long-paste attachment storage & prompt template helpers.
 * Mirrors `src/utils/pasteAttachments.ts` and `src/webview/common/paste.ts`
 * so `sema-core` recognizes `<semaRoot>/attachments/<uuid>/pasted-text.txt`
 * as a trusted `@` file reference.
 */

export interface PasteRef {
  /** Absolute path: `<semaRoot>/attachments/<uuid>/pasted-text.txt` */
  readonly path: string;
  /** Single-line preview (≤ 80 chars) */
  readonly preview: string;
}

export interface PendingPaste extends PasteRef {
  readonly id: number;
  readonly lineCount: number;
  readonly charCount: number;
}

export const PASTE_MIN_CHARS = 3000;
export const PASTE_MIN_LINES = 100;
const PREVIEW_LEN = 80;

export const PASTE_HEADER = '# Files pasted by the user:';
export const PASTE_REQUEST = '## My request:';

const FILE_NAME = 'pasted-text.txt';
const UUID_RE = /^[0-9a-f-]{36}$/i;
const PASTE_LINE_RE =
  /^## "(.*)": @"([^"]+[\\/]attachments[\\/][^\\/"]+[\\/]pasted-text\.txt)"$/;

export function countPasteLines(text: string): number {
  if (!text) return 0;
  return text.split(/\r?\n/).length;
}

export function isLongPaste(text: string): boolean {
  return text.length >= PASTE_MIN_CHARS || countPasteLines(text) >= PASTE_MIN_LINES;
}

export function makePastePreview(text: string): string {
  const one = text.replace(/\s+/g, ' ').replace(/"/g, "'").trim();
  return one.length > PREVIEW_LEN ? one.slice(0, PREVIEW_LEN) + '…' : one;
}

export function buildPasteInput(pastes: readonly PasteRef[], text: string): string {
  const lines = [PASTE_HEADER, ''];
  for (const p of pastes) {
    lines.push(`## "${p.preview}": @"${p.path}"`, '');
  }
  lines.push(PASTE_REQUEST, text);
  return lines.join('\n');
}

export function parsePasteInput(
  input: string | undefined | null,
): PasteRef[] | undefined {
  if (!input || !input.startsWith(PASTE_HEADER)) return undefined;
  const lines = input.split('\n');
  const end = lines.indexOf(PASTE_REQUEST);
  if (end < 0) return undefined;
  const out: PasteRef[] = [];
  for (const line of lines.slice(1, end)) {
    const m = line.match(PASTE_LINE_RE);
    if (m) out.push({ preview: m[1], path: m[2] });
  }
  return out.length ? out : undefined;
}

/** Extract the user request text following `## My request:` from a composed paste input. */
export function extractPasteRequestText(
  input: string | undefined | null,
): string | undefined {
  if (!input || !input.startsWith(PASTE_HEADER)) return undefined;
  const lines = input.split('\n');
  const end = lines.indexOf(PASTE_REQUEST);
  if (end < 0) return undefined;
  return lines.slice(end + 1).join('\n');
}

export function formatPasteChip(paste: PendingPaste): string {
  const unit = paste.lineCount === 1 ? 'line' : 'lines';
  return `[Pasted #${paste.id} · ${paste.lineCount} ${unit}]`;
}

export interface LineSegment {
  readonly text: string;
  readonly isChip: boolean;
}

/**
 * Split a single line into plain text and known inline `[Pasted #N · M lines]` chip segments.
 */
export function tokenizeLineWithPastes(
  lineText: string,
  chipTokens: ReadonlySet<string>,
): LineSegment[] {
  if (!lineText || chipTokens.size === 0) {
    return [{ text: lineText, isChip: false }];
  }

  const tokens = [...chipTokens].filter(Boolean);
  if (tokens.length === 0) {
    return [{ text: lineText, isChip: false }];
  }

  const segments: LineSegment[] = [];
  let pos = 0;

  while (pos < lineText.length) {
    let bestIdx = -1;
    let bestToken = '';
    for (const tok of tokens) {
      const idx = lineText.indexOf(tok, pos);
      if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) {
        bestIdx = idx;
        bestToken = tok;
      }
    }

    if (bestIdx === -1) {
      segments.push({ text: lineText.slice(pos), isChip: false });
      break;
    }

    if (bestIdx > pos) {
      segments.push({ text: lineText.slice(pos, bestIdx), isChip: false });
    }
    segments.push({ text: bestToken, isChip: true });
    pos = bestIdx + bestToken.length;
  }

  return segments.length > 0 ? segments : [{ text: lineText, isChip: false }];
}

/**
 * If the cursor (measured in Unicode codepoints) sits immediately after a known
 * inline paste chip token, return its `[start, end)` codepoint range for atomic deletion.
 */
export function findChipEndingAtCursor(
  text: string,
  cursor: number,
  chipTokens: ReadonlySet<string>,
): { token: string; start: number; end: number } | null {
  if (cursor <= 0 || chipTokens.size === 0) return null;
  const chars = Array.from(text);
  const beforeCursor = chars.slice(0, cursor).join('');

  for (const token of chipTokens) {
    if (token && beforeCursor.endsWith(token)) {
      const tokenLen = Array.from(token).length;
      return { token, start: cursor - tokenLen, end: cursor };
    }
  }
  return null;
}

/**
 * Return pastes whose inline chip token still appears in `text`, ordered by first occurrence.
 */
export function extractActivePastes(
  text: string,
  pastesByToken: ReadonlyMap<string, PendingPaste>,
): PendingPaste[] {
  const found: Array<{ idx: number; paste: PendingPaste }> = [];
  for (const [token, paste] of pastesByToken.entries()) {
    const idx = text.indexOf(token);
    if (idx !== -1) {
      found.push({ idx, paste });
    }
  }
  found.sort((a, b) => a.idx - b.idx);
  return found.map((item) => item.paste);
}

function attachmentsRoot(semaRootDir: string): string {
  return join(semaRootDir, 'attachments');
}

function ownedDir(semaRootDir: string, filePath: string): string | null {
  const root = attachmentsRoot(semaRootDir);
  const rel = relative(root, resolve(filePath));
  const parts = rel.split(sep);
  if (parts.length !== 2 || !UUID_RE.test(parts[0]) || parts[1] !== FILE_NAME) {
    return null;
  }
  return join(root, parts[0]);
}

/** Save pasted text under `<semaRoot>/attachments/<uuid>/pasted-text.txt`. */
export function savePastedText(
  semaRootDir: string,
  text: string,
): { path: string } {
  if (!text) throw new Error('empty text');
  const dir = join(attachmentsRoot(semaRootDir), randomUUID());
  mkdirSync(dir, { recursive: true });
  const filePath = join(dir, FILE_NAME);
  writeFileSync(filePath, text, 'utf8');
  return { path: filePath };
}

/** Delete an attachment directory owned by this module; ignores foreign paths. */
export function removePastedText(semaRootDir: string, filePath: string): void {
  const dir = ownedDir(semaRootDir, filePath);
  if (!dir) return;
  rmSync(dir, { recursive: true, force: true });
}

/** Read back saved paste text; returns null if missing or outside owned root. */
export function readPastedText(
  semaRootDir: string,
  filePath: string,
): string | null {
  if (!ownedDir(semaRootDir, filePath)) return null;
  try {
    return readFileSync(resolve(filePath), 'utf8');
  } catch {
    return null;
  }
}
