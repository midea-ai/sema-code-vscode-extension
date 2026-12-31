import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

/**
 * Three-tier paste helpers & long-paste attachment storage:
 * - Tier 1 (short): inserted directly into the input buffer
 * - Tier 2 (inline): folded into an atomic inline chip `[Pasted #N · M lines]`
 *   in the input buffer, expanded verbatim back into text on submit
 * - Tier 3 (attachment): mirrors `src/utils/pasteAttachments.ts` and
 *   `src/webview/common/paste.ts` — saved under `<semaRoot>/attachments/<uuid>/pasted-text.txt`
 *   so `sema-core` recognizes it as a trusted `@` file reference.
 */

export type PasteTier = 'short' | 'inline' | 'attachment';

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
  /** Byte size of the UTF-8 pasted content (for attachment bar display). */
  readonly bytes?: number;
  /** True when restored from retract/rewind; removing chip must not delete disk file. */
  readonly sent?: boolean;
}

export interface InlinePaste {
  readonly id: number;
  readonly text: string;
  readonly lineCount: number;
  readonly charCount: number;
}

export const INLINE_PASTE_MIN_CHARS = 500;
export const INLINE_PASTE_MIN_LINES = 8;
export const PASTE_MIN_CHARS = 3000;
export const PASTE_MIN_LINES = 100;
const PREVIEW_LEN = 80;

export const PASTE_HEADER = '# Files pasted by the user:';
export const PASTE_REQUEST = '## My request:';

const FILE_NAME = 'pasted-text.txt';
const UUID_RE = /^[0-9a-f-]{36}$/i;
const PASTE_LINE_RE =
  /^## "(.*)": @"([^"]+[\\/]attachments[\\/][^\\/"]+[\\/]pasted-text\.txt)"$/;
const PASTE_ATTACHMENT_PATH_RE =
  /(?:^|[\\/])attachments[\\/][0-9a-f-]{36}[\\/]pasted-text\.txt$/i;

export function countPasteLines(text: string): number {
  if (!text) return 0;
  return text.split(/\r?\n/).length;
}

export function isLongPaste(text: string): boolean {
  return text.length >= PASTE_MIN_CHARS || countPasteLines(text) >= PASTE_MIN_LINES;
}

export function isInlinePaste(text: string): boolean {
  if (isLongPaste(text)) return false;
  return (
    text.length >= INLINE_PASTE_MIN_CHARS ||
    countPasteLines(text) >= INLINE_PASTE_MIN_LINES
  );
}

export function classifyPaste(text: string): PasteTier {
  if (isLongPaste(text)) return 'attachment';
  if (isInlinePaste(text)) return 'inline';
  return 'short';
}

export function isPasteAttachmentRefPath(rawPath: string | undefined | null): boolean {
  if (!rawPath) return false;
  return PASTE_ATTACHMENT_PATH_RE.test(rawPath.trim());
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

export function formatPasteChip(
  paste:
    | PendingPaste
    | InlinePaste
    | Pick<PendingPaste, 'id' | 'lineCount' | 'charCount'>,
): string {
  if (paste.lineCount <= 1 && paste.charCount > 0) {
    return `[Pasted #${paste.id} · ${paste.charCount} chars]`;
  }
  const unit = paste.lineCount === 1 ? 'line' : 'lines';
  return `[Pasted #${paste.id} · ${paste.lineCount} ${unit}]`;
}

/**
 * Format a unified attachment summary shared by the input box bar and user bubbles,
 * e.g. `2 images attached (17 KB)`, `2 pasted texts attached (15 KB)`,
 * or `2 images, 1 pasted text attached (25 KB)`.
 */
export function formatAttachmentSummary(
  imageCount: number,
  pasteCount: number,
  totalBytesText?: string,
): string {
  const parts: string[] = [];
  if (imageCount > 0) {
    parts.push(`${imageCount} ${imageCount === 1 ? 'image' : 'images'}`);
  }
  if (pasteCount > 0) {
    parts.push(
      `${pasteCount} ${pasteCount === 1 ? 'pasted text' : 'pasted texts'}`,
    );
  }
  const base = `${parts.join(', ')} attached`;
  return totalBytesText ? `${base} (${totalBytesText})` : base;
}

export interface LineSegment {
  readonly text: string;
  readonly isChip: boolean;
}

export interface ChipRange {
  readonly token: string;
  /** Inclusive start index measured in Unicode codepoints. */
  readonly start: number;
  /** Exclusive end index measured in Unicode codepoints. */
  readonly end: number;
}

/**
 * Split a single line into plain text and known inline `[Pasted #N · ...]` chip segments.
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
 * Find all non-overlapping occurrences of known inline chip tokens in `text`,
 * returning Unicode codepoint ranges `[start, end)` in document order.
 */
export function findChipRanges(
  text: string,
  chipTokens: ReadonlySet<string>,
): ChipRange[] {
  if (!text || chipTokens.size === 0) return [];
  const tokens = [...chipTokens].filter(Boolean);
  if (tokens.length === 0) return [];

  const ranges: ChipRange[] = [];
  let pos = 0;
  let cpPos = 0;

  while (pos < text.length) {
    let bestIdx = -1;
    let bestToken = '';
    for (const tok of tokens) {
      const idx = text.indexOf(tok, pos);
      if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) {
        bestIdx = idx;
        bestToken = tok;
      }
    }
    if (bestIdx === -1) break;

    if (bestIdx > pos) {
      cpPos += Array.from(text.slice(pos, bestIdx)).length;
    }
    const tokenCpLen = Array.from(bestToken).length;
    ranges.push({ token: bestToken, start: cpPos, end: cpPos + tokenCpLen });
    cpPos += tokenCpLen;
    pos = bestIdx + bestToken.length;
  }

  return ranges;
}

/**
 * If the cursor (measured in Unicode codepoints) sits immediately after a known
 * inline paste chip token, return its `[start, end)` codepoint range for atomic deletion/jump.
 */
export function findChipEndingAtCursor(
  text: string,
  cursor: number,
  chipTokens: ReadonlySet<string>,
): ChipRange | null {
  if (cursor <= 0 || chipTokens.size === 0) return null;
  for (const range of findChipRanges(text, chipTokens)) {
    if (range.end === cursor) return range;
  }
  return null;
}

/**
 * If the cursor (measured in Unicode codepoints) sits immediately before a known
 * inline paste chip token, return its `[start, end)` codepoint range for atomic forward delete/jump.
 */
export function findChipStartingAtCursor(
  text: string,
  cursor: number,
  chipTokens: ReadonlySet<string>,
): ChipRange | null {
  if (cursor < 0 || chipTokens.size === 0) return null;
  for (const range of findChipRanges(text, chipTokens)) {
    if (range.start === cursor) return range;
  }
  return null;
}

/**
 * If the cursor sits strictly inside a known inline chip (`start < cursor < end`),
 * return that chip's range so navigation can snap outside it.
 */
export function findChipContainingCursor(
  text: string,
  cursor: number,
  chipTokens: ReadonlySet<string>,
): ChipRange | null {
  if (cursor <= 0 || chipTokens.size === 0) return null;
  for (const range of findChipRanges(text, chipTokens)) {
    if (range.start < cursor && cursor < range.end) return range;
  }
  return null;
}

/**
 * Single-pass expansion of all known Tier-2 inline paste tokens back into their
 * verbatim pasted content. Single-pass ensures pasted content that happens to
 * look like another chip token is never double-expanded.
 */
export function expandInlinePastes(
  text: string,
  inlinePastes: ReadonlyMap<string, InlinePaste>,
): string {
  if (!text || inlinePastes.size === 0) return text;
  const tokens = [...inlinePastes.keys()].filter(Boolean);
  if (tokens.length === 0) return text;

  let out = '';
  let pos = 0;
  while (pos < text.length) {
    let bestIdx = -1;
    let bestToken = '';
    for (const tok of tokens) {
      const idx = text.indexOf(tok, pos);
      if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) {
        bestIdx = idx;
        bestToken = tok;
      }
    }
    if (bestIdx === -1) {
      out += text.slice(pos);
      break;
    }
    if (bestIdx > pos) {
      out += text.slice(pos, bestIdx);
    }
    const paste = inlinePastes.get(bestToken);
    out += paste ? paste.text : bestToken;
    pos = bestIdx + bestToken.length;
  }
  return out;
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
