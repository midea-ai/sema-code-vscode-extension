import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { UI_ICONS } from '../render/icons.js';
import {
  getCommandActions,
  normalizeCommandGroupScope,
  sortCustomCommands,
  validateAndBuildCommandInput,
} from '../features/custom-commands/commands.js';
import type {
  CliCustomCommandInfo,
  CustomCommandsManagementService,
} from '../features/custom-commands/types.js';
import { t, type CliLang, type I18nKey } from '../i18n/index.js';
import { openFileInEditor } from '../platform/editor.js';
import { truncateEnd } from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';

const MAX_VISIBLE = 8;
const MAX_PREVIEW_LINES = 10;
const SCOPES: readonly ('project' | 'user')[] = ['project', 'user'];

type CommandsView = 'list' | 'detail' | 'add' | 'confirm_delete';

interface FormState {
  name: string;
  description: string;
  locate: 'project' | 'user';
  argumentHint: string;
  prompt: string;
}

const INITIAL_FORM: FormState = {
  name: '',
  description: '',
  locate: 'project',
  argumentHint: '',
  prompt: '',
};

const FORM_FIELDS: readonly (keyof FormState)[] = [
  'name',
  'description',
  'locate',
  'argumentHint',
  'prompt',
];

export interface CommandsPanelProps {
  readonly commandsService: CustomCommandsManagementService;
  readonly terminalWidth: number;
  readonly theme: ThemePalette;
  readonly lang: CliLang;
  readonly onSlashSuggestionsChanged?: () => void;
  readonly onRepaint?: () => void;
  readonly onClose: () => void;
}

export const CommandsPanel: React.FC<CommandsPanelProps> = ({
  commandsService,
  terminalWidth,
  theme,
  lang,
  onSlashSuggestionsChanged,
  onRepaint,
  onClose,
}) => {
  const [view, setView] = useState<CommandsView>('list');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [commands, setCommands] = useState<readonly CliCustomCommandInfo[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [message, setMessage] = useState<{
    readonly text: string;
    readonly error?: boolean;
  } | null>(null);
  const [form, setForm] = useState<FormState>(INITIAL_FORM);
  const [fieldIdx, setFieldIdx] = useState(0);

  const sortedCommands = useMemo(
    () => sortCustomCommands(commands),
    [commands],
  );
  const selected = sortedCommands[selectedIndex] ?? null;

  const loadCommands = useCallback(
    async (refresh = false) => {
      setLoading(true);
      try {
        const list = await commandsService.getCommandsInfo(refresh);
        setCommands(list);
      } catch (err) {
        setMessage({
          text: err instanceof Error ? err.message : String(err),
          error: true,
        });
      } finally {
        setLoading(false);
      }
    },
    [commandsService],
  );

  useEffect(() => {
    void loadCommands(false);
  }, [loadCommands]);

  useEffect(() => {
    if (selectedIndex >= sortedCommands.length) {
      setSelectedIndex(Math.max(0, sortedCommands.length - 1));
    }
  }, [selectedIndex, sortedCommands.length]);

  const handleSubmitForm = useCallback(async () => {
    const validated = validateAndBuildCommandInput(form);
    if (!validated.ok) {
      setMessage({ text: t(lang, validated.errorKey), error: true });
      return;
    }
    setBusy(true);
    try {
      const nextList = await commandsService.addCommand(validated.command);
      setCommands(nextList);
      onSlashSuggestionsChanged?.();
      setForm(INITIAL_FORM);
      setFieldIdx(0);
      setView('list');
      setMessage({
        text: t(lang, 'commands.msg.added', { name: validated.command.name }),
      });
    } catch (err) {
      setMessage({
        text: err instanceof Error ? err.message : String(err),
        error: true,
      });
    } finally {
      setBusy(false);
    }
  }, [commandsService, form, lang, onSlashSuggestionsChanged]);

  const handleRemove = useCallback(
    async (cmd: CliCustomCommandInfo) => {
      setBusy(true);
      try {
        const nextList = await commandsService.removeCommand(cmd.name);
        setCommands(nextList);
        onSlashSuggestionsChanged?.();
        setView('list');
        setMessage({ text: t(lang, 'commands.msg.removed', { name: cmd.name }) });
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
    [commandsService, lang, onSlashSuggestionsChanged],
  );

  const handleOpenEditor = useCallback(
    (cmd: CliCustomCommandInfo) => {
      if (!cmd.filePath) {
        setMessage({ text: t(lang, 'res.noFilePath'), error: true });
        return;
      }
      const res = openFileInEditor(cmd.filePath, {
        onAfterClose: () => onRepaint?.(),
      });
      if (res.ok) {
        setMessage({ text: t(lang, 'res.editorOpened', { editor: res.editor }) });
        void loadCommands(true);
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
    [lang, loadCommands, onRepaint, onSlashSuggestionsChanged],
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

    if (view === 'add') {
      if (key.escape) {
        setView('list');
        setMessage(null);
        return;
      }
      if (key.upArrow) {
        setFieldIdx((i) => Math.max(0, i - 1));
        return;
      }
      if (key.downArrow || key.tab) {
        setFieldIdx((i) => (i + 1) % FORM_FIELDS.length);
        return;
      }
      const field = FORM_FIELDS[fieldIdx]!;
      if (field === 'locate' && (key.leftArrow || key.rightArrow || input === ' ')) {
        const cur = SCOPES.indexOf(form.locate);
        const next = SCOPES[(cur + 1) % SCOPES.length]!;
        setForm((prev) => ({ ...prev, locate: next }));
        return;
      }
      if (key.return) {
        void handleSubmitForm();
        return;
      }
      if (field === 'locate') return;

      if (key.backspace || key.delete) {
        setForm((prev) => ({ ...prev, [field]: prev[field].slice(0, -1) }));
        return;
      }
      if (!key.ctrl && !key.meta && input && !/[\r\n]/.test(input)) {
        setForm((prev) => ({ ...prev, [field]: prev[field] + input }));
      }
      return;
    }

    if (view === 'detail') {
      if (key.escape) {
        setView('list');
        return;
      }
      if (selected && (input === 'e' || input === 'E')) {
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
      setSelectedIndex((i) =>
        Math.min(Math.max(0, sortedCommands.length - 1), i + 1),
      );
      return;
    }
    if (input === 'a' || input === 'A') {
      setForm(INITIAL_FORM);
      setFieldIdx(0);
      setMessage(null);
      setView('add');
      return;
    }
    if (input === 'r' || input === 'R') {
      setMessage({ text: t(lang, 'res.refreshed') });
      void loadCommands(true);
      onSlashSuggestionsChanged?.();
      return;
    }
    if (!selected) return;
    if (key.return) {
      setView('detail');
      return;
    }
    if (input === 'e' || input === 'E') {
      handleOpenEditor(selected);
      return;
    }
    if (input === 'd' || input === 'D') {
      const actions = getCommandActions(selected.locate, selected.filePath);
      if (!actions.canDelete) {
        setMessage({ text: t(lang, 'commands.msg.readonly'), error: true });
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
      Math.max(0, sortedCommands.length - MAX_VISIBLE),
    ),
  );
  const visible = sortedCommands.slice(windowStart, windowStart + MAX_VISIBLE);

  const renderFieldLabel = (keyName: keyof FormState): string => {
    const map: Record<keyof FormState, I18nKey> = {
      name: 'commands.form.name',
      description: 'commands.form.description',
      locate: 'commands.form.scope',
      argumentHint: 'commands.form.argHint',
      prompt: 'commands.form.prompt',
    };
    return t(lang, map[keyName]);
  };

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
        {view === 'add'
          ? t(lang, 'commands.form.title')
          : view === 'detail' && selected
            ? t(lang, 'commands.detail.title', { name: selected.name })
            : `${t(lang, 'commands.title')} (${sortedCommands.length})`}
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
          {sortedCommands.length === 0 ? (
            <Text color={resolveColor(theme, 'muted')}>
              {t(lang, 'commands.empty')}
            </Text>
          ) : (
            visible.map((cmd, idx) => {
              const absIdx = windowStart + idx;
              const isSelected = absIdx === selectedIndex;
              const group = normalizeCommandGroupScope(cmd.locate);
              const scopeLabel = t(lang, `res.scope.${group}` as I18nKey);
              const desc = cmd.description || t(lang, 'res.noDesc');
              return (
                <Text key={`${group}:${cmd.name}`} wrap="truncate-end">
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
                  <Text bold={isSelected}>/{cmd.name}</Text>
                  <Text color={resolveColor(theme, 'muted')}>
                    {' '}
                    [{scopeLabel}] —{' '}
                    {truncateEnd(desc, Math.max(16, innerWidth - cmd.name.length - 20))}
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
            [
            {t(
              lang,
              `res.scope.${normalizeCommandGroupScope(selected.locate)}` as I18nKey,
            )}
            ]{' '}
            {selected.description || t(lang, 'res.noDesc')}
          </Text>
          {selected.argumentHint && (
            <Text color={resolveColor(theme, 'muted')}>
              {t(lang, 'commands.detail.argHint', {
                hint:
                  typeof selected.argumentHint === 'string'
                    ? selected.argumentHint
                    : selected.argumentHint.join(' '),
              })}
            </Text>
          )}
          <Box flexDirection="column" marginTop={1}>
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
          </Box>
        </Box>
      )}

      {view === 'add' && (
        <Box flexDirection="column" marginTop={1}>
          {FORM_FIELDS.map((keyName, idx) => {
            const active = idx === fieldIdx;
            const rawVal = form[keyName];
            const displayVal =
              keyName === 'locate'
                ? t(lang, `res.scope.${rawVal}` as I18nKey)
                : rawVal;
            return (
              <Text key={keyName} wrap="truncate-end">
                <Text
                  color={
                    active
                      ? resolveColor(theme, 'accent')
                      : resolveColor(theme, 'muted')
                  }
                  bold={active}
                >
                  {active ? `${UI_ICONS.pointer} ` : '  '}
                  {renderFieldLabel(keyName)}:{' '}
                </Text>
                <Text bold={active}>
                  {displayVal || (active ? '▏' : '')}
                  {active && displayVal ? '▏' : ''}
                </Text>
              </Text>
            );
          })}
        </Box>
      )}

      {view === 'confirm_delete' && selected && (
        <Box marginTop={1}>
          <Text color={resolveColor(theme, 'warning')} bold>
            {t(lang, 'res.confirmDelete', { name: `/${selected.name}` })}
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
          {view === 'add'
            ? t(lang, 'commands.form.footer')
            : view === 'detail'
              ? t(lang, 'commands.detail.footer')
              : t(lang, 'commands.footer.list')}
        </Text>
      </Box>
    </Box>
  );
};
