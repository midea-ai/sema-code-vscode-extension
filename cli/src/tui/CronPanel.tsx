import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { STATUS_ICONS } from '../render/icons.js';
import {
  formatCronTimestamp,
  sortCronTasks,
  summarizeCronPrompt,
} from '../features/cron/cron.js';
import type {
  CliCronTask,
  CronManagementService,
} from '../features/cron/types.js';
import { t, type CliLang } from '../i18n/index.js';
import { openFileInEditor } from '../platform/editor.js';
import { truncateEnd } from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';

const MAX_VISIBLE = 8;

type CronView = 'list' | 'detail' | 'confirm_delete';

export interface CronPanelProps {
  readonly cronService: CronManagementService;
  readonly terminalWidth: number;
  readonly theme: ThemePalette;
  readonly lang: CliLang;
  readonly onRepaint?: () => void;
  readonly onClose: () => void;
}

export const CronPanel: React.FC<CronPanelProps> = ({
  cronService,
  terminalWidth,
  theme,
  lang,
  onRepaint,
  onClose,
}) => {
  const [view, setView] = useState<CronView>('list');
  const [loading, setLoading] = useState(true);
  const [tasks, setTasks] = useState<readonly CliCronTask[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [message, setMessage] = useState<{
    readonly text: string;
    readonly error?: boolean;
  } | null>(null);

  const sortedTasks = useMemo(() => sortCronTasks(tasks), [tasks]);
  const selected: CliCronTask | null = sortedTasks[selectedIndex] ?? null;

  const loadTasks = useCallback(async () => {
    setLoading(true);
    try {
      const list = await cronService.getCronTasks();
      setTasks(list);
    } catch (err) {
      setMessage({
        text: err instanceof Error ? err.message : String(err),
        error: true,
      });
    } finally {
      setLoading(false);
    }
  }, [cronService]);

  useEffect(() => {
    void loadTasks();
    const unsub = cronService.onCronUpdate(() => {
      void loadTasks();
    });
    return unsub;
  }, [cronService, loadTasks]);

  useEffect(() => {
    if (selectedIndex >= sortedTasks.length) {
      setSelectedIndex(Math.max(0, sortedTasks.length - 1));
    }
  }, [selectedIndex, sortedTasks.length]);

  const handleToggle = useCallback(
    (task: CliCronTask) => {
      try {
        const ok = task.status
          ? cronService.disableCronTask(task.id)
          : cronService.enableCronTask(task.id);
        if (!ok) {
          setMessage({ text: t(lang, 'cron.msg.toggleFailed'), error: true });
          return;
        }
        setTasks((prev) =>
          prev.map((item) =>
            item.id === task.id ? { ...item, status: !task.status } : item,
          ),
        );
        setMessage({
          text: t(lang, 'cron.msg.toggled', {
            name: task.title || task.id,
            action: t(lang, task.status ? 'res.disabled' : 'res.enabled'),
          }),
        });
      } catch (err) {
        setMessage({
          text: err instanceof Error ? err.message : String(err),
          error: true,
        });
      }
    },
    [cronService, lang],
  );

  const handleDelete = useCallback(
    (task: CliCronTask) => {
      try {
        const ok = cronService.deleteCronTask(task.id);
        setView('list');
        if (!ok) {
          setMessage({ text: t(lang, 'cron.msg.deleteFailed'), error: true });
          return;
        }
        setMessage({
          text: t(lang, 'cron.msg.deleted', { name: task.title || task.id }),
        });
        void loadTasks();
      } catch (err) {
        setView('list');
        setMessage({
          text: err instanceof Error ? err.message : String(err),
          error: true,
        });
      }
    },
    [cronService, lang, loadTasks],
  );

  const handleEdit = useCallback(
    (task: CliCronTask) => {
      const targetPath = task.filePath?.replace(/:\d+(?:-\d+)?$/, '');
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
      void loadTasks();
    },
    [lang, loadTasks, onRepaint],
  );

  useInput((input, key) => {
    if (view === 'confirm_delete') {
      if (key.escape || input === 'n' || input === 'N') {
        setView('list');
        return;
      }
      if ((key.return || input === 'y' || input === 'Y') && selected) {
        handleDelete(selected);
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
        handleToggle(selected);
        return;
      }
      if (input === 'd' || input === 'D') {
        setView('confirm_delete');
        return;
      }
      if (input === 'e' || input === 'E') {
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
        sortedTasks.length === 0 ? 0 : i <= 0 ? sortedTasks.length - 1 : i - 1,
      );
      return;
    }
    if (key.downArrow) {
      setSelectedIndex((i) =>
        sortedTasks.length === 0 ? 0 : (i + 1) % sortedTasks.length,
      );
      return;
    }
    if (input === 'r' || input === 'R') {
      setMessage(null);
      void loadTasks();
      return;
    }
    if (!selected) return;
    if (key.return) {
      setView('detail');
      return;
    }
    if (input === ' ' || input === 't' || input === 'T') {
      handleToggle(selected);
      return;
    }
    if (input === 'd' || input === 'D') {
      setView('confirm_delete');
      return;
    }
    if (input === 'e' || input === 'E') {
      handleEdit(selected);
    }
  });

  const innerWidth = Math.max(44, terminalWidth - 6);
  const windowStart = Math.max(
    0,
    Math.min(
      selectedIndex - Math.floor(MAX_VISIBLE / 2),
      Math.max(0, sortedTasks.length - MAX_VISIBLE),
    ),
  );
  const visibleTasks = sortedTasks.slice(
    windowStart,
    windowStart + MAX_VISIBLE,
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
        <Text color={resolveColor(theme, 'accent')} bold>
          {t(lang, 'cron.title', { count: sortedTasks.length })}
        </Text>
        <Text color={resolveColor(theme, 'muted')} dimColor>
          {view === 'list'
            ? t(lang, 'cron.hint.list')
            : view === 'detail'
              ? t(lang, 'cron.hint.detail')
              : t(lang, 'res.hint.confirm')}
        </Text>
      </Box>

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
            {t(lang, 'cron.confirmDelete', {
              name: selected.title || selected.id,
            })}
          </Text>
          <Text color={resolveColor(theme, 'muted')} dimColor>
            {t(lang, 'res.confirmYesNo')}
          </Text>
        </Box>
      ) : view === 'detail' && selected ? (
        <Box flexDirection="column" marginTop={1}>
          <Text color={resolveColor(theme, 'primary')} bold>
            {selected.title || selected.id}
          </Text>
          <Text color={resolveColor(theme, 'muted')}>
            {t(lang, 'cron.detail.status')}:{' '}
            {selected.status ? t(lang, 'res.enabled') : t(lang, 'res.disabled')}{' '}
            · {selected.describeCronExpression} ({selected.schedule})
          </Text>
          <Text color={resolveColor(theme, 'muted')}>
            {t(lang, 'cron.detail.taskId')}: {selected.id} ·{' '}
            {t(lang, 'cron.detail.createdAt')}:{' '}
            {formatCronTimestamp(selected.createdAt)}
          </Text>
          {selected.status && selected.nextFireAt.length > 0 && (
            <Text color={resolveColor(theme, 'accent')}>
              {t(lang, 'cron.detail.upcoming')}:{' '}
              {selected.nextFireAt
                .slice(0, 3)
                .map((ts) => formatCronTimestamp(ts))
                .join('  |  ')}
            </Text>
          )}
          <Box marginTop={1} flexDirection="column">
            <Text color={resolveColor(theme, 'muted')} dimColor>
              {t(lang, 'cron.detail.prompt')}:
            </Text>
            <Text color={resolveColor(theme, 'primary')}>
              {truncateEnd(selected.task, innerWidth * 3)}
            </Text>
          </Box>
        </Box>
      ) : sortedTasks.length === 0 ? (
        <Box flexDirection="column" marginTop={1}>
          <Text color={resolveColor(theme, 'muted')}>
            {t(lang, 'cron.empty')}
          </Text>
          <Text color={resolveColor(theme, 'muted')} dimColor>
            {t(lang, 'cron.emptyHint')}
          </Text>
        </Box>
      ) : (
        <Box flexDirection="column" marginTop={1}>
          {visibleTasks.map((task, idx) => {
            const absIdx = windowStart + idx;
            const focused = absIdx === selectedIndex;
            const nextStr =
              task.status && task.nextFireAt[0]
                ? ` · ${t(lang, 'cron.nextFireShort', { time: formatCronTimestamp(task.nextFireAt[0]) })}`
                : '';
            const headline = `${task.title || task.id}  [${task.schedule}] ${task.describeCronExpression}${nextStr}`;
            const promptLine = summarizeCronPrompt(
              task.task,
              Math.max(24, innerWidth - 8),
            );
            return (
              <Box key={task.id} flexDirection="column">
                <Box>
                  <Text
                    color={resolveColor(theme, focused ? 'accent' : 'muted')}
                    bold={focused}
                  >
                    {focused ? '› ' : '  '}
                  </Text>
                  <Text
                    color={resolveColor(
                      theme,
                      task.status ? 'success' : 'muted',
                    )}
                  >
                    {task.status ? `${STATUS_ICONS.active} ` : `${STATUS_ICONS.inactive} `}
                  </Text>
                  <Text
                    color={resolveColor(
                      theme,
                      focused
                        ? 'primary'
                        : task.status
                          ? 'primary'
                          : 'muted',
                    )}
                    bold={focused}
                    dimColor={!task.status}
                  >
                    {truncateEnd(headline, Math.max(20, innerWidth - 6))}
                  </Text>
                </Box>
                <Text color={resolveColor(theme, 'muted')} dimColor>
                  {'    '}
                  {promptLine}
                </Text>
              </Box>
            );
          })}
          {sortedTasks.length > MAX_VISIBLE && (
            <Text color={resolveColor(theme, 'muted')} dimColor>
              {`${selectedIndex + 1}/${sortedTasks.length}`}
            </Text>
          )}
        </Box>
      )}
    </Box>
  );
};
