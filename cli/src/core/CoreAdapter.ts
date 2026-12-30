/**
 * CoreAdapter — the ONLY module (alongside `spike.ts`) allowed to import `sema-core`.
 * Uses only public exports: `sema-core`, `sema-core/types`, `sema-core/event`.
 */

import { SemaCore, type SemaSession } from 'sema-core';
import type {
  AgentConfig,
  AgentMode as CoreAgentMode,
  ApiTestParams,
  BranchResult,
  CommandConfig,
  CronTask,
  DesignSkillInfo,
  DesignSystemInfo,
  FetchModelsParams,
  FileChangeItem,
  FileDiffResult,
  ForkOptions,
  ForkPreview,
  ForkResult,
  GoalState as CoreGoalState,
  HookConfig,
  HooksInfo,
  InputImageAttachment,
  MCPServerConfig,
  MCPServerInfo,
  MarketplacePluginsInfo,
  MemoryConfig,
  ModelConfig,
  ModelUpdateData,
  PermissionLevel as CorePermissionLevel,
  PluginScopeKind,
  RevertFileResult,
  RuleConfig,
  SkillConfig,
  TaskConfig,
  TaskListItem,
  UpdatableCoreConfig,
  UpdatableCoreConfigKeys,
  UsageStatsData,
} from 'sema-core/types';
import type {
  CompactExecData,
  CompactMicroData,
  ConversationUsageData,
  CronUpdateData,
  FileReferenceData,
  GoalUpdateData,
  HookNoticeData,
  InputPredictData,
  InputProcessingData,
  InputRetractedData,
  MCPServerStatusData,
  MessageCompleteData,
  PermissionLevelUpdateData,
  PickOptionRequestData,
  PlanExitRequestData,
  PlanImplementData,
  quickchatResponseData,
  SessionClearedData,
  SessionErrorData,
  SessionInterruptedData,
  SessionReadyData,
  StateUpdateData,
  TaskAgentEndData,
  TaskAgentStartData,
  TaskEndData,
  TaskProgressData,
  TaskStartData,
  TaskTransferData,
  TextChunkData,
  ThinkingChunkData,
  TodosUpdateData,
  ToolExecutionChunkData,
  ToolExecutionCompleteData,
  ToolExecutionErrorData,
  ToolPermissionAutoData,
  ToolPermissionRequestData,
  TopicUpdateData,
} from 'sema-core/event';
import {
  extractCoreConfigPatch,
  isCoreSyncableKey,
  type CoreSyncableConfig,
} from '../config/cliConfig.js';
import { REVIEWER_AGENT } from '../features/builtin-resources/reviewerAgent.js';
import type {
  AgentsManagementService,
  CliAgentInfo,
  CliCreateAgentInput,
} from '../features/agents/types.js';
import type {
  CliCreateCommandInput,
  CliCustomCommandInfo,
  CustomCommandsManagementService,
} from '../features/custom-commands/types.js';
import type {
  CliCronTask,
  CronManagementService,
} from '../features/cron/types.js';
import type {
  CliDesignSkillInfo,
  CliDesignSystemInfo,
  DesignManagementService,
} from '../features/design/types.js';
import {
  buildHandoffInstruction,
  extractHandoffResult,
  extractWrittenHandoffDocPath,
} from '../features/handoff/handoff.js';
import type {
  CliCreateHookInput,
  CliHooksInfo,
  HooksManagementService,
} from '../features/hooks/types.js';
import type {
  CliMcpServerConfig,
  CliMcpServerInfo,
  McpManagementService,
} from '../features/mcp/types.js';
import type {
  CliInstallPluginScope,
  CliMarketplacePluginsInfo,
  CliPluginScope,
  PluginsManagementService,
} from '../features/plugins/types.js';
import type {
  CliMemoryInfo,
  CliRuleInfo,
  RulesMemoryManagementService,
} from '../features/rules-memory/types.js';
import type {
  CliSkillInfo,
  SkillsManagementService,
} from '../features/skills/types.js';
import type {
  CliUsageDayData,
  CliUsageStatsData,
  UsageStatsService,
} from '../features/usage/types.js';
import { t } from '../i18n/index.js';
import type {
  CliApiTestParams,
  CliApiTestResult,
  CliFetchModelsParams,
  CliFetchModelsResult,
  CliModelConfig,
  CliModelData,
  CliModelProfile,
  CliTaskModelConfig,
  CoreConfigSyncService,
  ModelAdapterType,
  ModelManagementService,
} from '../features/model/types.js';
import type { SlashSuggestion } from '../input/completions.js';
import { SessionStore } from '../session/store.js';
import type {
  AgentMode,
  BackgroundTaskItem,
  BranchExecResult,
  FileChangeSummary,
  FileDiffData,
  ForkExecOptions,
  ForkExecResult,
  ForkPreviewData,
  GoalState,
  HandoffReadyData,
  ImageAttachmentInput,
  PermissionLevel,
  PlanExitOption,
  RevertFileItemResult,
  SessionController,
  SessionSnapshot,
  SessionSnapshotListener,
  SessionState,
  SystemNoticeLevel,
} from '../session/types.js';

export const USAGE_PRODUCT = 'sema-code-cli';

export interface CoreAdapterOptions {
  readonly workingDir: string;
  readonly lang?: 'zh' | 'en';
  readonly thinking?: boolean;
  readonly coreConfig?: Partial<CoreSyncableConfig>;
  readonly logLevel?: 'debug' | 'info' | 'warn' | 'error' | 'none';
}

export interface CreateCliSessionOptions {
  readonly sessionId?: string;
  readonly permissionLevel: PermissionLevel;
  readonly agentMode: AgentMode;
  readonly model?: string;
  readonly hydratedSnapshot?: SessionSnapshot;
}

function normalizeModelData(data: ModelUpdateData | null | undefined): CliModelData {
  return {
    modelName: data?.modelName ?? '',
    modelList: Array.isArray(data?.modelList) ? [...data.modelList] : [],
    taskConfig: {
      main: data?.taskConfig?.main ?? data?.modelName ?? '',
      quick: data?.taskConfig?.quick ?? '',
      ...(data?.taskConfig?.image ? { image: data.taskConfig.image } : {}),
    },
    ...(Array.isArray(data?.hostModels)
      ? { hostModels: [...data.hostModels] }
      : {}),
  };
}

function normalizeMcpServerInfo(info: MCPServerInfo): CliMcpServerInfo {
  const cfg = info.config;
  return {
    config: {
      name: cfg.name,
      transport: cfg.transport,
      description: cfg.description,
      enabled: cfg.enabled,
      useTools:
        cfg.useTools === undefined
          ? undefined
          : cfg.useTools === null
            ? null
            : [...cfg.useTools],
      command: cfg.command,
      args: Array.isArray(cfg.args) ? [...cfg.args] : undefined,
      env: cfg.env ? { ...cfg.env } : undefined,
      url: cfg.url,
      headers: cfg.headers ? { ...cfg.headers } : undefined,
      scope: cfg.scope,
    },
    connectStatus: info.connectStatus ?? 'disconnected',
    tools: Array.isArray(info.capabilities?.tools)
      ? info.capabilities.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
        }))
      : [],
    connectedAt: info.connectedAt,
    status: info.status !== false,
    error: info.error,
    scope: info.scope ?? cfg.scope,
    filePath: info.filePath,
  };
}

function normalizeMcpServerList(
  data: MCPServerInfo[] | Record<string, MCPServerInfo[]> | null | undefined,
): CliMcpServerInfo[] {
  if (!data) return [];
  if (Array.isArray(data)) {
    return data.map(normalizeMcpServerInfo);
  }
  const flat: MCPServerInfo[] = [
    ...(data.host ?? []),
    ...(data.project ?? []),
    ...(data.local ?? []),
    ...(data.user ?? []),
    ...(data.plugin ?? []),
  ];
  return flat.map(normalizeMcpServerInfo);
}

function normalizeSkillInfo(item: SkillConfig): CliSkillInfo {
  return {
    name: item.name,
    description: item.description ?? '',
    prompt: item.prompt ?? '',
    locate: item.locate,
    filePath: item.filePath,
    status: item.status !== false,
    private: item.private,
  };
}

function normalizeAgentInfo(item: AgentConfig): CliAgentInfo {
  return {
    name: item.name,
    description: item.description ?? '',
    tools: Array.isArray(item.tools) ? [...item.tools] : item.tools ?? '*',
    model: item.model ?? '',
    prompt: item.prompt ?? '',
    locate: item.locate,
    filePath: item.filePath,
    private: item.private,
  };
}

function normalizeCommandInfo(item: CommandConfig): CliCustomCommandInfo {
  return {
    name: item.name,
    description: item.description ?? '',
    argumentHint: Array.isArray(item.argumentHint)
      ? [...item.argumentHint]
      : item.argumentHint,
    prompt: item.prompt ?? '',
    locate: item.locate,
    filePath: item.filePath,
    private: item.private,
  };
}

function normalizeRuleList(
  data: RuleConfig | RuleConfig[] | null | undefined,
): CliRuleInfo[] {
  if (!data) return [];
  const arr = Array.isArray(data) ? data : [data];
  return arr
    .filter((item): item is RuleConfig => Boolean(item))
    .map((item) => ({
      prompt: item.prompt ?? '',
      locate: item.locate,
      from: item.from,
      filePath: item.filePath,
    }));
}

function normalizeMemoryList(
  data: MemoryConfig | MemoryConfig[] | null | undefined,
): CliMemoryInfo[] {
  if (!data) return [];
  const arr = Array.isArray(data) ? data : [data];
  return arr
    .filter((item): item is MemoryConfig => Boolean(item))
    .map((item) => ({
      prompt: item.prompt ?? '',
      from: item.from,
      filePath: item.FilePath,
      refFilePath: Array.isArray(item.refFilePath)
        ? [...item.refFilePath]
        : undefined,
    }));
}

function normalizeHooksInfo(info: HooksInfo | null | undefined): CliHooksInfo {
  const events: Record<string, CliHooksInfo['events'][string]> = {};
  if (info?.events) {
    for (const [eventName, entries] of Object.entries(info.events)) {
      events[eventName] = (entries ?? []).map((entry) => ({
        id: entry.id ?? '',
        enabled: entry.enabled !== false,
        event: entry.event ?? eventName,
        source: entry.source,
        pluginName: entry.pluginName,
        matcher: entry.matcher,
        command: entry.command ?? '',
        timeout: entry.timeout,
        status: entry.status ?? 'ok',
        statusReason: entry.statusReason,
        filePath: entry.filePath,
      }));
    }
  }
  return {
    userConfigPath: info?.userConfigPath ?? '',
    projectConfigPath: info?.projectConfigPath ?? '',
    userConfigExists: Boolean(info?.userConfigExists),
    projectConfigExists: Boolean(info?.projectConfigExists),
    parseErrors: Array.isArray(info?.parseErrors)
      ? info.parseErrors.map((err) => ({
          source: err.source,
          pluginName: err.pluginName,
          message: err.message,
        }))
      : [],
    events,
  };
}

function normalizeMarketplacePluginsInfo(
  info: MarketplacePluginsInfo | null | undefined,
): CliMarketplacePluginsInfo {
  return {
    marketplaces: Array.isArray(info?.marketplaces)
      ? info.marketplaces.map((m) => ({
          name: m.name,
          source: {
            source: m.source?.source ?? '',
            repo: m.source?.repo,
            path: m.source?.path,
            url: m.source?.url,
          },
          lastUpdated: m.lastUpdated ?? '',
          available: Array.isArray(m.available)
            ? m.available.map((a) => ({
                name: a.name,
                description: a.description ?? '',
                author: a.author ?? '',
              }))
            : [],
          installed: Array.isArray(m.installed) ? [...m.installed] : [],
        }))
      : [],
    plugins: Array.isArray(info?.plugins)
      ? info.plugins.map((p) => ({
          name: p.name,
          marketplace: p.marketplace,
          scope: p.scope,
          status: p.status !== false,
          version: p.version ?? '',
          description: p.description ?? '',
          author: p.author ?? '',
          components: {
            commands: (p.components?.commands ?? []).map((c) => ({
              name: c.name,
              filePath: c.filePath,
            })),
            agents: (p.components?.agents ?? []).map((c) => ({
              name: c.name,
              filePath: c.filePath,
            })),
            skills: (p.components?.skills ?? []).map((c) => ({
              name: c.name,
              filePath: c.filePath,
            })),
            mcp: (p.components?.mcp ?? []).map((c) => ({
              name: c.name,
              filePath: c.filePath,
            })),
            hooks: (p.components?.hooks ?? []).map((c) => ({
              name: c.name,
              filePath: c.filePath,
            })),
          },
        }))
      : [],
  };
}

function normalizeCronTask(task: CronTask): CliCronTask {
  return {
    id: task.id,
    sessionId: task.sessionId,
    schedule: task.schedule,
    task: task.task,
    title: task.title,
    repeat: Boolean(task.repeat),
    persist: Boolean(task.persist),
    status: task.status !== false,
    filePath: task.filePath,
    createdAt: task.createdAt ?? 0,
    describeCronExpression: task.describeCronExpression ?? task.schedule,
    activatedAt: task.activatedAt ?? 0,
    lastFiredAt: task.lastFiredAt,
    nextFireAt: Array.isArray(task.nextFireAt) ? [...task.nextFireAt] : [],
  };
}

function normalizeUsageStatsData(
  data: UsageStatsData | null | undefined,
): CliUsageStatsData {
  const days: Record<string, CliUsageDayData> = {};
  if (data?.days) {
    for (const [key, day] of Object.entries(data.days)) {
      days[key] = {
        requests: day.requests ?? 0,
        tokens: {
          hit: day.tokens?.hit ?? 0,
          miss: day.tokens?.miss ?? 0,
          output: day.tokens?.output ?? 0,
        },
        models: Object.fromEntries(
          Object.entries(day.models ?? {}).map(([mName, m]) => [
            mName,
            {
              requests: m.requests ?? 0,
              hitKnown: Boolean(m.hitKnown),
              tokens: {
                hit: m.tokens?.hit ?? 0,
                miss: m.tokens?.miss ?? 0,
                output: m.tokens?.output ?? 0,
              },
            },
          ]),
        ),
        tools: Object.fromEntries(
          Object.entries(day.tools ?? {}).map(([tName, st]) => [
            tName,
            { calls: st.calls ?? 0, errors: st.errors ?? 0 },
          ]),
        ),
        skills: Object.fromEntries(
          Object.entries(day.skills ?? {}).map(([sName, sk]) => [
            sName,
            { calls: sk.calls ?? 0, lastAt: sk.lastAt ?? 0 },
          ]),
        ),
        sessions: Array.isArray(day.sessions) ? [...day.sessions] : [],
      };
    }
  }
  return {
    since: data?.since ?? null,
    updatedAt: data?.updatedAt ?? 0,
    totals: {
      requests: data?.totals?.requests ?? 0,
      tokens: {
        hit: data?.totals?.tokens?.hit ?? 0,
        miss: data?.totals?.tokens?.miss ?? 0,
        output: data?.totals?.tokens?.output ?? 0,
      },
      sessions: data?.totals?.sessions ?? 0,
      days: data?.totals?.days ?? 0,
    },
    days,
  };
}

function normalizeDesignSkillInfo(item: DesignSkillInfo): CliDesignSkillInfo {
  return {
    folderName: item.folderName ?? '',
    filePath: item.filePath ?? '',
    name: item.name ?? item.folderName ?? '',
    description: item.description ?? '',
  };
}

function normalizeDesignSystemInfo(
  item: DesignSystemInfo,
): CliDesignSystemInfo {
  return {
    folderName: item.folderName ?? '',
    filePath: item.filePath ?? '',
    name: item.name ?? item.folderName ?? '',
    description: item.description ?? '',
    swatches: Array.isArray(item.swatches)
      ? item.swatches.map((c) => ({ key: c.key ?? '', value: c.value ?? '' }))
      : [],
    colors: Array.isArray(item.colors)
      ? item.colors.map((c) => ({ key: c.key ?? '', value: c.value ?? '' }))
      : [],
  };
}

export class CoreAdapter
  implements
    ModelManagementService,
    CoreConfigSyncService,
    McpManagementService,
    SkillsManagementService,
    AgentsManagementService,
    CustomCommandsManagementService,
    RulesMemoryManagementService,
    HooksManagementService,
    PluginsManagementService,
    DesignManagementService,
    CronManagementService,
    UsageStatsService
{
  private readonly core: SemaCore;
  private readonly workingDir: string;
  private disposed = false;

  public static getSemaRootDir(): string {
    return SemaCore.getSemaRootDir();
  }

  constructor(options: CoreAdapterOptions) {
    this.workingDir = options.workingDir;
    const sanitizedCore = options.coreConfig
      ? extractCoreConfigPatch(options.coreConfig)
      : {};
    this.core = new SemaCore({
      workingDir: options.workingDir,
      lang: options.lang ?? sanitizedCore.lang ?? 'zh',
      thinking: options.thinking ?? sanitizedCore.thinking ?? true,
      stream: sanitizedCore.stream ?? true,
      ...sanitizedCore,
      logLevel: options.logLevel ?? 'error',
      usageProduct: USAGE_PRODUCT,
      enableInputRetract: true,
      enableInputPrediction: sanitizedCore.enableInputPrediction ?? true,
      agents: {
        items: [
          {
            ...REVIEWER_AGENT,
            tools: [...REVIEWER_AGENT.tools],
          },
        ],
      },
    });
  }

  public async getSlashSuggestions(refresh?: boolean): Promise<SlashSuggestion[]> {
    const out: SlashSuggestion[] = [];
    try {
      const cmds = await this.core.getCommandsInfo(true, refresh);
      for (const cmd of cmds ?? []) {
        if (!cmd?.name) continue;
        out.push({
          name: cmd.name.replace(/^\/+/, ''),
          description: cmd.description || '自定义命令',
          source: 'custom',
          expectsArgs: true,
        });
      }
    } catch {
      // Ignore if custom commands unavailable
    }

    try {
      const skills = await this.core.getSkillsInfo(true, refresh);
      for (const skill of skills ?? []) {
        if (!skill?.name || skill.status === false) continue;
        out.push({
          name: skill.name.replace(/^\/+/, ''),
          description: skill.description || '技能',
          source: 'skill',
          expectsArgs: true,
        });
      }
    } catch {
      // Ignore if skills unavailable
    }
    return out;
  }

  // ===== MCP 管理 =====

  public async getMCPServerInfo(): Promise<readonly CliMcpServerInfo[]> {
    const data = await this.core.getMCPServerInfo();
    return normalizeMcpServerList(data);
  }

  public async refreshMCPServerInfo(): Promise<readonly CliMcpServerInfo[]> {
    const data = await this.core.refreshMCPServerInfo();
    return normalizeMcpServerList(data);
  }

  public async addMCPServer(
    config: CliMcpServerConfig,
  ): Promise<readonly CliMcpServerInfo[]> {
    const payload: MCPServerConfig = {
      name: config.name,
      transport: config.transport,
      scope: config.scope,
      ...(config.description !== undefined
        ? { description: config.description }
        : {}),
      ...(config.enabled !== undefined ? { enabled: config.enabled } : {}),
      ...(config.useTools !== undefined
        ? {
            useTools:
              config.useTools === null ? null : [...config.useTools],
          }
        : {}),
      ...(config.command !== undefined ? { command: config.command } : {}),
      ...(config.args !== undefined ? { args: [...config.args] } : {}),
      ...(config.env !== undefined ? { env: { ...config.env } } : {}),
      ...(config.url !== undefined ? { url: config.url } : {}),
      ...(config.headers !== undefined
        ? { headers: { ...config.headers } }
        : {}),
    };
    const data = await this.core.addMCPServer(payload);
    return normalizeMcpServerList(data);
  }

  public async removeMCPServer(
    name: string,
  ): Promise<readonly CliMcpServerInfo[]> {
    const data = await this.core.removeMCPServer(name);
    return normalizeMcpServerList(data);
  }

  public async reconnectMCPServer(
    name: string,
  ): Promise<readonly CliMcpServerInfo[]> {
    const data = await this.core.reconnectMCPServer(name);
    return normalizeMcpServerList(data);
  }

  public async enableMCPServer(
    name: string,
  ): Promise<readonly CliMcpServerInfo[]> {
    const data = await this.core.enableMCPServer(name);
    return normalizeMcpServerList(data);
  }

  public async disableMCPServer(
    name: string,
  ): Promise<readonly CliMcpServerInfo[]> {
    const data = await this.core.disableMCPServer(name);
    return normalizeMcpServerList(data);
  }

  public async updateMCPUseTools(
    name: string,
    toolNames: readonly string[] | null,
  ): Promise<readonly CliMcpServerInfo[]> {
    const data = await this.core.updateMCPUseTools(
      name,
      toolNames === null ? null : [...toolNames],
    );
    return normalizeMcpServerList(data);
  }

  public onMCPServerStatus(
    listener: (info: CliMcpServerInfo) => void,
  ): () => void {
    const handler = (data: MCPServerStatusData) => {
      if (!data?.config?.name) return;
      listener(normalizeMcpServerInfo(data));
    };
    this.core.on<MCPServerStatusData>('mcp:server:status', handler);
    return () => {
      this.core.off<MCPServerStatusData>('mcp:server:status', handler);
    };
  }

  // ===== Skills 管理 =====

  public async getSkillsInfo(refresh?: boolean): Promise<readonly CliSkillInfo[]> {
    const list = await this.core.getSkillsInfo(false, refresh);
    return (list ?? []).map(normalizeSkillInfo);
  }

  public async enableSkill(name: string): Promise<readonly CliSkillInfo[]> {
    await this.core.enableSkill(name);
    return this.getSkillsInfo(true);
  }

  public async disableSkill(name: string): Promise<readonly CliSkillInfo[]> {
    await this.core.disableSkill(name);
    return this.getSkillsInfo(true);
  }

  public async removeSkill(name: string): Promise<readonly CliSkillInfo[]> {
    await this.core.removeSkillConf(name);
    return this.getSkillsInfo(true);
  }

  // ===== Agents 管理 =====

  public async getAgentsInfo(refresh?: boolean): Promise<readonly CliAgentInfo[]> {
    const list = await this.core.getAgentsInfo(false, refresh);
    return (list ?? []).map(normalizeAgentInfo);
  }

  public async addAgent(
    agent: CliCreateAgentInput,
  ): Promise<readonly CliAgentInfo[]> {
    const payload: AgentConfig = {
      name: agent.name,
      description: agent.description,
      tools: agent.tools === '*' ? '*' : [...agent.tools],
      model: agent.model,
      prompt: agent.prompt,
      locate: agent.locate,
    };
    await this.core.addAgentConf(payload);
    return this.getAgentsInfo(true);
  }

  public async removeAgent(name: string): Promise<readonly CliAgentInfo[]> {
    await this.core.removeAgentConf(name);
    return this.getAgentsInfo(true);
  }

  // ===== Custom Commands 管理 =====

  public async getCommandsInfo(
    refresh?: boolean,
  ): Promise<readonly CliCustomCommandInfo[]> {
    const list = await this.core.getCommandsInfo(false, refresh);
    return (list ?? []).map(normalizeCommandInfo);
  }

  public async addCommand(
    command: CliCreateCommandInput,
  ): Promise<readonly CliCustomCommandInfo[]> {
    const payload: CommandConfig = {
      name: command.name,
      description: command.description,
      ...(command.argumentHint !== undefined
        ? { argumentHint: command.argumentHint }
        : {}),
      prompt: command.prompt,
      locate: command.locate,
    };
    await this.core.addCommandConf(payload);
    return this.getCommandsInfo(true);
  }

  public async removeCommand(
    name: string,
  ): Promise<readonly CliCustomCommandInfo[]> {
    await this.core.removeCommandConf(name);
    return this.getCommandsInfo(true);
  }

  // ===== Rules & Memory 管理 =====

  public async getRuleInfo(refresh?: boolean): Promise<readonly CliRuleInfo[]> {
    const data = await this.core.getRuleInfo(refresh);
    return normalizeRuleList(data as RuleConfig | RuleConfig[] | null);
  }

  public async getMemoryInfo(
    refresh?: boolean,
  ): Promise<readonly CliMemoryInfo[]> {
    const data = await this.core.getMemoryInfo(refresh);
    return normalizeMemoryList(data as MemoryConfig | MemoryConfig[] | null);
  }

  // ===== Hooks 管理 =====

  public async getHooksInfo(refresh?: boolean): Promise<CliHooksInfo> {
    const data = await this.core.getHooksInfo(refresh);
    return normalizeHooksInfo(data);
  }

  public async addHook(hookConf: CliCreateHookInput): Promise<CliHooksInfo> {
    const payload: HookConfig = {
      scope: hookConf.scope,
      event: hookConf.event,
      command: hookConf.command,
      ...(hookConf.matcher !== undefined ? { matcher: hookConf.matcher } : {}),
      ...(hookConf.timeout !== undefined ? { timeout: hookConf.timeout } : {}),
      ...(hookConf.failClosed !== undefined
        ? { failClosed: hookConf.failClosed }
        : {}),
    };
    const data = await this.core.addHook(payload);
    return normalizeHooksInfo(data);
  }

  public async removeHook(id: string): Promise<CliHooksInfo> {
    const data = await this.core.removeHook(id);
    return normalizeHooksInfo(data);
  }

  public async enableHook(id: string): Promise<CliHooksInfo> {
    const data = await this.core.enableHook(id);
    return normalizeHooksInfo(data);
  }

  public async disableHook(id: string): Promise<CliHooksInfo> {
    const data = await this.core.disableHook(id);
    return normalizeHooksInfo(data);
  }

  // ===== Plugins 市场与管理 =====

  public async getMarketplacePluginsInfo(): Promise<CliMarketplacePluginsInfo> {
    const data = await this.core.getMarketplacePluginsInfo();
    return normalizeMarketplacePluginsInfo(data);
  }

  public async refreshMarketplacePluginsInfo(): Promise<CliMarketplacePluginsInfo> {
    const data = await this.core.refreshMarketplacePluginsInfo();
    return normalizeMarketplacePluginsInfo(data);
  }

  public async addMarketplaceFromGit(
    repo: string,
  ): Promise<CliMarketplacePluginsInfo> {
    const data = await this.core.addMarketplaceFromGit(repo);
    return normalizeMarketplacePluginsInfo(data);
  }

  public async addMarketplaceFromDirectory(
    dirPath: string,
  ): Promise<CliMarketplacePluginsInfo> {
    const data = await this.core.addMarketplaceFromDirectory(dirPath);
    return normalizeMarketplacePluginsInfo(data);
  }

  public async updateMarketplace(
    marketplaceName: string,
  ): Promise<CliMarketplacePluginsInfo> {
    const data = await this.core.updateMarketplace(marketplaceName);
    return normalizeMarketplacePluginsInfo(data);
  }

  public async removeMarketplace(
    marketplaceName: string,
  ): Promise<CliMarketplacePluginsInfo> {
    const data = await this.core.removeMarketplace(marketplaceName);
    return normalizeMarketplacePluginsInfo(data);
  }

  public async installPlugin(
    pluginName: string,
    marketplaceName: string,
    scope: CliInstallPluginScope,
  ): Promise<CliMarketplacePluginsInfo> {
    const data = await this.core.installPlugin(
      pluginName,
      marketplaceName,
      scope as PluginScopeKind,
      scope === 'project' ? this.workingDir : undefined,
    );
    return normalizeMarketplacePluginsInfo(data);
  }

  public async uninstallPlugin(
    pluginName: string,
    marketplaceName: string,
    scope: CliPluginScope,
  ): Promise<CliMarketplacePluginsInfo> {
    const data = await this.core.uninstallPlugin(
      pluginName,
      marketplaceName,
      scope as PluginScopeKind,
      scope === 'project' ? this.workingDir : undefined,
    );
    return normalizeMarketplacePluginsInfo(data);
  }

  public async enablePlugin(
    pluginName: string,
    marketplaceName: string,
    scope: CliPluginScope,
  ): Promise<CliMarketplacePluginsInfo> {
    const data = await this.core.enablePlugin(
      pluginName,
      marketplaceName,
      scope as PluginScopeKind,
      scope === 'project' ? this.workingDir : undefined,
    );
    return normalizeMarketplacePluginsInfo(data);
  }

  public async disablePlugin(
    pluginName: string,
    marketplaceName: string,
    scope: CliPluginScope,
  ): Promise<CliMarketplacePluginsInfo> {
    const data = await this.core.disablePlugin(
      pluginName,
      marketplaceName,
      scope as PluginScopeKind,
      scope === 'project' ? this.workingDir : undefined,
    );
    return normalizeMarketplacePluginsInfo(data);
  }

  public async updatePlugin(
    pluginName: string,
    marketplaceName: string,
    scope: CliPluginScope,
  ): Promise<CliMarketplacePluginsInfo> {
    const data = await this.core.updatePlugin(
      pluginName,
      marketplaceName,
      scope as PluginScopeKind,
      scope === 'project' ? this.workingDir : undefined,
    );
    return normalizeMarketplacePluginsInfo(data);
  }

  // ===== Design 设计资源管理 =====

  public async getDesignSkillsInfo(
    refresh?: boolean,
  ): Promise<readonly CliDesignSkillInfo[]> {
    const list = await this.core.getDesignSkillsInfo(refresh);
    return (list ?? []).map(normalizeDesignSkillInfo);
  }

  public async getDesignSystemsInfo(
    refresh?: boolean,
  ): Promise<readonly CliDesignSystemInfo[]> {
    const list = await this.core.getDesignSystemsInfo(refresh);
    return (list ?? []).map(normalizeDesignSystemInfo);
  }

  // ===== Cron 定时任务管理 =====

  public async getCronTasks(): Promise<readonly CliCronTask[]> {
    const list = await this.core.getCronTasks();
    return (list ?? []).map(normalizeCronTask);
  }

  public deleteCronTask(id: string): boolean {
    return this.core.deleteCronTask(id);
  }

  public enableCronTask(id: string): boolean {
    return this.core.enableCronTask(id);
  }

  public disableCronTask(id: string): boolean {
    return this.core.disableCronTask(id);
  }

  public onCronUpdate(listener: () => void): () => void {
    const handler = (_data: CronUpdateData) => {
      listener();
    };
    this.core.on<CronUpdateData>('cron:update', handler);
    return () => {
      this.core.off<CronUpdateData>('cron:update', handler);
    };
  }

  // ===== Usage 使用统计 =====

  public async getUsageStats(): Promise<CliUsageStatsData> {
    const data = await this.core.getUsageStats({ product: USAGE_PRODUCT });
    return normalizeUsageStatsData(data);
  }

  public async clearUsageStats(): Promise<void> {
    await this.core.clearUsageStats(USAGE_PRODUCT);
  }

  public async getModelData(): Promise<CliModelData> {
    const data = await this.core.getModelData();
    return normalizeModelData(data);
  }

  public async addModel(
    config: CliModelConfig,
    skipValidation?: boolean,
  ): Promise<CliModelData> {
    const data = await this.core.addModel(
      config as ModelConfig,
      skipValidation,
    );
    return normalizeModelData(data);
  }

  public async delModel(modelName: string): Promise<CliModelData> {
    const data = await this.core.delModel(modelName);
    return normalizeModelData(data);
  }

  public async switchModel(modelName: string): Promise<CliModelData> {
    const data = await this.core.switchModel(modelName);
    return normalizeModelData(data);
  }

  public async applyTaskModel(config: CliTaskModelConfig): Promise<CliModelData> {
    const data = await this.core.applyTaskModel(config as TaskConfig);
    return normalizeModelData(data);
  }

  public getModelProfile(
    provider: string,
    modelName: string,
  ): CliModelProfile | null {
    const profile = this.core.getModelProfile(provider, modelName);
    if (!profile) return null;
    return {
      name: profile.name,
      provider: profile.provider,
      modelName: profile.modelName,
      baseURL: profile.baseURL,
      apiKey: profile.apiKey,
      maxTokens: profile.maxTokens,
      contextLength: profile.contextLength,
      adapt: profile.adapt,
      thinkingHistoryPolicy: profile.thinkingHistoryPolicy,
    };
  }

  public async fetchAvailableModels(
    params: CliFetchModelsParams,
  ): Promise<CliFetchModelsResult> {
    const res = await this.core.fetchAvailableModels(params as FetchModelsParams);
    return {
      success: Boolean(res?.success),
      models: Array.isArray(res?.models)
        ? res.models.map((m) => ({
            id: m.id,
            name: m.name || m.id,
            ownedBy: m.ownedBy,
          }))
        : undefined,
      message: res?.message,
    };
  }

  public async testApiConnection(
    params: CliApiTestParams,
  ): Promise<CliApiTestResult> {
    const res = await this.core.testApiConnection(params as ApiTestParams);
    return {
      success: Boolean(res?.success),
      message: res?.message ?? '',
    };
  }

  public getModelAdapter(
    provider: string,
    modelName: string,
    baseURL: string,
  ): ModelAdapterType {
    return this.core.getModelAdapter(provider, modelName, baseURL);
  }

  public updateCoreConfig(patch: Partial<CoreSyncableConfig>): void {
    const sanitized = extractCoreConfigPatch(patch);
    if (Object.keys(sanitized).length === 0) return;
    this.core.updateCoreConfig(sanitized as UpdatableCoreConfig);
  }

  public updateCoreConfByKey<K extends keyof CoreSyncableConfig>(
    key: K,
    value: CoreSyncableConfig[K],
  ): void {
    if (!isCoreSyncableKey(key)) return;
    this.core.updateCoreConfByKey(
      key as UpdatableCoreConfigKeys,
      value as UpdatableCoreConfig[UpdatableCoreConfigKeys],
    );
  }

  public async createSessionController(
    options: CreateCliSessionOptions,
  ): Promise<SessionController> {
    const modelData = await this.getModelData();
    const initialModel =
      options.model ||
      options.hydratedSnapshot?.model ||
      modelData.modelName ||
      '';

    const created = await this.core.createSession({
      ...(options.sessionId ? { sessionId: options.sessionId } : {}),
      permissionLevel: options.permissionLevel as CorePermissionLevel,
      agentMode: options.agentMode as CoreAgentMode,
      ...(initialModel ? { mainModel: initialModel } : {}),
    });

    if (!created.ok) {
      throw new Error(
        `Failed to create session${created.code ? ` [${created.code}]` : ''}: ${created.error}`,
      );
    }

    const session = created.session;
    const store = new SessionStore({
      sessionId: session.sessionId,
      workingDir: this.workingDir,
      model: initialModel,
      availableModels: modelData.modelList,
      agentMode: options.agentMode,
      permissionLevel: options.permissionLevel,
      ready: true,
      hydratedSnapshot: options.hydratedSnapshot,
    });

    const controller = new CoreSessionController(this.core, session, store);

    // Sync initial model info from session in case core pinned a specific model
    try {
      const sessionModel = await session.getModelData();
      if (sessionModel) {
        store.dispatch({
          type: 'model:update',
          data: {
            modelName: sessionModel.modelName || initialModel,
            modelList: sessionModel.modelList ?? modelData.modelList,
          },
        });
      }
    } catch {
      // Ignore model refresh error on startup; initial modelData already populated
    }

    // Backfill active/paused goal from core if present (e.g. resumed session)
    try {
      const initialGoal = session.getGoal();
      if (initialGoal !== undefined) {
        store.dispatch({
          type: 'goal:update',
          data: { goal: initialGoal ?? null },
        });
      }
    } catch {
      // Ignore goal backfill errors
    }

    return controller;
  }

  public deleteSessionHistory(sessionId: string, projectPath?: string): void {
    try {
      this.core.deleteSessionHistory(sessionId, projectPath ?? this.workingDir);
    } catch {
      // Ignore if core has no history for this session
    }
  }

  public async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    await this.core.dispose();
  }
}

class CoreSessionController implements SessionController {
  private readonly unbinders: Array<() => void> = [];
  private readonly handoffListeners = new Set<(data: HandoffReadyData) => void>();
  private handoffStartCommittedLen: number | null = null;
  private handoffWrittenDocPath: string | undefined;
  private handoffLang: 'zh' | 'en' = 'zh';
  private turnAbnormal = false;
  private prevSessionState: SessionState = 'idle';
  private disposed = false;

  constructor(
    private readonly core: SemaCore,
    private readonly session: SemaSession,
    private readonly store: SessionStore,
  ) {
    this.bindEvents();
  }

  public getSnapshot(): SessionSnapshot {
    return this.store.getSnapshot();
  }

  public subscribe(listener: SessionSnapshotListener): () => void {
    return this.store.subscribe(listener);
  }

  public sendInput(
    input: string,
    originalInput?: string,
    attachments?: readonly ImageAttachmentInput[],
  ): void {
    const coreAttachments: InputImageAttachment[] | undefined =
      attachments && attachments.length > 0
        ? attachments.map((att) => ({
            type: 'image',
            data: att.data,
            media_type: att.media_type,
            ...(att.path ? { path: att.path } : {}),
          }))
        : undefined;
    this.session.processUserInput(input, originalInput ?? input, coreAttachments);
  }

  public interrupt(): void {
    this.session.interrupt();
  }

  public clearSession(): void {
    // Delegate `/clear` to core so context history is cleared too;
    // core emits `session:cleared` which resets our SessionStore.
    this.session.processUserInput('/clear', '/clear');
  }

  public respondPermission(
    toolId: string,
    toolName: string,
    selected: string,
  ): boolean {
    const pending = this.store
      .getSnapshot()
      .pendingQueue.find(
        (item) =>
          item.kind === 'tool_permission' && item.request.toolId === toolId,
      );
    const denied = selected !== 'agree' && selected !== 'allow';
    const ok = this.session.respondToToolPermission({
      toolId,
      toolName,
      selected,
    });
    this.store.dispatch({
      type: 'local:permission:resolved',
      data: {
        toolId,
        toolName,
        title:
          pending?.kind === 'tool_permission'
            ? pending.request.title
            : toolName,
        selected,
        denied,
      },
    });
    return ok;
  }

  public respondPickOption(
    agentId: string,
    answers: string | null,
    interactionId?: string,
  ): boolean {
    const ok = this.session.respondToPickOption({
      agentId,
      answers,
    });
    this.store.dispatch({
      type: 'local:pick_option:resolved',
      data: {
        interactionId,
        agentId,
        answers,
      },
    });
    return ok;
  }

  public respondPlanExit(
    agentId: string,
    selected: PlanExitOption,
    interactionId?: string,
  ): boolean {
    const pending = this.store
      .getSnapshot()
      .pendingQueue.find(
        (item) =>
          item.kind === 'plan_exit' &&
          (interactionId ? item.id === interactionId : item.request.agentId === agentId),
      );
    const ok = this.session.respondToPlanExit({
      agentId,
      selected,
    });
    this.store.dispatch({
      type: 'local:plan_exit:resolved',
      data: {
        interactionId,
        agentId,
        selected,
        label:
          pending?.kind === 'plan_exit'
            ? pending.request.options[selected]
            : undefined,
      },
    });
    return ok;
  }

  public setMode(mode: AgentMode): void {
    this.session.updateAgentMode(mode as CoreAgentMode);
    this.store.dispatch({ type: 'local:mode:update', data: { mode } });
  }

  public setPermissionLevel(level: PermissionLevel): void {
    this.session.updatePermissionLevel(level as CorePermissionLevel);
    this.store.dispatch({ type: 'permissionLevel:update', data: { level } });
  }

  public async switchModel(modelName: string): Promise<void> {
    const result = await this.session.switchModel(modelName);
    if (result) {
      this.store.dispatch({
        type: 'model:update',
        data: {
          modelName: result.modelName || modelName,
          modelList: result.modelList ?? this.store.getSnapshot().availableModels,
        },
      });
    }
  }

  public syncModelState(modelName: string, modelList: readonly string[]): void {
    this.store.dispatch({
      type: 'model:update',
      data: {
        modelName,
        modelList: [...modelList],
      },
    });
  }

  public appendSystemNotice(
    text: string,
    level: SystemNoticeLevel = 'info',
    title?: string,
  ): void {
    this.store.dispatch({
      type: 'local:system:notice',
      data: { level, title, text },
    });
  }

  public getTaskList(): readonly BackgroundTaskItem[] {
    const items: TaskListItem[] = this.session.getTaskList();
    return items.map((item) => ({
      taskId: item.taskId,
      pid: item.pid,
      type: item.type,
      status: item.status,
      command: item.command,
      filepath: item.filepath,
      agentType: item.agentType,
      progress: item.progress,
      foreground: item.foreground,
      startTime: item.startTime,
      endTime: item.endTime,
    }));
  }

  public getTaskOutput(taskId: string): string {
    return this.session.getTaskOutput(taskId);
  }

  public watchTask(
    taskId: string,
    onDelta: (delta: string) => void,
  ): () => void {
    return this.session.watchTask(taskId, onDelta);
  }

  public stopTask(taskId: string): boolean {
    return this.session.stopTask(taskId);
  }

  public stopAllTasks(): number {
    return this.session.stopAllTasks();
  }

  public transferAgentToBackground(taskId: string): boolean {
    return this.session.transferAgentToBackground(taskId);
  }

  public async getFileChanges(): Promise<readonly FileChangeSummary[]> {
    const items: FileChangeItem[] = await this.session.getFileChanges();
    return items.map((item) => ({
      filePath: item.filePath,
      displayPath: item.displayPath,
      state: item.state,
      status: item.status,
      baselineExists: item.baselineExists,
      additions: item.additions,
      removals: item.removals,
      line: item.line,
      rawChanged: item.rawChanged,
    }));
  }

  public async getFileDiff(filePath: string): Promise<FileDiffData> {
    const diff: FileDiffResult = await this.session.getFileDiff(filePath);
    return {
      filePath: diff.filePath,
      displayPath: diff.displayPath,
      state: diff.state,
      status: diff.status,
      baselineExists: diff.baselineExists,
      currentExists: diff.currentExists,
      additions: diff.additions,
      removals: diff.removals,
      line: diff.line,
      rawChanged: diff.rawChanged,
      baselineText: diff.baselineText,
      currentText: diff.currentText,
      hunks: diff.hunks?.map((h) => ({
        oldStart: h.oldStart,
        oldLines: h.oldLines,
        newStart: h.newStart,
        newLines: h.newLines,
        lines: [...h.lines],
      })),
    };
  }

  public async revertFileChanges(
    filePaths?: readonly string[],
  ): Promise<readonly RevertFileItemResult[]> {
    const results: RevertFileResult[] = await this.session.revertFileChanges(
      filePaths ? [...filePaths] : undefined,
    );
    return results.map((r) => ({
      filePath: r.filePath,
      displayPath: r.displayPath,
      action: r.action,
      error: r.error,
    }));
  }

  public getForkPreview(messageUuid: string): ForkPreviewData {
    const preview: ForkPreview = this.session.getForkPreview(messageUuid);
    return {
      messageUuid: preview.messageUuid,
      canRestoreFiles: preview.canRestoreFiles,
      files: preview.files.map((f) => ({
        filePath: f.filePath,
        displayPath: f.displayPath,
        effect: f.effect,
        additions: f.additions,
        removals: f.removals,
        binary: f.binary,
      })),
    };
  }

  public async fork(
    messageUuid: string,
    options?: ForkExecOptions,
  ): Promise<ForkExecResult> {
    const result: ForkResult = await this.session.fork(
      messageUuid,
      options as ForkOptions | undefined,
    );
    if (result.ok) {
      this.store.dispatch({
        type: 'local:session:truncated',
        data: { messageUuid },
      });
      return {
        ok: true,
        sessionId: result.sessionId,
        restoredFiles: [...result.restoredFiles],
      };
    }
    return { ok: false, error: result.error };
  }

  public async branch(beforeMessageUuid?: string): Promise<BranchExecResult> {
    const result: BranchResult = await this.session.branch(beforeMessageUuid);
    if (result.ok) {
      return { ok: true, sessionId: result.sessionId };
    }
    return { ok: false, error: result.error };
  }

  public getGoal(): GoalState | null {
    const goal: CoreGoalState | null = this.session.getGoal();
    return goal ?? null;
  }

  public updateGoal(text: string): GoalState | null {
    const goal: CoreGoalState | null = this.session.updateGoal(text);
    return goal ?? null;
  }

  public pauseGoal(): GoalState | null {
    const goal: CoreGoalState | null = this.session.pauseGoal();
    return goal ?? null;
  }

  public resumeGoal(): GoalState | null {
    const goal: CoreGoalState | null = this.session.resumeGoal();
    return goal ?? null;
  }

  public clearGoal(): void {
    this.session.clearGoal();
  }

  public dismissQuickChat(): void {
    this.store.dispatch({ type: 'local:quickchat:dismiss' });
  }

  public startHandoff(
    focus: string,
    displayText: string,
    lang: 'zh' | 'en',
  ): void {
    this.handoffStartCommittedLen =
      this.store.getSnapshot().committedBlocks.length;
    this.handoffWrittenDocPath = undefined;
    this.handoffLang = lang;
    this.turnAbnormal = false;
    this.session.processUserInput(
      buildHandoffInstruction(focus, lang),
      displayText,
    );
  }

  public onHandoffReady(
    listener: (data: HandoffReadyData) => void,
  ): () => void {
    this.handoffListeners.add(listener);
    return () => {
      this.handoffListeners.delete(listener);
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const unbind of this.unbinders) {
      unbind();
    }
    this.unbinders.length = 0;
    this.handoffListeners.clear();
    this.store.dispose();
    try {
      this.core.closeSession(this.session.sessionId);
    } catch {
      // Ignore if core already disposed
    }
  }

  private on<T>(event: string, handler: (data: T) => void): void {
    this.session.on<T>(event, handler);
    this.unbinders.push(() => {
      this.session.off<T>(event, handler);
    });
  }

  private bindEvents(): void {
    this.on<SessionReadyData>('session:ready', (data) => {
      let goal: GoalState | null | undefined;
      try {
        goal = this.session.getGoal() ?? null;
      } catch {
        goal = undefined;
      }
      this.store.dispatch({
        type: 'session:ready',
        data: {
          sessionId: data.sessionId,
          workingDir: data.workingDir,
          usage: data.usage,
          projectInputHistory: Array.isArray(data.projectInputHistory)
            ? data.projectInputHistory
            : undefined,
          todos: Array.isArray(data.todos) ? data.todos : undefined,
          goal,
        },
      });
    });

    this.on<StateUpdateData>('state:update', (data) => {
      const prevState = this.prevSessionState;
      this.prevSessionState = data.state;

      if (data.state === 'processing') {
        this.turnAbnormal = false;
      }

      this.store.dispatch({ type: 'state:update', data: { state: data.state } });

      if (data.state === 'idle' && this.handoffStartCommittedLen !== null) {
        const handoffStart = this.handoffStartCommittedLen;
        const handoffWritten = this.handoffWrittenDocPath;
        const lang = this.handoffLang;
        this.handoffStartCommittedLen = null;
        this.handoffWrittenDocPath = undefined;

        const isNormalFinish = prevState === 'processing' && !this.turnAbnormal;
        if (isNormalFinish) {
          const snap = this.store.getSnapshot();
          const turnAssistantText = snap.committedBlocks
            .slice(handoffStart)
            .filter(
              (b): b is Extract<typeof b, { kind: 'assistant' }> =>
                b.kind === 'assistant',
            )
            .map((b) => b.text)
            .join('\n\n');
          const result = extractHandoffResult(
            turnAssistantText,
            t(lang, 'handoff.fallbackPrompt'),
            handoffWritten,
          );
          if (result) {
            const payload: HandoffReadyData = {
              prompt: result.prompt,
              docPath: result.docPath,
              agentMode: snap.agentMode,
              permissionLevel: snap.permissionLevel,
              model: snap.model,
            };
            for (const listener of this.handoffListeners) {
              listener(payload);
            }
          }
        }
      }
    });

    this.on<InputProcessingData>('input:processing', (data) => {
      const attachments =
        Array.isArray(data.attachments) && data.attachments.length > 0
          ? data.attachments.map((att) => ({
              source: att.path ? att.path.split(/[\\/]/).pop() || 'clipboard' : 'clipboard',
              mediaType: att.media_type,
              bytes: Math.floor((att.data.length * 3) / 4),
            }))
          : undefined;
      this.store.dispatch({
        type: 'input:processing',
        data: {
          inputId: data.inputId,
          input: data.input,
          originalInput: data.originalInput,
          attachments,
          injected: Boolean(data.injected),
          source: data.source,
          goal: data.goal,
        },
      });
    });

    this.on<InputRetractedData>('input:retracted', (data) => {
      this.store.dispatch({
        type: 'input:retracted',
        data: {
          inputId: data.inputId,
          input: data.input,
          originalInput: data.originalInput,
        },
      });
    });

    this.on<InputPredictData>('input:predict', (data) => {
      this.store.dispatch({
        type: 'input:predict',
        data: {
          prediction: data?.prediction ?? '',
        },
      });
    });

    this.on<ThinkingChunkData>('message:thinking:chunk', (data) => {
      this.store.dispatch({
        type: 'message:thinking:chunk',
        data: { id: data.id || 'default-stream', delta: data.delta ?? '' },
      });
    });

    this.on<TextChunkData>('message:text:chunk', (data) => {
      this.store.dispatch({
        type: 'message:text:chunk',
        data: { id: data.id || 'default-stream', delta: data.delta ?? '' },
      });
    });

    this.on<MessageCompleteData>('message:complete', (data) => {
      this.store.dispatch({
        type: 'message:complete',
        data: {
          id: data.id || 'default-stream',
          agentId: data.agentId,
          reasoning: data.reasoning ?? '',
          content: data.content ?? '',
          hasToolCalls: Boolean(data.hasToolCalls),
        },
      });
    });

    this.on<ToolPermissionRequestData>('tool:permission:request', (data) => {
      this.store.dispatch({
        type: 'tool:permission:request',
        data: {
          agentId: data.agentId,
          toolId: data.toolId,
          toolName: data.toolName,
          title: data.title,
          content: data.content,
          options: data.options,
        },
      });
    });

    this.on<ToolPermissionAutoData>('tool:permission:auto', (data) => {
      this.store.dispatch({
        type: 'tool:permission:auto',
        data: {
          agentId: data.agentId,
          toolId: data.toolId,
          toolName: data.toolName,
          content: data.content,
        },
      });
    });

    this.on<ToolExecutionChunkData>('tool:execution:chunk', (data) => {
      this.store.dispatch({
        type: 'tool:execution:chunk',
        data: {
          agentId: data.agentId,
          toolId: data.toolId,
          toolName: data.toolName,
          title: data.title,
          summary: data.summary,
          content: data.content,
          interrupted: data.interrupted,
        },
      });
    });

    this.on<ToolExecutionCompleteData>('tool:execution:complete', (data) => {
      if (this.handoffStartCommittedLen !== null) {
        const found = extractWrittenHandoffDocPath(
          data.toolName,
          data.title,
          data.content,
        );
        if (found) {
          this.handoffWrittenDocPath = found;
        }
      }
      this.store.dispatch({
        type: 'tool:execution:complete',
        data: {
          agentId: data.agentId,
          toolId: data.toolId,
          toolName: data.toolName,
          title: data.title,
          summary: data.summary,
          content: data.content,
          interrupted: data.interrupted,
        },
      });
    });

    this.on<ToolExecutionErrorData>('tool:execution:error', (data) => {
      this.store.dispatch({
        type: 'tool:execution:error',
        data: {
          agentId: data.agentId,
          toolId: data.toolId,
          toolName: data.toolName,
          title: data.title,
          content: data.content,
        },
      });
    });

    this.on<TaskAgentStartData>('task:agent:start', (data) => {
      this.store.dispatch({
        type: 'task:agent:start',
        data: {
          taskId: data.taskId,
          agent_type: data.agent_type,
          title: data.title,
          instructions: data.instructions,
          background: data.background,
        },
      });
    });

    this.on<TaskAgentEndData>('task:agent:end', (data) => {
      this.store.dispatch({
        type: 'task:agent:end',
        data: {
          taskId: data.taskId,
          status: data.status,
          content: data.content ?? '',
        },
      });
    });

    this.on<TaskStartData>('task:start', (data) => {
      if (!data?.taskId) return;
      this.store.dispatch({
        type: 'task:start',
        data: {
          taskId: data.taskId,
          pid: data.pid,
          command: data.command ?? data.taskId,
          filepath: data.filepath,
          status: data.status ?? 'running',
          type: data.type ?? 'RunShell',
          agentType: data.agentType,
          progress: data.progress,
        },
      });
    });

    this.on<TaskEndData>('task:end', (data) => {
      if (!data?.taskId) return;
      this.store.dispatch({
        type: 'task:end',
        data: {
          taskId: data.taskId,
          status: data.status,
          summary: data.summary ?? '',
        },
      });
    });

    this.on<TaskProgressData>('task:progress', (data) => {
      this.store.dispatch({
        type: 'task:progress',
        data: {
          taskId: data.taskId,
          progress: data.progress,
          current: data.current,
          total: data.total,
        },
      });
    });

    this.on<TaskTransferData>('task:transfer', (data) => {
      this.store.dispatch({
        type: 'task:transfer',
        data: {
          taskId: data.taskId,
          pid: data.pid,
          command: data.command,
          filepath: data.filepath,
          status: data.status,
          type: data.type,
          agentType: data.agentType,
          progress: data.progress,
        },
      });
    });

    this.on<SessionInterruptedData>('session:interrupted', (data) => {
      this.turnAbnormal = true;
      this.store.dispatch({
        type: 'session:interrupted',
        data: { agentId: data.agentId, content: data.content },
      });
    });

    this.on<SessionErrorData>('session:error', (data) => {
      this.turnAbnormal = true;
      this.store.dispatch({
        type: 'session:error',
        data: {
          type: data.type,
          error: {
            code: data.error?.code,
            message: data.error?.message ?? 'Unknown session error',
          },
        },
      });
    });

    this.on<SessionClearedData>('session:cleared', (data) => {
      this.store.dispatch({
        type: 'session:cleared',
        data: { sessionId: data?.sessionId ?? null },
      });
    });

    this.on<PermissionLevelUpdateData>('permissionLevel:update', (data) => {
      this.store.dispatch({
        type: 'permissionLevel:update',
        data: { level: data.level as PermissionLevel },
      });
    });

    this.on<ModelUpdateData>('model:update', (data) => {
      this.store.dispatch({
        type: 'model:update',
        data: {
          modelName: data.modelName ?? '',
          modelList: data.modelList ?? [],
        },
      });
    });

    this.on<ConversationUsageData>('conversation:usage', (data) => {
      if (data?.usage) {
        this.store.dispatch({
          type: 'conversation:usage',
          data: { usage: data.usage },
        });
      }
    });

    this.on<TodosUpdateData>('todos:update', (data) => {
      this.store.dispatch({
        type: 'todos:update',
        data: Array.isArray(data) ? data : [],
      });
    });

    this.on<TopicUpdateData>('topic:update', (data) => {
      if (data?.title) {
        this.store.dispatch({
          type: 'topic:update',
          data: {
            isNewTopic: Boolean(data.isNewTopic),
            title: data.title,
          },
        });
      }
    });

    this.on<FileReferenceData>('file:reference', (data) => {
      if (Array.isArray(data?.references) && data.references.length > 0) {
        this.store.dispatch({
          type: 'file:reference',
          data: { references: data.references },
        });
      }
    });

    this.on<CompactExecData>('compact:exec', (data) => {
      if (data) {
        this.store.dispatch({
          type: 'compact:exec',
          data: {
            errMsg: data.errMsg,
            mode: data.mode,
            reason: data.reason,
            tokenBefore: data.tokenBefore ?? 0,
            tokenCompact: data.tokenCompact ?? 0,
            compactRate: data.compactRate ?? 0,
          },
        });
      }
    });

    this.on<CompactMicroData>('compact:micro', (data) => {
      if (data) {
        this.store.dispatch({
          type: 'compact:micro',
          data: {
            clearedCount: data.clearedCount ?? 0,
            estimatedSavedTokens: data.estimatedSavedTokens ?? 0,
            estimatedTokenAfter: data.estimatedTokenAfter ?? 0,
            skippedFullCompact: Boolean(data.skippedFullCompact),
          },
        });
      }
    });

    this.on<PickOptionRequestData>('pick:option:request', (data) => {
      if (data && Array.isArray(data.questions)) {
        this.store.dispatch({
          type: 'pick:option:request',
          data: {
            agentId: data.agentId || 'main',
            questions: data.questions,
            estimatedTime: data.estimatedTime,
            intro: data.intro,
          },
        });
      }
    });

    this.on<PlanExitRequestData>('plan:exit:request', (data) => {
      if (data) {
        this.store.dispatch({
          type: 'plan:exit:request',
          data: {
            agentId: data.agentId || 'main',
            planFilePath: data.planFilePath ?? '',
            planContent: data.planContent ?? '',
            options: {
              startEditing: data.options?.startEditing || '开始代码编辑',
              clearContextAndStart:
                data.options?.clearContextAndStart || '清理上下文并开始代码编辑',
            },
          },
        });
      }
    });

    this.on<PlanImplementData>('plan:implement', (data) => {
      if (data) {
        this.store.dispatch({
          type: 'plan:implement',
          data: {
            planFilePath: data.planFilePath ?? '',
            planContent: data.planContent ?? '',
          },
        });
      }
    });

    this.on<HookNoticeData>('hook:notice', (data) => {
      if (data?.message) {
        this.store.dispatch({
          type: 'hook:notice',
          data: {
            kind: data.kind,
            hookEvent: data.hookEvent,
            message: data.message,
          },
        });
      }
    });

    this.on<GoalUpdateData>('goal:update', (data) => {
      if (data) {
        this.store.dispatch({
          type: 'goal:update',
          data: {
            goal: data.goal ?? null,
            reason: data.reason,
          },
        });
      }
    });

    this.on<quickchatResponseData>('quickchat:response', (data) => {
      if (data) {
        this.store.dispatch({
          type: 'quickchat:response',
          data: {
            question: data.question ?? '',
            content: data.content ?? '',
          },
        });
      }
    });
  }
}
