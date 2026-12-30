import stringWidth from 'string-width';
import { resolveLocalFileUrl } from './fileLinks.js';
import { renderLatexToUnicode } from './latex.js';
import type { RenderBodyLine, StyledSpan } from './tools/types.js';

export interface RenderMarkdownOptions {
  readonly workingDir?: string;
  readonly fileExists?: (absPath: string) => boolean;
}

const CODE_KEYWORDS = new Set([
  'const',
  'let',
  'var',
  'function',
  'return',
  'if',
  'else',
  'for',
  'while',
  'switch',
  'case',
  'break',
  'continue',
  'import',
  'export',
  'from',
  'default',
  'class',
  'interface',
  'type',
  'extends',
  'implements',
  'async',
  'await',
  'try',
  'catch',
  'finally',
  'throw',
  'new',
  'true',
  'false',
  'null',
  'undefined',
  'def',
  'elif',
  'pass',
  'None',
  'True',
  'False',
  'struct',
  'pub',
  'fn',
  'mut',
  'match',
  'package',
  'func',
  'go',
  'defer',
]);

function highlightCodeLine(line: string): StyledSpan[] {
  const trimmed = line.trimStart();
  if (
    trimmed.startsWith('//') ||
    trimmed.startsWith('#') ||
    trimmed.startsWith('/*') ||
    trimmed.startsWith('*')
  ) {
    return [{ text: line, color: 'muted', dim: true }];
  }

  const spans: StyledSpan[] = [];
  const tokenRe =
    /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_]\w*\b|\/\/.*$)/g;
  let lastIndex = 0;

  for (const match of line.matchAll(tokenRe)) {
    const index = match.index ?? 0;
    const token = match[0];
    if (index > lastIndex) {
      spans.push({ text: line.slice(lastIndex, index) });
    }
    if (token.startsWith('//')) {
      spans.push({ text: token, color: 'muted', dim: true });
    } else if (
      token.startsWith('"') ||
      token.startsWith("'") ||
      token.startsWith('`')
    ) {
      spans.push({ text: token, color: 'string' });
    } else if (/^\d/.test(token)) {
      spans.push({ text: token, color: 'number' });
    } else if (CODE_KEYWORDS.has(token)) {
      spans.push({ text: token, color: 'keyword', bold: true });
    } else {
      spans.push({ text: token });
    }
    lastIndex = index + token.length;
  }

  if (lastIndex < line.length) {
    spans.push({ text: line.slice(lastIndex) });
  }
  return spans.length > 0 ? spans : [{ text: '' }];
}

function findInlineMathEnd(text: string, openIdx: number): number {
  // Opening `$` must not be `$$`, must not be escaped, must not be preceded by
  // an alphanumeric character (e.g. `foo$bar`), and must not be followed by space.
  if (openIdx + 1 >= text.length) return -1;
  if (text[openIdx + 1] === '$' || /\s/.test(text[openIdx + 1])) return -1;
  if (openIdx > 0 && (text[openIdx - 1] === '\\' || text[openIdx - 1] === '$')) {
    return -1;
  }
  if (openIdx > 0 && /[A-Za-z0-9]/.test(text[openIdx - 1])) return -1;

  for (let i = openIdx + 1; i < text.length; i++) {
    if (text[i] === '\\') {
      i += 1;
      continue;
    }
    if (text[i] === '$') {
      // Closing `$` must not be preceded by whitespace, must not be `$$`,
      // and must not be immediately followed by a digit (avoids `$10 - $20`).
      if (/\s/.test(text[i - 1])) return -1;
      if (i + 1 < text.length && (text[i + 1] === '$' || /\d/.test(text[i + 1]))) {
        return -1;
      }
      const inner = text.slice(openIdx + 1, i);
      if (!inner.trim()) return -1;
      // Avoid matching a currency amount like `$10, ...` up to a distant `$`
      if (
        /^\d+(?:\.\d+)?(?:\s|[,;:])/.test(inner) &&
        !/[=+\-*/^_<>\\]/.test(inner)
      ) {
        return -1;
      }
      return i;
    }
  }
  return -1;
}

const BARE_FILE_TOKEN_RE =
  /(https?:\/\/[^\s)）\]】"'`<>]+)|(file:\/\/\/[^\s)）\]】"'`<>，。、；：！？]+)|((?:~\/|\.\.?\/|\/)?[A-Za-z0-9_.@\-]+(?:\/[A-Za-z0-9_.@\-]+)+\/?(?::\d+(?:(?::\d+)|(?:[-~]\d+))?)?(?:#L\d+(?:-L?\d+)?)?)|([A-Za-z0-9_.\-]+\/)|([A-Za-z0-9_\-]+\.[A-Za-z0-9]{1,10}(?::\d+(?:(?::\d+)|(?:[-~]\d+))?)?(?:#L\d+(?:-L?\d+)?)?)/g;

function pushPlainTextWithFileLinks(
  spans: StyledSpan[],
  text: string,
  options?: RenderMarkdownOptions,
): void {
  if (!text) return;

  let lastIndex = 0;
  let plainBuf = '';

  const flushPlain = () => {
    if (plainBuf) {
      spans.push({ text: plainBuf });
      plainBuf = '';
    }
  };

  for (const match of text.matchAll(BARE_FILE_TOKEN_RE)) {
    const index = match.index ?? 0;
    const rawToken = match[0];

    if (index > lastIndex) {
      plainBuf += text.slice(lastIndex, index);
    }

    // Skip http(s) URLs so path-like segments inside them are never highlighted as local files
    if (match[1]) {
      plainBuf += rawToken;
      lastIndex = index + rawToken.length;
      continue;
    }

    const trailingPunctMatch = rawToken.match(/[.,;:]+$/);
    const trailingPunct = trailingPunctMatch ? trailingPunctMatch[0] : '';
    const candidate = trailingPunct
      ? rawToken.slice(0, -trailingPunct.length)
      : rawToken;

    const href = candidate
      ? resolveLocalFileUrl(candidate, options?.workingDir, options?.fileExists)
      : null;

    if (href) {
      flushPlain();
      spans.push({
        text: candidate,
        color: 'accent',
        underlineColor: 'muted',
        href,
      });
      if (trailingPunct) {
        plainBuf += trailingPunct;
      }
    } else {
      plainBuf += rawToken;
    }

    lastIndex = index + rawToken.length;
  }

  if (lastIndex < text.length) {
    plainBuf += text.slice(lastIndex);
  }

  flushPlain();
}

function parseInlineMarkdown(
  text: string,
  options?: RenderMarkdownOptions,
): StyledSpan[] {
  const spans: StyledSpan[] = [];
  let buf = '';
  let i = 0;

  const flushBuf = () => {
    if (buf) {
      pushPlainTextWithFileLinks(spans, buf, options);
      buf = '';
    }
  };

  while (i < text.length) {
    // Escaped dollar `\$` renders as literal `$`
    if (text[i] === '\\' && text[i + 1] === '$') {
      buf += '$';
      i += 2;
      continue;
    }

    // Inline code `` `...` `` (never parses LaTeX inside)
    if (text[i] === '`') {
      const close = text.indexOf('`', i + 1);
      if (close > i + 1) {
        flushBuf();
        const code = text.slice(i + 1, close);
        const href = resolveLocalFileUrl(
          code,
          options?.workingDir,
          options?.fileExists,
        );
        spans.push(
          href
            ? { text: code, color: 'accent', underlineColor: 'muted', href }
            : { text: code, color: 'accent' },
        );
        i = close + 1;
        continue;
      }
    }

    // Bold `**...**`
    if (text[i] === '*' && text[i + 1] === '*') {
      const close = text.indexOf('**', i + 2);
      if (close > i + 2) {
        flushBuf();
        spans.push({ text: text.slice(i + 2, close), bold: true });
        i = close + 2;
        continue;
      }
    }

    // Markdown link `[label](url)`
    if (text[i] === '[') {
      const labelClose = text.indexOf(']', i + 1);
      if (labelClose > i + 1 && text[labelClose + 1] === '(') {
        const urlClose = text.indexOf(')', labelClose + 2);
        if (urlClose > labelClose + 2) {
          flushBuf();
          const label = text.slice(i + 1, labelClose);
          const rawUrl = text.slice(labelClose + 2, urlClose);
          let decodedUrl = rawUrl;
          try {
            decodedUrl = decodeURIComponent(rawUrl);
          } catch {
            // keep rawUrl
          }
          const targetForResolve = decodedUrl.replace(
            /#(?!L\d+(?:-L?\d+)?$).*$/i,
            '',
          );
          const href = resolveLocalFileUrl(
            targetForResolve,
            options?.workingDir,
            options?.fileExists,
          );
          if (href) {
            spans.push({
              text: label,
              color: 'accent',
              underlineColor: 'muted',
              href,
            });
          } else {
            spans.push({
              text: label,
              color: 'accent',
              bold: true,
            });
            spans.push({
              text: ` (${rawUrl})`,
              color: 'muted',
              dim: true,
            });
          }
          i = urlClose + 1;
          continue;
        }
      }
    }

    // Inline LaTeX math `$...$`
    if (text[i] === '$') {
      const close = findInlineMathEnd(text, i);
      if (close > i + 1) {
        flushBuf();
        const rawMath = text.slice(i + 1, close);
        spans.push({
          text: renderLatexToUnicode(rawMath),
          color: 'accent',
        });
        i = close + 1;
        continue;
      }
    }

    buf += text[i];
    i += 1;
  }

  flushBuf();
  return spans.length > 0 ? spans : [{ text: '' }];
}

type TableAlignment = 'left' | 'center' | 'right';

const TABLE_DELIMITER_CELL_RE = /^:?-+:?$/;
const TABLE_CELL_PADDING = 1;
const TABLE_MIN_COLUMN_WIDTH = 3;

function splitTableRow(line: string): string[] {
  let body = line.trim();
  if (body.startsWith('|')) body = body.slice(1);
  if (body.endsWith('|')) {
    let backslashes = 0;
    for (let i = body.length - 2; i >= 0 && body[i] === '\\'; i--) {
      backslashes += 1;
    }
    if (backslashes % 2 === 0) body = body.slice(0, -1);
  }

  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '\\' && body[i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function parseTableAlignments(line: string): TableAlignment[] | null {
  const cells = splitTableRow(line);
  if (cells.length === 0) return null;
  const alignments: TableAlignment[] = [];
  for (const cell of cells) {
    if (!TABLE_DELIMITER_CELL_RE.test(cell)) return null;
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    alignments.push(left && right ? 'center' : right ? 'right' : 'left');
  }
  return alignments;
}

function spansDisplayWidth(spans: readonly StyledSpan[]): number {
  let width = 0;
  for (const span of spans) width += stringWidth(span.text);
  return width;
}

function wrapSpans(spans: readonly StyledSpan[], maxWidth: number): StyledSpan[][] {
  const limit = Math.max(1, maxWidth);
  const lines: StyledSpan[][] = [];
  let line: StyledSpan[] = [];
  let lineWidth = 0;
  let buf = '';
  let bufStyle: StyledSpan = { text: '' };

  const flushBuf = () => {
    if (buf) {
      line.push({ ...bufStyle, text: buf });
      buf = '';
    }
  };
  const breakLine = () => {
    flushBuf();
    lines.push(line);
    line = [];
    lineWidth = 0;
  };

  for (const span of spans) {
    for (const ch of span.text) {
      const chWidth = stringWidth(ch);
      if (lineWidth > 0 && lineWidth + chWidth > limit) breakLine();
      bufStyle = span;
      buf += ch;
      lineWidth += chWidth;
    }
    flushBuf();
  }
  flushBuf();
  if (line.length > 0 || lines.length === 0) lines.push(line);
  return lines;
}

function trimTrailingSpaces(spans: readonly StyledSpan[]): StyledSpan[] {
  const out = [...spans];
  while (out.length > 0) {
    const last = out[out.length - 1];
    const trimmed = last.text.replace(/ +$/, '');
    if (trimmed.length === last.text.length) break;
    if (trimmed.length === 0) {
      out.pop();
      continue;
    }
    out[out.length - 1] = { ...last, text: trimmed };
    break;
  }
  return out;
}

function padTableLine(
  spans: readonly StyledSpan[],
  width: number,
  alignment: TableAlignment,
): StyledSpan[] {
  const diff = Math.max(0, width - spansDisplayWidth(spans));
  let left = 0;
  let right = diff;
  if (alignment === 'right') {
    left = diff;
    right = 0;
  } else if (alignment === 'center') {
    left = Math.floor(diff / 2);
    right = diff - left;
  }
  return [
    { text: ' '.repeat(TABLE_CELL_PADDING + left) },
    ...spans,
    { text: ' '.repeat(right + TABLE_CELL_PADDING) },
  ];
}

function renderTable(
  headerCells: string[],
  alignments: TableAlignment[],
  bodyRows: readonly string[][],
  terminalWidth: number,
  options?: RenderMarkdownOptions,
): RenderBodyLine[] {
  const columnCount = headerCells.length;
  const normalize = (cells: readonly string[]): string[] => {
    const out = cells.slice(0, columnCount);
    while (out.length < columnCount) out.push('');
    return out;
  };

  const headerSpans = normalize(headerCells).map((cell) =>
    parseInlineMarkdown(cell, options).map((span) => ({
      ...span,
      bold: true,
      color: span.color ?? 'accent',
    })),
  );
  const bodySpans = bodyRows.map((row) =>
    normalize(row).map((cell) => parseInlineMarkdown(cell, options)),
  );

  const widths = new Array<number>(columnCount).fill(1);
  const measure = (cellSpans: readonly StyledSpan[], j: number) => {
    widths[j] = Math.max(widths[j], spansDisplayWidth(cellSpans));
  };
  headerSpans.forEach(measure);
  bodySpans.forEach((row) => row.forEach(measure));

  const overhead = columnCount * 2 * TABLE_CELL_PADDING + (columnCount - 1);
  const available = Math.max(terminalWidth, overhead + columnCount);
  let total = widths.reduce((sum, w) => sum + w, 0) + overhead;
  while (total > available) {
    let widest = -1;
    for (let j = 0; j < columnCount; j++) {
      if (
        widths[j] > TABLE_MIN_COLUMN_WIDTH &&
        (widest === -1 || widths[j] > widths[widest])
      ) {
        widest = j;
      }
    }
    if (widest === -1) break;
    widths[widest] -= 1;
    total -= 1;
  }

  const joinCells = (cells: readonly StyledSpan[][]): RenderBodyLine => {
    const spans: StyledSpan[] = [];
    cells.forEach((cellSpans, idx) => {
      if (idx > 0) spans.push({ text: '│', color: 'muted', dim: true });
      spans.push(...cellSpans);
    });
    return { spans: trimTrailingSpaces(spans) };
  };

  const renderRow = (
    cells: readonly StyledSpan[][],
    wrapWidths: readonly number[],
  ): RenderBodyLine[] => {
    const wrappedCells = cells.map((cellSpans, j) =>
      wrapSpans(cellSpans, wrapWidths[j]),
    );
    const rowHeight = Math.max(1, ...wrappedCells.map((lines) => lines.length));
    const lines: RenderBodyLine[] = [];
    for (let lineIdx = 0; lineIdx < rowHeight; lineIdx++) {
      const padded = wrappedCells.map((cellLines, j) =>
        padTableLine(cellLines[lineIdx] ?? [], widths[j], alignments[j]),
      );
      lines.push(joinCells(padded));
    }
    return lines;
  };

  const out: RenderBodyLine[] = [];
  out.push(...renderRow(headerSpans, widths));
  out.push({
    spans: [
      {
        text: widths
          .map((w) => '─'.repeat(w + 2 * TABLE_CELL_PADDING))
          .join('┼'),
        color: 'muted',
        dim: true,
      },
    ],
  });
  for (const row of bodySpans) {
    out.push(...renderRow(row, widths));
  }
  return out;
}

/**
 * Pure terminal Markdown renderer producing styled lines for Ink `<Text>`.
 * Handles headings, lists, blockquotes, horizontal rules, tables, inline
 * code/bold/links, and fenced code blocks (including unclosed fences during
 * streaming).
 */
export function renderMarkdown(
  markdown: string,
  terminalWidth = 80,
  options?: RenderMarkdownOptions,
): RenderBodyLine[] {
  const rawLines = markdown.split(/\r?\n/);
  const result: RenderBodyLine[] = [];
  const ruleWidth = Math.min(Math.max(20, terminalWidth - 6), 60);

  let inCodeBlock = false;
  let inMathBlock = false;
  let codeLang = '';

  for (let lineIndex = 0; lineIndex < rawLines.length; lineIndex++) {
    const rawLine = rawLines[lineIndex];
    const fenceMatch = rawLine.match(/^\s*```(.*)$/);
    if (fenceMatch && !inMathBlock) {
      if (!inCodeBlock) {
        inCodeBlock = true;
        codeLang = fenceMatch[1].trim();
        const label = codeLang ? ` ${codeLang} ` : '';
        const side = Math.max(3, Math.floor((ruleWidth - label.length) / 2));
        result.push({
          spans: [
            {
              text: `${'─'.repeat(side)}${label}${'─'.repeat(side)}`,
              color: 'muted',
              dim: true,
            },
          ],
        });
      } else {
        inCodeBlock = false;
        codeLang = '';
        result.push({
          spans: [{ text: '─'.repeat(ruleWidth), color: 'muted', dim: true }],
        });
      }
      continue;
    }

    if (inCodeBlock) {
      result.push({
        spans: [
          { text: '  ', color: 'muted' },
          ...highlightCodeLine(rawLine),
        ],
      });
      continue;
    }

    // Single-line block math `$$ ... $$`
    const singleMathMatch = !inMathBlock
      ? rawLine.match(/^\s*\$\$(.+?)\$\$\s*$/)
      : null;
    if (singleMathMatch) {
      const rendered = renderLatexToUnicode(singleMathMatch[1]);
      result.push({
        spans: [
          { text: '│ ', color: 'accent', bold: true },
          { text: rendered, color: 'accent', bold: true },
        ],
      });
      continue;
    }

    // Multi-line block math delimiter `$$`
    if (/^\s*\$\$\s*$/.test(rawLine)) {
      inMathBlock = !inMathBlock;
      continue;
    }

    if (inMathBlock) {
      const rendered = renderLatexToUnicode(rawLine);
      result.push({
        spans: [
          { text: '│ ', color: 'accent', bold: true },
          { text: rendered, color: 'accent', bold: true },
        ],
      });
      continue;
    }

    // Horizontal rule
    if (/^\s*(?:---|\*\*\*|___)\s*$/.test(rawLine)) {
      result.push({
        spans: [{ text: '─'.repeat(ruleWidth), color: 'muted', dim: true }],
      });
      continue;
    }

    // Headings
    const headingMatch = rawLine.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const prefix = level === 1 ? '' : level === 2 ? '' : '  ';
      result.push({
        spans: [
          {
            text: `${prefix}${headingMatch[2]}`,
            color: level <= 2 ? 'accent' : 'primary',
            bold: true,
          },
        ],
      });
      continue;
    }

    // Blockquote
    const quoteMatch = rawLine.match(/^\s*>\s?(.*)$/);
    if (quoteMatch) {
      result.push({
        spans: [
          { text: '│ ', color: 'muted', dim: true },
          ...parseInlineMarkdown(quoteMatch[1], options),
        ],
      });
      continue;
    }

    // Bullet list
    const bulletMatch = rawLine.match(/^(\s*)[-*+]\s+(.+)$/);
    if (bulletMatch) {
      result.push({
        spans: [
          { text: `${bulletMatch[1]}- `, color: 'accent' },
          ...parseInlineMarkdown(bulletMatch[2], options),
        ],
      });
      continue;
    }

    // Ordered list
    const orderedMatch = rawLine.match(/^(\s*)(\d+\.)\s+(.+)$/);
    if (orderedMatch) {
      result.push({
        spans: [
          { text: `${orderedMatch[1]}${orderedMatch[2]} `, color: 'accent' },
          ...parseInlineMarkdown(orderedMatch[3], options),
        ],
      });
      continue;
    }

    // Table: header row + delimiter row (`| --- | :---: | ---: |`)
    if (
      rawLine.includes('|') &&
      lineIndex + 1 < rawLines.length &&
      rawLines[lineIndex + 1].includes('|')
    ) {
      const alignments = parseTableAlignments(rawLines[lineIndex + 1]);
      const headerCells = splitTableRow(rawLine);
      if (alignments && alignments.length === headerCells.length) {
        const bodyRows: string[][] = [];
        let cursor = lineIndex + 2;
        while (cursor < rawLines.length) {
          const rowLine = rawLines[cursor];
          if (
            !rowLine.includes('|') ||
            rowLine.trim() === '' ||
            /^\s*```/.test(rowLine) ||
            /^\s*\$\$\s*$/.test(rowLine)
          ) {
            break;
          }
          bodyRows.push(splitTableRow(rowLine));
          cursor += 1;
        }
        result.push(
          ...renderTable(headerCells, alignments, bodyRows, terminalWidth, options),
        );
        lineIndex = cursor - 1;
        continue;
      }
    }

    result.push({ spans: parseInlineMarkdown(rawLine, options) });
  }

  return result;
}
