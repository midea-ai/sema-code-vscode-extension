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
  | 'diffRemove'
  | 'diffHunk'
  | 'code'
  | 'heading'
  | 'keyword'
  | 'string'
  | 'number';

export type ThemeId = 'default' | 'amber' | 'emerald' | 'violet' | 'mono';

export const THEME_IDS: readonly ThemeId[] = [
  'default',
  'amber',
  'emerald',
  'violet',
  'mono',
];

export interface ThemePalette {
  readonly id: ThemeId;
  readonly noColor: boolean;
  readonly colors: Readonly<Record<ThemeColor, string | undefined>>;
}

/**
 * All CLI themes keep primary body text as default terminal white/foreground (`undefined`)
 * and vary highlight, accent, secondary, muted, status, diff, and syntax colors.
 */
const THEME_PALETTES: Readonly<
  Record<ThemeId, Readonly<Record<ThemeColor, string | undefined>>>
> = {
  // Default cyan/blue scheme
  default: {
    primary: undefined,
    secondary: 'white',
    muted: 'gray',
    accent: 'cyan',
    info: 'blue',
    success: 'green',
    warning: 'yellow',
    error: 'red',
    diffAdd: 'green',
    diffRemove: 'red',
    diffHunk: 'cyan',
    code: 'yellow',
    heading: 'cyan',
    keyword: 'magenta',
    string: 'green',
    number: 'yellow',
  },
  // Warm amber/gold scheme
  amber: {
    primary: undefined,
    secondary: 'white',
    muted: 'gray',
    accent: 'yellow',
    info: 'cyan',
    success: 'green',
    warning: 'yellowBright',
    error: 'red',
    diffAdd: 'green',
    diffRemove: 'red',
    diffHunk: 'yellow',
    code: 'yellowBright',
    heading: 'yellow',
    keyword: 'redBright',
    string: 'green',
    number: 'cyan',
  },
  // Emerald/terminal green scheme
  emerald: {
    primary: undefined,
    secondary: 'white',
    muted: 'gray',
    accent: 'green',
    info: 'cyan',
    success: 'greenBright',
    warning: 'yellow',
    error: 'red',
    diffAdd: 'greenBright',
    diffRemove: 'red',
    diffHunk: 'green',
    code: 'cyan',
    heading: 'greenBright',
    keyword: 'cyan',
    string: 'yellow',
    number: 'magenta',
  },
  // Violet/magenta scheme
  violet: {
    primary: undefined,
    secondary: 'white',
    muted: 'gray',
    accent: 'magenta',
    info: 'blueBright',
    success: 'green',
    warning: 'yellow',
    error: 'redBright',
    diffAdd: 'green',
    diffRemove: 'redBright',
    diffHunk: 'magenta',
    code: 'magentaBright',
    heading: 'magentaBright',
    keyword: 'cyan',
    string: 'green',
    number: 'yellow',
  },
  // Minimal low-saturation monochrome with essential diff/error distinction
  mono: {
    primary: undefined,
    secondary: 'white',
    muted: 'gray',
    accent: 'white',
    info: 'gray',
    success: 'white',
    warning: 'yellow',
    error: 'red',
    diffAdd: 'green',
    diffRemove: 'red',
    diffHunk: 'gray',
    code: 'white',
    heading: 'white',
    keyword: 'white',
    string: 'gray',
    number: 'white',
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
  diffRemove: undefined,
  diffHunk: undefined,
  code: undefined,
  heading: undefined,
  keyword: undefined,
  string: undefined,
  number: undefined,
};

export function normalizeThemeId(input: unknown): ThemeId {
  if (typeof input !== 'string') return 'default';
  const lower = input.trim().toLowerCase();
  if (
    lower === 'default' ||
    lower === 'amber' ||
    lower === 'emerald' ||
    lower === 'violet' ||
    lower === 'mono'
  ) {
    return lower;
  }
  // Legacy values ('auto' | 'dark' | 'light') gracefully map to 'default'
  return 'default';
}

export function createThemePalette(
  themeId: string = 'default',
  env: NodeJS.ProcessEnv = process.env,
): ThemePalette {
  const noColor = env.NO_COLOR !== undefined && env.NO_COLOR !== '';
  const id = normalizeThemeId(themeId);
  return {
    id,
    noColor,
    colors: noColor ? NO_COLOR_MAP : THEME_PALETTES[id],
  };
}

export function resolveColor(
  theme: ThemePalette,
  token: ThemeColor | undefined,
): string | undefined {
  if (!token || theme.noColor) return undefined;
  return theme.colors[token];
}
