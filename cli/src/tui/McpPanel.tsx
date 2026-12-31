import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { STATUS_ICONS, UI_ICONS } from '../render/icons.js';
import {
  getMcpActions,
  getMcpToolCounts,
  normalizeMcpGroupScope,
  sortMcpServers,
  validateAndBuildMcpConfig,
} from '../features/mcp/mcp.js';
import type {
  CliMcpServerInfo,
  CliMcpTransport,
  McpManagementService,
} from '../features/mcp/types.js';
import { t, type CliLang, type I18nKey } from '../i18n/index.js';
import { openFileInEditor } from '../platform/editor.js';
import { truncateEnd } from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';

const MAX_VISIBLE = 8;
const TRANSPORTS: readonly CliMcpTransport[] = ['stdio', 'sse', 'http'];
const SCOPES: readonly ('project' | 'user')[] = ['project', 'user'];

type McpView = 'list' | 'detail' | 'add' | 'confirm_delete';

interface FormState {
  name: string;
  transport: CliMcpTransport;
  scope: 'project' | 'user';
  command: string;
  argsText: string;
  url: string;
  description: string;
}

const INITIAL_FORM: FormState = {
  name: '',
  transport: 'stdio',
  scope: 'project',
  command: '',
  argsText: '',
  url: '',
  description: '',
};

type FormFieldKey =
  | 'name'
  | 'transport'
  | 'scope'
  | 'command'
  | 'argsText'
  | 'url'
  | 'description';

export interface McpPanelProps {
  readonly mcpService: McpManagementService;
  readonly terminalWidth: number;
  readonly theme: ThemePalette;
  readonly lang: CliLang;
  readonly onRepaint?: () => void;
  readonly onClose: () => void;
}

function statusBadge(
  status: CliMcpServerInfo['connectStatus'],
  theme: ThemePalette,
  lang: CliLang,
): { glyph: string; label: string; color: string | undefined } {
  switch (status) {
    case 'connected':
      return {
        glyph: STATUS_ICONS.active,
        label: t(lang, 'mcp.status.connected'),
        color: resolveColor(theme, 'success'),
      };
    case 'connecting':
      return {
        glyph: STATUS_ICONS.connecting,
        label: t(lang, 'mcp.status.connecting'),
        color: resolveColor(theme, 'warning'),
      };
    case 'error':
      return {
        glyph: STATUS_ICONS.errorAlt,
        label: t(lang, 'mcp.status.error'),
        color: resolveColor(theme, 'error'),
      };
    default:
      return {
        glyph: STATUS_ICONS.inactive,
        label: t(lang, 'mcp.status.disconnected'),
        color: resolveColor(theme, 'muted'),
      };
  }
}

export const McpPanel: React.FC<McpPanelProps> = ({
  mcpService,
  terminalWidth,
  theme,
  lang,
  onRepaint,
  onClose,
}) => {
  const [view, setView] = useState<McpView>('list');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [servers, setServers] = useState<readonly CliMcpServerInfo[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [message, setMessage] = useState<{
    readonly text: string;
    readonly error?: boolean;
  } | null>(null);
  const [form, setForm] = useState<FormState>(INITIAL_FORM);
  const [fieldIdx, setFieldIdx] = useState(0);

  const sortedServers = useMemo(() => sortMcpServers(servers), [servers]);
  const selected = sortedServers[selectedIndex] ?? null;

  const formFields = useMemo<readonly FormFieldKey[]>(
    () =>
      form.transport === 'stdio'
        ? ['name', 'transport', 'scope', 'command', 'argsText', 'description']
        : ['name', 'transport', 'scope', 'url', 'description'],
    [form.transport],
  );

  const loadServers = useCallback(
    async (refresh = false) => {
      setLoading(true);
      try {
        const list = refresh
          ? await mcpService.refreshMCPServerInfo()
          : await mcpService.getMCPServerInfo();
        setServers(list);
      } catch (err) {
        setMessage({
          text: err instanceof Error ? err.message : String(err),
          error: true,
        });
      } finally {
        setLoading(false);
      }
    },
    [mcpService],
  );

  useEffect(() => {
    void loadServers(false);
  }, [loadServers]);

  useEffect(() => {
    if (!mcpService.onMCPServerStatus) return;
    return mcpService.onMCPServerStatus((updated) => {
      setServers((prev) => {
        const idx = prev.findIndex(
          (item) => item.config.name === updated.config.name,
        );
        if (idx === -1) return [...prev, updated];
        const next = [...prev];
        next[idx] = updated;
        return next;
      });
    });
  }, [mcpService]);

  useEffect(() => {
    if (selectedIndex >= sortedServers.length) {
      setSelectedIndex(Math.max(0, sortedServers.length - 1));
    }
  }, [selectedIndex, sortedServers.length]);

  useEffect(() => {
    if (fieldIdx >= formFields.length) {
      setFieldIdx(Math.max(0, formFields.length - 1));
    }
  }, [fieldIdx, formFields.length]);

  const handleToggle = useCallback(
    async (server: CliMcpServerInfo) => {
      const actions = getMcpActions(server.scope ?? server.config.scope);
      if (!actions.canToggle) {
        setMessage({ text: t(lang, 'mcp.msg.readonly'), error: true });
        return;
      }
      setBusy(true);
      try {
        const nextList = server.status
          ? await mcpService.disableMCPServer(server.config.name)
          : await mcpService.enableMCPServer(server.config.name);
        setServers(nextList);
        setMessage({
          text: t(lang, 'mcp.msg.toggled', {
            name: server.config.name,
            action: t(lang, server.status ? 'res.disabled' : 'res.enabled'),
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
    [lang, mcpService],
  );

  const handleReconnect = useCallback(
    async (server: CliMcpServerInfo) => {
      if (!server.status) {
        setMessage({ text: t(lang, 'mcp.msg.reconnectDisabled'), error: true });
        return;
      }
      setBusy(true);
      try {
        const nextList = await mcpService.reconnectMCPServer(server.config.name);
        setServers(nextList);
        setMessage({
          text: t(lang, 'mcp.msg.reconnected', { name: server.config.name }),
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
    [lang, mcpService],
  );

  const handleRemove = useCallback(
    async (server: CliMcpServerInfo) => {
      setBusy(true);
      try {
        const nextList = await mcpService.removeMCPServer(server.config.name);
        setServers(nextList);
        setView('list');
        setMessage({
          text: t(lang, 'mcp.msg.removed', { name: server.config.name }),
        });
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
    [lang, mcpService],
  );

  const handleEditFile = useCallback(
    (server: CliMcpServerInfo) => {
      if (!server.filePath) {
        setMessage({ text: t(lang, 'res.noFilePath'), error: true });
        return;
      }
      const res = openFileInEditor(server.filePath, {
        onAfterClose: () => onRepaint?.(),
      });
      if (res.ok) {
        setMessage({ text: t(lang, 'res.editorOpened', { editor: res.editor }) });
        void loadServers(true);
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
    [lang, loadServers, onRepaint],
  );

  const handleSubmitForm = useCallback(async () => {
    const validated = validateAndBuildMcpConfig(form);
    if (!validated.ok) {
      setMessage({ text: t(lang, validated.errorKey), error: true });
      return;
    }
    setBusy(true);
    try {
      const nextList = await mcpService.addMCPServer(validated.config);
      setServers(nextList);
      setForm(INITIAL_FORM);
      setFieldIdx(0);
      setView('list');
      setMessage({
        text: t(lang, 'mcp.msg.added', { name: validated.config.name }),
      });
    } catch (err) {
      setMessage({
        text: err instanceof Error ? err.message : String(err),
        error: true,
      });
    } finally {
      setBusy(false);
    }
  }, [form, lang, mcpService]);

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
        setFieldIdx((i) => (i + 1) % formFields.length);
        return;
      }
      const field = formFields[fieldIdx];
      if (!field) return;

      if (field === 'transport' && (key.leftArrow || key.rightArrow || input === ' ')) {
        const cur = TRANSPORTS.indexOf(form.transport);
        const delta = key.leftArrow ? -1 : 1;
        const next = TRANSPORTS[(cur + delta + TRANSPORTS.length) % TRANSPORTS.length]!;
        setForm((prev) => ({ ...prev, transport: next }));
        return;
      }
      if (field === 'scope' && (key.leftArrow || key.rightArrow || input === ' ')) {
        const cur = SCOPES.indexOf(form.scope);
        const next = SCOPES[(cur + 1) % SCOPES.length]!;
        setForm((prev) => ({ ...prev, scope: next }));
        return;
      }
      if (key.return) {
        void handleSubmitForm();
        return;
      }
      if (field === 'transport' || field === 'scope') return;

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
      if (!selected) return;
      if (input === ' ') {
        void handleToggle(selected);
        return;
      }
      if (input === 'c' || input === 'C') {
        void handleReconnect(selected);
        return;
      }
      if (input === 'e' || input === 'E') {
        handleEditFile(selected);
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
      setSelectedIndex((i) => Math.min(Math.max(0, sortedServers.length - 1), i + 1));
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
      void loadServers(true);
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
    if (input === 'c' || input === 'C') {
      void handleReconnect(selected);
      return;
    }
    if (input === 'd' || input === 'D') {
      const actions = getMcpActions(selected.scope ?? selected.config.scope);
      if (!actions.canDelete) {
        setMessage({ text: t(lang, 'mcp.msg.readonly'), error: true });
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
      Math.max(0, sortedServers.length - MAX_VISIBLE),
    ),
  );
  const visibleServers = sortedServers.slice(
    windowStart,
    windowStart + MAX_VISIBLE,
  );

  const renderFieldLabel = (keyName: FormFieldKey): string => {
    const map: Record<FormFieldKey, I18nKey> = {
      name: 'mcp.form.name',
      transport: 'mcp.form.transport',
      scope: 'mcp.form.scope',
      command: 'mcp.form.command',
      argsText: 'mcp.form.args',
      url: 'mcp.form.url',
      description: 'mcp.form.description',
    };
    return t(lang, map[keyName]);
  };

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
          ? t(lang, 'mcp.form.title')
          : view === 'detail' && selected
            ? t(lang, 'mcp.detail.title', { name: selected.config.name })
            : `${t(lang, 'mcp.title')} (${sortedServers.length})`}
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
          {sortedServers.length === 0 ? (
            <Text color={resolveColor(theme, 'muted')}>
              {t(lang, 'mcp.empty')}
            </Text>
          ) : (
            visibleServers.map((srv, idx) => {
              const absIdx = windowStart + idx;
              const isSelected = absIdx === selectedIndex;
              const group = normalizeMcpGroupScope(srv.scope ?? srv.config.scope);
              const scopeLabel = t(lang, `res.scope.${group}` as I18nKey);
              const badge = statusBadge(srv.connectStatus, theme, lang);
              const counts = getMcpToolCounts(srv);
              const toolsLabel = t(lang, 'mcp.toolsCount', {
                enabled: counts.enabled,
                total: counts.total,
              });
              const statusTag = srv.status ? badge.label : t(lang, 'res.disabled');
              return (
                <Text key={`${group}:${srv.config.name}`} wrap="truncate-end">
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
                  <Text color={srv.status ? badge.color : resolveColor(theme, 'muted')}>
                    {srv.status ? badge.glyph : STATUS_ICONS.inactive}{' '}
                  </Text>
                  <Text bold={isSelected} dimColor={!srv.status}>
                    {srv.config.name}
                  </Text>
                  <Text color={resolveColor(theme, 'muted')}>
                    {' '}
                    [{scopeLabel}] · {srv.config.transport} · {statusTag} · {toolsLabel}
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
            {t(lang, 'mcp.detail.scope', {
              scope: t(
                lang,
                `res.scope.${normalizeMcpGroupScope(selected.scope ?? selected.config.scope)}` as I18nKey,
              ),
            })}{' '}
            ·{' '}
            {t(lang, 'mcp.detail.transport', {
              transport: selected.config.transport,
            })}{' '}
            ·{' '}
            {t(lang, 'mcp.detail.status', {
              status: selected.status
                ? statusBadge(selected.connectStatus, theme, lang).label
                : t(lang, 'res.disabled'),
            })}
          </Text>
          {selected.config.command && (
            <Text color={resolveColor(theme, 'muted')} wrap="truncate-end">
              {truncateEnd(
                t(lang, 'mcp.detail.command', {
                  command: [
                    selected.config.command,
                    ...(selected.config.args ?? []),
                  ].join(' '),
                }),
                innerWidth,
              )}
            </Text>
          )}
          {selected.config.url && (
            <Text color={resolveColor(theme, 'muted')} wrap="truncate-end">
              {truncateEnd(
                t(lang, 'mcp.detail.url', { url: selected.config.url }),
                innerWidth,
              )}
            </Text>
          )}
          {selected.error && (
            <Text color={resolveColor(theme, 'error')}>
              {truncateEnd(
                t(lang, 'mcp.detail.error', { error: selected.error }),
                innerWidth,
              )}
            </Text>
          )}
          <Box flexDirection="column" marginTop={1}>
            <Text bold>
              {t(lang, 'mcp.detail.toolsHeader', getMcpToolCounts(selected))}
            </Text>
            {selected.tools.length === 0 ? (
              <Text color={resolveColor(theme, 'muted')}>
                {t(lang, 'mcp.detail.noTools')}
              </Text>
            ) : (
              selected.tools.slice(0, 10).map((tool) => (
                <Text
                  key={tool.name}
                  color={resolveColor(theme, 'muted')}
                  wrap="truncate-end"
                >
                  {'  '}• {tool.name}
                  {tool.description
                    ? ` — ${truncateEnd(tool.description, Math.max(20, innerWidth - tool.name.length - 8))}`
                    : ''}
                </Text>
              ))
            )}
            {selected.tools.length > 10 && (
              <Text color={resolveColor(theme, 'muted')}>
                {'  '}… +{selected.tools.length - 10}
              </Text>
            )}
          </Box>
        </Box>
      )}

      {view === 'add' && (
        <Box flexDirection="column" marginTop={1}>
          {formFields.map((keyName, idx) => {
            const active = idx === fieldIdx;
            const rawVal = form[keyName];
            const displayVal =
              keyName === 'scope'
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
            {t(lang, 'res.confirmDelete', { name: selected.config.name })}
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
            ? t(lang, 'mcp.form.footer')
            : view === 'detail'
              ? t(lang, 'mcp.detail.footer')
              : t(lang, 'mcp.footer.list')}
        </Text>
      </Box>
    </Box>
  );
};
