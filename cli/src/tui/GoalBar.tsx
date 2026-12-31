import React from 'react';
import { Box, Text } from 'ink';
import { t, type CliLang, type I18nKey } from '../i18n/index.js';
import { FEED_ICONS } from '../render/icons.js';
import { truncateEnd } from '../render/terminalText.js';
import { resolveColor, type ThemeColor, type ThemePalette } from '../render/theme.js';
import type { GoalState } from '../session/types.js';

interface GoalBarProps {
  readonly goal: GoalState | null;
  readonly terminalWidth: number;
  readonly theme: ThemePalette;
  readonly lang: CliLang;
}

/**
 * Compact single-line Goal status bar in the Bottom Dock (D1-13).
 * Hidden when no goal is active or once the goal is completed (the achieved card
 * in the feed represents completion).
 */
export const GoalBar: React.FC<GoalBarProps> = ({
  goal,
  terminalWidth,
  theme,
  lang,
}) => {
  if (!goal || goal.status === 'completed') return null;

  const statusTone: ThemeColor =
    goal.status === 'running'
      ? 'accent'
      : goal.status === 'blocked'
        ? 'error'
        : 'warning';
  const statusLabel = t(lang, `goal.status.${goal.status}` as I18nKey);
  const roundLabel = `${goal.round}/${goal.maxRounds}`;
  const hint = t(lang, 'goal.bar.hint');
  const reserved = statusLabel.length + roundLabel.length + hint.length + 14;
  const maxTextWidth = Math.max(16, terminalWidth - reserved);
  const summaryText = truncateEnd(
    goal.text.replace(/\s+/g, ' ').trim(),
    maxTextWidth,
  );

  return (
    <Box paddingRight={1} marginTop={0} marginBottom={0}>
      <Text wrap="truncate-end">
        <Text color={resolveColor(theme, statusTone)} bold>
          {FEED_ICONS.goal} {statusLabel}
        </Text>
        <Text color={resolveColor(theme, 'muted')}> ({roundLabel}) </Text>
        <Text>{summaryText}</Text>
        <Text color={resolveColor(theme, 'subtle')}>
          {' '}
          {hint}
        </Text>
      </Text>
    </Box>
  );
};
