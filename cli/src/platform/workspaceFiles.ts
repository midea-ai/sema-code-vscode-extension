import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Shared file exclusion rules ported from VSCode extension (`src/utils/fileExcludePatterns.ts`).
 */
export const EXCLUDED_NAMES = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  'out',
  '.vscode',
  '.DS_Store',
  '__pycache__',
  '.pytest_cache',
  'venv',
  '.venv',
  '.env',
  '.idea',
  'target',
  'ios',
  'android',
  '.tmp',
  'temp',
  'logs',
  '.gradle',
  'gradle',
  '.m2',
  '.settings',
  '.nuxt',
  '.output',
  '.svelte-kit',
  '.astro',
  '.vuepress',
  '.vitepress',
  '.cache',
  '.parcel-cache',
  'coverage',
  '.nyc_output',
  'storybook-static',
  '.docusaurus',
  '.expo',
  '.react-email',
]);

export const EXCLUDED_FILES = new Set([
  '.project',
  '.classpath',
  '.eslintcache',
  '.DS_Store',
  'Thumbs.db',
]);

export interface FileScore {
  readonly bucket: number;
  readonly stemLen: number;
  readonly depth: number;
}

export interface ScoredItem {
  readonly score: FileScore;
  readonly isDirectory: boolean;
  readonly isOpen: boolean;
}

export interface WorkspaceFileEntry {
  /** Workspace-relative POSIX path (using `/`). */
  readonly path: string;
  readonly isDirectory: boolean;
}

const SEPARATOR_RE = /[-_./\\ ]/;
const DIGIT_RE = /[0-9]/;

function isWordBoundaryAt(s: string, i: number): boolean {
  if (i <= 0) return true;
  const prev = s[i - 1];
  const cur = s[i];
  if (SEPARATOR_RE.test(prev)) return true;
  if (prev >= 'a' && prev <= 'z' && cur >= 'A' && cur <= 'Z') return true;
  if (DIGIT_RE.test(prev) !== DIGIT_RE.test(cur)) return true;
  return false;
}

/**
 * Check if `query` is a fuzzy subsequence of `target` (both lowercased).
 */
export function isSubsequenceMatch(target: string, query: string): boolean {
  if (!query) return true;
  let qi = 0;
  for (let ti = 0; ti < target.length && qi < query.length; ti++) {
    if (target[ti] === query[qi]) {
      qi++;
    }
  }
  return qi === query.length;
}

/**
 * File search scoring ported from `src/utils/fileScoring.ts`, with bucket 6
 * added for subsequence fuzzy matches when substring does not directly match.
 *
 * Lower bucket = higher priority:
 *   0 - exact basename match
 *   1 - exact stem match (files only)
 *   2 - basename prefix match
 *   3 - basename word-boundary substring match
 *   4 - basename substring match
 *   5 - path substring match
 *   6 - path subsequence fuzzy match
 */
export function scoreItem(
  itemPath: string,
  isDirectory: boolean,
  query: string,
  isSubsequenceOnly = false,
): FileScore {
  const name = itemPath.split('/').pop() || itemPath;
  const lowerName = name.toLowerCase();
  const dotIdx = name.lastIndexOf('.');
  const stem = !isDirectory && dotIdx > 0 ? name.substring(0, dotIdx) : name;

  let bucket: number;
  if (isSubsequenceOnly) {
    bucket = 6;
  } else if (lowerName === query) {
    bucket = 0;
  } else if (!isDirectory && stem.toLowerCase() === query) {
    bucket = 1;
  } else if (lowerName.startsWith(query)) {
    bucket = 2;
  } else if (lowerName.includes(query)) {
    bucket = isWordBoundaryAt(name, lowerName.indexOf(query)) ? 3 : 4;
  } else {
    bucket = 5;
  }

  return {
    bucket,
    stemLen: stem.length,
    depth: (itemPath.match(/\//g) || []).length,
  };
}

export function compareScored(a: ScoredItem, b: ScoredItem): number {
  if (a.score.bucket !== b.score.bucket) {
    return a.score.bucket - b.score.bucket;
  }
  if (a.isDirectory !== b.isDirectory) {
    return a.isDirectory ? -1 : 1;
  }
  if (a.isOpen !== b.isOpen) {
    return a.isOpen ? -1 : 1;
  }
  if (a.score.bucket === 5) {
    return 0;
  }
  if (a.score.stemLen !== b.score.stemLen) {
    return a.score.stemLen - b.score.stemLen;
  }
  if (a.score.depth !== b.score.depth) {
    return a.score.depth - b.score.depth;
  }
  return 0;
}

export interface ScanWorkspaceOptions {
  readonly maxEntries?: number;
  readonly maxDepth?: number;
}

/**
 * Breadth-first asynchronous scan of workspace files & directories,
 * honoring `EXCLUDED_NAMES` and `EXCLUDED_FILES`.
 */
export async function scanWorkspaceFiles(
  workingDir: string,
  options: ScanWorkspaceOptions = {},
): Promise<WorkspaceFileEntry[]> {
  const maxEntries = options.maxEntries ?? 6000;
  const maxDepth = options.maxDepth ?? 10;
  const results: WorkspaceFileEntry[] = [];
  const queue: Array<{ absDir: string; relPrefix: string; depth: number }> = [
    { absDir: workingDir, relPrefix: '', depth: 0 },
  ];

  while (queue.length > 0 && results.length < maxEntries) {
    const current = queue.shift()!;
    let dirents;
    try {
      dirents = await readdir(current.absDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const dirent of dirents) {
      if (results.length >= maxEntries) break;
      const name = dirent.name;
      if (EXCLUDED_NAMES.has(name)) continue;
      if (dirent.isSymbolicLink()) continue;

      const relPath = current.relPrefix ? `${current.relPrefix}/${name}` : name;

      if (dirent.isDirectory()) {
        results.push({ path: relPath, isDirectory: true });
        if (current.depth + 1 < maxDepth) {
          queue.push({
            absDir: join(current.absDir, name),
            relPrefix: relPath,
            depth: current.depth + 1,
          });
        }
      } else if (dirent.isFile()) {
        if (EXCLUDED_FILES.has(name)) continue;
        results.push({ path: relPath, isDirectory: false });
      }
    }
  }

  return results;
}

/**
 * Filter and rank workspace entries for `@file` completion.
 */
export function filterWorkspaceFiles(
  entries: readonly WorkspaceFileEntry[],
  rawQuery: string,
  limit = 12,
): WorkspaceFileEntry[] {
  const query = rawQuery.trim().replace(/^["']/, '').replace(/\\/g, '/').toLowerCase();

  if (!query) {
    return [...entries]
      .sort((a, b) => {
        const depthA = (a.path.match(/\//g) || []).length;
        const depthB = (b.path.match(/\//g) || []).length;
        if (depthA !== depthB) return depthA - depthB;
        if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
        return a.path.localeCompare(b.path);
      })
      .slice(0, limit);
  }

  const scored: Array<{ entry: WorkspaceFileEntry; scored: ScoredItem }> = [];
  for (const entry of entries) {
    const lowerPath = entry.path.toLowerCase();
    const directMatch = lowerPath.includes(query);
    if (!directMatch && !isSubsequenceMatch(lowerPath, query)) {
      continue;
    }
    scored.push({
      entry,
      scored: {
        score: scoreItem(entry.path, entry.isDirectory, query, !directMatch),
        isDirectory: entry.isDirectory,
        isOpen: false,
      },
    });
  }

  scored.sort((a, b) => {
    const cmp = compareScored(a.scored, b.scored);
    if (cmp !== 0) return cmp;
    return a.entry.path.localeCompare(b.entry.path);
  });

  return scored.slice(0, limit).map((item) => item.entry);
}

/**
 * Lightweight TTL-cached workspace file index for interactive `@` completion.
 */
export class WorkspaceFileIndex {
  private entries: WorkspaceFileEntry[] | null = null;
  private scannedAt = 0;
  private inflight: Promise<WorkspaceFileEntry[]> | null = null;

  constructor(
    private readonly workingDir: string,
    private readonly ttlMs = 15_000,
  ) {}

  public async getEntries(): Promise<readonly WorkspaceFileEntry[]> {
    const now = Date.now();
    if (this.entries && now - this.scannedAt < this.ttlMs) {
      return this.entries;
    }
    if (!this.inflight) {
      this.inflight = scanWorkspaceFiles(this.workingDir)
        .then((res) => {
          this.entries = res;
          this.scannedAt = Date.now();
          this.inflight = null;
          return res;
        })
        .catch(() => {
          this.inflight = null;
          return this.entries ?? [];
        });
    }
    return this.inflight;
  }

  public invalidate(): void {
    this.entries = null;
    this.scannedAt = 0;
  }
}
