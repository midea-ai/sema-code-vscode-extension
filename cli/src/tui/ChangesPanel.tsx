import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { t, type CliLang } from '../i18n/index.js';
import { UI_ICONS } from '../render/icons.js';
import {
  formatDiffBody,
  type DiffContent,
} from '../render/diff.js';
import { truncateEnd } from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';
import type {
  FileChangeSummary,
  FileDiffData,
  SessionController,
} from '../session/types.js';

const MAX_VISIBLE_FILES = 10;
const DIFF_VIEW_LINES = 16;

type ChangesMode =
  | 'list'
  | 'diff'
  | 'confirm_revert_one'
  | 'confirm_revert_all';

/**
 * Converts `FileDiffData` returned by `sema-core` into `DiffContent` so we can
 * reuse the terminal Unified Diff renderer (`formatDiffBody`).
 */
export function fileDiffToDiffContent(diff: FileDiffData): DiffContent | null {
  if (diff.status !== 'ok') return null;
  if (diff.hunks && diff.hunks.length > 0) {
    return {
      type: diff.state === 'added' ? 'new' : 'update',
      patch: diff.hunks.map((h) => ({
        oldStart: h.oldStart,
        oldLines: h.oldLines,
        newStart: h.newStart,
        newLines: h.newLines,
        lines: [...h.lines],
      })),
    };
  }
  if (diff.state === 'added' && typeof diff.currentText === 'string') {
    const rawLines = diff.currentText.split(/\r?\n/);
    return {
      type: 'new',
      patch: [
        {
          oldStart: 0,
          oldLines: 0,
          newStart: 1,
          newLines: rawLines.length,
          lines: rawLines.map((l) => `+${l}`),
        },
      ],
      diffText: '',
    };
  }
  if (diff.state === 'deleted' && typeof diff.baselineText === 'string') {
    const rawLines = diff.baselineText.split(/\r?\n/);
    return {
      type: 'delete',
      patch: [
        {
          oldStart: 1,
          oldLines: rawLines.length,
          newStart: 0,
          newLines: 0,
          lines: rawLines.map((l) => `-${l}`),
        },
      ],
    };
  }
  return null;
}

function stateBadge(state: FileChangeSummary['state']): string {
  if (state === 'added') return 'A';
  if (state === 'deleted') return 'D';
  if (state === 'modified') return 'M';
  return '?';
}

function specialStatusText(
  item: FileChangeSummary,
  lang: CliLang,
): string | null {
  if (item.status === 'binary') return t(lang, 'changes.status.binary');
  if (item.status === 'tooLarge') return t(lang, 'changes.status.tooLarge');
  if (item.status === 'baselineUnavailable') {
    return t(lang, 'changes.status.baselineUnavailable');
  }
  if (item.status === 'currentUnreadable') {
    return t(lang, 'changes.status.currentUnreadable');
  }
  if (item.rawChanged) return t(lang, 'changes.status.formatChanged');
  return null;
}

export interface ChangesPanelProps {
  readonly controller: SessionController;
  readonly terminalWidth: number;
  readonly theme: ThemePalette;
  readonly lang: CliLang;
  readonly onClose: () => void;
}

export const ChangesPanel: React.FC<ChangesPanelProps> = ({
  controller,
  terminalWidth,
  theme,
  lang,
  onClose,
}) => {
  const [mode, setMode] = useState<ChangesMode>('list');
  const [loading, setLoading] = useState(true);
  const [files, setFiles] = useState<readonly FileChangeSummary[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [activeDiff, setActiveDiff] = useState<FileDiffData | null>(null);
  const [diffScroll, setDiffScroll] = useState(0);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadFiles = useCallback(async () => {
    if (!controller.getFileChanges) {
      setFiles([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const list = await controller.getFileChanges();
      setFiles(list);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusMessage(t(lang, 'changes.msg.loadFailed', { error: msg }));
    } finally {
      setLoading(false);
    }
  }, [controller, lang]);

  useEffect(() => {
    void loadFiles();
  }, [loadFiles]);

  useEffect(() => {
    if (selectedIndex >= files.length) {
      setSelectedIndex(Math.max(0, files.length - 1));
    }
  }, [files.length, selectedIndex]);

  const selectedFile = files[selectedIndex] ?? null;

  const openDiff = useCallback(
    async (file: FileChangeSummary) => {
      if (!controller.getFileDiff) {
        setStatusMessage(t(lang, 'changes.msg.unsupported'));
        return;
      }
      setBusy(true);
      try {
        const diff = await controller.getFileDiff(file.filePath);
        setActiveDiff(diff);
        setDiffScroll(0);
        setMode('diff');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setStatusMessage(t(lang, 'changes.msg.diffFailed', { error: msg }));
      } finally {
        setBusy(false);
      }
    },
    [controller, lang],
  );

  const executeRevert = useCallback(
    async (targetPaths?: readonly string[]) => {
      if (!controller.revertFileChanges) {
        setStatusMessage(t(lang, 'changes.msg.unsupported'));
        setMode('list');
        return;
      }
      setBusy(true);
      try {
        const results = await controller.revertFileChanges(targetPaths);
        const okCount = results.filter((r) => r.action !== 'failed').length;
        const failCount = results.filter((r) => r.action === 'failed').length;
        if (failCount > 0) {
          setStatusMessage(
            t(lang, 'changes.msg.revertPartial', {
              ok: okCount,
              failed: failCount,
            }),
          );
        } else {
          setStatusMessage(
            t(lang, 'changes.msg.reverted', { count: okCount }),
          );
        }
        setActiveDiff(null);
        setMode('list');
        await loadFiles();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setStatusMessage(t(lang, 'changes.msg.revertFailed', { error: msg }));
        setMode('list');
      } finally {
        setBusy(false);
      }
    },
    [controller, lang, loadFiles],
  );

  const diffBody = useMemo(() => {
    if (!activeDiff) return null;
    const content = fileDiffToDiffContent(activeDiff);
    if (!content) return null;
    return formatDiffBody(content, {
      maxLines: 5000,
      terminalWidth: Math.max(40, terminalWidth - 4),
      lang,
      expanded: true,
      filePath: activeDiff.filePath,
    });
  }, [activeDiff, lang, terminalWidth]);

  const maxDiffScroll = diffBody
    ? Math.max(0, diffBody.lines.length - DIFF_VIEW_LINES)
    : 0;

  useInput((input, key) => {
    if (key.ctrl && input === 'c') {
      onClose();
      return;
    }
    if (busy) return;

    if (mode === 'confirm_revert_one') {
      if (input === 'y' || input === 'Y' || key.return) {
        const target = activeDiff?.filePath ?? selectedFile?.filePath;
        if (target) {
          void executeRevert([target]);
        } else {
          setMode('list');
        }
        return;
      }
      if (input === 'n' || input === 'N' || key.escape) {
        setMode(activeDiff ? 'diff' : 'list');
      }
      return;
    }

    if (mode === 'confirm_revert_all') {
      if (input === 'y' || input === 'Y' || key.return) {
        void executeRevert(files.map((f) => f.filePath));
        return;
      }
      if (input === 'n' || input === 'N' || key.escape) {
        setMode('list');
      }
      return;
    }

    if (mode === 'diff') {
      if (key.escape || key.backspace || input === 'q') {
        setActiveDiff(null);
        setMode('list');
        return;
      }
      if (key.upArrow || input === 'k') {
        setDiffScroll((prev) => Math.max(0, prev - 1));
        return;
      }
      if (key.downArrow || input === 'j') {
        setDiffScroll((prev) => Math.min(maxDiffScroll, prev + 1));
        return;
      }
      if (key.pageUp) {
        setDiffScroll((prev) => Math.max(0, prev - DIFF_VIEW_LINES));
        return;
      }
      if (key.pageDown) {
        setDiffScroll((prev) => Math.min(maxDiffScroll, prev + DIFF_VIEW_LINES));
        return;
      }
      if (input === 'r' && activeDiff) {
        setMode('confirm_revert_one');
      }
      return;
    }

    // List mode
    if (key.escape || input === 'q') {
      onClose();
      return;
    }
    if (key.upArrow || input === 'k') {
      setSelectedIndex((prev) =>
        files.length > 0 ? (prev > 0 ? prev - 1 : files.length - 1) : 0,
      );
      return;
    }
    if (key.downArrow || input === 'j') {
      setSelectedIndex((prev) =>
        files.length > 0 ? (prev + 1) % files.length : 0,
      );
      return;
    }
    if (key.return && selectedFile) {
      void openDiff(selectedFile);
      return;
    }
    if (input === 'r' && selectedFile) {
      setMode('confirm_revert_one');
      return;
    }
    if (input === 'R' && files.length > 0) {
      setMode('confirm_revert_all');
    }
  });

  const accent = resolveColor(theme, 'accent');
  const muted = resolveColor(theme, 'muted');
  const info = resolveColor(theme, 'accent');
  const success = resolveColor(theme, 'success');
  const warning = resolveColor(theme, 'warning');
  const errorColor = resolveColor(theme, 'error');
  const contentWidth = Math.max(40, terminalWidth - 6);

  if (mode === 'diff' && activeDiff) {
    const statusLabel = specialStatusText(activeDiff, lang);
    const visibleLines = diffBody
      ? diffBody.lines.slice(diffScroll, diffScroll + DIFF_VIEW_LINES)
      : [];

    return (
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor={accent}
        paddingX={1}
        marginY={1}
      >
        <Box justifyContent="space-between">
          <Text color={accent} bold wrap="truncate-end">
            [{stateBadge(activeDiff.state)}]{' '}
            {truncateEnd(activeDiff.displayPath, Math.max(20, contentWidth - 18))}
          </Text>
          <Text>
            {(activeDiff.additions ?? 0) > 0 && (
              <Text color={success}>+{activeDiff.additions} </Text>
            )}
            {(activeDiff.removals ?? 0) > 0 && (
              <Text color={errorColor}>-{activeDiff.removals}</Text>
            )}
          </Text>
        </Box>

        <Box flexDirection="column" marginTop={1}>
          {statusLabel ? (
            <Text color={warning}>{statusLabel}</Text>
          ) : visibleLines.length === 0 ? (
            <Text color={muted}>{t(lang, 'changes.diff.empty')}</Text>
          ) : (
            visibleLines.map((line, idx) => (
              <Text key={`${diffScroll}-${idx}`} wrap="truncate-end">
                {line.spans.map((span, sIdx) => (
                  <Text
                    key={sIdx}
                    color={span.color ? resolveColor(theme, span.color) : undefined}
                    backgroundColor={
                      span.bgColor ? resolveColor(theme, span.bgColor) : undefined
                    }
                    bold={span.bold}
                    dimColor={span.dim}
                  >
                    {span.text}
                  </Text>
                ))}
              </Text>
            ))
          )}
        </Box>

        {diffBody && diffBody.lines.length > DIFF_VIEW_LINES && (
          <Text color={muted} dimColor>
            {diffScroll + 1}-
            {Math.min(diffScroll + DIFF_VIEW_LINES, diffBody.lines.length)} /{' '}
            {diffBody.lines.length}
          </Text>
        )}

        <Box marginTop={1}>
          <Text color={muted} dimColor>
            {t(lang, 'changes.footer.diff')}
          </Text>
        </Box>
      </Box>
    );
  }

  const windowStart = Math.max(
    0,
    Math.min(
      selectedIndex - Math.floor(MAX_VISIBLE_FILES / 2),
      Math.max(0, files.length - MAX_VISIBLE_FILES),
    ),
  );
  const visibleFiles = files.slice(windowStart, windowStart + MAX_VISIBLE_FILES);

  const totalAdd = files.reduce((sum, f) => sum + (f.additions ?? 0), 0);
  const totalDel = files.reduce((sum, f) => sum + (f.removals ?? 0), 0);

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
          {t(lang, 'changes.title')} ({files.length})
        </Text>
        {files.length > 0 && (
          <Text>
            {totalAdd > 0 && <Text color={success}>+{totalAdd} </Text>}
            {totalDel > 0 && <Text color={errorColor}>-{totalDel}</Text>}
          </Text>
        )}
      </Box>

      <Box flexDirection="column" marginTop={1}>
        {loading ? (
          <Text color={muted}>{t(lang, 'common.loading')}</Text>
        ) : files.length === 0 ? (
          <Text color={muted}>{t(lang, 'changes.empty')}</Text>
        ) : (
          visibleFiles.map((file, idx) => {
            const absIdx = windowStart + idx;
            const isSelected = absIdx === selectedIndex;
            const statusText = specialStatusText(file, lang);
            const badge = stateBadge(file.state);
            const badgeColor =
              file.state === 'added'
                ? success
                : file.state === 'deleted'
                  ? errorColor
                  : warning;

            return (
              <Text key={file.filePath} wrap="truncate-end">
                <Text color={isSelected ? accent : muted} bold={isSelected}>
                  {isSelected ? `${UI_ICONS.pointer} ` : '  '}
                </Text>
                <Text color={badgeColor} bold>
                  [{badge}]
                </Text>
                <Text color={isSelected ? accent : undefined} bold={isSelected}>
                  {' '}
                  {truncateEnd(file.displayPath, Math.max(16, contentWidth - 22))}
                </Text>
                {statusText ? (
                  <Text color={warning}> ({statusText})</Text>
                ) : (
                  <>
                    {(file.additions ?? 0) > 0 && (
                      <Text color={success}> +{file.additions}</Text>
                    )}
                    {(file.removals ?? 0) > 0 && (
                      <Text color={errorColor}> -{file.removals}</Text>
                    )}
                  </>
                )}
              </Text>
            );
          })
        )}
      </Box>

      {statusMessage && (
        <Box marginTop={1}>
          <Text color={info}>{statusMessage}</Text>
        </Box>
      )}

      <Box marginTop={1}>
        {mode === 'confirm_revert_one' && (activeDiff || selectedFile) ? (
          <Text color={errorColor} bold>
            {t(lang, 'changes.confirmRevertOne', {
              path: truncateEnd(
                (activeDiff ?? selectedFile)!.displayPath,
                Math.max(16, contentWidth - 28),
              ),
            })}
          </Text>
        ) : mode === 'confirm_revert_all' ? (
          <Text color={errorColor} bold>
            {t(lang, 'changes.confirmRevertAll', { count: files.length })}
          </Text>
        ) : (
          <Text color={muted} dimColor>
            {t(lang, 'changes.footer.list')}
          </Text>
        )}
      </Box>
    </Box>
  );
};
