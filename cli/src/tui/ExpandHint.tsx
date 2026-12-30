import React from 'react';
import { Text } from 'ink';
import {
  COLLAPSE_HINT_TEXT,
  EXPAND_HINT_COLOR,
  EXPAND_HINT_DIM,
  EXPAND_HINT_TEXT,
  getExpandHintText,
  type ExpandHintMode,
} from '../render/expandHint.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';

export {
  COLLAPSE_HINT_TEXT,
  EXPAND_HINT_COLOR,
  EXPAND_HINT_DIM,
  EXPAND_HINT_TEXT,
  getExpandHintText,
  type ExpandHintMode,
};

export interface ExpandHintProps {
  readonly expanded?: boolean;
  readonly mode?: ExpandHintMode;
  readonly theme: ThemePalette;
  readonly prefix?: string;
}

export const ExpandHint: React.FC<ExpandHintProps> = ({
  expanded = false,
  mode = 'expand-only',
  theme,
  prefix = '',
}) => {
  const text = getExpandHintText(expanded, mode);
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
