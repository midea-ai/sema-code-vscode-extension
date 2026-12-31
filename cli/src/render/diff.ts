import stringWidth from 'string-width';
import { t } from '../i18n/index.js';
import {
  detectLanguageFromPath,
  highlightCodeBlock,
  type SyntaxLanguage,
} from './codeHighlight.js';
import {
  formatExpandHintSuffix,
  type ExpandLevel,
} from './expandHint.js';
import { truncateEnd } from './terminalText.js';
import type { ThemeColor } from './theme.js';
import type { RenderBodyLine, RenderBodyView, StyledSpan } from './tools/types.js';

export interface DiffHunk {
  readonly oldStart: number;
  readonly oldLines: number;
  readonly newStart: number;
  readonly newLines: number;
  readonly lines: readonly string[];
}

export interface DiffContent {
  readonly type: string;
  readonly patch: readonly DiffHunk[];
  readonly diffText?: string;
}

export interface WordDiffPart {
  readonly value: string;
  readonly added?: boolean;
  readonly removed?: boolean;
}

interface RenderRow {
  readonly type: 'context' | 'added' | 'removed' | 'meta' | 'separator';
  readonly oldLineNumber?: number;
  readonly newLineNumber?: number;
  readonly content: string;
  diffParts?: WordDiffPart[];
}

const MAX_CONTEXT_LINES = 2;
const WORD_DIFF_MAX_CHANGE_RATIO = 0.5;
const MAX_LCS_CELLS = 40_000;

const EXTENDED_WORD_CHARS =
  'a-zA-Z0-9_\\u{C0}-\\u{FF}\\u{D8}-\\u{F6}\\u{F8}-\\u{2C6}\\u{2C8}-\\u{2D7}\\u{2DE}-\\u{2FF}\\u{1E00}-\\u{1EFF}';
const WORD_WITH_SPACE_RE = new RegExp(
  `(\\r?\\n)|[${EXTENDED_WORD_CHARS}]+|[^\\S\\n\\r]+|[^${EXTENDED_WORD_CHARS}]`,
  'ug',
);

function tokenizeWordsWithSpace(text: string): string[] {
  return text.match(WORD_WITH_SPACE_RE) ?? [];
}

function pushWordDiffPart(
  parts: WordDiffPart[],
  value: string,
  added?: boolean,
  removed?: boolean,
): void {
  if (!value) return;
  const last = parts[parts.length - 1];
  if (last && Boolean(last.added) === Boolean(added) && Boolean(last.removed) === Boolean(removed)) {
    parts[parts.length - 1] = {
      value: last.value + value,
      ...(added ? { added: true } : {}),
      ...(removed ? { removed: true } : {}),
    };
  } else {
    parts.push({
      value,
      ...(added ? { added: true } : {}),
      ...(removed ? { removed: true } : {}),
    });
  }
}

/**
 * Zero-dependency word-level diff preserving whitespace, matching `diff`'s
 * `diffWordsWithSpace` tokenization and semantics used by VS Code's UpdateCodeDiff.
 */
export function diffWordsWithSpace(
  oldStr: string,
  newStr: string,
): WordDiffPart[] {
  if (oldStr === newStr) {
    return oldStr ? [{ value: oldStr }] : [];
  }

  const a = tokenizeWordsWithSpace(oldStr);
  const b = tokenizeWordsWithSpace(newStr);

  let prefix = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefix < minLen && a[prefix] === b[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const parts: WordDiffPart[] = [];
  if (prefix > 0) {
    pushWordDiffPart(parts, a.slice(0, prefix).join(''));
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);
  const m = midA.length;
  const n = midB.length;

  if (m === 0 && n > 0) {
    pushWordDiffPart(parts, midB.join(''), true, false);
  } else if (n === 0 && m > 0) {
    pushWordDiffPart(parts, midA.join(''), false, true);
  } else if (m > 0 && n > 0) {
    if (m * n > MAX_LCS_CELLS) {
      pushWordDiffPart(parts, midA.join(''), false, true);
      pushWordDiffPart(parts, midB.join(''), true, false);
    } else {
      const stride = n + 1;
      const dp = new Uint16Array((m + 1) * stride);
      for (let i = m - 1; i >= 0; i--) {
        const rowOffset = i * stride;
        const nextRowOffset = (i + 1) * stride;
        for (let j = n - 1; j >= 0; j--) {
          if (midA[i] === midB[j]) {
            dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
          } else {
            const down = dp[nextRowOffset + j];
            const right = dp[rowOffset + j + 1];
            dp[rowOffset + j] = down >= right ? down : right;
          }
        }
      }

      let i = 0;
      let j = 0;
      while (i < m && j < n) {
        if (midA[i] === midB[j]) {
          pushWordDiffPart(parts, midA[i]);
          i++;
          j++;
        } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
          pushWordDiffPart(parts, midA[i], false, true);
          i++;
        } else {
          pushWordDiffPart(parts, midB[j], true, false);
          j++;
        }
      }
      while (i < m) {
        pushWordDiffPart(parts, midA[i], false, true);
        i++;
      }
      while (j < n) {
        pushWordDiffPart(parts, midB[j], true, false);
        j++;
      }
    }
  }

  if (suffix > 0) {
    pushWordDiffPart(parts, a.slice(a.length - suffix).join(''));
  }

  return parts;
}

export function isDiffContent(value: unknown): value is DiffContent {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    'patch' in value &&
    Array.isArray((value as DiffContent).patch)
  );
}

export function countDiffChanges(diffContent: DiffContent): {
  addedCount: number;
  removedCount: number;
} {
  let added = 0;
  let removed = 0;

  if (diffContent.type === 'new') {
    for (const hunk of diffContent.patch) {
      added += hunk.newLines;
    }
  } else {
    for (const hunk of diffContent.patch) {
      for (const line of hunk.lines) {
        if (line.startsWith('+')) added++;
        else if (line.startsWith('-')) removed++;
      }
    }
  }

  return { addedCount: added, removedCount: removed };
}

export function stringToDiffContent(text: string): DiffContent {
  const rawLines = text.split(/\r?\n/);
  const lines = rawLines.map((line) => `+${line}`);
  return {
    type: 'new',
    patch: [
      {
        oldStart: 0,
        oldLines: 0,
        newStart: 1,
        newLines: rawLines.length,
        lines,
      },
    ],
    diffText: '',
  };
}

function normalizeCodeLine(text: string): string {
  return text.replace(/\t/g, '  ');
}

function processPatchToRows(diffContent: DiffContent): RenderRow[] {
  const rows: RenderRow[] = [];

  (diffContent.patch || []).forEach((hunk, index) => {
    if (index > 0) {
      rows.push({ type: 'separator', content: '' });
    }

    let currentOldLine = hunk.oldStart;
    let currentNewLine = hunk.newStart;
    const hunkRows: RenderRow[] = [];

    for (const line of hunk.lines) {
      if (line.startsWith('\\ No newline')) continue;

      const marker = line[0];
      const content = normalizeCodeLine(line.slice(1));

      if (marker === '-') {
        hunkRows.push({
          type: 'removed',
          oldLineNumber: currentOldLine++,
          content,
        });
      } else if (marker === '+') {
        hunkRows.push({
          type: 'added',
          newLineNumber: currentNewLine++,
          content,
        });
      } else {
        hunkRows.push({
          type: 'context',
          oldLineNumber: currentOldLine++,
          newLineNumber: currentNewLine++,
          content,
        });
      }
    }

    const firstChangeIdx = hunkRows.findIndex(
      (r) => r.type === 'added' || r.type === 'removed',
    );
    if (firstChangeIdx !== -1) {
      let lastChangeIdx = hunkRows.length - 1;
      while (
        lastChangeIdx > firstChangeIdx &&
        hunkRows[lastChangeIdx].type === 'context'
      ) {
        lastChangeIdx--;
      }
      const start = Math.max(0, firstChangeIdx - MAX_CONTEXT_LINES);
      const end = Math.min(hunkRows.length, lastChangeIdx + 1 + MAX_CONTEXT_LINES);
      rows.push(...hunkRows.slice(start, end));
    } else {
      rows.push(...hunkRows);
    }
  });

  if (diffContent.diffText) {
    rows.push({ type: 'meta', content: diffContent.diffText });
  }

  return rows;
}

/**
 * Compute word-level diffs for adjacent removed/added line pairs,
 * mirroring VS Code UpdateCodeDiff's `computeWordDiffs`.
 */
function computeWordDiffs(rows: RenderRow[]): RenderRow[] {
  const result = rows.map((row) => ({ ...row }));
  let i = 0;

  while (i < result.length) {
    if (result[i].type === 'removed') {
      const removedStart = i;
      while (i < result.length && result[i].type === 'removed') i++;
      const removedEnd = i;

      const addedStart = i;
      while (i < result.length && result[i].type === 'added') i++;
      const addedEnd = i;

      const pairCount = Math.min(removedEnd - removedStart, addedEnd - addedStart);
      for (let k = 0; k < pairCount; k++) {
        const removedIdx = removedStart + k;
        const addedIdx = addedStart + k;
        const changes = diffWordsWithSpace(
          result[removedIdx].content,
          result[addedIdx].content,
        );
        const total = changes.reduce((s, c) => s + c.value.length, 0);
        const changed = changes.reduce(
          (s, c) => s + (c.added || c.removed ? c.value.length : 0),
          0,
        );
        if (total === 0 || changed / total <= WORD_DIFF_MAX_CHANGE_RATIO) {
          result[removedIdx].diffParts = changes.filter((c) => !c.added);
          result[addedIdx].diffParts = changes.filter((c) => !c.removed);
        }
      }
    } else {
      i++;
    }
  }

  return result;
}

/**
 * Overlay word-level diff background highlights on top of syntax-highlighted spans.
 * Preserves each token's syntax foreground color while upgrading changed character
 * ranges to `diffAddHighlightBg` / `diffRemoveHighlightBg`.
 */
function applyWordDiffOverlay(
  syntaxSpans: readonly StyledSpan[],
  diffParts: readonly WordDiffPart[] | undefined,
  lineType: 'added' | 'removed',
): StyledSpan[] {
  const baseBg: ThemeColor =
    lineType === 'added' ? 'diffAddBg' : 'diffRemoveBg';
  const highlightBg: ThemeColor =
    lineType === 'added' ? 'diffAddHighlightBg' : 'diffRemoveHighlightBg';

  if (!diffParts || diffParts.length === 0) {
    return syntaxSpans.map((span) => ({ ...span, bgColor: baseBg }));
  }

  const ranges: Array<[number, number]> = [];
  let pos = 0;
  for (const part of diffParts) {
    const mark = lineType === 'removed' ? Boolean(part.removed) : Boolean(part.added);
    if (mark && part.value.length > 0) {
      ranges.push([pos, pos + part.value.length]);
    }
    pos += part.value.length;
  }

  if (ranges.length === 0) {
    return syntaxSpans.map((span) => ({ ...span, bgColor: baseBg }));
  }

  const out: StyledSpan[] = [];
  let cursor = 0;
  let rangeIdx = 0;

  for (const span of syntaxSpans) {
    const spanStart = cursor;
    const spanEnd = cursor + span.text.length;
    let local = spanStart;

    while (local < spanEnd) {
      while (rangeIdx < ranges.length && ranges[rangeIdx][1] <= local) {
        rangeIdx++;
      }

      if (rangeIdx >= ranges.length || ranges[rangeIdx][0] >= spanEnd) {
        out.push({
          ...span,
          text: span.text.slice(local - spanStart),
          bgColor: baseBg,
        });
        break;
      }

      const [rStart, rEnd] = ranges[rangeIdx];
      if (local < rStart) {
        const segEnd = Math.min(rStart, spanEnd);
        out.push({
          ...span,
          text: span.text.slice(local - spanStart, segEnd - spanStart),
          bgColor: baseBg,
        });
        local = segEnd;
      } else {
        const segEnd = Math.min(rEnd, spanEnd);
        out.push({
          ...span,
          text: span.text.slice(local - spanStart, segEnd - spanStart),
          bgColor: highlightBg,
        });
        local = segEnd;
      }
    }

    cursor = spanEnd;
  }

  return out;
}

function truncateSpansEnd(
  spans: readonly StyledSpan[],
  maxWidth: number,
  ellipsisBg?: ThemeColor,
): { readonly spans: StyledSpan[]; readonly width: number } {
  if (maxWidth <= 0) return { spans: [], width: 0 };

  let totalWidth = 0;
  for (const span of spans) {
    totalWidth += stringWidth(span.text);
  }
  if (totalWidth <= maxWidth) {
    return { spans: [...spans], width: totalWidth };
  }
  if (maxWidth === 1) {
    return {
      spans: [
        {
          text: '…',
          color: 'muted',
          dim: ellipsisBg ? undefined : true,
          bgColor: ellipsisBg,
        },
      ],
      width: 1,
    };
  }

  const budget = maxWidth - 1;
  const out: StyledSpan[] = [];
  let used = 0;

  for (const span of spans) {
    if (used >= budget) break;
    const spanWidth = stringWidth(span.text);
    if (used + spanWidth <= budget) {
      out.push(span);
      used += spanWidth;
      continue;
    }

    let kept = '';
    for (const ch of span.text) {
      const w = stringWidth(ch);
      if (used + w > budget) break;
      kept += ch;
      used += w;
    }
    if (kept) {
      out.push({ ...span, text: kept });
    }
    break;
  }

  out.push({
    text: '…',
    color: 'muted',
    dim: ellipsisBg ? undefined : true,
    bgColor: ellipsisBg,
  });

  return { spans: out, width: used + 1 };
}

export interface FormatDiffOptions {
  readonly maxLines?: number;
  readonly terminalWidth: number;
  readonly lang?: 'zh' | 'en';
  readonly expanded?: boolean;
  readonly expandLevel?: ExpandLevel;
  readonly hasToolGroups?: boolean;
  readonly filePath?: string;
  readonly language?: SyntaxLanguage;
}

export function formatDiffBody(
  diffContent: DiffContent,
  options: FormatDiffOptions,
): RenderBodyView {
  const maxLines = options.maxLines ?? 14;
  const lang = options.lang ?? 'zh';
  const language = options.language ?? detectLanguageFromPath(options.filePath);

  const rows = computeWordDiffs(processPatchToRows(diffContent));

  // Build per-row syntax-highlighted spans using dual-view block highlighting
  // so multi-line constructs preserve accurate context (mirrors UpdateCodeDiff).
  const oldEntries: { idx: number; content: string }[] = [];
  const newEntries: { idx: number; content: string }[] = [];

  rows.forEach((row, index) => {
    if (row.type === 'context') {
      oldEntries.push({ idx: index, content: row.content });
      newEntries.push({ idx: index, content: row.content });
    } else if (row.type === 'removed') {
      oldEntries.push({ idx: index, content: row.content });
    } else if (row.type === 'added') {
      newEntries.push({ idx: index, content: row.content });
    }
  });

  const oldHL = highlightCodeBlock(
    oldEntries.map((e) => e.content),
    language,
  );
  const newHL = highlightCodeBlock(
    newEntries.map((e) => e.content),
    language,
  );

  const highlightedMap = new Map<number, StyledSpan[]>();
  oldEntries.forEach((e, i) => highlightedMap.set(e.idx, oldHL[i]));
  newEntries.forEach((e, i) => highlightedMap.set(e.idx, newHL[i]));

  // Single-column line number gutter width derived from rendered rows
  let maxLineNo = 1;
  for (const row of rows) {
    if (row.oldLineNumber !== undefined) {
      maxLineNo = Math.max(maxLineNo, row.oldLineNumber);
    }
    if (row.newLineNumber !== undefined) {
      maxLineNo = Math.max(maxLineNo, row.newLineNumber);
    }
  }
  const numWidth = String(maxLineNo).length;
  // 2-space body indent + line gutter + space + "+ " marker + 1 safety col
  const maxCodeWidth = Math.max(20, options.terminalWidth - numWidth - 6);
  const fullRowWidth = numWidth + 3 + maxCodeWidth;

  const allLines: RenderBodyLine[] = [];

  rows.forEach((row, index) => {
    if (row.type === 'separator') {
      allLines.push({
        wrap: 'truncate-end',
        spans: [
          { text: ' '.repeat(numWidth + 3) },
          { text: '┄'.repeat(maxCodeWidth), color: 'subtle' },
        ],
      });
      return;
    }

    if (row.type === 'meta') {
      allLines.push({
        wrap: 'truncate-end',
        spans: [
          {
            text: truncateEnd(row.content, fullRowWidth),
            color: 'subtle',
          },
        ],
      });
      return;
    }

    const baseSyntax =
      highlightedMap.get(index) ?? (row.content ? [{ text: row.content }] : []);

    if (row.type === 'added' || row.type === 'removed') {
      const isAdded = row.type === 'added';
      const lineNo = isAdded ? row.newLineNumber : row.oldLineNumber;
      const rowBg: ThemeColor = isAdded ? 'diffAddBg' : 'diffRemoveBg';
      const signColor: ThemeColor = isAdded ? 'diffAdd' : 'diffRemove';
      const sign = isAdded ? '+ ' : '- ';
      const gutter = `${lineNo !== undefined ? String(lineNo).padStart(numWidth) : ' '.repeat(numWidth)} `;

      const overlaid = applyWordDiffOverlay(baseSyntax, row.diffParts, row.type);
      const { spans: codeSpans, width } = truncateSpansEnd(
        overlaid,
        maxCodeWidth,
        rowBg,
      );

      const lineSpans: StyledSpan[] = [
        { text: gutter, color: 'primary', dim: true, bgColor: rowBg },
        { text: sign, color: signColor, bgColor: rowBg },
        ...codeSpans,
      ];

      if (width < maxCodeWidth) {
        lineSpans.push({
          text: ' '.repeat(maxCodeWidth - width),
          bgColor: rowBg,
        });
      }

      allLines.push({
        wrap: 'truncate-end',
        spans: lineSpans,
      });
      return;
    }

    // Context row: muted line number + normal syntax-highlighted code
    const gutter = `${row.newLineNumber !== undefined ? String(row.newLineNumber).padStart(numWidth) : ' '.repeat(numWidth)} `;
    const { spans: codeSpans } = truncateSpansEnd(baseSyntax, maxCodeWidth);

    allLines.push({
      wrap: 'truncate-end',
      spans: [
        { text: gutter, color: 'subtle' },
        { text: '  ', color: 'subtle' },
        ...codeSpans,
      ],
    });
  });

  const totalLines = allLines.length;
  if (totalLines > maxLines) {
    const omitted = totalLines - maxLines;
    const hint = formatExpandHintSuffix(Boolean(options.expanded), {
      expandLevel: options.expandLevel,
      hasToolGroups: options.hasToolGroups,
    });
    return {
      lines: allLines.slice(0, maxLines),
      totalLines,
      truncated: true,
      truncationHint: {
        position: 'bottom',
        text: `${t(lang, 'tool.moreDiffLines', { count: omitted })}${hint}`,
      },
    };
  }

  return {
    lines: allLines,
    totalLines,
    truncated: false,
  };
}
