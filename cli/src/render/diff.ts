import type { RenderBodyLine, RenderBodyView } from './tools/types.js';
import { truncateEnd } from './terminalText.js';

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
    diffText: text,
  };
}

export interface FormatDiffOptions {
  readonly maxLines?: number;
  readonly terminalWidth: number;
  readonly lang?: 'zh' | 'en';
  readonly expanded?: boolean;
}

export function formatDiffBody(
  diffContent: DiffContent,
  options: FormatDiffOptions,
): RenderBodyView {
  const maxLines = options.maxLines ?? 25;
  // 行号只占单列，宽度按最大行号位数决定
  let maxLineNo = 0;
  for (const hunk of diffContent.patch) {
    maxLineNo = Math.max(
      maxLineNo,
      hunk.oldStart + hunk.oldLines - 1,
      hunk.newStart + hunk.newLines - 1,
    );
  }
  const numWidth = String(Math.max(1, maxLineNo)).length;
  const maxCodeWidth = Math.max(20, options.terminalWidth - numWidth - 9);
  const allLines: RenderBodyLine[] = [];

  for (let hIdx = 0; hIdx < diffContent.patch.length; hIdx++) {
    const hunk = diffContent.patch[hIdx];
    if (hIdx > 0 || diffContent.patch.length > 1) {
      allLines.push({
        spans: [
          {
            text: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
            color: 'accent',
            dim: true,
          },
        ],
      });
    }

    let oldNo = hunk.oldStart;
    let newNo = hunk.newStart;
    const rawLines =
      hunk.lines.length > 0
        ? hunk.lines
        : diffContent.diffText
          ? diffContent.diffText.split(/\r?\n/).map((l) => `+${l}`)
          : [];
    for (const line of rawLines) {
      const marker = line[0] ?? ' ';
      const code = truncateEnd(line.slice(1), maxCodeWidth);

      if (marker === '+') {
        const gutter = `${String(newNo).padStart(numWidth)} `;
        newNo++;
        allLines.push({
          spans: [
            { text: gutter, color: 'muted', dim: true },
            { text: `+ ${code}`, color: 'diffAdd' },
          ],
        });
      } else if (marker === '-') {
        const gutter = `${String(oldNo).padStart(numWidth)} `;
        oldNo++;
        allLines.push({
          spans: [
            { text: gutter, color: 'muted', dim: true },
            { text: `- ${code}`, color: 'diffRemove' },
          ],
        });
      } else {
        const gutter = `${String(newNo).padStart(numWidth)} `;
        oldNo++;
        newNo++;
        allLines.push({
          spans: [
            { text: gutter, color: 'muted', dim: true },
            { text: `  ${code}`, color: 'muted' },
          ],
        });
      }
    }
  }

  const totalLines = allLines.length;
  if (totalLines > maxLines) {
    const omitted = totalLines - maxLines;
    const hint = !options.expanded
      ? options.lang === 'en'
        ? ' (Ctrl+O to expand)'
        : '（Ctrl+O 展开）'
      : '';
    return {
      lines: allLines.slice(0, maxLines),
      totalLines,
      truncated: true,
      truncationHint: {
        position: 'bottom',
        text:
          options.lang === 'en'
            ? `… ${omitted} more diff lines${hint}`
            : `… 还有 ${omitted} 行变更${hint}`,
      },
    };
  }

  return {
    lines: allLines,
    totalLines,
    truncated: false,
  };
}
