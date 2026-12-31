import React, { useEffect, useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { t, type CliLang } from '../i18n/index.js';
import { STATUS_ICONS, UI_ICONS } from '../render/icons.js';
import { truncateEnd } from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';
import {
  extractTurnItems,
  formatRelativeTurnTime,
  summarizeForkPreview,
  type TurnDiffStats,
  type TurnItem,
} from '../session/turns.js';
import type {
  ForkPreviewData,
  SessionController,
  SessionSnapshot,
} from '../session/types.js';

const MAX_VISIBLE_ROWS = 8;
const MAX_PREVIEW_FILES = 8;

type RewindMode = 'list' | 'confirm';

export interface RewindPanelProps {
  readonly controller: SessionController;
  readonly snapshot: SessionSnapshot;
  readonly terminalWidth: number;
  readonly theme: ThemePalette;
  readonly lang: CliLang;
  readonly onRewind: (
    turn: TurnItem,
    restoreFiles: boolean,
  ) => Promise<void>;
  readonly onClose: () => void;
}

interface TurnEntryWithStats {
  readonly turn: TurnItem;
  readonly preview: ForkPreviewData | null;
  readonly stats: TurnDiffStats;
}

export const RewindPanel: React.FC<RewindPanelProps> = ({
  controller,
  snapshot,
  terminalWidth,
  theme,
  lang,
  onRewind,
  onClose,
}) => {
  const turns = useMemo(
    () =>
      extractTurnItems(
        snapshot.committedBlocks,
        snapshot.state === 'processing',
      ),
    [snapshot.committedBlocks, snapshot.state],
  );

  // Preload checkpoint diff stats per turn so the list shows file count & +add/-del
  const entries = useMemo<readonly TurnEntryWithStats[]>(() => {
    return turns.map((turn) => {
      let preview: ForkPreviewData | null = null;
      if (turn.uuid && controller.getForkPreview) {
        try {
          preview = controller.getForkPreview(turn.uuid);
        } catch {
          preview = null;
        }
      }
      return {
        turn,
        preview,
        stats: summarizeForkPreview(preview),
      };
    });
  }, [controller, turns]);

  // Rows = all turns + 1 trailing "Current state" item (default selected)
  const totalRows = entries.length + 1;
  const currentRowIndex = entries.length;

  const [mode, setMode] = useState<RewindMode>('list');
  const [selectedIndex, setSelectedIndex] = useState<number>(currentRowIndex);
  const [confirmOptionIndex, setConfirmOptionIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [now] = useState(() => Date.now());

  useEffect(() => {
    if (selectedIndex >= totalRows) {
      setSelectedIndex(Math.max(0, totalRows - 1));
    }
  }, [totalRows, selectedIndex]);

  const selectedEntry =
    selectedIndex < entries.length ? entries[selectedIndex] : null;

  const hasRestorableFiles = Boolean(
    selectedEntry?.preview &&
      selectedEntry.preview.canRestoreFiles &&
      selectedEntry.preview.files.length > 0,
  );

  const confirmOptions = useMemo(() => {
    if (hasRestorableFiles) {
      return [
        {
          key: 'chat_only',
          label: t(lang, 'rewind.option.chatOnly'),
        },
        {
          key: 'chat_and_files',
          label: t(lang, 'rewind.option.chatAndFiles'),
        },
        { key: 'cancel', label: t(lang, 'common.cancel') },
      ];
    }
    return [
      {
        key: 'chat_only',
        label: t(lang, 'rewind.option.chatOnly'),
      },
      { key: 'cancel', label: t(lang, 'common.cancel') },
    ];
  }, [hasRestorableFiles, lang]);

  useInput((input, key) => {
    if (key.ctrl && input === 'c') {
      onClose();
      return;
    }
    if (busy) return;

    if (mode === 'confirm' && selectedEntry) {
      if (key.escape) {
        setMode('list');
        return;
      }
      if (key.upArrow || input === 'k') {
        setConfirmOptionIndex((prev) =>
          prev > 0 ? prev - 1 : confirmOptions.length - 1,
        );
        return;
      }
      if (key.downArrow || input === 'j') {
        setConfirmOptionIndex((prev) => (prev + 1) % confirmOptions.length);
        return;
      }
      if (key.return) {
        const chosen = confirmOptions[confirmOptionIndex];
        if (!chosen || chosen.key === 'cancel') {
          setMode('list');
          return;
        }
        const restoreFiles = chosen.key === 'chat_and_files';
        setBusy(true);
        void onRewind(selectedEntry.turn, restoreFiles).finally(() =>
          setBusy(false),
        );
      }
      return;
    }

    // List mode
    if (key.escape || input === 'q') {
      onClose();
      return;
    }
    if (key.upArrow || input === 'k') {
      setSelectedIndex((prev) => (prev > 0 ? prev - 1 : totalRows - 1));
      setStatusMessage(null);
      return;
    }
    if (key.downArrow || input === 'j') {
      setSelectedIndex((prev) => (prev + 1) % totalRows);
      setStatusMessage(null);
      return;
    }
    if (key.return) {
      if (selectedIndex === currentRowIndex) {
        onClose();
        return;
      }
      if (!selectedEntry) return;
      if (!selectedEntry.turn.uuid) {
        setStatusMessage(t(lang, 'turns.msg.noAnchor'));
        return;
      }
      if (snapshot.state === 'processing') {
        setStatusMessage(t(lang, 'turns.msg.busyProcessing'));
        return;
      }
      if (!controller.fork) {
        setStatusMessage(t(lang, 'turns.msg.unsupported'));
        return;
      }
      setStatusMessage(null);
      setConfirmOptionIndex(0);
      setMode('confirm');
    }
  });

  const accent = resolveColor(theme, 'accent');
  const muted = resolveColor(theme, 'muted');
  const success = resolveColor(theme, 'success');
  const warning = resolveColor(theme, 'warning');
  const errorColor = resolveColor(theme, 'error');
  const contentWidth = Math.max(40, terminalWidth - 6);

  if (mode === 'confirm' && selectedEntry) {
    const { turn, preview, stats } = selectedEntry;
    const visibleFiles = preview ? preview.files.slice(0, MAX_PREVIEW_FILES) : [];
    const extraFiles = preview ? preview.files.length - visibleFiles.length : 0;

    return (
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor={warning}
        paddingX={1}
        marginY={1}
      >
        <Box justifyContent="space-between">
          <Text color={warning} bold>
            ↺ {t(lang, 'rewind.confirm.title', { index: turn.index })}
          </Text>
          <Text color={muted}>
            {formatRelativeTurnTime(turn.timestamp, lang, now)}
          </Text>
        </Box>

        <Text color={muted} wrap="truncate-end">
          {truncateEnd(turn.title, contentWidth)}
        </Text>

        <Box flexDirection="column" marginTop={1}>
          {stats.fileCount > 0 ? (
            <>
              <Text wrap="truncate-end">
                <Text color={muted}>
                  {t(lang, 'rewind.confirm.fileSummary', {
                    count: stats.fileCount,
                  })}
                </Text>
                {stats.additions > 0 && (
                  <Text color={success}> +{stats.additions}</Text>
                )}
                {stats.removals > 0 && (
                  <Text color={errorColor}> -{stats.removals}</Text>
                )}
              </Text>
              {visibleFiles.map((f) => (
                <Text key={f.filePath} wrap="truncate-end">
                  <Text color={muted}>{'  · '}</Text>
                  <Text>
                    {truncateEnd(
                      f.displayPath,
                      Math.max(16, contentWidth - 18),
                    )}
                  </Text>
                  {f.binary ? (
                    <Text color={warning}> (binary)</Text>
                  ) : (
                    <>
                      {f.additions > 0 && (
                        <Text color={success}> +{f.additions}</Text>
                      )}
                      {f.removals > 0 && (
                        <Text color={errorColor}> -{f.removals}</Text>
                      )}
                    </>
                  )}
                </Text>
              ))}
              {extraFiles > 0 && (
                <Text color={muted} dimColor>
                  {'  '}… +{extraFiles} more
                </Text>
              )}
            </>
          ) : (
            <Text color={muted}>{t(lang, 'rewind.confirm.noFileChanges')}</Text>
          )}
        </Box>

        <Box flexDirection="column" marginTop={1}>
          {confirmOptions.map((opt, idx) => {
            const isSelected = idx === confirmOptionIndex;
            return (
              <Text
                key={opt.key}
                color={isSelected ? accent : undefined}
                bold={isSelected}
              >
                {isSelected ? `${UI_ICONS.pointer} ` : '  '}
                {opt.label}
              </Text>
            );
          })}
        </Box>

        <Box marginTop={1}>
          <Text color={muted} dimColor>
            {t(lang, 'rewind.footer.confirm')}
          </Text>
        </Box>
      </Box>
    );
  }

  const windowStart = Math.max(
    0,
    Math.min(
      selectedIndex - Math.floor(MAX_VISIBLE_ROWS / 2),
      Math.max(0, totalRows - MAX_VISIBLE_ROWS),
    ),
  );
  const windowEnd = Math.min(totalRows, windowStart + MAX_VISIBLE_ROWS);
  const visibleRowIndices: number[] = [];
  for (let i = windowStart; i < windowEnd; i++) {
    visibleRowIndices.push(i);
  }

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
          ↺ {t(lang, 'rewind.title')}
        </Text>
        <Text color={muted}>
          {t(lang, 'rewind.turnCount', { count: entries.length })}
        </Text>
      </Box>
      <Text color={muted} dimColor wrap="truncate-end">
        {t(lang, 'rewind.subtitle')}
      </Text>

      <Box flexDirection="column" marginTop={1}>
        {entries.length === 0 ? (
          <Text color={muted}>{t(lang, 'rewind.empty')}</Text>
        ) : (
          visibleRowIndices.map((rowIdx) => {
            const isSelected = rowIdx === selectedIndex;

            if (rowIdx === currentRowIndex) {
              return (
                <Box key="current-row" marginTop={1}>
                  <Text
                    color={isSelected ? accent : muted}
                    bold={isSelected}
                  >
                    {isSelected ? `${UI_ICONS.pointer} ` : '  '}{STATUS_ICONS.active} {t(lang, 'rewind.currentState')}
                  </Text>
                </Box>
              );
            }

            const entry = entries[rowIdx];
            const { turn, stats } = entry;
            const relTime = formatRelativeTurnTime(turn.timestamp, lang, now);
            const fileLabel =
              stats.fileCount > 0
                ? t(lang, 'rewind.filesChanged', { count: stats.fileCount })
                : t(lang, 'rewind.noFileChanges');

            return (
              <Box
                key={`${turn.index}-${turn.blockIndex}`}
                flexDirection="column"
              >
                <Text wrap="truncate-end">
                  <Text color={isSelected ? accent : muted} bold={isSelected}>
                    {isSelected ? `${UI_ICONS.pointer} ` : '  '}#{turn.index}{' '}
                  </Text>
                  <Text color={isSelected ? accent : undefined} bold={isSelected}>
                    {truncateEnd(turn.title, Math.max(18, contentWidth - 10))}
                  </Text>
                  {!turn.uuid && (
                    <Text color={warning}>
                      {' '}
                      ({t(lang, 'turns.noAnchorTag')})
                    </Text>
                  )}
                </Text>
                <Text wrap="truncate-end">
                  <Text color={muted} dimColor>
                    {'      '}
                    {relTime}
                    {'  │  '}
                    {fileLabel}
                  </Text>
                  {stats.fileCount > 0 && (
                    <>
                      <Text color={success}> +{stats.additions}</Text>
                      <Text color={errorColor}> -{stats.removals}</Text>
                    </>
                  )}
                </Text>
              </Box>
            );
          })
        )}
      </Box>

      {statusMessage && (
        <Box marginTop={1}>
          <Text color={warning}>{statusMessage}</Text>
        </Box>
      )}

      <Box marginTop={1}>
        <Text color={muted} dimColor>
          {t(lang, 'rewind.footer.list')}
        </Text>
      </Box>
    </Box>
  );
};
