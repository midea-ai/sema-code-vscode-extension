import React from 'react';
import { Box, Text } from 'ink';
import type { TodoItem } from '../session/types.js';
import { truncateEnd } from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';

interface TodoPanelProps {
  readonly todos: readonly TodoItem[];
  readonly terminalWidth: number;
  readonly theme: ThemePalette;
  readonly lang: 'zh' | 'en';
  readonly expanded: boolean;
}

const COMPACT_MAX_ITEMS = 4;

export const TodoPanel: React.FC<TodoPanelProps> = ({
  todos,
  terminalWidth,
  theme,
  lang,
  expanded,
}) => {
  if (todos.length === 0) return null;

  const completedCount = todos.filter((t) => t.status === 'completed').length;
  const inProgress = todos.filter((t) => t.status === 'in_progress');
  const accent = resolveColor(theme, 'accent');
  const success = resolveColor(theme, 'success');
  const muted = resolveColor(theme, 'muted');

  const showFullList = expanded || todos.length <= COMPACT_MAX_ITEMS;
  const maxLineWidth = Math.max(24, terminalWidth - 8);

  const renderItem = (item: TodoItem) => {
    const icon =
      item.status === 'completed'
        ? '✓'
        : item.status === 'in_progress'
          ? '▸'
          : '○';
    const iconColor =
      item.status === 'completed'
        ? success
        : item.status === 'in_progress'
          ? accent
          : muted;
    const suffix =
      item.status === 'in_progress' && item.progressText
        ? ` — ${item.progressText}`
        : '';
    const text = truncateEnd(`${item.title}${suffix}`, maxLineWidth);
    return (
      <Text key={item.id} wrap="truncate-end">
        <Text color={iconColor} bold={item.status === 'in_progress'}>
          {'  '}
          {icon}{' '}
        </Text>
        <Text
          color={item.status === 'completed' ? muted : undefined}
          dimColor={item.status === 'completed'}
          bold={item.status === 'in_progress'}
        >
          {text}
        </Text>
      </Text>
    );
  };

  return (
    <Box flexDirection="column" marginTop={0} marginBottom={0} paddingX={1}>
      <Text wrap="truncate-end">
        <Text color={accent} bold>
          ☑ {lang === 'en' ? 'Todos' : '待办进度'} ({completedCount}/{todos.length})
        </Text>
        {!showFullList && inProgress.length > 0 ? (
          <Text color={muted}>
            {' · '}
            {truncateEnd(
              `${inProgress[0].title}${inProgress[0].progressText ? ` (${inProgress[0].progressText})` : ''}`,
              Math.max(16, terminalWidth - 34),
            )}
          </Text>
        ) : null}
        {!showFullList ? (
          <Text color={muted} dimColor>
            {' '}
            [{lang === 'en' ? 'Ctrl+O all' : 'Ctrl+O 展开全部'}]
          </Text>
        ) : null}
      </Text>
      {showFullList && todos.map(renderItem)}
    </Box>
  );
};
