import React, { useEffect, useMemo, useState } from 'react';
import { resolve } from 'node:path';
import { Box, Text, useInput } from 'ink';
import type { TranscriptIndexEntry } from '../history/types.js';
import { t } from '../i18n/index.js';
import { STATUS_ICONS, UI_ICONS } from '../render/icons.js';
import {
  formatDisplayPath,
  truncateEnd,
  truncatePathKeepTail,
} from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';

type PanelMode = 'browse' | 'search' | 'rename' | 'confirm_delete';

const MAX_VISIBLE_ROWS = 8;

export function formatRelativeTime(
  timestamp: number,
  now = Date.now(),
  lang: 'zh' | 'en' = 'zh',
): string {
  const diffMs = Math.max(0, now - timestamp);
  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 60) {
    return lang === 'en' ? 'just now' : '刚刚';
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return lang === 'en' ? `${diffMin}m ago` : `${diffMin} 分钟前`;
  }
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) {
    return lang === 'en' ? `${diffHour}h ago` : `${diffHour} 小时前`;
  }
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 30) {
    return lang === 'en' ? `${diffDay}d ago` : `${diffDay} 天前`;
  }
  const d = new Date(timestamp);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function filterResumeEntries(
  entries: readonly TranscriptIndexEntry[],
  options: {
    readonly workingDir: string;
    readonly query: string;
  },
): TranscriptIndexEntry[] {
  const targetDir = resolve(options.workingDir);
  let filtered = entries.filter((e) => resolve(e.workingDir) === targetDir);

  const q = options.query.trim().toLowerCase();
  if (q) {
    filtered = filtered.filter((e) => {
      const hay = [e.title, e.sessionId, e.model].join(' ').toLowerCase();
      return hay.includes(q);
    });
  }

  filtered.sort((a, b) => b.updatedAt - a.updatedAt);
  return filtered;
}

export interface ResumePanelProps {
  readonly entries: readonly TranscriptIndexEntry[];
  readonly currentSessionId: string;
  readonly workingDir: string;
  readonly terminalWidth: number;
  readonly theme: ThemePalette;
  readonly lang: 'zh' | 'en';
  readonly onSelect: (sessionId: string) => void;
  readonly onRename: (sessionId: string, newTitle: string) => void;
  readonly onDelete: (sessionId: string) => void;
  readonly onClose: () => void;
}

export const ResumePanel: React.FC<ResumePanelProps> = ({
  entries,
  currentSessionId,
  workingDir,
  terminalWidth,
  theme,
  lang,
  onSelect,
  onRename,
  onDelete,
  onClose,
}) => {
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<PanelMode>('browse');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [renameDraft, setRenameDraft] = useState('');

  const filtered = useMemo(
    () => filterResumeEntries(entries, { workingDir, query }),
    [entries, workingDir, query],
  );

  useEffect(() => {
    if (selectedIndex >= filtered.length) {
      setSelectedIndex(Math.max(0, filtered.length - 1));
    }
  }, [filtered.length, selectedIndex]);

  const selectedEntry = filtered[selectedIndex] ?? null;

  useInput((input, key) => {
    if (key.ctrl && input === 'c') {
      onClose();
      return;
    }

    if (mode === 'confirm_delete') {
      if (input === 'y' || input === 'Y' || key.return) {
        if (selectedEntry) {
          onDelete(selectedEntry.sessionId);
        }
        setMode('browse');
        return;
      }
      if (input === 'n' || input === 'N' || key.escape) {
        setMode('browse');
      }
      return;
    }

    if (mode === 'rename') {
      if (key.escape) {
        setMode('browse');
        setRenameDraft('');
        return;
      }
      if (key.return) {
        const trimmed = renameDraft.trim();
        if (selectedEntry && trimmed) {
          onRename(selectedEntry.sessionId, trimmed);
        }
        setMode('browse');
        setRenameDraft('');
        return;
      }
      if (key.backspace || key.delete) {
        setRenameDraft((prev) => Array.from(prev).slice(0, -1).join(''));
        return;
      }
      if (input && !key.ctrl && !key.meta) {
        setRenameDraft((prev) => prev + input);
      }
      return;
    }

    if (mode === 'search') {
      if (key.escape) {
        setMode('browse');
        return;
      }
      if (key.upArrow) {
        setSelectedIndex((prev) =>
          filtered.length > 0 ? (prev > 0 ? prev - 1 : filtered.length - 1) : 0,
        );
        return;
      }
      if (key.downArrow) {
        setSelectedIndex((prev) =>
          filtered.length > 0 ? (prev + 1) % filtered.length : 0,
        );
        return;
      }
      if (key.return) {
        if (selectedEntry) {
          onSelect(selectedEntry.sessionId);
        } else {
          setMode('browse');
        }
        return;
      }
      if (key.backspace || key.delete) {
        setQuery((prev) => Array.from(prev).slice(0, -1).join(''));
        setSelectedIndex(0);
        return;
      }
      if (input && !key.ctrl && !key.meta) {
        setQuery((prev) => prev + input);
        setSelectedIndex(0);
      }
      return;
    }

    // Browse mode
    if (key.escape) {
      if (query) {
        setQuery('');
        setSelectedIndex(0);
      } else {
        onClose();
      }
      return;
    }
    if (key.upArrow || input === 'k') {
      setSelectedIndex((prev) =>
        filtered.length > 0 ? (prev > 0 ? prev - 1 : filtered.length - 1) : 0,
      );
      return;
    }
    if (key.downArrow || input === 'j') {
      setSelectedIndex((prev) =>
        filtered.length > 0 ? (prev + 1) % filtered.length : 0,
      );
      return;
    }
    if (key.return) {
      if (selectedEntry) {
        onSelect(selectedEntry.sessionId);
      }
      return;
    }
    if (input === '/') {
      setMode('search');
      return;
    }
    if (input === 'r' && selectedEntry) {
      setRenameDraft(selectedEntry.title);
      setMode('rename');
      return;
    }
    if (input === 'd' && selectedEntry) {
      setMode('confirm_delete');
    }
  });

  const accent = resolveColor(theme, 'accent');
  const muted = resolveColor(theme, 'muted');
  const info = resolveColor(theme, 'accent');
  const warning = resolveColor(theme, 'warning');
  const errorColor = resolveColor(theme, 'error');
  const success = resolveColor(theme, 'success');

  const contentWidth = Math.max(40, terminalWidth - 6);
  const now = Date.now();
  const projectLabel = truncatePathKeepTail(
    formatDisplayPath(workingDir),
    Math.max(16, Math.floor(contentWidth * 0.45)),
  );

  // Sliding window for visible items
  const windowStart = Math.max(
    0,
    Math.min(
      selectedIndex - Math.floor(MAX_VISIBLE_ROWS / 2),
      Math.max(0, filtered.length - MAX_VISIBLE_ROWS),
    ),
  );
  const visibleEntries = filtered.slice(
    windowStart,
    windowStart + MAX_VISIBLE_ROWS,
  );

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
          {t(lang, 'resume.title')} ({filtered.length})
        </Text>
        <Text color={muted}>{projectLabel}</Text>
      </Box>

      {/* Search bar */}
      <Box marginTop={0}>
        <Text color={mode === 'search' ? accent : muted}>
          {t(lang, 'resume.searchLabel')}
        </Text>
        {mode === 'search' ? (
          <Text color={accent}>
            {query}
            <Text inverse> </Text>
          </Text>
        ) : query ? (
          <Text color={info}>{query}</Text>
        ) : (
          <Text color={muted} dimColor>
            {t(lang, 'resume.searchPlaceholder')}
          </Text>
        )}
      </Box>

      {/* Session list */}
      <Box flexDirection="column" marginTop={1}>
        {filtered.length === 0 ? (
          <Text color={muted}>{t(lang, 'resume.empty')}</Text>
        ) : (
          <>
            {windowStart > 0 && (
              <Text color={muted} dimColor>
                {'  '}↑ {windowStart}{' '}
                {lang === 'en' ? 'more above' : '条更早记录'}
              </Text>
            )}
            {visibleEntries.map((entry, idx) => {
              const absoluteIdx = windowStart + idx;
              const isSelected = absoluteIdx === selectedIndex;
              const isCurrent = entry.sessionId === currentSessionId;
              const wasInterrupted = entry.lastState === 'processing';
              const relTime = formatRelativeTime(entry.updatedAt, now, lang);
              const turnText =
                lang === 'en'
                  ? `${entry.turnCount} turns`
                  : `${entry.turnCount} 轮`;
              const metaText = `${relTime} · ${entry.sessionId.slice(0, 8)} · ${turnText}`;
              const flagsWidth =
                (isCurrent ? (lang === 'en' ? 10 : 5) : 0) +
                (wasInterrupted ? (lang === 'en' ? 15 : 7) : 0);
              const titleText = truncateEnd(
                entry.title || (lang === 'en' ? 'Untitled' : '未命名会话'),
                Math.max(
                  12,
                  contentWidth - 2 - flagsWidth - metaText.length - 3,
                ),
              );

              return (
                <Text key={entry.sessionId} wrap="truncate-end">
                  <Text color={isSelected ? accent : muted} bold={isSelected}>
                    {isSelected ? `${UI_ICONS.pointer} ` : '  '}
                  </Text>
                  <Text color={isSelected ? accent : undefined} bold={isSelected}>
                    {titleText}
                  </Text>
                  {isCurrent && (
                    <Text color={success}>
                      {lang === 'en' ? ' (current)' : ' (当前)'}
                    </Text>
                  )}
                  {wasInterrupted && (
                    <Text color={warning}>
                      {lang === 'en'
                        ? ` ${STATUS_ICONS.warning} interrupted`
                        : ` ${STATUS_ICONS.warning} 异常中断`}
                    </Text>
                  )}
                  <Text color={muted} dimColor>
                    {' · '}
                    {metaText}
                  </Text>
                </Text>
              );
            })}
            {windowStart + visibleEntries.length < filtered.length && (
              <Text color={muted} dimColor>
                {'  '}↓ {filtered.length - (windowStart + visibleEntries.length)}{' '}
                {lang === 'en' ? 'more below' : '条后续记录'}
              </Text>
            )}
          </>
        )}
      </Box>

      {/* Inline rename / delete prompt or footer help */}
      <Box marginTop={1}>
        {mode === 'rename' && selectedEntry ? (
          <Text>
            <Text color={info} bold>
              {t(lang, 'resume.renameLabel')}
            </Text>
            <Text>{renameDraft}</Text>
            <Text inverse> </Text>
            <Text color={muted}>  ({t(lang, 'resume.footer.rename')})</Text>
          </Text>
        ) : mode === 'confirm_delete' && selectedEntry ? (
          <Text color={errorColor} bold>
            {t(lang, 'resume.confirmDelete', {
              title: truncateEnd(selectedEntry.title, 30),
            })}
          </Text>
        ) : mode === 'search' ? (
          <Text color={muted} dimColor>
            {t(lang, 'resume.footer.search')}
          </Text>
        ) : (
          <Text color={muted} dimColor>
            {t(lang, 'resume.footer.browse')}
          </Text>
        )}
      </Box>
    </Box>
  );
};
