import React, { useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { UI_ICONS } from '../render/icons.js';
import {
  buildLanguageChangePatch,
  VALID_AGENT_MODES,
  VALID_PERMISSION_LEVELS,
  type CliConfig,
} from '../config/cliConfig.js';
import { t, type CliLang, type I18nKey } from '../i18n/index.js';
import {
  resolveColor,
  THEME_IDS,
  type ThemeId,
  type ThemePalette,
} from '../render/theme.js';

interface ConfigEntry {
  readonly section: 'cli' | 'core' | 'permissions';
  readonly key: keyof CliConfig;
  readonly labelKey: I18nKey;
  readonly kind: 'boolean' | 'enum';
  /** For `disable*` core keys: show positive toggle in UI and invert when persisting. */
  readonly invert?: boolean;
  readonly options?: readonly string[];
}

const CONFIG_ENTRIES: readonly ConfigEntry[] = [
  // CLI local preferences
  {
    section: 'cli',
    key: 'theme',
    labelKey: 'config.item.theme',
    kind: 'enum',
    options: THEME_IDS,
  },
  {
    section: 'cli',
    key: 'lang',
    labelKey: 'config.item.lang',
    kind: 'enum',
    options: ['zh', 'en'],
  },
  {
    section: 'cli',
    key: 'defaultPermissionLevel',
    labelKey: 'config.item.defaultPermissionLevel',
    kind: 'enum',
    options: VALID_PERMISSION_LEVELS,
  },
  {
    section: 'cli',
    key: 'defaultAgentMode',
    labelKey: 'config.item.defaultAgentMode',
    kind: 'enum',
    options: VALID_AGENT_MODES,
  },
  {
    section: 'cli',
    key: 'showThinkingText',
    labelKey: 'config.item.showThinkingText',
    kind: 'boolean',
  },
  {
    section: 'cli',
    key: 'notifyOnComplete',
    labelKey: 'config.item.notifyOnComplete',
    kind: 'boolean',
  },
  // Core settings
  {
    section: 'core',
    key: 'stream',
    labelKey: 'config.item.stream',
    kind: 'boolean',
  },
  {
    section: 'core',
    key: 'thinking',
    labelKey: 'config.item.thinking',
    kind: 'boolean',
  },
  {
    section: 'core',
    key: 'enableInputPrediction',
    labelKey: 'config.item.enableInputPrediction',
    kind: 'boolean',
  },
  {
    section: 'core',
    key: 'enableToolSearch',
    labelKey: 'config.item.enableToolSearch',
    kind: 'boolean',
  },
  {
    section: 'core',
    key: 'disableBackgroundTasks',
    labelKey: 'config.item.disableBackgroundTasks',
    kind: 'boolean',
    invert: true,
  },
  {
    section: 'core',
    key: 'disableLLMLog',
    labelKey: 'config.item.disableLLMLog',
    kind: 'boolean',
    invert: true,
  },
  {
    section: 'core',
    key: 'disableEventLog',
    labelKey: 'config.item.disableEventLog',
    kind: 'boolean',
    invert: true,
  },
  // Granular permission skips
  {
    section: 'permissions',
    key: 'skipFileEditPermission',
    labelKey: 'config.item.skipFileEditPermission',
    kind: 'boolean',
  },
  {
    section: 'permissions',
    key: 'skipShellExecPermission',
    labelKey: 'config.item.skipShellExecPermission',
    kind: 'boolean',
  },
  {
    section: 'permissions',
    key: 'skipSkillPermission',
    labelKey: 'config.item.skipSkillPermission',
    kind: 'boolean',
  },
  {
    section: 'permissions',
    key: 'skipMCPToolPermission',
    labelKey: 'config.item.skipMCPToolPermission',
    kind: 'boolean',
  },
  {
    section: 'permissions',
    key: 'skipFetchUrlPermission',
    labelKey: 'config.item.skipFetchUrlPermission',
    kind: 'boolean',
  },
  {
    section: 'permissions',
    key: 'skipExternalFileReadPermission',
    labelKey: 'config.item.skipExternalFileReadPermission',
    kind: 'boolean',
  },
];

const MAX_VISIBLE_ROWS = 10;

export interface ConfigPanelProps {
  readonly config: CliConfig;
  readonly theme: ThemePalette;
  readonly lang: CliLang;
  readonly onUpdateConfig: (patch: Partial<CliConfig>) => void;
  readonly onClose: () => void;
}

function getBooleanDisplayValue(entry: ConfigEntry, config: CliConfig): boolean {
  const raw = Boolean(config[entry.key]);
  return entry.invert ? !raw : raw;
}

function formatConfigValue(
  entry: ConfigEntry,
  config: CliConfig,
  lang: CliLang,
): string {
  const val = config[entry.key];
  if (entry.kind === 'boolean') {
    return getBooleanDisplayValue(entry, config)
      ? t(lang, 'common.on')
      : t(lang, 'common.off');
  }
  if (entry.key === 'theme') {
    const themeId = val as ThemeId;
    return t(lang, `theme.${themeId}`);
  }
  if (entry.key === 'lang') {
    return val === 'en' ? 'English (en)' : '中文 (zh)';
  }
  return String(val);
}

export const ConfigPanel: React.FC<ConfigPanelProps> = ({
  config,
  theme,
  lang,
  onUpdateConfig,
  onClose,
}) => {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [lastFeedback, setLastFeedback] = useState<string | null>(null);

  const selectedEntry = CONFIG_ENTRIES[selectedIndex] ?? CONFIG_ENTRIES[0];

  useInput((input, key) => {
    if (key.escape || (key.ctrl && input === 'c')) {
      onClose();
      return;
    }
    if (key.upArrow || input === 'k') {
      setSelectedIndex((prev) =>
        prev > 0 ? prev - 1 : CONFIG_ENTRIES.length - 1,
      );
      return;
    }
    if (key.downArrow || input === 'j') {
      setSelectedIndex((prev) => (prev + 1) % CONFIG_ENTRIES.length);
      return;
    }
    if (
      key.return ||
      input === ' ' ||
      key.leftArrow ||
      key.rightArrow
    ) {
      const entry = selectedEntry;
      let patch: Partial<CliConfig>;
      let nextValLabel: string;

      if (entry.kind === 'boolean') {
        const nextDisplayVal = !getBooleanDisplayValue(entry, config);
        const nextStoredVal = entry.invert ? !nextDisplayVal : nextDisplayVal;
        patch = { [entry.key]: nextStoredVal } as Partial<CliConfig>;
        nextValLabel = nextDisplayVal
          ? t(lang, 'common.on')
          : t(lang, 'common.off');
      } else {
        const options = entry.options ?? [];
        const currentStr = String(config[entry.key]);
        const idx = options.indexOf(currentStr);
        const step = key.leftArrow ? -1 : 1;
        const nextStr =
          options[(idx + step + options.length) % options.length] ?? currentStr;

        if (entry.key === 'lang') {
          const nextLang = nextStr as CliLang;
          patch = buildLanguageChangePatch(config, nextLang);
          nextValLabel = nextLang === 'en' ? 'English (en)' : '中文 (zh)';
        } else {
          patch = { [entry.key]: nextStr } as Partial<CliConfig>;
          nextValLabel =
            entry.key === 'theme'
              ? t(lang, `theme.${nextStr as ThemeId}`)
              : nextStr;
        }
      }

      onUpdateConfig(patch);
      const feedbackLang: CliLang =
        entry.key === 'lang' ? (patch.lang ?? lang) : lang;
      setLastFeedback(
        t(feedbackLang, 'config.savedHint', {
          label: t(feedbackLang, entry.labelKey),
          value: nextValLabel,
        }),
      );
    }
  });

  const accent = resolveColor(theme, 'accent');
  const muted = resolveColor(theme, 'muted');
  const secondary = resolveColor(theme, 'secondary');
  const success = resolveColor(theme, 'success');
  const warning = resolveColor(theme, 'warning');
  const info = resolveColor(theme, 'accent');

  const windowStart = Math.max(
    0,
    Math.min(
      selectedIndex - Math.floor(MAX_VISIBLE_ROWS / 2),
      Math.max(0, CONFIG_ENTRIES.length - MAX_VISIBLE_ROWS),
    ),
  );
  const visibleEntries = useMemo(
    () => CONFIG_ENTRIES.slice(windowStart, windowStart + MAX_VISIBLE_ROWS),
    [windowStart],
  );

  let lastRenderedSection: ConfigEntry['section'] | null = null;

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
          {t(lang, 'config.title')}
        </Text>
        <Text color={muted}>
          {selectedIndex + 1}/{CONFIG_ENTRIES.length}
        </Text>
      </Box>

      {theme.noColor ? (
        <Text color={warning}>{t(lang, 'config.noColorNotice')}</Text>
      ) : null}

      {lastFeedback ? (
        <Text color={success} wrap="truncate-end">
          {lastFeedback}
        </Text>
      ) : null}

      <Box flexDirection="column" marginTop={1}>
        {visibleEntries.map((entry, idx) => {
          const realIdx = windowStart + idx;
          const selected = realIdx === selectedIndex;
          const showSectionHeader = entry.section !== lastRenderedSection;
          lastRenderedSection = entry.section;
          const valText = formatConfigValue(entry, config, lang);
          const boolOn =
            entry.kind === 'boolean' && getBooleanDisplayValue(entry, config);

          return (
            <Box key={entry.key} flexDirection="column">
              {showSectionHeader ? (
                <Text color={info} bold>
                  {t(lang, `config.section.${entry.section}`)}
                </Text>
              ) : null}
              <Box justifyContent="space-between">
                <Text color={selected ? accent : secondary} bold={selected}>
                  {selected ? `${UI_ICONS.pointer} ` : '  '}
                  {t(lang, entry.labelKey)}
                </Text>
                <Text
                  color={
                    selected
                      ? accent
                      : entry.kind === 'boolean'
                        ? boolOn
                          ? success
                          : muted
                        : info
                  }
                  bold={selected}
                >
                  {valText}
                </Text>
              </Box>
            </Box>
          );
        })}
      </Box>

      <Box marginTop={1}>
        <Text color={muted} dimColor wrap="truncate-end">
          {t(lang, 'config.footer')}
        </Text>
      </Box>
    </Box>
  );
};
