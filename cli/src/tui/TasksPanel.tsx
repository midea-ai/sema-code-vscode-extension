import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { t, type CliLang } from '../i18n/index.js';
import { UI_ICONS } from '../render/icons.js';
import { truncateEnd } from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';
import type {
  AgentToolMeta,
  BackgroundTaskItem,
  BackgroundTaskStatus,
  BackgroundTaskType,
  FeedBlock,
  SessionController,
  SessionSnapshot,
} from '../session/types.js';

const MAX_VISIBLE_ROWS = 8;
const DETAIL_VIEW_LINES = 14;
const MAX_OUTPUT_BUFFER_CHARS = 40_000;

export interface TaskPanelEntry {
  readonly taskId: string;
  readonly type: BackgroundTaskType;
  readonly status: BackgroundTaskStatus | 'interrupted';
  readonly title: string;
  readonly pid?: number;
  readonly agentType?: string;
  readonly progress?: string;
  readonly foreground: boolean;
  readonly startTime: number;
  readonly endTime?: number;
  readonly summary?: string;
  readonly agentMeta?: AgentToolMeta;
}

export function formatTaskElapsed(
  startTime: number,
  endTime?: number,
  now = Date.now(),
): string {
  const ref = endTime ?? now;
  const sec = Math.max(0, Math.floor((ref - startTime) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const remSec = sec % 60;
  if (min < 60) return remSec > 0 ? `${min}m ${remSec}s` : `${min}m`;
  const hr = Math.floor(min / 60);
  return `${hr}h ${min % 60}m`;
}

function collectAgentBlocks(
  blocks: readonly FeedBlock[],
): Map<string, { meta: AgentToolMeta; status: BackgroundTaskStatus | 'interrupted'; startedAt: number; endedAt?: number }> {
  const map = new Map<
    string,
    {
      meta: AgentToolMeta;
      status: BackgroundTaskStatus | 'interrupted';
      startedAt: number;
      endedAt?: number;
    }
  >();
  for (const b of blocks) {
    if (b.kind !== 'tool' || !b.tool.agentMeta) continue;
    const mappedStatus: BackgroundTaskStatus | 'interrupted' =
      b.tool.status === 'running'
        ? 'running'
        : b.tool.status === 'completed'
          ? 'completed'
          : b.tool.status === 'interrupted'
            ? 'interrupted'
            : 'failed';
    map.set(b.tool.agentMeta.taskId, {
      meta: b.tool.agentMeta,
      status: mappedStatus,
      startedAt: b.tool.startedAt,
      endedAt: b.tool.endedAt,
    });
  }
  return map;
}

/**
 * Merges core task list, snapshot backgroundTasks, and sub_agent blocks into a
 * unified list sorted with running tasks first, then newest startTime first.
 */
export function buildTaskPanelEntries(
  snapshot: SessionSnapshot,
  coreTasks: readonly BackgroundTaskItem[] = [],
): TaskPanelEntry[] {
  const agentMap = collectAgentBlocks([
    ...snapshot.committedBlocks,
    ...snapshot.liveBlocks,
  ]);
  const byId = new Map<string, TaskPanelEntry>();

  const ingestTask = (item: BackgroundTaskItem) => {
    const agent = agentMap.get(item.taskId);
    const title =
      (item.command || agent?.meta.title || item.taskId)
        .replace(/\s+/g, ' ')
        .trim();
    byId.set(item.taskId, {
      taskId: item.taskId,
      type: item.type,
      status: item.status,
      title,
      pid: item.pid,
      agentType: item.agentType ?? agent?.meta.agentType,
      progress: item.progress ?? agent?.meta.lastAction,
      foreground: Boolean(item.foreground),
      startTime: item.startTime || agent?.startedAt || 0,
      endTime: item.endTime ?? agent?.endedAt,
      summary: item.summary ?? agent?.meta.resultText,
      agentMeta: agent?.meta,
    });
  };

  for (const item of snapshot.backgroundTasks) ingestTask(item);
  for (const item of coreTasks) ingestTask(item);

  for (const [taskId, info] of agentMap.entries()) {
    if (byId.has(taskId)) continue;
    byId.set(taskId, {
      taskId,
      type: 'SubAgent',
      status: info.status,
      title: info.meta.title || info.meta.agentType || taskId,
      agentType: info.meta.agentType,
      progress: info.meta.lastAction,
      foreground: !info.meta.background && info.status === 'running',
      startTime: info.startedAt,
      endTime: info.endedAt,
      summary: info.meta.resultText,
      agentMeta: info.meta,
    });
  }

  return [...byId.values()].sort((a, b) => {
    const aRunning = a.status === 'running' ? 0 : 1;
    const bRunning = b.status === 'running' ? 0 : 1;
    if (aRunning !== bRunning) return aRunning - bRunning;
    return b.startTime - a.startTime;
  });
}

export interface TasksPanelProps {
  readonly controller: SessionController;
  readonly snapshot: SessionSnapshot;
  readonly terminalWidth: number;
  readonly theme: ThemePalette;
  readonly lang: CliLang;
  readonly onClose: () => void;
}

type TasksMode = 'list' | 'detail';

export const TasksPanel: React.FC<TasksPanelProps> = ({
  controller,
  snapshot,
  terminalWidth,
  theme,
  lang,
  onClose,
}) => {
  const [mode, setMode] = useState<TasksMode>('list');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [detailTaskId, setDetailTaskId] = useState<string | null>(null);
  const [liveOutput, setLiveOutput] = useState('');
  const [scrollOffset, setScrollOffset] = useState(0);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  const coreTasks = useMemo(() => {
    void refreshTick;
    try {
      return controller.getTaskList ? controller.getTaskList() : [];
    } catch {
      return [];
    }
  }, [controller, snapshot.backgroundTasks, snapshot.liveBlocks, refreshTick]);

  const entries = useMemo(
    () => buildTaskPanelEntries(snapshot, coreTasks),
    [snapshot, coreTasks],
  );

  const hasRunning = entries.some((e) => e.status === 'running');

  useEffect(() => {
    if (!hasRunning) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [hasRunning]);

  useEffect(() => {
    if (selectedIndex >= entries.length) {
      setSelectedIndex(Math.max(0, entries.length - 1));
    }
  }, [entries.length, selectedIndex]);

  const selectedEntry = entries[selectedIndex] ?? null;
  const detailEntry = useMemo(
    () =>
      detailTaskId
        ? entries.find((e) => e.taskId === detailTaskId) ?? null
        : null,
    [detailTaskId, entries],
  );

  // Load & subscribe to task output when in detail mode
  useEffect(() => {
    if (mode !== 'detail' || !detailTaskId) return;
    let initial = '';
    try {
      initial = controller.getTaskOutput
        ? controller.getTaskOutput(detailTaskId)
        : '';
    } catch {
      initial = '';
    }
    setLiveOutput(initial);
    setScrollOffset(0);

    if (!controller.watchTask) return;
    const unwatch = controller.watchTask(detailTaskId, (delta) => {
      if (!delta) return;
      setLiveOutput((prev) => {
        const next = prev + delta;
        return next.length > MAX_OUTPUT_BUFFER_CHARS
          ? next.slice(next.length - MAX_OUTPUT_BUFFER_CHARS)
          : next;
      });
    });
    return () => {
      try {
        unwatch();
      } catch {
        // Ignore unwatch errors
      }
    };
  }, [controller, detailTaskId, mode]);

  const detailLines = useMemo(() => {
    const out: string[] = [];
    if (detailEntry?.agentMeta?.instructions) {
      out.push(
        `${t(lang, 'tasks.detail.instructions')}: ${detailEntry.agentMeta.instructions.replace(/\s+/g, ' ').trim()}`,
      );
      out.push('');
    }
    if (detailEntry?.agentMeta?.trace && detailEntry.agentMeta.trace.length > 0) {
      out.push(
        `${t(lang, 'tasks.detail.steps')} (${detailEntry.agentMeta.stepCount}):`,
      );
      for (const step of detailEntry.agentMeta.trace) {
        out.push(`  ${step}`);
      }
      out.push('');
    }
    const outputText =
      liveOutput.trim() ||
      detailEntry?.summary?.trim() ||
      detailEntry?.agentMeta?.resultText?.trim() ||
      '';
    if (outputText) {
      out.push(`${t(lang, 'tasks.detail.output')}:`);
      for (const line of outputText.split(/\r?\n/)) {
        out.push(line);
      }
    } else {
      out.push(t(lang, 'tasks.detail.noOutput'));
    }
    return out;
  }, [detailEntry, lang, liveOutput]);

  const maxScroll = Math.max(0, detailLines.length - DETAIL_VIEW_LINES);

  const handleStopOne = useCallback(
    (entry: TaskPanelEntry) => {
      if (entry.status !== 'running') return;
      if (!controller.stopTask) {
        setStatusMessage(t(lang, 'tasks.msg.unsupported'));
        return;
      }
      const ok = controller.stopTask(entry.taskId);
      setStatusMessage(
        ok
          ? t(lang, 'tasks.msg.stopped', { id: entry.taskId })
          : t(lang, 'tasks.msg.stopFailed', { id: entry.taskId }),
      );
      setRefreshTick((n) => n + 1);
    },
    [controller, lang],
  );

  const handleStopAll = useCallback(() => {
    if (!controller.stopAllTasks) {
      setStatusMessage(t(lang, 'tasks.msg.unsupported'));
      return;
    }
    const count = controller.stopAllTasks();
    setStatusMessage(t(lang, 'tasks.msg.stoppedAll', { count }));
    setRefreshTick((n) => n + 1);
  }, [controller, lang]);

  const handleTransferBg = useCallback(
    (entry: TaskPanelEntry) => {
      if (!entry.foreground || entry.status !== 'running') return;
      if (!controller.transferAgentToBackground) {
        setStatusMessage(t(lang, 'tasks.msg.unsupported'));
        return;
      }
      const ok = controller.transferAgentToBackground(entry.taskId);
      setStatusMessage(
        ok
          ? t(lang, 'tasks.msg.transferred', { id: entry.taskId })
          : t(lang, 'tasks.msg.transferFailed', { id: entry.taskId }),
      );
      setRefreshTick((n) => n + 1);
    },
    [controller, lang],
  );

  useInput((input, key) => {
    if (key.ctrl && input === 'c') {
      onClose();
      return;
    }

    if (mode === 'detail') {
      if (key.escape || key.backspace || input === 'q') {
        setMode('list');
        setDetailTaskId(null);
        return;
      }
      if (key.upArrow || input === 'k') {
        setScrollOffset((prev) => Math.max(0, prev - 1));
        return;
      }
      if (key.downArrow || input === 'j') {
        setScrollOffset((prev) => Math.min(maxScroll, prev + 1));
        return;
      }
      if (key.pageUp) {
        setScrollOffset((prev) => Math.max(0, prev - DETAIL_VIEW_LINES));
        return;
      }
      if (key.pageDown) {
        setScrollOffset((prev) => Math.min(maxScroll, prev + DETAIL_VIEW_LINES));
        return;
      }
      if (input === 'g') {
        setScrollOffset(0);
        return;
      }
      if (input === 'G') {
        setScrollOffset(maxScroll);
        return;
      }
      if (input === 'x' && detailEntry) {
        handleStopOne(detailEntry);
        return;
      }
      if (input === 'b' && detailEntry) {
        handleTransferBg(detailEntry);
      }
      return;
    }

    // List mode
    if (key.escape || input === 'q') {
      onClose();
      return;
    }
    if (key.upArrow || input === 'k') {
      setSelectedIndex((prev) =>
        entries.length > 0 ? (prev > 0 ? prev - 1 : entries.length - 1) : 0,
      );
      return;
    }
    if (key.downArrow || input === 'j') {
      setSelectedIndex((prev) =>
        entries.length > 0 ? (prev + 1) % entries.length : 0,
      );
      return;
    }
    if (key.return && selectedEntry) {
      setDetailTaskId(selectedEntry.taskId);
      setMode('detail');
      return;
    }
    if (input === 'x' && selectedEntry) {
      handleStopOne(selectedEntry);
      return;
    }
    if (input === 'X' && hasRunning) {
      handleStopAll();
      return;
    }
    if (input === 'b' && selectedEntry) {
      handleTransferBg(selectedEntry);
      return;
    }
    if (input === 'r') {
      setRefreshTick((n) => n + 1);
    }
  });

  const accent = resolveColor(theme, 'accent');
  const muted = resolveColor(theme, 'muted');
  const info = resolveColor(theme, 'accent');
  const success = resolveColor(theme, 'success');
  const warning = resolveColor(theme, 'warning');
  const errorColor = resolveColor(theme, 'error');
  const contentWidth = Math.max(40, terminalWidth - 6);

  const runningCount = entries.filter((e) => e.status === 'running').length;

  const statusColor = (status: TaskPanelEntry['status']) => {
    if (status === 'running') return accent;
    if (status === 'completed') return success;
    if (status === 'killed' || status === 'interrupted') return warning;
    return errorColor;
  };

  if (mode === 'detail' && detailEntry) {
    const visibleLines = detailLines.slice(
      scrollOffset,
      scrollOffset + DETAIL_VIEW_LINES,
    );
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
            {t(lang, 'tasks.detail.title')} · {detailEntry.type}
            {detailEntry.agentType ? ` (${detailEntry.agentType})` : ''}
          </Text>
          <Text color={statusColor(detailEntry.status)}>
            [{detailEntry.status}] ·{' '}
            {formatTaskElapsed(detailEntry.startTime, detailEntry.endTime, now)}
          </Text>
        </Box>

        <Text color={info} wrap="truncate-end">
          {truncateEnd(detailEntry.title, contentWidth)}
        </Text>
        <Text color={muted} dimColor>
          ID: {detailEntry.taskId}
          {detailEntry.pid ? ` · PID ${detailEntry.pid}` : ''}
          {detailEntry.foreground ? ' · [fg]' : ''}
        </Text>

        <Box flexDirection="column" marginTop={1}>
          {visibleLines.map((line, idx) => (
            <Text key={`${scrollOffset}-${idx}`} wrap="truncate-end">
              {truncateEnd(line, contentWidth)}
            </Text>
          ))}
        </Box>

        {detailLines.length > DETAIL_VIEW_LINES && (
          <Text color={muted} dimColor>
            {scrollOffset + 1}-
            {Math.min(scrollOffset + DETAIL_VIEW_LINES, detailLines.length)} /{' '}
            {detailLines.length}
          </Text>
        )}

        {statusMessage && (
          <Box marginTop={1}>
            <Text color={info}>{statusMessage}</Text>
          </Box>
        )}

        <Box marginTop={1}>
          <Text color={muted} dimColor>
            {t(lang, 'tasks.footer.detail')}
          </Text>
        </Box>
      </Box>
    );
  }

  const windowStart = Math.max(
    0,
    Math.min(
      selectedIndex - Math.floor(MAX_VISIBLE_ROWS / 2),
      Math.max(0, entries.length - MAX_VISIBLE_ROWS),
    ),
  );
  const visibleEntries = entries.slice(
    windowStart,
    windowStart + MAX_VISIBLE_ROWS,
  );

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
          {t(lang, 'tasks.title')} ({entries.length})
        </Text>
        <Text color={runningCount > 0 ? accent : muted}>
          {t(lang, 'tasks.runningSummary', { count: runningCount })}
        </Text>
      </Box>

      <Box flexDirection="column" marginTop={1}>
        {entries.length === 0 ? (
          <Text color={muted}>{t(lang, 'tasks.empty')}</Text>
        ) : (
          visibleEntries.map((entry, idx) => {
            const absIdx = windowStart + idx;
            const isSelected = absIdx === selectedIndex;
            const typeTag =
              entry.type === 'SubAgent'
                ? entry.agentType || 'Agent'
                : entry.type === 'MCPTool'
                  ? 'MCP'
                  : 'Shell';
            const elapsed = formatTaskElapsed(
              entry.startTime,
              entry.endTime,
              now,
            );

            return (
              <Box key={entry.taskId} flexDirection="column">
                <Text wrap="truncate-end">
                  <Text color={isSelected ? accent : muted} bold={isSelected}>
                    {isSelected ? `${UI_ICONS.pointer} ` : '  '}
                  </Text>
                  <Text color={statusColor(entry.status)} bold={isSelected}>
                    [{entry.status}]
                  </Text>
                  <Text color={info}> {typeTag}</Text>
                  {entry.foreground && <Text color={warning}> [fg]</Text>}
                  <Text color={isSelected ? accent : undefined} bold={isSelected}>
                    {' '}
                    {truncateEnd(entry.title, Math.max(16, contentWidth - 28))}
                  </Text>
                  <Text color={muted}> ({elapsed})</Text>
                </Text>
                {entry.progress && (
                  <Text color={muted} dimColor wrap="truncate-end">
                    {'    '}
                    {truncateEnd(entry.progress, Math.max(16, contentWidth - 6))}
                  </Text>
                )}
              </Box>
            );
          })
        )}
      </Box>

      {statusMessage && (
        <Box marginTop={1}>
          <Text color={info}>{statusMessage}</Text>
        </Box>
      )}

      <Box marginTop={1}>
        <Text color={muted} dimColor>
          {t(lang, 'tasks.footer.list')}
        </Text>
      </Box>
    </Box>
  );
};
