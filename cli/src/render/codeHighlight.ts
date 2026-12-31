import type { ThemeColor } from './theme.js';
import type { StyledSpan } from './tools/types.js';

export type SyntaxLanguage =
  | 'javascript'
  | 'typescript'
  | 'python'
  | 'go'
  | 'rust'
  | 'java'
  | 'c'
  | 'cpp'
  | 'shell'
  | 'json'
  | 'css'
  | 'html'
  | 'yaml'
  | 'sql'
  | 'markdown'
  | 'plaintext';

const EXT_TO_LANGUAGE: Readonly<Record<string, SyntaxLanguage>> = {
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  py: 'python',
  pyw: 'python',
  ipynb: 'python',
  go: 'go',
  rs: 'rust',
  java: 'java',
  kt: 'java',
  kts: 'java',
  c: 'c',
  h: 'c',
  cc: 'cpp',
  cpp: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  fish: 'shell',
  json: 'json',
  jsonc: 'json',
  css: 'css',
  scss: 'css',
  less: 'css',
  html: 'html',
  htm: 'html',
  xml: 'html',
  svg: 'html',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'yaml',
  sql: 'sql',
  md: 'markdown',
  mdx: 'markdown',
  txt: 'plaintext',
};

const JS_TS_KEYWORDS = new Set([
  'as',
  'async',
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'declare',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'from',
  'function',
  'get',
  'if',
  'implements',
  'import',
  'in',
  'instanceof',
  'interface',
  'keyof',
  'let',
  'namespace',
  'new',
  'null',
  'of',
  'override',
  'private',
  'protected',
  'public',
  'readonly',
  'return',
  'set',
  'static',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'type',
  'typeof',
  'undefined',
  'var',
  'void',
  'while',
  'with',
  'yield',
]);

const PYTHON_KEYWORDS = new Set([
  'False',
  'None',
  'True',
  'and',
  'as',
  'assert',
  'async',
  'await',
  'break',
  'class',
  'continue',
  'def',
  'del',
  'elif',
  'else',
  'except',
  'finally',
  'for',
  'from',
  'global',
  'if',
  'import',
  'in',
  'is',
  'lambda',
  'nonlocal',
  'not',
  'or',
  'pass',
  'raise',
  'return',
  'self',
  'try',
  'while',
  'with',
  'yield',
]);

const GO_KEYWORDS = new Set([
  'break',
  'case',
  'chan',
  'const',
  'continue',
  'default',
  'defer',
  'else',
  'fallthrough',
  'false',
  'for',
  'func',
  'go',
  'goto',
  'if',
  'import',
  'interface',
  'map',
  'nil',
  'package',
  'range',
  'return',
  'select',
  'struct',
  'switch',
  'true',
  'type',
  'var',
]);

const RUST_KEYWORDS = new Set([
  'Self',
  'as',
  'async',
  'await',
  'break',
  'const',
  'continue',
  'crate',
  'dyn',
  'else',
  'enum',
  'extern',
  'false',
  'fn',
  'for',
  'if',
  'impl',
  'in',
  'let',
  'loop',
  'match',
  'mod',
  'move',
  'mut',
  'pub',
  'ref',
  'return',
  'self',
  'static',
  'struct',
  'super',
  'trait',
  'true',
  'type',
  'unsafe',
  'use',
  'where',
  'while',
]);

const C_FAMILY_KEYWORDS = new Set([
  'auto',
  'bool',
  'break',
  'case',
  'catch',
  'char',
  'class',
  'const',
  'constexpr',
  'continue',
  'default',
  'delete',
  'do',
  'double',
  'else',
  'enum',
  'explicit',
  'export',
  'extern',
  'false',
  'final',
  'float',
  'for',
  'if',
  'implements',
  'import',
  'inline',
  'int',
  'interface',
  'long',
  'namespace',
  'new',
  'null',
  'nullptr',
  'override',
  'package',
  'private',
  'protected',
  'public',
  'return',
  'short',
  'signed',
  'sizeof',
  'static',
  'struct',
  'super',
  'switch',
  'template',
  'this',
  'throw',
  'throws',
  'true',
  'try',
  'typedef',
  'typename',
  'unsigned',
  'using',
  'virtual',
  'void',
  'volatile',
  'while',
]);

const SHELL_KEYWORDS = new Set([
  'case',
  'do',
  'done',
  'elif',
  'else',
  'esac',
  'export',
  'false',
  'fi',
  'for',
  'function',
  'if',
  'in',
  'local',
  'readonly',
  'return',
  'then',
  'true',
  'unset',
  'until',
  'while',
]);

const SQL_KEYWORDS = new Set([
  'AND',
  'AS',
  'ASC',
  'BY',
  'CREATE',
  'DELETE',
  'DESC',
  'DISTINCT',
  'DROP',
  'FROM',
  'GROUP',
  'HAVING',
  'IN',
  'INNER',
  'INSERT',
  'INTO',
  'IS',
  'JOIN',
  'LEFT',
  'LIMIT',
  'NOT',
  'NULL',
  'ON',
  'OR',
  'ORDER',
  'OUTER',
  'RIGHT',
  'SELECT',
  'SET',
  'TABLE',
  'UNION',
  'UPDATE',
  'VALUES',
  'WHERE',
]);

const GENERIC_KEYWORDS = new Set([
  ...JS_TS_KEYWORDS,
  ...PYTHON_KEYWORDS,
  ...GO_KEYWORDS,
  ...RUST_KEYWORDS,
]);

export function detectLanguageFromPath(filePath?: string): SyntaxLanguage {
  if (!filePath) return 'typescript';
  const cleaned = filePath.trim().replace(/\s+cell:\d+$/i, '');
  const base = cleaned.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return 'typescript';
  const ext = base.slice(dot + 1).toLowerCase();
  return EXT_TO_LANGUAGE[ext] ?? 'typescript';
}

interface LanguageSyntaxProfile {
  readonly keywords: ReadonlySet<string>;
  readonly caseInsensitiveKeywords?: boolean;
  readonly slashLineComment: boolean;
  readonly hashLineComment: boolean;
  readonly dashLineComment: boolean;
  readonly blockComment: boolean;
  readonly backtickString: boolean;
  readonly tripleQuoteString: boolean;
}

function getProfile(language: SyntaxLanguage): LanguageSyntaxProfile | null {
  switch (language) {
    case 'plaintext':
    case 'markdown':
      return null;
    case 'json':
      return {
        keywords: new Set(['true', 'false', 'null']),
        slashLineComment: true,
        hashLineComment: false,
        dashLineComment: false,
        blockComment: true,
        backtickString: false,
        tripleQuoteString: false,
      };
    case 'python':
      return {
        keywords: PYTHON_KEYWORDS,
        slashLineComment: false,
        hashLineComment: true,
        dashLineComment: false,
        blockComment: false,
        backtickString: false,
        tripleQuoteString: true,
      };
    case 'shell':
    case 'yaml':
      return {
        keywords: language === 'shell' ? SHELL_KEYWORDS : new Set(['true', 'false', 'null']),
        slashLineComment: false,
        hashLineComment: true,
        dashLineComment: false,
        blockComment: false,
        backtickString: language === 'shell',
        tripleQuoteString: false,
      };
    case 'sql':
      return {
        keywords: SQL_KEYWORDS,
        caseInsensitiveKeywords: true,
        slashLineComment: false,
        hashLineComment: false,
        dashLineComment: true,
        blockComment: true,
        backtickString: true,
        tripleQuoteString: false,
      };
    case 'go':
      return {
        keywords: GO_KEYWORDS,
        slashLineComment: true,
        hashLineComment: false,
        dashLineComment: false,
        blockComment: true,
        backtickString: true,
        tripleQuoteString: false,
      };
    case 'rust':
      return {
        keywords: RUST_KEYWORDS,
        slashLineComment: true,
        hashLineComment: false,
        dashLineComment: false,
        blockComment: true,
        backtickString: false,
        tripleQuoteString: false,
      };
    case 'java':
    case 'c':
    case 'cpp':
      return {
        keywords: C_FAMILY_KEYWORDS,
        slashLineComment: true,
        hashLineComment: false,
        dashLineComment: false,
        blockComment: true,
        backtickString: false,
        tripleQuoteString: false,
      };
    case 'css':
      return {
        keywords: new Set(['important', 'from', 'to', 'and', 'not', 'only']),
        slashLineComment: true,
        hashLineComment: false,
        dashLineComment: false,
        blockComment: true,
        backtickString: false,
        tripleQuoteString: false,
      };
    case 'html':
      return {
        keywords: new Set(),
        slashLineComment: false,
        hashLineComment: false,
        dashLineComment: false,
        blockComment: false,
        backtickString: false,
        tripleQuoteString: false,
      };
    case 'javascript':
    case 'typescript':
    default:
      return {
        keywords: language === 'javascript' || language === 'typescript'
          ? JS_TS_KEYWORDS
          : GENERIC_KEYWORDS,
        slashLineComment: true,
        hashLineComment: false,
        dashLineComment: false,
        blockComment: true,
        backtickString: true,
        tripleQuoteString: false,
      };
  }
}

type BlockState =
  | { readonly kind: 'normal' }
  | { readonly kind: 'block-comment' }
  | { readonly kind: 'template-string' }
  | { readonly kind: 'triple-quote'; readonly quote: '"""' | "'''" };

function pushToken(
  spans: StyledSpan[],
  text: string,
  color?: ThemeColor,
  dim?: boolean,
): void {
  if (!text) return;
  const last = spans[spans.length - 1];
  if (last && last.color === color && last.dim === dim) {
    spans[spans.length - 1] = { ...last, text: last.text + text };
  } else {
    spans.push({ text, color, dim });
  }
}

function isIdentStart(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 36
  );
}

function isIdentPart(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return isIdentStart(ch) || (code >= 48 && code <= 57);
}

function isDigit(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return code >= 48 && code <= 57;
}

/**
 * Highlights a sequence of code lines as one block so multi-line constructs
 * (block comments, template literals, Python triple-quoted strings) keep
 * accurate context across lines — mirroring UpdateCodeDiff's `highlightBlock`.
 *
 * Guarantees that for every line `i`, `result[i].map(s => s.text).join('') === lines[i]`.
 */
export function highlightCodeBlock(
  lines: readonly string[],
  language: SyntaxLanguage = 'typescript',
): StyledSpan[][] {
  if (lines.length === 0) return [];
  const profile = getProfile(language);
  if (!profile) {
    return lines.map((line) => (line ? [{ text: line }] : []));
  }

  let state: BlockState = { kind: 'normal' };
  const result: StyledSpan[][] = [];

  for (const line of lines) {
    const spans: StyledSpan[] = [];
    let i = 0;
    const len = line.length;

    while (i < len) {
      if (state.kind === 'block-comment') {
        const end = line.indexOf('*/', i);
        if (end === -1) {
          pushToken(spans, line.slice(i), 'subtle');
          i = len;
        } else {
          pushToken(spans, line.slice(i, end + 2), 'subtle');
          i = end + 2;
          state = { kind: 'normal' };
        }
        continue;
      }

      if (state.kind === 'template-string') {
        let j = i;
        while (j < len) {
          if (line[j] === '\\' && j + 1 < len) {
            j += 2;
            continue;
          }
          if (line[j] === '`') {
            j += 1;
            state = { kind: 'normal' };
            break;
          }
          j += 1;
        }
        pushToken(spans, line.slice(i, j), 'string');
        i = j;
        continue;
      }

      if (state.kind === 'triple-quote') {
        const end = line.indexOf(state.quote, i);
        if (end === -1) {
          pushToken(spans, line.slice(i), 'string');
          i = len;
        } else {
          pushToken(spans, line.slice(i, end + 3), 'string');
          i = end + 3;
          state = { kind: 'normal' };
        }
        continue;
      }

      const ch = line[i];
      const next = i + 1 < len ? line[i + 1] : '';

      // Block comment start `/*`
      if (profile.blockComment && ch === '/' && next === '*') {
        const end = line.indexOf('*/', i + 2);
        if (end === -1) {
          pushToken(spans, line.slice(i), 'subtle');
          state = { kind: 'block-comment' };
          i = len;
        } else {
          pushToken(spans, line.slice(i, end + 2), 'subtle');
          i = end + 2;
        }
        continue;
      }

      // Line comments `//`, `#`, `--`
      if (
        (profile.slashLineComment && ch === '/' && next === '/') ||
        (profile.hashLineComment && ch === '#') ||
        (profile.dashLineComment && ch === '-' && next === '-')
      ) {
        pushToken(spans, line.slice(i), 'subtle');
        i = len;
        continue;
      }

      // Triple-quoted string (Python)
      if (
        profile.tripleQuoteString &&
        (line.startsWith('"""', i) || line.startsWith("'''", i))
      ) {
        const quote = line.slice(i, i + 3) as '"""' | "'''";
        const end = line.indexOf(quote, i + 3);
        if (end === -1) {
          pushToken(spans, line.slice(i), 'string');
          state = { kind: 'triple-quote', quote };
          i = len;
        } else {
          pushToken(spans, line.slice(i, end + 3), 'string');
          i = end + 3;
        }
        continue;
      }

      // Backtick template / raw string
      if (profile.backtickString && ch === '`') {
        let j = i + 1;
        let closed = false;
        while (j < len) {
          if (line[j] === '\\' && j + 1 < len) {
            j += 2;
            continue;
          }
          if (line[j] === '`') {
            j += 1;
            closed = true;
            break;
          }
          j += 1;
        }
        pushToken(spans, line.slice(i, j), 'string');
        if (!closed) {
          state = { kind: 'template-string' };
        }
        i = j;
        continue;
      }

      // Single or double quoted string
      if (ch === '"' || ch === "'") {
        // Avoid treating Rust lifetime `'a` as an unclosed string
        if (language === 'rust' && ch === "'") {
          let j = i + 1;
          if (j < len && line[j] === '\\' && j + 2 < len && line[j + 2] === "'") {
            pushToken(spans, line.slice(i, j + 3), 'string');
            i = j + 3;
            continue;
          }
          if (j + 1 < len && line[j + 1] === "'") {
            pushToken(spans, line.slice(i, j + 2), 'string');
            i = j + 2;
            continue;
          }
          pushToken(spans, ch);
          i += 1;
          continue;
        }

        let j = i + 1;
        while (j < len) {
          if (line[j] === '\\' && j + 1 < len) {
            j += 2;
            continue;
          }
          if (line[j] === ch) {
            j += 1;
            break;
          }
          j += 1;
        }
        pushToken(spans, line.slice(i, j), 'string');
        i = j;
        continue;
      }

      // Number literal (hex / binary / decimal / float)
      if (isDigit(ch)) {
        let j = i;
        if (ch === '0' && (next === 'x' || next === 'X' || next === 'b' || next === 'B')) {
          j += 2;
          while (j < len && /[0-9a-fA-F_]/.test(line[j])) j += 1;
        } else {
          while (j < len && /[0-9_]/.test(line[j])) j += 1;
          if (j < len && line[j] === '.' && j + 1 < len && isDigit(line[j + 1])) {
            j += 1;
            while (j < len && /[0-9_]/.test(line[j])) j += 1;
          }
        }
        pushToken(spans, line.slice(i, j), 'number');
        i = j;
        continue;
      }

      // Identifier / keyword
      if (isIdentStart(ch)) {
        let j = i + 1;
        while (j < len && isIdentPart(line[j])) j += 1;
        const word = line.slice(i, j);
        const lookup = profile.caseInsensitiveKeywords ? word.toUpperCase() : word;
        if (profile.keywords.has(lookup)) {
          pushToken(spans, word, 'keyword');
        } else {
          pushToken(spans, word);
        }
        i = j;
        continue;
      }

      // Punctuation / whitespace / other
      pushToken(spans, ch);
      i += 1;
    }

    result.push(spans);
  }

  return result;
}
