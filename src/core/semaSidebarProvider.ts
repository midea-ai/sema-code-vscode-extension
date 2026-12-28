import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import type { SemaSession } from 'sema-core';
import type { AgentMode, ModelUpdateData } from 'sema-core/types';

import { SessionHistoryManager } from '../managers/SessionHistoryManager';
import { FileStateDiffManager } from '../managers/FileStateDiffManager';
import { FileOperationManager } from '../managers/FileOperationManager';
import { SystemConfigManager } from '../managers/SystemConfigManager';
import { ChatWebviewProvider } from '../webview/chat/chatWebview';
import { ConfigWebviewProvider } from '../webview/config/configWebview';
import { SessionHistoryWebviewProvider } from '../webview/sessionHistory/sessionHistoryWebview';
import { SemaProcessWrapper, MAX_SESSIONS, ModelUpdateOrigin } from './semaProcessWrapper';
import { SemaSessionWrapper, SessionWrapperCallbacks, Message, PermissionLevel } from './semaSessionWrapper';
import { ClawCoordinator } from '../claw/coordinator';
import { CLAW_SESSION_ID } from '../claw/paths';
import { TOOL_NAME_WRITE_FILE, TOOL_NAME_PATCH_FILE, TOOL_NAME_EDIT_NOTEBOOK, TOOL_NAME_GENERATE_IMAGE } from '../utils/tool';
import { pet } from '../pet/pet-client';
import { ensurePetRunning, killPet } from '../pet/pet-launcher';
import { wirePetEvents, setPetSessionState } from '../pet/pet-events';
import { t } from '../webview/common/i18n/core';
import { GitReviewManager } from '../managers/GitReviewManager';
import { ReviewRequest, buildReviewInstruction, reviewDisplayText } from '../utils/review';

/** 等会话就绪的上限：首次唤出侧边栏要等 webview 加载并建好首个会话 */
const SESSION_READY_TIMEOUT_MS = 10000;

/** 会写项目文件的工具：写完后触发文件变更面板整表刷新（core 在写盘前已捕获基线） */
const FILE_EDIT_TOOL_NAMES = new Set<string>([
    TOOL_NAME_WRITE_FILE,
    TOOL_NAME_PATCH_FILE,
    TOOL_NAME_EDIT_NOTEBOOK,
    TOOL_NAME_GENERATE_IMAGE,
]);

/** chatWebview 用于驱动会话生命周期的控制接口 */
export interface SessionController {
    getActiveSessionId(): string | null;
    getSessionWrapper(sessionId: string): SemaSessionWrapper | undefined;
    createSession(agentMode?: AgentMode): Promise<{ ok: boolean; error?: string }>;
    switchSession(sessionId: string): void;
    closeSession(sessionId: string): Promise<void>;
    /** 输入框草稿态同步：有未发送草稿时不参与自动回收；发送或清空后恢复可回收 */
    setSessionDraft(sessionId: string, hasDraft: boolean): void;
    /** 分支到新聊天：全量复制源会话历史到新会话并以新 tab 打开 */
    branchSession(sessionId: string, beforeMessageUuid?: string): Promise<{ ok: boolean; error?: string }>;
    /** 立即把当前历史落盘（fork 等直接改动历史的操作后调用，不等 idle 的防抖保存） */
    persistSession(sessionId: string): Promise<void>;
    /** 代码审查：在指定会话发起审查 */
    startReview(wrapper: SemaSessionWrapper, request: ReviewRequest): Promise<void>;
}

export class SemaSidebarProvider implements vscode.WebviewViewProvider {
    private workingDir: string;

    private chatWebviewProvider: ChatWebviewProvider;
    private configWebviewProvider!: ConfigWebviewProvider;
    private sessionHistoryWebviewProvider!: SessionHistoryWebviewProvider;

    private processWrapper: SemaProcessWrapper;
    /** 远程入口（claw）。极薄壳，运行时按需懒载，不开则零开销。 */
    private clawCoordinator: ClawCoordinator;
    private sessions: Map<string, SemaSessionWrapper> = new Map();
    /** 正在从历史加载中的会话 id：历史面板双击会连发两次 loadSession，第二次直接忽略 */
    private loadingSessionIds: Set<string> = new Set();
    /** 打开时的内容指纹：条数 + 末条消息 id + 标题；指纹不变 = 打开后没有变化 */
    private sessionBaselines: Map<string, string> = new Map();
    /** 当前输入框有未发送草稿的会话（随前端草稿态实时同步），不作为自动回收对象 */
    private draftSessionIds: Set<string> = new Set();
    /** 打开后有过任务活动的会话（子代理任务开始/结束），同样不参与自动回收 */
    private touchedSessionIds: Set<string> = new Set();
    private activeSessionId: string | null = null;

    private sessionHistoryManager: SessionHistoryManager;
    private fileStateDiffManager: FileStateDiffManager;
    private fileOperationManager: FileOperationManager;
    private systemConfigManager: SystemConfigManager;
    private gitReviewManager: GitReviewManager;

    private saveSessionTimers: Map<string, NodeJS.Timeout> = new Map();
    /** 文件变更整表刷新定时器（连续写盘合并成一次查询） */
    private fileChangeTimers: Map<string, NodeJS.Timeout> = new Map();
    /** 每个会话的桌宠事件解绑函数。桌宠监听所有会话，而非仅当前活跃会话。 */
    private petUnwires: Map<string, () => void> = new Map();

    constructor(private readonly context: vscode.ExtensionContext) {
        const workspaceFolders = vscode.workspace.workspaceFolders;
        this.workingDir = workspaceFolders?.[0]?.uri.fsPath ?? path.join(os.homedir(), 'sema-demo');

        this.fileOperationManager = new FileOperationManager();
        this.fileStateDiffManager = new FileStateDiffManager(
            this.workingDir,
            (filePath, line) => this.fileOperationManager.openFileAtLine(filePath, line ?? 1)
        );
        this.systemConfigManager = new SystemConfigManager(this.context);
        this.gitReviewManager = new GitReviewManager(this.workingDir);

        this.processWrapper = new SemaProcessWrapper(
            this.workingDir,
            this.systemConfigManager,
            {
                onModelUpdate: this.handleModelUpdate,
                onOpenAgentDetail: (taskId: string, sessionId?: string) => {
                    const targetSessionId = sessionId ?? this.activeSessionId;
                    // 任务不属于当前活跃会话时，先切换活跃会话
                    if (targetSessionId && targetSessionId !== this.activeSessionId) {
                        this.switchActiveSession(targetSessionId);
                        this.chatWebviewProvider.postMessage({ type: 'switchToSession', sessionId: targetSessionId });
                    }
                    this.chatWebviewProvider.postMessage({
                        type: 'openAgentDetail',
                        sessionId: targetSessionId,
                        taskId,
                    });
                },
            }
        );

        const sessionController: SessionController = {
            getActiveSessionId: () => this.activeSessionId,
            getSessionWrapper: (sessionId) => this.sessions.get(sessionId),
            createSession: (agentMode) => this.createNewSession({ agentMode }),
            switchSession: (sessionId) => this.switchActiveSession(sessionId),
            closeSession: (sessionId) => this.closeSession(sessionId),
            setSessionDraft: (sessionId, hasDraft) => this.setSessionDraft(sessionId, hasDraft),
            branchSession: (sessionId, beforeMessageUuid) => this.branchToNewChat(sessionId, beforeMessageUuid),
            persistSession: (sessionId) => this.persistSession(sessionId),
            startReview: (wrapper, request) => this.startReview(wrapper, request),
        };

        this.chatWebviewProvider = new ChatWebviewProvider(
            this.context.extensionUri,
            this.processWrapper,
            this.fileStateDiffManager,
            this.fileOperationManager,
            this.gitReviewManager,
            (page?: string, taskId?: string) => this.openConfigPanel(page, taskId),
            this.context,
            sessionController,
            (lang) => {
                this.configWebviewProvider?.postLangUpdate(lang);
                this.sessionHistoryWebviewProvider?.postLangUpdate(lang);
            }
        );

        this.sessionHistoryManager = new SessionHistoryManager(
            context,
            this.workingDir,
            () => this.activeSessionId,
            () => Array.from(this.sessions.keys())
        );
        this.clawCoordinator = new ClawCoordinator(
            this.processWrapper,
            this.workingDir,
            (m) => console.log('[claw]', m),
            {
                onSessionAttach: (session, permissionLevel) => { void this.attachClawSession(session, permissionLevel); },
                onSessionDetach: (sessionId) => this.detachClawSession(sessionId),
                onPermissionResolved: (sessionId) => {
                    this.chatWebviewProvider.postMessage({ type: 'closePermissionPanel', sessionId });
                },
                ensureSessionSlot: async () => {
                    if (await this.ensureSessionSlot()) return { ok: true };
                    return { ok: false, error: t('host.maxSessions', { max: MAX_SESSIONS }) };
                },
            },
        );
        void this.clawCoordinator.cleanupStaleFileMcp();
        this.configWebviewProvider = new ConfigWebviewProvider(this.processWrapper, this.fileOperationManager, this.clawCoordinator);
        this.configWebviewProvider.setOnModelOrderChanged(() => void this.pushModelOrder());
        this.configWebviewProvider.setOnDesignDemo((skillName) => this.startDesignDemo(skillName));
        this.configWebviewProvider.setOnSystemConfigChanged((key, value) => {
            if (key === 'skipFileEditPermission' || key === 'thinking' || key === 'showThinkingText' || key === 'lang') {
                const cfg = this.processWrapper.getSystemConfig() as Record<string, any>;
                this.chatWebviewProvider.postMessage({
                    type: 'systemConfigUpdate',
                    skipFileEditPermission: !!cfg.skipFileEditPermission,
                    thinking: cfg.thinking !== false,
                    showThinkingText: cfg.showThinkingText !== false,
                    lang: cfg.lang
                });
            }
            if (key === 'lang') {
                // 历史面板若已打开，同步切换语言；面板标题也一并刷新
                this.sessionHistoryWebviewProvider?.postLangUpdate(value);
            }
            if (key === 'enablePet') {
                if (value) void this.startPet();
                else void this.stopPet();
            }
        });
        this.sessionHistoryWebviewProvider = new SessionHistoryWebviewProvider(
            this.sessionHistoryManager,
            {
                loadSession: (sessionId) => this.loadHistorySession(sessionId),
                onSessionDeleted: (sessionId) => this.processWrapper.deleteSessionHistory(sessionId),
            }
        );
    }

    public resolveWebviewView(
        webviewView: vscode.WebviewView,
        _context: vscode.WebviewViewResolveContext,
        _token: vscode.CancellationToken
    ): void | Thenable<void> {
        this.chatWebviewProvider.setWebviewView(webviewView);
    }

    // ─── 会话回调（所有 SemaSessionWrapper 共用一份）──────────────────────────

    private get sessionCallbacks(): SessionWrapperCallbacks {
        return {
            onSessionReady: this.handleSessionReady,
            onMessage: this.handleMessage,
            onStateChange: this.handleStateChange,
            onTopicUpdate: this.handleTopicUpdate,
            onToolExecutionComplete: this.handleToolExecutionComplete,
            onTaskStart: this.handleTaskStart,
            onTaskEnd: this.handleTaskEnd,
            onTaskProgress: this.handleTaskProgress,
            onSessionCleared: this.handleSessionCleared,
            onOpenAgentDetail: (sessionId, taskId) => {
                this.chatWebviewProvider.postMessage({ type: 'openAgentDetail', sessionId, taskId });
            },
            onUserResponded: (sessionId, permissionSelected) => {
                // 电脑端应答了 claw 会话的权限 → 清掉 bridge 的待确认状态（否则手机端
                // 会被一直挡在"请先回复 y/n"），并把同意/拒绝的结果回传手机。
                if (sessionId === CLAW_SESSION_ID) {
                    this.clawCoordinator.notifyDesktopPermissionAnswered(permissionSelected);
                }
                if (this.isPetEnabled()) setPetSessionState(sessionId, 'working');
            },
            onTitleUpdate: this.handleTitleUpdate,
            onHandoffReady: this.handleHandoffReady,
        };
    }

    // ─── 会话生命周期 ─────────────────────────────────────────────────────────

    /**
     * 创建一个新会话。超限或 core 拒绝时向前端发送 sessionCreateFailed。
     */
    public async createNewSession(opts: {
        agentMode?: AgentMode;
        sessionId?: string;
        historyContent?: Message[];
        title?: string;
        excludeId?: string;
        silentMaxError?: boolean;
    } = {}): Promise<{ ok: boolean; sessionId?: string; error?: string; maxReached?: boolean }> {
        if (!(await this.ensureSessionSlot(opts.excludeId ?? opts.sessionId))) {
            const error = t('host.maxSessions', { max: MAX_SESSIONS });
            if (!opts.silentMaxError) {
                this.chatWebviewProvider.postMessage({ type: 'sessionCreateFailed', error });
            }
            return { ok: false, error, maxReached: true };
        }

        try {
            const permissionLevel = this.processWrapper.getDefaultPermissionLevel();
            const result = await this.processWrapper.createSession({
                sessionId: opts.sessionId,
                agentMode: opts.agentMode,
                permissionLevel,
            });

            if (!result.ok) {
                this.chatWebviewProvider.postMessage({ type: 'sessionCreateFailed', error: result.error });
                return { ok: false, error: result.error };
            }

            // 兜底：并发建同 id 会话时 core 会复用已有 session，这里也复用已有 wrapper，避免事件被转发两次
            const existing = this.sessions.get(result.session.sessionId);
            if (existing) {
                this.switchActiveSession(existing.sessionId);
                this.chatWebviewProvider.postMessage({ type: 'switchToSession', sessionId: existing.sessionId });
                return { ok: true, sessionId: existing.sessionId };
            }

            const wrapper = new SemaSessionWrapper(
                result.session,
                this.sessionCallbacks,
                opts.agentMode ?? 'Agent',
                permissionLevel
            );
            this.sessions.set(wrapper.sessionId, wrapper);

            if (opts.historyContent && opts.historyContent.length > 0) {
                if (opts.title) wrapper.updateTitle(opts.title);
                wrapper.updateMessageHistory(opts.historyContent);
            }
            // 历史重放完再记基线：此后内容指纹一旦变化就视为「打开后有变化」
            this.sessionBaselines.set(wrapper.sessionId, this.sessionFingerprint(wrapper));
            this.draftSessionIds.delete(wrapper.sessionId);
            this.touchedSessionIds.delete(wrapper.sessionId);

            this.activeSessionId = wrapper.sessionId;
            this.processWrapper.setActiveSession(wrapper.sessionId);

            this.chatWebviewProvider.postMessage({
                type: 'sessionOpened',
                sessionId: wrapper.sessionId,
                title: wrapper.title || t('common.newSession'),
            });

            this.wirePetForSession(wrapper.sessionId);
            this.sessionHistoryWebviewProvider?.refreshSessionList();
            return { ok: true, sessionId: wrapper.sessionId };
        } catch (error) {
            const msg = error instanceof Error ? error.message : t('chat.createSessionFailed');
            console.error('Error creating session:', error);
            this.chatWebviewProvider.postMessage({ type: 'sessionCreateFailed', error: msg });
            return { ok: false, error: msg };
        }
    }

    /**
     * 会话数达到上限时腾位置：先回收一个「打开后没有变化」的会话；没有则关闭最早打开的
     * 空闲会话（内容已落盘，之后可从历史面板重新加载）。
     * 返回能否继续创建：未满、或成功回收后为 true；没有可回收的为 false。
     * excludeId 用于排除调用方自己正在用的会话（如分支的源会话）。
     */
    private async ensureSessionSlot(excludeId?: string): Promise<boolean> {
        if (this.sessions.size < MAX_SESSIONS) return true;
        const candidate = this.findReclaimableSession(excludeId);
        if (!candidate) return false;
        await this.closeSession(candidate);
        return true;
    }

    /**
     * 选一个可回收的会话：优先「打开后没有变化」的（内容指纹仍等于打开时、无任务活动、
     * 无待落盘的保存）；没有则退回最早打开的空闲会话。
     * 活跃 tab、claw 远程会话、处理中、有运行中后台任务/长期目标、输入框有未发送草稿的会话一律不回收。
     */
    private findReclaimableSession(excludeId?: string): string | null {
        let idleFallback: string | null = null;
        for (const [sessionId, wrapper] of this.sessions) {
            if (sessionId === excludeId || sessionId === this.activeSessionId || sessionId === CLAW_SESSION_ID) continue;
            if (this.draftSessionIds.has(sessionId)) continue;
            if (wrapper.getCurrentState() !== 'idle') continue;
            if (wrapper.hasRunningTasks() || wrapper.hasActiveGoal()) continue;
            const baseline = this.sessionBaselines.get(sessionId);
            if (baseline !== undefined && !this.touchedSessionIds.has(sessionId)
                && !this.saveSessionTimers.has(sessionId) && this.sessionFingerprint(wrapper) === baseline) {
                return sessionId;
            }
            idleFallback ??= sessionId;
        }
        return idleFallback;
    }

    /** 会话当前内容的轻量指纹：消息条数 + 末条消息 id + 标题 */
    private sessionFingerprint(wrapper: SemaSessionWrapper): string {
        const messages = wrapper.getMessageHistory();
        const last = messages[messages.length - 1];
        return `${messages.length}:${last?.uuid ?? last?.id ?? ''}:${wrapper.title}`;
    }

    /** 输入框草稿态同步：有未发送草稿时不参与自动回收；发送或清空后恢复可回收 */
    public setSessionDraft(sessionId: string, hasDraft: boolean): void {
        if (!hasDraft) {
            this.draftSessionIds.delete(sessionId);
        } else if (this.sessions.has(sessionId)) {
            this.draftSessionIds.add(sessionId);
        }
    }

    public switchActiveSession(sessionId: string): void {
        if (!this.sessions.has(sessionId)) return;
        this.activeSessionId = sessionId;
        this.processWrapper.setActiveSession(sessionId);
        // 桌宠监听所有会话，切换活跃会话无需重新绑定。
        // 活跃会话变化时刷新历史面板，使「活跃/打开」徽标与排序同步。
        this.sessionHistoryWebviewProvider?.refreshSessionList();
    }

    public async closeSession(sessionId: string): Promise<void> {
        const wrapper = this.sessions.get(sessionId);
        if (!wrapper) return;

        // 关闭前存档只为兜住还没落盘的改动：空闲且没有待触发的 debounce 说明内容已存过，
        // 再存一次只会刷新 updatedAt，让「只是打开看一眼」的历史会话被打乱排序
        const timer = this.saveSessionTimers.get(sessionId);
        if (timer || wrapper.getCurrentState() !== 'idle') {
            try {
                await this.sessionHistoryManager.saveSession(wrapper);
            } catch (error) {
                console.error('Error saving session before close:', error);
            }
        }

        wrapper.dispose();
        this.processWrapper.closeSession(sessionId);
        this.sessions.delete(sessionId);
        this.sessionBaselines.delete(sessionId);
        this.draftSessionIds.delete(sessionId);
        this.touchedSessionIds.delete(sessionId);

        if (timer) {
            clearTimeout(timer);
            this.saveSessionTimers.delete(sessionId);
        }
        const changeTimer = this.fileChangeTimers.get(sessionId);
        if (changeTimer) {
            clearTimeout(changeTimer);
            this.fileChangeTimers.delete(sessionId);
        }

        if (this.activeSessionId === sessionId) {
            const next = this.sessions.keys().next().value ?? null;
            this.activeSessionId = next ?? null;
            if (next) this.processWrapper.setActiveSession(next);
        }

        this.chatWebviewProvider.postMessage({
            type: 'sessionClosed',
            sessionId,
            nextActiveId: this.activeSessionId,
        });

        this.unwirePetForSession(sessionId);
        this.sessionHistoryWebviewProvider?.refreshSessionList();
    }

    // ─── 远程会话（claw）UI 接入 ───────────────────────────────────────────────

    /**
     * 把 claw 远程会话以普通 tab 形式接入聊天界面。
     * 该 session 已由 ClawSession 创建，这里只补一个 SemaSessionWrapper（与 ClawBridge
     * 并存，各自独立订阅同一 session），并发 sessionOpened。activate:false 让 tab 静默
     * 出现而不抢占当前焦点。core 已有的历史会在前端 webviewSessionReady 时补显示。
     */
    private async attachClawSession(session: SemaSession, permissionLevel: PermissionLevel): Promise<void> {
        if (this.sessions.has(session.sessionId)) return;
        const wrapper = new SemaSessionWrapper(session, this.sessionCallbacks, 'Agent', permissionLevel);
        this.sessions.set(wrapper.sessionId, wrapper);

        // 复用插件侧历史，让 chat 页打开 claw 会话时能看到之前的对话（与普通会话一致）。
        try {
            const history = await this.sessionHistoryManager.getSession(session.sessionId);
            if (history?.content?.length) {
                if (history.title) wrapper.updateTitle(history.title);
                wrapper.updateMessageHistory(history.content);
            }
        } catch (error) {
            console.error('Error loading claw session history:', error);
        }

        // 开启 claw 时切到该会话，让用户直接看到远程对话；isClaw 让 tab 用紫色标识。
        this.activeSessionId = wrapper.sessionId;
        this.processWrapper.setActiveSession(wrapper.sessionId);
        this.chatWebviewProvider.postMessage({
            type: 'sessionOpened',
            sessionId: wrapper.sessionId,
            title: wrapper.title || t('host.wechatRemote'),
            isClaw: true,
        });
        this.wirePetForSession(wrapper.sessionId);
        this.sessionHistoryWebviewProvider?.refreshSessionList();
    }

    /** claw 关闭/释放时移除其 tab。 */
    private detachClawSession(sessionId: string): void {
        const wrapper = this.sessions.get(sessionId);
        if (!wrapper) return;
        wrapper.dispose();
        this.sessions.delete(sessionId);
        this.sessionBaselines.delete(sessionId);
        this.draftSessionIds.delete(sessionId);
        this.touchedSessionIds.delete(sessionId);

        if (this.activeSessionId === sessionId) {
            const next = this.sessions.keys().next().value ?? null;
            this.activeSessionId = next ?? null;
            if (next) this.processWrapper.setActiveSession(next);
        }

        this.chatWebviewProvider.postMessage({
            type: 'sessionClosed',
            sessionId,
            nextActiveId: this.activeSessionId,
        });
        this.unwirePetForSession(sessionId);
        this.sessionHistoryWebviewProvider?.refreshSessionList();
    }

    public getSessionWrapper(sessionId: string): SemaSessionWrapper | undefined {
        return this.sessions.get(sessionId);
    }

    /** 宿主侧直接调 core 的入口（扩展激活时的内置资源升级同步用） */
    public getProcessWrapper(): SemaProcessWrapper {
        return this.processWrapper;
    }

    public getActiveSessionId(): string | null {
        return this.activeSessionId;
    }

    /** 兼容旧命令：开始新对话 = 打开一个新会话 tab */
    public async newSession(): Promise<void> {
        try {
            await this.createNewSession({});
        } catch (error) {
            console.error('Error starting new session:', error);
        }
    }

    public async openHistoryPanel(): Promise<void> {
        try {
            await this.sessionHistoryWebviewProvider.show(this.context.extensionUri);
        } catch (error) {
            console.error('Error opening history panel:', error);
            vscode.window.showErrorMessage(t('host.openHistoryFailed', { error: error instanceof Error ? error.message : t('common.unknownError') }));
        }
    }

    public openConfigPanel(page?: string, taskId?: string) {
        this.configWebviewProvider.show(this.context.extensionUri, page, taskId);
    }

    /** 右键「添加到聊天」：唤出侧边栏后把文件以 mention 形式插到输入框末尾 */
    public async addFilesToChat(files: { path: string; isDirectory: boolean }[]): Promise<void> {
        const alreadyResolved = this.chatWebviewProvider.isViewResolved();
        try {
            await vscode.commands.executeCommand('sema-vscode-view.focus');
        } catch { /* 视图不可用时仍尝试投递 */ }
        // 首次唤出侧边栏时 webview 还在加载，稍等再发，避免消息丢失
        if (!alreadyResolved) await new Promise(resolve => setTimeout(resolve, 600));
        // 多会话常驻挂载，带上目标会话让前端只投给当前活跃会话的输入框
        this.chatWebviewProvider.postMessage({ type: 'insertFileMentions', files, sessionId: this.activeSessionId });
    }

    /** 设计技能卡片「Demo」：项目 .sema/design 存在时确认删除（旧设计页面不再保留），再新建 Design 会话并自动发送指令 */
    private async startDesignDemo(skillName: string): Promise<{ cancelled?: boolean; blocked?: boolean }> {
        const runningDesign = Array.from(this.sessions.values()).some(
            (w) => w.getAgentMode() === 'Design' && w.getCurrentState() === 'processing'
        );
        if (runningDesign) return { blocked: true };
        const designDir = path.join(this.workingDir, '.sema', 'design');
        if (fs.existsSync(designDir)) {
            const confirmLabel = t('host.cfg.designDemoConfirmAction');
            const confirmed = await vscode.window.showWarningMessage(
                t('host.cfg.designDemoConfirm', { name: skillName }),
                { modal: true },
                confirmLabel,
            ) === confirmLabel;
            if (!confirmed) return { cancelled: true };
            fs.rmSync(designDir, { recursive: true, force: true });
        }
        try {
            await vscode.commands.executeCommand('sema-vscode-view.focus');
        } catch { /* 视图不可用时仍尝试投递 */ }
        // 首次唤出侧边栏时首个会话由前端加载完成后创建，等它就绪再建 Design 会话
        const active = await this.waitForActiveSession();
        if (!active) throw new Error(t('host.review.noSession'));
        const created = await this.createNewSession({ agentMode: 'Design' });
        if (!created.ok || !created.sessionId) throw new Error(created.error || t('chat.createSessionFailed'));
        const fresh = await this.waitForSessionReady(created.sessionId);
        if (!fresh) throw new Error(t('host.review.noSession'));
        fresh.processUserInput(t('host.cfg.designDemoPrompt', { name: skillName }));
        return {};
    }

    // ─── 代码审查 ─────────────────────────────────────────────────────────────

    /** Source Control 标题栏的「Review in SemaCode」：唤出侧边栏，新建会话审查未提交的改动 */
    public async reviewUncommitted(): Promise<void> {
        try {
            await vscode.commands.executeCommand('sema-vscode-view.focus');
        } catch { /* 视图不可用时仍尝试 */ }
        // 首次唤出侧边栏时，首个会话由前端加载完成后创建；等它就绪，保证 webview 能收到新会话消息
        const active = await this.waitForActiveSession();
        if (!active) {
            vscode.window.showWarningMessage(t('host.review.noSession'));
            return;
        }
        const created = await this.createNewSession({ agentMode: 'Agent' });
        if (!created.ok || !created.sessionId) return;
        const fresh = await this.waitForSessionReady(created.sessionId);
        if (!fresh) {
            vscode.window.showWarningMessage(t('host.review.noSession'));
            return;
        }
        await this.startReview(fresh, { kind: 'uncommitted' });
    }

    /**
     * 在指定会话发起审查：解析范围 → 给会话发一条固定指令（主代理把审查交给 Reviewer 子代理）。
     * 气泡显示的是 /review 命令本身；会话忙或不在 Agent 模式时不排队，提示改在新会话里审查。
     */
    private async startReview(wrapper: SemaSessionWrapper, request: ReviewRequest): Promise<void> {
        if (request.kind === 'invalid') {
            vscode.window.showWarningMessage(t('host.review.usage'));
            return;
        }
        try {
            const resolved = await this.gitReviewManager.resolve(request);
            if (resolved.ok === false) {
                vscode.window.showWarningMessage(t(`host.review.${resolved.reason}`));
                return;
            }

            const blocked = wrapper.getCurrentState() !== 'idle' ? t('host.review.sessionBusy')
                : wrapper.getAgentMode() !== 'Agent' ? t('host.review.notAgentMode')
                : '';
            if (blocked) {
                const action = t('host.review.inNewSession');
                const choice = await vscode.window.showInformationMessage(blocked, action);
                if (choice !== action) return;
                const created = await this.createNewSession({ agentMode: 'Agent' });
                if (!created.ok) return;
                const fresh = await this.waitForActiveSession();
                if (!fresh) {
                    vscode.window.showWarningMessage(t('host.review.noSession'));
                    return;
                }
                wrapper = fresh;
            }

            const scope = resolved.scope;
            const title = scope.kind === 'uncommitted'
                ? t('host.review.titleUncommitted')
                : t('host.review.titleCommit', {
                    hash: scope.hash.slice(0, 7),
                    subject: scope.subject ? `: ${scope.subject}` : '',
                });
            wrapper.processUserInput(
                buildReviewInstruction(scope, title, t('host.review.done')),
                reviewDisplayText(scope)
            );
        } catch (error) {
            console.error('Error starting review:', error);
            vscode.window.showErrorMessage(t('host.review.failed', { error: error instanceof Error ? error.message : t('common.unknownError') }));
        }
    }

    /** 等指定会话就绪（core 发出 session:ready）；超时返回 undefined */
    private async waitForSessionReady(sessionId: string): Promise<SemaSessionWrapper | undefined> {
        const deadline = Date.now() + SESSION_READY_TIMEOUT_MS;
        for (;;) {
            const wrapper = this.sessions.get(sessionId);
            if (wrapper?.isReady()) return wrapper;
            if (!wrapper || Date.now() >= deadline) return undefined;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
    }

    /** /handoff 轮完成：未满上限则新开会话填入首条输入并发送；已满 5 个则提示用户手动复制继续 */
    private handleHandoffReady = (
        sourceSessionId: string,
        data: { prompt: string; docPath?: string; agentMode: AgentMode }
    ): void => {
        void this.executeHandoffToNewSession(sourceSessionId, data);
    };

    private async executeHandoffToNewSession(
        sourceSessionId: string,
        data: { prompt: string; docPath?: string; agentMode: AgentMode }
    ): Promise<void> {
        const created = await this.createNewSession({
            agentMode: data.agentMode,
            excludeId: sourceSessionId,
            silentMaxError: true,
        });
        if (!created.ok || !created.sessionId) {
            if (created.maxReached) {
                this.chatWebviewProvider.postMessage({
                    type: 'sessionCreateFailed',
                    error: t('chat.handoff.maxSessions', { max: MAX_SESSIONS }),
                });
            }
            return;
        }
        const fresh = await this.waitForSessionReady(created.sessionId);
        if (!fresh) return;
        fresh.processUserInput(data.prompt);
    }

    /** 等当前活跃会话就绪（core 发出 session:ready）；超时返回 undefined */
    private async waitForActiveSession(): Promise<SemaSessionWrapper | undefined> {
        const deadline = Date.now() + SESSION_READY_TIMEOUT_MS;
        for (;;) {
            const wrapper = this.activeSessionId ? this.sessions.get(this.activeSessionId) : undefined;
            if (wrapper?.isReady()) return wrapper;
            if (Date.now() >= deadline) return undefined;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
    }

    // ─── 桌宠 ─────────────────────────────────────────────────────────────────

    public isPetEnabled(): boolean {
        const cfg = this.processWrapper.getSystemConfig() as Record<string, any>;
        return !!cfg.enablePet;
    }

    /** 给指定会话挂载桌宠事件（桌宠监听所有会话）。 */
    private wirePetForSession(sessionId: string): void {
        if (!this.isPetEnabled()) return;
        if (this.petUnwires.has(sessionId)) return;
        const session = this.processWrapper.getSession(sessionId);
        if (session) {
            this.petUnwires.set(sessionId, wirePetEvents(sessionId, session));
        }
    }

    /** 解绑指定会话的桌宠事件。 */
    private unwirePetForSession(sessionId: string): void {
        const unwire = this.petUnwires.get(sessionId);
        if (unwire) {
            unwire();
            this.petUnwires.delete(sessionId);
        }
    }

    /** 解绑全部会话，再按当前桌宠开关重新挂载所有会话。 */
    private rewireAllPetEvents(): void {
        for (const unwire of this.petUnwires.values()) unwire();
        this.petUnwires.clear();
        if (!this.isPetEnabled()) return;
        for (const sessionId of this.sessions.keys()) {
            this.wirePetForSession(sessionId);
        }
    }

    public async startPet(): Promise<void> {
        try {
            const ok = await ensurePetRunning(this.context.extensionPath, {
                onDownloading: () => {
                    vscode.window.setStatusBarMessage(t('host.pet.downloading'), 10000);
                },
            });
            if (!ok) {
                vscode.window.setStatusBarMessage(t('host.pet.startFailed'), 5000);
                return;
            }
            this.rewireAllPetEvents();
            const registered = await pet.register(this.workingDir);
            if (!registered) {
                vscode.window.setStatusBarMessage(t('host.pet.registerFailed'), 5000);
                console.warn('[pet] register failed for cwd=', this.workingDir);
                return;
            }
            vscode.window.setStatusBarMessage(t('host.pet.started'), 3000);
        } catch (e) {
            console.error('[pet] start failed:', e);
            vscode.window.setStatusBarMessage(t('host.pet.startError', { error: (e as Error).message }), 5000);
        }
    }

    public async stopPet(): Promise<void> {
        try {
            for (const unwire of this.petUnwires.values()) unwire();
            this.petUnwires.clear();
            await pet.dispose();
            killPet();
            vscode.window.setStatusBarMessage(t('host.pet.stopped'), 3000);
        } catch (e) {
            console.error('[pet] stop failed:', e);
        }
    }

    public rewirePetEventsIfEnabled(): void {
        this.rewireAllPetEvents();
    }

    // ─── 会话事件 handlers ────────────────────────────────────────────────────

    private handleSessionReady = async (_sessionId: string, _data: any): Promise<void> => {
        // core 建会话会重扫插件并级联刷新 skills / agents / commands / MCP / hooks，
        // 通知配置页：停在扩展的那几个子页时自行重拉（面板没开则空转）。
        // 放在 session:ready 而非 createSession 返回处：级联刷新是 core 内部 setImmediate 起的，
        // ready 比 createSession 的返回晚一拍，命中刷新后数据的概率更高。
        // 会话基线在 core 侧，恢复会话后前端挂载时会主动拉一次整表，这里不再补读文件基线
        this.configWebviewProvider.notifySessionCreated();
    };

    private handleMessage = (msg: any): void => {
        // 聊天页模型下拉的顺序跟随配置页拖拽保存的顺序（没拖过就是 core 原顺序，不额外置顶）
        const out = msg?.type === 'updateModelInfo' && Array.isArray(msg.availableModels)
            ? { ...msg, availableModels: this.processWrapper.sortModelList(msg.availableModels) }
            : msg;
        this.chatWebviewProvider?.postMessage(out);
    };

    /**
     * 全局模型数据变化的回调（配置页增删模型/启用/任务配置，以及输入框切换写全局那一步）。
     * 前端的 modelUpdate 只更新模型列表，各会话显示的模型名一律由会话级事件/拉取决定：
     * 1. 全局主模型指针变化（switchModel / applyTaskModel）只同步到当前活跃会话，其他已打开会话保持各自钉住的模型
     *    （输入框切换时本会话已先钉到同一模型，core 去重不重发事件）；
     * 2. 之后对所有打开会话重新拉取生效模型，覆盖 core 不发会话级事件的场景（未钉住会话跟随全局、首个模型加入等）。
     */
    private handleModelUpdate = (data: ModelUpdateData, origin: ModelUpdateOrigin): void => {
        this.pushModelList(data);
        this.configWebviewProvider.refreshConfigPage();

        const active = this.activeSessionId ? this.sessions.get(this.activeSessionId) : undefined;
        const globalMainChanged = origin === 'switchModel' || origin === 'applyTaskModel';
        const syncActive = globalMainChanged && active && data.modelName
            ? active.switchModel(data.modelName).catch(error => console.error('同步全局主模型到活跃会话失败:', error))
            : Promise.resolve();
        void syncActive.then(() => {
            for (const wrapper of this.sessions.values()) {
                void wrapper.refreshModelInfo();
            }
        });
    };

    /** 下发聊天页的模型列表：统一按配置页拖拽保存的顺序排一次 */
    private pushModelList(data: ModelUpdateData): void {
        this.chatWebviewProvider.postMessage({
            type: 'modelUpdate',
            data: { ...data, modelList: this.processWrapper.sortModelList(data.modelList) },
        });
    }

    /** 配置页拖拽换序后，把新顺序推给聊天页的模型下拉（不触发 core 的 model:update 广播） */
    private async pushModelOrder(): Promise<void> {
        try {
            const data = await this.processWrapper.getModelData();
            if (data) this.pushModelList(data);
        } catch (error) {
            console.error('推送模型顺序失败:', error);
        }
    }

    private handleStateChange = (sessionId: string, state: 'idle' | 'processing'): void => {
        if (state === 'idle') {
            this.debouncedSaveSession(sessionId);
        }
    };

    private handleTopicUpdate = (sessionId: string, _topic: any): void => {
        this.debouncedSaveSession(sessionId);
    };

    private handleToolExecutionComplete = (sessionId: string, data: any): void => {
        // 文件写完：core 已在写盘前捕获基线，这里只触发面板整表刷新（连续写完合并到一次）
        if (FILE_EDIT_TOOL_NAMES.has(data.toolName)) this.scheduleFileChangesRefresh(sessionId);
    };

    /** 文件变更整表刷新：短时间内的连续写盘合并成一次查询 */
    private scheduleFileChangesRefresh = (sessionId: string): void => {
        const existing = this.fileChangeTimers.get(sessionId);
        if (existing) clearTimeout(existing);
        this.fileChangeTimers.set(sessionId, setTimeout(() => {
            this.fileChangeTimers.delete(sessionId);
            void this.chatWebviewProvider.pushFileChanges(sessionId);
        }, 150));
    };

    private handleTaskStart = (sessionId: string, data: any): void => {
        this.touchedSessionIds.add(sessionId);
        this.configWebviewProvider.pushTaskStart(data);
        this.chatWebviewProvider.postMessage({ type: 'taskStart', sessionId, data });
    };

    private handleTaskEnd = (sessionId: string, data: any): void => {
        this.touchedSessionIds.add(sessionId);
        this.configWebviewProvider.pushTaskEnd(data);
        this.chatWebviewProvider.postMessage({ type: 'taskEnd', sessionId, data });
    };

    private handleTaskProgress = (_sessionId: string, data: any): void => {
        this.configWebviewProvider.pushTaskProgress(data);
    };

    private handleSessionCleared = (sessionId: string): void => {
        this.chatWebviewProvider.clearSessionPanels(sessionId);
    };

    private handleTitleUpdate = (sessionId: string, title: string): void => {
        this.chatWebviewProvider.postMessage({ type: 'sessionTitleUpdate', sessionId, title });
    };

    // ─── 历史会话 ─────────────────────────────────────────────────────────────

    private async loadHistorySession(sessionId: string): Promise<void> {
        // 已打开则直接切换到对应 tab
        if (this.sessions.has(sessionId)) {
            this.switchActiveSession(sessionId);
            this.chatWebviewProvider.postMessage({ type: 'switchToSession', sessionId });
            return;
        }
        // 读历史与建会话都是异步的，期间再次点击同一条目会重复建 wrapper，
        // 导致同一会话的事件被转发两次（回复、权限弹窗成对出现）
        if (this.loadingSessionIds.has(sessionId)) return;
        this.loadingSessionIds.add(sessionId);

        try {
            const session = await this.sessionHistoryManager.getSession(sessionId);
            if (!session) {
                vscode.window.showErrorMessage(t('host.sessionNotFound'));
                return;
            }
            if (!session.content || session.content.length === 0) {
                vscode.window.showErrorMessage(t('host.sessionEmpty'));
                return;
            }

            // 失败时（如会话数超限）由 createNewSession 内部发送 sessionCreateFailed，
            // 前端会在页面上展示错误，这里不再弹出 VS Code 通知。
            await this.createNewSession({
                sessionId,
                agentMode: session.agentMode ?? 'Agent',
                historyContent: session.content,
                title: session.title,
            });
        } catch (error) {
            console.error('Error loading history session:', error);
            vscode.window.showErrorMessage(t('host.loadSessionFailed', { error: error instanceof Error ? error.message : t('common.unknownError') }));
        } finally {
            this.loadingSessionIds.delete(sessionId);
        }
    }

    /**
     * 分支到新聊天：core 侧 branch() 新建会话并复制历史（editlog 副本一并复制，
     * 源会话与工作区文件不动），插件侧把源会话的消息列表复制给新 wrapper 并以新 tab 打开。
     * beforeMessageUuid 为截断锚点（core 语义：历史截到该用户输入之前），不传则全量复制。
     * 失败时通过 sessionCreateFailed 在页面顶部展示错误。
     */
    private async branchToNewChat(sourceId: string, beforeMessageUuid?: string): Promise<{ ok: boolean; error?: string }> {
        const fail = (error: string) => {
            this.chatWebviewProvider.postMessage({ type: 'sessionCreateFailed', error });
            return { ok: false, error };
        };
        const source = this.sessions.get(sourceId);
        if (!source) return fail(t('host.sessionUnavailable'));
        // 先于 core 检查会话数上限：core branch 会落盘新历史文件，开不出 tab 会留下孤儿会话
        if (!(await this.ensureSessionSlot(sourceId))) {
            return fail(t('host.maxSessions', { max: MAX_SESSIONS }));
        }
        if (source.getCurrentState() !== 'idle') return fail(t('host.sessionBusy'));

        try {
            const result = await source.branch(beforeMessageUuid);
            if (result.ok === false) return fail(t('host.forkFailed', { error: result.error ?? '' }));

            // 新 tab 的消息列表与 core 落盘历史保持一致：有锚点时截到该用户输入之前
            // （锚点是用户输入的 uuid，即 core inputId）。锚点在列表里找不到时回退全量
            // （core 已成功，以其结果为准，不再报错）。
            let historyContent = source.getMessageHistory();
            if (beforeMessageUuid) {
                const cutIndex = historyContent.findIndex(m => m.uuid === beforeMessageUuid);
                if (cutIndex >= 0) historyContent = historyContent.slice(0, cutIndex);
            }

            const title = source.title ? t('host.forkTitle', { title: source.title }) : t('host.forkSession');
            const created = await this.createNewSession({
                sessionId: result.sessionId,
                agentMode: source.getAgentMode(),
                historyContent,
                title,
            });
            if (!created.ok) return created;

            // 立即写入历史面板，不必等新会话首次 idle
            const wrapper = this.sessions.get(result.sessionId);
            if (wrapper) {
                await this.sessionHistoryManager.saveSession(wrapper);
                this.sessionHistoryWebviewProvider?.refreshSessionList();
            }
            return { ok: true };
        } catch (error) {
            console.error('Error branching session:', error);
            return fail(t('host.forkFailed', { error: error instanceof Error ? error.message : t('common.unknownError') }));
        }
    }

    private async persistSession(sessionId: string): Promise<void> {
        const pending = this.saveSessionTimers.get(sessionId);
        if (pending) {
            clearTimeout(pending);
            this.saveSessionTimers.delete(sessionId);
        }
        const wrapper = this.sessions.get(sessionId);
        if (!wrapper) return;
        try {
            await this.sessionHistoryManager.saveSession(wrapper);
            this.sessionHistoryWebviewProvider?.refreshSessionList();
        } catch (error) {
            console.error('Error saving session:', error);
        }
    }

    private debouncedSaveSession(sessionId: string): void {
        const existing = this.saveSessionTimers.get(sessionId);
        if (existing) clearTimeout(existing);
        const timer = setTimeout(async () => {
            this.saveSessionTimers.delete(sessionId);
            try {
                const wrapper = this.sessions.get(sessionId);
                if (wrapper) {
                    await this.sessionHistoryManager.saveSession(wrapper);
                    this.sessionHistoryWebviewProvider?.refreshSessionList();
                }
            } catch (error) {
                console.error('Error saving session:', error);
            }
        }, 300);
        this.saveSessionTimers.set(sessionId, timer);
    }

    public async dispose(): Promise<void> {
        for (const timer of this.saveSessionTimers.values()) {
            clearTimeout(timer);
        }
        this.saveSessionTimers.clear();
        for (const timer of this.fileChangeTimers.values()) {
            clearTimeout(timer);
        }
        this.fileChangeTimers.clear();
        this.chatWebviewProvider.dispose();
        this.fileStateDiffManager.dispose();
        for (const unwire of this.petUnwires.values()) unwire();
        this.petUnwires.clear();
        for (const wrapper of this.sessions.values()) {
            wrapper.dispose();
        }
        this.sessions.clear();
        // 先等 claw 完整停机（注销 claw-file MCP、关回环 HTTP、停长连接/轮询、释放 owner.lock），
        // 再销毁 processWrapper，避免 removeMCPServer 时 semaCore 已退出导致 .mcp.json 残留。
        try {
            await this.clawCoordinator.dispose();
        } catch (err) {
            console.error('[claw] dispose failed:', err);
        }
        try {
            await this.processWrapper.dispose();
        } catch (err) {
            console.error('[sema] processWrapper dispose failed:', err);
        }
    }
}
