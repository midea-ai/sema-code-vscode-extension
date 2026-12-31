import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SGR_UNDERLINE_COLOR_RESET = '\x1b[59m';
export const OSC8_PREFIX = '\x1b]8;;';
// BEL (\x07) is universally supported by modern terminals and preserved cleanly
// by Ink's @alcalzone/ansi-tokenize and wrap-ansi pipeline.
export const OSC8_TERMINATOR = '\x07';

const EXISTS_CACHE_TTL_MS = 2_000;
const EXISTS_CACHE_MAX_SIZE = 512;

interface CacheEntry {
  readonly exists: boolean;
  readonly expiresAt: number;
}

const existsCache = new Map<string, CacheEntry>();

export function clearFileExistsCache(): void {
  existsCache.clear();
}

function cachedExistsSync(absPath: string): boolean {
  const now = Date.now();
  const cached = existsCache.get(absPath);
  if (cached && cached.expiresAt > now) {
    return cached.exists;
  }

  let exists = false;
  try {
    exists = existsSync(absPath);
  } catch {
    exists = false;
  }

  if (existsCache.size >= EXISTS_CACHE_MAX_SIZE) {
    existsCache.clear();
  }
  existsCache.set(absPath, { exists, expiresAt: now + EXISTS_CACHE_TTL_MS });
  return exists;
}

function stripLocationSuffix(candidate: string): string {
  return candidate
    .replace(/#L\d+(?:-L?\d+)?$/i, '')
    .replace(/:\d+(?:(?::\d+)|(?:[-~]\d+))?$/, '');
}

function isDegeneratePath(p: string): boolean {
  return (
    !p ||
    p === '.' ||
    p === '..' ||
    p === '/' ||
    p === '\\' ||
    p === '~' ||
    p === '~/' ||
    p === '~\\'
  );
}

/**
 * Resolves a candidate local file or directory path (relative to `workingDir`,
 * absolute, `~/...`, or `file://...`) into a canonical `file:///...` URL when
 * the target exists on disk. Returns `null` if it is not a local path or does
 * not exist.
 */
export function resolveLocalFileUrl(
  rawPath: string,
  workingDir?: string,
  existsFn: (absPath: string) => boolean = cachedExistsSync,
): string | null {
  if (!rawPath || rawPath.length > 260 || /[\r\n\0]/.test(rawPath)) {
    return null;
  }

  // Reject non-file URL schemes (http://, https://, mailto:, etc.)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(rawPath) && !/^file:\/\//i.test(rawPath)) {
    return null;
  }
  if (/^mailto:/i.test(rawPath)) {
    return null;
  }

  let candidate = rawPath;

  if (/^file:\/\//i.test(candidate)) {
    const withoutAnchor = candidate.replace(/#.*$/, '');
    const withoutLine = withoutAnchor.replace(/:\d+(?:(?::\d+)|(?:[-~]\d+))?$/, '');
    try {
      const absPath = fileURLToPath(withoutLine);
      if (isDegeneratePath(absPath)) return null;
      return existsFn(absPath) ? pathToFileURL(absPath).href : null;
    } catch {
      return null;
    }
  }

  const stripped = stripLocationSuffix(candidate);
  if (isDegeneratePath(stripped)) {
    return null;
  }

  let expanded = stripped;
  if (expanded.startsWith('~/') || expanded.startsWith('~\\')) {
    const home = homedir();
    if (!home) return null;
    expanded = join(home, expanded.slice(2));
  }

  let absPath: string;
  if (isAbsolute(expanded)) {
    absPath = resolve(expanded);
  } else if (workingDir) {
    absPath = resolve(workingDir, expanded);
  } else {
    return null;
  }

  if (isDegeneratePath(absPath)) {
    return null;
  }

  if (!existsFn(absPath)) {
    return null;
  }

  return pathToFileURL(absPath).href;
}

const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/**
 * Validates and normalizes an external URL (`http://`, `https://`, `mailto:`)
 * for use in OSC 8 terminal hyperlinks. Returns `null` for relative paths,
 * `file://` URLs (handled by `resolveLocalFileUrl`), unsupported schemes, or
 * inputs containing control characters.
 */
export function resolveExternalUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048 || /[\r\n\0\x1b\x07]/.test(trimmed)) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (!ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) {
    return null;
  }

  if (
    (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
    !parsed.hostname
  ) {
    return null;
  }

  if (parsed.protocol === 'mailto:' && !parsed.pathname) {
    return null;
  }

  const href = parsed.href;
  if (/[\r\n\0\x1b\x07]/.test(href)) {
    return null;
  }
  return href;
}

export function formatUnderlineColorAnsi(hexColor?: string): string | null {
  if (!hexColor) return null;
  const match = hexColor.trim().match(/^#?([0-9a-fA-F]{6})$/);
  if (!match) return null;
  const hex = match[1];
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return `\x1b[58:2::${r}:${g}:${b}m`;
}

/**
 * Wraps display text in a pure OSC 8 hyperlink sequence without SGR 4/4:5
 * underline codes, optionally setting an independent underline color via
 * SGR 58 (e.g. theme `subtle`). Terminals like iTerm2 natively render OSC 8
 * hyperlinks with a dashed underline, preview `file:///...` in the bottom-left
 * on Cmd+Hover, and open the file/folder on Cmd+Click; omitting SGR 4/4:5
 * avoids terminals degrading extended underline codes into a solid underline.
 */
export function formatTerminalHyperlink(
  text: string,
  href?: string,
  underlineColorHex?: string,
): string {
  if (!text || !href) return text;
  const colorOn = formatUnderlineColorAnsi(underlineColorHex);
  const inner = colorOn
    ? `${colorOn}${text}${SGR_UNDERLINE_COLOR_RESET}`
    : text;
  return `${OSC8_PREFIX}${href}${OSC8_TERMINATOR}${inner}${OSC8_PREFIX}${OSC8_TERMINATOR}`;
}
