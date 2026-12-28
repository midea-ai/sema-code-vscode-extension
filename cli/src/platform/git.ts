import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface GitStatusInfo {
  readonly branch: string;
  readonly dirtyCount: number;
  readonly detached: boolean;
}

export interface GetGitStatusOptions {
  readonly timeoutMs?: number;
}

export type GitReviewRepoError = 'noGit' | 'noRepo';

export interface GitReviewInfo {
  readonly reason?: GitReviewRepoError;
  readonly root?: string;
  readonly files: readonly string[];
  readonly hasHead: boolean;
}

export interface GitCommitInfo {
  readonly hash: string;
  readonly shortHash: string;
  readonly subject: string;
  readonly date: string;
  readonly author: string;
  readonly parents: readonly string[];
  readonly isMerge: boolean;
}

export type GitDiffTarget =
  | { readonly kind: 'uncommitted'; readonly hasHead?: boolean }
  | { readonly kind: 'commit'; readonly ref: string; readonly isMerge?: boolean }
  | { readonly kind: 'range'; readonly from: string; readonly to: string };

const DEFAULT_GIT_TIMEOUT_MS = 1500;
const REVIEW_GIT_TIMEOUT_MS = 5000;
const REVIEW_GIT_MAX_BUFFER = 8 * 1024 * 1024;

function gitExecEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
  };
}

function isCommandNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  return code === 'ENOENT';
}

/**
 * Parses `git status --porcelain=v1 -z -uall` output into deduplicated,
 * slash-normalized, sorted repository-relative file paths.
 */
export function parseGitStatusPorcelainZ(output: string): string[] {
  if (!output) return [];
  const tokens = output.split('\0');
  const seen = new Set<string>();

  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (!entry || entry.length < 4) continue;
    const x = entry[0] ?? ' ';
    const y = entry[1] ?? ' ';
    const path = entry.slice(3).replace(/\\/g, '/').trim();
    if (path) {
      seen.add(path);
    }
    // In porcelain v1 -z mode, rename/copy entries are followed by an extra NUL-terminated source path.
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      i += 1;
    }
  }

  return [...seen].sort();
}

/**
 * Parses `git log` / `git show` formatted with `\x1f` field separator and `\x1e` record separator.
 */
export function parseGitCommitRecords(output: string): GitCommitInfo[] {
  if (!output) return [];
  const commits: GitCommitInfo[] = [];
  const records = output.split('\x1e');

  for (const rawRecord of records) {
    const record = rawRecord.replace(/^[\r\n]+|[\r\n]+$/g, '');
    if (!record) continue;
    const parts = record.split('\x1f');
    const hash = (parts[0] ?? '').trim();
    if (!hash) continue;
    const shortHash = (parts[1] ?? '').trim() || hash.slice(0, 7);
    const subject = (parts[2] ?? '').trim();
    const date = (parts[3] ?? '').trim();
    const author = (parts[4] ?? '').trim();
    const parentsRaw = (parts[5] ?? '').trim();
    const parents = parentsRaw ? parentsRaw.split(/\s+/).filter(Boolean) : [];
    commits.push({
      hash,
      shortHash,
      subject,
      date,
      author,
      parents,
      isMerge: parents.length > 1,
    });
  }

  return commits;
}

/**
 * Resolves the top-level git repository directory for `cwd`.
 */
export async function getGitRepoRoot(
  cwd: string,
  options?: GetGitStatusOptions,
): Promise<
  | { readonly ok: true; readonly root: string }
  | { readonly ok: false; readonly reason: GitReviewRepoError }
> {
  const timeout = options?.timeoutMs ?? REVIEW_GIT_TIMEOUT_MS;
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['rev-parse', '--show-toplevel'],
      {
        cwd,
        timeout,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        env: gitExecEnv(),
      },
    );
    const root = stdout.trim();
    if (!root) {
      return { ok: false, reason: 'noRepo' };
    }
    return { ok: true, root };
  } catch (err) {
    if (isCommandNotFoundError(err)) {
      return { ok: false, reason: 'noGit' };
    }
    return { ok: false, reason: 'noRepo' };
  }
}

/**
 * Returns whether the repository at `cwd` has at least one commit (`HEAD` exists).
 */
export async function hasGitHead(
  cwd: string,
  options?: GetGitStatusOptions,
): Promise<boolean> {
  const timeout = options?.timeoutMs ?? REVIEW_GIT_TIMEOUT_MS;
  try {
    await execFileAsync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], {
      cwd,
      timeout,
      maxBuffer: 64 * 1024,
      windowsHide: true,
      env: gitExecEnv(),
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Queries git repository root, uncommitted changed files (staged, unstaged, untracked),
 * and whether the repository has any commits yet.
 */
export async function getGitReviewInfo(
  cwd: string,
  options?: GetGitStatusOptions,
): Promise<GitReviewInfo> {
  const timeout = options?.timeoutMs ?? REVIEW_GIT_TIMEOUT_MS;
  const repo = await getGitRepoRoot(cwd, { timeoutMs: timeout });
  if (!repo.ok) {
    return { reason: repo.reason, files: [], hasHead: false };
  }

  const [statusResult, hasHead] = await Promise.all([
    execFileAsync('git', ['status', '--porcelain=v1', '-z', '-uall'], {
      cwd: repo.root,
      timeout,
      maxBuffer: REVIEW_GIT_MAX_BUFFER,
      windowsHide: true,
      env: gitExecEnv(),
    }).catch(() => ({ stdout: '' })),
    hasGitHead(repo.root, { timeoutMs: timeout }),
  ]);

  const files = parseGitStatusPorcelainZ(statusResult.stdout);
  return {
    root: repo.root,
    files,
    hasHead,
  };
}

/**
 * Queries recent commits in the repository (empty array on non-git directory or empty repo).
 */
export async function getGitRecentCommits(
  cwd: string,
  options?: GetGitStatusOptions & { readonly limit?: number },
): Promise<GitCommitInfo[]> {
  const timeout = options?.timeoutMs ?? REVIEW_GIT_TIMEOUT_MS;
  const limit = Math.max(1, Math.min(200, options?.limit ?? 50));
  const repo = await getGitRepoRoot(cwd, { timeoutMs: timeout });
  if (!repo.ok) return [];

  try {
    const { stdout } = await execFileAsync(
      'git',
      [
        'log',
        '-n',
        String(limit),
        '--date=short',
        '--format=%H%x1f%h%x1f%s%x1f%ad%x1f%an%x1f%P%x1e',
      ],
      {
        cwd: repo.root,
        timeout,
        maxBuffer: REVIEW_GIT_MAX_BUFFER,
        windowsHide: true,
        env: gitExecEnv(),
      },
    );
    return parseGitCommitRecords(stdout);
  } catch {
    return [];
  }
}

/**
 * Resolves a single commit reference (SHA, HEAD, HEAD~n, etc.) to full commit metadata.
 * Returns `null` if the reference does not resolve to a valid commit.
 */
export async function resolveGitCommit(
  cwd: string,
  ref: string,
  options?: GetGitStatusOptions,
): Promise<GitCommitInfo | null> {
  const cleaned = ref.trim();
  if (!cleaned || cleaned.startsWith('-')) return null;

  const timeout = options?.timeoutMs ?? REVIEW_GIT_TIMEOUT_MS;
  try {
    const verified = await execFileAsync(
      'git',
      ['rev-parse', '--verify', '--quiet', `${cleaned}^{commit}`],
      {
        cwd,
        timeout,
        maxBuffer: 64 * 1024,
        windowsHide: true,
        env: gitExecEnv(),
      },
    );
    const fullHash = verified.stdout.trim();
    if (!fullHash) return null;

    const { stdout } = await execFileAsync(
      'git',
      [
        'show',
        '-s',
        '--date=short',
        '--format=%H%x1f%h%x1f%s%x1f%ad%x1f%an%x1f%P%x1e',
        fullHash,
      ],
      {
        cwd,
        timeout,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        env: gitExecEnv(),
      },
    );
    const records = parseGitCommitRecords(stdout);
    return records[0] ?? null;
  } catch {
    return null;
  }
}

/**
 * Retrieves unified diff text for uncommitted changes, a single commit, or a commit range.
 * Returns `null` if not in a git repository or the target cannot be diffed.
 */
export async function getGitDiff(
  cwd: string,
  target: GitDiffTarget,
  options?: GetGitStatusOptions,
): Promise<string | null> {
  const timeout = options?.timeoutMs ?? REVIEW_GIT_TIMEOUT_MS;
  const repo = await getGitRepoRoot(cwd, { timeoutMs: timeout });
  if (!repo.ok) return null;

  const execOpts = {
    cwd: repo.root,
    timeout,
    maxBuffer: REVIEW_GIT_MAX_BUFFER,
    windowsHide: true,
    env: gitExecEnv(),
  };

  try {
    if (target.kind === 'uncommitted') {
      const headExists =
        target.hasHead ?? (await hasGitHead(repo.root, { timeoutMs: timeout }));
      if (headExists) {
        const { stdout } = await execFileAsync('git', ['diff', 'HEAD'], execOpts);
        return stdout;
      }
      const [cached, working] = await Promise.all([
        execFileAsync('git', ['diff', '--cached'], execOpts).then((r) => r.stdout),
        execFileAsync('git', ['diff'], execOpts).then((r) => r.stdout),
      ]);
      return [cached, working].filter(Boolean).join('\n');
    }

    if (target.kind === 'commit') {
      const cleaned = target.ref.trim();
      if (!cleaned || cleaned.startsWith('-')) return null;
      const args = target.isMerge
        ? ['show', '-m', '--first-parent', '--format=', cleaned]
        : ['show', '--format=', cleaned];
      const { stdout } = await execFileAsync('git', args, execOpts);
      return stdout;
    }

    const from = target.from.trim();
    const to = target.to.trim();
    if (!from || !to || from.startsWith('-') || to.startsWith('-')) {
      return null;
    }
    const { stdout } = await execFileAsync(
      'git',
      ['diff', `${from}..${to}`],
      execOpts,
    );
    return stdout;
  } catch {
    return null;
  }
}

/**
 * Parses `git status --porcelain=v1 --branch` output into branch name and dirty file count.
 */
export function parseGitStatusPorcelain(output: string): GitStatusInfo | null {
  const lines = output.split(/\r?\n/);
  const header = lines.find((line) => line.startsWith('## '));
  if (!header) return null;

  const rawBranch = header.slice(3).trim();
  let branch = '';
  let detached = false;

  if (rawBranch.startsWith('HEAD (no branch)')) {
    branch = 'HEAD';
    detached = true;
  } else {
    // Handle unborn branches: "## No commits yet on main" / "## Initial commit on main"
    const unbornMatch = rawBranch.match(
      /^(?:No commits yet on|Initial commit on)\s+(.+?)(?:\s+\[.*\])?$/,
    );
    if (unbornMatch) {
      branch = unbornMatch[1].trim();
    } else {
      // Standard format: "## main...origin/main [ahead 1]" or "## feature/x"
      const withoutTracking = rawBranch.split('...')[0] ?? rawBranch;
      branch = withoutTracking.replace(/\s+\[.*\]$/, '').trim();
    }
  }

  if (!branch) return null;

  let dirtyCount = 0;
  for (const line of lines) {
    if (!line || line.startsWith('## ')) continue;
    // Porcelain v1 lines start with 2 status chars + space + path
    if (line.length >= 3) {
      dirtyCount += 1;
    }
  }

  return { branch, dirtyCount, detached };
}

/**
 * Formats git branch & dirty state compactly for the CLI status bar.
 */
export function formatGitStatusLabel(info: GitStatusInfo): string {
  return info.dirtyCount > 0
    ? `${info.branch}*${info.dirtyCount}`
    : info.branch;
}

/**
 * Asynchronously queries current git branch and dirty file count via `git` CLI.
 * Silently returns `null` when not inside a git repository, `git` is unavailable, or timed out.
 */
export async function getGitStatus(
  cwd: string,
  options?: GetGitStatusOptions,
): Promise<GitStatusInfo | null> {
  const timeout = options?.timeoutMs ?? 1500;
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['status', '--porcelain=v1', '--branch'],
      {
        cwd,
        timeout,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
      },
    );
    const parsed = parseGitStatusPorcelain(stdout);
    if (!parsed) return null;

    if (parsed.detached) {
      try {
        const rev = await execFileAsync('git', ['rev-parse', '--short', 'HEAD'], {
          cwd,
          timeout,
          windowsHide: true,
        });
        const shortHash = rev.stdout.trim();
        if (shortHash) {
          return {
            ...parsed,
            branch: `HEAD@${shortHash}`,
          };
        }
      } catch {
        // Keep generic "HEAD" on failure
      }
    }

    return parsed;
  } catch {
    return null;
  }
}
