import type { ThemeColor } from './theme.js';

export type ExpandLevel = 'collapsed' | 'steps' | 'full';

export const EXPAND_HINT_TEXT = '(ctrl+o to expand)';
export const EXPAND_STEPS_HINT_TEXT = '(ctrl+o for steps)';
export const EXPAND_DETAILS_HINT_TEXT = '(ctrl+o for details)';
export const COLLAPSE_HINT_TEXT = '(ctrl+o to collapse)';

export const EXPAND_HINT_COLOR: ThemeColor = 'subtle';
export const EXPAND_HINT_DIM = false;

export type ExpandHintMode = 'toggle' | 'expand-only';

/**
 * Normalizes expand level against whether the current page has tool groups.
 * Without tool groups, `steps` does not exist and collapses back to `collapsed`.
 */
export function resolveEffectiveExpandLevel(
  level: ExpandLevel,
  hasToolGroups: boolean,
): ExpandLevel {
  if (!hasToolGroups && level === 'steps') {
    return 'collapsed';
  }
  return level;
}

/**
 * Cycles the global disclosure state controlled by Ctrl+O:
 * - With tool groups: `collapsed` -> `steps` -> `full` -> `collapsed`.
 * - Without tool groups: `collapsed` -> `full` -> `collapsed`.
 */
export function nextExpandLevel(
  level: ExpandLevel,
  hasToolGroups = true,
): ExpandLevel {
  if (!hasToolGroups) {
    return level === 'full' ? 'collapsed' : 'full';
  }
  if (level === 'collapsed') return 'steps';
  if (level === 'steps') return 'full';
  return 'collapsed';
}

/**
 * Computes the globally consistent Ctrl+O hint text for any widget on screen.
 *
 * Invariant: At any moment, every visible `ctrl+o` hint across the entire page
 * displays the exact same label matching what the next Ctrl+O keypress will do:
 * - With tool groups (3-level):
 *   - `collapsed`: toggle -> `(ctrl+o for steps)`, expand-only -> `''`
 *   - `steps`:     all -> `(ctrl+o for details)`
 *   - `full`:      toggle -> `(ctrl+o to collapse)`, expand-only -> `''`
 * - Without tool groups (2-level):
 *   - `collapsed`: all -> `(ctrl+o to expand)`
 *   - `full`:      toggle -> `(ctrl+o to collapse)`, expand-only -> `''`
 */
export function getGlobalExpandHintText(
  level: ExpandLevel,
  hasToolGroups: boolean,
  mode: ExpandHintMode = 'expand-only',
): string {
  const effective = resolveEffectiveExpandLevel(level, hasToolGroups);
  if (hasToolGroups) {
    if (effective === 'collapsed') {
      return mode === 'toggle' ? EXPAND_STEPS_HINT_TEXT : '';
    }
    if (effective === 'steps') {
      return EXPAND_DETAILS_HINT_TEXT;
    }
    return mode === 'toggle' ? COLLAPSE_HINT_TEXT : '';
  }

  if (effective === 'full') {
    return mode === 'toggle' ? COLLAPSE_HINT_TEXT : '';
  }
  return EXPAND_HINT_TEXT;
}

/**
 * Convenience alias for grouped tool views (which imply `hasToolGroups = true`).
 */
export function getGroupExpandHintText(level: ExpandLevel): string {
  return getGlobalExpandHintText(level, true, 'toggle');
}

/**
 * Returns the canonical expand/collapse hint text for 2-state widgets.
 * Returns `''` when hidden (e.g. `expand-only` while already expanded).
 */
export function getExpandHintText(
  expanded: boolean,
  mode: ExpandHintMode = 'expand-only',
): string {
  return getGlobalExpandHintText(expanded ? 'full' : 'collapsed', false, mode);
}

export interface ExpandHintContext {
  readonly expandLevel?: ExpandLevel;
  readonly hasToolGroups?: boolean;
}

/**
 * Returns a space-prefixed expand hint for truncation summary lines, respecting
 * the global expand level & tool-group presence so hints never contradict.
 */
export function formatExpandHintSuffix(
  expanded: boolean,
  ctx?: ExpandHintContext,
): string {
  if (ctx && (ctx.expandLevel !== undefined || ctx.hasToolGroups !== undefined)) {
    const level: ExpandLevel =
      ctx.expandLevel ?? (expanded ? 'full' : 'collapsed');
    const text = getGlobalExpandHintText(
      level,
      Boolean(ctx.hasToolGroups),
      'expand-only',
    );
    return text ? ` ${text}` : '';
  }
  return expanded ? '' : ` ${EXPAND_HINT_TEXT}`;
}
