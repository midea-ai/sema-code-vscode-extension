import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { t, type CliLang } from '../i18n/index.js';
import {
  createThemePalette,
  resolveColor,
  THEME_DEFINITIONS,
  THEME_IDS,
  type ThemeId,
  type ThemePalette,
} from '../render/theme.js';

export interface ThemePanelProps {
  readonly currentThemeId: ThemeId;
  readonly theme: ThemePalette;
  readonly lang: CliLang;
  readonly onSelectTheme: (themeId: ThemeId) => void;
  readonly onClose: () => void;
}

export const ThemePanel: React.FC<ThemePanelProps> = ({
  currentThemeId,
  theme,
  lang,
  onSelectTheme,
  onClose,
}) => {
  const initialIdx = Math.max(0, THEME_IDS.indexOf(currentThemeId));
  const [selectedIndex, setSelectedIndex] = useState(initialIdx);

  const focusedId: ThemeId = THEME_IDS[selectedIndex] ?? 'default';
  const preview = createThemePalette(
    focusedId,
    theme.noColor ? { NO_COLOR: '1' } : {},
  );

  useInput((input, key) => {
    if (key.escape || (key.ctrl && input === 'c')) {
      onClose();
      return;
    }
    if (key.upArrow || input === 'k') {
      setSelectedIndex((prev) =>
        prev > 0 ? prev - 1 : THEME_IDS.length - 1,
      );
      return;
    }
    if (key.downArrow || input === 'j') {
      setSelectedIndex((prev) => (prev + 1) % THEME_IDS.length);
      return;
    }
    if (key.return || input === ' ') {
      onSelectTheme(focusedId);
      onClose();
    }
  });

  const c = (token: Parameters<typeof resolveColor>[1]) =>
    resolveColor(preview, token);

  const accent = c('accent');
  const muted = c('muted');
  const secondary = c('secondary');
  const warning = c('warning');
  const diffAddBg = c('diffAddBg');
  const diffRemoveBg = c('diffRemoveBg');
  const focusedAccentHex = THEME_DEFINITIONS[focusedId].colors.accent ?? '';

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={accent}
      paddingX={1}
      marginY={1}
    >
      <Box justifyContent="space-between">
        <Text color={accent} bold>
          {t(lang, 'theme.panel.title')}
        </Text>
        <Text color={muted}>
          {selectedIndex + 1}/{THEME_IDS.length}
        </Text>
      </Box>

      {theme.noColor ? (
        <Text color={warning}>{t(lang, 'config.noColorNotice')}</Text>
      ) : null}

      {/* Theme list */}
      <Box flexDirection="column" marginTop={1}>
        {THEME_IDS.map((id, idx) => {
          const selected = idx === selectedIndex;
          const isCurrent = id === currentThemeId;

          return (
            <Box key={id}>
              <Text
                color={selected ? accent : secondary}
                bold={selected}
                wrap="truncate-end"
              >
                {selected ? '❯ ' : '  '}
                {t(lang, `theme.${id}`)}
                {isCurrent ? ` ${t(lang, 'theme.panel.currentTag')}` : ''}
              </Text>
            </Box>
          );
        })}
      </Box>

      {/* Clean, realistic preview: diff with line numbers + one color per semantic row */}
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor={muted}
        paddingX={1}
        marginTop={1}
      >
        {/* Code diff with line numbers & surrounding context lines */}
        <Text wrap="truncate-end">
          <Text color={muted}>{' 3  '}</Text>
          <Text color={c('keyword')}>{'import '}</Text>
          <Text color={c('string')}>{'"./theme.js"'}</Text>
        </Text>
        <Text wrap="truncate-end">
          <Text color={muted}>{' 4  '}</Text>
          <Text color={c('diffHunk')}>{'@@ -5,3 +5,4 @@'}</Text>
        </Text>
        <Text wrap="truncate-end">
          <Text color={muted}>{' 5 '}</Text>
          <Text backgroundColor={diffRemoveBg}>
            <Text color={c('diffRemove')}>{' - '}</Text>
            <Text color={c('keyword')}>{'const '}</Text>
            <Text>{'accent = '}</Text>
            <Text color={c('string')}>{"'cyan'"}</Text>
            <Text>{';   '}</Text>
          </Text>
        </Text>
        <Text wrap="truncate-end">
          <Text color={muted}>{' 5 '}</Text>
          <Text backgroundColor={diffAddBg}>
            <Text color={c('diffAdd')}>{' + '}</Text>
            <Text color={c('keyword')}>{'const '}</Text>
            <Text>{'accent = '}</Text>
            <Text color={c('string')}>{`'${focusedAccentHex}'`}</Text>
            <Text>{';'}</Text>
          </Text>
        </Text>
        <Text wrap="truncate-end">
          <Text color={muted}>{' 6 '}</Text>
          <Text backgroundColor={diffAddBg}>
            <Text color={c('diffAdd')}>{' + '}</Text>
            <Text color={c('keyword')}>{'const '}</Text>
            <Text>{'steps = '}</Text>
            <Text color={c('number')}>{'5'}</Text>
            <Text>{';          '}</Text>
          </Text>
        </Text>
        <Text wrap="truncate-end">
          <Text color={muted}>{' 7  '}</Text>
          <Text color={secondary}>{'export { accent, steps };'}</Text>
        </Text>

        {/* Semantic UI rows: one accent/semantic color per line surrounded by normal text */}
        <Box flexDirection="column" marginTop={1}>
          <Text wrap="truncate-end">
            <Text color={accent} bold>
              {'❯ '}
            </Text>
            <Text bold>{t(lang, 'theme.preview.userInput')}</Text>
          </Text>

          <Text color={muted} dimColor wrap="truncate-end">
            {t(lang, 'theme.preview.thinkingTitle')}
          </Text>
          <Text color={secondary} wrap="truncate-end">
            {`  ${t(lang, 'theme.preview.thinkingBody')}`}
          </Text>

          <Text wrap="truncate-end">
            <Text color={c('success')}>{'● tool: '}</Text>
            <Text>{'Edit src/render/theme.ts'}</Text>
          </Text>

          <Text wrap="truncate-end">
            <Text color={c('info')}>{'◎ task: '}</Text>
            <Text>{t(lang, 'theme.preview.taskBody')}</Text>
          </Text>

          <Text wrap="truncate-end">
            <Text color={c('error')}>{'✗ error: '}</Text>
            <Text>{t(lang, 'theme.preview.error')}</Text>
          </Text>

          <Text wrap="truncate-end">
            <Text color={warning}>{'⚠ warning: '}</Text>
            <Text>{t(lang, 'theme.preview.warning')}</Text>
          </Text>

          <Text wrap="truncate-end">
            <Text>{'→ link: '}</Text>
            <Text color={accent} underline>
              {'https://sema.dev/docs/theme'}
            </Text>
          </Text>

          <Text wrap="truncate-end">
            <Text>{t(lang, 'theme.preview.codePrefix')}</Text>
            <Text color={c('code')}>{'`npm test`'}</Text>
            <Text>{t(lang, 'theme.preview.codeSuffix')}</Text>
          </Text>

          <Text color={muted} wrap="truncate-end">
            {`· dim: ${t(lang, 'theme.preview.dimBody')}`}
          </Text>
        </Box>
      </Box>

      <Box marginTop={1}>
        <Text color={muted} wrap="truncate-end">
          {t(lang, 'theme.panel.footer')}
        </Text>
      </Box>
    </Box>
  );
};
