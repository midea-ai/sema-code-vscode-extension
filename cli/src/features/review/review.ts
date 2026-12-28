/**
 * Code review (/review) domain logic:
 * argument parsing, git scope resolution, and Reviewer sub-agent instruction builder.
 */

import {
  getGitReviewInfo,
  resolveGitCommit,
  type GitReviewRepoError,
} from '../../platform/git.js';
import { REVIEWER_AGENT_NAME } from '../builtin-resources/reviewerAgent.js';

export const REVIEW_COMMAND = 'review';

export type ReviewRequest =
  | { readonly kind: 'uncommitted' }
  | { readonly kind: 'commit'; readonly ref: string }
  | { readonly kind: 'range'; readonly from: string; readonly to: string }
  | { readonly kind: 'invalid' };

export type ReviewScope =
  | {
      readonly kind: 'uncommitted';
      readonly root: string;
      readonly files: readonly string[];
      readonly hasHead: boolean;
    }
  | {
      readonly kind: 'commit';
      readonly root: string;
      readonly hash: string;
      readonly subject: string;
      readonly isMerge: boolean;
    }
  | {
      readonly kind: 'range';
      readonly root: string;
      readonly fromHash: string;
      readonly toHash: string;
      readonly fromShort: string;
      readonly toShort: string;
      readonly toSubject: string;
    };

export type ReviewUnavailableReason =
  | GitReviewRepoError
  | 'noChanges'
  | 'commitNotFound';

export type ResolvedReviewScope =
  | { readonly ok: true; readonly scope: ReviewScope }
  | { readonly ok: false; readonly reason: ReviewUnavailableReason };

const MAX_LISTED_FILES = 100;
const VALID_GIT_REF_RE = /^(?:[0-9a-fA-F]{4,40}|HEAD(?:[~^]\d*)*)$/;

export function isValidReviewRef(ref: string): boolean {
  return VALID_GIT_REF_RE.test(ref.trim());
}

/**
 * Parses arguments passed to `/review <args>`.
 * Returns `null` when `args` is empty (caller should open interactive ReviewPanel).
 */
export function parseReviewArgs(rawArgs: string): ReviewRequest | null {
  const args = rawArgs.trim();
  if (!args) return null;

  const lower = args.toLowerCase();
  if (lower === 'uncommitted' || lower === 'current changes') {
    return { kind: 'uncommitted' };
  }

  // `range <from>..<to>` or `<from>..<to>`
  const rangeBody = lower.startsWith('range ') ? args.slice(6).trim() : args;
  const rangeMatch = rangeBody.match(/^([^\s.:]+)\.\.([^\s.:]+)(?::[\s\S]*)?$/);
  if (rangeMatch) {
    const from = rangeMatch[1] ?? '';
    const to = rangeMatch[2] ?? '';
    if (isValidReviewRef(from) && isValidReviewRef(to)) {
      return { kind: 'range', from, to };
    }
    return { kind: 'invalid' };
  }

  // `commit <ref>[: subject]`
  const commitMatch = args.match(/^commit\s+([^\s:]+)/i);
  if (commitMatch) {
    const ref = commitMatch[1] ?? '';
    return isValidReviewRef(ref) ? { kind: 'commit', ref } : { kind: 'invalid' };
  }

  // Shorthand `/review <sha|HEAD~1>`
  const shorthand = args.split(/\s+/)[0] ?? '';
  if (args === shorthand && isValidReviewRef(shorthand)) {
    return { kind: 'commit', ref: shorthand };
  }

  return { kind: 'invalid' };
}

/**
 * Parses a full `/review ...` command string.
 * Bare `/review` maps to `{ kind: 'uncommitted' }` to stay compatible with replay/display text.
 */
export function parseReviewCommand(text: string): ReviewRequest | null {
  const m = text.trim().match(/^\/review(?:\s+([\s\S]*))?$/i);
  if (!m) return null;
  const args = (m[1] ?? '').trim();
  if (!args) return { kind: 'uncommitted' };
  return parseReviewArgs(args);
}

/**
 * Human-readable user bubble / history text that remains parseable by `parseReviewCommand`.
 */
export function reviewDisplayText(scope: ReviewScope): string {
  if (scope.kind === 'uncommitted') {
    return `/${REVIEW_COMMAND} current changes`;
  }
  if (scope.kind === 'commit') {
    const hash = scope.hash.slice(0, 7);
    return `/${REVIEW_COMMAND} commit ${scope.subject ? `${hash}: ${scope.subject}` : hash}`;
  }
  return `/${REVIEW_COMMAND} range ${scope.fromShort}..${scope.toShort}`;
}

/**
 * Resolves a validated ReviewRequest against the git repository at `cwd`.
 */
export async function resolveReviewScope(
  cwd: string,
  request: Exclude<ReviewRequest, { kind: 'invalid' }>,
): Promise<ResolvedReviewScope> {
  const info = await getGitReviewInfo(cwd);
  if (info.reason || !info.root) {
    return { ok: false, reason: info.reason ?? 'noRepo' };
  }

  if (request.kind === 'uncommitted') {
    if (info.files.length === 0) {
      return { ok: false, reason: 'noChanges' };
    }
    return {
      ok: true,
      scope: {
        kind: 'uncommitted',
        root: info.root,
        files: info.files,
        hasHead: info.hasHead,
      },
    };
  }

  if (request.kind === 'commit') {
    const commit = await resolveGitCommit(info.root, request.ref);
    if (!commit) {
      return { ok: false, reason: 'commitNotFound' };
    }
    return {
      ok: true,
      scope: {
        kind: 'commit',
        root: info.root,
        hash: commit.hash,
        subject: commit.subject,
        isMerge: commit.isMerge,
      },
    };
  }

  const [fromCommit, toCommit] = await Promise.all([
    resolveGitCommit(info.root, request.from),
    resolveGitCommit(info.root, request.to),
  ]);
  if (!fromCommit || !toCommit) {
    return { ok: false, reason: 'commitNotFound' };
  }

  return {
    ok: true,
    scope: {
      kind: 'range',
      root: info.root,
      fromHash: fromCommit.hash,
      toHash: toCommit.hash,
      fromShort: fromCommit.shortHash,
      toShort: toCommit.shortHash,
      toSubject: toCommit.subject,
    },
  };
}

function buildReviewerTask(scope: ReviewScope): string {
  const lines: string[] = [];

  if (scope.kind === 'uncommitted') {
    lines.push(
      `Scope: uncommitted changes (staged, unstaged, and untracked files) in the repository at ${scope.root}.`,
    );
    lines.push(
      scope.hasHead
        ? 'Read the change with `git status --short -uall` and `git diff HEAD`, then read each untracked file in full. Skip binary, generated, and lock files.'
        : 'The repository has no commits yet. Read the change with `git status --short -uall`, `git diff --cached`, and `git diff`, then read each untracked file in full. Skip binary, generated, and lock files.',
    );
    const listed = scope.files.slice(0, MAX_LISTED_FILES);
    lines.push(
      `Files changed when the review was requested (${scope.files.length}):`,
    );
    lines.push(...listed.map((f) => `- ${f}`));
    if (scope.files.length > listed.length) {
      lines.push(
        `- (${scope.files.length - listed.length} more; see git status)`,
      );
    }
  } else if (scope.kind === 'commit') {
    lines.push(
      `Scope: the changes introduced by commit ${scope.hash} ("${scope.subject}") in the repository at ${scope.root}.`,
    );
    lines.push(
      scope.isMerge
        ? `Read the change with \`git show ${scope.hash}\`. This is a merge commit: use \`git show -m --first-parent ${scope.hash}\` when the combined diff is empty.`
        : `Read the change with \`git show ${scope.hash}\`.`,
    );
  } else {
    lines.push(
      `Scope: the changes in commit range ${scope.fromHash}..${scope.toHash} in the repository at ${scope.root}.`,
    );
    lines.push(
      `Read the commits with \`git log --oneline ${scope.fromHash}..${scope.toHash}\` and the diff with \`git diff ${scope.fromHash}..${scope.toHash}\`. Skip binary, generated, and lock files.`,
    );
  }

  return lines.join('\n');
}

/**
 * Builds the host instruction sent to the main agent to delegate code review
 * to the built-in read-only Reviewer sub-agent.
 */
export function buildReviewInstruction(
  scope: ReviewScope,
  title: string,
  doneLine: string,
): string {
  return [
    `Run a code review by delegating to the \`${REVIEWER_AGENT_NAME}\` sub-agent. Do exactly the following and nothing else:`,
    '',
    `1. Call the sub_agent tool exactly once, in the foreground (not in the background), with agent_type "${REVIEWER_AGENT_NAME}" and title ${JSON.stringify(title)}. Pass the text inside <reviewer_task> as its instructions, verbatim: do not add, remove, or rephrase anything. Do not run any command or read any file yourself first.`,
    `2. When it returns, do not repeat, summarize, or comment on its result: the interface already shows the full review to the user. Reply with exactly one line: ${doneLine}`,
    '3. If the sub-agent fails or returns no review, say so in one line instead. Do not write a review yourself.',
    '4. Do not fix or change anything unless the user asks afterwards.',
    '',
    '<reviewer_task>',
    buildReviewerTask(scope),
    '</reviewer_task>',
  ].join('\n');
}
