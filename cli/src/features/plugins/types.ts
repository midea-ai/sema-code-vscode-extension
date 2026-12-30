export const RECOMMENDED_PLUGIN_MARKET_REPO =
  'anthropics/claude-plugins-official';

export type CliPluginScope = 'local' | 'project' | 'user';
export type CliInstallPluginScope = 'project' | 'user';

export interface CliPluginComponentEntry {
  readonly name: string;
  readonly filePath: string;
}

export interface CliPluginComponents {
  readonly commands: readonly CliPluginComponentEntry[];
  readonly agents: readonly CliPluginComponentEntry[];
  readonly skills: readonly CliPluginComponentEntry[];
  readonly mcp: readonly CliPluginComponentEntry[];
  readonly hooks: readonly CliPluginComponentEntry[];
}

export interface CliMarketplaceAvailablePlugin {
  readonly name: string;
  readonly description: string;
  readonly author: string;
}

export interface CliMarketplaceInfo {
  readonly name: string;
  readonly source: {
    readonly source: string;
    readonly repo?: string;
    readonly path?: string;
    readonly url?: string;
  };
  readonly lastUpdated: string;
  readonly available: readonly CliMarketplaceAvailablePlugin[];
  readonly installed: readonly string[];
}

export interface CliPluginInfo {
  readonly name: string;
  readonly marketplace: string;
  readonly scope: CliPluginScope;
  readonly status: boolean;
  readonly version: string;
  readonly description: string;
  readonly author: string;
  readonly components: CliPluginComponents;
}

export interface CliMarketplacePluginsInfo {
  readonly marketplaces: readonly CliMarketplaceInfo[];
  readonly plugins: readonly CliPluginInfo[];
}

export interface PluginsManagementService {
  getMarketplacePluginsInfo(): Promise<CliMarketplacePluginsInfo>;
  refreshMarketplacePluginsInfo(): Promise<CliMarketplacePluginsInfo>;
  addMarketplaceFromGit(repo: string): Promise<CliMarketplacePluginsInfo>;
  addMarketplaceFromDirectory(
    dirPath: string,
  ): Promise<CliMarketplacePluginsInfo>;
  updateMarketplace(marketplaceName: string): Promise<CliMarketplacePluginsInfo>;
  removeMarketplace(marketplaceName: string): Promise<CliMarketplacePluginsInfo>;
  installPlugin(
    pluginName: string,
    marketplaceName: string,
    scope: CliInstallPluginScope,
  ): Promise<CliMarketplacePluginsInfo>;
  uninstallPlugin(
    pluginName: string,
    marketplaceName: string,
    scope: CliPluginScope,
  ): Promise<CliMarketplacePluginsInfo>;
  enablePlugin(
    pluginName: string,
    marketplaceName: string,
    scope: CliPluginScope,
  ): Promise<CliMarketplacePluginsInfo>;
  disablePlugin(
    pluginName: string,
    marketplaceName: string,
    scope: CliPluginScope,
  ): Promise<CliMarketplacePluginsInfo>;
  updatePlugin(
    pluginName: string,
    marketplaceName: string,
    scope: CliPluginScope,
  ): Promise<CliMarketplacePluginsInfo>;
}
