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

/**
 * Pure terminal Markdown renderer producing styled lines for Ink `<Text>`.
 * Handles headings, lists, blockquotes, horizontal rules, inline code/bold/links,
 * and fenced code blocks (including unclosed fences during streaming).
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

  for (const rawLine of rawLines) {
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
          { text: `${bulletMatch[1]}• `, color: 'accent' },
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

    result.push({ spans: parseInlineMarkdown(rawLine, options) });
  }

  return result;
}
