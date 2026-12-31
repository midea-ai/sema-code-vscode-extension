import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { STATUS_ICONS } from '../render/icons.js';
import {
  buildMarketplacePluginRows,
  formatMarketplaceSource,
  getPluginActions,
  sortInstalledPlugins,
  sortMarketplaces,
  summarizePluginComponents,
  validateMarketplaceInput,
} from '../features/plugins/plugins.js';
import {
  RECOMMENDED_PLUGIN_MARKET_REPO,
  type CliInstallPluginScope,
  type CliMarketplaceInfo,
  type CliMarketplacePluginsInfo,
  type CliPluginInfo,
  type PluginsManagementService,
} from '../features/plugins/types.js';
import { t, type CliLang, type I18nKey } from '../i18n/index.js';
import { truncateEnd } from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';

const MAX_VISIBLE = 8;

type PluginsTab = 'installed' | 'market';
type PluginsView =
  | 'main'
  | 'detail'
  | 'add_market'
  | 'manage_markets'
  | 'confirm_uninstall'
  | 'confirm_remove_market';

interface AddMarketForm {
  sourceType: 'github' | 'directory';
  value: string;
}

export interface PluginsPanelProps {
  readonly pluginsService: PluginsManagementService;
  readonly terminalWidth: number;
  readonly theme: ThemePalette;
  readonly lang: CliLang;
  readonly onSlashSuggestionsChanged?: () => void;
  readonly onClose: () => void;
}

export const PluginsPanel: React.FC<PluginsPanelProps> = ({
  pluginsService,
  terminalWidth,
  theme,
  lang,
  onSlashSuggestionsChanged,
  onClose,
}) => {
  const [tab, setTab] = useState<PluginsTab>('installed');
  const [view, setView] = useState<PluginsView>('main');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState<CliMarketplacePluginsInfo>({
    marketplaces: [],
    plugins: [],
  });
  const [installScope, setInstallScope] =
    useState<CliInstallPluginScope>('project');
  const [installedIdx, setInstalledIdx] = useState(0);
  const [marketRowIdx, setMarketRowIdx] = useState(0);
  const [marketManageIdx, setMarketManageIdx] = useState(0);
  const [addForm, setAddForm] = useState<AddMarketForm>({
    sourceType: 'github',
    value: '',
  });
  const [addFieldIdx, setAddFieldIdx] = useState(0);
  const [message, setMessage] = useState<{
    readonly text: string;
    readonly error?: boolean;
  } | null>(null);

  const installedPlugins = useMemo(
    () => sortInstalledPlugins(info.plugins),
    [info.plugins],
  );
  const marketplaces = useMemo(
    () => sortMarketplaces(info.marketplaces),
    [info.marketplaces],
  );
  const marketRows = useMemo(
    () => buildMarketplacePluginRows(info.marketplaces, info.plugins),
    [info.marketplaces, info.plugins],
  );

  const selectedInstalled: CliPluginInfo | null =
    installedPlugins[installedIdx] ?? null;
  const selectedMarketRow = marketRows[marketRowIdx] ?? null;
  const selectedMarketplace: CliMarketplaceInfo | null =
    marketplaces[marketManageIdx] ?? null;

  const loadInfo = useCallback(
    async (refresh = false) => {
      setLoading(true);
      try {
        const data = refresh
          ? await pluginsService.refreshMarketplacePluginsInfo()
          : await pluginsService.getMarketplacePluginsInfo();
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
    [pluginsService],
  );

  useEffect(() => {
    void loadInfo(false);
  }, [loadInfo]);

  useEffect(() => {
    if (installedIdx >= installedPlugins.length) {
      setInstalledIdx(Math.max(0, installedPlugins.length - 1));
    }
  }, [installedIdx, installedPlugins.length]);

  useEffect(() => {
    if (marketRowIdx >= marketRows.length) {
      setMarketRowIdx(Math.max(0, marketRows.length - 1));
    }
  }, [marketRowIdx, marketRows.length]);

  useEffect(() => {
    if (marketManageIdx >= marketplaces.length) {
      setMarketManageIdx(Math.max(0, marketplaces.length - 1));
    }
  }, [marketManageIdx, marketplaces.length]);

  const runMutation = useCallback(
    async (
      action: () => Promise<CliMarketplacePluginsInfo>,
      successText: string,
      refreshSlash = false,
    ) => {
      setBusy(true);
      try {
        const next = await action();
        setInfo(next);
        if (refreshSlash) {
          onSlashSuggestionsChanged?.();
        }
        setMessage({ text: successText });
      } catch (err) {
        setMessage({
          text: err instanceof Error ? err.message : String(err),
          error: true,
        });
      } finally {
        setBusy(false);
      }
    },
    [onSlashSuggestionsChanged],
  );

  const handleToggleInstalled = useCallback(
    (plugin: CliPluginInfo) => {
      void runMutation(
        () =>
          plugin.status
            ? pluginsService.disablePlugin(
                plugin.name,
                plugin.marketplace,
                plugin.scope,
              )
            : pluginsService.enablePlugin(
                plugin.name,
                plugin.marketplace,
                plugin.scope,
              ),
        t(lang, 'plugins.msg.toggled', {
          name: `${plugin.name}@${plugin.marketplace}`,
          action: t(lang, plugin.status ? 'res.disabled' : 'res.enabled'),
        }),
        true,
      );
    },
    [lang, pluginsService, runMutation],
  );

  const handleUpdateInstalled = useCallback(
    (plugin: CliPluginInfo) => {
      const actions = getPluginActions(plugin);
      if (!actions.canUpdate) {
        setMessage({ text: t(lang, 'plugins.msg.readonlyScope'), error: true });
        return;
      }
      void runMutation(
        () =>
          pluginsService.updatePlugin(
            plugin.name,
            plugin.marketplace,
            plugin.scope,
          ),
        t(lang, 'plugins.msg.updated', {
          name: `${plugin.name}@${plugin.marketplace}`,
        }),
        true,
      );
    },
    [lang, pluginsService, runMutation],
  );

  const handleUninstallInstalled = useCallback(
    async (plugin: CliPluginInfo) => {
      await runMutation(
        () =>
          pluginsService.uninstallPlugin(
            plugin.name,
            plugin.marketplace,
            plugin.scope,
          ),
        t(lang, 'plugins.msg.uninstalled', {
          name: `${plugin.name}@${plugin.marketplace}`,
        }),
        true,
      );
      setView('main');
    },
    [lang, pluginsService, runMutation],
  );

  const handleInstallFromMarket = useCallback(() => {
    if (!selectedMarketRow) return;
    const { marketplaceName, plugin } = selectedMarketRow;
    void runMutation(
      () =>
        pluginsService.installPlugin(plugin.name, marketplaceName, installScope),
      t(lang, 'plugins.msg.installed', {
        name: `${plugin.name}@${marketplaceName}`,
        scope: installScope,
      }),
      true,
    );
  }, [installScope, lang, pluginsService, runMutation, selectedMarketRow]);

  const handleSubmitAddMarket = useCallback(async () => {
    const validated = validateMarketplaceInput(
      addForm.sourceType,
      addForm.value,
    );
    if (!validated.ok) {
      setMessage({ text: t(lang, validated.errorKey), error: true });
      return;
    }
    await runMutation(
      () =>
        addForm.sourceType === 'github'
          ? pluginsService.addMarketplaceFromGit(validated.value)
          : pluginsService.addMarketplaceFromDirectory(validated.value),
      t(lang, 'plugins.msg.marketAdded', { target: validated.value }),
      false,
    );
    setAddForm({ sourceType: 'github', value: '' });
    setAddFieldIdx(0);
    setView('main');
    setTab('market');
  }, [addForm, lang, pluginsService, runMutation]);

  useInput((input, key) => {
    if (busy) return;

    if (view === 'confirm_uninstall') {
      if (key.escape || input === 'n' || input === 'N') {
        setView('main');
        return;
      }
      if ((key.return || input === 'y' || input === 'Y') && selectedInstalled) {
        void handleUninstallInstalled(selectedInstalled);
      }
      return;
    }

    if (view === 'confirm_remove_market') {
      if (key.escape || input === 'n' || input === 'N') {
        setView('manage_markets');
        return;
      }
      if (
        (key.return || input === 'y' || input === 'Y') &&
        selectedMarketplace
      ) {
        void runMutation(
          () => pluginsService.removeMarketplace(selectedMarketplace.name),
          t(lang, 'plugins.msg.marketRemoved', {
            name: selectedMarketplace.name,
          }),
          false,
        ).then(() => {
          setView('manage_markets');
        });
      }
      return;
    }

    if (view === 'add_market') {
      if (key.escape) {
        setView('main');
        setMessage(null);
        return;
      }
      if (key.upArrow || key.downArrow || key.tab) {
        setAddFieldIdx((i) => (i === 0 ? 1 : 0));
        return;
      }
      if (addFieldIdx === 0) {
        if (key.leftArrow || key.rightArrow || input === ' ') {
          setAddForm((prev) => ({
            sourceType: prev.sourceType === 'github' ? 'directory' : 'github',
            value: '',
          }));
          return;
        }
        if (key.return) {
          setAddFieldIdx(1);
        }
        return;
      }
      if (key.return) {
        void handleSubmitAddMarket();
        return;
      }
      if (key.backspace || key.delete) {
        setAddForm((prev) => ({ ...prev, value: prev.value.slice(0, -1) }));
        return;
      }
      if (input && !key.ctrl && !key.meta) {
        setAddForm((prev) => ({ ...prev, value: prev.value + input }));
      }
      return;
    }

    if (view === 'manage_markets') {
      if (key.escape || input === 'q' || input === 'Q') {
        setView('main');
        return;
      }
      if (key.upArrow) {
        setMarketManageIdx((i) =>
          marketplaces.length === 0
            ? 0
            : i <= 0
              ? marketplaces.length - 1
              : i - 1,
        );
        return;
      }
      if (key.downArrow) {
        setMarketManageIdx((i) =>
          marketplaces.length === 0 ? 0 : (i + 1) % marketplaces.length,
        );
        return;
      }
      if (input === 'a' || input === 'A') {
        setAddForm({ sourceType: 'github', value: '' });
        setAddFieldIdx(0);
        setMessage(null);
        setView('add_market');
        return;
      }
      if (!selectedMarketplace) return;
      if (input === 'u' || input === 'U') {
        void runMutation(
          () => pluginsService.updateMarketplace(selectedMarketplace.name),
          t(lang, 'plugins.msg.marketUpdated', {
            name: selectedMarketplace.name,
          }),
          false,
        );
        return;
      }
      if (input === 'd' || input === 'D') {
        setView('confirm_remove_market');
      }
      return;
    }

    if (view === 'detail') {
      if (key.escape || key.backspace || input === 'q' || input === 'Q') {
        setView('main');
        return;
      }
      if (!selectedInstalled) return;
      if (input === ' ' || input === 't' || input === 'T') {
        handleToggleInstalled(selectedInstalled);
        return;
      }
      if (input === 'u' || input === 'U') {
        handleUpdateInstalled(selectedInstalled);
        return;
      }
      if (input === 'd' || input === 'D') {
        const actions = getPluginActions(selectedInstalled);
        if (!actions.canUninstall) {
          setMessage({
            text: t(lang, 'plugins.msg.readonlyScope'),
            error: true,
          });
          return;
        }
        setView('confirm_uninstall');
      }
      return;
    }

    // main view
    if (key.escape || input === 'q' || input === 'Q') {
      onClose();
      return;
    }
    if (key.tab || key.leftArrow || key.rightArrow) {
      setTab((prev) => (prev === 'installed' ? 'market' : 'installed'));
      setMessage(null);
      return;
    }
    if (input === 'r' || input === 'R') {
      setMessage(null);
      void loadInfo(true);
      return;
    }
    if (input === 'a' || input === 'A') {
      setAddForm({ sourceType: 'github', value: '' });
      setAddFieldIdx(0);
      setMessage(null);
      setView('add_market');
      return;
    }
    if (input === 'm' || input === 'M') {
      setMessage(null);
      setView('manage_markets');
      return;
    }

    if (tab === 'installed') {
      if (key.upArrow) {
        setInstalledIdx((i) =>
          installedPlugins.length === 0
            ? 0
            : i <= 0
              ? installedPlugins.length - 1
              : i - 1,
        );
        return;
      }
      if (key.downArrow) {
        setInstalledIdx((i) =>
          installedPlugins.length === 0
            ? 0
            : (i + 1) % installedPlugins.length,
        );
        return;
      }
      if (!selectedInstalled) return;
      if (key.return) {
        setView('detail');
        return;
      }
      if (input === ' ' || input === 't' || input === 'T') {
        handleToggleInstalled(selectedInstalled);
        return;
      }
      if (input === 'u' || input === 'U') {
        handleUpdateInstalled(selectedInstalled);
        return;
      }
      if (input === 'd' || input === 'D') {
        const actions = getPluginActions(selectedInstalled);
        if (!actions.canUninstall) {
          setMessage({
            text: t(lang, 'plugins.msg.readonlyScope'),
            error: true,
          });
          return;
        }
        setView('confirm_uninstall');
      }
      return;
    }

    // market tab
    if (key.upArrow) {
      setMarketRowIdx((i) =>
        marketRows.length === 0 ? 0 : i <= 0 ? marketRows.length - 1 : i - 1,
      );
      return;
    }
    if (key.downArrow) {
      setMarketRowIdx((i) =>
        marketRows.length === 0 ? 0 : (i + 1) % marketRows.length,
      );
      return;
    }
    if (input === 's' || input === 'S') {
      setInstallScope((prev) => (prev === 'project' ? 'user' : 'project'));
      return;
    }
    if ((key.return || input === 'i' || input === 'I') && selectedMarketRow) {
      handleInstallFromMarket();
    }
  });

  const innerWidth = Math.max(44, terminalWidth - 6);

  const scopeLabel = (scope: CliPluginInfo['scope']): string => {
    const keyMap: Record<CliPluginInfo['scope'], I18nKey> = {
      project: 'res.scope.project',
      user: 'res.scope.user',
      local: 'res.scope.local',
    };
    return t(lang, keyMap[scope]);
  };

  const activeListLen =
    tab === 'installed' ? installedPlugins.length : marketRows.length;
  const activeIdx = tab === 'installed' ? installedIdx : marketRowIdx;
  const windowStart = Math.max(
    0,
    Math.min(
      activeIdx - Math.floor(MAX_VISIBLE / 2),
      Math.max(0, activeListLen - MAX_VISIBLE),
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
        <Text color={resolveColor(theme, 'accent')} bold>
          {t(lang, 'plugins.title', {
            installed: installedPlugins.length,
            markets: marketplaces.length,
          })}
        </Text>
        <Text color={resolveColor(theme, 'muted')} dimColor>
          {view === 'main'
            ? tab === 'installed'
              ? t(lang, 'plugins.hint.installed')
              : t(lang, 'plugins.hint.market')
            : view === 'detail'
              ? t(lang, 'plugins.hint.detail')
              : view === 'manage_markets'
                ? t(lang, 'plugins.hint.manageMarkets')
                : view === 'add_market'
                  ? t(lang, 'plugins.hint.addMarket')
                  : t(lang, 'res.hint.confirm')}
        </Text>
      </Box>

      {view === 'main' && (
        <Box marginTop={1}>
          <Text
            color={resolveColor(
              theme,
              tab === 'installed' ? 'accent' : 'muted',
            )}
            bold={tab === 'installed'}
          >
            {tab === 'installed' ? `[${STATUS_ICONS.active} ` : '[  '}
            {t(lang, 'plugins.tab.installed', {
              count: installedPlugins.length,
            })}
            {']'}
          </Text>
          <Text> </Text>
          <Text
            color={resolveColor(theme, tab === 'market' ? 'accent' : 'muted')}
            bold={tab === 'market'}
          >
            {tab === 'market' ? `[${STATUS_ICONS.active} ` : '[  '}
            {t(lang, 'plugins.tab.market', { count: marketRows.length })}
            {']'}
          </Text>
          {tab === 'market' && (
            <Text color={resolveColor(theme, 'accent')}>
              {'  '}
              {t(lang, 'plugins.installScope', { scope: installScope })}
            </Text>
          )}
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
      ) : view === 'confirm_uninstall' && selectedInstalled ? (
        <Box flexDirection="column" marginTop={1}>
          <Text color={resolveColor(theme, 'warning')} bold>
            {t(lang, 'plugins.confirmUninstall', {
              name: `${selectedInstalled.name}@${selectedInstalled.marketplace}`,
            })}
          </Text>
          <Text color={resolveColor(theme, 'muted')} dimColor>
            {t(lang, 'res.confirmYesNo')}
          </Text>
        </Box>
      ) : view === 'confirm_remove_market' && selectedMarketplace ? (
        <Box flexDirection="column" marginTop={1}>
          <Text color={resolveColor(theme, 'warning')} bold>
            {t(lang, 'plugins.confirmRemoveMarket', {
              name: selectedMarketplace.name,
            })}
          </Text>
          <Text color={resolveColor(theme, 'muted')} dimColor>
            {t(lang, 'res.confirmYesNo')}
          </Text>
        </Box>
      ) : view === 'add_market' ? (
        <Box flexDirection="column" marginTop={1}>
          <Text color={resolveColor(theme, 'accent')} bold>
            {t(lang, 'plugins.addMarket.title')}
          </Text>
          <Box>
            <Text
              color={resolveColor(
                theme,
                addFieldIdx === 0 ? 'accent' : 'muted',
              )}
              bold={addFieldIdx === 0}
            >
              {addFieldIdx === 0 ? '› ' : '  '}
              {t(lang, 'plugins.field.sourceType')}:{' '}
            </Text>
            <Text color={resolveColor(theme, 'primary')}>
              {`< ${
                addForm.sourceType === 'github'
                  ? t(lang, 'plugins.source.github')
                  : t(lang, 'plugins.source.directory')
              } >`}
            </Text>
          </Box>
          <Box>
            <Text
              color={resolveColor(
                theme,
                addFieldIdx === 1 ? 'accent' : 'muted',
              )}
              bold={addFieldIdx === 1}
            >
              {addFieldIdx === 1 ? '› ' : '  '}
              {addForm.sourceType === 'github'
                ? t(lang, 'plugins.field.repo')
                : t(lang, 'plugins.field.dir')}
              :{' '}
            </Text>
            <Text color={resolveColor(theme, 'primary')}>
              {truncateEnd(
                addForm.value + (addFieldIdx === 1 ? '▏' : ''),
                Math.max(20, innerWidth - 18),
              )}
            </Text>
          </Box>
          <Text color={resolveColor(theme, 'muted')} dimColor>
            {addForm.sourceType === 'github'
              ? t(lang, 'plugins.hint.repoExample', {
                  repo: RECOMMENDED_PLUGIN_MARKET_REPO,
                })
              : t(lang, 'plugins.hint.dirExample')}
          </Text>
        </Box>
      ) : view === 'manage_markets' ? (
        <Box flexDirection="column" marginTop={1}>
          <Text color={resolveColor(theme, 'accent')} bold>
            {t(lang, 'plugins.markets.title', { count: marketplaces.length })}
          </Text>
          {marketplaces.length === 0 ? (
            <Text color={resolveColor(theme, 'muted')}>
              {t(lang, 'plugins.markets.empty')}
            </Text>
          ) : (
            marketplaces.map((m, idx) => {
              const focused = idx === marketManageIdx;
              const line = `${m.name} (${formatMarketplaceSource(m)}) · ${m.available.length} available`;
              return (
                <Text
                  key={m.name}
                  color={resolveColor(theme, focused ? 'accent' : 'primary')}
                  bold={focused}
                >
                  {focused ? '› ' : '  '}
                  {truncateEnd(line, Math.max(20, innerWidth - 4))}
                </Text>
              );
            })
          )}
        </Box>
      ) : view === 'detail' && selectedInstalled ? (
        <Box flexDirection="column" marginTop={1}>
          <Text color={resolveColor(theme, 'primary')} bold>
            {`${selectedInstalled.name}@${selectedInstalled.marketplace}`}{' '}
            {selectedInstalled.version ? `v${selectedInstalled.version}` : ''}
          </Text>
          <Text color={resolveColor(theme, 'muted')}>
            {`[${scopeLabel(selectedInstalled.scope)}] · ${
              selectedInstalled.status
                ? t(lang, 'res.enabled')
                : t(lang, 'res.disabled')
            }${selectedInstalled.author ? ` · by ${selectedInstalled.author}` : ''}`}
          </Text>
          {selectedInstalled.description && (
            <Text color={resolveColor(theme, 'primary')}>
              {truncateEnd(selectedInstalled.description, innerWidth)}
            </Text>
          )}
          <Text color={resolveColor(theme, 'accent')}>
            {t(lang, 'plugins.detail.components')}:{' '}
            {summarizePluginComponents(selectedInstalled.components) || '-'}
          </Text>
        </Box>
      ) : tab === 'installed' ? (
        installedPlugins.length === 0 ? (
          <Box flexDirection="column" marginTop={1}>
            <Text color={resolveColor(theme, 'muted')}>
              {t(lang, 'plugins.installed.empty')}
            </Text>
          </Box>
        ) : (
          <Box flexDirection="column" marginTop={1}>
            {installedPlugins
              .slice(windowStart, windowStart + MAX_VISIBLE)
              .map((plugin, idx) => {
                const absIdx = windowStart + idx;
                const focused = absIdx === installedIdx;
                const compSummary = summarizePluginComponents(
                  plugin.components,
                );
                const line = `${plugin.name}@${plugin.marketplace} [${scopeLabel(plugin.scope)}]${
                  plugin.version ? ` v${plugin.version}` : ''
                }${compSummary ? ` · ${compSummary}` : ''}`;
                return (
                  <Box key={`${plugin.scope}-${plugin.marketplace}-${plugin.name}`}>
                    <Text
                      color={resolveColor(
                        theme,
                        focused ? 'accent' : 'muted',
                      )}
                      bold={focused}
                    >
                      {focused ? '› ' : '  '}
                    </Text>
                    <Text
                      color={resolveColor(
                        theme,
                        plugin.status ? 'success' : 'muted',
                      )}
                    >
                      {plugin.status ? `${STATUS_ICONS.active} ` : `${STATUS_ICONS.inactive} `}
                    </Text>
                    <Text
                      color={resolveColor(
                        theme,
                        focused
                          ? 'primary'
                          : plugin.status
                            ? 'primary'
                            : 'muted',
                      )}
                      bold={focused}
                      dimColor={!plugin.status}
                    >
                      {truncateEnd(line, Math.max(20, innerWidth - 6))}
                    </Text>
                  </Box>
                );
              })}
            {installedPlugins.length > MAX_VISIBLE && (
              <Text color={resolveColor(theme, 'muted')} dimColor>
                {`${installedIdx + 1}/${installedPlugins.length}`}
              </Text>
            )}
          </Box>
        )
      ) : marketRows.length === 0 ? (
        <Box flexDirection="column" marginTop={1}>
          <Text color={resolveColor(theme, 'muted')}>
            {t(lang, 'plugins.market.empty')}
          </Text>
        </Box>
      ) : (
        <Box flexDirection="column" marginTop={1}>
          {marketRows
            .slice(windowStart, windowStart + MAX_VISIBLE)
            .map((row, idx) => {
              const absIdx = windowStart + idx;
              const focused = absIdx === marketRowIdx;
              const installedBadge =
                row.installedScopes.length > 0
                  ? ` [${t(lang, 'plugins.badge.installed')}:${row.installedScopes.join(',')}]`
                  : '';
              const line = `${row.plugin.name}@${row.marketplaceName}${installedBadge}${
                row.plugin.description ? ` — ${row.plugin.description}` : ''
              }`;
              return (
                <Box key={`${row.marketplaceName}/${row.plugin.name}`}>
                  <Text
                    color={resolveColor(theme, focused ? 'accent' : 'muted')}
                    bold={focused}
                  >
                    {focused ? '› ' : '  '}
                  </Text>
                  <Text
                    color={resolveColor(
                      theme,
                      row.installedScopes.length > 0 ? 'success' : 'primary',
                    )}
                    bold={focused}
                  >
                    {truncateEnd(line, Math.max(20, innerWidth - 4))}
                  </Text>
                </Box>
              );
            })}
          {marketRows.length > MAX_VISIBLE && (
            <Text color={resolveColor(theme, 'muted')} dimColor>
              {`${marketRowIdx + 1}/${marketRows.length}`}
            </Text>
          )}
        </Box>
      )}
    </Box>
  );
};
