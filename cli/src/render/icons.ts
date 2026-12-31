/**
 * Single source of truth for all CLI text icons & spinner glyphs.
 * Edit values here to adjust iconography consistently across the entire TUI.
 */

/** Tool row icons (all single-cell monochrome glyphs so icon columns stay aligned). */
export const TOOL_ICONS = {
  read: '≡',
  search: '⌕',
  edit: '✎',
  bash: '$',
  mcp: '◈',
  fetch: '◎',
  skill: '✦',
  cron: '◷',
  image: '▣',
  job: '◇',
  ask: '?',
  default: '◇',
  error: '✗',
  denied: '⊘',
  agentDone: '✓',
} as const;

/** Main feed, user/assistant gutters, and bottom-dock bar icons. */
export const FEED_ICONS = {
  userPrompt: '>',
  injectedPrompt: '<',
  assistantDot: '●',
  groupEllipsis: '…',
  goal: '◎',
  cronSource: '⏱',
  designMode: '✦',
  todo: '☑',
  attachment: '📎',
  continuation: '⎿',
  fallbackDot: '·',
} as const;

/** Semantic status & indicator glyphs shared across notices, todos, and panels. */
export const STATUS_ICONS = {
  success: '✓',
  error: '✗',
  errorAlt: '✖',
  warning: '⚠',
  info: 'ℹ',
  denied: '⊘',
  active: '●',
  inactive: '○',
  connecting: '◐',
  inProgress: '▸',
} as const;

/** Interactive list, selection, and disclosure UI glyphs. */
export const UI_ICONS = {
  pointer: '❯',
  collapsed: '▸',
  expanded: '▾',
  star: '★',
} as const;

const PROCESSING_SPINNER_HALF = ['·', '✢', '✳', '∗', '✻', '✽'] as const;

/** Animated spinner frame sequences. */
export const SPINNER_FRAMES = {
  /** Braille spinner for running tools and tool groups (80ms/frame). */
  tool: ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] as const,
  /** Pulsing star sequence for the main ProcessingSpinner (120ms/frame). */
  processing: [
    ...PROCESSING_SPINNER_HALF,
    ...[...PROCESSING_SPINNER_HALF].reverse(),
  ] as readonly string[],
} as const;
