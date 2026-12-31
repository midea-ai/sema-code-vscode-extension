import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { STATUS_ICONS, UI_ICONS } from '../render/icons.js';
import {
  getSkillActions,
  normalizeSkillGroupScope,
  sortSkills,
} from '../features/skills/skills.js';
import type {
  CliSkillInfo,
  SkillsManagementService,
} from '../features/skills/types.js';
import { t, type CliLang, type I18nKey } from '../i18n/index.js';
import { openFileInEditor } from '../platform/editor.js';
import { truncateEnd } from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';

const MAX_VISIBLE = 8;
const MAX_PREVIEW_LINES = 12;

type SkillsView = 'list' | 'detail' | 'confirm_delete';

export interface SkillsPanelProps {
  readonly skillsService: SkillsManagementService;
  readonly terminalWidth: number;
  readonly theme: ThemePalette;
  readonly lang: CliLang;
  readonly onSlashSuggestionsChanged?: () => void;
  readonly onRepaint?: () => void;
  readonly onClose: () => void;
}

export const SkillsPanel: React.FC<SkillsPanelProps> = ({
  skillsService,
  terminalWidth,
  theme,
  lang,
  onSlashSuggestionsChanged,
  onRepaint,
  onClose,
}) => {
  const [view, setView] = useState<SkillsView>('list');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [skills, setSkills] = useState<readonly CliSkillInfo[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [message, setMessage] = useState<{
    readonly text: string;
    readonly error?: boolean;
  } | null>(null);

  const sortedSkills = useMemo(() => sortSkills(skills), [skills]);
  const selected = sortedSkills[selectedIndex] ?? null;

  const loadSkills = useCallback(
    async (refresh = false) => {
      setLoading(true);
      try {
        const list = await skillsService.getSkillsInfo(refresh);
        setSkills(list);
      } catch (err) {
        setMessage({
          text: err instanceof Error ? err.message : String(err),
          error: true,
        });
      } finally {
        setLoading(false);
      }
    },
    [skillsService],
  );

  useEffect(() => {
    void loadSkills(false);
  }, [loadSkills]);

  useEffect(() => {
    if (selectedIndex >= sortedSkills.length) {
      setSelectedIndex(Math.max(0, sortedSkills.length - 1));
    }
  }, [selectedIndex, sortedSkills.length]);

  const handleToggle = useCallback(
    async (skill: CliSkillInfo) => {
      const actions = getSkillActions(skill.locate, skill.filePath);
      if (!actions.canToggle) {
        setMessage({ text: t(lang, 'skills.msg.readonly'), error: true });
        return;
      }
      setBusy(true);
      try {
        const nextList = skill.status
          ? await skillsService.disableSkill(skill.name)
          : await skillsService.enableSkill(skill.name);
        setSkills(nextList);
        onSlashSuggestionsChanged?.();
        setMessage({
          text: t(lang, 'skills.msg.toggled', {
            name: skill.name,
            action: t(lang, skill.status ? 'res.disabled' : 'res.enabled'),
          }),
        });
      } catch (err) {
        setMessage({
          text: err instanceof Error ? err.message : String(err),
          error: true,
        });
      } finally {
        setBusy(false);
      }
    },
    [lang, onSlashSuggestionsChanged, skillsService],
  );

  const handleRemove = useCallback(
    async (skill: CliSkillInfo) => {
      setBusy(true);
      try {
        const nextList = await skillsService.removeSkill(skill.name);
        setSkills(nextList);
        onSlashSuggestionsChanged?.();
        setView('list');
        setMessage({ text: t(lang, 'skills.msg.removed', { name: skill.name }) });
      } catch (err) {
        setView('list');
        setMessage({
          text: err instanceof Error ? err.message : String(err),
          error: true,
        });
      } finally {
        setBusy(false);
      }
    },
    [lang, onSlashSuggestionsChanged, skillsService],
  );

  const handleOpenEditor = useCallback(
    (skill: CliSkillInfo) => {
      if (!skill.filePath) {
        setMessage({ text: t(lang, 'res.noFilePath'), error: true });
        return;
      }
      const res = openFileInEditor(skill.filePath, {
        onAfterClose: () => onRepaint?.(),
      });
      if (res.ok) {
        setMessage({ text: t(lang, 'res.editorOpened', { editor: res.editor }) });
        void loadSkills(true);
        onSlashSuggestionsChanged?.();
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
    [lang, loadSkills, onRepaint, onSlashSuggestionsChanged],
  );

  useInput((input, key) => {
    if (busy) return;

    if (view === 'confirm_delete') {
      if (key.escape || input === 'n' || input === 'N') {
        setView('list');
        return;
      }
      if (input === 'y' || input === 'Y' || key.return) {
        if (selected) void handleRemove(selected);
      }
      return;
    }

    if (view === 'detail') {
      if (key.escape) {
        setView('list');
        return;
      }
      if (!selected) return;
      if (input === ' ') {
        void handleToggle(selected);
        return;
      }
      if (input === 'e' || input === 'E') {
        handleOpenEditor(selected);
      }
      return;
    }

    // List view
    if (key.escape) {
      onClose();
      return;
    }
    if (key.upArrow) {
      setSelectedIndex((i) => Math.max(0, i - 1));
      return;
    }
    if (key.downArrow) {
      setSelectedIndex((i) => Math.min(Math.max(0, sortedSkills.length - 1), i + 1));
      return;
    }
    if (input === 'r' || input === 'R') {
      setMessage({ text: t(lang, 'res.refreshed') });
      void loadSkills(true);
      return;
    }
    if (!selected) return;
    if (key.return) {
      setView('detail');
      return;
    }
    if (input === ' ') {
      void handleToggle(selected);
      return;
    }
    if (input === 'e' || input === 'E') {
      handleOpenEditor(selected);
      return;
    }
    if (input === 'd' || input === 'D') {
      const group = normalizeSkillGroupScope(selected.locate);
      if (group === 'builtin') {
        setMessage({ text: t(lang, 'skills.msg.readonly'), error: true });
        return;
      }
      if (group === 'plugin') {
        setMessage({ text: t(lang, 'skills.msg.pluginCannotDelete'), error: true });
        return;
      }
      setView('confirm_delete');
    }
  });

  const innerWidth = Math.max(40, terminalWidth - 6);
  const windowStart = Math.max(
    0,
    Math.min(
      selectedIndex - Math.floor(MAX_VISIBLE / 2),
      Math.max(0, sortedSkills.length - MAX_VISIBLE),
    ),
  );
  const visible = sortedSkills.slice(windowStart, windowStart + MAX_VISIBLE);

  const previewLines = useMemo(() => {
    if (!selected?.prompt) return [];
    return selected.prompt.split(/\r?\n/);
  }, [selected?.prompt]);

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={resolveColor(theme, 'accent')}
      paddingX={1}
      marginBottom={1}
    >
      <Text bold color={resolveColor(theme, 'accent')}>
        {view === 'detail' && selected
          ? t(lang, 'skills.detail.title', { name: selected.name })
          : `${t(lang, 'skills.title')} (${sortedSkills.length})`}
      </Text>

      {loading && (
        <Box marginTop={1}>
          <Text color={resolveColor(theme, 'muted')}>
            {t(lang, 'common.loading')}
          </Text>
        </Box>
      )}

      {!loading && view === 'list' && (
        <Box flexDirection="column" marginTop={1}>
          {sortedSkills.length === 0 ? (
            <Text color={resolveColor(theme, 'muted')}>
              {t(lang, 'skills.empty')}
            </Text>
          ) : (
            visible.map((skill, idx) => {
              const absIdx = windowStart + idx;
              const isSelected = absIdx === selectedIndex;
              const group = normalizeSkillGroupScope(skill.locate);
              const scopeLabel = t(lang, `res.scope.${group}` as I18nKey);
              const stateLabel = t(
                lang,
                skill.status ? 'res.enabled' : 'res.disabled',
              );
              const desc = skill.description || t(lang, 'res.noDesc');
              return (
                <Text key={`${group}:${skill.name}`} wrap="truncate-end">
                  <Text
                    color={
                      isSelected
                        ? resolveColor(theme, 'accent')
                        : resolveColor(theme, 'muted')
                    }
                    bold={isSelected}
                  >
                    {isSelected ? `${UI_ICONS.pointer} ` : '  '}
                  </Text>
                  <Text
                    color={
                      skill.status
                        ? resolveColor(theme, 'success')
                        : resolveColor(theme, 'muted')
                    }
                  >
                    {skill.status ? `${STATUS_ICONS.active} ` : `${STATUS_ICONS.inactive} `}
                  </Text>
                  <Text bold={isSelected} dimColor={!skill.status}>
                    {skill.name}
                  </Text>
                  <Text color={resolveColor(theme, 'muted')}>
                    {' '}
                    [{scopeLabel}] ({stateLabel}) —{' '}
                    {truncateEnd(desc, Math.max(16, innerWidth - skill.name.length - 26))}
                  </Text>
                </Text>
              );
            })
          )}
        </Box>
      )}

      {!loading && view === 'detail' && selected && (
        <Box flexDirection="column" marginTop={1}>
          <Text>
            {t(lang, 'skills.detail.scope', {
              scope: t(
                lang,
                `res.scope.${normalizeSkillGroupScope(selected.locate)}` as I18nKey,
              ),
            })}{' '}
            · {t(lang, selected.status ? 'res.enabled' : 'res.disabled')}
          </Text>
          {selected.filePath && (
            <Text color={resolveColor(theme, 'muted')} wrap="truncate-end">
              {truncateEnd(
                t(lang, 'skills.detail.file', { path: selected.filePath }),
                innerWidth,
              )}
            </Text>
          )}
          <Box marginTop={1}>
            <Text>{selected.description || t(lang, 'res.noDesc')}</Text>
          </Box>
          <Box flexDirection="column" marginTop={1}>
            {selected.private || previewLines.length === 0 ? (
              <Text color={resolveColor(theme, 'muted')}>
                {t(lang, 'skills.detail.private')}
              </Text>
            ) : (
              <>
                {previewLines.slice(0, MAX_PREVIEW_LINES).map((line, i) => (
                  <Text
                    key={i}
                    color={resolveColor(theme, 'muted')}
                    wrap="truncate-end"
                  >
                    {truncateEnd(line, innerWidth)}
                  </Text>
                ))}
                {previewLines.length > MAX_PREVIEW_LINES && (
                  <Text color={resolveColor(theme, 'muted')}>
                    … +{previewLines.length - MAX_PREVIEW_LINES} lines
                  </Text>
                )}
              </>
            )}
          </Box>
        </Box>
      )}

      {view === 'confirm_delete' && selected && (
        <Box marginTop={1}>
          <Text color={resolveColor(theme, 'warning')} bold>
            {t(lang, 'res.confirmDelete', { name: selected.name })}
          </Text>
        </Box>
      )}

      {message && (
        <Box marginTop={1}>
          <Text
            color={resolveColor(theme, message.error ? 'error' : 'accent')}
            wrap="truncate-end"
          >
            {truncateEnd(message.text, innerWidth)}
          </Text>
        </Box>
      )}

      <Box marginTop={1}>
        <Text color={resolveColor(theme, 'muted')} dimColor>
          {view === 'detail'
            ? t(lang, 'skills.detail.footer')
            : t(lang, 'skills.footer.list')}
        </Text>
      </Box>
    </Box>
  );
};
