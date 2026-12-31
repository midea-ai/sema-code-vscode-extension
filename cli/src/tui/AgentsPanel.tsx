import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { UI_ICONS } from '../render/icons.js';
import {
  getAgentActions,
  normalizeAgentGroupScope,
  sortAgents,
  validateAndBuildAgentInput,
} from '../features/agents/agents.js';
import type {
  AgentsManagementService,
  CliAgentInfo,
} from '../features/agents/types.js';
import { t, type CliLang, type I18nKey } from '../i18n/index.js';
import { openFileInEditor } from '../platform/editor.js';
import { truncateEnd } from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';

const MAX_VISIBLE = 8;
const MAX_PREVIEW_LINES = 10;
const SCOPES: readonly ('project' | 'user')[] = ['project', 'user'];

type AgentsView = 'list' | 'detail' | 'add' | 'confirm_delete';

interface FormState {
  name: string;
  description: string;
  locate: 'project' | 'user';
  model: string;
  toolsText: string;
  prompt: string;
}

const INITIAL_FORM: FormState = {
  name: '',
  description: '',
  locate: 'project',
  model: 'main',
  toolsText: '*',
  prompt: '',
};

const FORM_FIELDS: readonly (keyof FormState)[] = [
  'name',
  'description',
  'locate',
  'model',
  'toolsText',
  'prompt',
];

export interface AgentsPanelProps {
  readonly agentsService: AgentsManagementService;
  readonly terminalWidth: number;
  readonly theme: ThemePalette;
  readonly lang: CliLang;
  readonly onRepaint?: () => void;
  readonly onClose: () => void;
}

export const AgentsPanel: React.FC<AgentsPanelProps> = ({
  agentsService,
  terminalWidth,
  theme,
  lang,
  onRepaint,
  onClose,
}) => {
  const [view, setView] = useState<AgentsView>('list');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [agents, setAgents] = useState<readonly CliAgentInfo[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [message, setMessage] = useState<{
    readonly text: string;
    readonly error?: boolean;
  } | null>(null);
  const [form, setForm] = useState<FormState>(INITIAL_FORM);
  const [fieldIdx, setFieldIdx] = useState(0);

  const sortedAgents = useMemo(() => sortAgents(agents), [agents]);
  const selected = sortedAgents[selectedIndex] ?? null;

  const loadAgents = useCallback(
    async (refresh = false) => {
      setLoading(true);
      try {
        const list = await agentsService.getAgentsInfo(refresh);
        setAgents(list);
      } catch (err) {
        setMessage({
          text: err instanceof Error ? err.message : String(err),
          error: true,
        });
      } finally {
        setLoading(false);
      }
    },
    [agentsService],
  );

  useEffect(() => {
    void loadAgents(false);
  }, [loadAgents]);

  useEffect(() => {
    if (selectedIndex >= sortedAgents.length) {
      setSelectedIndex(Math.max(0, sortedAgents.length - 1));
    }
  }, [selectedIndex, sortedAgents.length]);

  const handleSubmitForm = useCallback(async () => {
    const validated = validateAndBuildAgentInput(form);
    if (!validated.ok) {
      setMessage({ text: t(lang, validated.errorKey), error: true });
      return;
    }
    setBusy(true);
    try {
      const nextList = await agentsService.addAgent(validated.agent);
      setAgents(nextList);
      setForm(INITIAL_FORM);
      setFieldIdx(0);
      setView('list');
      setMessage({
        text: t(lang, 'agents.msg.added', { name: validated.agent.name }),
      });
    } catch (err) {
      setMessage({
        text: err instanceof Error ? err.message : String(err),
        error: true,
      });
    } finally {
      setBusy(false);
    }
  }, [agentsService, form, lang]);

  const handleRemove = useCallback(
    async (agent: CliAgentInfo) => {
      setBusy(true);
      try {
        const nextList = await agentsService.removeAgent(agent.name);
        setAgents(nextList);
        setView('list');
        setMessage({ text: t(lang, 'agents.msg.removed', { name: agent.name }) });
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
    [agentsService, lang],
  );

  const handleOpenEditor = useCallback(
    (agent: CliAgentInfo) => {
      if (!agent.filePath) {
        setMessage({ text: t(lang, 'res.noFilePath'), error: true });
        return;
      }
      const res = openFileInEditor(agent.filePath, {
        onAfterClose: () => onRepaint?.(),
      });
      if (res.ok) {
        setMessage({ text: t(lang, 'res.editorOpened', { editor: res.editor }) });
        void loadAgents(true);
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
    [lang, loadAgents, onRepaint],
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
      setSelectedIndex((i) => Math.min(Math.max(0, sortedAgents.length - 1), i + 1));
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
      void loadAgents(true);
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
      const actions = getAgentActions(selected.locate, selected.filePath);
      if (!actions.canDelete) {
        setMessage({ text: t(lang, 'agents.msg.readonly'), error: true });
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
      Math.max(0, sortedAgents.length - MAX_VISIBLE),
    ),
  );
  const visible = sortedAgents.slice(windowStart, windowStart + MAX_VISIBLE);

  const renderFieldLabel = (keyName: keyof FormState): string => {
    const map: Record<keyof FormState, I18nKey> = {
      name: 'agents.form.name',
      description: 'agents.form.description',
      locate: 'agents.form.scope',
      model: 'agents.form.model',
      toolsText: 'agents.form.tools',
      prompt: 'agents.form.prompt',
    };
    return t(lang, map[keyName]);
  };

  const formatTools = (tools: readonly string[] | '*'): string => {
    if (tools === '*') return t(lang, 'agents.toolsAll');
    return tools.join(', ') || '-';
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
          ? t(lang, 'agents.form.title')
          : view === 'detail' && selected
            ? t(lang, 'agents.detail.title', { name: selected.name })
            : `${t(lang, 'agents.title')} (${sortedAgents.length})`}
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
          {sortedAgents.length === 0 ? (
            <Text color={resolveColor(theme, 'muted')}>
              {t(lang, 'agents.empty')}
            </Text>
          ) : (
            visible.map((agent, idx) => {
              const absIdx = windowStart + idx;
              const isSelected = absIdx === selectedIndex;
              const group = normalizeAgentGroupScope(agent.locate);
              const scopeLabel = t(lang, `res.scope.${group}` as I18nKey);
              const desc = agent.description || t(lang, 'res.noDesc');
              return (
                <Text key={`${group}:${agent.name}`} wrap="truncate-end">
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
                  <Text bold={isSelected}>{agent.name}</Text>
                  <Text color={resolveColor(theme, 'muted')}>
                    {' '}
                    [{scopeLabel}]
                    {agent.model ? ` · ${agent.model}` : ''} —{' '}
                    {truncateEnd(desc, Math.max(16, innerWidth - agent.name.length - 24))}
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
            {t(lang, 'agents.detail.model', { model: selected.model || 'main' })}{' '}
            ·{' '}
            {t(
              lang,
              `res.scope.${normalizeAgentGroupScope(selected.locate)}` as I18nKey,
            )}
          </Text>
          <Text color={resolveColor(theme, 'muted')} wrap="truncate-end">
            {truncateEnd(
              t(lang, 'agents.detail.tools', { tools: formatTools(selected.tools) }),
              innerWidth,
            )}
          </Text>
          <Box marginTop={1}>
            <Text>{selected.description || t(lang, 'res.noDesc')}</Text>
          </Box>
          <Box flexDirection="column" marginTop={1}>
            {selected.private || previewLines.length === 0 ? (
              <Text color={resolveColor(theme, 'muted')}>
                {t(lang, 'agents.detail.private')}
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
          {view === 'add'
            ? t(lang, 'agents.form.footer')
            : view === 'detail'
              ? t(lang, 'agents.detail.footer')
              : t(lang, 'agents.footer.list')}
        </Text>
      </Box>
    </Box>
  );
};
