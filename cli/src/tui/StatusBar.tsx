import React from 'react';
import { Box, Text } from 'ink';
import { t, type CliLang } from '../i18n/index.js';
import { displayWidth } from '../render/terminalText.js';
import type { SessionSnapshot } from '../session/types.js';
import { resolveColor, type ThemeColor, type ThemePalette } from '../render/theme.js';

export interface StatusBarProps {
  readonly snapshot: SessionSnapshot;
  readonly terminalWidth: number;
  readonly theme: ThemePalette;
  readonly lang: CliLang;
  readonly exitHint: boolean;
  readonly shortcutsOpen?: boolean;
  readonly hasInputDraft?: boolean;
}

/**
 * Formats context window usage as a compact percentage (e.g. `9.1%`, `100%`).
 * Returns `null` when usage is unavailable or rounds to 0% so 0% is hidden.
 */
export function formatContextUsagePercent(
  usage: SessionSnapshot['usage'],
): string | null {
  if (!usage || usage.maxTokens <= 0 || usage.useTokens <= 0) {
    return null;
  }
  const pct = Math.min(100, (usage.useTokens / usage.maxTokens) * 100);
  const rounded = Math.round(pct * 10) / 10;
  if (rounded <= 0) {
    return null;
  }
  return rounded >= 100 ? '100%' : `${rounded.toFixed(1)}%`;
}

export const StatusBar: React.FC<StatusBarProps> = ({
  snapshot,
  terminalWidth,
  theme,
  lang,
  exitHint,
  shortcutsOpen = false,
  hasInputDraft = false,
}) => {
  const muted = resolveColor(theme, 'muted');

  const permTone: ThemeColor =
    snapshot.permissionLevel === 'Bypass'
      ? 'error'
      : snapshot.permissionLevel === 'AutoRun'
        ? 'warning'
        : snapshot.permissionLevel === 'AutoEdit'
          ? 'accent'
          : 'success';

  const usageRatio =
    snapshot.usage && snapshot.usage.maxTokens > 0
      ? snapshot.usage.useTokens / snapshot.usage.maxTokens
      : 0;
  const usageTone: ThemeColor =
    usageRatio >= 0.9 ? 'error' : usageRatio >= 0.75 ? 'warning' : 'muted';
  const contextPctText = formatContextUsagePercent(snapshot.usage);
  const modelText = snapshot.model || t(lang, 'app.noModel');

  const leftHint = hasInputDraft
    ? ''
    : exitHint
      ? t(lang, 'status.exitHint')
      : snapshot.state === 'processing'
        ? t(lang, 'status.interruptHint')
        : t(lang, 'status.shortcutsHint');

  const rightPlainText = `${snapshot.permissionLevel} · ${modelText} · ${snapshot.agentMode}${contextPctText ? ` ${contextPctText}` : ''}`;
  const availableWidth = Math.max(0, terminalWidth - 1);
  const leftWidth = displayWidth(leftHint);
  const rightWidth = displayWidth(rightPlainText);
  const requiredGap = leftWidth > 0 ? 2 : 0;
  const showRight = leftWidth + requiredGap + rightWidth <= availableWidth;

  return (
    <Box flexDirection="column">
      <Box
        flexDirection="row"
        justifyContent="space-between"
        paddingRight={1}
        gap={2}
      >
        <Box flexShrink={1}>
          {leftHint ? (
            <Text
              wrap="truncate-end"
              color={exitHint ? resolveColor(theme, 'warning') : muted}
              dimColor={!exitHint}
            >
              {leftHint}
            </Text>
          ) : null}
        </Box>
        {showRight ? (
          <Box flexShrink={0}>
            <Text wrap="truncate-end">
              <Text color={resolveColor(theme, permTone)}>
                {snapshot.permissionLevel}
              </Text>
              <Text color={muted}> · </Text>
              <Text
                color={snapshot.model ? muted : resolveColor(theme, 'warning')}
              >
                {modelText}
              </Text>
              <Text color={muted}> · </Text>
              <Text color={muted}>{snapshot.agentMode}</Text>
              {contextPctText ? (
                <Text
                  color={resolveColor(theme, usageTone)}
                  bold={usageRatio >= 0.8}
                >
                  {' '}
                  {contextPctText}
                </Text>
              ) : null}
            </Text>
          </Box>
        ) : null}
      </Box>
      {shortcutsOpen ? (
        <Box flexDirection="column" paddingLeft={2} paddingRight={1}>
          <Text color={muted} dimColor wrap="truncate-end">
            {t(lang, 'status.shortcuts.line1')}
          </Text>
          <Text color={muted} dimColor wrap="truncate-end">
            {t(lang, 'status.shortcuts.line2')}
          </Text>
        </Box>
      ) : null}
    </Box>
  );
};
