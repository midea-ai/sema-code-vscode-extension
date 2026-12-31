import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { STATUS_ICONS } from '../render/icons.js';
import {
  USAGE_RANGES,
  dateKeyOf,
  formatDateFull,
  formatDateShort,
  formatToolDisplayName,
  formatUpdatedAt,
  formatUsageCount,
  formatUsagePercent,
  formatUsageTokens,
  renderDailySparkline,
  renderProgressBar,
  summarizeUsageRange,
  toDateKey,
} from '../features/usage/usage.js';
import type {
  CliUsageStatsData,
  UsageRange,
  UsageStatsService,
} from '../features/usage/types.js';
import { t, type CliLang } from '../i18n/index.js';
import { truncateEnd } from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';

type UsageTab = 'overview' | 'models' | 'tools' | 'skills';
type UsageView = 'main' | 'confirm_clear';

const TABS: readonly UsageTab[] = ['overview', 'models', 'tools', 'skills'];
const MAX_ROWS = 8;

export interface UsagePanelProps {
  readonly usageService: UsageStatsService;
  readonly terminalWidth: number;
  readonly theme: ThemePalette;
  readonly lang: CliLang;
  readonly onClose: () => void;
}

export const UsagePanel: React.FC<UsagePanelProps> = ({
  usageService,
  terminalWidth,
  theme,
  lang,
  onClose,
}) => {
  const [view, setView] = useState<UsageView>('main');
  const [tab, setTab] = useState<UsageTab>('overview');
  const [range, setRange] = useState<UsageRange>('30d');
  const [mcpOnly, setMcpOnly] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [data, setData] = useState<CliUsageStatsData | null>(null);
  const [todayKey, setTodayKey] = useState(() => toDateKey(new Date()));
  const [message, setMessage] = useState<{
    readonly text: string;
    readonly error?: boolean;
  } | null>(null);

  const loadStats = useCallback(async () => {
    setLoading(true);
    setTodayKey(toDateKey(new Date()));
    try {
      const stats = await usageService.getUsageStats();
      setData(stats);
    } catch (err) {
      setMessage({
        text: err instanceof Error ? err.message : String(err),
        error: true,
      });
    } finally {
      setLoading(false);
    }
  }, [usageService]);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  const summary = useMemo(
    () => (data ? summarizeUsageRange(data, range, todayKey) : null),
    [data, range, todayKey],
  );

  const handleClear = useCallback(async () => {
    setBusy(true);
    try {
      await usageService.clearUsageStats();
      setView('main');
      setMessage({ text: t(lang, 'usage.msg.cleared') });
      await loadStats();
    } catch (err) {
      setView('main');
      setMessage({
        text: err instanceof Error ? err.message : String(err),
        error: true,
      });
    } finally {
      setBusy(false);
    }
  }, [lang, loadStats, usageService]);

  useInput((input, key) => {
    if (busy) return;

    if (view === 'confirm_clear') {
      if (key.escape || input === 'n' || input === 'N') {
        setView('main');
        return;
      }
      if (key.return || input === 'y' || input === 'Y') {
        void handleClear();
      }
      return;
    }

    if (key.escape || input === 'q' || input === 'Q') {
      onClose();
      return;
    }
    if (key.tab || key.rightArrow) {
      setTab((prev) => TABS[(TABS.indexOf(prev) + 1) % TABS.length]);
      return;
    }
    if (key.leftArrow) {
      setTab(
        (prev) => TABS[(TABS.indexOf(prev) - 1 + TABS.length) % TABS.length],
      );
      return;
    }
    if (input === '1') {
      setRange('7d');
      return;
    }
    if (input === '2') {
      setRange('30d');
      return;
    }
    if (input === '3') {
      setRange('1y');
      return;
    }
    if (input === '[') {
      setRange(
        (prev) =>
          USAGE_RANGES[
            (USAGE_RANGES.indexOf(prev) - 1 + USAGE_RANGES.length) %
              USAGE_RANGES.length
          ],
      );
      return;
    }
    if (input === ']') {
      setRange(
        (prev) =>
          USAGE_RANGES[(USAGE_RANGES.indexOf(prev) + 1) % USAGE_RANGES.length],
      );
      return;
    }
    if (input === 'r' || input === 'R') {
      setMessage(null);
      void loadStats();
      return;
    }
    if (input === 'c' || input === 'C') {
      setView('confirm_clear');
      return;
    }
    if (tab === 'tools') {
      if (input === 'm' || input === 'M') {
        setMcpOnly((v) => !v);
        return;
      }
      if (input === 'e' || input === 'E') {
        setShowErrors((v) => !v);
      }
    }
  });

  const innerWidth = Math.max(48, terminalWidth - 6);
  const barWidth = Math.max(10, Math.min(20, Math.floor(innerWidth / 4)));

  const renderOverview = () => {
    if (!summary || !data) return null;
    if (summary.recordedDays === 0) {
      return (
        <Box marginTop={1}>
          <Text color={resolveColor(theme, 'muted')}>
            {t(lang, 'usage.emptyRange')}
          </Text>
        </Box>
      );
    }

    const recentDays = [...summary.days]
      .filter((d) => d.recorded)
      .slice(-MAX_ROWS)
      .reverse();
    const maxDayTokens = Math.max(
      0,
      ...recentDays.map((d) => d.totalTokens),
    );
    const sparkline = renderDailySparkline(
      summary.days.map((d) => d.totalTokens),
      Math.min(36, innerWidth - 18),
    );

    return (
      <Box flexDirection="column" marginTop={1}>
        <Text color={resolveColor(theme, 'primary')} bold>
          {t(lang, 'usage.summaryLine', {
            tokens: formatUsageTokens(summary.totalTokens),
            requests: formatUsageCount(summary.requests),
            sessions: formatUsageCount(summary.sessions),
            days: summary.recordedDays,
          })}
        </Text>
        <Text color={resolveColor(theme, 'muted')}>
          {t(lang, 'usage.tokenBreakdown', {
            hit: formatUsageTokens(summary.tokens.hit),
            miss: formatUsageTokens(summary.tokens.miss),
            output: formatUsageTokens(summary.tokens.output),
          })}
        </Text>
        <Text color={resolveColor(theme, 'accent')}>
          {t(lang, 'usage.dailyTrend')}: {sparkline}
        </Text>
        <Box flexDirection="column" marginTop={1}>
          {recentDays.map((day) => {
            const bar = renderProgressBar(
              day.totalTokens,
              maxDayTokens,
              barWidth,
            );
            const label = formatDateShort(day.dateKey, todayKey).padEnd(8);
            const tok = formatUsageTokens(day.totalTokens).padStart(7);
            const req = `${formatUsageCount(day.requests)} req`;
            return (
              <Text key={day.dateKey} color={resolveColor(theme, 'primary')}>
                {`  ${label} ${bar}  ${tok}  (${req}, ${day.sessions}s)`}
              </Text>
            );
          })}
        </Box>
      </Box>
    );
  };

  const renderModels = () => {
    if (!summary) return null;
    if (summary.models.length === 0) {
      return (
        <Box marginTop={1}>
          <Text color={resolveColor(theme, 'muted')}>
            {t(lang, 'usage.emptyModels')}
          </Text>
        </Box>
      );
    }
    const maxTotal = summary.models[0]?.total ?? 0;
    const nameWidth = Math.max(14, Math.min(28, innerWidth - barWidth - 26));
    return (
      <Box flexDirection="column" marginTop={1}>
        {summary.models.slice(0, MAX_ROWS).map((m) => {
          const name = truncateEnd(m.name, nameWidth).padEnd(nameWidth);
          const bar = renderProgressBar(m.total, maxTotal, barWidth);
          const tok = formatUsageTokens(m.total).padStart(7);
          const req = `${formatUsageCount(m.requests)} req`;
          return (
            <Text key={m.name} color={resolveColor(theme, 'primary')}>
              {`  ${name} ${bar} ${tok}  (${req})`}
            </Text>
          );
        })}
      </Box>
    );
  };

  const renderTools = () => {
    if (!summary) return null;
    if (summary.tools.length === 0) {
      return (
        <Box marginTop={1}>
          <Text color={resolveColor(theme, 'muted')}>
            {t(lang, 'usage.emptyTools')}
          </Text>
        </Box>
      );
    }
    const hasMcp = summary.tools.some((x) => x.name.startsWith('mcp__'));
    const list =
      mcpOnly && hasMcp
        ? summary.tools.filter((x) => x.name.startsWith('mcp__'))
        : summary.tools;
    const totalCalls = list.reduce((acc, x) => acc + x.calls, 0);
    const totalErrors = list.reduce((acc, x) => acc + x.errors, 0);
    const maxCalls = list[0]?.calls ?? 0;
    const nameWidth = Math.max(14, Math.min(26, innerWidth - barWidth - 22));
    const failed = list
      .filter((x) => x.errors > 0)
      .sort((a, b) => b.errors - a.errors);

    return (
      <Box flexDirection="column" marginTop={1}>
        <Text color={resolveColor(theme, 'muted')}>
          {t(lang, 'usage.toolsSummary', {
            kinds: list.length,
            calls: formatUsageCount(totalCalls),
            errors: formatUsageCount(totalErrors),
          })}
          {hasMcp ? `  [${mcpOnly ? 'MCP only' : 'All'} · m]` : ''}
          {totalErrors > 0 ? `  [${showErrors ? 'Hide' : 'Show'} err · e]` : ''}
        </Text>
        {list.slice(0, MAX_ROWS).map((item) => {
          const display = truncateEnd(
            formatToolDisplayName(item.name),
            nameWidth,
          ).padEnd(nameWidth);
          const bar = renderProgressBar(item.calls, maxCalls, barWidth);
          const calls = formatUsageCount(item.calls).padStart(6);
          const errTag = item.errors > 0 ? ` !${item.errors}` : '';
          return (
            <Text key={item.name} color={resolveColor(theme, 'primary')}>
              {`  ${display} ${bar} ${calls}${errTag}`}
            </Text>
          );
        })}
        {showErrors && failed.length > 0 && (
          <Box flexDirection="column" marginTop={1}>
            <Text color={resolveColor(theme, 'warning')} bold>
              {t(lang, 'usage.errorBreakdown')}
            </Text>
            {failed.slice(0, 5).map((item) => (
              <Text key={item.name} color={resolveColor(theme, 'warning')}>
                {`  ${truncateEnd(formatToolDisplayName(item.name), nameWidth).padEnd(nameWidth)}  ${item.errors} / ${item.calls} (${formatUsagePercent(item.errors / item.calls)})`}
              </Text>
            ))}
          </Box>
        )}
      </Box>
    );
  };

  const renderSkills = () => {
    if (!summary) return null;
    if (summary.skills.length === 0) {
      return (
        <Box marginTop={1}>
          <Text color={resolveColor(theme, 'muted')}>
            {t(lang, 'usage.emptySkills')}
          </Text>
        </Box>
      );
    }
    const maxCalls = summary.skills[0]?.calls ?? 0;
    const nameWidth = Math.max(14, Math.min(26, innerWidth - barWidth - 22));
    return (
      <Box flexDirection="column" marginTop={1}>
        {summary.skills.slice(0, MAX_ROWS).map((sk) => {
          const display = truncateEnd(sk.name, nameWidth).padEnd(nameWidth);
          const bar = renderProgressBar(sk.calls, maxCalls, barWidth);
          const calls = formatUsageCount(sk.calls).padStart(6);
          const last = formatDateShort(dateKeyOf(sk.lastAt), todayKey);
          return (
            <Text key={sk.name} color={resolveColor(theme, 'primary')}>
              {`  ${display} ${bar} ${calls}  (${last})`}
            </Text>
          );
        })}
      </Box>
    );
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
          {t(lang, 'usage.title')}
        </Text>
        <Text color={resolveColor(theme, 'muted')} dimColor>
          {view === 'confirm_clear'
            ? t(lang, 'res.hint.confirm')
            : t(lang, 'usage.hint.main')}
        </Text>
      </Box>

      {view === 'main' && (
        <Box justifyContent="space-between" marginTop={1}>
          <Box>
            {TABS.map((item) => {
              const active = item === tab;
              const labelKey =
                item === 'overview'
                  ? 'usage.tab.overview'
                  : item === 'models'
                    ? 'usage.tab.models'
                    : item === 'tools'
                      ? 'usage.tab.tools'
                      : 'usage.tab.skills';
              return (
                <Text
                  key={item}
                  color={resolveColor(theme, active ? 'accent' : 'muted')}
                  bold={active}
                >
                  {active ? `[${STATUS_ICONS.active} ${t(lang, labelKey)}] ` : `[${t(lang, labelKey)}] `}
                </Text>
              );
            })}
          </Box>
          <Box>
            {USAGE_RANGES.map((r, idx) => {
              const active = r === range;
              return (
                <Text
                  key={r}
                  color={resolveColor(theme, active ? 'accent' : 'muted')}
                  bold={active}
                >
                  {`${idx + 1}:${r}${idx < USAGE_RANGES.length - 1 ? ' ' : ''}`}
                </Text>
              );
            })}
          </Box>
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
      ) : view === 'confirm_clear' ? (
        <Box flexDirection="column" marginTop={1}>
          <Text color={resolveColor(theme, 'warning')} bold>
            {t(lang, 'usage.confirmClear')}
          </Text>
          <Text color={resolveColor(theme, 'muted')} dimColor>
            {t(lang, 'res.confirmYesNo')}
          </Text>
        </Box>
      ) : (
        <>
          {tab === 'overview'
            ? renderOverview()
            : tab === 'models'
              ? renderModels()
              : tab === 'tools'
                ? renderTools()
                : renderSkills()}
          {data && (
            <Box marginTop={1}>
              <Text color={resolveColor(theme, 'muted')} dimColor>
                {t(lang, 'usage.footer', {
                  since: data.since ? formatDateFull(data.since) : '-',
                  updatedAt: formatUpdatedAt(data.updatedAt),
                })}
              </Text>
            </Box>
          )}
        </>
      )}
    </Box>
  );
};
