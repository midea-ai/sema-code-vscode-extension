import type { ThemeColor } from './theme.js';

export const EXPAND_HINT_TEXT = '(ctrl+o to expand)';
export const COLLAPSE_HINT_TEXT = '(ctrl+o to collapse)';

export const EXPAND_HINT_COLOR: ThemeColor = 'muted';
export const EXPAND_HINT_DIM = true;

export type ExpandHintMode = 'toggle' | 'expand-only';

/**
 * Returns the canonical expand/collapse hint text for the given state & mode.
 * Returns `''` when hidden (e.g. `expand-only` while already expanded).
 */
export function getExpandHintText(
  expanded: boolean,
  mode: ExpandHintMode = 'expand-only',
): string {
  if (expanded) {
    return mode === 'toggle' ? COLLAPSE_HINT_TEXT : '';
  }
  return EXPAND_HINT_TEXT;
}

/**
 * Returns a space-prefixed expand hint when collapsed, or `''` when expanded.
 * Useful for appending directly onto truncation summary lines.
 */
export function formatExpandHintSuffix(expanded: boolean): string {
  return expanded ? '' : ` ${EXPAND_HINT_TEXT}`;
}
