import React from 'react';
import { Box, Text } from 'ink';
import type { CompletionItem, CompletionKind } from '../input/completions.js';
import { truncateEnd } from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';

interface CompletionPopupProps {
  readonly kind: CompletionKind;
  readonly items: readonly CompletionItem[];
  readonly selectedIndex: number;
  readonly terminalWidth: number;
  readonly theme: ThemePalette;
  readonly lang: 'zh' | 'en';
  readonly loading?: boolean;
}

const MAX_VISIBLE = 8;

export const CompletionPopup: React.FC<CompletionPopupProps> = ({
  kind,
  items,
  selectedIndex,
  terminalWidth,
  theme,
  lang,
  loading = false,
}) => {
  const accentColor = resolveColor(theme, 'accent');
  const mutedColor = resolveColor(theme, 'muted');
  const maxWidth = Math.max(30, terminalWidth - 4);

  const headerTitle =
    kind === 'slash'
      ? lang === 'en'
        ? 'Commands'
        : '斜杠命令'
      : lang === 'en'
        ? 'Workspace Files'
        : '工作区文件';

  const hintText =
    lang === 'en'
      ? '↑/↓ select · Tab/Enter confirm · Esc close'
      : '↑/↓ 选择 · Tab/Enter 确认 · Esc 关闭';

  if (loading && items.length === 0) {
    return (
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor={mutedColor}
        paddingX={1}
      >
        <Text color={mutedColor} dimColor>
          {headerTitle} · {lang === 'en' ? 'Scanning…' : '扫描工作区文件中…'}
        </Text>
      </Box>
    );
  }

  if (items.length === 0) {
    return null;
  }

  const clampedSelected = Math.max(0, Math.min(selectedIndex, items.length - 1));
  let start = 0;
  if (items.length > MAX_VISIBLE) {
    start = Math.max(
      0,
      Math.min(
        clampedSelected - Math.floor(MAX_VISIBLE / 2),
        items.length - MAX_VISIBLE,
      ),
    );
  }
  const visible = items.slice(start, start + MAX_VISIBLE);

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={mutedColor}
      paddingX={1}
    >
      <Box justifyContent="space-between">
        <Text color={accentColor} bold>
          {headerTitle} ({items.length})
        </Text>
        <Text color={mutedColor} dimColor>
          {truncateEnd(hintText, Math.max(16, maxWidth - 20))}
        </Text>
      </Box>

      {visible.map((item, idx) => {
        const realIdx = start + idx;
        const isSelected = realIdx === clampedSelected;
        const prefix = isSelected ? '› ' : '  ';
        const badge = item.badge ? `[${item.badge}] ` : '';
        const labelText =
          kind === 'slash' ? item.label.padEnd(14) : item.label;
        const descBudget = Math.max(
          0,
          maxWidth - prefix.length - labelText.length - badge.length - 3,
        );
        const desc =
          item.description && descBudget > 6
            ? truncateEnd(item.description, descBudget)
            : '';

        return (
          <Text key={item.id} wrap="truncate">
            <Text color={isSelected ? accentColor : mutedColor} bold={isSelected}>
              {prefix}
            </Text>
            <Text
              color={isSelected ? accentColor : undefined}
              bold={isSelected}
              inverse={isSelected}
            >
              {truncateEnd(labelText, maxWidth - 4)}
            </Text>
            {badge ? (
              <Text color={mutedColor} dimColor>
                {' '}
                {badge}
              </Text>
            ) : null}
            {desc ? (
              <Text color={mutedColor} dimColor={!isSelected}>
                {' '}
                {desc}
              </Text>
            ) : null}
          </Text>
        );
      })}
    </Box>
  );
};
