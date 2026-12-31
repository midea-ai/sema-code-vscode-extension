/**
 * Single source of truth for all CLI text icons & spinner glyphs.
 * Edit values here to adjust iconography consistently across the entire TUI.
 */

/**
 * Glyph selection rules (keep icon sizes consistent across terminals):
 * - Avoid emoji-capable code points (e.g. ⚠ ℹ ⏱ ☑ ✖ ✳): terminals may draw them as
 *   colored 2-cell emoji while Ink measures them inconsistently.
 * - Prefer East-Asian-Width "Neutral" glyphs over "Ambiguous" ones (e.g. ≡ ◈ ◎ ▣ ◇),
 *   which CJK-configured terminals render double-width.
 * - Prefer glyphs bundled in common monospace fonts (Menlo / DejaVu Sans Mono) to avoid
 *   font fallback with mismatched metrics.
 * Exception: `FEED_ICONS.attachment` intentionally keeps the 📎 emoji.
 */

/** Tool row icons (all single-cell monochrome glyphs so icon columns stay aligned). */
export const TOOL_ICONS = {
  read: '≣',
  search: '/',
  edit: '✎',
  bash: '$',
  mcp: '⊞',
  fetch: '⊚',
  skill: '✦',
  cron: '◷',
  image: '⊡',
  job: '◌',
  ask: '?',
  default: '◌',
  error: '✗',
  denied: '⊘',
  agentDone: '✓',
} as const;

/** Main feed, user/assistant gutters, and bottom-dock bar icons. */
export const FEED_ICONS = {
  userPrompt: '>',
  injectedPrompt: '<',
  assistantDot: '●',
  goal: '⊚',
  cronSource: '◷',
  designMode: '✦',
  attachment: '📎',
  continuation: '⎿',
  fallbackDot: '·',
} as const;

/** Semantic status & indicator glyphs shared across notices, todos, and panels. */
export const STATUS_ICONS = {
  success: '✓',
  error: '✗',
  errorAlt: '✕',
  warning: '!',
  info: 'i',
  denied: '⊘',
  active: '●',
  inactive: '○',
  connecting: '◐',
  inProgress: '●',
} as const;

/** Interactive list, selection, and disclosure UI glyphs. */
export const UI_ICONS = {
  pointer: '❯',
  collapsed: '▸',
  expanded: '▾',
  star: '★',
} as const;

/** Shared braille spinner frames for running tools, groups, and ProcessingSpinner (80ms/frame). */
export const SPINNER_FRAMES = [
  '⠋',
  '⠙',
  '⠹',
  '⠸',
  '⠼',
  '⠴',
  '⠦',
  '⠧',
  '⠇',
  '⠏',
] as const;
