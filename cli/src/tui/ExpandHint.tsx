import React from 'react';
import { Text } from 'ink';
import {
  COLLAPSE_HINT_TEXT,
  EXPAND_DETAILS_HINT_TEXT,
  EXPAND_HINT_COLOR,
  EXPAND_HINT_DIM,
  EXPAND_HINT_TEXT,
  EXPAND_STEPS_HINT_TEXT,
  getExpandHintText,
  getGlobalExpandHintText,
  getGroupExpandHintText,
  nextExpandLevel,
  resolveEffectiveExpandLevel,
  type ExpandHintMode,
  type ExpandLevel,
} from '../render/expandHint.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';

export {
  COLLAPSE_HINT_TEXT,
  EXPAND_DETAILS_HINT_TEXT,
  EXPAND_HINT_COLOR,
  EXPAND_HINT_DIM,
  EXPAND_HINT_TEXT,
  EXPAND_STEPS_HINT_TEXT,
  getExpandHintText,
  getGlobalExpandHintText,
  getGroupExpandHintText,
  nextExpandLevel,
  resolveEffectiveExpandLevel,
  type ExpandHintMode,
  type ExpandLevel,
};

export interface ExpandHintProps {
  readonly expanded?: boolean;
  readonly level?: ExpandLevel;
  readonly hasToolGroups?: boolean;
  readonly mode?: ExpandHintMode;
  readonly theme: ThemePalette;
  readonly prefix?: string;
}

export const ExpandHint: React.FC<ExpandHintProps> = ({
  expanded = false,
  level,
  hasToolGroups,
  mode = 'expand-only',
  theme,
  prefix = '',
}) => {
  const text =
    level !== undefined
      ? getGlobalExpandHintText(level, hasToolGroups ?? true, mode)
      : getExpandHintText(expanded, mode);
  if (!text) return null;
  return (
    <Text
      color={resolveColor(theme, EXPAND_HINT_COLOR)}
      dimColor={EXPAND_HINT_DIM}
    >
      {prefix}
      {text}
    </Text>
  );
};
