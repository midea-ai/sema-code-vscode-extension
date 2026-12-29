export type ThemeColor =
  | 'primary'
  | 'secondary'
  | 'muted'
  | 'accent'
  | 'info'
  | 'success'
  | 'warning'
  | 'error'
  | 'diffAdd'
  | 'diffAddBg'
  | 'diffRemove'
  | 'diffRemoveBg'
  | 'diffHunk'
  | 'code'
  | 'heading'
  | 'keyword'
  | 'string'
  | 'number';

export type ThemeId = 'default' | 'light' | 'amber' | 'mono';

export const THEME_IDS: readonly ThemeId[] = [
  'default',
  'light',
  'amber',
  'mono',
];

export interface ThemeDefinition {
  readonly id: ThemeId;
  readonly appearance: 'dark' | 'light';
  readonly colors: Readonly<Record<ThemeColor, string | undefined>>;
}

export interface ThemePalette {
  readonly id: ThemeId;
  readonly appearance: 'dark' | 'light';
  readonly noColor: boolean;
  readonly colors: Readonly<Record<ThemeColor, string | undefined>>;
}

/**
 * Single source of truth for all CLI colors.
 * Every theme defines a complete, cohesive TrueColor hex palette (UI tokens,
 * status/diff/syntax colors).
 * Primary body text always stays `undefined` to respect the terminal's native foreground.
 */
export const THEME_DEFINITIONS: Readonly<Record<ThemeId, ThemeDefinition>> = {
  // Default lake-blue dark theme (brand accent: #58b8e8)
  default: {
    id: 'default',
    appearance: 'dark',
    colors: {
      primary: undefined,
      secondary: '#cbd5e1',
      muted: '#8b98ab',
      accent: '#58b8e8',
      info: '#7dd3fc',
      success: '#4ade80',
      warning: '#fbbf24',
      error: '#f87171',
      diffAdd: '#4ade80',
      diffAddBg: '#1b3528',
      diffRemove: '#f87171',
      diffRemoveBg: '#3b1d22',
      diffHunk: '#58b8e8',
      code: '#93c5fd',
      heading: '#58b8e8',
      keyword: '#c4b5fd',
      string: '#86efac',
      number: '#fcd34d',
    },
  },

  // Clean light theme tuned for white/bright terminal backgrounds
  light: {
    id: 'light',
    appearance: 'light',
    colors: {
      primary: undefined,
      secondary: '#334155',
      muted: '#64748b',
      accent: '#1682b8',
      info: '#0369a1',
      success: '#15803d',
      warning: '#b45309',
      error: '#dc2626',
      diffAdd: '#15803d',
      diffAddBg: '#dcfce7',
      diffRemove: '#dc2626',
      diffRemoveBg: '#fee2e2',
      diffHunk: '#1682b8',
      code: '#0f766e',
      heading: '#1682b8',
      keyword: '#7c3aed',
      string: '#15803d',
      number: '#b45309',
    },
  },

  // Warm amber/stone dark theme
  amber: {
    id: 'amber',
    appearance: 'dark',
    colors: {
      primary: undefined,
      secondary: '#d6d3d1',
      muted: '#78716c',
      accent: '#f59e0b',
      info: '#fdba74',
      success: '#84cc16',
      warning: '#fbbf24',
      error: '#f87171',
      diffAdd: '#84cc16',
      diffAddBg: '#273219',
      diffRemove: '#f87171',
      diffRemoveBg: '#3b1f1e',
      diffHunk: '#f59e0b',
      code: '#fde68a',
      heading: '#f59e0b',
      keyword: '#fb923c',
      string: '#a3e635',
      number: '#fcd34d',
    },
  },

  // Minimal low-saturation monochrome with subtle status/diff cues
  mono: {
    id: 'mono',
    appearance: 'dark',
    colors: {
      primary: undefined,
      secondary: '#d4d4d8',
      muted: '#71717a',
      accent: '#e4e4e7',
      info: '#a1a1aa',
      success: '#d4d4d8',
      warning: '#eab308',
      error: '#ef4444',
      diffAdd: '#4ade80',
      diffAddBg: '#1c2f24',
      diffRemove: '#f87171',
      diffRemoveBg: '#351d20',
      diffHunk: '#a1a1aa',
      code: '#e4e4e7',
      heading: '#f4f4f5',
      keyword: '#e4e4e7',
      string: '#a1a1aa',
      number: '#d4d4d8',
    },
  },
};

const NO_COLOR_MAP: Readonly<Record<ThemeColor, undefined>> = {
  primary: undefined,
  secondary: undefined,
  muted: undefined,
  accent: undefined,
  info: undefined,
  success: undefined,
  warning: undefined,
  error: undefined,
  diffAdd: undefined,
  diffAddBg: undefined,
  diffRemove: undefined,
  diffRemoveBg: undefined,
  diffHunk: undefined,
  code: undefined,
  heading: undefined,
  keyword: undefined,
  string: undefined,
  number: undefined,
};

/**
 * Strictly parses a theme ID string. Returns `null` when invalid.
 */
export function parseThemeId(input: unknown): ThemeId | null {
  if (typeof input !== 'string') return null;
  const lower = input.trim().toLowerCase();
  if (
    lower === 'default' ||
    lower === 'light' ||
    lower === 'amber' ||
    lower === 'mono'
  ) {
    return lower;
  }
  return null;
}

/**
 * Normalizes any persisted or legacy theme value into a valid `ThemeId`.
 */
export function normalizeThemeId(input: unknown): ThemeId {
  const parsed = parseThemeId(input);
  if (parsed) return parsed;
  // Legacy values ('auto' | 'dark' | 'emerald' | 'violet' | unknown) gracefully map to 'default'
  return 'default';
}

export function createThemePalette(
  themeId: string = 'default',
  env: NodeJS.ProcessEnv = process.env,
): ThemePalette {
  const noColor = env.NO_COLOR !== undefined && env.NO_COLOR !== '';
  const id = normalizeThemeId(themeId);
  const def = THEME_DEFINITIONS[id];
  return {
    id,
    appearance: def.appearance,
    noColor,
    colors: noColor ? NO_COLOR_MAP : def.colors,
  };
}

export function resolveColor(
  theme: ThemePalette,
  token: ThemeColor | undefined,
): string | undefined {
  if (!token || theme.noColor) return undefined;
  return theme.colors[token];
}
