import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { Box, Text, useInput } from 'ink';
import { UI_ICONS } from '../render/icons.js';
import {
  getMemoryEntryCount,
  getMemoryGroup,
  getRuleGroup,
  isExternalReadonly,
  parseMemoryIndex,
} from '../features/rules-memory/rulesMemory.js';
import type {
  CliMemoryInfo,
  CliRuleInfo,
  RulesMemoryManagementService,
} from '../features/rules-memory/types.js';
import { t, type CliLang, type I18nKey } from '../i18n/index.js';
import { openFileInEditor } from '../platform/editor.js';
import { truncateEnd } from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';

const MAX_PREVIEW_LINES = 14;

export type RulesMemoryTab = 'rules' | 'memory';
type PanelView = 'list' | 'detail';

interface ListRow {
  readonly id: string;
  readonly title: string;
  readonly badge: string;
  readonly readonly: boolean;
  readonly subtitle: string;
  readonly filePath?: string;
  readonly content?: string;
  readonly createIfMissing?: boolean;
  readonly memoryEntries?: ReturnType<typeof parseMemoryIndex>;
}

export interface RulesMemoryPanelProps {
  readonly service: RulesMemoryManagementService;
  readonly initialTab: RulesMemoryTab;
  readonly workingDir: string;
  readonly semaRootDir: string;
  readonly terminalWidth: number;
  readonly theme: ThemePalette;
  readonly lang: CliLang;
  readonly onRepaint?: () => void;
  readonly onClose: () => void;
}

export const RulesMemoryPanel: React.FC<RulesMemoryPanelProps> = ({
  service,
  initialTab,
  workingDir,
  semaRootDir,
  terminalWidth,
  theme,
  lang,
  onRepaint,
  onClose,
}) => {
  const [tab, setTab] = useState<RulesMemoryTab>(initialTab);
  const [view, setView] = useState<PanelView>('list');
  const [loading, setLoading] = useState(true);
  const [rules, setRules] = useState<readonly CliRuleInfo[]>([]);
  const [memories, setMemories] = useState<readonly CliMemoryInfo[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [message, setMessage] = useState<{
    readonly text: string;
    readonly error?: boolean;
  } | null>(null);

  useEffect(() => {
    setTab(initialTab);
    setView('list');
    setSelectedIndex(0);
  }, [initialTab]);

  const loadAll = useCallback(
    async (refresh = false) => {
      setLoading(true);
      try {
        const [r, m] = await Promise.all([
          service.getRuleInfo(refresh),
          service.getMemoryInfo(refresh),
        ]);
        setRules(r);
        setMemories(m);
      } catch (err) {
        setMessage({
          text: err instanceof Error ? err.message : String(err),
          error: true,
        });
      } finally {
        setLoading(false);
      }
    },
    [service],
  );

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  const rows = useMemo<readonly ListRow[]>(() => {
    if (tab === 'rules') {
      const out: ListRow[] = rules.map((item, idx) => {
        const group = getRuleGroup(item);
        const scopeLabel = t(lang, `res.scope.${group}` as I18nKey);
        const readonly = isExternalReadonly(item.from);
        const name = item.filePath ? basename(item.filePath) : 'AGENTS.md';
        const firstLine =
          item.prompt
            .split(/\r?\n/)
            .map((l) => l.trim())
            .find(Boolean) ?? '';
        return {
          id: `rule-${idx}`,
          title: name,
          badge: readonly && item.from ? `${scopeLabel}/${item.from}` : scopeLabel,
          readonly,
          subtitle: item.filePath || firstLine,
          filePath: item.filePath,
          content: item.prompt,
        };
      });

      const hasProject = rules.some((r) => getRuleGroup(r) === 'project');
      const hasUser = rules.some((r) => getRuleGroup(r) === 'user');
      if (!hasProject) {
        out.push({
          id: 'create-project-rule',
          title: `+ ${t(lang, 'rulesMemory.createProjectRule')}`,
          badge: t(lang, 'res.scope.project'),
          readonly: false,
          subtitle: join(workingDir, 'AGENTS.md'),
          filePath: join(workingDir, 'AGENTS.md'),
          createIfMissing: true,
        });
      }
      if (!hasUser) {
        out.push({
          id: 'create-user-rule',
          title: `+ ${t(lang, 'rulesMemory.createUserRule')}`,
          badge: t(lang, 'res.scope.user'),
          readonly: false,
          subtitle: join(semaRootDir, 'AGENTS.md'),
          filePath: join(semaRootDir, 'AGENTS.md'),
          createIfMissing: true,
        });
      }
      return out;
    }

    return memories.map((item, idx) => {
      const group = getMemoryGroup(item);
      const scopeLabel = t(lang, `res.scope.${group}` as I18nKey);
      const readonly = isExternalReadonly(item.from);
      const count = getMemoryEntryCount(item);
      const entries = parseMemoryIndex(item.prompt, item.filePath);
      return {
        id: `memory-${idx}`,
        title: item.filePath ? basename(item.filePath) : 'MEMORY.md',
        badge: readonly && item.from ? `${scopeLabel}/${item.from}` : scopeLabel,
        readonly,
        subtitle: `${t(lang, 'rulesMemory.memory.entries', { count })}${item.filePath ? ` · ${item.filePath}` : ''}`,
        filePath: item.filePath,
        content: item.prompt,
        memoryEntries: entries,
      };
    });
  }, [lang, memories, rules, semaRootDir, tab, workingDir]);

  useEffect(() => {
    if (selectedIndex >= rows.length) {
      setSelectedIndex(Math.max(0, rows.length - 1));
    }
  }, [rows.length, selectedIndex]);

  const selected = rows[selectedIndex] ?? null;

  const handleOpenEditor = useCallback(
    (row: ListRow) => {
      if (!row.filePath) {
        setMessage({ text: t(lang, 'res.noFilePath'), error: true });
        return;
      }
      try {
        if (row.createIfMissing && !existsSync(row.filePath)) {
          mkdirSync(dirname(row.filePath), { recursive: true });
          writeFileSync(row.filePath, '# AGENTS.md\n\n', 'utf8');
        }
      } catch (err) {
        setMessage({
          text: err instanceof Error ? err.message : String(err),
          error: true,
        });
        return;
      }
      const res = openFileInEditor(row.filePath, {
        onAfterClose: () => onRepaint?.(),
      });
      if (res.ok) {
        setMessage({ text: t(lang, 'res.editorOpened', { editor: res.editor }) });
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

    if (key.escape) {
      onClose();
      return;
    }
    if (key.tab || key.leftArrow || key.rightArrow) {
      setTab((prev) => (prev === 'rules' ? 'memory' : 'rules'));
      setSelectedIndex(0);
      setMessage(null);
      return;
    }
    if (key.upArrow) {
      setSelectedIndex((i) => Math.max(0, i - 1));
      return;
    }
    if (key.downArrow) {
      setSelectedIndex((i) => Math.min(Math.max(0, rows.length - 1), i + 1));
      return;
    }
    if (input === 'r' || input === 'R') {
      setMessage({ text: t(lang, 'res.refreshed') });
      void loadAll(true);
      return;
    }
    if (!selected) return;
    if (input === 'e' || input === 'E') {
      handleOpenEditor(selected);
      return;
    }
    if (key.return) {
      if (selected.createIfMissing) {
        handleOpenEditor(selected);
      } else {
        setView('detail');
      }
    }
  });

  const innerWidth = Math.max(40, terminalWidth - 6);
  const previewLines = useMemo(() => {
    if (!selected?.content) return [];
    return selected.content.split(/\r?\n/);
  }, [selected?.content]);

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
          {t(lang, 'rulesMemory.title')}
        </Text>
        <Text>
          <Text
            bold={tab === 'rules'}
            color={
              tab === 'rules'
                ? resolveColor(theme, 'accent')
                : resolveColor(theme, 'muted')
            }
          >
            {tab === 'rules' ? `[${t(lang, 'rulesMemory.tab.rules')}]` : t(lang, 'rulesMemory.tab.rules')}
          </Text>
          <Text color={resolveColor(theme, 'muted')}> · </Text>
          <Text
            bold={tab === 'memory'}
            color={
              tab === 'memory'
                ? resolveColor(theme, 'accent')
                : resolveColor(theme, 'muted')
            }
          >
            {tab === 'memory' ? `[${t(lang, 'rulesMemory.tab.memory')}]` : t(lang, 'rulesMemory.tab.memory')}
          </Text>
        </Text>
      </Box>

      {loading && (
        <Box marginTop={1}>
          <Text color={resolveColor(theme, 'muted')}>
            {t(lang, 'common.loading')}
          </Text>
        </Box>
      )}

      {!loading && view === 'list' && (
        <Box flexDirection="column" marginTop={1}>
          {rows.length === 0 ? (
            <Text color={resolveColor(theme, 'muted')}>
              {tab === 'rules'
                ? t(lang, 'rulesMemory.rules.empty')
                : t(lang, 'rulesMemory.memory.empty')}
            </Text>
          ) : (
            rows.map((row, idx) => {
              const isSelected = idx === selectedIndex;
              return (
                <Text key={row.id} wrap="truncate-end">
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
                  <Text bold={isSelected}>{row.title}</Text>
                  <Text color={resolveColor(theme, 'muted')}>
                    {' '}
                    [{row.badge}]
                    {row.readonly ? ` (${t(lang, 'res.readonly')})` : ''} —{' '}
                    {truncateEnd(
                      row.subtitle,
                      Math.max(16, innerWidth - row.title.length - 24),
                    )}
                  </Text>
                </Text>
              );
            })
          )}
        </Box>
      )}

      {!loading && view === 'detail' && selected && (
        <Box flexDirection="column" marginTop={1}>
          <Text bold>
            {selected.title} [{selected.badge}]
          </Text>
          {selected.filePath && (
            <Text color={resolveColor(theme, 'muted')} wrap="truncate-end">
              {truncateEnd(selected.filePath, innerWidth)}
            </Text>
          )}
          <Box flexDirection="column" marginTop={1}>
            {selected.memoryEntries && selected.memoryEntries.length > 0 ? (
              selected.memoryEntries.slice(0, MAX_PREVIEW_LINES).map((entry, i) => (
                <Text key={i} wrap="truncate-end">
                  <Text color={resolveColor(theme, 'accent')}>• {entry.title}</Text>
                  {entry.hook ? (
                    <Text color={resolveColor(theme, 'muted')}>
                      {' '}
                      — {truncateEnd(entry.hook, Math.max(16, innerWidth - entry.title.length - 6))}
                    </Text>
                  ) : null}
                </Text>
              ))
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
            ? t(lang, 'rulesMemory.detail.footer')
            : t(lang, 'rulesMemory.footer.list')}
        </Text>
      </Box>
    </Box>
  );
};
