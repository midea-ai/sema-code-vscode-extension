import React, { useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { t, type CliLang, type I18nKey } from '../i18n/index.js';
import { FEED_ICONS, STATUS_ICONS, UI_ICONS } from '../render/icons.js';
import { resolveColor, type ThemeColor, type ThemePalette } from '../render/theme.js';
import type { GoalState, SessionController } from '../session/types.js';

type GoalPanelMode = 'browse' | 'edit' | 'confirm_clear';

export interface GoalPanelProps {
  readonly controller: SessionController;
  readonly goal: GoalState | null;
  readonly terminalWidth: number;
  readonly theme: ThemePalette;
  readonly lang: CliLang;
  readonly onClose: () => void;
}

export const GoalPanel: React.FC<GoalPanelProps> = ({
  controller,
  goal,
  terminalWidth,
  theme,
  lang,
  onClose,
}) => {
  const [mode, setMode] = useState<GoalPanelMode>(() =>
    goal && goal.status !== 'completed' ? 'browse' : 'edit',
  );
  const [draft, setDraft] = useState<string>(() =>
    goal && goal.status !== 'completed' ? goal.text : '',
  );
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  useEffect(() => {
    if (mode !== 'edit') {
      setDraft(goal && goal.status !== 'completed' ? goal.text : '');
    }
  }, [goal, mode]);

  const activeGoal = goal && goal.status !== 'completed' ? goal : null;

  useInput((input, key) => {
    if (key.ctrl && input === 'c') {
      onClose();
      return;
    }

    if (mode === 'confirm_clear') {
      if (input === 'y' || input === 'Y' || key.return) {
        if (controller.clearGoal) {
          controller.clearGoal();
          setStatusMessage(t(lang, 'goal.panel.msg.cleared'));
        } else {
          setStatusMessage(t(lang, 'goal.panel.msg.unsupported'));
        }
        setMode('browse');
        return;
      }
      if (input === 'n' || input === 'N' || key.escape) {
        setMode('browse');
      }
      return;
    }

    if (mode === 'edit') {
      if (key.escape) {
        if (activeGoal) {
          setDraft(activeGoal.text);
          setMode('browse');
        } else {
          onClose();
        }
        return;
      }
      if (key.return) {
        const trimmed = draft.trim();
        if (!trimmed) {
          if (activeGoal) {
            setMode('browse');
          } else {
            onClose();
          }
          return;
        }
        if (activeGoal && controller.updateGoal) {
          controller.updateGoal(trimmed);
          setStatusMessage(t(lang, 'goal.panel.msg.updated'));
          setMode('browse');
        } else {
          // No active goal yet: pass `/goal <text>` to core so it initializes and starts running
          controller.sendInput(`/goal ${trimmed}`, `/goal ${trimmed}`);
          onClose();
        }
        return;
      }
      if (key.backspace || key.delete) {
        setDraft((prev) => prev.slice(0, -1));
        return;
      }
      if (!key.ctrl && !key.meta && input) {
        setDraft((prev) => prev + input);
      }
      return;
    }

    // Browse mode
    if (key.escape) {
      onClose();
      return;
    }
    if (input === 'e' || input === 'E') {
      setDraft(activeGoal?.text ?? '');
      setStatusMessage(null);
      setMode('edit');
      return;
    }
    if (!activeGoal) return;

    if ((input === 'p' || input === 'P') && activeGoal.status === 'running') {
      if (controller.pauseGoal) {
        controller.pauseGoal();
        setStatusMessage(t(lang, 'goal.panel.msg.paused'));
      } else {
        setStatusMessage(t(lang, 'goal.panel.msg.unsupported'));
      }
      return;
    }
    if (
      (input === 'r' || input === 'R') &&
      (activeGoal.status === 'paused' || activeGoal.status === 'blocked')
    ) {
      if (controller.resumeGoal) {
        controller.resumeGoal();
        setStatusMessage(t(lang, 'goal.panel.msg.resumed'));
      } else {
        setStatusMessage(t(lang, 'goal.panel.msg.unsupported'));
      }
      return;
    }
    if (input === 'c' || input === 'C' || input === 'd' || input === 'D') {
      setStatusMessage(null);
      setMode('confirm_clear');
    }
  });

  const accent = resolveColor(theme, 'accent');
  const muted = resolveColor(theme, 'muted');
  const statusTone: ThemeColor = activeGoal
    ? activeGoal.status === 'running'
      ? 'accent'
      : activeGoal.status === 'blocked'
        ? 'error'
        : 'warning'
    : 'muted';

  const footerText =
    mode === 'edit'
      ? t(lang, 'goal.panel.footer.edit')
      : mode === 'confirm_clear'
        ? t(lang, 'goal.panel.footer.confirmClear')
        : activeGoal
          ? t(lang, 'goal.panel.footer.browse')
          : t(lang, 'goal.panel.footer.empty');

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={accent}
      paddingX={1}
      marginBottom={1}
      width={Math.max(40, terminalWidth - 2)}
    >
      <Box justifyContent="space-between">
        <Text color={accent} bold>
          {FEED_ICONS.goal} {t(lang, 'goal.panel.title')}
        </Text>
        {activeGoal && (
          <Text>
            <Text color={resolveColor(theme, statusTone)} bold>
              {t(lang, `goal.status.${activeGoal.status}` as I18nKey)}
            </Text>
            <Text color={muted}>
              {' · '}
              {t(lang, 'goal.panel.round', {
                round: activeGoal.round,
                max: activeGoal.maxRounds,
              })}
            </Text>
          </Text>
        )}
      </Box>

      {mode === 'edit' ? (
        <Box flexDirection="column" marginTop={1}>
          <Text color={muted}>{t(lang, 'goal.panel.editLabel')}</Text>
          <Text wrap="wrap">
            <Text color={accent} bold>
              {`${UI_ICONS.pointer} `}
            </Text>
            {draft ? (
              <Text>{draft}▌</Text>
            ) : (
              <Text color={muted} dimColor>
                {t(lang, 'goal.panel.editPlaceholder')}
              </Text>
            )}
          </Text>
        </Box>
      ) : activeGoal ? (
        <Box flexDirection="column" marginTop={1}>
          <Text wrap="wrap">{activeGoal.text}</Text>
        </Box>
      ) : (
        <Box marginTop={1}>
          <Text color={muted} wrap="wrap">
            {t(lang, 'goal.panel.empty')}
          </Text>
        </Box>
      )}

      {mode === 'confirm_clear' && (
        <Box marginTop={1}>
          <Text color={resolveColor(theme, 'warning')} bold>
            {t(lang, 'goal.panel.confirmClear')}
          </Text>
        </Box>
      )}

      {statusMessage && (
        <Box marginTop={1}>
          <Text color={resolveColor(theme, 'accent')} wrap="wrap">
            {STATUS_ICONS.info} {statusMessage}
          </Text>
        </Box>
      )}

      <Box marginTop={1}>
        <Text color={muted} dimColor wrap="truncate-end">
          {footerText}
        </Text>
      </Box>
    </Box>
  );
};
