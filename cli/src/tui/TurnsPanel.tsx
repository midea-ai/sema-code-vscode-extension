import React, { useEffect, useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { t, type CliLang } from '../i18n/index.js';
import { UI_ICONS } from '../render/icons.js';
import { truncateEnd } from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';
import { extractTurnItems, type TurnItem } from '../session/turns.js';
import type {
  ForkPreviewData,
  SessionController,
  SessionSnapshot,
} from '../session/types.js';

const MAX_VISIBLE_TURNS = 8;
const MAX_PREVIEW_FILES = 10;

type TurnsMode = 'list' | 'fork_preview' | 'confirm_branch';

export interface TurnsPanelProps {
  readonly controller: SessionController;
  readonly snapshot: SessionSnapshot;
  readonly terminalWidth: number;
  readonly theme: ThemePalette;
  readonly lang: CliLang;
  readonly onFork: (
    turn: TurnItem,
    restoreFiles: boolean,
  ) => Promise<void>;
  readonly onBranch: (turn: TurnItem) => Promise<void>;
  readonly onClose: () => void;
}

export const TurnsPanel: React.FC<TurnsPanelProps> = ({
  controller,
  snapshot,
  terminalWidth,
  theme,
  lang,
  onFork,
  onBranch,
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

  const [mode, setMode] = useState<TurnsMode>('list');
  const [selectedIndex, setSelectedIndex] = useState(() =>
    Math.max(0, turns.length - 1),
  );
  const [preview, setPreview] = useState<ForkPreviewData | null>(null);
  const [forkOptionIndex, setForkOptionIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  useEffect(() => {
    if (selectedIndex >= turns.length) {
      setSelectedIndex(Math.max(0, turns.length - 1));
    }
  }, [turns.length, selectedIndex]);

  const selectedTurn = turns[selectedIndex] ?? null;

  const hasRestorableFiles = Boolean(
    preview && preview.canRestoreFiles && preview.files.length > 0,
  );

  const forkOptions = useMemo(() => {
    if (hasRestorableFiles) {
      return [
        { key: 'restore_and_fork', label: t(lang, 'turns.fork.restoreAndFork') },
        { key: 'fork_only', label: t(lang, 'turns.fork.forkOnly') },
        { key: 'cancel', label: t(lang, 'common.cancel') },
      ];
    }
    return [
      { key: 'fork_only', label: t(lang, 'turns.fork.fork') },
      { key: 'cancel', label: t(lang, 'common.cancel') },
    ];
  }, [hasRestorableFiles, lang]);

  const openForkPreview = (turn: TurnItem) => {
    if (!turn.uuid) {
      setStatusMessage(t(lang, 'turns.msg.noAnchor'));
      return;
    }
    if (snapshot.state === 'processing') {
      setStatusMessage(t(lang, 'turns.msg.busyProcessing'));
      return;
    }
    if (!controller.getForkPreview || !controller.fork) {
      setStatusMessage(t(lang, 'turns.msg.unsupported'));
      return;
    }
    try {
      const data = controller.getForkPreview(turn.uuid);
      setPreview(data);
      setForkOptionIndex(0);
      setStatusMessage(null);
      setMode('fork_preview');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusMessage(t(lang, 'turns.msg.previewFailed', { error: msg }));
    }
  };

  useInput((input, key) => {
    if (key.ctrl && input === 'c') {
      onClose();
      return;
    }
    if (busy) return;

    if (mode === 'confirm_branch' && selectedTurn) {
      if (input === 'y' || input === 'Y' || key.return) {
        setBusy(true);
        void onBranch(selectedTurn).finally(() => setBusy(false));
        return;
      }
      if (input === 'n' || input === 'N' || key.escape) {
        setMode('list');
      }
      return;
    }

    if (mode === 'fork_preview' && selectedTurn && preview) {
      if (key.escape) {
        setMode('list');
        setPreview(null);
        return;
      }
      if (key.upArrow || input === 'k') {
        setForkOptionIndex((prev) =>
          prev > 0 ? prev - 1 : forkOptions.length - 1,
        );
        return;
      }
      if (key.downArrow || input === 'j') {
        setForkOptionIndex((prev) => (prev + 1) % forkOptions.length);
        return;
      }
      if (key.return) {
        const chosen = forkOptions[forkOptionIndex];
        if (!chosen || chosen.key === 'cancel') {
          setMode('list');
          setPreview(null);
          return;
        }
        const restoreFiles = chosen.key === 'restore_and_fork';
        setBusy(true);
        void onFork(selectedTurn, restoreFiles).finally(() => setBusy(false));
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
        turns.length > 0 ? (prev > 0 ? prev - 1 : turns.length - 1) : 0,
      );
      return;
    }
    if (key.downArrow || input === 'j') {
      setSelectedIndex((prev) =>
        turns.length > 0 ? (prev + 1) % turns.length : 0,
      );
      return;
    }
    if ((key.return || input === 'f') && selectedTurn) {
      openForkPreview(selectedTurn);
      return;
    }
    if (input === 'b' && selectedTurn) {
      if (!selectedTurn.uuid) {
        setStatusMessage(t(lang, 'turns.msg.noAnchor'));
        return;
      }
      if (snapshot.state === 'processing') {
        setStatusMessage(t(lang, 'turns.msg.busyProcessing'));
        return;
      }
      if (!controller.branch) {
        setStatusMessage(t(lang, 'turns.msg.unsupported'));
        return;
      }
      setStatusMessage(null);
      setMode('confirm_branch');
    }
  });

  const accent = resolveColor(theme, 'accent');
  const muted = resolveColor(theme, 'muted');
  const info = resolveColor(theme, 'accent');
  const success = resolveColor(theme, 'success');
  const warning = resolveColor(theme, 'warning');
  const errorColor = resolveColor(theme, 'error');
  const contentWidth = Math.max(40, terminalWidth - 6);

  if (mode === 'fork_preview' && selectedTurn && preview) {
    const visibleFiles = preview.files.slice(0, MAX_PREVIEW_FILES);
    const extraFiles = preview.files.length - visibleFiles.length;

    return (
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor={warning}
        paddingX={1}
        marginY={1}
      >
        <Text color={warning} bold>
          {t(lang, 'turns.fork.title', { index: selectedTurn.index })}
        </Text>
        <Text color={muted} wrap="truncate-end">
          {truncateEnd(selectedTurn.title, contentWidth)}
        </Text>

        <Box flexDirection="column" marginTop={1}>
          {hasRestorableFiles ? (
            <>
              <Text color={info} bold>
                {t(lang, 'turns.fork.affectedFiles', {
                  count: preview.files.length,
                })}
              </Text>
              {visibleFiles.map((f) => {
                const effLabel =
                  f.effect === 'delete'
                    ? t(lang, 'turns.fork.effect.delete')
                    : f.effect === 'recreate'
                      ? t(lang, 'turns.fork.effect.recreate')
                      : t(lang, 'turns.fork.effect.modify');
                return (
                  <Text key={f.filePath} wrap="truncate-end">
                    <Text color={muted}>  [{effLabel}] </Text>
                    <Text>
                      {truncateEnd(f.displayPath, Math.max(16, contentWidth - 24))}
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
                );
              })}
              {extraFiles > 0 && (
                <Text color={muted} dimColor>
                  {'  '}… +{extraFiles} more
                </Text>
              )}
            </>
          ) : (
            <Text color={muted}>
              {preview.canRestoreFiles
                ? t(lang, 'turns.fork.noChangesAfter')
                : t(lang, 'turns.fork.noSnapshot')}
            </Text>
          )}
        </Box>

        <Box flexDirection="column" marginTop={1}>
          {forkOptions.map((opt, idx) => {
            const isSelected = idx === forkOptionIndex;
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
            {t(lang, 'turns.footer.fork')}
          </Text>
        </Box>
      </Box>
    );
  }

  const windowStart = Math.max(
    0,
    Math.min(
      selectedIndex - Math.floor(MAX_VISIBLE_TURNS / 2),
      Math.max(0, turns.length - MAX_VISIBLE_TURNS),
    ),
  );
  const visibleTurns = turns.slice(windowStart, windowStart + MAX_VISIBLE_TURNS);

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
          {t(lang, 'turns.title')} ({turns.length})
        </Text>
        <Text color={muted}>{t(lang, 'turns.subtitle')}</Text>
      </Box>

      <Box flexDirection="column" marginTop={1}>
        {turns.length === 0 ? (
          <Text color={muted}>{t(lang, 'turns.empty')}</Text>
        ) : (
          visibleTurns.map((turn, idx) => {
            const absIdx = windowStart + idx;
            const isSelected = absIdx === selectedIndex;
            return (
              <Box key={`${turn.index}-${turn.blockIndex}`} flexDirection="column">
                <Text wrap="truncate-end">
                  <Text color={isSelected ? accent : muted} bold={isSelected}>
                    {isSelected ? `${UI_ICONS.pointer} ` : '  '}#{turn.index}{' '}
                  </Text>
                  <Text color={isSelected ? accent : undefined} bold={isSelected}>
                    {truncateEnd(turn.title, Math.max(18, contentWidth - 22))}
                  </Text>
                  {turn.toolCount > 0 && (
                    <Text color={muted}>
                      {' '}
                      [{turn.toolCount} {lang === 'en' ? 'tools' : '工具'}]
                    </Text>
                  )}
                  {!turn.uuid && (
                    <Text color={warning}>
                      {' '}
                      ({t(lang, 'turns.noAnchorTag')})
                    </Text>
                  )}
                </Text>
                {turn.conclusion && (
                  <Text color={muted} dimColor wrap="truncate-end">
                    {'    '}→{' '}
                    {truncateEnd(turn.conclusion, Math.max(16, contentWidth - 8))}
                  </Text>
                )}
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
        {mode === 'confirm_branch' && selectedTurn ? (
          <Text color={info} bold>
            {t(lang, 'turns.confirmBranch', { index: selectedTurn.index })}
          </Text>
        ) : (
          <Text color={muted} dimColor>
            {t(lang, 'turns.footer.list')}
          </Text>
        )}
      </Box>
    </Box>
  );
};
