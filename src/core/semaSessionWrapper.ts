import { SemaSession } from 'sema-core';
import { t, getLang } from '../webview/common/i18n/core';
import { parsePasteInput, type PasteAttachment } from '../webview/common/paste';
import { isAttachmentPath } from '../webview/common/viz';
import {
    MessageCompleteData,
    StateUpdateData,
    ThinkingChunkData,
    TextChunkData,
    SessionReadyData,
    SessionErrorData,
    SessionInterruptedData,
    ToolPermissionResponse,
    ToolExecutionCompleteData,
    ToolExecutionErrorData,
    TopicUpdateData,
    CompactExecData,
    TaskAgentStartData,
    TaskAgentEndData,
    PickOptionResponseData,
    PlanExitResponseData,
    PlanImplementData,
    FileReferenceData,
    ToolExecutionChunkData,
    InputProcessingData,
    InputRetractedData,
    TaskStartData,
    TaskEndData,
    TaskTransferData,
    TaskProgressData,
    ConversationUsageData,
    PermissionLevelUpdateData,
    HookNoticeData,
    GoalUpdateData,
    Usage
} from 'sema-core/event';
import { MAIN_AGENT_ID } from 'sema-core/types';
import type {
    TaskListItem,
    AgentMode,
    PermissionLevel,
    ModelUpdateData,
    GoalState,
    GoalInputMark,
    ForkOptions,
    ForkPreview,
    ForkResult,
    BranchResult,
    FileChangeItem,
    FileDiffResult,
    RevertFileResult,
    InputImageAttachment,
} from 'sema-core/types';

// core 未顶层导出 InputSource，从事件数据类型推导
type InputSource = NonNullable<InputProcessingData['source']>;

import { TOOL_NAME_SEARCH_FILES, TOOL_NAME_SEARCH_CONTENT, TOOL_NAME_SUB_AGENT, TOOL_NAME_WRITE_FILE } from '../utils/tool';
import { buildHandoffInstruction, extractHandoffResult, normalizeHandoffDocPath } from '../utils/handoff';

export type { AgentMode, PermissionLevel };

const SKIP_COMPLETE_TOOLS = new Set<string>([TOOL_NAME_SUB_AGENT]);

export interface Message {
    id: string;
    /** fork 句柄（== input:processing 的 inputId）；仅本会话内由用户输入创建的消息才有，旧历史/恢复的消息无此字段 */
    uuid?: string;
    type: 'user' | 'assistant' | 'tool' | 'system' | 'permission_request' | 'askForm';
    content: any;
    attachments?: InputImageAttachment[];  // 用户消息携带的图片（core input:processing 回吐）
    pastes?: PasteAttachment[];            // 超长粘贴转存的附件文件（从 input 粘贴模板解析），随历史持久化
    source?: InputSource;                  // 输入来源；非 user（如 cron / goal）时气泡上方渲染来源标签，随历史持久化
    goal?: GoalInputMark;                  // 长期目标标记：/goal 设定 / 更新与自动续轮，气泡据此加标签，随历史持久化
    /** 运行中的轮内注入（core input:processing 的 injected）：输入追加进当前轮的工具结果，在 core 历史里不是独立消息，
     *  不能作为回退 / 分支锚点；气泡不吸顶。随历史持久化 */
    injected?: boolean;
    toolName?: string;
    toolArgs?: any;
    reasoning?: string;
}

// Task 工具消息内容类型
export interface TaskMessageContent {
    taskId: string;
    agent_type: string;
    title: string;
    instructions: string;
    status: 'running' | 'completed' | 'failed' | 'interrupted';
    summary: string;
    taskMessages: Message[];
    background?: boolean;
}

/**
 * 会话级 wrapper 回调。
 * 除 onMessage（携带 sessionId 的 webview 消息）外，其余回调首参均为 sessionId，便于上层路由。
 */
export interface SessionWrapperCallbacks {
    onSessionReady?: (sessionId: string, data: SessionReadyData) => void;
    onStateChange?: (sessionId: string, state: 'idle' | 'processing') => void;
    /** webview 消息（已注入 sessionId） */
    onMessage?: (message: any) => void;
    onTopicUpdate?: (sessionId: string, topic: TopicUpdateData) => void;
    onToolExecutionComplete?: (sessionId: string, data: ToolExecutionCompleteData & { agentId?: string }) => void;
    onTaskStart?: (sessionId: string, data: TaskStartData) => void;
    onTaskEnd?: (sessionId: string, data: TaskEndData) => void;
    onTaskProgress?: (sessionId: string, data: TaskProgressData) => void;
    onSessionCleared?: (sessionId: string) => void;
    onOpenAgentDetail?: (sessionId: string, taskId: string) => void;
    /** 用户在前端响应了某个交互；权限响应时第二参为所选 option key（同意/拒绝）。 */
    onUserResponded?: (sessionId: string, permissionSelected?: string) => void;
    /** 标题变化（用于 tab 栏 / 历史保存） */
    onTitleUpdate?: (sessionId: string, title: string) => void;
    /** /handoff 轮正常完成并提取出新会话首条输入时触发 */
    onHandoffReady?: (sessionId: string, data: { prompt: string; docPath?: string; agentMode: AgentMode }) => void;
}

/**
 * SemaSessionWrapper —— 会话级 wrapper
 * 每个会话一个实例，包裹一个 SemaSession，承载该会话的消息历史、流式状态与事件订阅。
 */
export class SemaSessionWrapper {
    public readonly sessionId: string;
    private session: SemaSession;

    private currentState: 'idle' | 'processing' = 'idle';
    private sessionReady: boolean = false;
    public title: string = '';

    public messageHistory: Array<Message> = [];
    private streamingAssistantMap: Map<string, Message> = new Map();
    private taskAgentMap: Map<string, { idx: number; msg: Message }> = new Map();
    private streamingToolMap: Map<string, Message> = new Map();
    private taskAgentThrottleTimer: NodeJS.Timeout | null = null;
    private pendingTaskUpdates: Set<string> = new Set();
    /** 流式增量合并：同一窗口内同一条消息只发一条 chunkUpdate（按 messageId 分桶，避免交错输出串到一起） */
    private static readonly CHUNK_FLUSH_MS = 16;
    private pendingTextChunks = new Map<string, { content: string; reasoning: string }>();
    private pendingToolChunks = new Map<string, string>();
    private chunkFlushTimer: NodeJS.Timeout | null = null;
    private _agentMode: AgentMode;
    private _permissionLevel: PermissionLevel;
    /** 本会话实际生效的主模型名；只由 core 的会话级 model:update 事件与 refreshModelInfo 赋值，不手写 */
    private _modelName: string = '';
    private lastUsage: Usage | null = null;
    private lastTodos: any[] = [];
    /** 长期目标最新状态（goal:update 同步，session:ready 回填）；null = 无目标 */
    private lastGoal: GoalState | null = null;
    /** 运行中的后台任务 id 集合（task:start / task:transfer 加入，task:end 移除） */
    private runningTaskIds: Set<string> = new Set();
    /** 本轮异常标记（用户中断 / 会话报错 / 输入撤回） */
    private turnAbnormal = false;
    /** 本轮主代理是否已产出最终正文结论（非工具调用且文本非空） */
    private turnHasConclusion = false;
    /** /handoff 轮开始前的消息下标；非空表示当前轮正在执行会话交接 */
    private handoffTurnStartLen: number | null = null;
    /** /handoff 轮内 WriteFile 写入的交接文档路径（提取首条输入时的兜底来源） */
    private handoffWrittenDocPath: string | undefined = undefined;

    constructor(
        session: SemaSession,
        private callbacks: SessionWrapperCallbacks,
        agentMode: AgentMode = 'Agent',
        permissionLevel: PermissionLevel = 'Ask'
    ) {
        this.session = session;
        this.sessionId = session.sessionId;
        this._agentMode = agentMode;
        this._permissionLevel = permissionLevel;
        this.setupEventListeners();
    }

    private generateId(): string {
        return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    }

    private isSubAgent(agentId?: string): boolean {
        return !!agentId && agentId !== MAIN_AGENT_ID;
    }

    // ─── 会话交互 ─────────────────────────────────────────────────────────────

    public processUserInput(content: string, orgContent?: string, attachments?: InputImageAttachment[]): void {
        this.session.processUserInput(content, orgContent, attachments);
    }

    /** 当前会话是否已有有效对话内容（用于空会话拦截 /handoff） */
    public hasConversationContent(): boolean {
        return this.messageHistory.some(m => m.type === 'user' || m.type === 'assistant');
    }

    /** 发起 /handoff 交接：模型写交接文档并产出新会话首条输入，本轮正常结束时经 onHandoffReady 通知宿主 */
    public startHandoff(focus: string, displayText: string): void {
        this.handoffTurnStartLen = this.messageHistory.length;
        this.handoffWrittenDocPath = undefined;
        this.processUserInput(buildHandoffInstruction(focus, getLang() === 'zh' ? 'zh' : 'en'), displayText);
    }

    /** 预览：在该用户消息处恢复文件会改动哪些文件、各自增删行数（只读、同步，无副作用） */
    public getForkPreview(messageUuid: string): ForkPreview {
        const preview = this.session.getForkPreview(messageUuid);
        // console.log('[fork] getForkPreview', messageUuid, '=>', JSON.stringify(preview));
        return preview;
    }

    /** 原地回退（Fork / 撤销）到该用户消息之前；restoreFiles=true 时同时回滚文件。会话 id 不变 */
    public async fork(messageUuid: string, options?: ForkOptions): Promise<ForkResult> {
        const result = await this.session.fork(messageUuid, options);
        // core 已截断自身历史，宿主侧 messageHistory 也要同步截断，否则存档（SessionHistoryManager 以此为源）
        // 会把作废消息一并落盘，下次加载历史时重新出现。不主动推 updateContent：前端 forkResult 自行截断并回填输入。
        if (result.ok !== false) this.truncateMessageHistoryBefore(messageUuid);
        return result;
    }

    /** 截掉 uuid 对应用户消息及其之后的所有消息，并清理指向被删消息的 task 索引 */
    private truncateMessageHistoryBefore(messageUuid: string): void {
        this.discardPendingChunks();
        const idx = this.messageHistory.findIndex(m => m.uuid === messageUuid);
        if (idx < 0) return;
        this.messageHistory = this.messageHistory.slice(0, idx);
        for (const [taskId, entry] of this.taskAgentMap.entries()) {
            if (entry.idx >= idx) {
                this.taskAgentMap.delete(taskId);
                this.pendingTaskUpdates.delete(taskId);
            }
        }
    }

    /**
     * 分支到新聊天：core 新建 sessionId 并全量复制当前历史（截断后的 editlog 副本一并复制），
     * 当前会话与工作区文件不动。调用方拿到新 id 后用 createSession({ sessionId }) 打开。
     */
    public async branch(beforeMessageUuid?: string): Promise<BranchResult> {
        return this.session.branch(beforeMessageUuid);
    }

    /** 会话相关文件清单：本会话受控写入过的文件，已过滤与基线一致的文件（core 会话基线查询） */
    public getFileChanges(): Promise<FileChangeItem[]> {
        return this.session.getFileChanges();
    }

    /** 单文件 diff：会话基线 → 查询时磁盘内容 */
    public getFileDiff(filePath: string): Promise<FileDiffResult> {
        return this.session.getFileDiff(filePath);
    }

    /** 放弃修改：把文件恢复到会话基线；不传 filePaths 则处理全部相关文件 */
    public revertFileChanges(filePaths?: string[]): Promise<RevertFileResult[]> {
        return this.session.revertFileChanges(filePaths);
    }

    public interruptSession(): void {
        this.session.interrupt();
    }

    public respondToToolPermission(response: ToolPermissionResponse): void {
        this.callbacks.onUserResponded?.(this.sessionId, response.selected);
        this.session.respondToToolPermission(response);
    }

    public respondToPickOption(response: PickOptionResponseData): void {
        this.callbacks.onUserResponded?.(this.sessionId);
        this.session.respondToPickOption(response);
    }

    public respondToPlanExit(response: PlanExitResponseData): void {
        this.callbacks.onUserResponded?.(this.sessionId);
        this.session.respondToPlanExit(response);
    }

    public updateAgentMode(mode: AgentMode): void {
        this._agentMode = mode;
        this.session.updateAgentMode(mode);
    }

    public getAgentMode(): AgentMode {
        return this._agentMode;
    }

    public updatePermissionLevel(level: PermissionLevel): void {
        this._permissionLevel = level;
        this.session.updatePermissionLevel(level);
    }

    // ─── 长期目标（/goal）────────────────────────────────────────────────────────
    // 设定走普通输入 `/goal <文本>`；以下会话级接口不排队、立即生效，状态由 core 的 goal:update 事件回到前端。

    /** 暂停 / 恢复 / 清除；暂停只让循环到本轮结束不再续，不打断当前轮 */
    public goalAction(action: 'pause' | 'resume' | 'clear'): void {
        if (action === 'pause') this.session.pauseGoal();
        else if (action === 'resume') this.session.resumeGoal();
        else this.session.clearGoal();
    }

    /** 覆盖目标文字，下一轮按新目标推进 */
    public updateGoal(text: string): void {
        this.session.updateGoal(text);
    }

    // ─── 模型（会话级）──────────────────────────────────────────────────────────
    // 会话在 core 创建时钉住当时的全局主模型，之后只受本会话 switchModel 影响（全局指针再变也不跟）。
    // 这里只发命令、不改显示：前端看到的模型名全部来自 core 事件或 refreshModelInfo 的拉取结果。
    // 写全局默认由调用方另调 processWrapper.switchModel（输入框切换 = 本会话 + 全局）。

    /** 切换本会话钉住的主模型（不落盘）。显示由 core 的会话级 model:update 事件驱动 */
    public async switchModel(modelName: string): Promise<void> {
        await this.session.switchModel(modelName);
    }

    /**
     * 从 core 拉取本会话生效模型；默认只在变化时推前端，
     * force 用于视图挂载回放（core 钉住模型时不发事件，首屏必须主动拉一次）。
     */
    public async refreshModelInfo(force: boolean = false): Promise<void> {
        try {
            this.applyModelData(await this.session.getModelData(), force);
        } catch (error) {
            console.error(`[${this.sessionId}] 获取会话模型信息失败:`, error);
        }
    }

    private applyModelData(data: ModelUpdateData | undefined, force: boolean = false): void {
        if (!data) return;
        const name = data.modelName || '';
        if (!force && name === this._modelName) return;
        this._modelName = name;
        this.post({ type: 'updateModelInfo', modelName: name, availableModels: data.modelList || [] });
    }

    public watchTask(taskId: string, onDelta: (delta: string) => void): () => void {
        return this.session.watchTask(taskId, onDelta);
    }

    public transferAgentToBackground(taskId: string): boolean {
        const result = this.session.transferAgentToBackground(taskId);
        if (result) {
            const entry = this.taskAgentMap.get(taskId);
            if (entry) {
                const taskContent = entry.msg.content as TaskMessageContent;
                taskContent.background = true;
                this.sendUpdateMessage(entry.msg.id, taskContent);
            }
        }
        return result;
    }

    public stopTask(taskId: string): void {
        this.session.stopTask(taskId);
    }

    public stopAllTasks(): number {
        return this.session.stopAllTasks();
    }

    public getTaskList(): TaskListItem[] {
        return this.session.getTaskList();
    }

    public getTaskOutput(taskId: string): string {
        return this.session.getTaskOutput(taskId);
    }

    // ─── 状态访问 ─────────────────────────────────────────────────────────────

    public getCurrentState(): 'idle' | 'processing' {
        return this.currentState;
    }

    /** 是否有正在运行的后台任务（Shell / SubAgent / MCPTool） */
    public hasRunningTasks(): boolean {
        return this.runningTaskIds.size > 0;
    }

    /** 是否有运行中的长期目标（/goal）：自动续轮间隔短暂 idle 时也不应被自动回收 */
    public hasActiveGoal(): boolean {
        return this.lastGoal?.status === 'running';
    }

    public isReady(): boolean {
        return this.sessionReady;
    }

    /**
     * webview 侧 ChatSession 挂载后，回放当前会话完整状态，避免错过早于挂载的事件。
     */
    public sendInitialState(): void {
        this.sendContentUpdate();
        this.post(this.sessionReady
            ? { type: 'enableInput' }
            : { type: 'disableInput', message: t('chat.initializing') });
        this.post({ type: 'agentModeUpdate', mode: this._agentMode });
        this.post({ type: 'permissionLevelUpdate', level: this._permissionLevel });
        this.post({ type: 'stateUpdate', state: this.currentState });
        if (this.lastUsage) {
            this.post({ type: 'updateTokenInfo', tokenInfo: this.lastUsage });
        }
        if (this.lastTodos.length > 0) {
            this.post({ type: 'todosUpdate', todos: this.lastTodos });
        }
        this.post({ type: 'goalUpdate', goal: this.lastGoal });
    }

    // ─── 消息历史 ─────────────────────────────────────────────────────────────

    public updateMessageHistory(message: Message[]): void {
        this.discardPendingChunks();
        this.messageHistory = message;
        this.sendContentUpdate();
    }

    public updateTitle(title: string): void {
        this.setTitle(title);
    }

    public clearMessageHistory(): void {
        this.discardPendingChunks();
        this.messageHistory = [];
        this.setTitle('');
        this.taskAgentMap.clear();
        this.streamingToolMap.clear();
        this.streamingAssistantMap.clear();
        this.pendingTaskUpdates.clear();
        if (this.taskAgentThrottleTimer) {
            clearTimeout(this.taskAgentThrottleTimer);
            this.taskAgentThrottleTimer = null;
        }
        this.sendContentUpdate();
    }

    public getMessageHistory(): Message[] {
        return [...this.messageHistory];
    }

    private setTitle(title: string): void {
        if (this.title === title) return;
        this.title = title;
        this.callbacks.onTitleUpdate?.(this.sessionId, title);
    }

    public insertPermissionRequestMessage(permissionData: any): void {
        const message: Message = {
            id: this.generateId(),
            type: 'permission_request',
            content: {
                toolName: permissionData.toolName,
                title: permissionData.title,
                content: permissionData.content,
                action: permissionData.action,
                refuseMessage: permissionData.refuseMessage
            },
        };

        if (this.isSubAgent(permissionData.agentId)) {
            this.addMessageToTaskAgent(permissionData.agentId, message);
            return;
        }

        this.messageHistory.push(message);
        this.sendAppendMessages([message]);
    }

    // ─── 事件订阅 ─────────────────────────────────────────────────────────────

    private setupEventListeners(): void {
        this.setupSessionListeners();
        this.setupInputListeners();
        this.setupMessageListeners();
        this.setupToolListeners();
        this.setupMetaListeners();
        this.setupTaskAgentListeners();
        this.setupTaskListeners();
        this.setupInteractionListeners();
    }

    private setupSessionListeners(): void {
        this.session.on<SessionReadyData>('session:ready', (data) => {
            this.sessionReady = true;
            this.post({ type: 'enableInput' });
            if (data.usage) {
                this.lastUsage = data.usage;
                this.post({ type: 'updateTokenInfo', tokenInfo: data.usage });
            }
            if (Array.isArray(data.todos) && data.todos.length > 0) {
                this.lastTodos = data.todos;
                this.post({ type: 'todosUpdate', todos: data.todos });
            }
            // 回填 core 侧当前长期目标（恢复历史时 core 已把 running 降为 paused，重开不会自动续轮）；
            // JB 的 RemoteSession 过界后为异步返回，Promise.resolve 同时兼容同步 / 异步
            void Promise.resolve(this.session.getGoal()).then((goal) => {
                this.lastGoal = goal ?? null;
                this.post({ type: 'goalUpdate', goal: this.lastGoal });
            }).catch(() => { /* ignore */ });
            this.callbacks.onSessionReady?.(this.sessionId, data);
        });

        // 长期目标状态变化：所有 reason 都同步状态条；只有达成落一条随历史持久化的轮末块（随 fork 回滚一起截掉）
        this.session.on<GoalUpdateData>('goal:update', (data) => {
            this.lastGoal = data.goal ?? null;
            this.post({ type: 'goalUpdate', goal: this.lastGoal, reason: data.reason });
            if (data.reason === 'completed') {
                const msg: Message = {
                    id: this.generateId(),
                    type: 'system',
                    content: { type: 'goal_achieved', summary: data.goal?.summary ?? '' },
                };
                this.messageHistory.push(msg);
                this.sendAppendMessages([msg]);
            }
        });

        this.session.on<FileReferenceData>('file:reference', (data) => {
            if (data.references && data.references.length > 0) {
                // 粘贴转存文件在气泡里已有芯片，不再重复一行 Read <attachments 路径>
                const shown = data.references.filter(ref => !isAttachmentPath(ref.name));
                if (shown.length > 0) {
                    const msg: Message = {
                        id: this.generateId(),
                        type: 'system',
                        content: {
                            type: 'file_reference',
                            content: shown.map(ref => ref.content)
                        },
                    };
                    this.messageHistory.push(msg);
                    this.sendAppendMessages([msg]);
                }
            }
        });

        this.session.on<SessionInterruptedData & { agentId?: string }>('session:interrupted', (data) => {
            if (this.isSubAgent(data.agentId)) {
                this.addMessageToTaskAgent(data.agentId!, {
                    id: this.generateId(),
                    type: 'system',
                    content: { type: 'interrupted', content: data.content },
                });
                return;
            }

            // 中断时 finalize 流式消息，确保 webview 结束流式状态并保留已输出内容
            // 不清空 pendingTaskUpdates：后台子代理可能正在运行并有待节流刷新的卡片进度
            this.turnAbnormal = true;
            for (const [, msg] of this.streamingAssistantMap) {
                msg.content.completed = true;
                this.sendCompleteUpdate(msg.id, { content: msg.content, reasoning: msg.reasoning });
            }
            this.streamingAssistantMap.clear();
            this.finalizeStreamingTools();

            if (this.messageHistory.length === 0) {
                return;
            }

            const interruptedMsg: Message = {
                id: this.generateId(),
                type: 'system',
                content: { type: 'interrupted', content: data.content },
            };
            this.messageHistory.push(interruptedMsg);
            this.sendAppendMessages([interruptedMsg]);
        });

        this.session.on<SessionErrorData>('session:error', (data) => {
            console.error('Session error:', data);
            this.turnAbnormal = true;
            const errorMessage = data.error?.message || 'Unknown error';
            const sessionErrorMsg: Message = {
                id: this.generateId(),
                type: 'system',
                content: {
                    type: 'session_error',
                    content: `Error: [${data.type}]${errorMessage}`,
                    errorType: data.type
                },
            };
            this.messageHistory.push(sessionErrorMsg);
            this.sendAppendMessages([sessionErrorMsg]);
        });

        // hook:notice 只在三种情况发出：脚本输出 systemMessage、hook 超时等告警、输入被 UserPromptSubmit 拦截
        this.session.on<HookNoticeData>('hook:notice', (data) => {
            if (!data?.message) return;
            const label = data.kind === 'warning' ? t('host.hookWarning')
                : data.kind === 'blocked' ? t('host.hookBlocked')
                : 'Hook';
            const event = data.hookEvent ? `[${data.hookEvent}]` : '';
            const noticeMsg: Message = {
                id: this.generateId(),
                type: 'system',
                content: { type: 'hook_notice', content: `${label}${event}: ${data.message}`, kind: data.kind },
            };
            this.messageHistory.push(noticeMsg);
            this.sendAppendMessages([noticeMsg]);
        });

        this.session.on<{ sessionId: string | null }>('session:cleared', (_data) => {
            this.clearMessageHistory();
            this.setTitle(t('common.newSession'));
            this.lastTodos = [];
            this.lastUsage = null;
            this.lastGoal = null;
            this.turnAbnormal = false;
            this.turnHasConclusion = false;
            this.handoffTurnStartLen = null;
            this.handoffWrittenDocPath = undefined;
            this.post({ type: 'goalUpdate', goal: null });
            this.callbacks.onSessionCleared?.(this.sessionId);
        });
    }

    private setupInputListeners(): void {
        this.session.on<InputProcessingData>('input:processing', (data) => {
            // originalInput 存在就用它（空串 = 只有粘贴附件没打字，气泡无文字），缺省才退回完整 input
            const content = data.originalInput ?? data.input;
            // 超长粘贴转存的附件：从完整 input 的模板解析出路径与预览，气泡显示为粘贴胶囊
            const pastes = parsePasteInput(data.input);

            const hasUserMessages = this.messageHistory.some(m => m.type === 'user');
            if (!hasUserMessages) {
                let title = content.trim();
                if (title.length > 50) {
                    title = title.substring(0, 50) + '...';
                }
                this.setTitle(title || t('common.newSession'));
            }

            const userMsg: Message = {
                id: this.generateId(),
                uuid: data.inputId,
                type: 'user',
                content: content,
                attachments: data.attachments,  // core 回吐的规范化图片，按 inputId 天然对应
                ...(pastes ? { pastes } : {}),
                source: data.source,
                ...(data.goal ? { goal: data.goal } : {}),
                // 轮内注入标记：旧版 sema-core 的类型里没有该字段，按可选字段读，缺省即非注入
                ...((data as { injected?: boolean }).injected ? { injected: true } : {}),
            };
            this.messageHistory.push(userMsg);
            this.sendAppendMessages([userMsg]);

            // 通知前端清除 pending 状态
            this.post({ type: 'inputProcessing', data });
        });

        // 输入撤销（enableInputRetract）：模型产出正文前被用户中断，core 把这条输入当作没发生，不再发 session:interrupted。
        // 这里同步删掉它的气泡、本轮已流出的思考和 @文件 引用行，原文交给前端放回输入框。
        // 有排队输入时 core 紧接着处理下一批、不会先转 idle，所以在事件到达时就回填
        this.session.on<InputRetractedData>('input:retracted', (data) => {
            this.turnAbnormal = true;
            this.handoffTurnStartLen = null;
            this.handoffWrittenDocPath = undefined;
            const idx = this.messageHistory.findIndex(m => m.type === 'user' && m.uuid === data.inputId);
            if (idx < 0) return;
            const userMsg = this.messageHistory[idx];

            // 撤销只发生在本轮第一次模型请求，气泡之后的主代理回复都属于这一轮；
            // hook 提示、后台任务通知等其他消息保留（core 不回滚已执行的 hook）
            const removedIds: string[] = [];
            this.messageHistory = this.messageHistory.filter((m, i) => {
                const removed = i === idx || (i > idx && (
                    m.type === 'assistant'
                    || (m.type === 'system' && m.content?.type === 'file_reference')
                ));
                if (removed) removedIds.push(m.id);
                return !removed;
            });
            this.streamingAssistantMap.clear();
            // 删除后下标前移，同步 taskAgentMap 里记录的位置
            for (const entry of this.taskAgentMap.values()) {
                const newIdx = this.messageHistory.indexOf(entry.msg);
                if (newIdx !== -1) entry.idx = newIdx;
            }

            // 标题取自首条用户输入：撤销后没有用户消息了就退回默认标题
            if (!this.messageHistory.some(m => m.type === 'user')) {
                this.setTitle(t('common.newSession'));
            }

            this.post({
                type: 'inputRetracted',
                removedIds,
                text: typeof userMsg.content === 'string' ? userMsg.content : '',
                attachments: userMsg.attachments,
                pastes: userMsg.pastes,
            });
        });

        // enableInputPrediction 开启时，一轮回复自然结束后 core 用 quick 模型预测用户下一句；
        // prediction 为空串表示"预计用户不会回复"，前端据此清除提示
        this.session.on('input:predict', (data: any) => {
            this.post({ type: 'inputPredict', data });
        });
    }

    private setupMessageListeners(): void {
        this.session.on<StateUpdateData>('state:update', (data) => {
            const prevState = this.currentState;
            this.currentState = data.state;

            if (data.state === 'processing') {
                this.turnAbnormal = false;
                this.turnHasConclusion = false;
                this.post({ type: 'stateUpdate', state: data.state });
                this.callbacks.onStateChange?.(this.sessionId, data.state);
                return;
            }

            // processing -> idle：判定本轮是否正常产出最终结论，并处理 /handoff 轮收尾
            const handoffStart = this.handoffTurnStartLen;
            const handoffWritten = this.handoffWrittenDocPath;
            this.handoffTurnStartLen = null;
            this.handoffWrittenDocPath = undefined;

            const isNormalFinish = prevState === 'processing' && !this.turnAbnormal;
            const turnCompleted = isNormalFinish && this.turnHasConclusion && handoffStart === null;

            this.post({
                type: 'stateUpdate',
                state: data.state,
                ...(turnCompleted ? { turnCompleted: true } : {}),
            });
            this.callbacks.onStateChange?.(this.sessionId, data.state);

            if (handoffStart !== null && isNormalFinish) {
                const turnAssistantText = this.messageHistory
                    .slice(handoffStart)
                    .filter(m => m.type === 'assistant' && typeof m.content?.content === 'string')
                    .map(m => m.content.content as string)
                    .join('\n\n');
                const result = extractHandoffResult(
                    turnAssistantText,
                    t('chat.handoff.fallbackPrompt'),
                    handoffWritten
                );
                if (result) {
                    this.callbacks.onHandoffReady?.(this.sessionId, {
                        prompt: result.prompt,
                        docPath: result.docPath,
                        agentMode: this._agentMode,
                    });
                }
            }
        });

        this.session.on<ThinkingChunkData & { id?: string; delta?: string }>('message:thinking:chunk', (data) => {
            const msgId = data.id || 'default-stream';
            const delta = data.delta ?? '';
            const existing = this.streamingAssistantMap.get(msgId);
            if (existing) {
                existing.reasoning = (existing.reasoning || '') + delta;
                this.sendChunkUpdate(existing.id, { reasoningDelta: delta });
                return;
            }

            const newMessage: Message = {
                id: msgId,
                type: 'assistant',
                content: { messageType: 'text', content: '', completed: false },
                reasoning: delta,
            };
            this.streamingAssistantMap.set(msgId, newMessage);
            this.messageHistory.push(newMessage);
            this.sendAppendMessages([newMessage]);
        });

        this.session.on<TextChunkData>('message:text:chunk', (data) => {
            const msgId = data.id || 'default-stream';
            const existing = this.streamingAssistantMap.get(msgId);
            if (existing) {
                existing.content.content = (existing.content.content || '') + data.delta;
                this.sendChunkUpdate(existing.id, { contentDelta: data.delta });
                return;
            }

            const newMessage: Message = {
                id: msgId,
                type: 'assistant',
                content: { messageType: 'text', content: data.delta, completed: false },
            };
            this.streamingAssistantMap.set(msgId, newMessage);
            this.messageHistory.push(newMessage);
            this.sendAppendMessages([newMessage]);
            // 首条增量立即发送，由它把前端切到流式渲染
            this.sendChunkUpdate(msgId, { contentDelta: data.delta }, true);
        });

        this.session.on<MessageCompleteData & { agentId?: string; id?: string }>('message:complete', (data) => {
            if (!data.content && !data.reasoning && !data.hasToolCalls) {
                if (data.id) this.streamingAssistantMap.delete(data.id);
                return;
            }

            if (this.isSubAgent(data.agentId)) {
                this.addMessageToTaskAgent(data.agentId!, {
                    id: this.generateId(),
                    type: 'assistant',
                    content: {
                        messageType: 'text',
                        content: data.content,
                        completed: true,
                        hasToolCalls: data.hasToolCalls,
                    },
                    reasoning: data.reasoning,
                });
                return;
            }

            const streamingMessage = data.id
                ? this.streamingAssistantMap.get(data.id)
                : this.streamingAssistantMap.values().next().value;

            let messageUpdated = false;

            if (streamingMessage) {
                if (data.content) {
                    streamingMessage.content = {
                        messageType: streamingMessage.content.messageType || 'text',
                        content: data.content,
                        completed: true,
                        hasToolCalls: data.hasToolCalls,
                    };
                } else {
                    streamingMessage.content.completed = true;
                    streamingMessage.content.hasToolCalls = data.hasToolCalls;
                }
                if (data.reasoning) {
                    streamingMessage.reasoning = data.reasoning;
                }
                if (data.id) this.streamingAssistantMap.delete(data.id);
                messageUpdated = true;
            }

            let newCompleteMessage: Message | undefined;
            if (!messageUpdated) {
                // console.warn('No streaming message found, creating new complete message');
                newCompleteMessage = {
                    id: this.generateId(),
                    type: 'assistant',
                    content: {
                        messageType: 'text',
                        content: data.content,
                        completed: true,
                        hasToolCalls: data.hasToolCalls,
                    },
                };
                if (data.reasoning) {
                    newCompleteMessage.reasoning = data.reasoning;
                }
                this.messageHistory.push(newCompleteMessage);
                messageUpdated = true;
            }

            if (messageUpdated) {
                if (!data.hasToolCalls && typeof data.content === 'string' && data.content.trim().length > 0) {
                    this.turnHasConclusion = true;
                }
                if (streamingMessage) {
                    this.sendCompleteUpdate(streamingMessage.id, {
                        content: streamingMessage.content,
                        reasoning: streamingMessage.reasoning
                    });
                } else if (newCompleteMessage) {
                    this.sendAppendMessages([newCompleteMessage]);
                }
            }
        });
    }

    private setupToolListeners(): void {
        this.session.on<ToolExecutionChunkData & { agentId?: string }>('tool:execution:chunk', (data) => {
            if (this.isSubAgent(data.agentId)) {
                return;
            }

            const toolId = data.toolId;
            if (toolId && this.streamingToolMap.has(toolId)) {
                const existingMessage = this.streamingToolMap.get(toolId)!;
                // content 字段为增量，需累加到已有内容上
                const delta = typeof data.content === 'string' ? data.content : '';
                const accumulatedContent = (existingMessage.content.content || '') + delta;
                existingMessage.content = { ...data, content: accumulatedContent, completed: false };
                this.sendToolChunkUpdate(existingMessage.id, delta);
            } else {
                const newMessage: Message = {
                    id: this.generateId(),
                    type: 'tool',
                    content: { ...data, completed: false },
                    toolName: data.toolName,
                };
                this.messageHistory.push(newMessage);
                if (toolId) {
                    this.streamingToolMap.set(toolId, newMessage);
                }
                this.sendAppendMessages([newMessage]);
            }
        });

        this.session.on<ToolExecutionCompleteData & { agentId?: string }>('tool:execution:complete', (data) => {
            this.callbacks.onToolExecutionComplete?.(this.sessionId, data);

            if (this.isSubAgent(data.agentId)) {
                this.addMessageToTaskAgent(data.agentId!, {
                    id: this.generateId(),
                    type: 'tool',
                    content: { ...data, completed: true },
                    toolName: data.toolName,
                });
                return;
            }

            // /handoff 轮写文件时捕获落盘的 .sema/handoffs/*.md 路径作为提取兜底
            if (this.handoffTurnStartLen !== null && data.toolName === TOOL_NAME_WRITE_FILE) {
                const raw = data as any;
                const candidates = [
                    raw.filePath,
                    raw.path,
                    raw.args?.file_path,
                    raw.args?.path,
                    raw.title,
                    typeof raw.content === 'string' ? raw.content : '',
                ];
                for (const c of candidates) {
                    if (typeof c === 'string') {
                        const found = normalizeHandoffDocPath(c);
                        if (found) {
                            this.handoffWrittenDocPath = found;
                            break;
                        }
                    }
                }
            }

            if (SKIP_COMPLETE_TOOLS.has(data.toolName)) {
                return;
            }

            const toolId = data.toolId;
            if (toolId && this.streamingToolMap.has(toolId)) {
                const existingMessage = this.streamingToolMap.get(toolId)!;
                const updatedContent = { ...data, completed: true };
                const updatedMessage = { ...existingMessage, content: updatedContent };
                const idx = this.messageHistory.indexOf(existingMessage);
                if (idx >= 0) this.messageHistory[idx] = updatedMessage;
                this.streamingToolMap.delete(toolId);
                this.sendUpdateMessage(existingMessage.id, updatedContent);
            } else {
                const newToolMsg: Message = {
                    id: this.generateId(),
                    type: 'tool',
                    content: { ...data, completed: true },
                    toolName: data.toolName,
                };
                this.messageHistory.push(newToolMsg);
                this.sendAppendMessages([newToolMsg]);
            }
        });

        this.session.on<ToolExecutionErrorData & { agentId?: string }>('tool:execution:error', (data) => {
            console.error('Tool execution error:', data);

            const errorMessage: Message = {
                id: this.generateId(),
                type: 'system',
                content: {
                    type: 'tool_error',
                    content: data.content,
                    toolName: data.toolName,
                    title: data.title
                },
                toolName: data.toolName,
            };

            if (this.isSubAgent(data.agentId)) {
                this.addMessageToTaskAgent(data.agentId!, errorMessage);
                return;
            }

            // 工具出错时 core 不再发 complete，先收尾同一 toolId 的流式消息再追加错误行
            this.finalizeStreamingTools(data.toolId);
            this.messageHistory.push(errorMessage);
            this.sendAppendMessages([errorMessage]);
        });
    }

    /**
     * 收尾仍处于流式中的工具消息：标成已完成并通知 webview。
     * 流式工具若以 error 收场或会话被中断，core 不会再发 complete，
     * 不收尾则工具行会一直停在「运行中」。传 toolId 只收尾该条，不传则收尾全部（会话中断）。
     */
    private finalizeStreamingTools(toolId?: string): void {
        const entries = toolId === undefined
            ? [...this.streamingToolMap.entries()]
            : this.streamingToolMap.has(toolId) ? [[toolId, this.streamingToolMap.get(toolId)!] as const] : [];
        for (const [id, msg] of entries) {
            const updatedContent = { ...msg.content, completed: true };
            const idx = this.messageHistory.indexOf(msg);
            if (idx >= 0) this.messageHistory[idx] = { ...msg, content: updatedContent };
            this.streamingToolMap.delete(id);
            this.sendUpdateMessage(msg.id, updatedContent);
        }
    }

    private setupMetaListeners(): void {
        this.session.on<TopicUpdateData>('topic:update', (data) => {
            if (data.title && data.title.trim() && this.title !== data.title) {
                this.setTitle(data.title);
                this.callbacks.onTopicUpdate?.(this.sessionId, data);
            }
        });

        this.session.on<CompactExecData>('compact:exec', (data) => {
            const finalContent = (data.errMsg && data.errMsg.trim() !== '')
                ? `Compacted: ${data.errMsg}`
                : `Compacted`;

            // 从末尾找最后一条用户消息，截断其之前的内容
            const lastUserIdx = this.messageHistory.reduceRight(
                (found, m, i) => (found === -1 && m.type === 'user' ? i : found), -1
            );
            if (lastUserIdx > 0) {
                this.messageHistory = this.messageHistory.slice(lastUserIdx);
                // 更新 taskAgentMap 中的索引
                for (const [taskId, entry] of this.taskAgentMap.entries()) {
                    const newIdx = this.messageHistory.indexOf(entry.msg);
                    if (newIdx === -1) {
                        this.taskAgentMap.delete(taskId);
                    } else {
                        entry.idx = newIdx;
                    }
                }
            }

            const compactMsg: Message = {
                id: this.generateId(),
                type: 'system',
                content: { type: 'compact', content: finalContent },
            };
            this.messageHistory.push(compactMsg);
            this.sendContentUpdate();
            this.callbacks.onSessionCleared?.(this.sessionId);
        });

        this.session.on<PlanImplementData>('plan:implement', (data) => {
            const planMsg: Message = {
                id: this.generateId(),
                type: 'system',
                content: {
                    type: 'plan_implement',
                    planFilePath: data.planFilePath,
                    planContent: data.planContent
                },
            };
            this.messageHistory.push(planMsg);
            this.sendAppendMessages([planMsg]);
        });
    }

    private setupTaskListeners(): void {
        this.session.on<TaskStartData>('task:start', (data) => {
            if (data?.taskId) this.runningTaskIds.add(data.taskId);
            this.callbacks.onTaskStart?.(this.sessionId, data);
        });

        this.session.on<TaskTransferData>('task:transfer', (data) => {
            if (data?.taskId) this.runningTaskIds.add(data.taskId);
            this.callbacks.onTaskStart?.(this.sessionId, data);
        });

        this.session.on<TaskProgressData>('task:progress', (data) => {
            this.callbacks.onTaskProgress?.(this.sessionId, data);
        });

        this.session.on<TaskEndData>('task:end', (data) => {
            if (data?.taskId) this.runningTaskIds.delete(data.taskId);
            this.callbacks.onTaskEnd?.(this.sessionId, data);

            if (data.summary) {
                const taskEndMessage: Message = {
                    id: this.generateId(),
                    type: 'system',
                    content: {
                        type: 'task_end',
                        status: data.status,
                        summary: data.summary,
                    },
                };
                this.messageHistory.push(taskEndMessage);
                this.sendAppendMessages([taskEndMessage]);
            }
        });
    }

    private setupTaskAgentListeners(): void {
        this.session.on<TaskAgentStartData>('task:agent:start', (data) => {
            this.handleTaskAgentStart(data);
        });

        this.session.on<TaskAgentEndData>('task:agent:end', (data) => {
            this.handleTaskAgentEnd(data);
        });
    }

    private setupInteractionListeners(): void {
        this.session.on('tool:permission:request', (data: any) => {
            this.post({ type: 'toolPermissionRequest', data });
        });
        this.session.on('pick:option:request', (data: any) => {
            this.post({ type: 'askFormRequest', data });
        });
        this.session.on('plan:exit:request', (data: any) => {
            this.post({ type: 'planExitRequest', data });
        });
        this.session.on<ConversationUsageData>('conversation:usage', (data) => {
            this.lastUsage = data.usage;
            this.post({ type: 'updateTokenInfo', tokenInfo: data.usage });
        });
        this.session.on('todos:update', (data: any) => {
            this.lastTodos = Array.isArray(data) ? data : [];
            this.post({ type: 'todosUpdate', todos: data });
        });
        this.session.on('input:received', (data: any) => {
            this.post({ type: 'inputReceived', data });
        });
        this.session.on('quickchat:response', (data: any) => {
            this.post({ type: 'quickchatResponse', data });
        });
        this.session.on<PermissionLevelUpdateData>('permissionLevel:update', (data) => {
            this._permissionLevel = data.level;
            this.post({ type: 'permissionLevelUpdate', level: data.level });
        });
        // 会话级模型变化（本会话 switchModel、或被钉住的模型被删除后回退全局），core 只在生效模型变化时发
        this.session.on<ModelUpdateData>('model:update', (data) => {
            this.applyModelData(data);
        });
    }

    // ─── webview 消息发送（统一注入 sessionId）─────────────────────────────────

    private emit(message: any): void {
        this.callbacks.onMessage?.({ ...message, sessionId: this.sessionId });
    }

    private post(message: any): void {
        // 结构变化（appendMessages / completeUpdate / updateContent 等）先冲刷待发增量，
        // 保证「已产出内容」永远先于「消息结构更新」到达前端
        if (message.type !== 'chunkUpdate' && message.type !== 'toolChunkUpdate') {
            this.flushPendingChunks();
        }
        this.emit(message);
    }

    private scheduleChunkFlush(): void {
        if (this.chunkFlushTimer) return;
        this.chunkFlushTimer = setTimeout(() => {
            this.chunkFlushTimer = null;
            this.flushPendingChunks();
        }, SemaSessionWrapper.CHUNK_FLUSH_MS);
    }

    private flushPendingChunks(): void {
        if (this.chunkFlushTimer) {
            clearTimeout(this.chunkFlushTimer);
            this.chunkFlushTimer = null;
        }
        if (this.pendingTextChunks.size > 0) {
            const entries = [...this.pendingTextChunks];
            this.pendingTextChunks.clear();
            for (const [id, buf] of entries) {
                if (!buf.content && !buf.reasoning) continue;
                this.emit({
                    type: 'chunkUpdate',
                    id,
                    ...(buf.content ? { contentDelta: buf.content } : {}),
                    ...(buf.reasoning ? { reasoningDelta: buf.reasoning } : {}),
                });
            }
        }
        if (this.pendingToolChunks.size > 0) {
            const entries = [...this.pendingToolChunks];
            this.pendingToolChunks.clear();
            for (const [id, delta] of entries) {
                if (delta) this.emit({ type: 'toolChunkUpdate', id, contentDelta: delta });
            }
        }
    }

    /** 丢弃待发增量：历史被整体替换或清空后，属于旧内容的增量不应再送达前端 */
    private discardPendingChunks(): void {
        if (this.chunkFlushTimer) {
            clearTimeout(this.chunkFlushTimer);
            this.chunkFlushTimer = null;
        }
        this.pendingTextChunks.clear();
        this.pendingToolChunks.clear();
    }

    private sendContentUpdate(): void {
        this.post({ type: 'updateContent', messages: [...this.messageHistory] });
    }

    /**
     * immediate 用于「本条消息的第一个增量」：它同时承担前端建立流式状态的作用，
     * 不能等待合并窗口，否则首屏会先按非流式渲染一次再切流式。
     */
    private sendChunkUpdate(messageId: string, update: { contentDelta?: string; reasoningDelta?: string }, immediate: boolean = false): void {
        if (immediate) {
            this.flushPendingChunks();
            this.emit({ type: 'chunkUpdate', id: messageId, ...update });
            return;
        }
        const buf = this.pendingTextChunks.get(messageId) ?? { content: '', reasoning: '' };
        buf.content += update.contentDelta ?? '';
        buf.reasoning += update.reasoningDelta ?? '';
        this.pendingTextChunks.set(messageId, buf);
        this.scheduleChunkFlush();
    }

    private sendCompleteUpdate(messageId: string, update: { content?: any; reasoning?: string }): void {
        this.post({ type: 'completeUpdate', id: messageId, ...update });
    }

    private sendToolChunkUpdate(messageId: string, contentDelta: string): void {
        this.pendingToolChunks.set(messageId, (this.pendingToolChunks.get(messageId) ?? '') + contentDelta);
        this.scheduleChunkFlush();
    }

    private sendAppendMessages(messages: Message[]): void {
        this.post({ type: 'appendMessages', messages });
    }

    private sendUpdateMessage(id: string, content: any): void {
        this.post({ type: 'updateMessage', id, content });
    }

    // ─── Task Agent ───────────────────────────────────────────────────────────

    private handleTaskAgentStart(data: TaskAgentStartData): void {
        const userMessage: Message = {
            id: this.generateId(),
            type: 'user',
            content: data.instructions,
        };

        const taskMessage: Message = {
            id: this.generateId(),
            type: 'tool',
            toolName: 'Agent',
            content: {
                taskId: data.taskId,
                agent_type: data.agent_type,
                title: data.title,
                instructions: data.instructions,
                status: 'running',
                summary: data.instructions,
                taskMessages: [userMessage],
                background: data.background
            } as TaskMessageContent,
        };

        this.messageHistory.push(taskMessage);
        this.taskAgentMap.set(data.taskId, { idx: this.messageHistory.length - 1, msg: taskMessage });
        this.sendAppendMessages([taskMessage]);
    }

    private handleTaskAgentEnd(data: TaskAgentEndData): void {
        const entry = this.taskAgentMap.get(data.taskId);
        if (!entry) {
            console.warn(`Task agent end: taskId ${data.taskId} not found`);
            return;
        }

        const taskContent = entry.msg.content as TaskMessageContent;
        taskContent.status = data.status;
        taskContent.summary = data.content;
        this.sendUpdateMessage(entry.msg.id, taskContent);
    }

    private addMessageToTaskAgent(taskId: string, message: Message): void {
        const entry = this.taskAgentMap.get(taskId);
        if (!entry) {
            console.warn(`addMessageToTaskAgent: taskId ${taskId} not found`);
            return;
        }

        const taskContent = entry.msg.content as TaskMessageContent;
        taskContent.taskMessages.push(message);
        taskContent.summary = this.generateTaskSummary(taskContent);

        // 节流：3s 内多次更新只发一次
        this.pendingTaskUpdates.add(taskId);
        if (!this.taskAgentThrottleTimer) {
            this.taskAgentThrottleTimer = setTimeout(() => {
                this.taskAgentThrottleTimer = null;
                const taskIds = [...this.pendingTaskUpdates];
                this.pendingTaskUpdates.clear();
                        for (const tid of taskIds) {
                    const e = this.taskAgentMap.get(tid);
                    if (e) {
                        this.sendUpdateMessage(e.msg.id, e.msg.content);
                    }
                }
            }, 3000);
        }
    }

    /**
     * 生成任务摘要
     * 规则：最近的2个工具调用标题 + '\nUsed N tools'
     * 若工具不足2个，显示 prompt 内容 + 工具调用标题
     */
    private generateTaskSummary(taskContent: TaskMessageContent): string {
        const toolMessages = taskContent.taskMessages.filter(m => m.type === 'tool');
        const toolCount = toolMessages.length;

        const formatToolDisplay = (m: Message): string => {
            const toolName = m.toolName || 'Unknown Tool';
            // 标题可能是多行终端命令等，折叠为单行，保证每个工具只占一行
            const title = (m.content?.title || '').replace(/\\?\s*\n\s*/g, ' ').trim();

            if (toolName === TOOL_NAME_SEARCH_FILES || toolName === TOOL_NAME_SEARCH_CONTENT) {
                return `Search(${title})`;
            }
            return title ? `${toolName}(${title})` : toolName;
        };

        const recentTools = toolMessages.slice(-2);
        const toolTitles = recentTools.map(formatToolDisplay).join('\n');

        if (toolCount < 2) {
            return `${taskContent.instructions}\n${toolTitles}`;
        }
        return `${toolTitles}\nUsed ${toolCount} tools`;
    }

    public openAgentDetail(taskId: string): void {
        this.callbacks.onOpenAgentDetail?.(this.sessionId, taskId);
    }

    // ─── 资源释放 ─────────────────────────────────────────────────────────────

    /**
     * 释放 wrapper 本地状态。SemaSession 的销毁由 SessionPool.closeSession 统一处理，
     * 这里不再调用 session.dispose()，避免重复释放。
     */
    public dispose(): void {
        try {
            this.discardPendingChunks();
            if (this.taskAgentThrottleTimer) {
                clearTimeout(this.taskAgentThrottleTimer);
                this.taskAgentThrottleTimer = null;
            }
            this.messageHistory = [];
            this.streamingAssistantMap.clear();
            this.streamingToolMap.clear();
            this.taskAgentMap.clear();
            this.pendingTaskUpdates.clear();
            this.runningTaskIds.clear();
                this.callbacks = {};
        } catch (error) {
            console.error('Error disposing SemaSessionWrapper:', error);
        }
    }
}
