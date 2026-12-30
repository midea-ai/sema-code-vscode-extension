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

const MAX_VISIBLE = 10;

type PopupRow =
  | {
      readonly type: 'header';
      readonly id: string;
      readonly label: string;
    }
  | {
      readonly type: 'item';
      readonly item: CompletionItem;
      readonly itemIndex: number;
    };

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

  const skillCount =
    kind === 'slash'
      ? items.filter((item) => item.section === 'skill').length
      : 0;
  const commandCount =
    kind === 'slash' ? items.length - skillCount : 0;

  const skillLabel = lang === 'en' ? 'Skills' : '技能';
  const commandLabel = lang === 'en' ? 'Commands' : '命令';

  const headerTitle = (() => {
    if (kind === 'file') {
      return lang === 'en'
        ? `Workspace Files (${items.length})`
        : `工作区文件 (${items.length})`;
    }
    if (skillCount > 0 && commandCount > 0) {
      return `${skillLabel} (${skillCount}) · ${commandLabel} (${commandCount})`;
    }
    if (skillCount > 0) {
      return `${skillLabel} (${skillCount})`;
    }
    if (commandCount > 0) {
      return `${commandLabel} (${commandCount})`;
    }
    return lang === 'en' ? 'Commands' : '斜杠命令';
  })();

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
  const showSectionHeaders =
    kind === 'slash' && skillCount > 0 && commandCount > 0;

  const rows: PopupRow[] = [];
  let lastSection: CompletionItem['section'] | undefined;
  let selectedRowIdx = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (showSectionHeaders) {
      const section = item.section ?? 'command';
      if (section !== lastSection) {
        lastSection = section;
        const label =
          section === 'skill'
            ? `── ${skillLabel} (${skillCount}) ──`
            : `── ${commandLabel} (${commandCount}) ──`;
        rows.push({
          type: 'header',
          id: `section:${section}`,
          label,
        });
      }
    }
    if (i === clampedSelected) {
      selectedRowIdx = rows.length;
    }
    rows.push({
      type: 'item',
      item,
      itemIndex: i,
    });
  }

  let start = 0;
  if (rows.length > MAX_VISIBLE) {
    start = Math.max(
      0,
      Math.min(
        selectedRowIdx - Math.floor(MAX_VISIBLE / 2),
        rows.length - MAX_VISIBLE,
      ),
    );
    // Keep the section header visible when the first item of a section is at the top of the window
    if (
      start === selectedRowIdx &&
      start > 0 &&
      rows[start - 1].type === 'header'
    ) {
      start -= 1;
    }
  }
  const visible = rows.slice(start, start + MAX_VISIBLE);

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={mutedColor}
      paddingX={1}
    >
      <Box justifyContent="space-between">
        <Text color={accentColor} bold>
          {headerTitle}
        </Text>
        <Text color={mutedColor} dimColor>
          {truncateEnd(hintText, Math.max(16, maxWidth - 20))}
        </Text>
      </Box>

      {visible.map((row) => {
        if (row.type === 'header') {
          return (
            <Text key={row.id} color={mutedColor} dimColor bold wrap="truncate">
              {truncateEnd(row.label, maxWidth - 2)}
            </Text>
          );
        }

        const { item, itemIndex } = row;
        const isSelected = itemIndex === clampedSelected;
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
