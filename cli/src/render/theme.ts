export type ThemeColor =
  | 'primary'
  | 'secondary'
  | 'muted'
  | 'subtle'
  | 'accent'
  | 'heading'
  | 'success'
  | 'warning'
  | 'error'
  | 'diffAdd'
  | 'diffAddBg'
  | 'diffAddHighlightBg'
  | 'diffRemove'
  | 'diffRemoveBg'
  | 'diffRemoveHighlightBg'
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
      secondary: '#c8d3e0',
      muted: '#7c8b9e',
      subtle: '#526073',
      accent: '#58A7E8',
      heading: '#58b8e8',
      success: '#4ade80',
      warning: '#fbbf24',
      error: '#f87171',
      diffAdd: '#4ade80',
      diffAddBg: '#1b3528',
      diffAddHighlightBg: '#28593f',
      diffRemove: '#f87171',
      diffRemoveBg: '#3b1d22',
      diffRemoveHighlightBg: '#6b2a31',
      keyword: '#58b8e8',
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
      subtle: '#94a3b8',
      accent: '#1682b8',
      heading: '#0369a1',
      success: '#15803d',
      warning: '#b45309',
      error: '#dc2626',
      diffAdd: '#15803d',
      diffAddBg: '#dcfce7',
      diffAddHighlightBg: '#a7e8bc',
      diffRemove: '#dc2626',
      diffRemoveBg: '#fee2e2',
      diffRemoveHighlightBg: '#f8b4b4',
      keyword: '#1682b8',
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
      muted: '#8a827c',
      subtle: '#57534e',
      accent: '#f59e0b',
      heading: '#fdba74',
      success: '#84cc16',
      warning: '#fbbf24',
      error: '#f87171',
      diffAdd: '#84cc16',
      diffAddBg: '#273219',
      diffAddHighlightBg: '#3f5424',
      diffRemove: '#f87171',
      diffRemoveBg: '#3b1f1e',
      diffRemoveHighlightBg: '#6d2f2c',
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
      muted: '#82828c',
      subtle: '#52525b',
      accent: '#e4e4e7',
      heading: '#a1a1aa',
      success: '#d4d4d8',
      warning: '#eab308',
      error: '#ef4444',
      diffAdd: '#4ade80',
      diffAddBg: '#1c2f24',
      diffAddHighlightBg: '#2c523b',
      diffRemove: '#f87171',
      diffRemoveBg: '#351d20',
      diffRemoveHighlightBg: '#632b31',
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
  subtle: undefined,
  accent: undefined,
  heading: undefined,
  success: undefined,
  warning: undefined,
  error: undefined,
  diffAdd: undefined,
  diffAddBg: undefined,
  diffAddHighlightBg: undefined,
  diffRemove: undefined,
  diffRemoveBg: undefined,
  diffRemoveHighlightBg: undefined,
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
