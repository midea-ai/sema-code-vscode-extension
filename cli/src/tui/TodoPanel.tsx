import React from 'react';
import { Box, Text } from 'ink';
import type { TodoItem } from '../session/types.js';
import { FEED_ICONS, STATUS_ICONS } from '../render/icons.js';
import { truncateEnd } from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';
import { ExpandHint, type ExpandLevel } from './ExpandHint.js';

interface TodoPanelProps {
  readonly todos: readonly TodoItem[];
  readonly terminalWidth: number;
  readonly theme: ThemePalette;
  readonly lang: 'zh' | 'en';
  readonly expanded: boolean;
  readonly expandLevel?: ExpandLevel;
  readonly hasToolGroups?: boolean;
}

const COMPACT_MAX_ITEMS = 4;

export const TodoPanel: React.FC<TodoPanelProps> = ({
  todos,
  terminalWidth,
  theme,
  lang,
  expanded,
  expandLevel,
  hasToolGroups = false,
}) => {
  if (todos.length === 0) return null;

  const resolvedLevel: ExpandLevel =
    expandLevel ?? (expanded ? 'full' : 'collapsed');
  const isFullExpanded = resolvedLevel === 'full';

  const completedCount = todos.filter((t) => t.status === 'completed').length;
  const inProgress = todos.filter((t) => t.status === 'in_progress');
  const accent = resolveColor(theme, 'accent');
  const success = resolveColor(theme, 'success');
  const muted = resolveColor(theme, 'muted');
  const subtle = resolveColor(theme, 'subtle');

  const showFullList = isFullExpanded || todos.length <= COMPACT_MAX_ITEMS;
  const maxLineWidth = Math.max(24, terminalWidth - 8);

  const renderItem = (item: TodoItem) => {
    const icon =
      item.status === 'completed'
        ? STATUS_ICONS.success
        : item.status === 'in_progress'
          ? STATUS_ICONS.inProgress
          : STATUS_ICONS.inactive;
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
          color={item.status === 'completed' ? subtle : undefined}
          bold={item.status === 'in_progress'}
        >
          {text}
        </Text>
      </Text>
    );
  };

  return (
    <Box flexDirection="column" marginTop={0} marginBottom={0} paddingRight={1}>
      <Text wrap="truncate-end">
        <Text color={accent} bold>
          {FEED_ICONS.todo} {lang === 'en' ? 'Todos' : '待办进度'} ({completedCount}/{todos.length})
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
          <ExpandHint
            level={resolvedLevel}
            hasToolGroups={hasToolGroups}
            mode="expand-only"
            theme={theme}
            prefix=" "
          />
        ) : null}
      </Text>
      {showFullList && todos.map(renderItem)}
    </Box>
  );
};
