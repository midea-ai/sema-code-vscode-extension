import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { UI_ICONS } from '../render/icons.js';
import {
  filterDesignSkills,
  filterDesignSystems,
  formatSwatchLine,
  sortDesignSwatches,
} from '../features/design/design.js';
import type {
  CliDesignSkillInfo,
  CliDesignSystemInfo,
  DesignManagementService,
} from '../features/design/types.js';
import { t, type CliLang } from '../i18n/index.js';
import { openFileInEditor } from '../platform/editor.js';
import { truncateEnd } from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';

const MAX_VISIBLE = 8;

type DesignTab = 'skills' | 'systems';
type PanelView = 'list' | 'detail';

export interface DesignPanelProps {
  readonly designService: DesignManagementService;
  readonly terminalWidth: number;
  readonly theme: ThemePalette;
  readonly lang: CliLang;
  readonly onRepaint?: () => void;
  readonly onClose: () => void;
}

export const DesignPanel: React.FC<DesignPanelProps> = ({
  designService,
  terminalWidth,
  theme,
  lang,
  onRepaint,
  onClose,
}) => {
  const [tab, setTab] = useState<DesignTab>('skills');
  const [view, setView] = useState<PanelView>('list');
  const [loading, setLoading] = useState(true);
  const [skills, setSkills] = useState<readonly CliDesignSkillInfo[]>([]);
  const [systems, setSystems] = useState<readonly CliDesignSystemInfo[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [searchMode, setSearchMode] = useState(false);
  const [query, setQuery] = useState('');
  const [message, setMessage] = useState<{
    readonly text: string;
    readonly error?: boolean;
  } | null>(null);

  const loadAll = useCallback(
    async (refresh = false) => {
      setLoading(true);
      try {
        const [sk, sys] = await Promise.all([
          designService.getDesignSkillsInfo(refresh),
          designService.getDesignSystemsInfo(refresh),
        ]);
        setSkills(sk);
        setSystems(sys);
      } catch (err) {
        setMessage({
          text: err instanceof Error ? err.message : String(err),
          error: true,
        });
      } finally {
        setLoading(false);
      }
    },
    [designService],
  );

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  const filteredSkills = useMemo(
    () => filterDesignSkills(skills, query),
    [skills, query],
  );
  const filteredSystems = useMemo(
    () => filterDesignSystems(systems, query),
    [systems, query],
  );

  const activeList = tab === 'skills' ? filteredSkills : filteredSystems;

  useEffect(() => {
    if (selectedIndex >= activeList.length) {
      setSelectedIndex(Math.max(0, activeList.length - 1));
    }
  }, [activeList.length, selectedIndex]);

  const selectedSkill =
    tab === 'skills' ? (filteredSkills[selectedIndex] ?? null) : null;
  const selectedSystem =
    tab === 'systems' ? (filteredSystems[selectedIndex] ?? null) : null;

  const handleOpenEditor = useCallback(
    (filePath: string) => {
      if (!filePath) {
        setMessage({ text: t(lang, 'res.noFilePath'), error: true });
        return;
      }
      const res = openFileInEditor(filePath, {
        onAfterClose: () => onRepaint?.(),
      });
      if (res.ok) {
        setMessage({
          text: t(lang, 'res.editorOpened', { editor: res.editor }),
        });
        void loadAll(true);
      } else {
        setMessage({
          text: t(lang, 'res.editorFailed', {
            editor: res.editor,
            error: res.error ?? 'unknown',
          }),
          error: true,
        });
      }
    },
    [lang, loadAll, onRepaint],
  );

  useInput((input, key) => {
    if (searchMode) {
      if (key.escape || key.return) {
        setSearchMode(false);
        return;
      }
      if (key.backspace || key.delete) {
        setQuery((q) => q.slice(0, -1));
        setSelectedIndex(0);
        return;
      }
      if (!key.ctrl && !key.meta && input && input.length === 1) {
        setQuery((q) => q + input);
        setSelectedIndex(0);
      }
      return;
    }

    if (view === 'detail') {
      if (key.escape) {
        setView('list');
        return;
      }
      if (input === 'e' || input === 'E') {
        const path =
          tab === 'skills'
            ? (selectedSkill?.filePath ?? '')
            : (selectedSystem?.filePath ?? '');
        handleOpenEditor(path);
      }
      return;
    }

    if (key.escape) {
      if (query) {
        setQuery('');
        setSelectedIndex(0);
        return;
      }
      onClose();
      return;
    }
    if (key.tab || key.leftArrow || key.rightArrow) {
      setTab((prev) => (prev === 'skills' ? 'systems' : 'skills'));
      setSelectedIndex(0);
      setMessage(null);
      return;
    }
    if (key.upArrow) {
      setSelectedIndex((i) => Math.max(0, i - 1));
      return;
    }
    if (key.downArrow) {
      setSelectedIndex((i) =>
        Math.min(Math.max(0, activeList.length - 1), i + 1),
      );
      return;
    }
    if (input === '/') {
      setSearchMode(true);
      return;
    }
    if (input === 'r' || input === 'R') {
      setMessage({ text: t(lang, 'res.refreshed') });
      void loadAll(true);
      return;
    }
    if (input === 'e' || input === 'E') {
      const path =
        tab === 'skills'
          ? (selectedSkill?.filePath ?? '')
          : (selectedSystem?.filePath ?? '');
      if (path) handleOpenEditor(path);
      return;
    }
    if (key.return && activeList.length > 0) {
      setView('detail');
    }
  });

  const innerWidth = Math.max(40, terminalWidth - 6);
  const windowStart = Math.max(
    0,
    Math.min(
      selectedIndex - Math.floor(MAX_VISIBLE / 2),
      Math.max(0, activeList.length - MAX_VISIBLE),
    ),
  );

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={resolveColor(theme, 'accent')}
      paddingX={1}
      marginBottom={1}
    >
      <Box justifyContent="space-between">
        <Text bold color={resolveColor(theme, 'accent')}>
          {t(lang, 'design.title')}
        </Text>
        <Text>
          <Text
            bold={tab === 'skills'}
            color={
              tab === 'skills'
                ? resolveColor(theme, 'accent')
                : resolveColor(theme, 'muted')
            }
          >
            {tab === 'skills'
              ? `[${t(lang, 'design.tab.skills')} (${skills.length})]`
              : `${t(lang, 'design.tab.skills')} (${skills.length})`}
          </Text>
          <Text color={resolveColor(theme, 'muted')}> · </Text>
          <Text
            bold={tab === 'systems'}
            color={
              tab === 'systems'
                ? resolveColor(theme, 'accent')
                : resolveColor(theme, 'muted')
            }
          >
            {tab === 'systems'
              ? `[${t(lang, 'design.tab.systems')} (${systems.length})]`
              : `${t(lang, 'design.tab.systems')} (${systems.length})`}
          </Text>
        </Text>
      </Box>

      {(searchMode || query) && (
        <Box marginTop={0}>
          <Text color={resolveColor(theme, 'accent')}>
            {t(lang, 'design.searchLabel')}: {query}
            {searchMode ? '▌' : ''}
          </Text>
        </Box>
      )}

      {loading && (
        <Box marginTop={1}>
          <Text color={resolveColor(theme, 'muted')}>
            {t(lang, 'common.loading')}
          </Text>
        </Box>
      )}

      {!loading && view === 'list' && tab === 'skills' && (
        <Box flexDirection="column" marginTop={1}>
          {filteredSkills.length === 0 ? (
            <Text color={resolveColor(theme, 'muted')}>
              {query
                ? t(lang, 'design.emptySearch')
                : t(lang, 'design.emptySkills')}
            </Text>
          ) : (
            filteredSkills
              .slice(windowStart, windowStart + MAX_VISIBLE)
              .map((item, idx) => {
                const absIdx = windowStart + idx;
                const isSelected = absIdx === selectedIndex;
                const label =
                  item.name && item.name !== item.folderName
                    ? `${item.folderName} (${item.name})`
                    : item.folderName;
                const desc = item.description || t(lang, 'res.noDesc');
                return (
                  <Text key={item.folderName} wrap="truncate-end">
                    <Text
                      color={
                        isSelected
                          ? resolveColor(theme, 'accent')
                          : resolveColor(theme, 'muted')
                      }
                      bold={isSelected}
                    >
                      {isSelected ? `${UI_ICONS.pointer} ` : '  '}
                      {label}
                    </Text>
                    <Text color={resolveColor(theme, 'muted')}>
                      {' — '}
                      {truncateEnd(desc, Math.max(16, innerWidth - label.length - 8))}
                    </Text>
                  </Text>
                );
              })
          )}
        </Box>
      )}

      {!loading && view === 'list' && tab === 'systems' && (
        <Box flexDirection="column" marginTop={1}>
          {filteredSystems.length === 0 ? (
            <Text color={resolveColor(theme, 'muted')}>
              {query
                ? t(lang, 'design.emptySearch')
                : t(lang, 'design.emptySystems')}
            </Text>
          ) : (
            filteredSystems
              .slice(windowStart, windowStart + MAX_VISIBLE)
              .map((item, idx) => {
                const absIdx = windowStart + idx;
                const isSelected = absIdx === selectedIndex;
                const label =
                  item.name && item.name !== item.folderName
                    ? `${item.folderName} (${item.name})`
                    : item.folderName;
                const swatchLine = formatSwatchLine(
                  item.swatches.length > 0 ? item.swatches : item.colors,
                  3,
                );
                const tail = swatchLine || item.description || t(lang, 'res.noDesc');
                return (
                  <Text key={item.folderName} wrap="truncate-end">
                    <Text
                      color={
                        isSelected
                          ? resolveColor(theme, 'accent')
                          : resolveColor(theme, 'muted')
                      }
                      bold={isSelected}
                    >
                      {isSelected ? `${UI_ICONS.pointer} ` : '  '}
                      {label}
                    </Text>
                    <Text color={resolveColor(theme, 'muted')}>
                      {' · '}
                      {truncateEnd(tail, Math.max(16, innerWidth - label.length - 8))}
                    </Text>
                  </Text>
                );
              })
          )}
        </Box>
      )}

      {!loading && view === 'detail' && tab === 'skills' && selectedSkill && (
        <Box flexDirection="column" marginTop={1}>
          <Text bold color={resolveColor(theme, 'secondary')}>
            {selectedSkill.folderName}
            {selectedSkill.name && selectedSkill.name !== selectedSkill.folderName
              ? ` (${selectedSkill.name})`
              : ''}
          </Text>
          <Text color={resolveColor(theme, 'muted')} wrap="wrap">
            {selectedSkill.description || t(lang, 'res.noDesc')}
          </Text>
          {selectedSkill.filePath && (
            <Text color={resolveColor(theme, 'accent')} wrap="truncate-end">
              {t(lang, 'design.detail.path')}: {selectedSkill.filePath}
            </Text>
          )}
        </Box>
      )}

      {!loading && view === 'detail' && tab === 'systems' && selectedSystem && (
        <Box flexDirection="column" marginTop={1}>
          <Text bold color={resolveColor(theme, 'secondary')}>
            {selectedSystem.folderName}
            {selectedSystem.name &&
            selectedSystem.name !== selectedSystem.folderName
              ? ` (${selectedSystem.name})`
              : ''}
          </Text>
          <Text color={resolveColor(theme, 'muted')} wrap="wrap">
            {selectedSystem.description || t(lang, 'res.noDesc')}
          </Text>
          {selectedSystem.filePath && (
            <Text color={resolveColor(theme, 'accent')} wrap="truncate-end">
              {t(lang, 'design.detail.path')}: {selectedSystem.filePath}
            </Text>
          )}
          {selectedSystem.colors.length > 0 && (
            <Box flexDirection="column" marginTop={1}>
              <Text bold color={resolveColor(theme, 'accent')}>
                {t(lang, 'design.detail.colors', {
                  count: selectedSystem.colors.length,
                })}
              </Text>
              {sortDesignSwatches(selectedSystem.colors)
                .slice(0, 10)
                .map((c) => (
                  <Text key={`${c.key}-${c.value}`} color={resolveColor(theme, 'secondary')}>
                    {'  '}
                    {c.key}: {c.value}
                  </Text>
                ))}
            </Box>
          )}
        </Box>
      )}

      {message && (
        <Box marginTop={1}>
          <Text
            color={resolveColor(theme, message.error ? 'error' : 'success')}
          >
            {message.text}
          </Text>
        </Box>
      )}

      <Box marginTop={1}>
        <Text color={resolveColor(theme, 'muted')} dimColor>
          {view === 'detail'
            ? t(lang, 'design.hint.detail')
            : t(lang, 'design.hint.list')}
        </Text>
      </Box>
    </Box>
  );
};
