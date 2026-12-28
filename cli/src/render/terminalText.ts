import { homedir } from 'node:os';
import { relative, isAbsolute } from 'node:path';
import stringWidth from 'string-width';
import stripAnsi from 'strip-ansi';

/**
 * Simulates terminal `\r` carriage-return overwrite behavior (ported from BashBlock.tsx):
 * - `\r\n` and `\n` end the current line
 * - standalone `\r` returns the cursor to column 0 so subsequent characters overwrite
 */
export function processTerminalOutput(text: string): string[] {
  const resultLines: string[] = [];
  let currentLineChars: string[] = [];
  let pos = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\r') {
      if (i + 1 < text.length && text[i + 1] === '\n') {
        resultLines.push(currentLineChars.join(''));
        currentLineChars = [];
        pos = 0;
        i++;
      } else {
        pos = 0;
      }
    } else if (ch === '\n') {
      resultLines.push(currentLineChars.join(''));
      currentLineChars = [];
      pos = 0;
    } else {
      currentLineChars[pos] = ch;
      pos++;
    }
  }

  const lastLine = currentLineChars.join('');
  if (lastLine) {
    resultLines.push(lastLine);
  }

  return resultLines;
}

export function displayWidth(text: string): number {
  return stringWidth(text);
}

export function stripControlAndAnsi(text: string): string {
  return stripAnsi(text);
}

export function truncateEnd(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return '';
  if (displayWidth(text) <= maxWidth) return text;
  if (maxWidth === 1) return '…';

  let width = 0;
  let result = '';
  for (const ch of text) {
    const w = stringWidth(ch);
    if (width + w > maxWidth - 1) break;
    result += ch;
    width += w;
  }
  return result + '…';
}

/**
 * Truncates long paths by keeping the trailing filename segments:
 * `packages/foo/bar/baz/EditBlock.tsx` -> `packages/.../EditBlock.tsx`
 */
export function truncatePathKeepTail(filePath: string, maxWidth: number): string {
  if (maxWidth <= 4 || displayWidth(filePath) <= maxWidth) return filePath;
  const sep = filePath.includes('\\') && !filePath.includes('/') ? '\\' : '/';
  const parts = filePath.split(sep);
  if (parts.length <= 2) {
    return truncateEnd(filePath, maxWidth);
  }

  const tail = parts[parts.length - 1];
  const head = parts[0];
  const prefix = head ? `${head}${sep}…${sep}` : `…${sep}`;

  // Try keeping as many trailing segments as fit
  const kept: string[] = [tail];
  for (let i = parts.length - 2; i >= 1; i--) {
    const candidate = `${prefix}${[parts[i], ...kept].join(sep)}`;
    if (displayWidth(candidate) <= maxWidth) {
      kept.unshift(parts[i]);
    } else {
      break;
    }
  }

  const combined = `${prefix}${kept.join(sep)}`;
  if (displayWidth(combined) <= maxWidth) {
    return combined;
  }
  return `…${sep}${truncateEnd(tail, Math.max(1, maxWidth - 2))}`;
}

export function formatDisplayPath(
  filePath: string,
  workingDir?: string,
): string {
  if (!filePath) return '';
  if (workingDir && isAbsolute(filePath)) {
    const rel = relative(workingDir, filePath);
    if (rel && !rel.startsWith('..') && !isAbsolute(rel)) {
      return rel;
    }
  }
  const home = homedir();
  if (home && (filePath === home || filePath.startsWith(home + '/'))) {
    return '~' + filePath.slice(home.length);
  }
  return filePath;
}

export function collapseToSingleLine(text: string): string {
  return text.replace(/\s*\r?\n\s*/g, ' ').trim();
}
