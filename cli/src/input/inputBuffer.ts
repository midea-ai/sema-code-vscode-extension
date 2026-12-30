/**
 * Pure, Unicode-codepoint-safe multiline input buffer & Bracketed Paste parser.
 * Works cleanly with Chinese/CJK IME input, emoji, and multiline pastes.
 */

export interface InputBufferState {
  readonly text: string;
  /** Cursor index measured in Unicode codepoints (NOT UTF-16 code units). */
  readonly cursor: number;
}

export function createEmptyBuffer(): InputBufferState {
  return { text: '', cursor: 0 };
}

export function createBufferFromText(text: string): InputBufferState {
  const normalized = normalizeNewlines(text);
  return {
    text: normalized,
    cursor: Array.from(normalized).length,
  };
}

export function normalizeNewlines(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function toChars(text: string): string[] {
  return Array.from(text);
}

export function insertText(
  state: InputBufferState,
  chunk: string,
): InputBufferState {
  if (!chunk) return state;
  const normalized = normalizeNewlines(chunk);
  const chars = toChars(state.text);
  const inserted = toChars(normalized);
  const next = [
    ...chars.slice(0, state.cursor),
    ...inserted,
    ...chars.slice(state.cursor),
  ];
  return {
    text: next.join(''),
    cursor: state.cursor + inserted.length,
  };
}

export function backspace(state: InputBufferState): InputBufferState {
  if (state.cursor <= 0) return state;
  const chars = toChars(state.text);
  chars.splice(state.cursor - 1, 1);
  return {
    text: chars.join(''),
    cursor: state.cursor - 1,
  };
}

export function deleteForward(state: InputBufferState): InputBufferState {
  const chars = toChars(state.text);
  if (state.cursor >= chars.length) return state;
  chars.splice(state.cursor, 1);
  return {
    text: chars.join(''),
    cursor: state.cursor,
  };
}

export function deleteWordBack(state: InputBufferState): InputBufferState {
  if (state.cursor <= 0) return state;
  const chars = toChars(state.text);
  let i = state.cursor;
  while (i > 0 && /\s/.test(chars[i - 1])) i--;
  while (i > 0 && !/\s/.test(chars[i - 1])) i--;
  chars.splice(i, state.cursor - i);
  return {
    text: chars.join(''),
    cursor: i,
  };
}

export function deleteToLineStart(state: InputBufferState): InputBufferState {
  if (state.cursor <= 0) return state;
  const chars = toChars(state.text);
  let lineStart = state.cursor;
  while (lineStart > 0 && chars[lineStart - 1] !== '\n') {
    lineStart--;
  }
  if (lineStart === state.cursor) return state;
  chars.splice(lineStart, state.cursor - lineStart);
  return {
    text: chars.join(''),
    cursor: lineStart,
  };
}

export function deleteToLineEnd(state: InputBufferState): InputBufferState {
  const chars = toChars(state.text);
  let lineEnd = state.cursor;
  while (lineEnd < chars.length && chars[lineEnd] !== '\n') {
    lineEnd++;
  }
  if (lineEnd === state.cursor) return state;
  chars.splice(state.cursor, lineEnd - state.cursor);
  return {
    text: chars.join(''),
    cursor: state.cursor,
  };
}

export function moveLeft(state: InputBufferState): InputBufferState {
  return state.cursor > 0 ? { ...state, cursor: state.cursor - 1 } : state;
}

export function moveRight(state: InputBufferState): InputBufferState {
  const len = toChars(state.text).length;
  return state.cursor < len ? { ...state, cursor: state.cursor + 1 } : state;
}

export function moveLineStart(state: InputBufferState): InputBufferState {
  const chars = toChars(state.text);
  let i = state.cursor;
  while (i > 0 && chars[i - 1] !== '\n') i--;
  return { ...state, cursor: i };
}

export function moveLineEnd(state: InputBufferState): InputBufferState {
  const chars = toChars(state.text);
  let i = state.cursor;
  while (i < chars.length && chars[i] !== '\n') i++;
  return { ...state, cursor: i };
}

export function getCursorLineCol(state: InputBufferState): {
  line: number;
  col: number;
  lines: string[];
} {
  const chars = toChars(state.text);
  let line = 0;
  let col = 0;
  for (let i = 0; i < state.cursor && i < chars.length; i++) {
    if (chars[i] === '\n') {
      line++;
      col = 0;
    } else {
      col++;
    }
  }
  return { line, col, lines: state.text.split('\n') };
}

export function moveVertical(
  state: InputBufferState,
  delta: -1 | 1,
): { state: InputBufferState; atBoundary: boolean } {
  const { line, col, lines } = getCursorLineCol(state);
  const targetLine = line + delta;
  if (targetLine < 0 || targetLine >= lines.length) {
    return { state, atBoundary: true };
  }

  let offset = 0;
  for (let i = 0; i < targetLine; i++) {
    offset += toChars(lines[i]).length + 1;
  }
  const targetCol = Math.min(col, toChars(lines[targetLine]).length);
  return {
    state: { ...state, cursor: offset + targetCol },
    atBoundary: false,
  };
}

export type InputStreamToken =
  | { readonly type: 'data'; readonly value: string }
  | { readonly type: 'paste'; readonly value: string };

const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';

/**
 * Stateful parser separating Bracketed Paste payloads (`\x1b[200~`...`\x1b[201~`)
 * from normal terminal keystrokes, even when escape sequences span chunks.
 */
export class BracketedPasteParser {
  private inPaste = false;
  private pasteBuf = '';
  private pending = '';

  public feed(chunk: string): InputStreamToken[] {
    const tokens: InputStreamToken[] = [];
    let data = this.pending + chunk;
    this.pending = '';

    while (data.length > 0) {
      if (!this.inPaste) {
        const startIdx = data.indexOf(PASTE_START);
        if (startIdx >= 0) {
          if (startIdx > 0) {
            tokens.push({ type: 'data', value: data.slice(0, startIdx) });
          }
          this.inPaste = true;
          this.pasteBuf = '';
          data = data.slice(startIdx + PASTE_START.length);
          continue;
        }

        // Hold back a potential partial PASTE_START prefix at the tail
        const partial = trailingPrefixLen(data, PASTE_START);
        if (partial > 0) {
          const safe = data.slice(0, data.length - partial);
          if (safe) tokens.push({ type: 'data', value: safe });
          this.pending = data.slice(data.length - partial);
          break;
        }

        tokens.push({ type: 'data', value: data });
        break;
      } else {
        const endIdx = data.indexOf(PASTE_END);
        if (endIdx >= 0) {
          this.pasteBuf += data.slice(0, endIdx);
          tokens.push({
            type: 'paste',
            value: normalizeNewlines(this.pasteBuf),
          });
          this.pasteBuf = '';
          this.inPaste = false;
          data = data.slice(endIdx + PASTE_END.length);
          continue;
        }

        const partial = trailingPrefixLen(data, PASTE_END);
        if (partial > 0) {
          this.pasteBuf += data.slice(0, data.length - partial);
          this.pending = data.slice(data.length - partial);
          break;
        }

        this.pasteBuf += data;
        break;
      }
    }

    return tokens;
  }
}

function trailingPrefixLen(text: string, marker: string): number {
  const maxCheck = Math.min(text.length, marker.length - 1);
  for (let len = maxCheck; len >= 1; len--) {
    if (text.endsWith(marker.slice(0, len))) {
      return len;
    }
  }
  return 0;
}
