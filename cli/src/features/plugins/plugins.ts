import type {
  CliMarketplaceAvailablePlugin,
  CliMarketplaceInfo,
  CliPluginComponents,
  CliPluginInfo,
  CliPluginScope,
} from './types.js';

export interface PluginActions {
  readonly canToggle: boolean;
  readonly canUninstall: boolean;
  readonly canUpdate: boolean;
  readonly readonlyScope: boolean;
}

export interface MarketplacePluginRow {
  readonly marketplaceName: string;
  readonly marketplaceSource: string;
  readonly plugin: CliMarketplaceAvailablePlugin;
  readonly installedScopes: readonly CliPluginScope[];
}

export type MarketplaceInputValidation =
  | { readonly ok: true; readonly value: string }
  | {
      readonly ok: false;
      readonly errorKey: 'plugins.err.repoRequired' | 'plugins.err.dirRequired';
    };

const SCOPE_ORDER: Readonly<Record<CliPluginScope, number>> = {
  project: 0,
  local: 1,
  user: 2,
};

export function getPluginActions(plugin: CliPluginInfo): PluginActions {
  const isLocal = plugin.scope === 'local';
  return {
    canToggle: true,
    canUninstall: !isLocal,
    canUpdate: !isLocal,
    readonlyScope: isLocal,
  };
}

export function sortInstalledPlugins(
  plugins: readonly CliPluginInfo[],
): readonly CliPluginInfo[] {
  return [...plugins].sort((a, b) => {
    const sa = SCOPE_ORDER[a.scope] ?? 9;
    const sb = SCOPE_ORDER[b.scope] ?? 9;
    if (sa !== sb) return sa - sb;
    if (a.status !== b.status) return a.status ? -1 : 1;
    const keyA = `${a.name}@${a.marketplace}`;
    const keyB = `${b.name}@${b.marketplace}`;
    return keyA.localeCompare(keyB);
  });
}

export function sortMarketplaces(
  markets: readonly CliMarketplaceInfo[],
): readonly CliMarketplaceInfo[] {
  return [...markets].sort((a, b) => a.name.localeCompare(b.name));
}

export function formatMarketplaceSource(market: CliMarketplaceInfo): string {
  if (market.source.source === 'github' && market.source.repo) {
    return market.source.repo;
  }
  if (market.source.source === 'directory' && market.source.path) {
    return market.source.path;
  }
  if (market.source.url) {
    return market.source.url;
  }
  return market.source.source || 'unknown';
}

export function buildMarketplacePluginRows(
  markets: readonly CliMarketplaceInfo[],
  installed: readonly CliPluginInfo[],
): readonly MarketplacePluginRow[] {
  const installedByKey = new Map<string, CliPluginScope[]>();
  for (const p of installed) {
    const key = `${p.marketplace}/${p.name}`;
    const list = installedByKey.get(key) ?? [];
    list.push(p.scope);
    installedByKey.set(key, list);
  }

  const rows: MarketplacePluginRow[] = [];
  for (const market of sortMarketplaces(markets)) {
    const sourceLabel = formatMarketplaceSource(market);
    const available = [...market.available].sort((a, b) => {
      const aInst = installedByKey.has(`${market.name}/${a.name}`) ? 0 : 1;
      const bInst = installedByKey.has(`${market.name}/${b.name}`) ? 0 : 1;
      if (aInst !== bInst) return aInst - bInst;
      return a.name.localeCompare(b.name);
    });
    for (const plugin of available) {
      rows.push({
        marketplaceName: market.name,
        marketplaceSource: sourceLabel,
        plugin,
        installedScopes: installedByKey.get(`${market.name}/${plugin.name}`) ?? [],
      });
    }
  }
  return rows;
}

export function validateMarketplaceInput(
  sourceType: 'github' | 'directory',
  rawValue: string,
): MarketplaceInputValidation {
  const value = rawValue.trim();
  if (!value) {
    return {
      ok: false,
      errorKey:
        sourceType === 'github'
          ? 'plugins.err.repoRequired'
          : 'plugins.err.dirRequired',
    };
  }
  return { ok: true, value };
}

export function summarizePluginComponents(
  components: CliPluginComponents,
): string {
  const parts: string[] = [];
  if (components.commands.length > 0) {
    parts.push(`commands:${components.commands.length}`);
  }
  if (components.agents.length > 0) {
    parts.push(`agents:${components.agents.length}`);
  }
  if (components.skills.length > 0) {
    parts.push(`skills:${components.skills.length}`);
  }
  if (components.mcp.length > 0) {
    parts.push(`mcp:${components.mcp.length}`);
  }
  if (components.hooks.length > 0) {
    parts.push(`hooks:${components.hooks.length}`);
  }
  return parts.join(', ');
}
