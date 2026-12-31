import React, { useMemo } from 'react';
import { homedir } from 'node:os';
import { Box, Text } from 'ink';
import { t, type CliLang } from '../i18n/index.js';
import { STATUS_ICONS } from '../render/icons.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';

/**
 * Exact 5-color cyan/azure palette from the Sema pixel-art SVG.
 * The Sema logo keeps this fixed brand gradient regardless of the active theme.
 */
const SEMA_PALETTE: Readonly<Record<string, string>> = {
  A: '#b2f6ff',
  B: '#62e0f6',
  C: '#58b8e8',
  D: '#369ff0',
  E: '#387fe0',
};

/**
 * 11x10 pixel grid of the Sema unicorn/pegasus icon (`.` = transparent).
 * Paired into 5 terminal rows via Unicode half-block characters (`▀`, `▄`, `█`).
 */
const SEMA_PIXEL_GRID: readonly string[] = [
  'A.........A',
  '.B..B....AB',
  '..BCC...BBC',
  '.C.CC..BBCC',
  'BCCCC..CCD.',
  'CC.CCCCCDD.',
  '...CCDDDDD.',
  '...D.C.E.D.',
  '...E.D.E.D.',
  '...E.D.E.D.',
];

export const SEMA_LOGO_WIDTH = SEMA_PIXEL_GRID[0].length;
export const SEMA_LOGO_HEIGHT = Math.ceil(SEMA_PIXEL_GRID.length / 2);

/**
 * Terminal width threshold below which the banner stacks vertically
 * (icon on top, metadata underneath) and restores horizontal layout when widened.
 */
export const BANNER_STACK_BREAKPOINT = 60;

export function shouldStackBanner(terminalWidth: number): boolean {
  return terminalWidth < BANNER_STACK_BREAKPOINT;
}

/**
 * Formats the project working directory for the startup banner:
 * - paths inside the user's home directory use `~/...` (or `~` for home itself)
 * - paths outside home remain absolute (e.g. `/tmp/sema-p2d-demo/work`)
 */
export function formatBannerPath(
  workingDir: string,
  homeDir: string = homedir(),
): string {
  if (!workingDir) return '';
  if (!homeDir) return workingDir;
  const normalizedHome =
    homeDir.length > 1 ? homeDir.replace(/[\\/]+$/, '') : homeDir;
  if (workingDir === normalizedHome) {
    return '~';
  }
  if (
    workingDir.startsWith(normalizedHome + '/') ||
    workingDir.startsWith(normalizedHome + '\\')
  ) {
    return '~' + workingDir.slice(normalizedHome.length);
  }
  return workingDir;
}

export interface LogoSpan {
  readonly text: string;
  readonly color?: string;
  readonly backgroundColor?: string;
}

/**
 * Converts the 11x12 Sema pixel grid into 6 rows of merged styled spans
 * using Unicode half-block characters so each cell represents 2 vertical pixels.
 */
export function buildSemaLogoRows(noColor: boolean): readonly (readonly LogoSpan[])[] {
  const rows: LogoSpan[][] = [];

  for (let r = 0; r < SEMA_PIXEL_GRID.length; r += 2) {
    const topRow = SEMA_PIXEL_GRID[r] ?? '';
    const botRow = SEMA_PIXEL_GRID[r + 1] ?? '';
    const width = Math.max(topRow.length, botRow.length);
    const spans: LogoSpan[] = [];

    for (let c = 0; c < width; c++) {
      const top = SEMA_PALETTE[topRow[c] ?? '.'];
      const bot = SEMA_PALETTE[botRow[c] ?? '.'];

      let ch = ' ';
      let color: string | undefined;
      let backgroundColor: string | undefined;

      if (top && bot) {
        if (noColor || top === bot) {
          ch = '█';
          color = noColor ? undefined : top;
        } else {
          ch = '▀';
          color = top;
          backgroundColor = bot;
        }
      } else if (top) {
        ch = '▀';
        color = noColor ? undefined : top;
      } else if (bot) {
        ch = '▄';
        color = noColor ? undefined : bot;
      }

      const prev = spans[spans.length - 1];
      if (
        prev &&
        prev.color === color &&
        prev.backgroundColor === backgroundColor
      ) {
        spans[spans.length - 1] = {
          text: prev.text + ch,
          color,
          backgroundColor,
        };
      } else {
        spans.push({ text: ch, color, backgroundColor });
      }
    }

    rows.push(spans);
  }

  return rows;
}

export const SemaLogo: React.FC<{ readonly noColor?: boolean }> = ({
  noColor = false,
}) => {
  const rows = useMemo(() => buildSemaLogoRows(noColor), [noColor]);
  return (
    <Box flexDirection="column" flexShrink={0}>
      {rows.map((spans, rowIdx) => (
        <Text key={rowIdx} wrap="truncate">
          {spans.map((span, spanIdx) => (
            <Text
              key={spanIdx}
              color={span.color}
              backgroundColor={span.backgroundColor}
            >
              {span.text}
            </Text>
          ))}
        </Text>
      ))}
    </Box>
  );
};

export interface BannerProps {
  readonly pkgVersion: string;
  readonly model: string;
  readonly workingDir: string;
  readonly terminalWidth: number;
  readonly theme: ThemePalette;
  readonly lang: CliLang;
  readonly replayMode?: boolean;
  readonly needsModelSetup?: boolean;
  readonly noModelWarning?: string;
}

export const Banner: React.FC<BannerProps> = ({
  pkgVersion,
  model,
  workingDir,
  terminalWidth,
  theme,
  lang,
  replayMode = false,
  needsModelSetup = false,
  noModelWarning,
}) => {
  const stacked = shouldStackBanner(terminalWidth);
  const displayPath = formatBannerPath(workingDir);
  const modelDisplay = model.trim() || t(lang, 'app.noModel');
  const titleColor = resolveColor(theme, 'accent');
  const mutedColor = resolveColor(theme, 'muted');
  const warningColor = resolveColor(theme, 'warning');

  const infoBlock = (
    <Box flexDirection="column" flexShrink={1}>
      <Text bold color={titleColor}>
        SemaCode CLI {pkgVersion}
        {replayMode ? ' (replay)' : ''}
      </Text>
      <Text color={needsModelSetup ? warningColor : mutedColor}>
        {modelDisplay}
      </Text>
      <Text color={mutedColor}>{displayPath}</Text>
      {needsModelSetup && (
        <Text color={warningColor}>
          {STATUS_ICONS.warning} {noModelWarning || t(lang, 'app.noModelBanner')}
        </Text>
      )}
    </Box>
  );

  if (stacked) {
    return (
      <Box
        flexDirection="column"
        paddingLeft={2}
        marginTop={1}
        marginBottom={1}
      >
        <Box marginBottom={1}>
          <SemaLogo noColor={theme.noColor} />
        </Box>
        {infoBlock}
      </Box>
    );
  }

  return (
    <Box
      flexDirection="row"
      alignItems="center"
      paddingLeft={3}
      marginTop={1}
      marginBottom={1}
    >
      <Box marginRight={4} flexShrink={0}>
        <SemaLogo noColor={theme.noColor} />
      </Box>
      {infoBlock}
    </Box>
  );
};
