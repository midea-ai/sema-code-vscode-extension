import React, { useEffect, useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { ReviewRequest } from '../features/review/review.js';
import { t, type CliLang } from '../i18n/index.js';
import { UI_ICONS } from '../render/icons.js';
import {
  getGitRecentCommits,
  getGitReviewInfo,
  type GitCommitInfo,
  type GitReviewInfo,
} from '../platform/git.js';
import { truncateEnd } from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';

const MAX_VISIBLE_COMMITS = 8;

type ReviewPanelStep = 'scope' | 'commits';

export interface ReviewPanelProps {
  readonly workingDir: string;
  readonly terminalWidth: number;
  readonly theme: ThemePalette;
  readonly lang: CliLang;
  readonly onSelect: (
    request: Exclude<ReviewRequest, { kind: 'invalid' }>,
  ) => void;
  readonly onClose: () => void;
}

export const ReviewPanel: React.FC<ReviewPanelProps> = ({
  workingDir,
  terminalWidth,
  theme,
  lang,
  onSelect,
  onClose,
}) => {
  const [step, setStep] = useState<ReviewPanelStep>('scope');
  const [loadingInfo, setLoadingInfo] = useState(true);
  const [info, setInfo] = useState<GitReviewInfo | null>(null);
  const [scopeIndex, setScopeIndex] = useState(0);

  const [loadingCommits, setLoadingCommits] = useState(false);
  const [commits, setCommits] = useState<readonly GitCommitInfo[]>([]);
  const [filter, setFilter] = useState('');
  const [commitIndex, setCommitIndex] = useState(0);
  const [rangeAnchorIdx, setRangeAnchorIdx] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoadingInfo(true);
    void getGitReviewInfo(workingDir).then((res) => {
      if (cancelled) return;
      setInfo(res);
      setLoadingInfo(false);
      // Pre-select the first enabled option
      if (res.files.length === 0 && res.hasHead) {
        setScopeIndex(1);
      } else {
        setScopeIndex(0);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [workingDir]);

  const loadCommits = () => {
    setLoadingCommits(true);
    setStep('commits');
    setFilter('');
    setCommitIndex(0);
    setRangeAnchorIdx(null);
    void getGitRecentCommits(workingDir, { limit: 50 }).then((list) => {
      setCommits(list);
      setLoadingCommits(false);
    });
  };

  const filteredCommits = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return commits;
    return commits.filter(
      (c) =>
        c.shortHash.toLowerCase().includes(q) ||
        c.hash.toLowerCase().includes(q) ||
        c.subject.toLowerCase().includes(q) ||
        c.author.toLowerCase().includes(q),
    );
  }, [commits, filter]);

  useEffect(() => {
    if (commitIndex >= filteredCommits.length) {
      setCommitIndex(Math.max(0, filteredCommits.length - 1));
    }
  }, [commitIndex, filteredCommits.length]);

  const scopeOptions = useMemo(() => {
    const fileCount = info?.files.length ?? 0;
    const hasHead = Boolean(info?.hasHead);
    return [
      {
        key: 'uncommitted' as const,
        label: t(lang, 'review.picker.uncommitted'),
        desc:
          fileCount > 0
            ? t(lang, 'review.picker.uncommittedDesc', { count: fileCount })
            : t(lang, 'review.picker.noChangesDesc'),
        disabled: fileCount === 0,
      },
      {
        key: 'commits' as const,
        label: t(lang, 'review.picker.commits'),
        desc: hasHead
          ? t(lang, 'review.picker.commitsDesc')
          : t(lang, 'review.picker.noCommitsDesc'),
        disabled: !hasHead,
      },
    ];
  }, [info, lang]);

  useInput((input, key) => {
    if (key.ctrl && input === 'c') {
      onClose();
      return;
    }

    if (step === 'scope') {
      if (key.escape || input === 'q') {
        onClose();
        return;
      }
      if (loadingInfo || info?.reason) return;

      if (key.upArrow || input === 'k') {
        setScopeIndex((prev) => (prev > 0 ? prev - 1 : scopeOptions.length - 1));
        return;
      }
      if (key.downArrow || input === 'j') {
        setScopeIndex((prev) => (prev + 1) % scopeOptions.length);
        return;
      }
      if (key.return) {
        const chosen = scopeOptions[scopeIndex];
        if (!chosen || chosen.disabled) return;
        if (chosen.key === 'uncommitted') {
          onSelect({ kind: 'uncommitted' });
        } else {
          loadCommits();
        }
      }
      return;
    }

    // Commits step
    if (key.escape) {
      if (rangeAnchorIdx !== null) {
        setRangeAnchorIdx(null);
      } else if (filter.length > 0) {
        setFilter('');
      } else {
        setStep('scope');
      }
      return;
    }

    if (loadingCommits) return;

    if (key.upArrow) {
      setCommitIndex((prev) =>
        filteredCommits.length > 0
          ? prev > 0
            ? prev - 1
            : filteredCommits.length - 1
          : 0,
      );
      return;
    }
    if (key.downArrow) {
      setCommitIndex((prev) =>
        filteredCommits.length > 0 ? (prev + 1) % filteredCommits.length : 0,
      );
      return;
    }

    if (key.backspace || key.delete) {
      if (filter.length > 0) {
        setFilter((prev) => prev.slice(0, -1));
        setRangeAnchorIdx(null);
      }
      return;
    }

    // Space marks/unmarks range anchor commit
    if (input === ' ' && filteredCommits.length > 0) {
      setRangeAnchorIdx((prev) => (prev === commitIndex ? null : commitIndex));
      return;
    }

    if (key.return && filteredCommits.length > 0) {
      const current = filteredCommits[commitIndex];
      if (!current) return;

      if (rangeAnchorIdx !== null && rangeAnchorIdx !== commitIndex) {
        const anchor = filteredCommits[rangeAnchorIdx];
        if (anchor) {
          // Commits are ordered newest (0) -> oldest (N-1), so higher index is older (from).
          const older = rangeAnchorIdx > commitIndex ? anchor : current;
          const newer = rangeAnchorIdx > commitIndex ? current : anchor;
          onSelect({
            kind: 'range',
            from: older.shortHash,
            to: newer.shortHash,
          });
          return;
        }
      }

      onSelect({ kind: 'commit', ref: current.shortHash });
      return;
    }

    // Printable character updates commit filter
    if (
      input &&
      !key.ctrl &&
      !key.meta &&
      !key.tab &&
      input.length === 1 &&
      input >= '!'
    ) {
      setFilter((prev) => prev + input);
      setRangeAnchorIdx(null);
    }
  });

  const accent = resolveColor(theme, 'accent');
  const muted = resolveColor(theme, 'muted');
  const warning = resolveColor(theme, 'warning');
  const infoColor = resolveColor(theme, 'accent');
  const contentWidth = Math.max(40, terminalWidth - 6);

  if (step === 'scope') {
    return (
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor={accent}
        paddingX={1}
        marginY={1}
      >
        <Text color={accent} bold>
          {t(lang, 'review.picker.title')}
        </Text>

        <Box flexDirection="column" marginTop={1}>
          {loadingInfo ? (
            <Text color={muted}>{t(lang, 'common.loading')}</Text>
          ) : info?.reason ? (
            <Text color={warning}>
              {t(
                lang,
                info.reason === 'noGit'
                  ? 'review.error.noGit'
                  : 'review.error.noRepo',
              )}
            </Text>
          ) : (
            scopeOptions.map((opt, idx) => {
              const selected = idx === scopeIndex;
              return (
                <Text key={opt.key} wrap="truncate-end">
                  <Text
                    color={
                      opt.disabled
                        ? muted
                        : selected
                          ? accent
                          : undefined
                    }
                    bold={selected && !opt.disabled}
                    dimColor={opt.disabled}
                  >
                    {selected ? `${UI_ICONS.pointer} ` : '  '}
                    {opt.label}
                  </Text>
                  <Text color={muted} dimColor={opt.disabled}>
                    {'  '}
                    {opt.desc}
                  </Text>
                </Text>
              );
            })
          )}
        </Box>

        <Box marginTop={1}>
          <Text color={muted} dimColor>
            {t(lang, 'review.picker.scopeFooter')}
          </Text>
        </Box>
      </Box>
    );
  }

  const windowStart = Math.max(
    0,
    Math.min(
      commitIndex - Math.floor(MAX_VISIBLE_COMMITS / 2),
      Math.max(0, filteredCommits.length - MAX_VISIBLE_COMMITS),
    ),
  );
  const visibleCommits = filteredCommits.slice(
    windowStart,
    windowStart + MAX_VISIBLE_COMMITS,
  );
  const anchorCommit =
    rangeAnchorIdx !== null ? filteredCommits[rangeAnchorIdx] : null;

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={accent}
      paddingX={1}
      marginY={1}
    >
      <Box justifyContent="space-between">
        <Text color={accent} bold>
          {t(lang, 'review.picker.commitsTitle')} ({filteredCommits.length})
        </Text>
        {filter ? (
          <Text color={infoColor}>
            {t(lang, 'review.picker.filterLabel', { query: filter })}
          </Text>
        ) : null}
      </Box>

      {anchorCommit && (
        <Box marginTop={0}>
          <Text color={infoColor}>
            {t(lang, 'review.picker.rangeAnchor', {
              hash: anchorCommit.shortHash,
            })}
          </Text>
        </Box>
      )}

      <Box flexDirection="column" marginTop={1}>
        {loadingCommits ? (
          <Text color={muted}>{t(lang, 'common.loading')}</Text>
        ) : visibleCommits.length === 0 ? (
          <Text color={muted}>{t(lang, 'review.picker.noMatchingCommits')}</Text>
        ) : (
          visibleCommits.map((commit, idx) => {
            const absIdx = windowStart + idx;
            const isSelected = absIdx === commitIndex;
            const isAnchor = absIdx === rangeAnchorIdx;
            const meta = [commit.date, commit.author].filter(Boolean).join(' · ');
            const subjectBudget = Math.max(
              18,
              contentWidth - 16 - Math.min(24, meta.length),
            );
            return (
              <Text key={commit.hash} wrap="truncate-end">
                <Text color={isSelected ? accent : muted} bold={isSelected}>
                  {isSelected ? `${UI_ICONS.pointer} ` : '  '}
                </Text>
                {isAnchor ? (
                  <Text color={infoColor} bold>
                    [{UI_ICONS.star}]{' '}
                  </Text>
                ) : null}
                <Text color={isSelected ? accent : infoColor} bold={isSelected}>
                  {commit.shortHash}
                </Text>
                <Text color={isSelected ? accent : undefined} bold={isSelected}>
                  {' '}
                  {truncateEnd(commit.subject || '(no subject)', subjectBudget)}
                </Text>
                {meta ? (
                  <Text color={muted} dimColor>
                    {'  '}
                    {truncateEnd(meta, 24)}
                  </Text>
                ) : null}
              </Text>
            );
          })
        )}
      </Box>

      <Box marginTop={1}>
        <Text color={muted} dimColor>
          {t(lang, 'review.picker.commitsFooter')}
        </Text>
      </Box>
    </Box>
  );
};
