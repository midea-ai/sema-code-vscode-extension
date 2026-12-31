import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { STATUS_ICONS } from '../render/icons.js';
import {
  flattenHookEntries,
  getHookEntryActions,
  groupHooksByEvent,
  isToolHookEvent,
  validateAndBuildHookInput,
} from '../features/hooks/hooks.js';
import {
  HOOK_EVENTS,
  type CliHookEntryInfo,
  type CliHooksInfo,
  type HooksManagementService,
} from '../features/hooks/types.js';
import { t, type CliLang, type I18nKey } from '../i18n/index.js';
import { openFileInEditor } from '../platform/editor.js';
import { truncateEnd } from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';

const MAX_VISIBLE = 8;
const SCOPES: readonly ('project' | 'user')[] = ['project', 'user'];

type HooksView = 'list' | 'detail' | 'add' | 'confirm_delete';

interface FormState {
  scope: 'project' | 'user';
  eventIndex: number;
  matcher: string;
  command: string;
  timeoutText: string;
  failClosed: boolean;
}

const INITIAL_FORM: FormState = {
  scope: 'project',
  eventIndex: 2, // PreToolUse
  matcher: '',
  command: '',
  timeoutText: '60',
  failClosed: false,
};

type FormField =
  | 'scope'
  | 'event'
  | 'matcher'
  | 'command'
  | 'timeoutText'
  | 'failClosed';

export interface HooksPanelProps {
  readonly hooksService: HooksManagementService;
  readonly terminalWidth: number;
  readonly theme: ThemePalette;
  readonly lang: CliLang;
  readonly onRepaint?: () => void;
  readonly onClose: () => void;
}

export const HooksPanel: React.FC<HooksPanelProps> = ({
  hooksService,
  terminalWidth,
  theme,
  lang,
  onRepaint,
  onClose,
}) => {
  const [view, setView] = useState<HooksView>('list');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState<CliHooksInfo | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [message, setMessage] = useState<{
    readonly text: string;
    readonly error?: boolean;
  } | null>(null);
  const [form, setForm] = useState<FormState>(INITIAL_FORM);
  const [fieldIdx, setFieldIdx] = useState(0);

  const groups = useMemo(() => groupHooksByEvent(info), [info]);
  const flatEntries = useMemo(() => flattenHookEntries(info), [info]);
  const selected: CliHookEntryInfo | null = flatEntries[selectedIndex] ?? null;

  const activeEvent = HOOK_EVENTS[form.eventIndex] ?? HOOK_EVENTS[0];
  const formFields = useMemo<readonly FormField[]>(
    () =>
      isToolHookEvent(activeEvent)
        ? ['scope', 'event', 'matcher', 'command', 'timeoutText', 'failClosed']
        : ['scope', 'event', 'command', 'timeoutText', 'failClosed'],
    [activeEvent],
  );

  useEffect(() => {
    if (fieldIdx >= formFields.length) {
      setFieldIdx(Math.max(0, formFields.length - 1));
    }
  }, [fieldIdx, formFields.length]);

  const loadHooks = useCallback(
    async (refresh = false) => {
      setLoading(true);
      try {
        const data = await hooksService.getHooksInfo(refresh);
        setInfo(data);
      } catch (err) {
        setMessage({
          text: err instanceof Error ? err.message : String(err),
          error: true,
        });
      } finally {
        setLoading(false);
      }
    },
    [hooksService],
  );

  useEffect(() => {
    void loadHooks(false);
  }, [loadHooks]);

  useEffect(() => {
    if (selectedIndex >= flatEntries.length) {
      setSelectedIndex(Math.max(0, flatEntries.length - 1));
    }
  }, [flatEntries.length, selectedIndex]);

  const handleToggle = useCallback(
    async (entry: CliHookEntryInfo) => {
      const actions = getHookEntryActions(entry);
      if (!actions.canToggle) {
        setMessage({ text: t(lang, 'hooks.msg.readonly'), error: true });
        return;
      }
      setBusy(true);
      try {
        const nextInfo = entry.enabled
          ? await hooksService.disableHook(entry.id)
          : await hooksService.enableHook(entry.id);
        setInfo(nextInfo);
        setMessage({
          text: t(lang, 'hooks.msg.toggled', {
            event: entry.event,
            action: t(lang, entry.enabled ? 'res.disabled' : 'res.enabled'),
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
    [hooksService, lang],
  );

  const handleRemove = useCallback(
    async (entry: CliHookEntryInfo) => {
      setBusy(true);
      try {
        const nextInfo = await hooksService.removeHook(entry.id);
        setInfo(nextInfo);
        setView('list');
        setMessage({
          text: t(lang, 'hooks.msg.removed', { event: entry.event }),
        });
      } catch (err) {
        setMessage({
          text: err instanceof Error ? err.message : String(err),
          error: true,
        });
        setView('list');
      } finally {
        setBusy(false);
      }
    },
    [hooksService, lang],
  );

  const handleSubmitForm = useCallback(async () => {
    const validated = validateAndBuildHookInput({
      scope: form.scope,
      event: activeEvent,
      matcher: form.matcher,
      command: form.command,
      timeoutText: form.timeoutText,
      failClosed: form.failClosed,
    });
    if (!validated.ok) {
      setMessage({ text: t(lang, validated.errorKey), error: true });
      return;
    }
    setBusy(true);
    try {
      const nextInfo = await hooksService.addHook(validated.hook);
      setInfo(nextInfo);
      setForm(INITIAL_FORM);
      setFieldIdx(0);
      setView('list');
      setMessage({
        text: t(lang, 'hooks.msg.added', { event: validated.hook.event }),
      });
    } catch (err) {
      setMessage({
        text: err instanceof Error ? err.message : String(err),
        error: true,
      });
    } finally {
      setBusy(false);
    }
  }, [activeEvent, form, hooksService, lang]);

  const handleEdit = useCallback(
    (entry: CliHookEntryInfo) => {
      const targetPath =
        entry.filePath?.replace(/:\d+(?:-\d+)?$/, '') ??
        (entry.source === 'user'
          ? info?.userConfigPath
          : entry.source === 'project'
            ? info?.projectConfigPath
            : undefined);
      if (!targetPath) {
        setMessage({ text: t(lang, 'res.noFilePath'), error: true });
        return;
      }
      const res = openFileInEditor(targetPath);
      onRepaint?.();
      if (!res.ok) {
        setMessage({
          text: t(lang, 'res.editorFailed', {
            editor: res.editor,
            error: res.error ?? 'unknown error',
          }),
          error: true,
        });
        return;
      }
      setMessage({ text: t(lang, 'res.msg.editedReloading') });
      void loadHooks(true);
    },
    [info?.projectConfigPath, info?.userConfigPath, lang, loadHooks, onRepaint],
  );

  useInput((input, key) => {
    if (busy) return;

    if (view === 'confirm_delete') {
      if (key.escape || input === 'n' || input === 'N') {
        setView('list');
        return;
      }
      if ((key.return || input === 'y' || input === 'Y') && selected) {
        void handleRemove(selected);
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
        setFieldIdx((i) => (i <= 0 ? formFields.length - 1 : i - 1));
        return;
      }
      if (key.downArrow || key.tab) {
        setFieldIdx((i) => (i + 1) % formFields.length);
        return;
      }
      const field = formFields[fieldIdx];
      if (field === 'scope') {
        if (key.leftArrow || key.rightArrow || input === ' ') {
          setForm((prev) => ({
            ...prev,
            scope: prev.scope === SCOPES[0] ? SCOPES[1] : SCOPES[0],
          }));
          return;
        }
        if (key.return) {
          setFieldIdx((i) => Math.min(formFields.length - 1, i + 1));
        }
        return;
      }
      if (field === 'event') {
        if (key.leftArrow) {
          setForm((prev) => ({
            ...prev,
            eventIndex:
              prev.eventIndex <= 0
                ? HOOK_EVENTS.length - 1
                : prev.eventIndex - 1,
          }));
          return;
        }
        if (key.rightArrow || input === ' ') {
          setForm((prev) => ({
            ...prev,
            eventIndex: (prev.eventIndex + 1) % HOOK_EVENTS.length,
          }));
          return;
        }
        if (key.return) {
          setFieldIdx((i) => Math.min(formFields.length - 1, i + 1));
        }
        return;
      }
      if (field === 'failClosed') {
        if (key.leftArrow || key.rightArrow || input === ' ') {
          setForm((prev) => ({ ...prev, failClosed: !prev.failClosed }));
          return;
        }
        if (key.return) {
          void handleSubmitForm();
        }
        return;
      }
      if (key.return) {
        if (fieldIdx < formFields.length - 1) {
          setFieldIdx(fieldIdx + 1);
        } else {
          void handleSubmitForm();
        }
        return;
      }
      if (key.backspace || key.delete) {
        setForm((prev) => ({
          ...prev,
          [field]: prev[field].slice(0, -1),
        }));
        return;
      }
      if (input && !key.ctrl && !key.meta) {
        setForm((prev) => ({
          ...prev,
          [field]: prev[field] + input,
        }));
      }
      return;
    }

    if (view === 'detail') {
      if (key.escape || key.backspace || input === 'q' || input === 'Q') {
        setView('list');
        return;
      }
      if (!selected) return;
      if (input === ' ' || input === 't' || input === 'T') {
        void handleToggle(selected);
        return;
      }
      if (input === 'd' || input === 'D') {
        const actions = getHookEntryActions(selected);
        if (!actions.canDelete) {
          setMessage({ text: t(lang, 'hooks.msg.cannotDelete'), error: true });
          return;
        }
        setView('confirm_delete');
        return;
      }
      if (input === 'e' || input === 'E') {
        const actions = getHookEntryActions(selected);
        if (!actions.canEdit) {
          setMessage({ text: t(lang, 'hooks.msg.readonly'), error: true });
          return;
        }
        handleEdit(selected);
      }
      return;
    }

    // list view
    if (key.escape || input === 'q' || input === 'Q') {
      onClose();
      return;
    }
    if (key.upArrow) {
      setSelectedIndex((i) =>
        flatEntries.length === 0
          ? 0
          : i <= 0
            ? flatEntries.length - 1
            : i - 1,
      );
      return;
    }
    if (key.downArrow) {
      setSelectedIndex((i) =>
        flatEntries.length === 0 ? 0 : (i + 1) % flatEntries.length,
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
      setMessage(null);
      void loadHooks(true);
      return;
    }
    if (!selected) return;
    if (key.return) {
      setView('detail');
      return;
    }
    if (input === ' ' || input === 't' || input === 'T') {
      void handleToggle(selected);
      return;
    }
    if (input === 'd' || input === 'D') {
      const actions = getHookEntryActions(selected);
      if (!actions.canDelete) {
        setMessage({ text: t(lang, 'hooks.msg.cannotDelete'), error: true });
        return;
      }
      setView('confirm_delete');
      return;
    }
    if (input === 'e' || input === 'E') {
      const actions = getHookEntryActions(selected);
      if (!actions.canEdit) {
        setMessage({ text: t(lang, 'hooks.msg.readonly'), error: true });
        return;
      }
      handleEdit(selected);
    }
  });

  const innerWidth = Math.max(44, terminalWidth - 6);
  const windowStart = Math.max(
    0,
    Math.min(
      selectedIndex - Math.floor(MAX_VISIBLE / 2),
      Math.max(0, flatEntries.length - MAX_VISIBLE),
    ),
  );
  const visibleEntries = flatEntries.slice(
    windowStart,
    windowStart + MAX_VISIBLE,
  );

  const sourceLabel = (entry: CliHookEntryInfo): string => {
    if (entry.source === 'plugin' && entry.pluginName) {
      return `plugin:${entry.pluginName}`;
    }
    const keyMap: Record<CliHookEntryInfo['source'], I18nKey> = {
      host: 'res.scope.builtin',
      project: 'res.scope.project',
      user: 'res.scope.user',
      plugin: 'res.scope.plugin',
    };
    return t(lang, keyMap[entry.source]);
  };

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={resolveColor(theme, 'accent')}
      paddingX={1}
      marginBottom={1}
    >
      <Box justifyContent="space-between">
        <Text color={resolveColor(theme, 'accent')} bold>
          {t(lang, 'hooks.title', {
            count: flatEntries.length,
            events: groups.length,
          })}
        </Text>
        <Text color={resolveColor(theme, 'muted')} dimColor>
          {view === 'list'
            ? t(lang, 'hooks.hint.list')
            : view === 'detail'
              ? t(lang, 'hooks.hint.detail')
              : view === 'add'
                ? t(lang, 'hooks.hint.add')
                : t(lang, 'res.hint.confirm')}
        </Text>
      </Box>

      {info && info.parseErrors.length > 0 && (
        <Box flexDirection="column" marginTop={1}>
          {info.parseErrors.slice(0, 3).map((err, idx) => (
            <Text key={idx} color={resolveColor(theme, 'error')}>
              {truncateEnd(
                `! [${err.source}${err.pluginName ? `:${err.pluginName}` : ''}] ${err.message}`,
                innerWidth,
              )}
            </Text>
          ))}
        </Box>
      )}

      {message && (
        <Text
          color={resolveColor(theme, message.error ? 'error' : 'success')}
        >
          {truncateEnd(message.text, innerWidth)}
        </Text>
      )}

      {loading ? (
        <Box marginTop={1}>
          <Text color={resolveColor(theme, 'muted')}>
            {t(lang, 'res.loading')}
          </Text>
        </Box>
      ) : view === 'confirm_delete' && selected ? (
        <Box flexDirection="column" marginTop={1}>
          <Text color={resolveColor(theme, 'warning')} bold>
            {t(lang, 'hooks.confirmDelete', {
              event: selected.event,
              command: truncateEnd(selected.command, 48),
            })}
          </Text>
          <Text color={resolveColor(theme, 'muted')} dimColor>
            {t(lang, 'res.confirmYesNo')}
          </Text>
        </Box>
      ) : view === 'add' ? (
        <Box flexDirection="column" marginTop={1}>
          <Text color={resolveColor(theme, 'accent')} bold>
            {t(lang, 'hooks.add.title')}
          </Text>
          {formFields.map((field, idx) => {
            const focused = idx === fieldIdx;
            const labelMap: Record<FormField, I18nKey> = {
              scope: 'hooks.field.scope',
              event: 'hooks.field.event',
              matcher: 'hooks.field.matcher',
              command: 'hooks.field.command',
              timeoutText: 'hooks.field.timeout',
              failClosed: 'hooks.field.failClosed',
            };
            let displayVal = '';
            if (field === 'scope') {
              displayVal = `< ${form.scope} >`;
            } else if (field === 'event') {
              displayVal = `< ${activeEvent} > (${form.eventIndex + 1}/${HOOK_EVENTS.length})`;
            } else if (field === 'failClosed') {
              displayVal = `< ${form.failClosed ? 'true' : 'false'} >`;
            } else {
              const raw = form[field];
              displayVal = raw
                ? raw
                : field === 'matcher'
                  ? '* (optional)'
                  : '';
            }
            return (
              <Box key={field}>
                <Text
                  color={resolveColor(theme, focused ? 'accent' : 'muted')}
                  bold={focused}
                >
                  {focused ? '› ' : '  '}
                  {t(lang, labelMap[field])}:{' '}
                </Text>
                <Text color={resolveColor(theme, 'primary')}>
                  {truncateEnd(
                    displayVal +
                      (focused &&
                      field !== 'scope' &&
                      field !== 'event' &&
                      field !== 'failClosed'
                        ? '▏'
                        : ''),
                    Math.max(20, innerWidth - 20),
                  )}
                </Text>
              </Box>
            );
          })}
        </Box>
      ) : view === 'detail' && selected ? (
        <Box flexDirection="column" marginTop={1}>
          <Text color={resolveColor(theme, 'primary')} bold>
            {selected.event} [{sourceLabel(selected)}]
          </Text>
          <Text color={resolveColor(theme, 'muted')}>
            {t(lang, 'hooks.detail.status')}:{' '}
            {selected.enabled ? t(lang, 'res.enabled') : t(lang, 'res.disabled')}{' '}
            ({selected.status})
            {selected.timeout ? ` · ${selected.timeout}s` : ''}
          </Text>
          {isToolHookEvent(selected.event) && (
            <Text color={resolveColor(theme, 'muted')}>
              {t(lang, 'hooks.field.matcher')}: {selected.matcher || '*'}
            </Text>
          )}
          <Text color={resolveColor(theme, 'accent')}>
            {t(lang, 'hooks.field.command')}: {selected.command}
          </Text>
          {selected.statusReason && (
            <Text color={resolveColor(theme, 'warning')}>
              {selected.statusReason}
            </Text>
          )}
          {selected.filePath && (
            <Text color={resolveColor(theme, 'muted')} dimColor>
              {truncateEnd(selected.filePath, innerWidth)}
            </Text>
          )}
        </Box>
      ) : flatEntries.length === 0 ? (
        <Box flexDirection="column" marginTop={1}>
          <Text color={resolveColor(theme, 'muted')}>
            {t(lang, 'hooks.empty')}
          </Text>
          <Text color={resolveColor(theme, 'muted')} dimColor>
            {t(lang, 'hooks.emptyHint')}
          </Text>
        </Box>
      ) : (
        <Box flexDirection="column" marginTop={1}>
          {visibleEntries.map((entry, idx) => {
            const absIdx = windowStart + idx;
            const focused = absIdx === selectedIndex;
            const prevEvent =
              idx > 0 ? visibleEntries[idx - 1]?.event : undefined;
            const showEventHeader = entry.event !== prevEvent;
            const dot =
              entry.status !== 'ok'
                ? '!'
                : entry.enabled
                  ? STATUS_ICONS.active
                  : STATUS_ICONS.inactive;
            const dotColor =
              entry.status !== 'ok'
                ? 'warning'
                : entry.enabled
                  ? 'success'
                  : 'muted';
            const matcherTag =
              isToolHookEvent(entry.event) && entry.matcher
                ? ` (${entry.matcher})`
                : '';
            const line = `[${sourceLabel(entry)}]${matcherTag} ${entry.command}`;
            return (
              <Box key={`${entry.id || absIdx}-${absIdx}`} flexDirection="column">
                {showEventHeader && (
                  <Text color={resolveColor(theme, 'accent')} bold>
                    {entry.event}
                  </Text>
                )}
                <Box>
                  <Text
                    color={resolveColor(theme, focused ? 'accent' : 'muted')}
                    bold={focused}
                  >
                    {focused ? ' › ' : '   '}
                  </Text>
                  <Text color={resolveColor(theme, dotColor)}>{dot} </Text>
                  <Text
                    color={resolveColor(
                      theme,
                      focused
                        ? 'primary'
                        : entry.enabled
                          ? 'primary'
                          : 'muted',
                    )}
                    bold={focused}
                    dimColor={!entry.enabled}
                  >
                    {truncateEnd(line, Math.max(20, innerWidth - 6))}
                  </Text>
                </Box>
              </Box>
            );
          })}
          {flatEntries.length > MAX_VISIBLE && (
            <Text color={resolveColor(theme, 'muted')} dimColor>
              {`${selectedIndex + 1}/${flatEntries.length}`}
            </Text>
          )}
        </Box>
      )}
    </Box>
  );
};
