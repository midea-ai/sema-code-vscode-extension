/**
 * CLI-owned model management & core config sync service contracts.
 * Kept free of `sema-core` imports so `tui/`, `commands/`, and `features/`
 * never depend on `sema-core` directly.
 */

import type { CoreSyncableConfig } from '../../config/cliConfig.js';

export type ModelAdapterType = 'openai' | 'anthropic';
export type ModelThinkingHistoryPolicy = 'preserve' | 'current_turn' | 'omit';

export interface CliModelConfig {
  readonly provider: string;
  readonly modelName: string;
  readonly baseURL: string;
  readonly apiKey: string;
  readonly maxTokens: number;
  readonly contextLength: number;
  readonly adapt: ModelAdapterType;
  readonly thinkingHistoryPolicy?: ModelThinkingHistoryPolicy;
}

export interface CliModelProfile {
  readonly name: string;
  readonly provider: string;
  readonly modelName: string;
  readonly baseURL?: string;
  readonly apiKey: string;
  readonly maxTokens: number;
  readonly contextLength: number;
  readonly adapt: ModelAdapterType;
  readonly thinkingHistoryPolicy?: ModelThinkingHistoryPolicy;
}

export interface CliTaskModelConfig {
  readonly main: string;
  readonly quick: string;
}

export interface CliModelData {
  readonly modelName: string;
  readonly modelList: readonly string[];
  readonly taskConfig: {
    readonly main: string;
    readonly quick: string;
    readonly image?: string;
  };
  readonly hostModels?: readonly string[];
}

export interface CliRemoteModelInfo {
  readonly id: string;
  readonly name: string;
  readonly ownedBy?: string;
}

export interface CliFetchModelsParams {
  readonly provider?: string;
  readonly baseURL: string;
  readonly apiKey: string;
  readonly adapt: ModelAdapterType;
  readonly modelsUrl?: string;
}

export interface CliFetchModelsResult {
  readonly success: boolean;
  readonly models?: readonly CliRemoteModelInfo[];
  readonly message?: string;
}

export interface CliApiTestParams {
  readonly provider?: string;
  readonly baseURL: string;
  readonly apiKey: string;
  readonly modelName: string;
  readonly adapt: ModelAdapterType;
}

export interface CliApiTestResult {
  readonly success: boolean;
  readonly message: string;
}

export interface ModelManagementService {
  getModelData(): Promise<CliModelData>;
  addModel(
    config: CliModelConfig,
    skipValidation?: boolean,
  ): Promise<CliModelData>;
  delModel(modelName: string): Promise<CliModelData>;
  switchModel(modelName: string): Promise<CliModelData>;
  applyTaskModel(config: CliTaskModelConfig): Promise<CliModelData>;
  getModelProfile(provider: string, modelName: string): CliModelProfile | null;
  fetchAvailableModels(
    params: CliFetchModelsParams,
  ): Promise<CliFetchModelsResult>;
  testApiConnection(params: CliApiTestParams): Promise<CliApiTestResult>;
  getModelAdapter(
    provider: string,
    modelName: string,
    baseURL: string,
  ): ModelAdapterType;
}

export interface CoreConfigSyncService {
  updateCoreConfig(patch: Partial<CoreSyncableConfig>): void;
  updateCoreConfByKey<K extends keyof CoreSyncableConfig>(
    key: K,
    value: CoreSyncableConfig[K],
  ): void;
}
