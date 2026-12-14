import { SemaCore, SemaSession } from 'sema-core';
import {
    CreateSessionOptions,
    CreateSessionResult,
    SemaCoreConfig,
    ModelConfig,
    TaskConfig,
    FetchModelsParams,
    FetchModelsResult,
    ApiTestParams,
    ApiTestResult,
    ModelUpdateData,
    ModelProfile,
    ImageModelConfig,
    ImageModelProfile,
    UpdatableCoreConfig,
    ToolInfo,
    MarketplacePluginsInfo,
    PluginScopeKind,
    AgentConfig,
    SkillConfig,
    CommandConfig,
    MCPServerConfig,
    MCPServerInfo,
    MemoryConfig,
    RuleConfig,
    HooksInfo,
    HookConfig,
    TaskListItem,
    CronTask,
    UsageStatsData,
    PermissionLevel
} from 'sema-core/types';

import { SystemConfigManager } from '../managers/SystemConfigManager';
import { REVIEWER_AGENT } from '../utils/reviewerAgent';
import { normalizePermissionLevel } from '../webview/config/default/defaultConfig';

/** 进程级事件类型（与 sema-core 的 ProcessEvent 对齐） */
export type ProcessEventName = 'cron:update' | 'mcp:server:status';

/** UI 层支持同时打开的会话数量上限 */
export const MAX_SESSIONS = 5;
/** 使用统计的产品标识：传给 core 即启用采集，读取时按它过滤本产品的数据 */
export const USAGE_PRODUCT = 'sema-code-vscode';
const LOCAL_SYSTEM_CONFIG_KEYS = new Set(['enablePet', 'showThinkingText', 'defaultPermissionLevel', 'enableBrowserControl', 'modelOrder', 'imageModelOrder']);

function toCoreSystemConfig(config: Record<string, any>): UpdatableCoreConfig {
    const coreConfig = { ...config };
    for (const key of LOCAL_SYSTEM_CONFIG_KEYS) {
        delete coreConfig[key];
    }
    return coreConfig as UpdatableCoreConfig;
}

/** 触发全局模型数据变化的操作；switchModel / applyTaskModel 会改全局主模型指针，需同步到活跃会话 */
export type ModelUpdateOrigin = 'addModel' | 'deleteModel' | 'switchModel' | 'applyTaskModel' | 'imageModel';

export interface ProcessWrapperCallbacks {
    /** 模型配置变化（addModel / switchModel 等触发），origin 标明来源 */
    onModelUpdate?: (data: ModelUpdateData, origin: ModelUpdateOrigin) => void;
    /** 配置页任务面板请求查看子代理详情，sessionId 为任务所属会话 */
    onOpenAgentDetail?: (taskId: string, sessionId?: string) => void;
}

/**
 * SemaProcessWrapper —— 进程级 wrapper
 * 持有唯一的 SemaCore 实例，负责会话池管理与全局配置（模型 / MCP / 插件 / agents / cron 等）。
 * 单个会话的交互见 SemaSessionWrapper。
 */
export class SemaProcessWrapper {
    private semaCore: SemaCore;
    private systemConfigManager: SystemConfigManager;

    /** Sema 用户级根目录（SEMA_ROOT 环境变量优先，默认 ~/.sema）；静态暴露，供 SemaCore 实例化前与无实例工具模块统一使用 */
    public static getSemaRootDir(): string {
        return SemaCore.getSemaRootDir();
    }

    constructor(
        private readonly workingDir: string,
        systemConfigManager: SystemConfigManager,
        private callbacks: ProcessWrapperCallbacks = {}
    ) {
        this.systemConfigManager = systemConfigManager;

        const systemConfig = this.systemConfigManager.getSystemConfig();
        const disabledTools = this.systemConfigManager.getDisabledTools();

        const config: SemaCoreConfig = {
            workingDir,
            logLevel: 'error',
            ...toCoreSystemConfig(systemConfig as Record<string, any>),
            disabledTools: disabledTools,
            // 输入撤销固定开启、不出配置项：模型产出正文前被用户中断，core 改发 input:retracted（见 SemaSessionWrapper）
            enableInputRetract: true,
            maxSessions: MAX_SESSIONS,
            usageProduct: USAGE_PRODUCT,
            // 扩展内置的子代理（host 域内联，只读，正文不出现在查询接口里）。目前只有代码审查用的 Reviewer：
            // /review 与 Source Control 标题栏入口让主代理把审查交给它，见 utils/review.ts 与 utils/reviewerAgent.ts
            agents: { items: [REVIEWER_AGENT] },
        };

        this.semaCore = new SemaCore(config);
    }

    // ===== 会话池 =====

    public createSession(opts: CreateSessionOptions = {}): Promise<CreateSessionResult> {
        return this.semaCore.createSession(opts);
    }

    public getSession(sessionId: string): SemaSession | undefined {
        return this.semaCore.getSession(sessionId);
    }

    public listSessions(): string[] {
        return this.semaCore.listSessions();
    }

    public setActiveSession(sessionId: string): boolean {
        return this.semaCore.setActiveSession(sessionId);
    }

    public closeSession(sessionId: string): boolean {
        return this.semaCore.closeSession(sessionId);
    }

    // ===== 进程级事件（MCP / Cron）=====

    public onProcessEvent<T>(event: ProcessEventName, listener: (data: T) => void): void {
        this.semaCore.on<T>(event, listener);
    }

    public offProcessEvent<T>(event: ProcessEventName, listener: (data: T) => void): void {
        this.semaCore.off<T>(event, listener);
    }

    public getSemaCore(): SemaCore {
        return this.semaCore;
    }

    /** 进程级初始化兜底（配置加载是异步的，这里只做占位等待） */
    public async waitForReady(_timeout: number = 5000): Promise<boolean> {
        return true;
    }

    // ===== 模型管理 =====

    public async addModel(config: ModelConfig, skipValidation?: boolean): Promise<ModelUpdateData> {
        const result = await this.semaCore.addModel(config, skipValidation);
        this.callbacks.onModelUpdate?.(result, 'addModel');
        return result;
    }

    public async deleteModel(modelName: string): Promise<ModelUpdateData> {
        const result = await this.semaCore.delModel(modelName);
        this.callbacks.onModelUpdate?.(result, 'deleteModel');
        return result;
    }

    /** 切换全局主模型指针（新建/加载会话的默认值）；已打开会话各自钉住创建时的模型，不受影响 */
    public async switchModel(modelName: string): Promise<ModelUpdateData> {
        const result = await this.semaCore.switchModel(modelName);
        this.callbacks.onModelUpdate?.(result, 'switchModel');
        return result;
    }

    public async applyTaskModel(config: TaskConfig): Promise<ModelUpdateData> {
        const result = await this.semaCore.applyTaskModel(config);
        this.callbacks.onModelUpdate?.(result, 'applyTaskModel');
        return result;
    }

    public getModelData(): Promise<ModelUpdateData> {
        return this.semaCore.getModelData();
    }

    /**
     * 按配置页拖拽保存的顺序重排模型名列表：pinned（对话模型的 main / quick、图像模型的「使用中」）固定在最前，
     * 其余按本地记录，记录里没有的新模型按 core 原顺序补尾；没记录过顺序时输出与 core 原顺序一致（只是 pinned 置顶）。
     * 纯展示顺序，core 的模型顺序没有语义（指针按名字匹配）
     */
    public sortModelList(
        names: string[],
        pinned: Array<string | undefined> = [],
        orderKey: 'modelOrder' | 'imageModelOrder' = 'modelOrder'
    ): string[] {
        const head = pinned.filter((n, i): n is string => !!n && pinned.indexOf(n) === i && names.includes(n));
        const stored = (this.systemConfigManager.getSystemConfig() as Record<string, any>)[orderKey];
        const rank = new Map<string, number>();
        if (Array.isArray(stored)) stored.forEach((n: string, i: number) => rank.set(n, i));
        const rankOf = (name: string) => rank.get(name) ?? Number.MAX_SAFE_INTEGER;
        const tail = names
            .map((name, index) => ({ name, index }))
            .filter(item => !head.includes(item.name))
            .sort((a, b) => rankOf(a.name) - rankOf(b.name) || a.index - b.index)
            .map(item => item.name);
        return [...head, ...tail];
    }

    /** 保存模型展示顺序（仅扩展本地 globalState，不推 core） */
    public async saveModelOrder(
        order: string[],
        orderKey: 'modelOrder' | 'imageModelOrder' = 'modelOrder'
    ): Promise<void> {
        await this.saveLocalSystemConfigByKey(orderKey, order);
    }

    public fetchAvailableModels(params: FetchModelsParams): Promise<FetchModelsResult> {
        return this.semaCore.fetchAvailableModels(params);
    }

    public testApiConnection(params: ApiTestParams): Promise<ApiTestResult> {
        return this.semaCore.testApiConnection(params);
    }

    public getModelAdapter(provider: string, modelName: string, baseURL: string): string | undefined {
        return this.semaCore.getModelAdapter(provider, modelName, baseURL);
    }

    /** 按 (provider, modelName) 取单个模型的完整落盘配置（含明文 apiKey），配置页编辑模型时回填表单用 */
    public getModelProfile(provider: string, modelName: string): ModelProfile | null {
        return this.semaCore.getModelProfile(provider, modelName);
    }

    // ===== 图像模型（与对话模型分开存放；变更只刷新列表，不涉及主模型指针同步）=====

    public async addImageModel(config: ImageModelConfig): Promise<ModelUpdateData> {
        const result = await this.semaCore.addImageModel(config);
        this.callbacks.onModelUpdate?.(result, 'imageModel');
        return result;
    }

    public async deleteImageModel(modelName: string): Promise<ModelUpdateData> {
        const result = await this.semaCore.delImageModel(modelName);
        this.callbacks.onModelUpdate?.(result, 'imageModel');
        return result;
    }

    /** 切换图像模型指针；传空串表示停用文生图 */
    public async switchImageModel(modelName: string): Promise<ModelUpdateData> {
        const result = await this.semaCore.switchImageModel(modelName);
        this.callbacks.onModelUpdate?.(result, 'imageModel');
        return result;
    }

    public getImageModelProfile(provider: string, modelName: string): ImageModelProfile | null {
        return this.semaCore.getImageModelProfile(provider, modelName);
    }

    /** 删除单个会话在 ~/.sema/history 下的历史文件（会话从历史列表删除时同步清理） */
    public deleteSessionHistory(sessionId: string): void {
        this.semaCore.deleteSessionHistory(sessionId, this.workingDir);
    }

    // ===== 工具管理 =====

    public getToolInfos(): ToolInfo[] {
        return this.semaCore.getToolInfos();
    }

    public async updateDisabledTools(disabledTools: string[] | null): Promise<void> {
        await this.systemConfigManager.saveDisabledTools(disabledTools);
        this.semaCore.updateDisabledTools(disabledTools);
    }

    // ===== 系统配置 =====

    public async updateSystemConfig(config: UpdatableCoreConfig): Promise<void> {
        await this.systemConfigManager.saveSystemConfig(config);
        this.semaCore.updateCoreConfig(toCoreSystemConfig(config as Record<string, any>));
    }

    public async updateSystemConfigByKey<K extends keyof UpdatableCoreConfig>(
        key: K,
        value: UpdatableCoreConfig[K]
    ): Promise<void> {
        await this.systemConfigManager.saveSystemConfigByKey(key, value);
        this.semaCore.updateCoreConfByKey(key, value);
    }

    /** 保存扩展端本地副作用字段（如 enablePet），仅落 globalState，不推 sema-core */
    public async saveLocalSystemConfigByKey(key: string, value: any): Promise<void> {
        await this.systemConfigManager.saveSystemConfigByKeyRaw(key, value);
    }

    public getSystemConfig(): UpdatableCoreConfig {
        return this.systemConfigManager.getSystemConfig();
    }

    /** 读系统配置里的默认权限档位（扩展端本地字段），缺失或非法回落到 defaultConfig 默认值 */
    public getDefaultPermissionLevel(): PermissionLevel {
        return normalizePermissionLevel((this.getSystemConfig() as Record<string, any>).defaultPermissionLevel);
    }

    // ===== 插件市场管理 =====

    public addMarketplaceFromGit(repo: string): Promise<MarketplacePluginsInfo> {
        return this.semaCore.addMarketplaceFromGit(repo);
    }

    public addMarketplaceFromDirectory(dirPath: string): Promise<MarketplacePluginsInfo> {
        return this.semaCore.addMarketplaceFromDirectory(dirPath);
    }

    public updateMarketplace(marketplaceName: string): Promise<MarketplacePluginsInfo> {
        return this.semaCore.updateMarketplace(marketplaceName);
    }

    public removeMarketplace(marketplaceName: string): Promise<MarketplacePluginsInfo> {
        return this.semaCore.removeMarketplace(marketplaceName);
    }

    public installPlugin(pluginName: string, marketplaceName: string, scope: PluginScopeKind, projectPath?: string): Promise<MarketplacePluginsInfo> {
        return this.semaCore.installPlugin(pluginName, marketplaceName, scope, projectPath);
    }

    public uninstallPlugin(pluginName: string, marketplaceName: string, scope: PluginScopeKind, projectPath?: string): Promise<MarketplacePluginsInfo> {
        return this.semaCore.uninstallPlugin(pluginName, marketplaceName, scope, projectPath);
    }

    public enablePlugin(pluginName: string, marketplaceName: string, scope: PluginScopeKind, projectPath?: string): Promise<MarketplacePluginsInfo> {
        return this.semaCore.enablePlugin(pluginName, marketplaceName, scope, projectPath);
    }

    public disablePlugin(pluginName: string, marketplaceName: string, scope: PluginScopeKind, projectPath?: string): Promise<MarketplacePluginsInfo> {
        return this.semaCore.disablePlugin(pluginName, marketplaceName, scope, projectPath);
    }

    public updatePlugin(pluginName: string, marketplaceName: string, scope: PluginScopeKind, projectPath?: string): Promise<MarketplacePluginsInfo> {
        return this.semaCore.updatePlugin(pluginName, marketplaceName, scope, projectPath);
    }

    public refreshMarketplacePluginsInfo(): Promise<MarketplacePluginsInfo> {
        return this.semaCore.refreshMarketplacePluginsInfo();
    }

    public getMarketplacePluginsInfo(): Promise<MarketplacePluginsInfo> {
        return this.semaCore.getMarketplacePluginsInfo();
    }

    // ===== Agent 管理 =====

    public getAgentsInfo(refresh?: boolean): Promise<AgentConfig[]> {
        return this.semaCore.getAgentsInfo(true, refresh);
    }

    public addAgentConf(agentConf: AgentConfig): Promise<AgentConfig[]> {
        return this.semaCore.addAgentConf(agentConf);
    }

    public removeAgentConf(name: string): Promise<AgentConfig[]> {
        return this.semaCore.removeAgentConf(name);
    }

    // ===== Skill 管理 =====

    public getSkillsInfo(refresh?: boolean): Promise<SkillConfig[]> {
        return this.semaCore.getSkillsInfo(true, refresh);
    }

    public removeSkillConf(name: string): Promise<SkillConfig[]> {
        return this.semaCore.removeSkillConf(name);
    }

    // 启停写入层由 core 按技能所在层决定：用户级技能写 ~/.sema（全局生效），项目级技能写 <project>/.sema
    public enableSkill(name: string): Promise<SkillConfig[]> {
        return this.semaCore.enableSkill(name);
    }

    public disableSkill(name: string): Promise<SkillConfig[]> {
        return this.semaCore.disableSkill(name);
    }

    // ===== Hooks =====

    public getHooksInfo(refresh?: boolean): Promise<HooksInfo> {
        return this.semaCore.getHooksInfo(refresh);
    }

    public addHook(hookConf: HookConfig): Promise<HooksInfo> {
        return this.semaCore.addHook(hookConf);
    }

    public removeHook(id: string): Promise<HooksInfo> {
        return this.semaCore.removeHook(id);
    }

    public enableHook(id: string): Promise<HooksInfo> {
        return this.semaCore.enableHook(id);
    }

    public disableHook(id: string): Promise<HooksInfo> {
        return this.semaCore.disableHook(id);
    }

    // ===== Design 资源 =====

    public getDesignSkillsInfo(refresh?: boolean) {
        return this.semaCore.getDesignSkillsInfo(refresh);
    }

    public getDesignSystemsInfo(refresh?: boolean) {
        return this.semaCore.getDesignSystemsInfo(refresh);
    }

    // ===== Command 管理 =====

    public getCommandsInfo(refresh?: boolean): Promise<CommandConfig[]> {
        return this.semaCore.getCommandsInfo(true, refresh);
    }

    public addCommandConf(commandConf: CommandConfig): Promise<CommandConfig[]> {
        return this.semaCore.addCommandConf(commandConf);
    }

    public removeCommandConf(name: string): Promise<CommandConfig[]> {
        return this.semaCore.removeCommandConf(name);
    }

    // ===== MCP 管理 =====

    public getMCPServerInfo(): Promise<MCPServerInfo[]> {
        return this.semaCore.getMCPServerInfo();
    }

    public refreshMCPServerInfo(): Promise<MCPServerInfo[]> {
        return this.semaCore.refreshMCPServerInfo();
    }

    public addMCPServer(mcpConfig: MCPServerConfig): Promise<MCPServerInfo[]> {
        return this.semaCore.addMCPServer(mcpConfig);
    }

    public removeMCPServer(name: string): Promise<MCPServerInfo[]> {
        return this.semaCore.removeMCPServer(name);
    }

    public reconnectMCPServer(name: string): Promise<MCPServerInfo[]> {
        return this.semaCore.reconnectMCPServer(name);
    }

    public disableMCPServer(name: string): Promise<MCPServerInfo[]> {
        return this.semaCore.disableMCPServer(name);
    }

    public enableMCPServer(name: string): Promise<MCPServerInfo[]> {
        return this.semaCore.enableMCPServer(name);
    }

    public updateMCPUseTools(name: string, toolNames: string[]): Promise<MCPServerInfo[]> {
        return this.semaCore.updateMCPUseTools(name, toolNames);
    }

    // ===== Memory / Rule =====

    public getMemoryInfo(refresh?: boolean): Promise<MemoryConfig | null> {
        return this.semaCore.getMemoryInfo(refresh);
    }

    public getRuleInfo(refresh?: boolean): Promise<RuleConfig | null> {
        return this.semaCore.getRuleInfo(refresh);
    }

    // ===== Cron 定时任务（全局）=====

    public getCronTasks(): Promise<CronTask[]> {
        return this.semaCore.getCronTasks();
    }

    public deleteCronTask(id: string): boolean {
        return this.semaCore.deleteCronTask(id);
    }

    public enableCronTask(id: string): boolean {
        return this.semaCore.enableCronTask(id);
    }

    public disableCronTask(id: string): boolean {
        return this.semaCore.disableCronTask(id);
    }

    // ===== 使用统计（core 采集落盘，这里只读取与清除）=====

    /** 本产品的使用统计：逐日聚合与累计，时间范围求和由页面完成 */
    public getUsageStats(): Promise<UsageStatsData> {
        return this.semaCore.getUsageStats({ product: USAGE_PRODUCT });
    }

    public clearUsageStats(): Promise<void> {
        return this.semaCore.clearUsageStats(USAGE_PRODUCT);
    }

    // ===== 后台任务（跨会话聚合，供配置页任务面板使用）=====

    /** 聚合所有会话的后台任务列表 */
    public getTaskList(): TaskListItem[] {
        const all: TaskListItem[] = [];
        for (const sessionId of this.semaCore.listSessions()) {
            const session = this.semaCore.getSession(sessionId);
            if (session) all.push(...session.getTaskList());
        }
        return all;
    }

    /** watchTask / stopTask 基于 taskId 全局生效，借任意会话转发即可 */
    private anySession(): SemaSession | undefined {
        const ids = this.semaCore.listSessions();
        return ids.length > 0 ? this.semaCore.getSession(ids[0]) : undefined;
    }

    public getTaskOutput(taskId: string): string {
        const session = this.anySession();
        return session ? session.getTaskOutput(taskId) : '';
    }

    public watchTask(taskId: string, onDelta: (delta: string) => void): () => void {
        const session = this.anySession();
        return session ? session.watchTask(taskId, onDelta) : () => { };
    }

    public stopTask(taskId: string): void {
        this.anySession()?.stopTask(taskId);
    }

    /** 配置页任务面板：查看子代理详情 */
    public openAgentDetail(taskId: string): void {
        this.callbacks.onOpenAgentDetail?.(taskId, this.findSessionIdByTask(taskId));
    }

    /** 根据 taskId 查找其所属会话 */
    private findSessionIdByTask(taskId: string): string | undefined {
        for (const sessionId of this.semaCore.listSessions()) {
            const session = this.semaCore.getSession(sessionId);
            if (session?.getTaskList().some(t => t.taskId === taskId)) {
                return sessionId;
            }
        }
        return undefined;
    }

    // ===== 资源释放 =====

    public async dispose(): Promise<void> {
        try {
            await this.semaCore.dispose();
        } catch (error) {
            console.error('Error disposing SemaProcessWrapper:', error);
        }
    }
}
